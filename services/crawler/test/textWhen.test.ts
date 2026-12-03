import { test } from 'node:test';
import assert from 'node:assert/strict';

import { whenFromText } from '../src/shared/textWhen.js';

// The crawl that produced a 2027 Shamrock Rally from a page whose event was in
// March 2026: an event page repeats its date without the year in a header
// widget, and reading that first rolled it forward. Fixed 'now' after the
// event, as the real crawl was.
const NOW = new Date('2026-12-03T14:00:00Z');

test('a bare date borrows the year spelled out beside it', () => {
  const when = whenFromText('March 14 @ 12:00 pm ... Saturday 14th March 2026', null, NOW);
  assert.equal(when, null);
});

test('a bare date with no year anywhere still rolls forward', () => {
  const when = whenFromText('Summer meet on 14 March', null, NOW);
  assert.equal(when?.startTime, '2027-03-13T13:00:00.000Z');
  assert.equal(when?.dateOnly, true);
});

test('a past page is not revived by a relative phrase elsewhere on it', () => {
  const when = whenFromText(
    'This event has passed. March 14 @ 12:00 pm. Saturday 14th March 2026. See what is on this weekend.',
    null,
    NOW
  );
  assert.equal(when, null);
});

test('a year on another date is a deadline, not the event year', () => {
  const when = whenFromText('10 January event. Book by 20 December 2026.', null, NOW);
  assert.equal(when?.startTime, '2027-01-09T13:00:00.000Z');
  assert.equal(when?.dateOnly, true);
});

test('a relative phrase with no date at all still works', () => {
  const when = whenFromText('Cars and coffee this Sunday', null, NOW);
  assert.equal(when?.startTime, '2026-12-05T13:00:00.000Z');
  assert.equal(when?.dateOnly, true);
});
