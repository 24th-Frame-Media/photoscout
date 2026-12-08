import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hasAutomotiveAnchor, isAnimalRacing, isAnimalRaceMeeting } from '../../src/events/animalRacing.js';
import { classifySubcategory, refineCategory } from '../../src/events/categories.js';
import { buildDecisionQuestions, readDecisionVerdict } from '../../src/events/enrich/decision.js';
import { readVerdict } from '../../src/events/enrich/schema.js';
import type { EnrichInput } from '../../src/events/enrich/schema.js';
import { classifyEvent } from '../../src/events/sources/topics.js';
import { detectVehicleProfile } from '../../src/events/vehicles.js';
import type { DecisionResponse } from '../../src/events/llm/types.js';

const input = (title: string, description = '', venueName = ''): EnrichInput => ({
  title,
  description,
  venueName,
  address: '',
  source: 'websearch',
  startTime: '2030-05-01T09:00:00Z',
  category: '',
});

test('the animal-racing guard separates horses and greyhounds from motor racing', () => {
  assert.equal(isAnimalRacing('Anzac Day Soldiers Saddle Race Meeting'), true);
  assert.equal(isAnimalRacing('Condobolin Picnic Races'), true);
  assert.equal(isAnimalRacing('Bathurst Gold Crown harness'), true);
  assert.equal(isAnimalRacing('Greyhound racing Bathurst'), true);
  assert.equal(isAnimalRaceMeeting('Towac Park Racecourse'), true, 'the racecourse alone is animal racing');
  assert.equal(isAnimalRaceMeeting('Bathurst 1000 race day'), false, 'Bathurst 1000 is a motor anchor');
  assert.equal(isAnimalRaceMeeting('Sydney Dragway race day'), false, 'dragway is a motor anchor');
  assert.equal(hasAutomotiveAnchor('Valvoline Raceway Sprintcars'), true);
  assert.equal(hasAutomotiveAnchor('Towac Park Racecourse'), false, 'racecourse is not a raceway');
});

test('animal race meetings classify as Sport', () => {
  assert.equal(classifyEvent('Anzac Day Soldiers Saddle Race Meeting', '', '', 'Towac Park Racecourse'), 'Sport');
  assert.equal(classifyEvent('Condobolin Picnic Races', '', '', 'Condobolin Racecourse'), 'Sport');
  assert.equal(classifyEvent('Bathurst Gold Crown harness', 'Harness racing at the showground'), 'Sport');
  assert.equal(classifyEvent('Greyhound racing Bathurst', '', '', 'Bathurst Greyhound Racing Club'), 'Sport');
  assert.equal(classifyEvent('Rosehill Gardens Raceday', '', '', 'Rosehill Gardens Racecourse'), 'Sport');
  assert.equal(classifyEvent('Melbourne Cup Day', 'Gates open at 9am'), 'Sport');
});

test('animal race meetings resolve to Sport / Racing even when a source or model said Motorsport', () => {
  assert.equal(refineCategory('Motorsport', 'Race', 'Anzac Day Soldiers Saddle Race Meeting', '', 'Towac Park Racecourse'), 'Sport');
  assert.equal(refineCategory('Motorsport', 'Race', 'Greyhound racing Bathurst'), 'Sport');
  assert.equal(refineCategory('Motorsport', 'Race', 'Condobolin Picnic Races'), 'Sport');
  assert.equal(refineCategory('Motorsport', 'Race', 'Bathurst 1000', '', 'Mount Panorama Circuit'), 'Motorsport');
  assert.equal(refineCategory('Motorsport', 'Race', 'Sydney Dragway Test n Tune'), 'Motorsport');
  assert.equal(
    classifySubcategory('Sport', 'Anzac Day Soldiers Saddle Race Meeting', '', 'Towac Park Racecourse'),
    'Racing',
  );
  assert.notEqual(
    classifySubcategory('Motorsport', 'Anzac Day Soldiers Saddle Race Meeting', '', 'Towac Park Racecourse'),
    'Race',
  );
});

test('motor racing regressions stay in Motorsport', () => {
  assert.equal(classifyEvent('Bathurst 1000'), 'Motorsport');
  assert.equal(classifyEvent('SMSP Track Night'), 'Motorsport');
  assert.equal(classifyEvent('Sydney Dragway Test n Tune'), 'Motorsport');
  assert.equal(classifyEvent('Valvoline Raceway Sprintcars'), 'Motorsport');
  assert.equal(classifyEvent('Drift day at Wakefield'), 'Motorsport');
});

test('animal racing yields no motorsport vehicle profile', () => {
  const greyhound = detectVehicleProfile('Greyhound racing Bathurst', '', 'Bathurst Greyhound Racing Club', 'Motorsport');
  assert.deepEqual(greyhound.vehicles, []);
  assert.deepEqual(greyhound.disciplines, []);

  const harness = detectVehicleProfile('Bathurst Gold Crown harness', 'Harness racing at the showground', '', 'Motorsport');
  assert.deepEqual(harness.vehicles, []);
  assert.deepEqual(harness.disciplines, []);

  const sprintcars = detectVehicleProfile('Valvoline Raceway Sprintcars', '', 'Valvoline Raceway', 'Motorsport');
  assert.ok(sprintcars.disciplines.includes('Speedway & Dirt Track'));
});

test('the categoriser prompt names animal racing as Sport', () => {
  const questions = buildDecisionQuestions(['classify']);
  const category = questions.category;
  assert.equal(category.type, 'choice');
  if (category.type !== 'choice') return;
  assert.ok(!Array.isArray(category.criteria));
  if (Array.isArray(category.criteria)) return;
  assert.match(category.criteria.Sport ?? '', /harness|greyhound/);
  assert.match(category.criteria.Motorsport ?? '', /Never horse, harness or greyhound/);
});

test('a model answering Motorsport for an animal meeting is corrected to Sport', () => {
  const response: DecisionResponse = {
    model: 'test',
    answers: {
      category: { type: 'choice', choice: 'Motorsport', probabilities: { Motorsport: 1 } },
    },
  };
  assert.equal(readDecisionVerdict(response, ['classify'], input('Anzac Day Soldiers Saddle Race Meeting', '', 'Towac Park Racecourse')).category, 'Sport');
  assert.equal(readDecisionVerdict(response, ['classify'], input('Bathurst 1000', '', 'Mount Panorama Circuit')).category, 'Motorsport');
  assert.equal(
    readVerdict({ category: 'Motorsport' }, ['classify'], input('Greyhound racing Bathurst')).category,
    'Sport',
  );
  assert.equal(readVerdict({ category: 'Motorsport' }, ['classify'], input('Bathurst 1000')).category, 'Motorsport');
});
