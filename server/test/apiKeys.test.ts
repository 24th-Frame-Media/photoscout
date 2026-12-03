import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';
import { API_KEY_PREFIX, apiKeyUser } from '../src/apiKeys.js';

const app = await startApp({ ADMIN_IDS: 'google:1' });
const { db } = await import('../src/db.js');
after(() => app.close());

const admin = app.client();
const alice = app.client();
const anon = app.client();
await app.signIn(admin, 'google', { id: '1', name: 'Boss' });
await app.signIn(alice, 'google', { id: '42', name: 'Alice' });

test('personal API keys: create, list, authenticate via Bearer and X-API-Key, enforce scopes, and revoke', async () => {
  const created = await alice('POST', '/api/api-keys', {
    name: 'iOS Companion',
    scopes: ['spots:read', 'spots:write', 'light:read'],
    expiresInDays: 30,
  });
  assert.equal(created.status, 201);
  assert.ok(created.json.key.startsWith(API_KEY_PREFIX));
  assert.equal(created.json.name, 'iOS Companion');
  assert.deepEqual(created.json.scopes, ['spots:read', 'spots:write', 'light:read']);
  assert.ok(created.json.expiresAt);

  // Key is hashed at rest; never stored in plaintext.
  const plainRow = db.handle.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE key_hash = ?').get(created.json.key) as { n: number };
  assert.equal(plainRow.n, 0);

  // Listing returns metadata without the secret key.
  const listed = await alice('GET', '/api/api-keys');
  assert.equal(listed.status, 200);
  assert.equal(listed.json.keys.length, 1);
  assert.equal(listed.json.keys[0].key, undefined);
  assert.equal(listed.json.keys[0].prefix, created.json.prefix);
  assert.ok(listed.json.availableScopes['light:read']);

  const key = created.json.key as string;

  // Authenticate with Authorization: Bearer <key>
  const spotCreate = await anon(
    'POST',
    '/api/spots',
    { name: 'API Created Spot', lat: -33.42, lng: 149.58, visibility: 'private' },
    { Authorization: `Bearer ${key}` },
  );
  assert.equal(spotCreate.status, 201);
  const spotId = spotCreate.json.id as string;

  // Authenticate with X-API-Key: <key>
  const lightRes = await anon('GET', `/api/spots/${spotId}/light`, undefined, { 'X-API-Key': key });
  assert.equal(lightRes.status, 200);
  assert.equal(lightRes.json.spotId, spotId);

  // Scope enforcement: key does NOT have events:read or api-keys management.
  assert.equal((await anon('GET', '/api/events', undefined, { 'X-API-Key': key })).status, 403);
  assert.equal((await anon('GET', '/api/api-keys', undefined, { 'X-API-Key': key })).status, 403);

  // Bad key returns 401 and ignores cookies.
  assert.equal((await alice('GET', '/api/spots', undefined, { 'X-API-Key': 'ps_live_bad' })).status, 401);

  // Revoke key -> immediately stops working.
  assert.equal((await alice('DELETE', `/api/api-keys/${created.json.id}`)).status, 200);
  assert.equal((await anon('GET', `/api/spots/${spotId}`, undefined, { 'X-API-Key': key })).status, 401);
});

test('personal API keys: expiry and account suspension immediately invalidate keys', async () => {
  const bob = app.client();
  await app.signIn(bob, 'google', { id: '99', name: 'Bob' });
  const created = await bob('POST', '/api/api-keys', {
    name: 'CLI script',
    scopes: ['events:read', 'light:read'],
    expiresInDays: 1,
  });
  assert.equal(created.status, 201);
  const key = created.json.key as string;

  // Future time past expiry returns null.
  assert.ok(apiKeyUser(db, key, Date.now()));
  assert.equal(apiKeyUser(db, key, Date.now() + 2 * 86_400_000), null);

  // Suspending Bob wipes his API keys.
  const bobStatus = await bob('GET', '/api/auth/status');
  const bobId = bobStatus.json.user.id as string;
  assert.equal((await admin('PATCH', `/api/users/${bobId}`, { banned: true })).status, 200);
  assert.equal((await anon('GET', '/api/events', undefined, { 'X-API-Key': key })).status, 401);
});
