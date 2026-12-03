import crypto from 'node:crypto';
import type { Db } from './db.js';

/**
 * "Connect an app": OAuth 2 (authorization code + PKCE) so a separate native
 * app can act for a PhotoScout user with scoped, revocable tokens.
 *
 * Apps are registered by the operator in OAUTH_CLIENTS, never by users. All are
 * public clients: no secret, so PKCE S256 is mandatory. Every secret handed out
 * (code, access token, refresh token) is stored as its SHA-256 only, as the
 * calendar link is, so a copy of the tables acts as nobody.
 */

export const SCOPES = {
  'events:read': 'See events, and who is going',
  'events:rsvp': 'Say you are going or interested, and star or hide events',
  'events:write': 'Create, edit and delete your community events',
  'spots:read': 'See spots and their photos',
  'spots:write': 'Create, edit and delete your spots, places and photos',
  'light:read': 'Calculate sun, moon, golden hour and shoot windows',
  'feeds:read': 'Read live feeds (weather, marine, planes, trains, rail, cameras, fires, aurora, geocode)',
  'routes:read': 'See rolling routes and road snapping',
  'routes:write': 'Create, edit and delete your rolling routes',
  'profile:read': 'Read your account status and settings',
} as const;
export type Scope = keyof typeof SCOPES;
export const isScope = (s: string): s is Scope => Object.hasOwn(SCOPES, s);

/**
 * Which requests a bearer token or API key may make, and under which scope.
 * Anything not listed is refused whatever its scopes: session-only routes
 * (account/key/app management, admin) keep requiring the browser session cookie.
 * Paths are matched as normalizePath gives them (lower case, no query, no trailing slash); HEAD counts as GET.
 */
const SCOPE_ROUTES: { scope: Scope; method: string; path: RegExp }[] = [
  // Events
  { scope: 'events:read', method: 'GET', path: /^\/api\/events$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/events\/[^/]+$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/events\/[^/]+\/rsvp$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/flyer\/[^/]+\/[^/]+$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/community-events$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/community-events\/[^/]+$/ },
  { scope: 'events:read', method: 'GET', path: /^\/api\/community-events\/[^/]+\/rsvp$/ },
  { scope: 'events:rsvp', method: 'PUT', path: /^\/api\/events\/[^/]+\/state$/ },
  { scope: 'events:rsvp', method: 'PUT', path: /^\/api\/events\/[^/]+\/rsvp$/ },
  { scope: 'events:rsvp', method: 'DELETE', path: /^\/api\/events\/[^/]+\/rsvp$/ },
  { scope: 'events:rsvp', method: 'PUT', path: /^\/api\/community-events\/[^/]+\/rsvp$/ },
  { scope: 'events:rsvp', method: 'DELETE', path: /^\/api\/community-events\/[^/]+\/rsvp$/ },
  { scope: 'events:write', method: 'POST', path: /^\/api\/community-events$/ },
  { scope: 'events:write', method: 'PATCH', path: /^\/api\/community-events\/[^/]+$/ },
  { scope: 'events:write', method: 'DELETE', path: /^\/api\/community-events\/[^/]+$/ },

  // Spots & Places
  { scope: 'spots:read', method: 'GET', path: /^\/api\/places$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/places\/[^/]+$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/spots$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/spots\/[^/]+$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/spots\/[^/]+\/photos$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/photos\/[^/]+\/(file|thumb)$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/places$/ },
  { scope: 'spots:write', method: 'PATCH', path: /^\/api\/places\/[^/]+$/ },
  { scope: 'spots:write', method: 'DELETE', path: /^\/api\/places\/[^/]+$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/spots$/ },
  { scope: 'spots:write', method: 'PATCH', path: /^\/api\/spots\/[^/]+$/ },
  { scope: 'spots:write', method: 'DELETE', path: /^\/api\/spots\/[^/]+$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/spots\/[^/]+\/photos$/ },
  { scope: 'spots:write', method: 'PATCH', path: /^\/api\/photos\/[^/]+$/ },
  { scope: 'spots:write', method: 'DELETE', path: /^\/api\/photos\/[^/]+$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/suggestions$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/candidates\/[^/]+\/promote$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/candidates\/[^/]+\/enrich$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/spots\/[^/]+\/enrich$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/places\/[^/]+\/enrich$/ },
  { scope: 'spots:write', method: 'POST', path: /^\/api\/import$/ },
  { scope: 'spots:read', method: 'GET', path: /^\/api\/export\.(geojson|gpx)$/ },

  // Sun / Moon / Lighting / Shoot Plan
  { scope: 'light:read', method: 'GET', path: /^\/api\/light$/ },
  { scope: 'light:read', method: 'GET', path: /^\/api\/light\/bearing$/ },
  { scope: 'light:read', method: 'GET', path: /^\/api\/spots\/[^/]+\/light$/ },
  { scope: 'light:read', method: 'GET', path: /^\/api\/spots\/[^/]+\/shoot-plan$/ },

  // Live feeds & overlays
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/weather$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/weather\/wind-grid$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/marine$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/planes$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/planes\/[^/]+\/info$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/rail$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/trains$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/trains\/status$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/trains\/passes$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/spots\/[^/]+\/(trains|freight|commons|nearby)$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/places\/[^/]+\/nearby$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/cameras$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/cameras\/[^/]+\/image$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/fires$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/aurora$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/buildings$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/roads$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/candidates$/ },
  { scope: 'feeds:read', method: 'GET', path: /^\/api\/geocode$/ },

  // Rolling Routes
  { scope: 'routes:read', method: 'GET', path: /^\/api\/routes$/ },
  { scope: 'routes:read', method: 'GET', path: /^\/api\/routes\/[^/]+$/ },
  { scope: 'routes:read', method: 'GET', path: /^\/api\/route$/ },
  { scope: 'routes:write', method: 'POST', path: /^\/api\/routes$/ },
  { scope: 'routes:write', method: 'PATCH', path: /^\/api\/routes\/[^/]+$/ },
  { scope: 'routes:write', method: 'DELETE', path: /^\/api\/routes\/[^/]+$/ },

  // Profile / discovery
  { scope: 'profile:read', method: 'GET', path: /^\/api\/auth\/status$/ },
  { scope: 'profile:read', method: 'GET', path: /^\/api\/settings$/ },
  { scope: 'profile:read', method: 'GET', path: /^\/api\/version$/ },
];

