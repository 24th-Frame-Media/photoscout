import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../src/db.js';
import { upsertCandidates } from '../src/sources/osm.js';

test('upsertCandidates: OSM and Commons rows merge into one candidates table', () => {
  const db = createDb(':memory:');
  const now = '2026-01-01T00:00:00.000Z';

  upsertCandidates(
    db,
    'osm',
    [{ ref: 'node/1', name: 'Lookout', lat: -33.8, lng: 151.2, tags: { tourism: 'viewpoint', kind: 'viewpoint' } }],
    now,
  );
  upsertCandidates(
    db,
    'commons',
    [{ ref: 'commons:-33.80000:151.20000', name: 'Photo spot near Sydney', lat: -33.8, lng: 151.2, tags: { photos: 4, sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg' } }],
    now,
  );

  const rows = db.handle.prepare('SELECT source, ref, name, tags FROM candidates ORDER BY source').all() as {
    source: string;
    ref: string;
    name: string;
    tags: string;
  }[];
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.source), ['commons', 'osm']);
  assert.deepEqual(JSON.parse(rows[0].tags), { photos: 4, sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg' });
  assert.equal(JSON.parse(rows[1].tags).kind, 'viewpoint');
});

test('upsertCandidates: a refresh updates by source+ref instead of duplicating', () => {
  const db = createDb(':memory:');
  const ref = 'commons:-33.80000:151.20000';
  const row = { ref, name: 'First name', lat: -33.8, lng: 151.2, tags: { photos: 3 } };

  upsertCandidates(db, 'commons', [row], '2026-01-01T00:00:00.000Z');
  upsertCandidates(db, 'commons', [{ ...row, name: 'Second name', tags: { photos: 5 } }], '2026-01-08T00:00:00.000Z');

  const rows = db.handle.prepare('SELECT name, tags, fetched_at FROM candidates WHERE source = ? AND ref = ?').all('commons', ref) as {
    name: string;
    tags: string;
    fetched_at: string;
  }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Second name');
  assert.deepEqual(JSON.parse(rows[0].tags), { photos: 5 });
  assert.equal(rows[0].fetched_at, '2026-01-08T00:00:00.000Z');
});
