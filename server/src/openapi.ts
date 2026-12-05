import { SCOPES } from './connect.js';
import { versionInfo } from './version.js';

type JsonObj = Record<string, unknown>;

const errRef = { $ref: '#/components/schemas/ErrorResponse' };
const jsonContent = (schema: JsonObj) => ({ 'application/json': { schema } });

function op(opts: {
  tag: string;
  summary: string;
  description?: string;
  scope?: keyof typeof SCOPES | 'session' | 'public';
  parameters?: JsonObj[];
  requestBody?: JsonObj;
  responses?: Record<string, JsonObj>;
}): JsonObj {
  const security =
    opts.scope === 'public'
      ? []
      : opts.scope === 'session'
        ? [{ cookieAuth: [] }]
        : [{ cookieAuth: [] }, { bearerAuth: [] }, { apiKeyAuth: [] }];

  return {
    tags: [opts.tag],
    summary: opts.summary,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.scope && opts.scope !== 'public' && opts.scope !== 'session' ? { 'x-scope': opts.scope } : {}),
    security,
    ...(opts.parameters?.length ? { parameters: opts.parameters } : {}),
    ...(opts.requestBody ? { requestBody: opts.requestBody } : {}),
    responses: {
      ...(opts.responses ?? { '200': { description: 'OK' } }),
      '401': { description: 'Authentication required or token invalid', content: jsonContent(errRef) },
    },
  };
}

const qParam = (name: string, type: string, description: string, required = false): JsonObj => ({
  name,
  in: 'query',
  required,
  description,
  schema: { type },
});

const pParam = (name: string, description: string): JsonObj => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string' },
});

