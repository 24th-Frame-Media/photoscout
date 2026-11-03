# API

## Who may call what

Sign-in is Google or Discord (see the README); a session is a `__Host-ps_session` cookie. Every route needs a session except the ones below. Whether a visitor who has not signed in may also read the public map depends on the instance's access mode:

- **Private (the default).** Only the always-open routes answer a visitor. Every `GET` under "Public reads" below gets 401 until they sign in.
- **Public reads.** An admin turns it on under Settings > Instance (`GET`/`PUT /api/settings/access`), or the operator sets `PUBLIC_READS=1`. The "Public reads" below are then open to a visitor too, and so are the routes a plugin declares public. Writes and everything else still need a session.

`PUBLIC_READS` in the environment wins over the setting: `1` or `true` allows public reads, any other value that is not blank (`0`, `false`, a typo) keeps the instance private, and blank counts as unset. Cross-origin reads (`corsOrigins` in Settings) follow the same mode.

Always open, in either mode:

- Sign-in itself, `GET /api/auth/status` and `GET /api/version`.
- Share-token reads under `/api/share/`: the token is the credential. So are the secret calendar links `/api/calendar/:token.ics`.

Public reads, open to a visitor only when public reads are on: `GET` on `/api/places`, `/api/spots` and `/api/routes` (and one by id) and a spot's photos and photo files (public rows only, plus unlisted ones by id), `/api/settings` (a cut-down answer: where the map opens), `/api/rail`, `/api/fires`, `/api/aurora`, `/api/events` (below), `/api/flyer/:day/:name`, `/api/plugins-web`, `GET /api/feed` (`scope=all` only) and `GET /api/posts/:id/comments`. Anything that proxies a third-party service, or costs a request elsewhere, is not on this list.

Waze reports are no longer core routes: the Waze plugin serves them under `/api/plugins/<id>/`, and a plugin's routes are public only where its `plugin.json` declares them `public`.

Every other method than `GET` and `HEAD` needs a session, and one from another site's `Origin` is refused. (Connected apps with a bearer token are the one exception to the session; see "Connected apps (OAuth)".) Admin routes answer 403 to anyone else. Which accounts are admins is `ADMIN_IDS`; everyone else is a contributor, who edits only their own rows. An admin can make a user a moderator: staff (admins and moderators) can read the reports queue, hide content, delete other people's posts, comments and chat lines, and suspend contributors, and nothing else an admin can do.

## Core

