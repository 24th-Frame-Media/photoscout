# API

## Who may call what

Sign-in is Google or Discord (see the README); a session is a `__Host-ps_session` cookie. Every route needs a session except the ones below. Whether a visitor who has not signed in may also read the public map depends on the instance's access mode:

- **Private (the default).** Only the always-open routes answer a visitor. Every `GET` under "Public reads" below gets 401 until they sign in.
- **Public reads.** An admin turns it on under Settings > Instance (`GET`/`PUT /api/settings/access`), or the operator sets `PUBLIC_READS=1`. The "Public reads" below are then open to a visitor too, and so are the routes a plugin declares public. Writes and everything else still need a session.

`PUBLIC_READS` in the environment wins over the setting: `1` or `true` allows public reads, any other value that is not blank (`0`, `false`, a typo) keeps the instance private, and blank counts as unset. Cross-origin reads (`corsOrigins` in Settings) follow the same mode.

Always open, in either mode:

- Sign-in itself, `GET /api/auth/status` and `GET /api/version`.
- OpenAPI 3.1 schema (`GET /api/openapi.json`) and self-hosted interactive API explorer (`GET /api/docs`).
- Share-token reads under `/api/share/`: the token is the credential. So are the secret calendar links `/api/calendar/:token.ics`.

Public reads, open to a visitor only when public reads are on: `GET` on `/api/places`, `/api/spots` and `/api/routes` (and one by id), `/api/light`, `/api/light/bearing`, `/api/spots/:id/light`, `/api/spots/:id/shoot-plan`, a spot's photos and photo files (public rows only, plus unlisted ones by id), `/api/settings` (a cut-down answer: where the map opens), `/api/rail`, `/api/fires`, `/api/aurora`, `/api/events` (below), `/api/flyer/:day/:name`, and `/api/plugins-web`. Anything that proxies a third-party service, or costs a request elsewhere, is not on this list.

Waze reports are no longer core routes: the Waze plugin serves them under `/api/plugins/<id>/`, and a plugin's routes are public only where its `plugin.json` declares them `public`.

Every other method than `GET` and `HEAD` needs a session, and one from another site's `Origin` is refused. (Connected apps or native mobile clients with a bearer token or `ps_live_` API key are the exception to the session.) Admin routes answer 403 to anyone else. Which accounts are admins is `ADMIN_IDS`; everyone else is a contributor, who edits only their own rows. An admin can make a user a moderator: staff (admins and moderators) can read the reports queue, hide community events, and suspend contributors, and nothing else an admin can do.

## Core

| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/status` | `{ authed, user, account, email, hasPassword, providers, localAuth, emailAuth, publicReads }`. |
| POST | `/api/auth/register` | Create a local account (`{ username, password, email? }`) and start a session. |
| POST | `/api/auth/login` | Sign in with local username or email (`{ identifier, password }`). |
| POST | `/api/auth/password` | Session only: change or set your local password (`{ currentPassword?, newPassword }`). |
| POST | `/api/auth/email/start` | Send a single-use 6-digit code and magic link to `{ email }` (Resend via `RESEND_API_KEY`, webhook via `EMAIL_WEBHOOK_URL`, or dev console fallback). |
| GET/POST | `/api/auth/email/verify` | Verify a magic link (`?token=...`) or POST `{ email, code }` to sign in or create an email account. |
| POST | `/api/auth/mobile/login` | Native mobile sign-in (`{ identifier, password, scopes? }`) returning `{ access_token, refresh_token, expires_in, scope, user, account }`. |
| POST | `/api/auth/mobile/register` | Native mobile registration returning Bearer + refresh tokens. |
| POST | `/api/auth/mobile/email/verify` | Native mobile email OTP / magic-token verification returning Bearer + refresh tokens. |
| POST | `/api/auth/mobile/refresh` | Rotate a mobile `refresh_token` for a fresh access + refresh pair. |
| POST | `/api/auth/mobile/logout` | Revoke a mobile token grant (`{ refresh_token \| token }`). |
| GET | `/api/auth/:provider/start` | `google` or `discord`: redirects to the provider; 404 if it isn't set up. |
| GET | `/api/auth/:provider/callback` | The provider's redirect back (`<PUBLIC_URL>/api/auth/:provider/callback`). Sets the session cookie, then redirects to `/`, or to `/login?error=` if it fails. |
| POST | `/api/auth/logout` | Ends the session. |
| PATCH | `/api/auth/me` | Change your own handle, bio, or Instagram handle. |
| GET | `/api/users` | Admin: list users. |
| PATCH/DELETE | `/api/users/:id` | Admin: change `role` or `banned`, or remove a user. Not your own account. |
| GET/PUT | `/api/settings` | Home area, extra areas, remotes policy, feed URLs. PUT is admin-only; members and visitors get the cut-down read. Both reads include `convoyageUrl` (from `CONVOYAGE_URL`). |
| GET/PUT | `/api/settings/access` | Admin only. `{ publicReads, source }`: whether visitors may read the public map (`source` is `env` when `PUBLIC_READS` is set, `stored` for an admin's choice, `default` for the private default). PUT `{ publicReads: boolean }`; 400 for anything else, 409 while `PUBLIC_READS` is set. |
| GET | `/api/geocode?q=` | Nominatim search, cached. |
| GET | `/api/route?coords=lng,lat;lng,lat&steps=1` | Sign-in required. A driving route from OSRM (`OSRM_URL`), passed through as OSRM's JSON with GeoJSON geometry; `steps=1` adds the turn-by-turn steps. Two to 25 points; cached five minutes. 502 if the routing service is down. |
| GET | `/api/version` | Build info. |
| GET | `/api/openapi.json` | OpenAPI 3.1.0 schema describing the API. |
| GET | `/api/docs` | Self-hosted interactive API explorer. |
| GET | `/api/light?lat=&lng=&at=&date=&tzOffsetMin=` | Sun/moon positions, current phase, sunrise/sunset azimuths, full 1-min `dayPhases`, and `moonUp` intervals. |
| GET | `/api/light/bearing?lat=&lng=&bearing=&phase=both&start=&days=365&limit=8` | Exact sunrise/sunset golden-hour alignment dates for a compass bearing plus seasonal azimuth extremes. |
| GET | `/api/spots/:id/light?at=&date=&days=7&alignments=3` | Spot-specific lighting, `goodNow`, `nextGoodWindow`, and upcoming sun/moon alignments with `facingDeg`. |
| GET | `/api/spots/:id/shoot-plan?from=&days=7&limit=20&weather=1` | Ranked upcoming shoot windows combining light phases, spot good times, sun/moon alignments, and optional weather (when authenticated). |
| GET/POST | `/api/api-keys` | Session only: list your personal API keys (with available scopes) or create a scoped `ps_live_...` key. |
| DELETE | `/api/api-keys/:id` | Session only: revoke a personal API key. |
| GET/POST | `/api/places` | List (visibility-filtered) / create. |
| GET/PATCH/DELETE | `/api/places/:id` | |
| POST | `/api/places/:id/enrich` | AI-enrich a place (System One decision score + optional generative scouting notes); `?apply=true` fills blank notes. |
| GET/POST | `/api/spots` | `?bbox=s,w,n,e`, `?near=lat,lng&radiusKm=`, `?placeId=`. |
| GET/PATCH/DELETE | `/api/spots/:id` | `goodTimes` is validated: phases, months, days, conditions, event keywords, avoid, notes. |
| POST | `/api/spots/:id/enrich` | AI-enrich a spot (System One decision score + optional generative notes/tags/goodTimes); `?apply=true` fills blank fields & merges tags. |
| POST | `/api/spots/:id/photos` | Multipart `photo` + `thumb` (already resized in the browser); checked by magic bytes, capped at 15MB. EXIF focal length and timestamp preserved in photo row. |
| GET | `/api/photos/:id/file`, `/api/photos/:id/thumb` | Auth-checked against the parent spot's visibility. |
| GET | `/api/spots/:id/photos` | The spot's photos. |
| PATCH/DELETE | `/api/photos/:id` | PATCH takes `caption` and `kind`. |
| POST | `/api/import` | A GeoJSON FeatureCollection of places/spots; upserts by `source`+`sourceRef` when both are given. |
| GET | `/api/export.geojson`, `/api/export.gpx` | Your own places and spots as GeoJSON or GPX waypoints (`spots:read`). |
| GET/POST | `/api/shares` | List / create a share link (returns a token). |
| DELETE | `/api/shares/:token` | Revoke. |
| GET | `/api/share/:token` | The bundle the token grants — no login needed, the token is the credential. |
| GET/POST | `/api/remotes` | Admin: list / add a remote instance's share URL. |
| DELETE | `/api/remotes/:id` | Admin. |
| POST | `/api/remotes/:id/sync` | Admin: fetch and upsert now, instead of waiting for the daily task. |
| GET | `/api/tasks` | Admin: background task status and log. |
| POST | `/api/tasks/:name/run` | Admin: run a task now. |

Remotes are SSRF-guarded: http(s) only, private/loopback/link-local addresses blocked unless `allowPrivateRemotes` is set (for LAN setups).

## Connected apps (OAuth)

A separate app (such as Convoyage on a phone) can act for a signed-in user with scoped, revocable tokens: OAuth 2 authorization code with PKCE. Apps are registered by the operator in `OAUTH_CLIENTS` (JSON array of `{ clientId, name, redirectUris[] }`); there is no admin page. All are public clients: no secret, PKCE `S256` required, `redirect_uri` must match a registered one exactly (custom schemes such as `convoyage://oauth` are fine). First-party mobile apps can also sign in directly via `/api/auth/mobile/*` (listed under Connected Apps as **PhotoScout Mobile**).

