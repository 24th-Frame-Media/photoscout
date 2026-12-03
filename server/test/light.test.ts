import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';
import {
  angleDiff,
  dayPhases,
  lightSummary,
  planSunBearing,
  spotLightSummary,
  spotShootPlan,
} from '../src/light.js';

const BATHURST = { lat: -33.419, lng: 149.577 };
const SYDNEY_TZ = 660; // AEDT (+11h)

test('light maths: dayPhases covers 24 hours continuously with sunrise, day, sunset and night', () => {
  const date = new Date('2026-11-24T01:00:00.000Z'); // midday AEDT
  const bands = dayPhases(date, BATHURST.lat, BATHURST.lng, SYDNEY_TZ);
  assert.ok(bands.length >= 6);
  for (let i = 1; i < bands.length; i++) {
    assert.equal(bands[i].start, bands[i - 1].end, 'bands are contiguous');
  }
  const phases = new Set(bands.map((b) => b.phase));
  assert.ok(phases.has('day'));
  assert.ok(phases.has('sunrise'));
  assert.ok(phases.has('sunset'));
  assert.ok(phases.has('golden_pm'));
});

test('light maths: angleDiff normalizes across north (0/360)', () => {
  assert.equal(angleDiff(5, 355), 10);
  assert.equal(angleDiff(355, 5), -10);
  assert.equal(angleDiff(180, 0), 180);
});

test('light maths: planSunBearing finds an accurate match for east sunrise bearing', () => {
  const hits = planSunBearing({
    lat: BATHURST.lat,
    lng: BATHURST.lng,
    bearingDeg: 90,
    phase: 'sunrise',
    startDate: new Date('2026-01-01T01:00:00.000Z'),
    days: 365,
    tzOffsetMin: SYDNEY_TZ,
  });
  assert.ok(hits.length > 0);
  const best = hits.reduce((a, b) => (a.absoluteErrorDeg < b.absoluteErrorDeg ? a : b));
  assert.ok(best.absoluteErrorDeg < 1, `expected <1° error near equinox, got ${best.absoluteErrorDeg}`);
});

test('light maths: spotShootPlan scores golden hour and alignment windows', () => {
  const summary = lightSummary({
    lat: BATHURST.lat,
    lng: BATHURST.lng,
    at: new Date('2026-11-24T01:00:00.000Z'),
    tzOffsetMin: SYDNEY_TZ,
  });
  assert.ok(summary.sunriseSunset.sunset);
  const spot = {
    id: 'spot-1',
    lat: BATHURST.lat,
    lng: BATHURST.lng,
    facingDeg: summary.sunriseSunset.sunset!.azimuthDeg,
    goodTimes: { phases: ['sunset' as const, 'golden_pm' as const], months: [], days: 'any' as const, conditions: [] },
  };
  const spotLight = spotLightSummary(spot, { at: new Date('2026-11-24T01:00:00.000Z'), tzOffsetMin: SYDNEY_TZ });
  assert.ok(spotLight.nextGoodWindow, 'finds next good window');
  assert.ok(spotLight.alignments.length >= 1, 'finds alignment on sunset bearing');

  const plan = spotShootPlan(spot, {
    from: new Date('2026-11-24T00:00:00.000Z'),
    days: 3,
    tzOffsetMin: SYDNEY_TZ,
  });
  assert.ok(plan.windows.length > 0);
  assert.ok(plan.windows[0].score >= 80, `expected high score for golden+goodTime+alignment, got ${plan.windows[0].score}`);
  assert.ok(plan.windows[0].goodTimeMatch);
});

const app = await startApp();
after(() => app.close());

test('HTTP /api/light and /api/light/bearing return valid lighting data and validate params', async () => {
  const anon = app.client();
  const bad = await anon('GET', '/api/light?lat=999&lng=149.5');
  assert.equal(bad.status, 400);

  const ok = await anon('GET', `/api/light?lat=${BATHURST.lat}&lng=${BATHURST.lng}&date=2026-11-24&tzOffsetMin=${SYDNEY_TZ}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.date, '2026-11-24');
  assert.equal(typeof ok.json.sun.azimuthDeg, 'number');
  assert.ok(Array.isArray(ok.json.dayPhases) && ok.json.dayPhases.length >= 4);
  assert.ok(ok.json.sunriseSunset.sunrise && ok.json.sunriseSunset.sunset);

  const bearing = await anon('GET', `/api/light/bearing?lat=${BATHURST.lat}&lng=${BATHURST.lng}&bearing=90&phase=sunrise&start=2026-01-01&days=365&limit=4&tzOffsetMin=${SYDNEY_TZ}`);
  assert.equal(bearing.status, 200);
  assert.equal(bearing.json.bearingDeg, 90);
  assert.ok(bearing.json.hits.length > 0 && bearing.json.hits.length <= 4);
  assert.ok(bearing.json.azimuthRange.sunrise);
});

test('HTTP /api/spots/:id/light and /shoot-plan respect spot visibility', async () => {
  const alice = app.client();
  await app.signIn(alice, 'google', { id: '101', name: 'Alice' });
  const anon = app.client();

  const pub = await alice('POST', '/api/spots', {
    name: 'Mount Panorama Lookout',
    lat: BATHURST.lat,
    lng: BATHURST.lng,
    facingDeg: 250,
    visibility: 'public',
    goodTimes: { phases: ['golden_pm', 'sunset'], months: [], days: 'any', conditions: [], eventKeywords: [], avoid: '', notes: '' },
  });
  assert.equal(pub.status, 201);

  const priv = await alice('POST', '/api/spots', {
    name: 'Secret Spot',
    lat: BATHURST.lat,
    lng: BATHURST.lng,
    visibility: 'private',
  });
  assert.equal(priv.status, 201);

  assert.equal((await anon('GET', `/api/spots/${pub.json.id}/light?tzOffsetMin=${SYDNEY_TZ}`)).status, 200);
  assert.equal((await anon('GET', `/api/spots/${priv.json.id}/light`)).status, 404);
  assert.equal((await alice('GET', `/api/spots/${priv.json.id}/light`)).status, 200);

  const planRes = await alice('GET', `/api/spots/${pub.json.id}/shoot-plan?days=3&tzOffsetMin=${SYDNEY_TZ}`);
  assert.equal(planRes.status, 200);
  assert.equal(planRes.json.spotId, pub.json.id);
  assert.equal(planRes.json.weatherIncluded, false);
  assert.ok(planRes.json.windows.length > 0);
});
