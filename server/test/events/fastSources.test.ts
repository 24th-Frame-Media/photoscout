import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FAST_EVENT_SOURCES, selectAdapters } from '../../src/events/refresh.js';

/**
 * The fast watch exists to make new listings appear sooner, and it stays cheap
 * only because it never touches the sources that cost a page load, a search
 * query or a browser. These tests pin that down without going near the network.
 */

test('the fast watch covers exactly the two cheap cached feeds', () => {
  assert.deepEqual([...FAST_EVENT_SOURCES].sort(), ['allevents', 'midnightspec']);
  assert.deepEqual(selectAdapters(FAST_EVENT_SOURCES).map((a) => a.name).sort(), ['allevents', 'midnightspec']);
});

test('the full pass still contains both fast sources and everything else', () => {
  const full = selectAdapters().map((a) => a.name);
  for (const name of FAST_EVENT_SOURCES) assert.ok(full.includes(name), `${name} missing from the full pass`);
  const watched = new Set(selectAdapters(FAST_EVENT_SOURCES).map((a) => a.name));
  assert.ok(
    full.some((name) => !watched.has(name)),
    'the fast list cannot be the whole list, or the watch would be a full refresh'
  );
});

test('an unknown source name selects nothing rather than everything', () => {
  assert.deepEqual(selectAdapters(['not-a-source']), []);
});
