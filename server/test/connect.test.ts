import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startApp, type Client } from './httpHarness.js';

const REDIRECT = 'convoyage://oauth';
const app = await startApp({
  ADMIN_IDS: 'discord:900',
  OAUTH_CLIENTS: JSON.stringify([
    { clientId: 'convoyage', name: 'Convoyage', redirectUris: [REDIRECT] },
    { clientId: 'other', name: 'Other', redirectUris: ['https://other.test/cb'] },
  ]),
});
const { db } = await import('../src/db.js');
after(() => app.close());

const ORIGIN = 'https://photoscout.test';
const alice = app.client();
const bob = app.client();
const admin = app.client();
const anon = app.client();
await app.signIn(alice, 'google', { id: '111', name: 'Alice' });
await app.signIn(bob, 'google', { id: '222', name: 'Bobby' });
await app.signIn(admin, 'discord', { id: '900', name: 'Rootuser' });
const idOf = async (c: Client): Promise<string> => (await c('GET', '/api/auth/status')).json.user.id;

const b64 = (b: Buffer) => b.toString('base64url');
const pkce = () => {
  const verifier = b64(crypto.randomBytes(48));
  return { verifier, challenge: b64(crypto.createHash('sha256').update(verifier).digest()) };
};
const authUrl = (p: Record<string, string>, over: Record<string, string | null> = {}) => {
  const q = new URLSearchParams({
    response_type: 'code', client_id: 'convoyage', redirect_uri: REDIRECT, scope: 'events:read spots:read', state: 'st1',
    code_challenge: p.challenge, code_challenge_method: 'S256',
  });
  for (const [k, v] of Object.entries(over)) { if (v === null) q.delete(k); else q.set(k, v); }
  return `/oauth/authorize?${q}`;
};
const cookieHeader = (c: Client) => [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(app.base + path, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });

/** Run the consent page as `as` and press a button. Returns the redirect the browser would follow. */
async function consent(as: Client, url: string, decision: 'allow' | 'deny' = 'allow'): Promise<URL> {
  const page = await as('GET', url);
  assert.equal(page.status, 200, page.text);
  const hidden = Object.fromEntries([...page.text.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
  const res = await form('/oauth/authorize', { ...hidden, decision }, { Cookie: cookieHeader(as), Origin: ORIGIN });
  assert.equal(res.status, 303);
  return new URL(res.headers.get('location')!);
}
const token = (body: Record<string, string>) => anon('POST', '/oauth/token', { client_id: 'convoyage', ...body });
async function connect(as: Client, scope = 'events:read spots:read') {
  const p = pkce();
  const back = await consent(as, authUrl(p, { scope }));
  const code = back.searchParams.get('code')!;
  const res = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier });
  assert.equal(res.status, 200, res.text);
  return { ...p, code, ...res.json } as { verifier: string; code: string; access_token: string; refresh_token: string; scope: string; expires_in: number };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const as = (t: string, method: string, url: string, body?: unknown) => anon(method, url, body, bearer(t));

test('code + PKCE happy path: consent, code, tokens, then the API acts as the user', async () => {
  const p = pkce();
  const page = await alice('GET', authUrl(p));
  assert.equal(page.status, 200);
  assert.match(page.text, /Convoyage/);
  assert.match(page.text, /See events, and who is going/);
  assert.match(page.text, /See spots and their photos/);
  assert.match(page.headers.get('content-security-policy') ?? '', /form-action 'self' convoyage:/);
  const back = await consent(alice, authUrl(p));
  assert.equal(`${back.protocol}//${back.host}`, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'st1');
  const code = back.searchParams.get('code')!;
  // Only the hash is kept.
  assert.equal(db.handle.prepare('SELECT COUNT(*) AS n FROM oauth_codes WHERE code_hash = ?').get(code).n, 0);
  const res = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier });
  assert.equal(res.status, 200);
  assert.equal(res.json.token_type, 'Bearer');
  assert.equal(res.json.expires_in, 3600);
  assert.equal(res.json.scope, 'events:read spots:read');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  for (const t of [res.json.access_token, res.json.refresh_token]) {
    assert.equal(db.handle.prepare('SELECT COUNT(*) AS n FROM oauth_tokens WHERE token_hash = ?').get(t).n, 0, 'not stored in the clear');
  }
  assert.equal((await as(res.json.access_token, 'GET', '/api/events')).status, 200);
  assert.equal((await as(res.json.access_token, 'GET', '/api/spots')).status, 200);
});