/** The scope a bearer request needs, or null when no scope opens that route to apps at all. */
export function scopeFor(method: string, normalizedPath: string): Scope | null {
  const m = method === 'HEAD' ? 'GET' : method;
  return SCOPE_ROUTES.find((r) => r.method === m && r.path.test(normalizedPath))?.scope ?? null;
}

// --- registered apps -----------------------------------------------------------

export interface Client { clientId: string; name: string; redirectUris: string[] }

/** `OAUTH_CLIENTS='[{"clientId":"convoyage","name":"Convoyage","redirectUris":["convoyage://oauth"]}]'`. Bad entries are dropped. */
export function parseClients(raw: string | undefined): Client[] {
  if (!raw?.trim()) return [];
  let list: unknown;
  try { list = JSON.parse(raw); } catch { console.error('[oauth] OAUTH_CLIENTS is not valid JSON; no apps can connect'); return []; }
  if (!Array.isArray(list)) return [];
  const out: Client[] = [];
  for (const c of list as Record<string, unknown>[]) {
    const uris = Array.isArray(c?.redirectUris) ? (c.redirectUris as unknown[]).filter((u): u is string => typeof u === 'string' && validRedirectUri(u)) : [];
    if (typeof c?.clientId !== 'string' || !/^[\w.-]{1,100}$/.test(c.clientId) || typeof c.name !== 'string' || !c.name.trim() || !uris.length) continue;
    out.push({ clientId: c.clientId, name: c.name.trim().slice(0, 60), redirectUris: uris });
  }
  return out;
}

/** Absolute, no fragment; a custom scheme is fine, but never one a page could run. */
function validRedirectUri(u: string): boolean {
  try {
    const url = new URL(u);
    return !url.hash && !/^(javascript|data|vbscript|file|blob):$/.test(url.protocol);
  } catch { return false; }
}

export const findClient = (id: string): Client | undefined => parseClients(process.env.OAUTH_CLIENTS).find((c) => c.clientId === id);

// --- secrets --------------------------------------------------------------------

export const hashSecret = (v: string): string => crypto.createHash('sha256').update(v).digest('hex');
const secret = (prefix: string): string => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_MS = 3600_000;
export const REFRESH_TTL_MS = 90 * 24 * 3600_000;

export function newScopes(raw: string): Scope[] | null {
  const parts = [...new Set(raw.split(' ').filter(Boolean))];
  return parts.length && parts.every(isScope) ? (parts as Scope[]) : null;
}

/** S256 only: BASE64URL(SHA-256(verifier)). */
export function challengeOf(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}
export const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

// --- codes, grants and tokens ------------------------------------------------------

const iso = (ms: number): string => new Date(ms).toISOString();

