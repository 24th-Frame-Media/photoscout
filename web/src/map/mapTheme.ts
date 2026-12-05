/**
 * Basemap theme: light by day, dark from sunset to sunrise, with an explicit Auto/Light/Dark choice.
 *
 * Pure (suncalc via sun.ts, no MapLibre, no DOM), so node:test can run it. Only the *preference* is
 * stored; the resolved theme is recomputed from the sun every time, so "Auto" keeps following the day.
 */
import { sunriseSunset, sunPos } from './sun.js';

export type MapThemePreference = 'auto' | 'light' | 'dark';
export type ResolvedMapTheme = 'light' | 'dark';

export const MAP_THEME_KEY = 'ls.mapTheme';
export const MAP_THEME_PREFERENCES: readonly MapThemePreference[] = ['auto', 'light', 'dark'];
export const DEFAULT_MAP_THEME: MapThemePreference = 'auto';

export function isMapThemePreference(value: unknown): value is MapThemePreference {
  return value === 'auto' || value === 'light' || value === 'dark';
}

/** The saved choice, or Auto when nothing valid is stored (private mode, old value, corrupt JSON). */
export function loadMapThemePreference(): MapThemePreference {
  try {
    const saved = localStorage.getItem(MAP_THEME_KEY);
    return isMapThemePreference(saved) ? saved : DEFAULT_MAP_THEME;
  } catch {
    return DEFAULT_MAP_THEME;
  }
}

/** Store the choice. Only the preference goes in, never the resolved theme. */
export function saveMapThemePreference(preference: MapThemePreference) {
  try { localStorage.setItem(MAP_THEME_KEY, preference); } catch { /* storage may be disabled */ }
}

function validTime(d: Date | undefined): Date | null {
  return d && Number.isFinite(d.getTime()) ? d : null;
}

/**
 * The theme to draw `now` at `lat`/`lng`. Auto is dark from sunset to sunrise and light the rest of
 * the day (the boundary instant counts as light at sunrise and dark at sunset).
 *
 * Polar day/night have no horizon crossing: suncalc returns an invalid date for the missing event.
 * If one event exists, the side of it is used; if neither does, the sun's altitude decides
 * (above the horizon = polar day = light, below = polar night = dark). No arbitrary 06:00/18:00.
 */
export function mapThemeFor(preference: MapThemePreference, now: Date, lat: number, lng: number): ResolvedMapTheme {
  if (preference === 'light') return 'light';
  if (preference === 'dark') return 'dark';
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(now.getTime())) return 'light';

  const { sunrise, sunset } = sunriseSunset(now, lat, lng);
  const rise = validTime(sunrise?.time ?? undefined);
  const set = validTime(sunset?.time ?? undefined);
  const t = now.getTime();

  if (rise && set) return t < rise.getTime() || t >= set.getTime() ? 'dark' : 'light';
  if (rise) return t < rise.getTime() ? 'dark' : 'light'; // sun rises but never sets today
  if (set) return t >= set.getTime() ? 'dark' : 'light'; // sun sets but never rises today
  return sunPos(now, lat, lng).altitude > 0 ? 'light' : 'dark';
}