| Method | Path | Notes |
|---|---|---|
| GET | `/oauth/authorize` | `response_type=code`, `client_id`, `redirect_uri`, `scope` (space separated), `state`, `code_challenge`, `code_challenge_method=S256`. Needs a PhotoScout session: without one the browser is sent to `/login` and brought back here after signing in. Shows a consent page (app name, scopes in plain words, Allow or Deny). |
| POST | `/oauth/authorize` | The consent page's form. CSRF-protected. Allow redirects (303) to `redirect_uri` with `code` and `state`, Deny with `error=access_denied`. |
| POST | `/oauth/token` | Form-encoded (or JSON). `grant_type=authorization_code` or `grant_type=refresh_token`. Returns `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }`. |
| POST | `/oauth/revoke` | RFC 7009. `client_id` and `token` (access or refresh); ends that connection. |
| GET | `/api/connected-apps` | Your connections: `[{ id, clientId, name, scopes, createdAt, lastUsedAt }]`. Session only. |
| DELETE | `/api/connected-apps/:id` | Disconnect one of your apps now. Session only. |

**Using a token or personal API key.** Send `Authorization: Bearer <access_token_or_ps_live_key>` (or `X-API-Key: <ps_live_key>` for personal API keys). The request acts as that user, with the same visibility rules, rate limits and suspension checks, and the cookie is ignored.

| Scope | Plain words | Routes |
|---|---|---|
| `events:read` | See events, and who is going | `GET /api/events`, `/api/events/:group`, `/api/events/:group/rsvp`, `/api/flyer/:day/:name`, `/api/community-events`, `/api/community-events/:id`, `/api/community-events/:id/rsvp` |
| `events:rsvp` | Say you are going or interested, and star or hide events | `PUT /api/events/:group/state`, `PUT`/`DELETE /api/events/:group/rsvp`, `PUT`/`DELETE /api/community-events/:id/rsvp` |
| `events:write` | Create, edit and delete your community events | `POST /api/community-events`, `PATCH`/`DELETE /api/community-events/:id` |
| `spots:read` | See spots and their photos | `GET /api/places`, `/api/places/:id`, `/api/spots`, `/api/spots/:id`, `/api/spots/:id/photos`, `/api/photos/:id/file`, `/api/photos/:id/thumb`, `/api/export.geojson`, `/api/export.gpx` |
| `spots:write` | Create, edit, enrich, and delete your spots, places and photos | `POST`/`PATCH`/`DELETE /api/places`, `/api/spots`, `/api/spots/:id/photos`, `/api/photos/:id`, `/api/spots/:id/enrich`, `/api/places/:id/enrich`, `/api/candidates/:id/enrich`, `POST /api/suggestions`, `/api/candidates/:id/promote`, `POST /api/import` |
| `light:read` | Calculate sun, moon, golden hour and shoot windows | `GET /api/light`, `/api/light/bearing`, `/api/spots/:id/light`, `/api/spots/:id/shoot-plan` |
| `feeds:read` | Read live feeds | `GET /api/weather`, `/api/weather/wind-grid`, `/api/marine`, `/api/planes`, `/api/planes/:hex/info`, `/api/rail`, `/api/trains*`, `/api/spots/:id/(trains\|commons\|nearby)`, `/api/places/:id/nearby`, `/api/cameras*`, `/api/fires`, `/api/aurora`, `/api/buildings`, `/api/roads`, `/api/candidates`, `/api/geocode` |
| `routes:read` | See rolling routes and road snapping | `GET /api/routes`, `/api/routes/:id`, `/api/route` |
| `routes:write` | Create, edit and delete your rolling routes | `POST /api/routes`, `PATCH`/`DELETE /api/routes/:id` |
| `profile:read` | Read your account status and settings | `GET /api/auth/status`, `/api/settings`, `/api/version` |