| Method | Path | Notes |
|---|---|---|
| GET | `/api/auth/status` | `{ authed, user, account, providers }`: who's signed in (`user` is null for a visitor), their `provider:id` (what goes in `ADMIN_IDS`; null for a visitor), and which providers are set up. |
| GET | `/api/auth/:provider/start` | `google` or `discord`: redirects to the provider; 404 if it isn't set up. |
| GET | `/api/auth/:provider/callback` | The provider's redirect back (`<PUBLIC_URL>/api/auth/:provider/callback`). Sets the session cookie, then redirects to `/`, or to `/login?error=` if it fails. |
| POST | `/api/auth/logout` | Ends the session. |
| PATCH | `/api/auth/me` | Change your own handle (`{ username }`, 3 to 24 letters, digits or underscores). |
| GET | `/api/users` | Admin: list users. |
| PATCH/DELETE | `/api/users/:id` | Admin: change `role` or `banned`, or remove a user. Not your own account. |
| GET/PUT | `/api/settings` | Home area, extra areas, remotes policy, feed URLs. PUT is admin-only; members and visitors get the cut-down read. |
| GET/PUT | `/api/settings/access` | Admin only. `{ publicReads, source }`: whether visitors may read the public map (`source` is `env` when `PUBLIC_READS` is set, `stored` for an admin's choice, `default` for the private default). PUT `{ publicReads: boolean }`; 400 for anything else, 409 while `PUBLIC_READS` is set. |
| GET | `/api/geocode?q=` | Nominatim search, cached. |
| GET | `/api/route?coords=lng,lat;lng,lat&steps=1` | Sign-in required. A driving route from OSRM (`OSRM_URL`), passed through as OSRM's JSON with GeoJSON geometry; `steps=1` adds the turn-by-turn steps. Two to 25 points; cached five minutes. 502 if the routing service is down. |
| GET | `/api/version` | Build info. |
| GET/POST | `/api/places` | List (visibility-filtered) / create. |
| GET/PATCH/DELETE | `/api/places/:id` | |
| GET/POST | `/api/spots` | `?bbox=s,w,n,e`, `?near=lat,lng&radiusKm=`, `?placeId=`. |
| GET/PATCH/DELETE | `/api/spots/:id` | `goodTimes` is validated: phases, months, days, conditions, event keywords, avoid, notes. |
| POST | `/api/spots/:id/photos` | Multipart `photo` + `thumb` (already resized in the browser); checked by magic bytes, capped at 15MB. EXIF focal length and timestamp preserved in photo row. |
| GET | `/api/photos/:id/file`, `/api/photos/:id/thumb` | Auth-checked against the parent spot's visibility. |
| GET | `/api/spots/:id/photos` | The spot's photos. |
| PATCH/DELETE | `/api/photos/:id` | PATCH takes `caption` and `kind`. |
| POST | `/api/import` | A GeoJSON FeatureCollection of places/spots; upserts by `source`+`sourceRef` when both are given. |
| GET | `/api/export.geojson`, `/api/export.gpx` | Your own places/spots/sightings, or waypoints. |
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

A separate app (such as Convoyage on a phone) can act for a signed-in user with scoped, revocable tokens: OAuth 2 authorization code with PKCE. Apps are registered by the operator in `OAUTH_CLIENTS` (JSON array of `{ clientId, name, redirectUris[] }`); there is no admin page. All are public clients: no secret, PKCE `S256` required, `redirect_uri` must match a registered one exactly (custom schemes such as `convoyage://oauth` are fine).

| Method | Path | Notes |
|---|---|---|
| GET | `/oauth/authorize` | `response_type=code`, `client_id`, `redirect_uri`, `scope` (space separated), `state`, `code_challenge`, `code_challenge_method=S256`. Needs a PhotoScout session: without one the browser is sent to `/login` and brought back here after signing in. Shows a consent page (app name, scopes in plain words, Allow or Deny). An unknown `client_id` or unregistered `redirect_uri` gets an error page and no redirect; any other fault redirects to the app with `error` and `state`. |
| POST | `/oauth/authorize` | The consent page's form. CSRF-protected (this site's `Origin` plus a random value in a cookie and a hidden field). Allow redirects (303) to `redirect_uri` with `code` and `state`, Deny with `error=access_denied`. A code is single use, lives 60 seconds and is stored hashed. |
| POST | `/oauth/token` | Form-encoded (or JSON). `grant_type=authorization_code` with `client_id`, `code`, `redirect_uri`, `code_verifier`; or `grant_type=refresh_token` with `client_id`, `refresh_token`. Returns `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }`. Refresh tokens last 90 days and rotate on every use; presenting an already-used one ends the connection. Spending a code twice also ends the connection it made. Errors are `{ error, error_description }` with `invalid_request`, `invalid_client` (401), `invalid_grant`, `unsupported_grant_type` or `invalid_scope`. |
| POST | `/oauth/revoke` | RFC 7009. `client_id` and `token` (access or refresh); ends that connection. Always 200 for a registered app. |
| GET | `/api/connected-apps` | Your connections: `[{ id, clientId, name, scopes, createdAt, lastUsedAt }]`. Session only. |
| DELETE | `/api/connected-apps/:id` | Disconnect one of your apps now. Session only. |

`/oauth/token` and `/oauth/authorize` are rate limited by address (30 a minute). Only SHA-256 hashes of codes and tokens are stored. Signing out does not disconnect apps; suspending or deleting the account does, and reinstating does not bring them back. Connecting an app again replaces its earlier connection.

