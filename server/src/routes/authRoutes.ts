import express from 'express';
import type { Db } from '../db.js';
import {
  HANDLE, OAUTH_COOKIE, SESSION_COOKIE, cookieName, isStaff, readHostCookie, requireAdmin, secureEqual,
} from '../auth.js';
import {
  accountIdOf, createSession, deleteSession, deleteUser, findUserById, listUsers, setProfile, setUserBanned, setUserRole, setUsername, upsertOAuthUser, usernameTaken,
} from '../authStore.js';
import { parseProfile } from '../bodyLimits.js';
import { authConfigView, configuredProviders, generateCodeVerifier, generateState, provider, updateCredentials } from '../oauth.js';
import { accessConfigView, publicReads, setPublicReads } from '../access.js';
import { applySettingsUpdate, getSettings, memberSettings, publicSettings } from '../settings.js';
import { geocode, GeocoderBusyError } from '../geocode.js';
import { versionInfo } from '../version.js';
import { RETURN_COOKIE, safeReturn } from '../connectRoutes.js';
import { emailAuthEnabled, localAuthEnabled, userAuthDetails } from '../localAuth.js';
import { syncEngineAreas } from '../events/areas.js';
import { syncCrawler } from '../events/sources/crawler.js';
import { forgetEventList } from '../events.js';
import { tasks } from '../tasks/tasks.js';

const MINUTE = 60_000;

export interface CookieOptionsLike {
  httpOnly: boolean;
  readonly secure: boolean;
  sameSite: 'lax';
  path: string;
}

