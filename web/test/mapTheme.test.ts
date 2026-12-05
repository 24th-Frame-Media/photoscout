import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAP_THEME,
  loadMapThemePreference,
  MAP_THEME_KEY,
  mapThemeFor,
  saveMapThemePreference,
} from '../src/map/mapTheme.js';
import { sunriseSunset } from '../src/map/sun.js';

const BATHURST = { lat: -33.419, lng: 149.577 };
const HOUR = 3_600_000;
const MIN = 60_000;

/** Local noon of a day, as the instant it is in Bathurst (the test host may not be in AEST). */
function noonUtc(isoDay: string): Date {
  // 02:00Z is 12:00 AEST / 13:00 AEDT; any instant near local noon picks the same rise/set day.
  return new Date(`${isoDay}T02:00:00Z`);
}

function withStorage(initial: string | null): { store: Map<string, string>; restore: () => void } {
  const store = new Map<string, string>();
  if (initial !== null) store.set(MAP_THEME_KEY, initial);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  return {
    store,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    },
  };
}

test('auto: light between sunrise and sunset, dark either side', () => {
  const noon = noonUtc('2026-06-21');
  const rs = sunriseSunset(noon, BATHURST.lat, BATHURST.lng);
  assert.ok(rs.sunrise && rs.sunset, 'Bathurst has a sunrise and sunset in June');

  const midday = new Date((rs.sunrise.time.getTime() + rs.sunset.time.getTime()) / 2);
  assert.equal(mapThemeFor('auto', midday, BATHURST.lat, BATHURST.lng), 'light');
  assert.equal(mapThemeFor('auto', new Date(rs.sunrise.time.getTime() - 2 * HOUR), BATHURST.lat, BATHURST.lng), 'dark');
  assert.equal(mapThemeFor('auto', new Date(rs.sunset.time.getTime() + 2 * HOUR), BATHURST.lat, BATHURST.lng), 'dark');
});

test('auto boundaries: dark just before sunrise, light at sunrise; light just before sunset, dark at sunset', () => {
  const noon = noonUtc('2026-12-21');
  const rs = sunriseSunset(noon, BATHURST.lat, BATHURST.lng);
  assert.ok(rs.sunrise && rs.sunset);

  const rise = rs.sunrise.time.getTime();
  const set = rs.sunset.time.getTime();
  assert.equal(mapThemeFor('auto', new Date(rise - MIN), BATHURST.lat, BATHURST.lng), 'dark');
  assert.equal(mapThemeFor('auto', new Date(rise), BATHURST.lat, BATHURST.lng), 'light');
  assert.equal(mapThemeFor('auto', new Date(set - MIN), BATHURST.lat, BATHURST.lng), 'light');
  assert.equal(mapThemeFor('auto', new Date(set), BATHURST.lat, BATHURST.lng), 'dark');
});

test('explicit light and dark ignore the time of day', () => {
  const noon = noonUtc('2026-06-21');
  const rs = sunriseSunset(noon, BATHURST.lat, BATHURST.lng);
  const midday = new Date((rs.sunrise!.time.getTime() + rs.sunset!.time.getTime()) / 2);
  const midnight = new Date(rs.sunset!.time.getTime() + 4 * HOUR);

  assert.equal(mapThemeFor('light', midday, BATHURST.lat, BATHURST.lng), 'light');
  assert.equal(mapThemeFor('light', midnight, BATHURST.lat, BATHURST.lng), 'light');
  assert.equal(mapThemeFor('dark', midday, BATHURST.lat, BATHURST.lng), 'dark');
  assert.equal(mapThemeFor('dark', midnight, BATHURST.lat, BATHURST.lng), 'dark');
});

test('polar day is light and polar night is dark with no horizon crossing', () => {
  const SVALBARD = { lat: 78.22, lng: 15.65 };
  const june = noonUtc('2026-06-21');
  const december = noonUtc('2026-12-21');
  // Sanity: suncalc has no rise/set on those days, which is what makes this the fallback path.
  assert.equal(sunriseSunset(june, SVALBARD.lat, SVALBARD.lng).sunrise, null);
  assert.equal(sunriseSunset(june, SVALBARD.lat, SVALBARD.lng).sunset, null);
  assert.equal(sunriseSunset(december, SVALBARD.lat, SVALBARD.lng).sunrise, null);
  assert.equal(sunriseSunset(december, SVALBARD.lat, SVALBARD.lng).sunset, null);

  assert.equal(mapThemeFor('auto', june, SVALBARD.lat, SVALBARD.lng), 'light');
  assert.equal(mapThemeFor('auto', december, SVALBARD.lat, SVALBARD.lng), 'dark');
});

test('storage defaults to auto, rejects invalid values and round-trips a choice', () => {
  const noStorage = withStorage(null);
  try {
    assert.equal(DEFAULT_MAP_THEME, 'auto');
    assert.equal(loadMapThemePreference(), 'auto');
  } finally { noStorage.restore(); }

  for (const bad of ['', 'sepia', 'AUTO', '{"theme":"dark"}']) {
    const h = withStorage(bad);
    try { assert.equal(loadMapThemePreference(), 'auto', `stored ${JSON.stringify(bad)} is invalid`); }
    finally { h.restore(); }
  }

  const good = withStorage(null);
  try {
    for (const pref of ['light', 'dark', 'auto'] as const) {
      saveMapThemePreference(pref);
      assert.equal(good.store.get(MAP_THEME_KEY), pref);
      assert.equal(loadMapThemePreference(), pref);
    }
  } finally { good.restore(); }
});