export function issueCode(db: Db, a: { userId: string; clientId: string; redirectUri: string; scopes: Scope[]; challenge: string }, now = Date.now()): string {
  db.handle.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').run(iso(now - 3600_000));
  const code = secret('psc');
  db.handle
    .prepare('INSERT INTO oauth_codes (code_hash, user_id, client_id, redirect_uri, scopes, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(hashSecret(code), a.userId, a.clientId, a.redirectUri, a.scopes.join(' '), a.challenge, iso(now + CODE_TTL_MS));
  return code;
}

export interface TokenPair { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string }

function mintTokens(db: Db, grantId: string, scopes: string, now: number): TokenPair {
  const access = secret('psat');
  const refresh = secret('psrt');
  const ins = db.handle.prepare('INSERT INTO oauth_tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)');
  ins.run(hashSecret(access), grantId, 'access', iso(now + ACCESS_TTL_MS));
  ins.run(hashSecret(refresh), grantId, 'refresh', iso(now + REFRESH_TTL_MS));
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: scopes };
}

export type TokenError = { error: 'invalid_grant' | 'invalid_request'; description: string };

/**
 * Spend a code for a grant and its first tokens. The code is burned before
 * anything else is checked about the verifier, so guessing at it gets one try.
 * Spending a code a second time ends the grant it made.
 */
