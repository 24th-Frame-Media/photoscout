import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupCandidates, type CandidateRow } from '../src/candidateGroups.js';

const BASE_LAT = -33.0;
const BASE_LNG = 149.0;

function row(partial: Partial<CandidateRow> & { id: string }): CandidateRow {
  return {
    source: 'osm',
    ref: `node/${partial.id}`,
    name: '',
    lat: BASE_LAT,
    lng: BASE_LNG,
    tags: {},
    ...partial,
  };
}

/** Rough metres -> degrees at this latitude. */
function metresLat(m: number): number {
  return m / 111_320;
}

test('13 unnamed silo ways within 40 m become one Silo cluster', () => {
  const rows = Array.from({ length: 13 }, (_, i) => row({
    id: `silo-${i}`,
    lat: BASE_LAT + metresLat(i * 2),
    lng: BASE_LNG + i * 0.000005,
    tags: { kind: 'silo', man_made: 'silo' },
  }));

  const groups = groupCandidates(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 13);
  assert.equal(groups[0].name, 'Silo cluster');
  assert.equal(groups[0].ids.length, 13);
  assert.equal(groups[0].refs.length, 13);
});

test('two lookout nodes with the same name 40 m apart merge', () => {
  const groups = groupCandidates([
    row({ id: 'a', ref: 'node/1', name: 'Eagle Lookout', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT }),
    row({ id: 'b', ref: 'node/2', name: 'Eagle Lookout', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT + metresLat(40) }),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].name, 'Eagle Lookout');
  assert.deepEqual(groups[0].ids.sort(), ['a', 'b']);
});

test('contained names and an unnamed viewpoint within 60 m merge', () => {
  const groups = groupCandidates([
    row({ id: '1', ref: 'node/1', name: 'Pulpit Rock Lookout', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT }),
    row({ id: '2', ref: 'node/2', name: 'Pulpit Rock Lower Lookout', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT + metresLat(30) }),
    row({ id: '3', ref: 'node/3', name: 'Pulpit Rock Upper Lookout', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT + metresLat(45), lng: BASE_LNG + 0.00005 }),
    row({ id: '4', ref: 'node/4', name: '', tags: { tourism: 'viewpoint', kind: 'viewpoint' }, lat: BASE_LAT + metresLat(55) }),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 4);
  assert.equal(groups[0].name, 'Pulpit Rock Lookout');
});

test('two named distinct POIs 200 m apart stay separate', () => {
  const groups = groupCandidates([
    row({ id: 'a', ref: 'node/1', name: 'Alpha Bridge', tags: { man_made: 'bridge', kind: 'bridge' } }),
    row({ id: 'b', ref: 'node/2', name: 'Beta Tower', tags: { man_made: 'tower', kind: 'tower' }, lat: BASE_LAT + metresLat(200) }),
  ]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.count), [1, 1]);
});

test('two unnamed same-kind nodes 90 m apart stay separate', () => {
  const groups = groupCandidates([
    row({ id: 'a', ref: 'node/1', tags: { man_made: 'silo', kind: 'silo' } }),
    row({ id: 'b', ref: 'node/2', tags: { man_made: 'silo', kind: 'silo' }, lat: BASE_LAT + metresLat(90) }),
  ]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.count), [1, 1]);
});

test('tags, refs, sources, photos and enrichment are consolidated', () => {
  const enrichment = { model: 'test', worthShooting: true };
  const groups = groupCandidates([
    row({
      id: 'a', ref: 'node/1', name: 'Old Mill', source: 'osm',
      tags: { kind: 'museum', tourism: 'museum', description: 'Leader text', photos: 3, access: 'yes', operator: 'council' },
      fetchedAt: '2026-01-01T00:00:00.000Z',
    }),
    row({
      id: 'b', ref: 'node/2', name: 'Old Mill', source: 'commons',
      lat: BASE_LAT + metresLat(30),
      tags: { kind: 'museum', tourism: 'attraction', historic: 'ruins', photos: 8, sourceUrl: 'https://example.test/x' },
      fetchedAt: '2026-02-01T00:00:00.000Z',
      aiEnrichment: enrichment,
    }),
    row({
      id: 'c', ref: 'node/3', name: 'Old Mill', source: 'osm',
      lat: BASE_LAT + metresLat(20),
      tags: { heritage: 'yes' },
      fetchedAt: '2026-01-15T00:00:00.000Z',
    }),
  ]);

  assert.equal(groups.length, 1);
  const g = groups[0];
  assert.equal(g.count, 3);
  assert.deepEqual(g.refs, ['node/1', 'node/2', 'node/3']);
  assert.deepEqual([...g.sources].sort(), ['commons', 'osm']);
  // Leader tags win; missing keys are filled from members; photos stays numeric max.
  assert.equal(g.tags.tourism, 'museum');
  assert.equal(g.tags.description, 'Leader text');
  assert.equal(g.tags.historic, 'ruins');
  assert.equal(g.tags.heritage, 'yes');
  assert.equal(g.tags.photos, 8);
  assert.deepEqual(g.aiEnrichment, enrichment);
  assert.equal(g.fetchedAt, '2026-02-01T00:00:00.000Z');
  assert.deepEqual(g.kinds, ['museum', 'photos']);
});

test('a Commons cover image survives grouping and the first non-empty one wins', () => {
  const image = 'https://upload.wikimedia.org/wikipedia/commons/thumb/c/cc/Falls.jpg/400px-Falls.jpg';
  const groups = groupCandidates([
    row({
      id: 'a', ref: 'node/1', name: 'Falls Lookout',
      tags: { tourism: 'viewpoint', kind: 'viewpoint', image: '' },
    }),
    row({
      id: 'b', ref: 'node/2', name: 'Falls Lookout', source: 'commons',
      lat: BASE_LAT + metresLat(25),
      tags: {
        tourism: 'viewpoint', kind: 'viewpoint',
        image,
        imageTitle: 'Wentworth Falls',
        imagePageUrl: 'https://commons.wikimedia.org/wiki/File:Wentworth_Falls.jpg',
      },
    }),
    row({
      id: 'c', ref: 'node/3', name: 'Falls Lookout', source: 'commons',
      lat: BASE_LAT + metresLat(40),
      tags: { image: 'https://example.test/second.jpg' },
    }),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].tags.image, image);
  assert.equal(groups[0].tags.imageTitle, 'Wentworth Falls');
  assert.equal(groups[0].tags.imagePageUrl, 'https://commons.wikimedia.org/wiki/File:Wentworth_Falls.jpg');
});
