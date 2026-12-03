import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photoscout-events-review-'));
process.env.EVENT_SCOUT_DATA = tmpDir;

const { cullReason } = await import('../../src/events/cull.js');
const { db } = await import('../../src/events/db.js');
const { getMergedEvent, reviewGroup, revetGroup } = await import('../../src/events/events.js');

const futureStart = new Date(Date.now() + 5 * 86_400_000).toISOString();

test('cullReason honours admin manualVet approve and reject overrides', () => {
  const base = {
    lat: null,
    lng: null,
    locality: '',
    area: '',
    category: 'Motorsport',
    starred: false,
    unknownLocation: true,
    sources: [{ source: 'crawler', url: 'https://example.test/e/1' }],
    edited: [],
    notEvent: 'Weekly pub trivia',
  };
  const rules = {
    cullOutsideAreas: true,
    excludedCategories: ['Trivia'],
    areaHiddenCategories: {},
    areaRegions: [],
  };
  const hubs = [{ name: 'Bathurst', lat: -33.42, lng: 149.58, radiusKm: 40 }];

  // Without override, AI reject culls it.
  assert.match(cullReason(base, hubs, rules) ?? '', /Weekly pub trivia/);

  // Manual approval overrides AI rejection, unknown location, and outside-area culls.
  assert.equal(
    cullReason({ ...base, manualVet: 'approved', manualVetReason: 'Confirmed charity show & shine' }, hubs, rules),
    null,
  );

  // Manual rejection takes precedence even over starred/manual events.
  assert.equal(
    cullReason({ ...base, starred: true, manualVet: 'rejected', manualVetReason: 'Duplicate event' }, hubs, rules),
    'Rejected by admin: Duplicate event',
  );
});

test('reviewGroup and revetGroup update DB overrides, hidden flag, and AI vet cache', () => {
  const info = db
    .prepare(
      `INSERT INTO events (source, source_id, title, description, start_time, venue_name, address,
                           category, photo_score, dedupe_group, llm_vet_note, llm_vetted_at, first_seen_at)
       VALUES ('crawler', 'rev-1', 'Bathurst Track Day', 'Open pit lane sprints', ?, 'Mount Panorama',
               'Mount Panorama, Bathurst NSW', 'Motorsport', 80, 'g-rev-1', 'Looked like news', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    )
    .run(futureStart);
  const eventId = Number(info.lastInsertRowid);
  db.prepare(
    `INSERT INTO event_enrichment (event_id, content_hash, model, ok, note, enriched_at)
     VALUES (?, 'hash-1', 'jev-1', 1, '', '2026-12-01T00:00:00Z')`
  ).run(eventId);

  const approved = reviewGroup('g-rev-1', 'approved', 'Verified circuit booking');
  assert.equal(approved.manualVet, 'approved');
  assert.equal(approved.manualVetReason, 'Verified circuit booking');
  assert.equal(approved.hidden, false);
  assert.equal(approved.culled, null);

  const rejected = reviewGroup('g-rev-1', 'rejected', 'Cancelled due to weather');
  assert.equal(rejected.manualVet, 'rejected');
  assert.equal(rejected.manualVetReason, 'Cancelled due to weather');
  assert.equal(rejected.hidden, true);
  assert.equal(rejected.culled, 'Rejected by admin: Cancelled due to weather');

  const cleared = reviewGroup('g-rev-1', 'clear');
  assert.equal(cleared.manualVet, '');
  assert.equal(cleared.manualVetReason, '');
  assert.equal(cleared.hidden, false);

  const revet = revetGroup('g-rev-1');
  assert.equal(revet.cleared, 1);
  const after = getMergedEvent('g-rev-1');
  assert.ok(after);
  assert.equal(after.notEvent, '');
});