## Live feeds and ingestion

Same auth rules as above: all of these need a session unless marked open.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/planes?lat=&lng=&nm=` | adsb.lol/airplanes.live aircraft near a point, cached 10s server-side. |
| GET | `/api/planes/:hex/info?callsign=` | Lazy aircraft and route enrichment (adsbdb.com), cached in-memory. |
| GET | `/api/rail` | Cached OSM rail network + nearby industrial/mine sites, GeoJSON. |
| GET | `/api/trains?at=` | Predicted passenger train positions at a time (needs `TFNSW_API_KEY`). |
| GET | `/api/spots/:id/trains?hours=` | Next scheduled passes within ~2km of the spot. |
| GET | `/api/trains/status` | Whether a key is set, last static import, trip count. |
| GET | `/api/spots/:id/nearby`, `/api/places/:id/nearby` | Nearby Event Scout events (7 days, keyword-flagged) and venue busyness. |
| GET | `/api/events` | Open to visitors. Upcoming events from Event Scout. |
| GET | `/api/events/:group` | Open to visitors. One event from that list, same shape; 404 if it isn't on it. |
| PUT | `/api/events/:group/state` | Your own star and hide on an event. Body `{ starred?: boolean, hidden?: boolean }`. |
| GET | `/api/candidates?bbox=` | OSM candidate points of interest (with `aiEnrichment` when scored). |
| POST | `/api/candidates/:id/enrich` | AI-vet, score, and tag a candidate spot. |
| POST | `/api/candidates/:id/promote` | Turn a candidate into a spot (carries over OSM tags and AI enrichment). |
| GET | `/api/spots/:id/commons` | Wikimedia Commons photos near the spot (cached 1 day) and lens advisor stats (`{ images, stats }`). |
| GET | `/api/fires` | Open to visitors. NSW RFS major incidents (fires), cached 5 min. |
| GET | `/api/aurora` | Open to visitors. NOAA planetary K-index (now + next 24h max), cached 30 min. |
| GET | `/api/marine?lat=&lng=` | Open-Meteo marine tides and swell for coastal spots, cached per 0.05° cell for 1 h. |
| GET | `/api/cameras` | NSW live traffic cameras (TfNSW, needs `TFNSW_API_KEY`), cached 10 min. |
| GET | `/api/cameras/:id/image` | Proxy live JPEG for a traffic camera. |

### Events

`GET /api/events` answers with a bare array, soonest first, of:

```json
{
  "group": "m3f9a…", "title": "…", "description": "…", "startTime": "2030-01-05T09:00:00.000Z", "endTime": null,
  "venueName": "…", "address": "…", "locality": "…", "lat": -33.4, "lng": 149.5, "imageUrl": "https://…",
  "category": "…", "priceText": "…", "isOnline": false, "dateOnly": false, "photoScore": 55,
  "vehicles": ["Cars"], "disciplines": ["Track Day"],
  "series": "…", "url": "https://…", "starred": false, "hidden": false
}
```

| Method | Path | Notes |
|---|---|---|
| GET | `/api/flyer/:day/:name` | Open to visitors. Stored flyer image for an active event. |
| GET | `/api/calendar-link` | Whether you have a calendar link: `{ exists, createdAt }`. |
| POST | `/api/calendar-link` | Make a link, or a new one that replaces the old. Replies `201 { token, url }`. |
| DELETE | `/api/calendar-link` | Turn your link off. |
| GET | `/api/calendar/:token.ics` | Open; the token is the credential. Public + community events as `text/calendar`. `?starred=1` narrows to shortlist. |

### Admin event screens

`/api/events-admin/*` is the events engine's own API, admin only:

| Method | Path | Notes |
|---|---|---|
| GET | `/api/events-admin/photo` | Shooting conditions: golden and blue hour, sky and moon. |
| GET | `/api/events-admin/density/areas` | Tracked areas with venue counts. |
| GET | `/api/events-admin/density/:area/venues` | Every venue with its latest reading and shoot verdict. |
| GET | `/api/events-admin/density/:area/history?venue=&days=` | One venue's weekly profile, measured readings and best windows. |
| GET | `/api/events-admin/density/:area?hours=&all=1&hour=` | The area's density grid as GeoJSON. |
| GET | `/api/events-admin/events`, `/events/:group` | The engine's whole upcoming list, hidden events included. |
| PATCH | `/api/events-admin/events/:group` | Edit by hand: `title, description, startTime, venueName, address, category, priceText, imageUrl, photoScore`. |
| POST | `/api/events-admin/merge` | `{ groups: string[], parent? }`, at least two. `/unmerge/:group` splits; `/events/:group/parent` `{ id }` picks parent. |
| POST | `/api/events-admin/groups/:group` | `{ hidden }`: hide or restore an event. |
| POST | `/api/events-admin/archive` | Archive past events. |
| POST | `/api/events-admin/llm/decide` | Run a System One decision probe (`{ sample: true }` or `{ state, questions }`). |

### Reports

| Method | Path | Notes |
|---|---|---|
| POST | `/api/reports` | `{ targetKind: community_event\|spot, targetId, reason<=300 }`. 409 if you already have an open report on it; 20 a day. |
| GET | `/api/reports` | Staff: open reports oldest first, then recently settled. |
| POST | `/api/reports/:id/resolve` | Staff: `{ action: dismiss\|hide }`. `hide` hides a community event. |

### Cruises

A community event can carry a cruise: `cruise: { routeId | vertices, name?, type?, meet: { lat, lng, note<=200 }, rollOut }` on `POST`/`PATCH /api/community-events`. `rollOut` falls between the event's start and its end. Only the organiser can set or change it (staff can take it off with `cruise: null`); leaving `cruise` out of an edit keeps it.

- **The line is a copy.** `routeId` has to be a route the organiser can read (their own, or a public one); anything else is "No such route", private or missing alike. The route's line, name and type are copied onto the event and nothing else (not its notes, access remarks, staging point or id), so the cruise stays visible to everyone who can see the event even if the saved route is private, and does not follow later edits to it.
- `GET /api/community-events/:id` returns the cruise with `route.vertices`; the list leaves the line out.
- **Driving it.** The cruise is event data only. Group driving happens in the separate Convoyage app: when the operator sets `CONVOYAGE_URL`, the web app links an event with a cruise to `<CONVOYAGE_URL>/cruise/<eventId>`. `GET /api/settings` carries `convoyageUrl` (`''` when unset, no trailing slash) for members and admins alike.

### Suggested spots

A signed-in user can suggest a public spot; it waits for a moderator and is not on the map until approved.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/suggestions` | `{ name<=120, notes<=1000, lat, lng }`. 400 for a bad body, 429 past 10 a day or 20 waiting. |
| GET | `/api/suggestions` | Staff: waiting suggestions oldest first, then recently settled. |
| POST | `/api/suggestions/:id/resolve` | Staff: `{ action: approve\|reject }`. Approving makes a public spot owned by the suggester and replies `{ ok, spotId }`. 409 if already settled. |