test('a form-encoded token request works too, and Deny sends access_denied', async () => {
  const p = pkce();
  const back = await consent(bob, authUrl(p), 'allow');
  const res = await form('/oauth/token', {
    grant_type: 'authorization_code', client_id: 'convoyage', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: p.verifier,
  });
  assert.equal(res.status, 200);
  const denied = await consent(bob, authUrl(pkce()), 'deny');
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  assert.equal(denied.searchParams.get('state'), 'st1');
  assert.equal(denied.searchParams.get('code'), null);
});

test('authorize: sign-in first, bad client and redirect never redirect, other faults go back to the app, CSRF is enforced', async () => {
  const p = pkce();
  const out = await anon('GET', authUrl(p));
  assert.equal(out.status, 302);
  assert.equal(out.headers.get('location'), '/login');
  assert.match(out.headers.get('set-cookie') ?? '', /__Host-ps_return=/);
  // After signing in, the callback returns to the consent page.
  const carol = app.client();
  carol.jar.set('__Host-ps_return', encodeURIComponent(authUrl(p)));
  const signed = await app.signIn(carol, 'google', { id: '333', name: 'Carol' });
  assert.equal(signed.headers.get('location'), authUrl(p));
  carol.jar.set('__Host-ps_return', encodeURIComponent('https://evil.test/'));
  assert.equal((await app.signIn(app.client(), 'google', { id: '334', name: 'Dan' })).headers.get('location'), '/');

  assert.equal((await alice('GET', authUrl(p, { client_id: 'nobody' }))).status, 400);
  const mismatch = await alice('GET', authUrl(p, { redirect_uri: 'convoyage://oauth/' }));
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.headers.get('location'), null);
  const noPkce = await alice('GET', authUrl(p, { code_challenge: null }));
  assert.equal(noPkce.status, 302);
  assert.match(noPkce.headers.get('location')!, /^convoyage:\/\/oauth\?error=invalid_request/);
  assert.match((await alice('GET', authUrl(p, { code_challenge_method: 'plain' }))).headers.get('location')!, /error=invalid_request/);
  assert.match((await alice('GET', authUrl(p, { scope: 'events:read admin' }))).headers.get('location')!, /error=invalid_scope/);
  assert.match((await alice('GET', authUrl(p, { response_type: 'token' }))).headers.get('location')!, /error=unsupported_response_type/);

  // CSRF: no Origin / wrong Origin / no consent cookie / a different csrf value.
  const page = await alice('GET', authUrl(p));
  const hidden = Object.fromEntries([...page.text.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const go = (h: Record<string, string>, fields = hidden) => form('/oauth/authorize', { ...fields, decision: 'allow' }, h);
  assert.equal((await go({ Cookie: cookieHeader(alice) })).status, 403, 'no Origin');
  assert.equal((await go({ Cookie: cookieHeader(alice), Origin: 'https://evil.test' })).status, 403, 'foreign Origin');
  assert.equal((await go({ Cookie: cookieHeader(alice), Origin: ORIGIN }, { ...hidden, csrf: 'x'.repeat(32) })).status, 403, 'wrong csrf value');
  const noConsentCookie = [...alice.jar].filter(([k]) => k !== '__Host-ps_consent').map(([k, v]) => `${k}=${v}`).join('; ');
  assert.equal((await go({ Cookie: noConsentCookie, Origin: ORIGIN })).status, 403, 'no consent cookie');
  // Signed out between page and decision.
  const nosession = [...alice.jar].filter(([k]) => k === '__Host-ps_consent').map(([k, v]) => `${k}=${v}`).join('; ');
  assert.equal((await go({ Cookie: nosession, Origin: ORIGIN })).status, 401);
});

test('wrong verifier fails and burns the code', async () => {
  const p = pkce();
  const code = (await consent(alice, authUrl(p))).searchParams.get('code')!;
  const wrong = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: pkce().verifier });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.error, 'invalid_grant');
  const retry = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier });
  assert.equal(retry.json.error, 'invalid_grant', 'the right verifier is too late');
});

test('a code is single use, and spending it twice ends the grant it made', async () => {
  const p = pkce();
  const code = (await consent(alice, authUrl(p))).searchParams.get('code')!;
  const body = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier };
  const first = await token(body);
  assert.equal(first.status, 200);
  assert.equal((await as(first.json.access_token, 'GET', '/api/events')).status, 200);
  const again = await token(body);
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'invalid_grant');
  assert.equal((await as(first.json.access_token, 'GET', '/api/events')).status, 401, 'the tokens it made are revoked');
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: first.json.refresh_token })).json.error, 'invalid_grant');
});

