import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';

const app = await startApp();
after(() => app.close());

const alice = app.client();
const bob = app.client();
await app.signIn(alice, 'google', { id: 'shoot-1', name: 'Alice' });
await app.signIn(bob, 'google', { id: 'shoot-2', name: 'Bob' });

const SHOOT_KEYS = ['endTime', 'id', 'lat', 'lng', 'notes', 'spotId', 'spotName', 'startTime', 'status', 'title'];

/** Create a shoot for Alice and return it. */
async function makeShoot(body: Record<string, unknown>) {
  const res = await alice('POST', '/api/shoots', body);
  assert.equal(res.status, 201, res.text);
  return res.json.shoot as Record<string, any>;
}

test('shoots need a session', async () => {
  assert.equal((await app.client()('GET', '/api/shoots')).status, 401);
});

test('create, list, update and delete your own shoot', async () => {
  const created = await makeShoot({
    title: '  Dawn at Nobbys  ',
    notes: 'bring the 70-200',
    startTime: '2035-01-10T05:00:00.000Z',
    endTime: '2035-01-10T07:00:00.000Z',
    status: 'booked',
  });
  assert.deepEqual(Object.keys(created).sort(), SHOOT_KEYS);
  assert.equal(created.title, 'Dawn at Nobbys', 'title is trimmed');
  assert.equal(created.notes, 'bring the 70-200');
  assert.equal(created.startTime, '2035-01-10T05:00:00.000Z');
  assert.equal(created.endTime, '2035-01-10T07:00:00.000Z');
  assert.equal(created.status, 'booked');
  assert.equal(created.spotId, null);
  assert.equal(created.spotName, '');
  assert.equal(created.lat, null);
  assert.equal(created.lng, null);

  const listed = await alice('GET', '/api/shoots?from=2035-01-01T00:00:00.000Z&to=2035-02-01T00:00:00.000Z');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.shoots.map((s: { id: string }) => s.id), [created.id]);

  const one = await alice('GET', `/api/shoots/${created.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.json.shoot, created);

  const updated = await alice('PATCH', `/api/shoots/${created.id}`, {
    title: 'Sunrise at Nobbys',
    status: 'done',
    endTime: null,
    notes: '',
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.shoot.title, 'Sunrise at Nobbys');
  assert.equal(updated.json.shoot.status, 'done');
  assert.equal(updated.json.shoot.endTime, null);
  assert.equal(updated.json.shoot.notes, '');
  assert.equal(updated.json.shoot.startTime, created.startTime);

  const removed = await alice('DELETE', `/api/shoots/${created.id}`);
  assert.deepEqual(removed.json, { ok: true });
  assert.equal((await alice('GET', `/api/shoots/${created.id}`)).status, 404);
  assert.equal((await alice('DELETE', `/api/shoots/${created.id}`)).status, 404);
});

test('another user cannot read, update or delete your shoot', async () => {
  const created = await makeShoot({
    title: 'Alice only',
    startTime: '2035-02-02T09:00:00.000Z',
  });

  assert.equal((await bob('GET', `/api/shoots/${created.id}`)).status, 404);
  assert.equal((await bob('PATCH', `/api/shoots/${created.id}`, { title: 'Mine now' })).status, 404);
  assert.equal((await bob('DELETE', `/api/shoots/${created.id}`)).status, 404);
  assert.deepEqual((await bob('GET', '/api/shoots?from=2035-01-01T00:00:00.000Z&to=2035-03-01T00:00:00.000Z')).json.shoots, []);

  const still = await alice('GET', `/api/shoots/${created.id}`);
  assert.equal(still.status, 200);
  assert.equal(still.json.shoot.title, 'Alice only');
});

test('invalid titles, dates, statuses and notes are refused', async () => {
  const base = { title: 'Valid', startTime: '2035-04-01T09:00:00.000Z' };
  const cases: Record<string, unknown>[] = [
    {},
    { startTime: base.startTime },
    { ...base, title: '' },
    { ...base, title: '   ' },
    { ...base, title: 'x'.repeat(201) },
    { title: 'Valid' },
    { ...base, startTime: 'not-a-date' },
    { ...base, endTime: 'not-a-date' },
    { ...base, endTime: '2035-03-31T09:00:00.000Z' },
    { ...base, endTime: '2035-04-09T09:00:00.000Z' },
    { ...base, status: 'maybe' },
    { ...base, status: 1 },
    { ...base, notes: 'x'.repeat(2001) },
    { ...base, lat: 91 },
    { ...base, lng: 181 },
  ];
  for (const body of cases) {
    const res = await alice('POST', '/api/shoots', body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
  }

  const made = await makeShoot(base);
  assert.equal((await alice('PATCH', `/api/shoots/${made.id}`, { title: '' })).status, 400);
  assert.equal((await alice('PATCH', `/api/shoots/${made.id}`, { startTime: 'soon' })).status, 400);
  assert.equal((await alice('PATCH', `/api/shoots/${made.id}`, { status: 'cancelled-ish' })).status, 400);
  assert.equal((await alice('PATCH', `/api/shoots/${made.id}`, { endTime: '2035-03-01T00:00:00.000Z' })).status, 400);

  assert.equal((await alice('POST', '/api/shoots', { ...base, spotId: 'no-such-spot' })).status, 404);
});

test('a shoot snapshots the spot it is planned from', async () => {
  const spot = await alice('POST', '/api/spots', {
    name: 'Nobbys Lighthouse',
    lat: -32.9189,
    lng: 151.7986,
    visibility: 'private',
  });
  assert.equal(spot.status, 201);

  const fromSpot = await makeShoot({
    spotId: spot.json.id,
    startTime: '2035-05-01T18:00:00.000Z',
  });
  assert.equal(fromSpot.spotId, spot.json.id);
  assert.equal(fromSpot.title, 'Nobbys Lighthouse', 'a shoot on a spot takes its name');
  assert.equal(fromSpot.spotName, 'Nobbys Lighthouse');
  assert.equal(fromSpot.lat, -32.9189);
  assert.equal(fromSpot.lng, 151.7986);

  // Explicit values win over the snapshot.
  const overridden = await makeShoot({
    spotId: spot.json.id,
    title: 'Custom title',
    spotName: 'Custom name',
    lat: -32.9,
    lng: 151.8,
    startTime: '2035-05-02T18:00:00.000Z',
  });
  assert.deepEqual(
    [overridden.title, overridden.spotName, overridden.lat, overridden.lng],
    ['Custom title', 'Custom name', -32.9, 151.8],
  );

  // A private spot belonging to somebody else is not available.
  const bobsPrivate = await bob('POST', '/api/spots', {
    name: 'Bob private',
    lat: -33.1,
    lng: 151.2,
    visibility: 'private',
  });
  assert.equal(bobsPrivate.status, 201);
  assert.equal(
    (await alice('POST', '/api/shoots', { spotId: bobsPrivate.json.id, startTime: '2035-05-03T18:00:00.000Z' })).status,
    404,
  );

  // An unlisted spot is readable by id, so it can be used.
  const bobsUnlisted = await bob('POST', '/api/spots', {
    name: 'Bob unlisted',
    lat: -33.2,
    lng: 151.3,
    visibility: 'unlisted',
  });
  assert.equal(bobsUnlisted.status, 201);
  const unlistedShoot = await makeShoot({ spotId: bobsUnlisted.json.id, startTime: '2035-05-04T18:00:00.000Z' });
  assert.equal(unlistedShoot.spotName, 'Bob unlisted');
  assert.equal(unlistedShoot.lat, -33.2);

  // Deleting the spot clears the link but keeps the snapshot.
  assert.equal((await alice('DELETE', `/api/spots/${spot.json.id}`)).status, 200);
  const afterSpot = await alice('GET', `/api/shoots/${fromSpot.id}`);
  assert.equal(afterSpot.status, 200);
  assert.equal(afterSpot.json.shoot.spotId, null);
  assert.equal(afterSpot.json.shoot.spotName, 'Nobbys Lighthouse');
  assert.equal(afterSpot.json.shoot.lat, -32.9189);
});

test('the list filters by start time and sorts', async () => {
  const jan = await makeShoot({ title: 'January', startTime: '2036-01-15T09:00:00.000Z' });
  const mar = await makeShoot({ title: 'March', startTime: '2036-03-15T09:00:00.000Z' });
  await makeShoot({ title: 'December', startTime: '2036-12-15T09:00:00.000Z' });

  const inRange = await alice('GET', '/api/shoots?from=2036-01-01T00:00:00.000Z&to=2036-03-31T00:00:00.000Z');
  assert.equal(inRange.status, 200);
  assert.deepEqual(inRange.json.shoots.map((s: { title: string }) => s.title), ['January', 'March']);

  const narrow = await alice('GET', '/api/shoots?from=2036-01-01T00:00:00.000Z&to=2036-02-01T00:00:00.000Z');
  assert.deepEqual(narrow.json.shoots.map((s: { id: string }) => s.id), [jan.id]);

  const justMarch = await alice('GET', '/api/shoots?from=2036-03-01T00:00:00.000Z&to=2036-04-01T00:00:00.000Z');
  assert.deepEqual(justMarch.json.shoots.map((s: { id: string }) => s.id), [mar.id]);

  assert.equal((await alice('GET', '/api/shoots?from=nope')).status, 400);
  assert.equal((await alice('GET', '/api/shoots?from=2036-01-01T00:00:00.000Z&to=nope')).status, 400);
  assert.equal(
    (await alice('GET', '/api/shoots?from=2036-02-01T00:00:00.000Z&to=2036-01-01T00:00:00.000Z')).status,
    400,
  );
});
