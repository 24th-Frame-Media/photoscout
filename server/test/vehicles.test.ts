import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectVehicleProfile } from '../src/events/vehicles.js';
import { classifyEvent } from '../src/events/sources/topics.js';
import { photoScore } from '../src/events/photoScore.js';

test('detectVehicleProfile identifies motorsport disciplines and vehicle types', () => {
  const rally = detectVehicleProfile(
    'Forest Rally & Tarmac Stage',
    'Classic Escorts, WRX STi and Evo rally cars tackling gravel stages.',
    'Bathurst Regional',
    'Motorsport',
  );
  assert.ok(rally.disciplines.includes('Rally'));
  assert.ok(rally.vehicles.includes('JDM & Imports'));

  const trackDay = detectVehicleProfile(
    'Sydney Motorsport Park Track Day & Drift Practice',
    'Open pit lane happy laps for JDM Silvia S15, MX-5, and superbikes.',
    'Sydney Motorsport Park',
    'Motorsport',
  );
  assert.ok(trackDay.disciplines.includes('Track Day'));
  assert.ok(trackDay.disciplines.includes('Drift'));
  assert.ok(trackDay.vehicles.includes('JDM & Imports'));
  assert.ok(trackDay.vehicles.includes('Motorcycles'));

  const offroad = detectVehicleProfile(
    'High Country 4x4 Overland & Ute Muster',
    'LandCruiser and Patrol convoy plus classic Holdens on display.',
    'Showground',
    'Cars & bikes',
  );
  assert.ok(offroad.vehicles.includes('4x4 & Off-road'));
  assert.ok(offroad.vehicles.includes('Trucks & Utes'));
  assert.ok(offroad.vehicles.includes('Classic & Muscle'));
});

test('a street meet is a Cars & Coffee gathering, not drag racing', () => {
  const meet = detectVehicleProfile(
    'Bathurst Street Meet Catch Up',
    'A casual catch up for local cars.',
    'Bathurst',
    'Cars & bikes',
  );
  assert.ok(meet.disciplines.includes('Cars & Coffee'));
  assert.ok(!meet.disciplines.includes('Drag & Roll Racing'));
});

test('detectVehicleProfile ignores political rallies when not automotive', () => {
  const civic = detectVehicleProfile(
    'Town Hall Climate Rally & Community March',
    'Join local residents on the steps for speeches.',
    'Town Hall',
    'Community',
  );
  assert.deepEqual(civic.disciplines, []);
  assert.deepEqual(civic.vehicles, []);
});

test('classifyEvent and photoScore recognise motorsport, track days, drift, and rallies', () => {
  assert.equal(
    classifyEvent('Targa Classic Gravel Rally', 'Cars compete across closed forestry stages.'),
    'Motorsport',
  );
  assert.equal(
    classifyEvent('Wakefield Track Day & Time Attack', 'Superlap open pit lane session for street cars.'),
    'Motorsport',
  );
  assert.equal(
    classifyEvent('Sunday Cars and Coffee & Swap Meet', 'Bring your Mustang, classic Porsche, or cafe racer.'),
    'Cars & bikes',
  );

  const trackScore = photoScore({
    sourceId: 'ev-1',
    title: 'Weekend Track Day & Drift Matsuri',
    description: 'Twin drifting and time attack on the main circuit.',
    startTime: '2030-05-01T09:00:00Z',
    category: 'Motorsport',
    imageUrl: 'https://example.test/drift.jpg',
    url: 'https://example.test/ev-1',
  });
  assert.ok(trackScore >= 70, `expected >= 70, got ${trackScore}`);
});
