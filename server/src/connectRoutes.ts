import express from 'express';
import { Db } from './db.js';
import { SESSION_COOKIE, cookieName, normalizePath, readHostCookie, secureEqual } from './auth.js';
import { findUserById, sessionUser } from './authStore.js';
import { publicUrl } from './oauth.js';
import {
  CHALLENGE, SCOPES, Scope, bearerUser, exchangeCode, findClient, issueCode, listConnectedApps, newScopes, refresh,
  revokeByToken, revokeOwnGrant, scopeFor, type Client,
} from './connect.js';
import { API_KEY_PREFIX, apiKeyUser } from './apiKeys.js';
import crypto from 'node:crypto';

/** Where a person who was not signed in is sent back to after signing in (see the sign-in callback in app.ts). */
export const RETURN_COOKIE = '__Host-ps_return';
const CONSENT_COOKIE = '__Host-ps_consent';

type CookieOpts = { httpOnly: boolean; secure: boolean; sameSite: 'lax'; path: string };

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Bearer tokens on /api.
 *
 * A request with an Authorization header acts as the token's user and ONLY as
 * that: the cookie is not read, so a bearer request never mixes in an ambient
 * credential. It is let through only for the routes SCOPE_ROUTES (connect.ts)
 * maps to a scope the token holds; anything else is refused whatever the token
 * is, so a connected app cannot reach settings, admin, uploads or the rest.
 * The user is looked up fresh each time, so a suspended or deleted account's
 * tokens stop working at once.
 */
export function bearerAuth(db: Db): express.RequestHandler {
  return (req, res, next) => {
    const authHeader = req.headers.authorization;
    const apiKeyHeader = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : undefined;
    if (authHeader === undefined && !apiKeyHeader) return next();

    let token: string | null = null;
    if (authHeader !== undefined) {
      const m = /^Bearer\s+(\S+)$/i.exec(authHeader);
      token = m ? m[1] : null;
    } else if (apiKeyHeader) {
      token = apiKeyHeader;
    }

    const auth = token
      ? token.startsWith(API_KEY_PREFIX)
        ? apiKeyUser(db, token)
        : bearerUser(db, token)
      : null;
    if (!auth) {
      res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({ error: 'Invalid or expired access token' });
    }
    const need = scopeFor(req.method, normalizePath(req.baseUrl + req.path));
    if (!need) {
      res.set('WWW-Authenticate', 'Bearer error="insufficient_scope"');
      return res.status(403).json({ error: 'Connected apps cannot use this endpoint' });
    }
    if (!auth.scopes.includes(need)) {
      res.set('WWW-Authenticate', `Bearer error="insufficient_scope", scope="${need}"`);
      return res.status(403).json({ error: `This token lacks the ${need} scope` });
    }
    req.user = { id: auth.userId, role: auth.role };
    req.bearer = true;
    next();
  };
}

