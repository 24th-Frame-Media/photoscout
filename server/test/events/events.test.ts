import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bumpEventsVersion, compareStartTime, eventsVersion, toListItem } from '../../src/events/events.js';
import type { MergedEvent } from '../../src/events/events.js';

function event(over: Partial<MergedEvent> = {}): MergedEvent {
  return {
    group: 'g1', title: 'Bathurst Weekend Run', rawTitle: 'raw title',
    description: 'A drive over the mountain.', startTime: '2026-09-25T09:00:00.000Z', endTime: null,
    venueName: 'Mount Panorama', address: '1 Mountain Straight, Bathurst NSW',
    locality: 'Bathurst', place: 'Bathurst', area: 'Bathurst', lat: null, lng: null,
    imageUrl: '', category: 'Motorsport', priceText: '', isOnline: false, dateOnly: false,
    photoScore: 70, starred: false, hidden: false,
    firstSeenAt: null, shownAt: null, notEvent: '', scrapedStart: '', scrapedDateOnly: false, whenNote: '', status: '', statusNote: '', pending: false, unknownLocation: false, culled: null,
    sources: [{ source: 'MIDNIGHT_SPEC', url: 'https://example.test/1' }],
    images: [],
    members: [{ id: 1, source: 'MIDNIGHT_SPEC', title: 'raw', url: 'https://example.test/1', imageUrl: '', startTime: '', venueName: '', parent: false }],
    manual: false, series: '', note: '', enriched: {}, edited: [],
    rawDescription: 'the original blurb before it was cleaned up',
    ...over,
  };
}

// --- toListItem --------------------------------------------------------------

test('the list shape drops the raw fields and trims each member', () => {
  const item = toListItem(event());
  assert.equal('rawTitle' in item, false);
  assert.equal('rawDescription' in item, false);
  assert.deepEqual(item.members, [{ id: 1, source: 'MIDNIGHT_SPEC', title: 'raw', parent: false }]);
  // Everything the grid actually reads survives untouched.
  assert.equal(item.title, 'Bathurst Weekend Run');
  assert.deepEqual(item.sources, [{ source: 'MIDNIGHT_SPEC', url: 'https://example.test/1' }]);
});

// --- version counter ----------------------------------------------------------

test('bumpEventsVersion moves the counter every write writers can key an ETag or cache off', () => {
  const before = eventsVersion();
  bumpEventsVersion();
  assert.equal(eventsVersion(), before + 1);
  bumpEventsVersion();
  assert.equal(eventsVersion(), before + 2);
});

// --- served order -------------------------------------------------------------

test('compareStartTime: instants rather than strings, archive reversed, undated last', () => {
  // 2030-01-10T09:00+11:00 is 2030-01-09T22:00Z: the earlier instant, even
  // though the text sorts after 2030-01-10T08:00Z.
  const sydney = event({ startTime: '2030-01-10T09:00:00+11:00' });
  const utc = event({ startTime: '2030-01-10T08:00:00Z' });
  assert.ok(utc.startTime < sydney.startTime, 'a text sort would say the opposite');
  assert.ok(compareStartTime(sydney, utc) < 0);
  assert.ok(compareStartTime(utc, sydney) > 0);
  assert.ok(compareStartTime(utc, sydney, true) < 0, 'the archive runs newest first');
  assert.equal(compareStartTime(sydney, { ...sydney }), 0, 'a tie keeps the input order');

  const bad = event({ startTime: 'soon' });
  assert.ok(compareStartTime(utc, bad) < 0, 'an undated event is last');
  assert.ok(compareStartTime(bad, utc) > 0);
  assert.ok(compareStartTime(bad, utc, true) > 0, 'and stays last in the archive');
  assert.equal(compareStartTime(bad, event({ startTime: '' })), 0);
});
