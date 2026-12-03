import crypto from 'node:crypto';
import express from 'express';
import type { Db } from './db.js';
import { HANDLE, SESSION_COOKIE, cookieName, handleFrom, isAdminAccount, readHostCookie } from './auth.js';
import { accountIdOf, createSession, findUserById, usernameTaken, type User } from './authStore.js';
import { publicUrl } from './oauth.js';
import { RETURN_COOKIE, safeReturn } from './connectRoutes.js';
import {
  MOBILE_CLIENT_ID,
  MOBILE_DEFAULT_SCOPES,
  isScope,
  issueDirectTokens,
  refresh as refreshOAuthToken,
  revokeByToken,
  type Scope,
} from './connect.js';

/**
 * Local username/email + password auth AND passwordless email auth (6-digit OTP
 * code + clickable magic link). Uses Node's built-in `crypto.scryptSync` and
 * SHA-256 hashed single-use tokens so there are zero native dependencies.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const EMAIL_TOKEN_TTL_MS = 15 * 60_000;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const DUMMY_SALT = '00000000000000000000000000000000';
const DUMMY_HASH = crypto.scryptSync('photoscout-dummy-password', DUMMY_SALT, 64, SCRYPT_PARAMS).toString('hex');

export function localAuthEnabled(): boolean {
  const v = process.env.LOCAL_AUTH?.trim().toLowerCase();
  return v !== '0' && v !== 'false';
}

export function emailAuthEnabled(): boolean {
  const v = process.env.EMAIL_AUTH?.trim().toLowerCase();
  return v !== '0' && v !== 'false';
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored || !stored.startsWith('scrypt$')) {
    // Burn comparable CPU time even when no password hash exists.
    const probe = crypto.scryptSync(password, DUMMY_SALT, 64, SCRYPT_PARAMS);
    crypto.timingSafeEqual(probe, Buffer.from(DUMMY_HASH, 'hex'));
    return false;
  }
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length, SCRYPT_PARAMS);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

export function emailTaken(db: Db, email: string): boolean {
  return Boolean(db.handle.prepare('SELECT 1 FROM users WHERE email = ?').get(email));
}

export function userAuthDetails(db: Db, userId: string): { email: string | null; hasPassword: boolean } {
  const row = db.handle.prepare('SELECT email, password_hash FROM users WHERE id = ?').get(userId) as
    | { email: string | null; password_hash: string | null }
    | undefined;
  return { email: row?.email ?? null, hasPassword: Boolean(row?.password_hash) };
}

export function createLocalUser(
  db: Db,
  input: { username: string; password: string; email?: string | null },
  adminIds: string | undefined = process.env.ADMIN_IDS,
): User {
  const id = crypto.randomUUID();
  const email = input.email ? input.email.toLowerCase() : null;
  const providerId = email ?? id;
  const admin =
    isAdminAccount('local', providerId, adminIds) ||
    isAdminAccount('local', input.username.toLowerCase(), adminIds) ||
    (email ? isAdminAccount('email', email, adminIds) : false);
  const passwordHash = hashPassword(input.password);
  db.handle
    .prepare(
      `INSERT INTO users (id, username, provider, provider_id, avatar, role, created_at, email, password_hash, email_verified)
       VALUES (?, ?, 'local', ?, '', ?, ?, ?, ?, 0)`,
    )
    .run(id, input.username, providerId, admin ? 'admin' : 'contributor', new Date().toISOString(), email, passwordHash);
  return findUserById(db, id)!;
}

export function authenticateLocalUser(
  db: Db,
  identifier: string,
  password: string,
  adminIds: string | undefined = process.env.ADMIN_IDS,
): { ok: true; user: User } | { ok: false; status: 401 | 403; error: string } {
  const trimmed = identifier.trim();
  const isEmail = trimmed.includes('@');
  const row = (
    isEmail
      ? db.handle.prepare('SELECT id, provider, provider_id, username, email, password_hash, banned FROM users WHERE email = ?').get(trimmed.toLowerCase())
      : db.handle.prepare('SELECT id, provider, provider_id, username, email, password_hash, banned FROM users WHERE username = ?').get(trimmed)
  ) as
    | { id: string; provider: string; provider_id: string; username: string; email: string | null; password_hash: string | null; banned: number }
    | undefined;

  const valid = verifyPassword(password, row?.password_hash);
  if (!row || !valid) {
    return { ok: false, status: 401, error: 'Invalid username/email or password' };
  }
  if (row.banned === 1) {
    return { ok: false, status: 403, error: 'This account has been suspended.' };
  }
  const admin =
    isAdminAccount(row.provider, row.provider_id, adminIds) ||
    (row.email ? isAdminAccount('email', row.email, adminIds) : false);
  if (admin) {
    db.handle.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(row.id);
  }
  return { ok: true, user: findUserById(db, row.id)! };
}

export function upsertEmailUser(
  db: Db,
  email: string,
  adminIds: string | undefined = process.env.ADMIN_IDS,
): { ok: true; user: User } | { ok: false; status: 403; error: string } {
  const normalized = email.toLowerCase();
  const existing = db.handle
    .prepare('SELECT id, provider, provider_id, banned FROM users WHERE email = ? OR (provider = ? AND provider_id = ?)')
    .get(normalized, 'email', normalized) as { id: string; provider: string; provider_id: string; banned: number } | undefined;

  const admin =
    isAdminAccount('email', normalized, adminIds) ||
    isAdminAccount('local', normalized, adminIds);

  if (existing) {
    if (existing.banned === 1) return { ok: false, status: 403, error: 'This account has been suspended.' };
    db.handle.prepare('UPDATE users SET email = ?, email_verified = 1 WHERE id = ?').run(normalized, existing.id);
    if (admin) db.handle.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
    return { ok: true, user: findUserById(db, existing.id)! };
  }

  const id = crypto.randomUUID();
  const localPart = normalized.split('@')[0] || 'photographer';
  const username = handleFrom(localPart, (h) => usernameTaken(db, h));
  db.handle
    .prepare(
      `INSERT INTO users (id, username, provider, provider_id, avatar, role, created_at, email, email_verified)
       VALUES (?, ?, 'email', ?, '', ?, ?, ?, 1)`,
    )
    .run(id, username, normalized, admin ? 'admin' : 'contributor', new Date().toISOString(), normalized);
  return { ok: true, user: findUserById(db, id)! };
}

export interface EmailDeliveryResult {
  delivery: 'resend' | 'webhook' | 'console';
}

export async function sendAuthEmail(opts: { to: string; code: string; magicLink: string }): Promise<EmailDeliveryResult> {
  const subject = `Your PhotoScout sign-in code: ${opts.code}`;
  const text = [
    `Your PhotoScout sign-in code is: ${opts.code}`,
    '',
    `Or click this magic link to sign in immediately:`,
    opts.magicLink,
    '',
    'This code expires in 15 minutes. If you did not request this, you can safely ignore this email.',
  ].join('\n');

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const from = process.env.EMAIL_FROM?.trim() || 'PhotoScout <noreply@photoscout.local>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [opts.to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Email provider rejected delivery (${res.status})`);
    }
    return { delivery: 'resend' };
  }

  const webhook = process.env.EMAIL_WEBHOOK_URL?.trim();
  if (webhook) {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: opts.to, subject, text, code: opts.code, magicLink: opts.magicLink }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Email webhook returned ${res.status}`);
    }
    return { delivery: 'webhook' };
  }

  console.log(`[auth:email] Sign-in for ${opts.to} -> Code: ${opts.code} | Magic link: ${opts.magicLink}`);
  return { delivery: 'console' };
}

export function issueEmailAuthToken(db: Db, email: string, now = Date.now()): { code: string; token: string; expiresAt: string } {
  const normalized = email.toLowerCase();
  db.handle.prepare('DELETE FROM email_auth_tokens WHERE expires_at <= ?').run(new Date(now - 3600_000).toISOString());
  db.handle.prepare('DELETE FROM email_auth_tokens WHERE email = ? AND used_at IS NULL').run(normalized);

  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(100000, 1000000));
  const token = crypto.randomBytes(32).toString('base64url');
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + EMAIL_TOKEN_TTL_MS).toISOString();

  db.handle
    .prepare(
      'INSERT INTO email_auth_tokens (id, email, code_hash, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, normalized, sha256(`${normalized}:${code}`), sha256(token), expiresAt, createdAt);

  return { code, token, expiresAt };
}

export function consumeEmailAuthToken(
  db: Db,
  input: { token?: string; email?: string; code?: string },
  now = Date.now(),
): string | null {
  const nowIso = new Date(now).toISOString();
  if (input.token) {
    const hash = sha256(input.token);
    const row = db.handle
      .prepare('SELECT id, email, expires_at, used_at FROM email_auth_tokens WHERE token_hash = ?')
      .get(hash) as { id: string; email: string; expires_at: string; used_at: string | null } | undefined;
    if (!row || row.used_at || Date.parse(row.expires_at) <= now) return null;
    const updated = db.handle.prepare('UPDATE email_auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso, row.id);
    return Number(updated.changes) === 1 ? row.email : null;
  }
  if (input.email && input.code) {
    const normalized = input.email.toLowerCase();
    const codeHash = sha256(`${normalized}:${input.code.trim()}`);
    const row = db.handle
      .prepare('SELECT id, email, expires_at, used_at FROM email_auth_tokens WHERE email = ? AND code_hash = ?')
      .get(normalized, codeHash) as { id: string; email: string; expires_at: string; used_at: string | null } | undefined;
    if (!row || row.used_at || Date.parse(row.expires_at) <= now) return null;
    const updated = db.handle.prepare('UPDATE email_auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso, row.id);
    return Number(updated.changes) === 1 ? row.email : null;
  }
  return null;
}

type CookieOpts = { httpOnly: boolean; secure: boolean; sameSite: 'lax'; path: string };

export function localAuthRouter(db: Db, cookieOpts: () => CookieOpts): express.Router {
  const router = express.Router();

  const finishSignIn = (req: express.Request, res: express.Response, user: User): string => {
    const opts = cookieOpts();
    const { token, maxAgeMs } = createSession(db, user.id);
    res.cookie(cookieName(SESSION_COOKIE, opts.secure), token, { ...opts, maxAge: maxAgeMs });
    const ret = readHostCookie(req.headers.cookie, RETURN_COOKIE);
    const back = safeReturn(ret ? decodeURIComponent(ret) : undefined);
    if (back) res.clearCookie(cookieName(RETURN_COOKIE, opts.secure), opts);
    return back ?? '/';
  };

  router.post('/api/auth/register', (req, res) => {
    if (!localAuthEnabled()) return res.status(404).json({ error: 'Local password sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!HANDLE.test(username)) {
      return res.status(400).json({ error: 'Handle must be 3 to 24 letters, digits or underscores' });
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters` });
    }
    let email: string | null = null;
    if (body.email !== undefined && body.email !== null && String(body.email).trim() !== '') {
      email = normalizeEmail(body.email);
      if (!email) return res.status(400).json({ error: 'Please enter a valid email address' });
      if (emailTaken(db, email)) return res.status(409).json({ error: 'An account with that email already exists' });
    }
    if (usernameTaken(db, username)) {
      return res.status(409).json({ error: 'That handle is taken' });
    }
    const user = createLocalUser(db, { username, password, email });
    const redirect = finishSignIn(req, res, user);
    res.status(201).json({
      user,
      account: accountIdOf(db, user.id),
      redirect,
    });
  });

  router.post('/api/auth/login', (req, res) => {
    if (!localAuthEnabled()) return res.status(404).json({ error: 'Local password sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const identifier =
      typeof body.identifier === 'string'
        ? body.identifier
        : typeof body.email === 'string'
          ? body.email
          : typeof body.username === 'string'
            ? body.username
            : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier.trim() || !password) {
      return res.status(400).json({ error: 'Username or email and password are required' });
    }
    const result = authenticateLocalUser(db, identifier, password);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    const redirect = finishSignIn(req, res, result.user);
    res.json({
      user: result.user,
      account: accountIdOf(db, result.user.id),
      redirect,
    });
  });

  router.post('/api/auth/password', (req, res) => {
    if (!localAuthEnabled()) return res.status(404).json({ error: 'Local password sign-in is disabled' });
    if (!req.user) return res.status(401).json({ error: 'Sign in required' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `New password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters` });
    }
    const row = db.handle.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as { password_hash: string | null } | undefined;
    if (!row) return res.status(404).json({ error: 'Account not found' });
    if (row.password_hash && !verifyPassword(currentPassword, row.password_hash)) {
      return res.status(403).json({ error: 'Current password is incorrect' });
    }
    db.handle.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.user.id);
    res.json({ ok: true });
  });

  router.post('/api/auth/email/start', async (req, res) => {
    if (!emailAuthEnabled()) return res.status(404).json({ error: 'Email sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = normalizeEmail(body.email);
    if (!email) return res.status(400).json({ error: 'Please enter a valid email address' });

    const issued = issueEmailAuthToken(db, email);
    const base = publicUrl() || `${req.protocol}://${req.get('host') ?? ''}`;
    const magicLink = `${base}/api/auth/email/verify?token=${encodeURIComponent(issued.token)}`;

    try {
      const sent = await sendAuthEmail({ to: email, code: issued.code, magicLink });
      const exposeDev =
        sent.delivery === 'console' &&
        process.env.NODE_ENV !== 'production' &&
        process.env.EXPOSE_DEV_EMAIL_CODE !== '0';
      res.json({
        ok: true,
        delivery: sent.delivery,
        expiresInSec: Math.round(EMAIL_TOKEN_TTL_MS / 1000),
        ...(exposeDev ? { devCode: issued.code, devLink: magicLink } : {}),
      });
    } catch (err) {
      console.error('[auth:email] delivery failed:', (err as Error).message);
      res.status(502).json({ error: 'Could not send sign-in email. Please try again shortly.' });
    }
  });

  router.post('/api/auth/email/verify', (req, res) => {
    if (!emailAuthEnabled()) return res.status(404).json({ error: 'Email sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
    const email = normalizeEmail(body.email) ?? undefined;
    const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined;

    if (!token && (!email || !code)) {
      return res.status(400).json({ error: 'Provide either token or both email and 6-digit code' });
    }
    const verifiedEmail = consumeEmailAuthToken(db, { token, email, code });
    if (!verifiedEmail) {
      return res.status(401).json({ error: 'Invalid or expired sign-in code' });
    }
    const upserted = upsertEmailUser(db, verifiedEmail);
    if (!upserted.ok) return res.status(upserted.status).json({ error: upserted.error });
    const redirect = finishSignIn(req, res, upserted.user);
    res.json({
      user: upserted.user,
      account: accountIdOf(db, upserted.user.id),
      redirect,
    });
  });

  router.get('/api/auth/email/verify', (req, res) => {
    const fail = (why: string) => res.redirect(`/login?error=${encodeURIComponent(why)}`);
    if (!emailAuthEnabled()) return fail('Email sign-in is disabled.');
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token) return fail('Sign-in link is missing its token.');
    const verifiedEmail = consumeEmailAuthToken(db, { token });
    if (!verifiedEmail) return fail('That sign-in link is invalid or has expired. Please request a new one.');
    const upserted = upsertEmailUser(db, verifiedEmail);
    if (!upserted.ok) return fail(upserted.error);
    const redirect = finishSignIn(req, res, upserted.user);
    res.redirect(redirect);
  });

  const parseMobileScopes = (raw: unknown): Scope[] | null => {
    if (raw === undefined || raw === null || raw === '') return [...MOBILE_DEFAULT_SCOPES];
    const parts = Array.isArray(raw)
      ? raw.filter((s): s is string => typeof s === 'string')
      : typeof raw === 'string'
        ? raw.split(' ').filter(Boolean)
        : null;
    if (!parts || parts.length === 0 || !parts.every(isScope)) return null;
    return [...new Set(parts)] as Scope[];
  };

  /** Native mobile sign-in: username/email + password -> revocable Bearer access + refresh tokens. */
  router.post('/api/auth/mobile/login', (req, res) => {
    if (!localAuthEnabled()) return res.status(404).json({ error: 'Local password sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const identifier =
      typeof body.identifier === 'string'
        ? body.identifier
        : typeof body.email === 'string'
          ? body.email
          : typeof body.username === 'string'
            ? body.username
            : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier.trim() || !password) {
      return res.status(400).json({ error: 'Username or email and password are required' });
    }
    const scopes = parseMobileScopes(body.scopes ?? body.scope);
    if (!scopes) return res.status(400).json({ error: 'One or more requested scopes are invalid' });
    const result = authenticateLocalUser(db, identifier, password);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    const tokens = issueDirectTokens(db, { userId: result.user.id, clientId: MOBILE_CLIENT_ID, scopes });
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    res.json({ ...tokens, user: result.user, account: accountIdOf(db, result.user.id) });
  });

  /** Native mobile registration: creates a local account and immediately returns Bearer tokens. */
  router.post('/api/auth/mobile/register', (req, res) => {
    if (!localAuthEnabled()) return res.status(404).json({ error: 'Local password sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!HANDLE.test(username)) {
      return res.status(400).json({ error: 'Handle must be 3 to 24 letters, digits or underscores' });
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters` });
    }
    let email: string | null = null;
    if (body.email !== undefined && body.email !== null && String(body.email).trim() !== '') {
      email = normalizeEmail(body.email);
      if (!email) return res.status(400).json({ error: 'Please enter a valid email address' });
      if (emailTaken(db, email)) return res.status(409).json({ error: 'An account with that email already exists' });
    }
    if (usernameTaken(db, username)) {
      return res.status(409).json({ error: 'That handle is taken' });
    }
    const scopes = parseMobileScopes(body.scopes ?? body.scope);
    if (!scopes) return res.status(400).json({ error: 'One or more requested scopes are invalid' });
    const user = createLocalUser(db, { username, password, email });
    const tokens = issueDirectTokens(db, { userId: user.id, clientId: MOBILE_CLIENT_ID, scopes });
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    res.status(201).json({ ...tokens, user, account: accountIdOf(db, user.id) });
  });

  /** Native mobile passwordless email verification: 6-digit OTP or magic token -> Bearer tokens. */
  router.post('/api/auth/mobile/email/verify', (req, res) => {
    if (!emailAuthEnabled()) return res.status(404).json({ error: 'Email sign-in is disabled' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
    const email = normalizeEmail(body.email) ?? undefined;
    const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined;
    if (!token && (!email || !code)) {
      return res.status(400).json({ error: 'Provide either token or both email and 6-digit code' });
    }
    const scopes = parseMobileScopes(body.scopes ?? body.scope);
    if (!scopes) return res.status(400).json({ error: 'One or more requested scopes are invalid' });
    const verifiedEmail = consumeEmailAuthToken(db, { token, email, code });
    if (!verifiedEmail) {
      return res.status(401).json({ error: 'Invalid or expired sign-in code' });
    }
    const upserted = upsertEmailUser(db, verifiedEmail);
    if (!upserted.ok) return res.status(upserted.status).json({ error: upserted.error });
    const tokens = issueDirectTokens(db, { userId: upserted.user.id, clientId: MOBILE_CLIENT_ID, scopes });
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    res.json({ ...tokens, user: upserted.user, account: accountIdOf(db, upserted.user.id) });
  });

  /** Rotate a native mobile refresh token for a fresh access + refresh pair. */
  router.post('/api/auth/mobile/refresh', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rt = typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
    if (!rt) return res.status(400).json({ error: 'refresh_token is required' });
    const rotated = refreshOAuthToken(db, { token: rt, clientId: MOBILE_CLIENT_ID });
    if ('error' in rotated) {
      return res.status(401).json({ error: rotated.description });
    }
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    res.json(rotated);
  });

  /** Revoke a native mobile session by its access or refresh token. */
  router.post('/api/auth/mobile/logout', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tok =
      (typeof body.refresh_token === 'string' && body.refresh_token.trim()) ||
      (typeof body.token === 'string' && body.token.trim()) ||
      '';
    if (tok) revokeByToken(db, tok, MOBILE_CLIENT_ID);
    res.json({ ok: true });
  });

  return router;
}
