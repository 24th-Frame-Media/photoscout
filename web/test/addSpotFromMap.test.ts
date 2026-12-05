import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAddSpotFromMap, type MapMode } from '../src/map/addSpotFromMap.js';

const user = { id: 'u1', username: 'sam' };
const editor = { type: 'spot', draft: { lat: 0, lng: 0 } };

test('a signed-in user browsing with no editor may add a spot from the map', () => {
  assert.equal(canAddSpotFromMap(user, 'browse', null, false), true);
});

test('a signed-out visitor may not add a spot from the map', () => {
  assert.equal(canAddSpotFromMap(null, 'browse', null, false), false);
  assert.equal(canAddSpotFromMap(undefined, 'browse', null, false), false);
});

test('an open editor or route staging blocks the map gesture', () => {
  assert.equal(canAddSpotFromMap(user, 'browse', editor, false), false);
  assert.equal(canAddSpotFromMap(user, 'browse', null, true), false);
});

test('pick-spot, draw and anchor modes consume the click themselves', () => {
  for (const mode of ['pick-spot', 'draw', 'anchor'] satisfies MapMode[]) {
    assert.equal(canAddSpotFromMap(user, mode, null, false), false, mode);
  }
});