export function connectRouters(db: Db, cookieOpts: () => CookieOpts, limits: { authorize: express.RequestHandler; token: express.RequestHandler }) {
  const oauth = express.Router();
  oauth.use(express.urlencoded({ extended: false, limit: '16kb' }));
  oauth.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }); next(); });

  const page = (res: express.Response, status: number, title: string, body: string, formAction = "'self'") => {
    // The sign-in pages' CSP only lets a form go to this site; the decision form ends in a redirect to the app, which counts too.
    res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`);
    res.status(status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:10vh auto;padding:0 1rem;color:#1b1f23;background:#fff}
@media(prefers-color-scheme:dark){body{color:#e6e8ea;background:#14171a}button{border-color:#555}}
ul{padding-left:1.2rem}.row{display:flex;gap:.75rem;margin-top:1.5rem}button{flex:1;font:inherit;padding:.6rem;border-radius:.4rem;border:1px solid #bbb;cursor:pointer;background:transparent;color:inherit}
button.allow{background:#1a6fe0;border-color:#1a6fe0;color:#fff}small{opacity:.7}</style></head><body>${body}</body></html>`);
  };

  interface AuthRequest { client: Client; redirectUri: string; scopes: Scope[]; state: string; challenge: string }
  type Checked = { ok: true; value: AuthRequest } | { ok: false; page: string } | { ok: false; redirect: string };

  /** The client and redirect_uri are checked first and never redirected to when wrong; every other fault goes back to the app. */
  function check(p: Record<string, unknown>): Checked {
    const client = findClient(str(p.client_id));
    const redirectUri = str(p.redirect_uri);
    if (!client) return { ok: false, page: 'This app is not registered with PhotoScout.' };
    if (!client.redirectUris.includes(redirectUri)) return { ok: false, page: 'This app asked to return to an address it has not registered.' };
    const state = str(p.state).slice(0, 500);
    const back = (error: string, description: string): Checked => {
      const u = new URL(redirectUri);
      u.searchParams.set('error', error);
      u.searchParams.set('error_description', description);
      if (state) u.searchParams.set('state', state);
      return { ok: false, redirect: u.toString() };
    };
    if (str(p.response_type) !== 'code') return back('unsupported_response_type', 'response_type must be code');
    if (str(p.code_challenge_method) !== 'S256' || !CHALLENGE.test(str(p.code_challenge))) return back('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    const scopes = newScopes(str(p.scope));
    if (!scopes) return back('invalid_scope', `scope must be one or more of: ${Object.keys(SCOPES).join(' ')}`);
    return { ok: true, value: { client, redirectUri, scopes, state, challenge: str(p.code_challenge) } };
  }

  /** The CSP source that lets the decision form finish at the app's redirect address. */
  const formAction = (redirectUri: string): string => {
    const u = new URL(redirectUri);
    return `'self' ${/^https?:$/.test(u.protocol) ? u.origin : u.protocol}`;
  };

  const signedIn = (req: express.Request) => sessionUser(db, readHostCookie(req.headers.cookie, SESSION_COOKIE));

  oauth.get('/authorize', limits.authorize, (req, res) => {
    const checked = check(req.query);
    if (!checked.ok) return 'page' in checked ? page(res, 400, 'Cannot connect', `<h1>Cannot connect</h1><p>${esc(checked.page)}</p>`) : res.redirect(checked.redirect);
    const user = signedIn(req);
    const opts = cookieOpts();
    if (!user) {
      // Sign in, and the callback brings the browser back here (it only accepts a path that starts with /oauth/authorize?).
      res.cookie(cookieName(RETURN_COOKIE, opts.secure), req.originalUrl, { ...opts, maxAge: 10 * 60_000 });
      return res.redirect('/login');
    }
    const { client, redirectUri, scopes, state, challenge } = checked.value;
    const csrf = crypto.randomBytes(24).toString('base64url');
    res.cookie(cookieName(CONSENT_COOKIE, opts.secure), csrf, { ...opts, maxAge: 10 * 60_000 });
    const hidden = (k: string, v: string) => `<input type="hidden" name="${k}" value="${esc(v)}">`;
    const name = findUserById(db, user.id)?.username ?? '';
    page(res, 200, `Connect ${client.name}`, `<h1>Connect ${esc(client.name)}?</h1>
<p><strong>${esc(client.name)}</strong> wants to use your PhotoScout account (${esc(name)}). It will be able to:</p>
<ul>${scopes.map((s) => `<li>${esc(SCOPES[s])}</li>`).join('')}</ul>
<p><small>You can disconnect it at any time under Settings. Signing out does not disconnect it.</small></p>
<form method="post" action="/oauth/authorize">${hidden('csrf', csrf)}${hidden('client_id', client.clientId)}${hidden('redirect_uri', redirectUri)}${hidden('response_type', 'code')}${hidden('scope', scopes.join(' '))}${hidden('state', state)}${hidden('code_challenge', challenge)}${hidden('code_challenge_method', 'S256')}
<div class="row"><button type="submit" name="decision" value="deny">Deny</button><button type="submit" name="decision" value="allow" class="allow">Allow</button></div></form>`, formAction(redirectUri));
  });

  oauth.post('/authorize', limits.authorize, (req, res) => {
    // CSRF: this site's own Origin, and the random value this browser was given with the page (a cookie another site cannot set or send).
    const opts = cookieOpts();
    const cookie = readHostCookie(req.headers.cookie, CONSENT_COOKIE) ?? '';
    const sent = str(req.body?.csrf);
    if (req.headers.origin !== publicUrl() || !cookie || !sent || !secureEqual(cookie, sent)) {
      return page(res, 403, 'Cannot connect', '<h1>Cannot connect</h1><p>This request did not come from the PhotoScout consent page. Start again from the app.</p>');
    }
    res.clearCookie(cookieName(CONSENT_COOKIE, opts.secure), opts);
    const checked = check(req.body ?? {});
    if (!checked.ok) return 'page' in checked ? page(res, 400, 'Cannot connect', `<h1>Cannot connect</h1><p>${esc(checked.page)}</p>`) : res.redirect(303, checked.redirect);
    const user = signedIn(req);
    if (!user) return page(res, 401, 'Sign in', '<h1>Signed out</h1><p>Your session ended. Start again from the app.</p>');
    const { client, redirectUri, scopes, state, challenge } = checked.value;
    const u = new URL(redirectUri);
    if (state) u.searchParams.set('state', state);
    if (req.body.decision !== 'allow') {
      u.searchParams.set('error', 'access_denied');
      return res.redirect(303, u.toString());
    }
    u.searchParams.set('code', issueCode(db, { userId: user.id, clientId: client.clientId, redirectUri, scopes, challenge }));
    res.redirect(303, u.toString());
  });

  const fail = (res: express.Response, status: number, error: string, description: string) =>
    res.status(status).json({ error, error_description: description });

  oauth.post('/token', limits.token, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const client = findClient(str(b.client_id));
    if (!client) return fail(res, 401, 'invalid_client', 'Unknown client_id');
    const grant = str(b.grant_type);
    let out;
    if (grant === 'authorization_code') {
      if (!str(b.code) || !str(b.redirect_uri) || !str(b.code_verifier)) return fail(res, 400, 'invalid_request', 'code, redirect_uri and code_verifier are required');
      out = exchangeCode(db, { code: str(b.code), clientId: client.clientId, redirectUri: str(b.redirect_uri), verifier: str(b.code_verifier) });
    } else if (grant === 'refresh_token') {
      if (!str(b.refresh_token)) return fail(res, 400, 'invalid_request', 'refresh_token is required');
      out = refresh(db, { token: str(b.refresh_token), clientId: client.clientId });
    } else {
      return fail(res, 400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
    }
    if ('error' in out) return fail(res, 400, out.error, out.description);
    res.json(out);
  });

  /** RFC 7009. Always 200 for a registered app, whether or not the token was live. Revoking either token ends the whole connection. */
  oauth.post('/revoke', limits.token, (req, res) => {
    const client = findClient(str(req.body?.client_id));
    if (!client) return fail(res, 401, 'invalid_client', 'Unknown client_id');
    const token = str(req.body?.token);
    if (token) revokeByToken(db, token, client.clientId);
    res.status(200).json({});
  });

  // Behind the same gate as the rest of /api, and not on the bearer list: managing connections takes the cookie session.
  const apps = express.Router();
  apps.get('/', (req, res) => res.json(listConnectedApps(db, req.user!.id)));
  apps.delete('/:id', (req, res) => {
    if (!revokeOwnGrant(db, req.user!.id, req.params.id)) return res.status(404).json({ error: 'No such connected app' });
    res.json({ ok: true });
  });

  return { oauth, apps };
}

/** Whether the return cookie holds something safe to go back to. */
export const safeReturn = (v: string | undefined): string | null => (v && /^\/oauth\/authorize\?[\x21-\x7e]*$/.test(v) ? v : null);