test('an expired code is refused', async () => {
  const p = pkce();
  const code = (await consent(alice, authUrl(p))).searchParams.get('code')!;
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  const row = db.handle.prepare('SELECT expires_at, code_challenge FROM oauth_codes WHERE code_hash = ?').get(hash) as { expires_at: string };
  assert.ok(Date.parse(row.expires_at) - Date.now() <= 60_000, 'lives at most 60 seconds');
  db.handle.prepare('UPDATE oauth_codes SET expires_at = ? WHERE code_hash = ?').run(new Date(Date.now() - 1000).toISOString(), hash);
  const res = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'invalid_grant');
});

test('redirect_uri and client_id must match the ones the code was issued for', async () => {
  const p = pkce();
  const code = (await consent(alice, authUrl(p))).searchParams.get('code')!;
  const wrongUri = await token({ grant_type: 'authorization_code', code, redirect_uri: 'convoyage://other', code_verifier: p.verifier });
  assert.equal(wrongUri.json.error, 'invalid_grant');
  const p2 = pkce();
  const code2 = (await consent(alice, authUrl(p2))).searchParams.get('code')!;
  const wrongClient = await anon('POST', '/oauth/token', { grant_type: 'authorization_code', client_id: 'other', code: code2, redirect_uri: 'https://other.test/cb', code_verifier: p2.verifier });
  assert.equal(wrongClient.json.error, 'invalid_grant');
  const unknown = await anon('POST', '/oauth/token', { grant_type: 'authorization_code', client_id: 'ghost', code: code2, redirect_uri: REDIRECT, code_verifier: p2.verifier });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error, 'invalid_client');
  assert.equal((await token({ grant_type: 'password' })).json.error, 'unsupported_grant_type');
  assert.equal((await token({ grant_type: 'authorization_code' })).json.error, 'invalid_request');
});

test('scopes: a token reaches only the routes its scopes map to; anything else is refused', async () => {
  const eventsOnly = await connect(alice, 'events:read');
  assert.equal((await as(eventsOnly.access_token, 'GET', '/api/events')).status, 200);
  const noSpots = await as(eventsOnly.access_token, 'GET', '/api/spots');
  assert.equal(noSpots.status, 403);
  assert.match(noSpots.headers.get('www-authenticate') ?? '', /insufficient_scope/);
  assert.equal((await as(eventsOnly.access_token, 'GET', '/api/routes')).status, 403);
  assert.equal((await as(eventsOnly.access_token, 'PUT', '/api/events/x/state', { starred: true })).status, 403, 'read does not allow rsvp');
  assert.equal((await as(eventsOnly.access_token, 'POST', '/api/checkins', { lat: 1, lng: 1, placeName: 'x' })).status, 403);

  const all = await connect(alice, 'events:read events:rsvp spots:read checkins:write feed:write routes:read');
  for (const [method, url] of [
    ['GET', '/api/auth/status'], ['PATCH', '/api/auth/me'], ['GET', '/api/users'], ['GET', '/api/settings'], ['GET', '/api/calendar-link'], ['POST', '/api/calendar-link'],
    ['POST', '/api/spots'], ['DELETE', '/api/spots/x'], ['POST', '/api/routes'], ['GET', '/api/kit/rides'], ['POST', '/api/kit/rides'], ['GET', '/api/spots/x/nearby'],
    ['POST', '/api/spots/x/photos'], ['GET', '/api/connected-apps'], ['DELETE', '/api/connected-apps/x'], ['POST', '/api/auth/logout'], ['GET', '/api/profiles/alice'],
  ] as const) {
    assert.equal((await as(all.access_token, method, url, method === 'GET' ? undefined : {})).status, 403, `${method} ${url}`);
  }
  assert.equal((await as(all.access_token, 'GET', '/api/events/')).status, 200, 'a trailing slash is the same route');
  assert.equal((await as(all.access_token, 'GET', '/api/routes')).status, 200);
  assert.equal((await as(all.access_token, 'GET', '/api/feed')).status, 200);
  assert.equal((await as(all.access_token, 'POST', '/api/checkins', { lat: -33.4, lng: 149.6, placeName: 'Lookout' })).status, 201);
  assert.equal((await as(all.access_token, 'GET', '/api/community-events')).status, 200);
  // Bad tokens are 401, and the cookie is not a fallback.
  assert.equal((await anon('GET', '/api/events', undefined, bearer('psat_nope'))).status, 401);
  assert.equal((await alice('GET', '/api/events', undefined, bearer('psat_nope'))).status, 401, 'a valid cookie does not rescue a bad token');
  assert.equal((await alice('GET', '/api/events', undefined, { Authorization: 'Basic abc' })).status, 401);
});