/** Build the OpenAPI 3.1.0 contract for PhotoScout's API-first backend. */
export function buildOpenApiSpec(serverUrl = ''): JsonObj {
  const ver = versionInfo();
  const scopeRows = Object.entries(SCOPES)
    .map(([k, v]) => `- \`${k}\`: ${v}`)
    .join('\n');

  return {
    openapi: '3.1.0',
    info: {
      title: 'PhotoScout API',
      version: ver.version || '0.4.0',
      description: [
        'API-first backend for photography spots, places, events, astronomical time-of-day lighting, rolling routes, and live environmental feeds.',
        '',
        '### Authentication',
        '- **Browser session cookie** (`__Host-ps_session`): used by the web UI after Google or Discord sign-in.',
        '- **OAuth 2.0 (PKCE S256)**: for native iOS/Android and companion apps via `/oauth/authorize` and `/oauth/token` (`Authorization: Bearer psat_...`).',
        '- **Personal API Keys**: create scoped keys in Settings (`POST /api/api-keys`) and pass via `Authorization: Bearer ps_live_...` or `X-API-Key: ps_live_...`.',
        '',
        '### Available Scopes',
        scopeRows,
      ].join('\n'),
    },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    tags: [
      { name: 'Spots & Places', description: 'First-class photography spots, places, photos, and suggestions' },
      { name: 'Lighting & Shoot Planning', description: 'Sun/moon positions, golden/blue hour bands, bearing alignments, and ranked shoot windows' },
      { name: 'Events & Calendar', description: 'Discovered events, community meets/cruises, shortlists, RSVPs, and iCal feeds' },
      { name: 'Rolling Routes', description: 'Saved sprint/circuit rolling-shot routes and OSRM road snapping' },
      { name: 'Live Feeds', description: 'Weather, marine, aircraft, NSW trains, rail, cameras, RFS fires, aurora, and OSM layers' },
      { name: 'Auth & API Keys', description: 'Session status, personal API keys, OAuth connected apps, and settings' },
      { name: 'Import, Export & Shares', description: 'GeoJSON/GPX import/export and shareable bundles' },
    ],
    components: {
      securitySchemes: {
        cookieAuth: { type: 'apiKey', in: 'cookie', name: '__Host-ps_session' },
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'OAuth access token (psat_...) or Personal API Key (ps_live_...)' },
        apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'Personal API Key (ps_live_...)' },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: { error: { type: 'string' } },
        },
        GoodTimes: {
          type: 'object',
          properties: {
            phases: { type: 'array', items: { type: 'string', enum: ['sunrise', 'golden_am', 'day', 'golden_pm', 'sunset', 'blue', 'night', 'astro'] } },
            months: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 12 } },
            days: { type: 'string', enum: ['any', 'weekday', 'weekend'] },
            conditions: { type: 'array', items: { type: 'string' } },
            eventKeywords: { type: 'array', items: { type: 'string' } },
            avoid: { type: 'string' },
            notes: { type: 'string' },
          },
        },
        Spot: {
          type: 'object',
          required: ['id', 'name', 'lat', 'lng', 'visibility'],
          properties: {
            id: { type: 'string' },
            placeId: { type: ['string', 'null'] },
            ownerId: { type: ['string', 'null'] },
            name: { type: 'string' },
            notes: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            tags: { type: 'array', items: { type: 'string' } },
            facingDeg: { type: ['number', 'null'] },
            fovDeg: { type: ['number', 'null'] },
            goodTimes: { $ref: '#/components/schemas/GoodTimes' },
            visibility: { type: 'string', enum: ['private', 'unlisted', 'public'] },
            coverThumbUrl: { type: ['string', 'null'] },
            coverImageUrl: { type: ['string', 'null'], description: 'Remote cover fallback (Wikimedia Commons) when the spot has no uploaded photo' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        Place: {
          type: 'object',
          required: ['id', 'name', 'lat', 'lng', 'visibility'],
          properties: {
            id: { type: 'string' },
            ownerId: { type: ['string', 'null'] },
            name: { type: 'string' },
            notes: { type: 'string' },
            access: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            outline: { type: ['object', 'null'] },
            visibility: { type: 'string', enum: ['private', 'unlisted', 'public'] },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        LightSummary: {
          type: 'object',
          properties: {
            lat: { type: 'number' },
            lng: { type: 'number' },
            at: { type: 'string', format: 'date-time' },
            date: { type: 'string', example: '2026-11-24' },
            tzOffsetMin: { type: 'integer' },
            phase: { type: 'string' },
            phaseLabel: { type: 'string' },
            sun: { type: 'object', properties: { azimuthDeg: { type: 'number' }, altitudeDeg: { type: 'number' } } },
            moon: { type: 'object', properties: { azimuthDeg: { type: 'number' }, altitudeDeg: { type: 'number' } } },
            moonPhase: { type: 'object', properties: { fraction: { type: 'number' }, phase: { type: 'number' }, name: { type: 'string' } } },
            sunriseSunset: { type: 'object' },
            dayPhases: { type: 'array', items: { type: 'object' } },
            moonUp: { type: 'array', items: { type: 'object' } },
          },
        },
        SpotLightSummary: {
          allOf: [
            { $ref: '#/components/schemas/LightSummary' },
            {
              type: 'object',
              properties: {
                spotId: { type: 'string' },
                facingDeg: { type: ['number', 'null'] },
                goodNow: { type: 'boolean' },
                nextGoodWindow: { type: ['object', 'null'] },
                alignments: { type: 'array', items: { type: 'object' } },
              },
            },
          ],
        },
        SpotShootPlan: {
          type: 'object',
          properties: {
            spotId: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            from: { type: 'string', format: 'date-time' },
            days: { type: 'integer' },
            tzOffsetMin: { type: 'integer' },
            goodNow: { type: 'boolean' },
            weatherIncluded: { type: 'boolean' },
            windows: { type: 'array', items: { type: 'object' } },
          },
        },
        EventItem: {
          type: 'object',
          properties: {
            group: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            startTime: { type: ['string', 'null'] },
            endTime: { type: ['string', 'null'] },
            venueName: { type: 'string' },
            address: { type: 'string' },
            locality: { type: 'string' },
            lat: { type: ['number', 'null'] },
            lng: { type: ['number', 'null'] },
            imageUrl: { type: 'string' },
            category: { type: 'string' },
            vehicles: { type: 'array', items: { type: 'string' } },
            disciplines: { type: 'array', items: { type: 'string' } },
            priceText: { type: 'string' },
            photoScore: { type: ['number', 'null'] },
            starred: { type: 'boolean' },
            hidden: { type: 'boolean' },
          },
        },
        Route: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            type: { type: 'string', enum: ['sprint', 'circuit'] },
            vertices: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
            waypoints: { type: ['array', 'null'] },
            snap: { type: 'boolean' },
            staging: { type: ['object', 'null'] },
            notes: { type: 'string' },
            visibility: { type: 'string', enum: ['private', 'unlisted', 'public'] },
          },
        },
        ApiKeySummary: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            prefix: { type: 'string' },
            scopes: { type: 'array', items: { type: 'string' } },
            createdAt: { type: 'string', format: 'date-time' },
            lastUsedAt: { type: ['string', 'null'] },
            expiresAt: { type: ['string', 'null'] },
          },
        },
      },
    },
    paths: {
      // --- Spots & Places ---
      '/api/spots': {
        get: op({
          tag: 'Spots & Places',
          summary: 'List photography spots',
          scope: 'spots:read',
          parameters: [
            qParam('bbox', 'string', 'Bounding box: south,west,north,east'),
            qParam('near', 'string', 'Center coordinate: lat,lng'),
            qParam('radiusKm', 'number', 'Radius in kilometres when near is set'),
            qParam('placeId', 'string', 'Filter spots belonging to a place id'),
          ],
          responses: { '200': { description: 'Array of visible spots', content: jsonContent({ type: 'array', items: { $ref: '#/components/schemas/Spot' } }) } },
        }),
        post: op({
          tag: 'Spots & Places',
          summary: 'Create a photography spot',
          scope: 'spots:write',
          requestBody: { required: true, content: jsonContent({ $ref: '#/components/schemas/Spot' }) },
          responses: { '201': { description: 'Created spot', content: jsonContent({ $ref: '#/components/schemas/Spot' }) } },
        }),
      },
      '/api/spots/{id}': {
        get: op({
          tag: 'Spots & Places',
          summary: 'Get one spot by id',
          scope: 'spots:read',
          parameters: [pParam('id', 'Spot ID')],
          responses: { '200': { description: 'Spot details', content: jsonContent({ $ref: '#/components/schemas/Spot' }) } },
        }),
        patch: op({
          tag: 'Spots & Places',
          summary: 'Update a spot',
          scope: 'spots:write',
          parameters: [pParam('id', 'Spot ID')],
          requestBody: { required: true, content: jsonContent({ $ref: '#/components/schemas/Spot' }) },
          responses: { '200': { description: 'Updated spot', content: jsonContent({ $ref: '#/components/schemas/Spot' }) } },
        }),
        delete: op({
          tag: 'Spots & Places',
          summary: 'Delete a spot',
          scope: 'spots:write',
          parameters: [pParam('id', 'Spot ID')],
          responses: { '200': { description: 'Deleted' } },
        }),
      },
      '/api/spots/{id}/photos': {
        get: op({
          tag: 'Spots & Places',
          summary: 'List photos for a spot',
          scope: 'spots:read',
          parameters: [pParam('id', 'Spot ID')],
        }),
        post: op({
          tag: 'Spots & Places',
          summary: 'Upload a photo to a spot',
          scope: 'spots:write',
          parameters: [pParam('id', 'Spot ID')],
          responses: { '201': { description: 'Uploaded photo metadata' } },
        }),
      },
      '/api/places': {
        get: op({
          tag: 'Spots & Places',
          summary: 'List places',
          scope: 'spots:read',
          responses: { '200': { description: 'Array of visible places', content: jsonContent({ type: 'array', items: { $ref: '#/components/schemas/Place' } }) } },
        }),
        post: op({
          tag: 'Spots & Places',
          summary: 'Create a place',
          scope: 'spots:write',
          requestBody: { required: true, content: jsonContent({ $ref: '#/components/schemas/Place' }) },
          responses: { '201': { description: 'Created place', content: jsonContent({ $ref: '#/components/schemas/Place' }) } },
        }),
      },
      '/api/places/{id}': {
        get: op({
          tag: 'Spots & Places',
          summary: 'Get one place by id',
          scope: 'spots:read',
          parameters: [pParam('id', 'Place ID')],
          responses: { '200': { description: 'Place details', content: jsonContent({ $ref: '#/components/schemas/Place' }) } },
        }),
        patch: op({
          tag: 'Spots & Places',
          summary: 'Update a place',
          scope: 'spots:write',
          parameters: [pParam('id', 'Place ID')],
        }),
        delete: op({
          tag: 'Spots & Places',
          summary: 'Delete a place',
          scope: 'spots:write',
          parameters: [pParam('id', 'Place ID')],
        }),
      },

      // --- Lighting & Shoot Planning ---
      '/api/light': {
        get: op({
          tag: 'Lighting & Shoot Planning',
          summary: 'Sun, moon, golden/blue hour, and full day light bands for any coordinate',
          scope: 'light:read',
          parameters: [
            qParam('lat', 'number', 'Latitude (-90..90)', true),
            qParam('lng', 'number', 'Longitude (-180..180)', true),
            qParam('at', 'string', 'ISO-8601 timestamp for instantaneous sun/moon position (defaults to now)'),
            qParam('date', 'string', 'Local calendar date YYYY-MM-DD for day phases'),
            qParam('tzOffsetMin', 'integer', 'Client timezone offset in minutes east of UTC (e.g. 660 for AEDT)'),
          ],
          responses: { '200': { description: 'Astronomical lighting summary', content: jsonContent({ $ref: '#/components/schemas/LightSummary' }) } },
        }),
      },
      '/api/light/bearing': {
        get: op({
          tag: 'Lighting & Shoot Planning',
          summary: 'Find dates when sunrise/sunset aligns with an exact compass bearing',
          scope: 'light:read',
          parameters: [
            qParam('lat', 'number', 'Latitude', true),
            qParam('lng', 'number', 'Longitude', true),
            qParam('bearing', 'number', 'Target compass bearing in degrees (0-360)', true),
            qParam('phase', 'string', 'sunrise, sunset, or both (default: both)'),
            qParam('start', 'string', 'Start date YYYY-MM-DD (default: today)'),
            qParam('days', 'integer', 'Number of days to search (1-366, default: 365)'),
            qParam('limit', 'integer', 'Maximum hits returned (1-60, default: 8)'),
            qParam('tzOffsetMin', 'integer', 'Timezone offset in minutes east of UTC'),
          ],
        }),
      },
      '/api/spots/{id}/light': {
        get: op({
          tag: 'Lighting & Shoot Planning',
          summary: 'Spot-specific lighting, good-now status, next good window, and sun/moon alignments',
          scope: 'light:read',
          parameters: [
            pParam('id', 'Spot ID'),
            qParam('at', 'string', 'ISO-8601 timestamp (defaults to now)'),
            qParam('date', 'string', 'Local date YYYY-MM-DD'),
            qParam('days', 'integer', 'Lookahead days for nextGoodWindow (1-30, default: 7)'),
            qParam('alignments', 'integer', 'Number of upcoming sun/moon alignments (1-20, default: 3)'),
            qParam('tzOffsetMin', 'integer', 'Timezone offset in minutes east of UTC'),
          ],
          responses: { '200': { description: 'Spot lighting report', content: jsonContent({ $ref: '#/components/schemas/SpotLightSummary' }) } },
        }),
      },
      '/api/spots/{id}/shoot-plan': {
        get: op({
          tag: 'Lighting & Shoot Planning',
          summary: 'Ranked upcoming shoot windows for a spot',
          description: 'Scores upcoming light windows using spot good times, sun/moon alignment with facingDeg, and optional Open-Meteo weather (when weather=1 and authenticated).',
          scope: 'light:read',
          parameters: [
            pParam('id', 'Spot ID'),
            qParam('from', 'string', 'ISO-8601 start timestamp (defaults to now)'),
            qParam('days', 'integer', 'Days to scan (1-30, default: 7)'),
            qParam('limit', 'integer', 'Max windows returned (1-50, default: 20)'),
            qParam('weather', 'boolean', 'Set weather=1 to include Open-Meteo cloud/rain/wind scoring (requires auth)'),
            qParam('tzOffsetMin', 'integer', 'Timezone offset in minutes east of UTC'),
          ],
          responses: { '200': { description: 'Ranked shoot windows', content: jsonContent({ $ref: '#/components/schemas/SpotShootPlan' }) } },
        }),
      },

      // --- Events & Calendar ---
      '/api/events': {
        get: op({
          tag: 'Events & Calendar',
          summary: 'List upcoming photography-worthy events',
          scope: 'events:read',
          responses: { '200': { description: 'Upcoming events', content: jsonContent({ type: 'array', items: { $ref: '#/components/schemas/EventItem' } }) } },
        }),
      },
      '/api/events/{group}': {
        get: op({
          tag: 'Events & Calendar',
          summary: 'Get one event by group id',
          scope: 'events:read',
          parameters: [pParam('group', 'Event group key')],
        }),
      },
      '/api/events/{group}/state': {
        put: op({
          tag: 'Events & Calendar',
          summary: 'Star or hide an event for the signed-in user',
          scope: 'events:rsvp',
          parameters: [pParam('group', 'Event group key')],
        }),
      },
      '/api/events/{group}/rsvp': {
        get: op({ tag: 'Events & Calendar', summary: 'Get event RSVP summary', scope: 'events:read', parameters: [pParam('group', 'Event group key')] }),
        put: op({ tag: 'Events & Calendar', summary: 'Set your RSVP status', scope: 'events:rsvp', parameters: [pParam('group', 'Event group key')] }),
        delete: op({ tag: 'Events & Calendar', summary: 'Clear your RSVP', scope: 'events:rsvp', parameters: [pParam('group', 'Event group key')] }),
      },
      '/api/community-events': {
        get: op({ tag: 'Events & Calendar', summary: 'List community meets and cruises', scope: 'events:read' }),
        post: op({ tag: 'Events & Calendar', summary: 'Create a community event', scope: 'events:write', responses: { '201': { description: 'Created community event' } } }),
      },
      '/api/community-events/{id}': {
        get: op({ tag: 'Events & Calendar', summary: 'Get one community event', scope: 'events:read', parameters: [pParam('id', 'Community event ID')] }),
        patch: op({ tag: 'Events & Calendar', summary: 'Update a community event', scope: 'events:write', parameters: [pParam('id', 'Community event ID')] }),
        delete: op({ tag: 'Events & Calendar', summary: 'Delete a community event', scope: 'events:write', parameters: [pParam('id', 'Community event ID')] }),
      },

      // --- Rolling Routes ---
      '/api/routes': {
        get: op({
          tag: 'Rolling Routes',
          summary: 'List saved rolling-shot routes',
          scope: 'routes:read',
          responses: { '200': { description: 'Array of routes', content: jsonContent({ type: 'array', items: { $ref: '#/components/schemas/Route' } }) } },
        }),
        post: op({ tag: 'Rolling Routes', summary: 'Create a rolling route', scope: 'routes:write', responses: { '201': { description: 'Created route' } } }),
      },
      '/api/routes/{id}': {
        get: op({ tag: 'Rolling Routes', summary: 'Get one rolling route', scope: 'routes:read', parameters: [pParam('id', 'Route ID')] }),
        patch: op({ tag: 'Rolling Routes', summary: 'Update a rolling route', scope: 'routes:write', parameters: [pParam('id', 'Route ID')] }),
        delete: op({ tag: 'Rolling Routes', summary: 'Delete a rolling route', scope: 'routes:write', parameters: [pParam('id', 'Route ID')] }),
      },
      '/api/route': {
        get: op({
          tag: 'Rolling Routes',
          summary: 'Snap rolling-route waypoints to roads via OSRM',
          scope: 'routes:read',
          parameters: [qParam('coords', 'string', 'Semicolon-separated lng,lat pairs (2-25 points)', true)],
        }),
      },

      // --- Live Feeds ---
      '/api/weather': {
        get: op({
          tag: 'Live Feeds',
          summary: 'Hourly Open-Meteo weather & cloud forecast',
          scope: 'feeds:read',
          parameters: [qParam('lat', 'number', 'Latitude', true), qParam('lng', 'number', 'Longitude', true)],
        }),
      },
      '/api/marine': {
        get: op({
          tag: 'Live Feeds',
          summary: 'Coastal tides and swell forecast',
          scope: 'feeds:read',
          parameters: [qParam('lat', 'number', 'Latitude', true), qParam('lng', 'number', 'Longitude', true)],
        }),
      },
      '/api/planes': {
        get: op({
          tag: 'Live Feeds',
          summary: 'Live aircraft near a coordinate',
          scope: 'feeds:read',
          parameters: [
            qParam('lat', 'number', 'Latitude', true),
            qParam('lng', 'number', 'Longitude', true),
            qParam('nm', 'number', 'Search radius in nautical miles'),
          ],
        }),
      },
      '/api/trains': {
        get: op({ tag: 'Live Feeds', summary: 'Predicted NSW passenger train positions', scope: 'feeds:read', parameters: [qParam('at', 'string', 'ISO timestamp')] }),
      },
      '/api/rail': {
        get: op({ tag: 'Live Feeds', summary: 'Cached OSM rail network GeoJSON', scope: 'feeds:read' }),
      },
      '/api/cameras': {
        get: op({ tag: 'Live Feeds', summary: 'NSW live traffic cameras', scope: 'feeds:read' }),
      },
      '/api/fires': {
        get: op({ tag: 'Live Feeds', summary: 'NSW RFS fire incidents', scope: 'feeds:read' }),
      },
      '/api/aurora': {
        get: op({ tag: 'Live Feeds', summary: 'NOAA planetary Kp index for aurora', scope: 'feeds:read' }),
      },
      '/api/geocode': {
        get: op({ tag: 'Live Feeds', summary: 'Search places/addresses via Nominatim', scope: 'feeds:read', parameters: [qParam('q', 'string', 'Search query', true)] }),
      },

      // --- Auth & API Keys ---
      '/api/version': {
        get: op({ tag: 'Auth & API Keys', summary: 'Server build version', scope: 'public' }),
      },
      '/api/auth/status': {
        get: op({ tag: 'Auth & API Keys', summary: 'Current session user, email/local auth flags, and OAuth providers', scope: 'profile:read' }),
      },
      '/api/auth/register': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Create a local account with handle, optional email, and password',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['username', 'password'],
              properties: {
                username: { type: 'string', minLength: 3, maxLength: 24 },
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 8, maxLength: 128 },
              },
            }),
          },
          responses: { '201': { description: 'Account created and session cookie issued' } },
        }),
      },
      '/api/auth/login': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Sign in with local username or email and password',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['identifier', 'password'],
              properties: {
                identifier: { type: 'string', description: 'Username or email address' },
                password: { type: 'string' },
              },
            }),
          },
        }),
      },
      '/api/auth/password': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Change or set your local account password (session only)',
          scope: 'session',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['newPassword'],
              properties: {
                currentPassword: { type: 'string' },
                newPassword: { type: 'string', minLength: 8, maxLength: 128 },
              },
            }),
          },
        }),
      },
      '/api/auth/email/start': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Send a single-use 6-digit sign-in code and magic link to an email address',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['email'],
              properties: { email: { type: 'string', format: 'email' } },
            }),
          },
        }),
      },
      '/api/auth/email/verify': {
        get: op({
          tag: 'Auth & API Keys',
          summary: 'Complete magic-link email sign-in and redirect into the app',
          scope: 'public',
          parameters: [qParam('token', 'string', 'Single-use magic link token', true)],
        }),
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Verify a 6-digit email sign-in code or magic token and start a session',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                code: { type: 'string', description: '6-digit code' },
                token: { type: 'string', description: 'Alternative single-use magic token' },
              },
            }),
          },
        }),
      },
      '/api/auth/mobile/login': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Native mobile sign-in with username/email + password returning revocable Bearer + refresh tokens',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['identifier', 'password'],
              properties: {
                identifier: { type: 'string', description: 'Username or email' },
                password: { type: 'string' },
                scopes: { type: 'array', items: { type: 'string' } },
              },
            }),
          },
        }),
      },
      '/api/auth/mobile/register': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Native mobile account registration returning revocable Bearer + refresh tokens',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['username', 'password'],
              properties: {
                username: { type: 'string' },
                password: { type: 'string', minLength: 8 },
                email: { type: 'string', format: 'email' },
                scopes: { type: 'array', items: { type: 'string' } },
              },
            }),
          },
          responses: { '201': { description: 'Registered account with Bearer + refresh tokens' } },
        }),
      },
      '/api/auth/mobile/email/verify': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Verify a 6-digit email OTP or magic token and return revocable Bearer + refresh tokens',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                code: { type: 'string' },
                token: { type: 'string' },
                scopes: { type: 'array', items: { type: 'string' } },
              },
            }),
          },
        }),
      },
      '/api/auth/mobile/refresh': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Rotate a native mobile refresh token for a fresh access + refresh token pair',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['refresh_token'],
              properties: { refresh_token: { type: 'string' } },
            }),
          },
        }),
      },
      '/api/auth/mobile/logout': {
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Revoke a native mobile token grant',
          scope: 'public',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              properties: { refresh_token: { type: 'string' }, token: { type: 'string' } },
            }),
          },
        }),
      },
      '/api/settings': {
        get: op({ tag: 'Auth & API Keys', summary: 'Map centre, areas, and instance settings', scope: 'profile:read' }),
      },
      '/api/api-keys': {
        get: op({
          tag: 'Auth & API Keys',
          summary: 'List your personal API keys (session only)',
          scope: 'session',
          responses: { '200': { description: 'Active API keys and available scopes' } },
        }),
        post: op({
          tag: 'Auth & API Keys',
          summary: 'Create a scoped personal API key (session only)',
          scope: 'session',
          requestBody: {
            required: true,
            content: jsonContent({
              type: 'object',
              required: ['name', 'scopes'],
              properties: {
                name: { type: 'string', maxLength: 60 },
                scopes: { type: 'array', items: { type: 'string' } },
                expiresInDays: { type: 'integer', minimum: 1, maximum: 365 },
              },
            }),
          },
          responses: { '201': { description: 'Created API key (plaintext returned once)' } },
        }),
      },
      '/api/api-keys/{id}': {
        delete: op({
          tag: 'Auth & API Keys',
          summary: 'Revoke a personal API key (session only)',
          scope: 'session',
          parameters: [pParam('id', 'API Key ID')],
        }),
      },
      '/api/connected-apps': {
        get: op({ tag: 'Auth & API Keys', summary: 'List OAuth connected apps (session only)', scope: 'session' }),
      },

      // --- Import, Export & Shares ---
      '/api/import': {
        post: op({ tag: 'Import, Export & Shares', summary: 'Import GeoJSON places and spots', scope: 'spots:write' }),
      },
      '/api/export.geojson': {
        get: op({ tag: 'Import, Export & Shares', summary: 'Export your spots and places as GeoJSON', scope: 'spots:read' }),
      },
      '/api/export.gpx': {
        get: op({ tag: 'Import, Export & Shares', summary: 'Export your spots as GPX waypoints', scope: 'spots:read' }),
      },

      // --- AI Location Enrichment ---
      '/api/spots/{id}/enrich': {
        post: op({
          tag: 'Spots & Places',
          summary: 'AI-enrich a spot (System One decision score + optional generative notes/tags/goodTimes)',
          scope: 'spots:write',
          parameters: [pParam('id', 'Spot ID'), qParam('apply', 'boolean', 'Non-destructively apply suggested notes, tags, and goodTimes to your spot')],
        }),
      },
      '/api/places/{id}/enrich': {
        post: op({
          tag: 'Spots & Places',
          summary: 'AI-enrich a place with photography appeal score and scouting notes',
          scope: 'spots:write',
          parameters: [pParam('id', 'Place ID'), qParam('apply', 'boolean', 'Fill blank notes on your place')],
        }),
      },
      '/api/candidates/{id}/enrich': {
        post: op({
          tag: 'Spots & Places',
          summary: 'AI-vet, score, and tag an OSM candidate spot',
          scope: 'spots:write',
          parameters: [pParam('id', 'Candidate ID')],
        }),
      },
    },
  };
}