**Using a token.** Send `Authorization: Bearer <access_token>`. The request acts as that user, with the same visibility rules, rate limits (shared with the user's own) and suspension checks, and the cookie is ignored. A bad, expired or revoked token is 401; a token on a route it has no scope for, or on any route not listed below, is 403. A bearer request is exempt from the `Origin` check, which exists to stop a browser attaching the session cookie to another site's request; a token is never attached by a browser.

| Scope | Plain words | Routes |
|---|---|---|
| `events:read` | See events, and who is going | `GET /api/events`, `/api/events/:group`, `/api/events/:group/rsvp`, `/api/community-events`, `/api/community-events/:id`, `/api/community-events/:id/rsvp` |
| `events:rsvp` | Say you are going or interested, and star or hide events | `PUT /api/events/:group/state`, `PUT /api/events/:group/rsvp`, `PUT` and `DELETE /api/community-events/:id/rsvp` |
| `spots:read` | See spots and their photos | `GET /api/spots`, `/api/spots/:id`, `/api/spots/:id/photos`, `/api/photos/:id/file`, `/api/photos/:id/thumb` |
| `checkins:write` | Check in at spots and events | `POST /api/checkins` |
| `feed:write` | Read the feed, and comment and vote on posts | `GET /api/feed`, `GET` and `POST /api/posts/:id/comments`, `PUT` and `DELETE /api/posts/:id/vote` |
| `routes:read` | See routes | `GET /api/routes`, `/api/routes/:id` |

## Live feeds and ingestion

Same auth rules as above: all of these need a session unless marked open.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/planes?lat=&lng=&nm=` | adsb.lol/airplanes.live aircraft near a point, cached 10s server-side. |
| GET | `/api/planes/:hex/info?callsign=` | Lazy aircraft and route enrichment (adsbdb.com), cached in-memory. |
| GET | `/api/rail` | Cached OSM rail network + nearby industrial/mine sites, GeoJSON. |
| GET/POST | `/api/sightings` | Freight/coal train sightings. `?near=lat,lng&radiusKm=` or `?bbox=`. POST snaps to the nearest cached rail line. |
| GET/PATCH/DELETE | `/api/sightings/:id` | |
| GET | `/api/spots/:id/freight` | "Freight usually passes" pattern from nearby sightings. |
| GET | `/api/trains?at=` | Predicted passenger train positions at a time (needs `TFNSW_API_KEY`). |
| GET | `/api/spots/:id/trains?hours=` | Next scheduled passes within ~2km of the spot. |
| GET | `/api/trains/status` | Whether a key is set, last static import, trip count. |
| GET | `/api/spots/:id/nearby`, `/api/places/:id/nearby` | Nearby Event Scout events (7 days, keyword-flagged) and venue busyness. |
| GET | `/api/events` | Open to visitors. Upcoming events from Event Scout (needs `EVENT_SCOUT_URL` or the Settings URL; an empty list without), see below. |
| GET | `/api/events/:group` | Open to visitors. One event from that list, same shape; 404 if it isn't on it. |
| PUT | `/api/events/:group/state` | Your own star and hide on an event. Body `{ starred?: boolean, hidden?: boolean }`, at least one; a field left out keeps its value. Replies `{ group, starred, hidden }`. 400 for anything else or a `group` over 100 characters, 404 for an event not on the list. |
| GET | `/api/candidates?bbox=` | OSM candidate points of interest. |
| POST | `/api/candidates/:id/promote` | Turn a candidate into a spot. |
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
  "series": "…", "url": "https://…", "starred": false, "hidden": false
}
```

- It is event-scout's list with what that service has hidden or culled removed, cut down to these fields: no raw listing text, no per-source addresses (`url` is one http(s) link), and `imageUrl` is an https picture or `""`. `description` is cut at 1500 characters. `lat` and `lng` are null when the event has no position. `series` is shared by the dates of a repeating event.
- `starred` and `hidden` are the caller's own, from `user_event_state`; always false for a visitor. event-scout's own star and hide are not used.
- The upstream list is cached in memory for 60 seconds and shared by every caller, so listing costs event-scout one request a minute at most. If it can't be reached the last list is served; with none yet, 502. Unset, `[]`.

- When the engine holds a copy of an event's flyer, `imageUrl` is that copy (`/api/flyer/<day>/<name>`) rather than the scraped address, which can stop answering.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/flyer/:day/:name` | Open to visitors. A flyer the engine has stored, read-only, for an event that is on the list; a hidden or culled event's flyer, one that belongs to no event, and any name or day that is not a shape the store writes (`YYYY-MM-DD` or `undated`, 16 hex characters and a known image extension) are 404 without touching the disk. The type is from a fixed list (never sniffed), with `nosniff`, `Content-Disposition: inline` and a sandboxing CSP. |
| GET | `/api/calendar-link` | Whether you have a calendar link: `{ exists, createdAt }`. The token cannot be read back. |
| POST | `/api/calendar-link` | Make a link, or a new one that replaces the old (which stops working at once). Replies `201 { token, url }`; the only time the token is shown. Only its SHA-256 is stored. |
| DELETE | `/api/calendar-link` | Turn your link off. |
| GET | `/api/calendar/:token.ics` | Open; the token is the credential. The public events plus public community events, minus the ones you have hidden, as `text/calendar`. `?starred=1` narrows it to your shortlist. Any token that is not live (wrong, replaced, turned off, or its owner suspended or deleted) is a 404. Suspending someone deletes their link for good. |

### Admin event screens

`/api/events-admin/*` is the events engine's own API, admin only (401 without a session, 403 for anyone else). The Settings tabs and the Events page use these:

| Method | Path | Notes |
|---|---|---|
| GET | `/api/events-admin/photo` | Shooting conditions: golden and blue hour, sky and moon for today and tomorrow (Conditions tab). |
| GET | `/api/events-admin/density/areas` | Tracked areas with venue counts (Places and Busy map tabs). |
| GET | `/api/events-admin/density/:area/venues` | Every venue with its latest reading and shoot verdict. |
| GET | `/api/events-admin/density/:area/history?venue=&days=` | One venue's weekly profile, measured readings and best windows. |
| GET | `/api/events-admin/density/:area?hours=&all=1&hour=` | The area's density grid as GeoJSON; 404 when nothing was observed in the window. |
| GET | `/api/events-admin/events`, `/events/:group` | The engine's whole upcoming list, hidden events included, and one event with its listings and the fields edited by hand. |
| PATCH | `/api/events-admin/events/:group` | Edit by hand: `title, description, startTime, venueName, address, category, priceText, imageUrl, photoScore`; a field sent as `null` or `""` drops the override. The id changes if the title or date does. |
| POST | `/api/events-admin/merge` | `{ groups: string[], parent? }`, at least two. `/unmerge/:group` splits a merge; `/events/:group/parent` `{ id }` picks the listing that speaks for it. |
| POST | `/api/events-admin/groups/:group` | `{ hidden }`: take an event off every list for everybody, or put it back. |
| POST | `/api/events-admin/archive` | Archive events that have been and gone. |

After any write here the kept public list is dropped, so the change shows on the next read instead of within a minute.

### Feed, chat and reports

Bodies are plain text; the server never stores or returns markup.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/feed?scope=all\|following&before=<iso>` | Open to visitors for `all`; `following` needs a session. 30 per page, newest first. Items: `id, kind, created_at, author{username,avatar}, body, place_name, lat, lng, link, votes, comments, voted`. Hidden posts and posts by suspended accounts are left out. `kind` is `checkin`, or an auto-post (`ride`, `gear`, `rsvp`, `event`) the server makes when a ride or gear is added, someone RSVPs to, or someone creates, a public community event. Deleting the thing deletes the post. |
| POST | `/api/checkins` | `{ spotId }` (public spot), `{ eventId }` (public community event) or `{ lat, lng, placeName<=120 }`, plus optional `body<=500`. 30 a day. |
| DELETE | `/api/posts/:id` | Author or staff. |
| PUT/DELETE | `/api/posts/:id/vote` | Upvote / take it back. Replies `{ votes, voted }`. |
| GET/POST | `/api/posts/:id/comments` | List (open to visitors) / add `{ body<=500 }`; 200 a day. |
| DELETE | `/api/comments/:id` | Author or staff. |
| GET | `/api/chat?after=<iso>` | Session needed. Up to 100 messages from the last 30 minutes, oldest first. New lines also arrive on the socket (below), for a client that subscribed. |
| POST | `/api/chat` | `{ body<=300 }`; 10 a minute. Messages are deleted after 30 minutes (the `housekeeping` task, and reads ignore older ones anyway). |
| DELETE | `/api/chat/:id` | Author or staff. |
| POST | `/api/reports` | `{ targetKind: post\|comment\|chat\|community_event\|profile\|ride\|spot, targetId, reason<=300 }`. 409 if you already have an open report on it; 20 a day. |
| GET | `/api/reports` | Staff: open reports oldest first, then recently settled, each with a text snapshot and the author. |
| POST | `/api/reports/:id/resolve` | Staff: `{ action: dismiss\|hide }`. `hide` hides a post, comment or community event (hidden events 404 for everyone but the organiser and staff) and deletes a chat line; for a profile, ride or spot it only settles the report. |

### Convoy and the live socket

One WebSocket, `GET /ws`, carries the convoy rooms and pushes new chat lines. Without it the chat page polls `GET /api/chat` every 5 seconds, as before. A reverse proxy has to pass `Upgrade` through for `/ws` (Vite's dev proxy does with `ws: true`).

- **Opening it.** The session cookie is required (no cookie, an expired or suspended session: 401) and `Origin`, when sent, has to be `PUBLIC_URL` (otherwise 403; this is what stops another site's page opening a socket with your cookie). At most 5 sockets per account. The first frame is `{ t: 'hello', me, rooms }`.
- **Ending it.** Signing out closes that session's sockets, suspending or deleting an account closes all of theirs and takes them out of every convoy, all with close code 4401. Expiry is checked before each action and at the server heartbeat (30 s). The browser sends `{t:'ping'}` every 20 seconds and expects `{t:'pong'}` within 10 seconds; a missing hello also times out after 10 seconds. It reconnects with backoff, or immediately when connectivity/visibility returns. App-level ownership keeps the socket and enabled location sharing alive across page changes; it does not prevent a mobile OS suspending a hidden or locked app.
- **Limits.** Messages are text JSON of at most 4 KB, each checked field by field. Ten messages in a burst, then five a second; the rest are dropped, and a socket that keeps flooding (50 refusals in 10 s) is closed with 1008.
- **Messages to send.** `{t:'convoy.create',name,automaticRegroup?:{enabled,separationM}}` (1,000–20,000 metres; disabled by default), `{t:'convoy.join',code}`, `{t:'convoy.cruise',eventId}`, `{t:'convoy.leave',room}`, `{t:'convoy.dest',room,destination:{lat,lng,label}|null}` (leader only), `{t:'convoy.route',room,route:{name,stops:[lng,lat][]}|null}` (leader only, 2–25 stops), `{t:'convoy.rest',room,action:'find'|'continue'}` (any member may find; leader continues), `{t:'convoy.lead',room,to}` (leader only), `{t:'convoy.remove',room,id}` (leader only), `{t:'convoy.message',room,text,clientId}`, `{t:'pos',lat,lng,heading,speed}`, `{t:'pos.stop'}`, `{t:'chat.sub'}`, `{t:'chat.unsub'}`, `{t:'ping'}`.
- **Messages received.** `room` (a whole room, sent on membership or navigation changes), `pos` (one member's position, never echoed to its sender), `left`, `error`, `convoy.message`, `pong`, `chat`, `chat.gone`, `chat.refresh`. Rooms include `route`, `resting`, `automaticRegroup` and a `messages` history.
- **Convoy chat.** Only current members may send or receive. Text is 1–500 characters after trimming; `clientId` is required text of at most 64 characters. The server supplies `id`, `userId`, `username` and `ts`. `{t:'convoy.message',room,message:{id,clientId,userId,username,text,ts}}` is echoed to the sender as acknowledgement and sent only to members. Retrying the same `clientId` for the same sender returns the original message while retained. At most one new message per member every two seconds; the last 50 messages are retained in room memory for up to 30 minutes and included in `hello`/`room` for reconnects. Leaving, removal and session expiry revoke access; there is no public chat subscription for this history. No chat or position data is persisted by the convoy.
- **Rest stops.** Searches cover the remaining route at intervals of at most 5 km, up to 100 km ahead, and rank forward distance as well as facility type and detour. A room-wide 30-second cooldown bounds requests. Navigation or leadership changes invalidate an outstanding lookup; continuing restores the previous destination even after clearing the shared route.
- **Rooms.** Held in memory only, in one process. An invite code is 8 characters from a 31-letter alphabet with no lookalikes; ten wrong guesses in ten minutes block that account's next tries. A room holds 30 members, a person can be in 3 rooms, positions are accepted at most about once a second per member and are stamped by the server. Positions are relayed from memory to memory: never written to the database, never logged, and cleared when a member leaves, stops sharing or disconnects. A member who drops off stays on the list (greyed, with a last-seen time) for 30 minutes; a room nobody is connected to is deleted after 30 minutes.
- **Cruise rooms.** `convoy.cruise` starts (the organiser) or joins (anyone who has said they are going) the single room of an event that has a cruise. It opens with the meeting point as its destination.

### Cruises

A community event can carry a cruise: `cruise: { routeId | vertices, name?, type?, meet: { lat, lng, note<=200 }, rollOut }` on `POST`/`PATCH /api/community-events`. `rollOut` falls between the event's start and its end. Only the organiser can set or change it (staff can take it off with `cruise: null`); leaving `cruise` out of an edit keeps it.

- **The line is a copy.** `routeId` has to be a route the organiser can read (their own, or a public one); anything else is "No such route", private or missing alike. The route's line, name and type are copied onto the event and nothing else (not its notes, access remarks, staging point or id), so the cruise stays visible to everyone who can see the event even if the saved route is private, and does not follow later edits to it.
- `GET /api/community-events/:id` returns the cruise with `route.vertices`; the list leaves the line out.

### Suggested spots

A signed-in user can suggest a public spot; it waits for a moderator and is not on the map until approved.

| Method | Path | Notes |
|---|---|---|
| POST | `/api/suggestions` | `{ name<=120, notes<=1000, lat, lng }`. 400 for a bad body, 429 past 10 a day or 20 waiting. |
| GET | `/api/suggestions` | Staff: waiting suggestions oldest first, then recently settled. |
| POST | `/api/suggestions/:id/resolve` | Staff: `{ action: approve\|reject }`. Approving makes a public spot owned by the suggester and replies `{ ok, spotId }`. 409 if already settled. |