test('a bearer request acts as that user: visibility, and writes without an Origin header', async () => {
  const mk = async (visibility: string) => (await alice('POST', '/api/spots', { name: `S ${visibility}`, lat: -33.1, lng: 149.1, visibility })).json.id;
  const privateId = await mk('private');
  const publicId = await mk('public');
  const a = await connect(alice, 'spots:read checkins:write');
  const b = await connect(bob, 'spots:read checkins:write');
  const names = async (t: string) => (await as(t, 'GET', '/api/spots')).json.features?.map((f: any) => f.properties?.name) ?? (await as(t, 'GET', '/api/spots')).json.map((s: any) => s.name);
  assert.ok((await names(a.access_token)).includes('S private'), 'owner sees their private spot');
  assert.ok(!(await names(b.access_token)).includes('S private'), 'someone else does not');
  assert.equal((await as(b.access_token, 'GET', `/api/spots/${privateId}`)).status, 404);
  assert.equal((await as(a.access_token, 'GET', `/api/spots/${privateId}`)).status, 200);
  assert.equal((await as(b.access_token, 'GET', `/api/spots/${publicId}`)).status, 200);
  // The Origin check is for cookies; a bearer write passes with a foreign Origin, while the same cookie write does not.
  const foreign = { Origin: 'https://evil.test' };
  assert.equal((await anon('POST', '/api/checkins', { spotId: publicId }, { ...bearer(a.access_token), ...foreign })).status, 201);
  assert.equal((await alice('POST', '/api/checkins', { spotId: publicId }, foreign)).status, 403);
  // Even with the cookie in hand a bearer request is the token's user, not the cookie's.
  const both = await alice('GET', `/api/spots/${privateId}`, undefined, bearer(b.access_token));
  assert.equal(both.status, 404, 'bob\'s token, alice\'s cookie: bob');
});

test('refresh rotates, and presenting a spent refresh token ends the grant', async () => {
  const t = await connect(alice);
  const r1 = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  assert.equal(r1.status, 200);
  assert.notEqual(r1.json.refresh_token, t.refresh_token);
  assert.notEqual(r1.json.access_token, t.access_token);
  assert.equal(r1.json.scope, 'events:read spots:read');
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 401, 'the old access token went with the rotation');
  assert.equal((await as(r1.json.access_token, 'GET', '/api/events')).status, 200);
  const r2 = await token({ grant_type: 'refresh_token', refresh_token: r1.json.refresh_token });
  assert.equal(r2.status, 200);
  // Replay of a spent one: refused, and the live descendant dies too.
  const replay = await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  assert.equal(replay.status, 400);
  assert.equal(replay.json.error, 'invalid_grant');
  assert.equal((await as(r2.json.access_token, 'GET', '/api/events')).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: r2.json.refresh_token })).json.error, 'invalid_grant');
  // Another app's client_id cannot use it.
  const t2 = await connect(alice);
  const wrong = await anon('POST', '/oauth/token', { grant_type: 'refresh_token', client_id: 'other', refresh_token: t2.refresh_token });
  assert.equal(wrong.json.error, 'invalid_grant');
  // An expired access token is refused, but its refresh token still works.
  db.handle.prepare("UPDATE oauth_tokens SET expires_at = ? WHERE kind = 'access'").run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await as(t2.access_token, 'GET', '/api/events')).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: t2.refresh_token })).status, 200);
});

