import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidatesQuery, mapCandidateElements } from '../src/sources/osm.js';

const BBOX = { south: -34.1, west: 150.9, north: -33.7, east: 151.4 };

test('candidatesQuery: one bounded Overpass query with broadened photogenic tags', () => {
  const query = candidatesQuery([BBOX]);

  for (const needle of [
    '["tourism"~"^(viewpoint|attraction|artwork|museum|gallery)$"]',
    '["historic"~"^(ruins|monument|memorial|castle|fort|archaeological_site)$"]',
    '["man_made"~"^(lighthouse|silo|water_tower|bridge|tower|observation_tower)$"]',
    '["natural"~"^(peak|waterfall|arch)$"]',
    '["leisure"~"^(park|garden|nature_reserve)$"]',
    '["amenity"="place_of_worship"]',
    '["railway"="station"]["disused"]',
  ]) {
    assert.ok(query.includes(needle), `missing ${needle}`);
  }

  assert.equal((query.match(/\[out:json\]/g) ?? []).length, 1);
  assert.ok(query.includes('out center tags;'));
  assert.ok(!query.includes('highway'), 'generic highway clauses stay out');
});

test('mapCandidateElements: nodes and ways (via center), deduped by ref', () => {
  const elements = [
    { type: 'node' as const, id: 1, lat: -33.42, lon: 149.58, tags: { tourism: 'viewpoint', name: 'Sunset Point' } },
    { type: 'way' as const, id: 2, center: { lat: -33.43, lon: 149.59 }, tags: { historic: 'ruins' } },
    { type: 'node' as const, id: 1, lat: -33.42, lon: 149.58, tags: { tourism: 'viewpoint', name: 'Sunset Point' } }, // duplicate
    { type: 'way' as const, id: 3, tags: { 'disused:railway': 'station' } }, // no center: dropped
  ];
  const rows = mapCandidateElements(elements as unknown as Parameters<typeof mapCandidateElements>[0]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].ref, 'node/1');
  assert.equal(rows[0].name, 'Sunset Point');
  assert.equal(rows[0].tags.kind, 'viewpoint');
  assert.equal(rows[1].ref, 'way/2');
  assert.equal(rows[1].lat, -33.43);
});

import { buildingsFromOverpass } from '../src/sources/osm.js';

test('buildingsFromOverpass: closes rings, derives height from tag or levels', () => {
  const sq = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 0 }];
  const fc = buildingsFromOverpass([
    { type: 'way', id: 1, geometry: [...sq, sq[0]], tags: { building: 'yes', height: '12 m' } },
    { type: 'way', id: 2, geometry: sq, tags: { building: 'yes', 'building:levels': '4' } },
    { type: 'way', id: 3, geometry: [...sq, sq[0]], tags: { building: 'yes' } },
    { type: 'way', id: 4, geometry: sq.slice(0, 2) },
  ]);
  assert.equal(fc.features.length, 3);
  assert.deepEqual(fc.features.map((f) => f.properties?.height), [12, 12, undefined]);
  const ring = fc.features[1].geometry.coordinates[0];
  assert.deepEqual(ring[0], ring[ring.length - 1]);
});
