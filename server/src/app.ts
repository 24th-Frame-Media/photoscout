import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from 'helmet';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { db } from './db.js';
import {
  SessionUser, needsAuth, originAllowed, readHostCookie, SESSION_COOKIE,
} from './auth.js';
import { sessionUser } from './authStore.js';
import { bodyProblem } from './bodyLimits.js';
import { publicUrl } from './oauth.js';
import { corsDecision, readOrigins } from './cors.js';
import { publicReads } from './access.js';
import { getSettings } from './settings.js';
import { docsRouter } from './docsRoutes.js';
import { lightRouter } from './lightRoutes.js';
import { locationEnrichRouter } from './locationEnrichRoutes.js';
import { routing } from './routing.js';
import { mountPlugins } from './plugins/routes.js';
import { pluginRuntime } from './plugins/host.js';
import { bearerAuth, connectRouters } from './connectRoutes.js';
import { apiKeyRouter } from './apiKeys.js';
import { localAuthRouter } from './localAuth.js';
import { authAndSettingsRouter } from './routes/authRoutes.js';
import { spotsRouter } from './routes/spotsRoutes.js';
import { transferAndAdminRouter } from './routes/transferRoutes.js';
import { feedsRouter } from './routes/feedsRoutes.js';
import { eventsAndCalendarRouter } from './routes/eventsRoutes.js';
import { routesAndModerationRouter } from './routes/routesAndModerationRoutes.js';
import { shootsRouter } from './routes/shootsRoutes.js';

declare global {
  namespace Express {
    interface Request {
      user: SessionUser | null;
      /** True when `user` came from a connected app's bearer token rather than the session cookie. */
      bearer?: boolean;
    }
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');

function trustProxySetting(raw: string | undefined): boolean | number | string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  if (value === 'true' || value === 'false') return value === 'true';
  return value;
}
const trustProxy = trustProxySetting(process.env.TRUST_PROXY);
if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

// --- headers ----------------------------------------------------------------

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'connect-src': ["'self'", 'https:'],
        'worker-src': ["'self'", 'blob:'],
        'media-src': ["'self'", 'https:'],
        'manifest-src': ["'self'"],
        'font-src': ["'self'", 'data:', 'https:'],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
);

app.use(express.json({ limit: '2mb' }));

// --- CORS, the session, the origin check, the limits, then the gate ----------

app.use('/api', (req, res, next) => {
  const decision = corsDecision(
    {
      origin: req.headers.origin,
      method: req.method,
      path: req.baseUrl + req.path,
      requestMethod: req.headers['access-control-request-method'] as string | undefined,
    },
    readOrigins(getSettings(db).corsOrigins),
    publicReads(db)
  );
  if (decision) {
    res.vary(decision.vary);
    res.set(decision.headers);
    if (decision.preflight) return res.sendStatus(204);
  }
  next();
});

app.use('/api', bearerAuth(db));

app.use('/api', (req, _res, next) => {
  if (!req.bearer) req.user = sessionUser(db, readHostCookie(req.headers.cookie, SESSION_COOKIE));
  next();
});

app.use('/api', (req, res, next) => {
  if (req.bearer) return next();
  if (originAllowed(req.method, req.headers.origin, publicUrl())) return next();
  // Allow dev/LAN access (e.g. http://172.x.x.x:5174 via Vite proxy) when Origin host matches Host header.
  const origin = req.headers.origin;
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  if (origin && host) {
    try {
      const u = new URL(origin);
      if (u.host === host && (u.protocol === 'http:' || u.protocol === 'https:')) return next();
    } catch { /* ignore invalid origin */ }
  }
  res.status(403).json({ error: 'Cross-site request refused' });
});

const limitKey = (req: express.Request): string => (req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip ?? ''));
const limit = (windowMs: number, max: number, what: string) =>
  rateLimit({
    windowMs,
    limit: max,
    keyGenerator: limitKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => process.env.RATE_LIMITS === 'off',
    message: { error: `Too many ${what} — slow down and try again shortly` },
  });

const MINUTE = 60_000;
app.use('/api', limit(MINUTE, 600, 'requests'));
app.use(/^\/api\/auth\/([^/]+\/(start|callback)|register|login|email\/(start|verify)|mobile\/(login|register|email\/verify|refresh))$/, limit(10 * MINUTE, 40, 'sign-in attempts'));
const oauthLimits = { authorize: limit(MINUTE, 30, 'connection requests'), token: limit(MINUTE, 30, 'token requests') };
const secureCookie = {
  httpOnly: true,
  get secure() {
    return publicUrl().startsWith('https:');
  },
  sameSite: 'lax' as const,
  path: '/',
};
const connect = connectRouters(db, () => secureCookie, oauthLimits);
app.use('/oauth', connect.oauth);
app.use('/api', (req, res, next) =>
  req.method === 'GET' || req.method === 'HEAD' ? next() : writeLimit(req, res, next)
);
const writeLimit = limit(MINUTE, 90, 'changes');
const upstreamLimit = limit(MINUTE, 60, 'lookups');
app.use(
  ['/api/geocode', '/api/route', '/api/planes', '/api/weather', '/api/marine', '/api/buildings', '/api/roads', '/api/roadworks', '/api/cameras', '/api/candidates', '/api/plugins/media.24thframe.radio-garden'],
  upstreamLimit
);
app.use(/^\/api\/(spots|places)\/[^/]+\/(nearby|commons|trains)$/, upstreamLimit);
const uploadLimit = limit(10 * MINUTE, 60, 'uploads');

app.use('/api', (req, res, next) => {
  if (!needsAuth(req.method, req.baseUrl + req.path, (id, method, rest) => pluginRuntime.isPublicRoute(id, method, rest), publicReads(db))) return next();
  if (req.user) return next();
  res.status(401).json({ error: 'Sign in required' });
});

app.use('/api/connected-apps', connect.apps);
app.use('/api/api-keys', apiKeyRouter(db));

app.use(['/api/places', '/api/spots', '/api/routes'], (req, res, next) => {
  if (req.method !== 'POST' && req.method !== 'PATCH') return next();
  const problem = bodyProblem((req.body ?? {}) as Record<string, unknown>);
  if (problem) return res.status(400).json({ error: problem });
  next();
});

// --- domain routers ---------------------------------------------------------

app.use(localAuthRouter(db, () => secureCookie));
app.use(authAndSettingsRouter(db, secureCookie));
app.use(docsRouter());
app.use(routing);
app.use(lightRouter(db));
app.use(locationEnrichRouter(db));
app.use(spotsRouter(db, uploadLimit));
app.use(transferAndAdminRouter(db));
app.use(feedsRouter(db));
app.use(eventsAndCalendarRouter(db));
app.use(routesAndModerationRouter(db));
app.use(shootsRouter(db));

mountPlugins(app, pluginRuntime, { kv: { get: (k) => db.getKv(k), set: (k, v) => db.setKv(k, v) } });

// --- 404 + error handling, then the built frontend --------------------------

app.use('/api', (req, res) => {
  res.status(404).json({ error: `Unknown endpoint: ${req.method} ${req.baseUrl}${req.path}` });
});

app.use('/api', (err: Error & { status?: number }, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  const status = err.status ?? 500;
  if (err instanceof SyntaxError && status === 400) return res.status(400).json({ error: 'Invalid JSON' });
  if (status >= 500) console.error(`[api] ${req.method} ${req.originalUrl}:`, err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message || 'Bad request' });
});

const webDist = path.resolve(__dirname, '../../web/dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist, {
    setHeaders: (res, file) => { if (path.basename(file) === 'sw.js') res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

export { app };
