import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startApp } from './httpHarness.js';

const app = await startApp();
after(() => app.close());

const alice = app.client();
await app.signIn(alice, 'google', { id: '111', name: 'Alice' });

const IMAGE = 'https://upload.wikimedia.org/wikipedia/commons/thumb/d/dd/Falls.jpg/400px-Falls.jpg';

test('a manual spot stores, updates and clears an http(s) cover image', async () => {
  const created = await alice('POST', '/api/spots', {
    name: 'Falls', lat: -33.7, lng: 150.3, coverImageUrl: IMAGE,
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.coverImageUrl, IMAGE);

  const cleared = await alice('PATCH', `/api/spots/${created.json.id}`, { coverImageUrl: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.coverImageUrl, null);

  const restored = await alice('PATCH', `/api/spots/${created.json.id}`, { coverImageUrl: IMAGE });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.coverImageUrl, IMAGE);

  const rejected = await alice('PATCH', `/api/spots/${created.json.id}`, { coverImageUrl: 'javascript:alert(1)' });
  assert.equal(rejected.status, 400);
});

test('promoting a Commons candidate copies its thumbnail to coverImageUrl', async () => {
  const db = new DatabaseSync(path.join(app.dataDir, 'photoscout.db'));
  db.prepare(
    `INSERT OR REPLACE INTO candidates (id, source, ref, name, lat, lng, tags, fetched_at)
     VALUES (?, 'commons', ?, ?, ?, ?, ?, ?)`,
  ).run(
    'cand-image', 'commons:-33.7:150.3', 'Wentworth Falls', -33.7, 150.3,
    JSON.stringify({ photos: 4, sourceUrl: 'https://commons.wikimedia.org/wiki/File:Falls.jpg', image: IMAGE }),
    new Date().toISOString(),
  );
  db.close();

  const promoted = await alice('POST', '/api/candidates/cand-image/promote');
  assert.equal(promoted.status, 201);
  assert.equal(promoted.json.coverImageUrl, IMAGE);
  // No uploaded photo yet, so the uploaded-cover fields stay empty.
  assert.equal(promoted.json.coverThumbUrl, null);
  assert.equal(promoted.json.photoCount, 0);
});