export function exchangeCode(
  db: Db,
  a: { code: string; clientId: string; redirectUri: string; verifier: string },
  now = Date.now()
): TokenPair | TokenError {
  const bad = (description: string): TokenError => ({ error: 'invalid_grant', description });
  const hash = hashSecret(a.code);
  const row = db.handle.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(hash) as
    { user_id: string; client_id: string; redirect_uri: string; scopes: string; code_challenge: string; expires_at: string; grant_id: string | null } | undefined;
  if (!row) return bad('Unknown or expired code');
  if (row.grant_id) { revokeGrant(db, row.grant_id); return bad('Code already used'); }
  // Burn it: one conditional update, so two racing requests cannot both win.
  const burned = db.handle.prepare("UPDATE oauth_codes SET grant_id = 'spent' WHERE code_hash = ? AND grant_id IS NULL").run(hash);
  if (Number(burned.changes) !== 1) return bad('Code already used');
  if (Date.parse(row.expires_at) <= now) return bad('Unknown or expired code');
  if (row.client_id !== a.clientId) return bad('Code was issued to another app');
  if (row.redirect_uri !== a.redirectUri) return bad('redirect_uri does not match');
  if (!VERIFIER.test(a.verifier)) return bad('Bad code_verifier');
  const expected = Buffer.from(row.code_challenge);
  const got = Buffer.from(challengeOf(a.verifier));
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return bad('code_verifier does not match');
  const user = db.handle.prepare('SELECT banned FROM users WHERE id = ?').get(row.user_id) as { banned: number } | undefined;
  if (!user || user.banned === 1) return bad('Account unavailable');

  // Connecting again replaces the earlier grant of the same app: one row per person and app.
  const old = db.handle.prepare('SELECT id FROM oauth_grants WHERE user_id = ? AND client_id = ?').all(row.user_id, row.client_id) as { id: string }[];
  for (const g of old) revokeGrant(db, g.id);
  const grantId = crypto.randomUUID();
  db.handle.prepare('INSERT INTO oauth_grants (id, user_id, client_id, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(grantId, row.user_id, row.client_id, row.scopes, iso(now));
  db.handle.prepare('UPDATE oauth_codes SET grant_id = ? WHERE code_hash = ?').run(grantId, hash);
  return mintTokens(db, grantId, row.scopes, now);
}

/**
 * Rotate: the refresh token is spent and a new pair issued. Presenting a
 * spent one means two parties hold it, so the whole grant ends.
 */
export function refresh(db: Db, a: { token: string; clientId: string }, now = Date.now()): TokenPair | TokenError {
  const bad = (description: string): TokenError => ({ error: 'invalid_grant', description });
  const hash = hashSecret(a.token);
  const row = db.handle.prepare(
    `SELECT t.grant_id, t.expires_at, t.used_at, g.client_id, g.scopes, u.banned
       FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id LEFT JOIN users u ON u.id = g.user_id
      WHERE t.token_hash = ? AND t.kind = 'refresh'`
  ).get(hash) as { grant_id: string; expires_at: string; used_at: string | null; client_id: string; scopes: string; banned: number | null } | undefined;
  if (!row || row.client_id !== a.clientId) return bad('Unknown refresh token');
  if (row.used_at) { revokeGrant(db, row.grant_id); return bad('Refresh token already used; the connection has been ended'); }
  if (Date.parse(row.expires_at) <= now || row.banned !== 0) return bad('Unknown refresh token');
  const spent = db.handle.prepare('UPDATE oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(iso(now), hash);
  if (Number(spent.changes) !== 1) { revokeGrant(db, row.grant_id); return bad('Refresh token already used; the connection has been ended'); }
  // The old access tokens go with it; spent refresh tokens stay, to be recognised if replayed.
  db.handle.prepare("DELETE FROM oauth_tokens WHERE grant_id = ? AND kind = 'access'").run(row.grant_id);
  db.handle.prepare("DELETE FROM oauth_tokens WHERE grant_id = ? AND kind = 'refresh' AND used_at IS NOT NULL AND token_hash <> ? AND expires_at <= ?").run(row.grant_id, hash, iso(now));
  return mintTokens(db, row.grant_id, row.scopes, now);
}

export function revokeGrant(db: Db, grantId: string): void {
  db.handle.prepare('DELETE FROM oauth_tokens WHERE grant_id = ?').run(grantId);
  db.handle.prepare('DELETE FROM oauth_grants WHERE id = ?').run(grantId);
}

/** Every app connection of one person: suspending or deleting the account calls this. */
export function revokeUserGrants(db: Db, userId: string): void {
  const ids = db.handle.prepare('SELECT id FROM oauth_grants WHERE user_id = ?').all(userId) as { id: string }[];
  for (const g of ids) revokeGrant(db, g.id);
  db.handle.prepare('DELETE FROM oauth_codes WHERE user_id = ?').run(userId);
}

/** RFC 7009: whatever token this is, if it is this app's, its grant ends. Unknown tokens are not an error. */
export function revokeByToken(db: Db, token: string, clientId: string): void {
  const row = db.handle.prepare('SELECT t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.token_hash = ?')
    .get(hashSecret(token)) as { grant_id: string; client_id: string } | undefined;
  if (row && row.client_id === clientId) revokeGrant(db, row.grant_id);
}

export interface BearerAuth { userId: string; role: 'admin' | 'moderator' | 'contributor'; scopes: Scope[]; grantId: string }

/** Who an access token acts for, read fresh each time: a suspended or removed user, or a revoked grant, gives null. */
export function bearerUser(db: Db, token: string, now = Date.now()): BearerAuth | null {
  if (!/^psat_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const r = db.handle.prepare(
    `SELECT t.expires_at, g.id AS grant_id, g.scopes, g.last_used_at, u.id AS user_id, u.role, u.banned
       FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
      WHERE t.token_hash = ? AND t.kind = 'access'`
  ).get(hashSecret(token)) as
    { expires_at: string; grant_id: string; scopes: string; last_used_at: string | null; user_id: string; role: BearerAuth['role']; banned: number } | undefined;
  if (!r || r.banned === 1 || Date.parse(r.expires_at) <= now) return null;
  // Not on every request: once a minute is enough for "last used".
  if (!r.last_used_at || Date.parse(r.last_used_at) < now - 60_000) {
    db.handle.prepare('UPDATE oauth_grants SET last_used_at = ? WHERE id = ?').run(iso(now), r.grant_id);
  }
  return { userId: r.user_id, role: r.role, scopes: r.scopes.split(' ').filter(isScope), grantId: r.grant_id };
}

export const MOBILE_CLIENT_ID = 'photoscout-mobile';
export const MOBILE_DEFAULT_SCOPES: readonly Scope[] = Object.keys(SCOPES) as Scope[];

/**
 * Mint revocable OAuth access + refresh tokens directly for a first-party
 * native mobile sign-in (local password or email OTP) without requiring
 * operator-registered `OAUTH_CLIENTS`. Each device sign-in creates its own
 * grant row so it appears in Settings -> Connected Apps and can be revoked
 * independently.
 */
export function issueDirectTokens(
  db: Db,
  a: { userId: string; clientId?: string; scopes?: readonly Scope[] },
  now = Date.now(),
): TokenPair {
  const clientId = a.clientId || MOBILE_CLIENT_ID;
  const scopes = (a.scopes && a.scopes.length > 0 ? a.scopes : MOBILE_DEFAULT_SCOPES).join(' ');
  const grantId = crypto.randomUUID();
  db.handle
    .prepare('INSERT INTO oauth_grants (id, user_id, client_id, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(grantId, a.userId, clientId, scopes, iso(now));
  return mintTokens(db, grantId, scopes, now);
}

export interface ConnectedApp { id: string; clientId: string; name: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null }

export function listConnectedApps(db: Db, userId: string): ConnectedApp[] {
  const rows = db.handle.prepare('SELECT id, client_id, scopes, created_at, last_used_at FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as { id: string; client_id: string; scopes: string; created_at: string; last_used_at: string | null }[];
  return rows.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    name: r.client_id === MOBILE_CLIENT_ID ? 'PhotoScout Mobile' : (findClient(r.client_id)?.name ?? r.client_id),
    scopes: r.scopes.split(' ').filter(isScope),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

/** Ends one of this person's own grants; false when it is not theirs. */
export function revokeOwnGrant(db: Db, userId: string, grantId: string): boolean {
  const own = db.handle.prepare('SELECT 1 FROM oauth_grants WHERE id = ? AND user_id = ?').get(grantId, userId);
  if (!own) return false;
  revokeGrant(db, grantId);
  return true;
}
