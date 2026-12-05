import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CATEGORY_TREE, classifySubcategory, refineCategory } from '../../src/events/categories.js';

test('cars and bikes split into the specific kind of gathering', () => {
  assert.equal(classifySubcategory('Cars & bikes', 'Cars and Coffee Bathurst'), 'Car meet');
  assert.equal(classifySubcategory('Cars & bikes', 'Bathurst Swap Meet'), 'Swap meet');
  assert.equal(classifySubcategory('Cars & bikes', 'Show and Shine'), 'Show & shine');
  assert.equal(classifySubcategory('Cars & bikes', 'Classic Car Auction'), 'Auction');
  assert.equal(classifySubcategory('Cars & bikes', 'Bathurst Street Meet Catch Up', 'Casual catch up at 4WD Supacentre.'), 'Car meet');
});

test('motorsport splits race, track day, rally and drift', () => {
  assert.equal(classifySubcategory('Motorsport', 'Bathurst 1000 race weekend'), 'Race');
  assert.equal(classifySubcategory('Motorsport', 'Happy laps and test and tune'), 'Track day');
  assert.equal(classifySubcategory('Motorsport', 'Tarmac rally special stage'), 'Rally');
  assert.equal(classifySubcategory('Motorsport', 'Drift practice night'), 'Drift');
  assert.equal(classifySubcategory('Motorsport', 'Speedway sprintcars'), 'Speedway');
});

test('the tree offers the same names the classifier returns', () => {
  for (const [main, names] of Object.entries(CATEGORY_TREE)) {
    assert.ok(names.length > 0, `${main} has a second level`);
    const seen = classifySubcategory(main, names[0]);
    assert.ok(seen === '' || names.includes(seen), `${seen} is in ${main}`);
  }
});

test('an unknown main category gets no invented subcategory', () => {
  assert.equal(classifySubcategory('Event', 'Anything at all'), '');
});

test('a catch-all event is lifted to a real main category by its second level', () => {
  assert.equal(classifySubcategory('Event', 'Holiday Craft Series'), 'Workshop');
  assert.equal(refineCategory('Event', 'Workshop'), 'Arts & culture');
  assert.equal(refineCategory('Event', 'Market'), 'Markets');
  assert.equal(refineCategory('Live music', 'Workshop'), 'Live music', 'a chosen category is not overridden');
});

test('a car or bike show is Cars & bikes even if a source called it Arts & culture', () => {
  assert.equal(refineCategory('Arts & culture', '', 'Bathurst Bike Show', 'A grassroots celebration'), 'Cars & bikes');
  assert.equal(refineCategory('Event', '', 'Cars and Coffee Bathurst'), 'Cars & bikes');
  assert.equal(refineCategory('Event', 'Show', 'Royal Bathurst Show', 'The district agricultural show'), 'Arts & culture');
  assert.equal(refineCategory('Arts & culture', '', 'Bathurst Street Meet Catch Up', 'A casual catch up for local cars'), 'Cars & bikes');
});