export function authAndSettingsRouter(db: Db, secureCookie: CookieOptionsLike): express.Router {
  const router = express.Router();

  // --- auth -------------------------------------------------------------------

  router.get('/api/auth/status', (req, res) => {
    const user = req.user ? findUserById(db, req.user.id) : null;
    const authMeta = req.user ? userAuthDetails(db, req.user.id) : { email: null, hasPassword: false };
    res.json({
      authed: Boolean(req.user),
      user,
      account: req.user ? accountIdOf(db, req.user.id) : null,
      email: authMeta.email,
      hasPassword: authMeta.hasPassword,
      providers: configuredProviders(db),
      localAuth: localAuthEnabled(),
      emailAuth: emailAuthEnabled(),
      publicReads: publicReads(db),
    });
  });

  router.get('/api/auth/:provider/start', (req, res) => {
    const p = provider(db, req.params.provider);
    if (!p) return res.status(404).json({ error: 'That sign-in is not set up' });
    const state = generateState();
    const verifier = generateCodeVerifier();
    res.cookie(cookieName(OAUTH_COOKIE, secureCookie.secure), `${req.params.provider}.${state}.${verifier}`, { ...secureCookie, maxAge: 10 * MINUTE });
    res.redirect(p.authorizationUrl(state, verifier).toString());
  });

  router.get('/api/auth/:provider/callback', async (req, res) => {
    const fail = (why: string) => res.redirect(`/login?error=${encodeURIComponent(why)}`);
    const [name, state, verifier] = (readHostCookie(req.headers.cookie, OAUTH_COOKIE) ?? '').split('.');
    res.clearCookie(cookieName(OAUTH_COOKIE, secureCookie.secure), secureCookie);
    const p = provider(db, req.params.provider);
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const returned = typeof req.query.state === 'string' ? req.query.state : '';
    if (!p || !code || !state || !verifier || name !== req.params.provider || !secureEqual(returned, state)) {
      return fail('Sign-in could not be completed. Please try again.');
    }
    try {
      const profile = await p.profile(code, verifier);
      const user = upsertOAuthUser(db, { provider: req.params.provider, ...profile });
      if (user.banned) return fail('This account has been suspended.');
      const { token, maxAgeMs } = createSession(db, user.id);
      res.cookie(cookieName(SESSION_COOKIE, secureCookie.secure), token, { ...secureCookie, maxAge: maxAgeMs });
      const back = safeReturn(readHostCookie(req.headers.cookie, RETURN_COOKIE));
      if (back) res.clearCookie(cookieName(RETURN_COOKIE, secureCookie.secure), secureCookie);
      res.redirect(back ?? '/');
    } catch (err) {
      console.error(`[auth] ${req.params.provider} sign-in failed:`, (err as Error).message);
      fail('Sign-in could not be completed. Please try again.');
    }
  });

  router.post('/api/auth/logout', (req, res) => {
    deleteSession(db, readHostCookie(req.headers.cookie, SESSION_COOKIE));
    res.clearCookie(cookieName(SESSION_COOKIE, secureCookie.secure), secureCookie);
    res.json({ ok: true });
  });

  router.patch('/api/auth/me', (req, res) => {
    const username = (req.body as { username?: unknown } | undefined)?.username;
    const profile = parseProfile(req.body ?? {});
    if (!profile.ok) return res.status(400).json({ error: profile.error });
    if (username === undefined && profile.value.bio === undefined && profile.value.instagram === undefined) {
      return res.status(400).json({ error: 'Send a handle, a bio or an Instagram handle' });
    }
    if (username !== undefined) {
      if (typeof username !== 'string' || !HANDLE.test(username)) {
        return res.status(400).json({ error: 'A handle is 3 to 24 letters, digits or underscores' });
      }
      const me = findUserById(db, req.user!.id);
      if (me && me.username.toLowerCase() !== username.toLowerCase() && usernameTaken(db, username)) {
        return res.status(409).json({ error: 'That handle is taken' });
      }
      setUsername(db, req.user!.id, username);
    }
    setProfile(db, req.user!.id, profile.value);
    res.json(findUserById(db, req.user!.id));
  });

  // --- users (admin) -----------------------------------------------------------

  router.get('/api/users', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(listUsers(db));
  });

  router.patch('/api/users/:id', (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ error: 'Admins only' });
    const target = findUserById(db, req.params.id);
    if (!target) return res.status(404).json({ error: 'No such user' });
    const { role, banned } = (req.body ?? {}) as { role?: unknown; banned?: unknown };
    if (req.user!.role === 'moderator' && (role !== undefined || target.role !== 'contributor')) {
      return res.status(403).json({ error: 'Moderators can only suspend or reinstate contributors' });
    }
    const self = req.params.id === req.user!.id;
    if (role !== undefined) {
      if (role !== 'admin' && role !== 'moderator' && role !== 'contributor') return res.status(400).json({ error: 'role must be admin, moderator or contributor' });
      if (self) return res.status(400).json({ error: 'Cannot change your own role' });
      setUserRole(db, req.params.id, role);
    }
    if (banned !== undefined) {
      if (typeof banned !== 'boolean') return res.status(400).json({ error: 'banned must be true or false' });
      if (self) return res.status(400).json({ error: 'Cannot suspend your own account' });
      setUserBanned(db, req.params.id, banned);
    }
    res.json(findUserById(db, req.params.id));
  });

  router.delete('/api/users/:id', (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (req.params.id === req.user!.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    deleteUser(db, req.params.id);
    res.json({ ok: true });
  });

  router.get('/api/auth-config', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(authConfigView(db));
  });

  router.put('/api/auth-config/:provider', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const refused = updateCredentials(db, req.params.provider, (req.body ?? {}) as Record<string, unknown>);
    if (refused) return res.status(400).json({ error: refused });
    res.json(authConfigView(db));
  });

  router.get('/api/settings/access', (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(accessConfigView(db));
  });

  router.put('/api/settings/access', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const value = (req.body as { publicReads?: unknown } | undefined)?.publicReads;
    if (typeof value !== 'boolean') return res.status(400).json({ error: 'publicReads must be true or false' });
    if (accessConfigView(db).source === 'env') return res.status(409).json({ error: 'Set by PUBLIC_READS in the environment — change it there' });
    setPublicReads(db, value);
    res.json(accessConfigView(db));
  });

  // --- settings -----------------------------------------------------------------

  router.get('/api/settings', (req, res) => {
    const settings = getSettings(db);
    res.json(req.user?.role === 'admin' ? publicSettings(settings) : memberSettings(settings));
  });

  router.put('/api/settings', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { settings, keyChanged, areasChanged } = applySettingsUpdate(db, (req.body ?? {}) as Record<string, unknown>);
    if (areasChanged) {
      void syncCrawler(syncEngineAreas(settings));
      forgetEventList();
    }
    if (keyChanged && settings.tfnswApiKey) {
      void (async () => {
        for (const name of ['trains-static-nswtrains', 'trains-static-sydneytrains']) {
          await tasks.run(name, { force: true }).catch(() => {});
        }
      })();
    }
    res.json(publicSettings(settings));
  });

  // --- geocode / version --------------------------------------------------------

  router.get('/api/geocode', async (req, res, next) => {
    try {
      const q = String(req.query.q ?? '').trim();
      if (!q) return res.json([]);
      res.json(await geocode(db, q));
    } catch (err) {
      if (err instanceof GeocoderBusyError) return res.status(503).json({ error: 'Geocoder busy, try again shortly' });
      next(err);
    }
  });

  router.get('/api/version', (_req, res) => res.json(versionInfo()));

  return router;
}
