import crypto from 'node:crypto';
import express from 'express';
import type { Db } from './db.js';
import { hashSecret, isScope, SCOPES, type Scope } from './connect.js';

/**
 * Personal API keys (`ps_live_...`) for direct API-first access (native mobile
 * clients, scripts, automations). Keys are SHA-256 hashed at rest and scoped to
 * the same capability set as OAuth connected apps.
 */

export const API_KEY_PREFIX = 'ps_live_';
export const MAX_KEYS_PER_USER = 20;
const KEY_RE = /^ps_live_[A-Za-z0-9_-]{43}$/;

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface CreatedApiKey extends ApiKeySummary {
  /** Shown once on creation; never recoverable afterwards. */
  key: string;
}

export interface ApiKeyAuth {
  userId: string;
  role: 'admin' | 'moderator' | 'contributor';
  scopes: Scope[];
  keyId: string;
}

export function createApiKey(
  db: Db,
  userId: string,
  opts: { name: string; scopes: Scope[]; expiresInDays?: number | null },
  now = Date.now(),
): CreatedApiKey {
  const count = (db.handle.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?').get(userId) as { n: number }).n;
  if (count >= MAX_KEYS_PER_USER) {
    throw new Error(`You can have at most ${MAX_KEYS_PER_USER} active API keys`);
  }
  const id = crypto.randomUUID();
  const raw = `${API_KEY_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const prefix = raw.slice(0, 14);
  const createdAt = new Date(now).toISOString();
  const expiresAt =
    opts.expiresInDays != null && opts.expiresInDays > 0
      ? new Date(now + opts.expiresInDays * 86_400_000).toISOString()
      : null;

  db.handle
    .prepare(
      'INSERT INTO api_keys (id, user_id, name, key_hash, prefix, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, userId, opts.name, hashSecret(raw), prefix, opts.scopes.join(' '), createdAt, expiresAt);

  return {
    id,
    name: opts.name,
    prefix,
    scopes: opts.scopes,
    createdAt,
    lastUsedAt: null,
    expiresAt,
    key: raw,
  };
}

export function listApiKeys(db: Db, userId: string): ApiKeySummary[] {
  const rows = db.handle
    .prepare('SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as {
      id: string;
      name: string;
      prefix: string;
      scopes: string;
      created_at: string;
      last_used_at: string | null;
      expires_at: string | null;
    }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scopes: r.scopes.split(' ').filter(isScope),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    expiresAt: r.expires_at,
  }));
}

export function revokeApiKey(db: Db, userId: string, keyId: string): boolean {
  const res = db.handle.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').run(keyId, userId);
  return Number(res.changes) > 0;
}

export function revokeUserApiKeys(db: Db, userId: string): void {
  db.handle.prepare('DELETE FROM api_keys WHERE user_id = ?').run(userId);
}

/** Resolve a personal API key to its active user and scopes, or null if invalid/expired/banned. */
export function apiKeyUser(db: Db, rawKey: string, now = Date.now()): ApiKeyAuth | null {
  if (!KEY_RE.test(rawKey)) return null;
  const r = db.handle
    .prepare(
      `SELECT k.id AS key_id, k.scopes, k.last_used_at, k.expires_at, u.id AS user_id, u.role, u.banned
         FROM api_keys k JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = ?`,
    )
    .get(hashSecret(rawKey)) as
    | {
        key_id: string;
        scopes: string;
        last_used_at: string | null;
        expires_at: string | null;
        user_id: string;
        role: ApiKeyAuth['role'];
        banned: number;
      }
    | undefined;
  if (!r || r.banned === 1) return null;
  if (r.expires_at && Date.parse(r.expires_at) <= now) return null;
  if (!r.last_used_at || Date.parse(r.last_used_at) < now - 60_000) {
    db.handle.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), r.key_id);
  }
  return {
    userId: r.user_id,
    role: r.role,
    scopes: r.scopes.split(' ').filter(isScope),
    keyId: r.key_id,
  };
}

/** Session-only router mounted at `/api/api-keys`. */
export function apiKeyRouter(db: Db): express.Router {
  const router = express.Router();

  router.get('/', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first' });
    res.json({ keys: listApiKeys(db, req.user.id), availableScopes: SCOPES });
  });

  router.post('/', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
      return res.status(400).json({ error: 'name must be 1 to 60 characters' });
    }
    const rawScopes = Array.isArray(body.scopes)
      ? body.scopes
      : typeof body.scopes === 'string'
        ? body.scopes.split(' ').filter(Boolean)
        : null;
    if (!rawScopes || rawScopes.length === 0 || !rawScopes.every((s): s is Scope => typeof s === 'string' && isScope(s))) {
      return res.status(400).json({ error: `scopes must be a non-empty list of: ${Object.keys(SCOPES).join(', ')}` });
    }
    const scopes = [...new Set(rawScopes)];
    let expiresInDays: number | null = null;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
      const d = Number(body.expiresInDays);
      if (!Number.isInteger(d) || d < 1 || d > 365) {
        return res.status(400).json({ error: 'expiresInDays must be an integer between 1 and 365' });
      }
      expiresInDays = d;
    }
    try {
      const created = createApiKey(db, req.user.id, { name, scopes, expiresInDays });
      res.status(201).json(created);
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  });

  router.delete('/:id', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first' });
    if (!revokeApiKey(db, req.user.id, req.params.id)) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  });

  return router;
}