test('connected apps: listed for their owner only, revocable, and signing out does not revoke', async () => {
  const carol = app.client();
  await app.signIn(carol, 'google', { id: '555', name: 'Carol5' });
  assert.equal((await anon('GET', '/api/connected-apps')).status, 401);
  assert.deepEqual((await carol('GET', '/api/connected-apps')).json, []);
  const t = await connect(carol, 'events:read');
  await as(t.access_token, 'GET', '/api/events');
  const list = (await carol('GET', '/api/connected-apps')).json;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Convoyage');
  assert.deepEqual(list[0].scopes, ['events:read']);
  assert.ok(list[0].createdAt && list[0].lastUsedAt);
  assert.equal(JSON.stringify(list).includes(t.access_token), false);

  assert.equal((await bob('DELETE', `/api/connected-apps/${list[0].id}`)).status, 404, 'not bob\'s');
  await carol('POST', '/api/auth/logout');
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 200, 'signing out leaves the grant');
  const again = app.client();
  await app.signIn(again, 'google', { id: '555', name: 'Carol5' });
  assert.equal((await again('DELETE', `/api/connected-apps/${list[0].id}`)).status, 200);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token })).json.error, 'invalid_grant');
  assert.deepEqual((await again('GET', '/api/connected-apps')).json, []);
});

test('connecting an app again replaces its earlier grant', async () => {
  const dave = app.client();
  await app.signIn(dave, 'google', { id: '556', name: 'Dave5' });
  const one = await connect(dave);
  const two = await connect(dave);
  assert.equal((await as(one.access_token, 'GET', '/api/events')).status, 401);
  assert.equal((await as(two.access_token, 'GET', '/api/events')).status, 200);
  assert.equal((await dave('GET', '/api/connected-apps')).json.length, 1);
});

test('POST /oauth/revoke: either token ends the connection; unknown tokens are not an error', async () => {
  const t = await connect(alice);
  const bad = await anon('POST', '/oauth/revoke', { client_id: 'ghost', token: t.access_token });
  assert.equal(bad.status, 401);
  const other = await anon('POST', '/oauth/revoke', { client_id: 'other', token: t.access_token });
  assert.equal(other.status, 200);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 200, 'another app cannot revoke it');
  assert.equal((await anon('POST', '/oauth/revoke', { client_id: 'convoyage', token: 'psat_whatever' })).status, 200);
  assert.equal((await anon('POST', '/oauth/revoke', { client_id: 'convoyage', token: t.refresh_token })).status, 200);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 401);
  const u = await connect(alice);
  assert.equal((await anon('POST', '/oauth/revoke', { client_id: 'convoyage', token: u.access_token })).status, 200);
  assert.equal((await as(u.access_token, 'GET', '/api/events')).status, 401);
});

test('a suspended user\'s tokens stop working and a reinstated one gets none back; a deleted user\'s are gone', async () => {
  const eve = app.client();
  await app.signIn(eve, 'google', { id: '777', name: 'Eve77' });
  const eveId = await idOf(eve);
  const t = await connect(eve);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 200);
  assert.equal((await admin('PATCH', `/api/users/${eveId}`, { banned: true })).status, 200);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: t.refresh_token })).json.error, 'invalid_grant');
  assert.equal((await admin('PATCH', `/api/users/${eveId}`, { banned: false })).status, 200);
  assert.equal((await as(t.access_token, 'GET', '/api/events')).status, 401, 'reinstating does not bring it back');
  // A code issued before the suspension cannot be spent after it.
  const fay = app.client();
  await app.signIn(fay, 'google', { id: '778', name: 'Fay77' });
  const p = pkce();
  const code = (await consent(fay, authUrl(p))).searchParams.get('code')!;
  await admin('PATCH', `/api/users/${await idOf(fay)}`, { banned: true });
  assert.equal((await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: p.verifier })).json.error, 'invalid_grant');

  const gus = app.client();
  await app.signIn(gus, 'google', { id: '779', name: 'Gus77' });
  const gt = await connect(gus);
  assert.equal((await admin('DELETE', `/api/users/${await idOf(gus)}`)).status, 200);
  assert.equal((await as(gt.access_token, 'GET', '/api/events')).status, 401);
  assert.equal(db.handle.prepare('SELECT COUNT(*) AS n FROM oauth_grants WHERE user_id NOT IN (SELECT id FROM users)').get().n, 0);
});

test('the endpoints are rate limited', async () => {
  process.env.RATE_LIMITS = 'on';
  try {
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await anon('POST', '/oauth/token', { client_id: 'convoyage', grant_type: 'refresh_token', refresh_token: 'x' })).status);
    assert.equal(codes.at(-1), 429);
    assert.equal(codes[0], 400);
    assert.equal((await anon('GET', authUrl(pkce(), { client_id: 'nobody' }))).status, 400);
  } finally {
    process.env.RATE_LIMITS = 'off';
  }
});
