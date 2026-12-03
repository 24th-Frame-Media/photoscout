/**
 * First-class server-side sun, moon, time-of-day lighting, bearing alignment,
 * and shoot-window planning calculations.
 *
 * Pure astronomical maths backed by `suncalc` — mirrors the phase boundaries
 * and refraction model used by the map UI so web, native mobile (iOS/Android),
 * and third-party API clients all share one source of truth.
 */
import { getMoonIllumination, getMoonPosition, getPosition, getTimes } from 'suncalc';
import type { GoodTimes, Phase } from './goodTimes.js';
import type { WeatherForecast, WeatherHour } from './feeds/weather.js';

export type { Phase };

export const PHASE_LABEL: Record<Phase, string> = {
  sunrise: 'Sunrise',
  golden_am: 'Golden AM',
  day: 'Day',
  golden_pm: 'Golden PM',
  sunset: 'Sunset',
  blue: 'Blue hour',
  night: 'Night',
  astro: 'Astro',
};

const PARENT: Partial<Record<Phase, Phase>> = {
  sunrise: 'golden_am',
  sunset: 'golden_pm',
  astro: 'night',
};

const GOLDEN_PHASES: ReadonlySet<Phase> = new Set(['sunrise', 'golden_am', 'golden_pm', 'sunset']);
const HORIZON_REFRACTION = 0.4843; // suncalc's refraction below the horizon, degrees
const MINUTE = 60_000;
const SECOND = 1000;
const DAY_MS = 86_400_000;

export const SUN_BEARING_DEFAULT_WINDOWS = {
  sunriseOffsetStartMin: -30,
  sunriseOffsetEndMin: 60,
  sunsetOffsetStartMin: -60,
  sunsetOffsetEndMin: 30,
} as const;

export interface LightSpotInput {
  id: string;
  lat: number;
  lng: number;
  facingDeg: number | null;
  goodTimes: Pick<GoodTimes, 'phases' | 'months' | 'days' | 'conditions'>;
}

export interface CelestialPosition {
  azimuthDeg: number;
  altitudeDeg: number;
}

export interface MoonPhaseInfo {
  fraction: number;
  phase: number;
  name: string;
}

export interface LightBand {
  phase: Phase;
  label: string;
  start: string;
  end: string;
}

export interface TimeWindow {
  start: string;
  end: string;
}

export interface SunriseSunsetInfo {
  sunrise: { time: string; azimuthDeg: number } | null;
  sunset: { time: string; azimuthDeg: number } | null;
}

export interface AlignmentWindow {
  body: 'sun' | 'moon';
  start: string;
  end: string;
  azimuthDeg: number;
  altitudeDeg: number;
}

export interface SunBearingHit {
  date: string;
  time: string;
  azimuthDeg: number;
  altitudeDeg: number;
  signedErrorDeg: number;
  absoluteErrorDeg: number;
  phase: 'sunrise' | 'sunset';
}

export interface AzimuthExtreme {
  minDeg: number;
  maxDeg: number;
  minDate: string;
  maxDate: string;
}

export interface LightSummary {
  lat: number;
  lng: number;
  at: string;
  date: string;
  tzOffsetMin: number;
  phase: Phase;
  phaseLabel: string;
  sun: CelestialPosition;
  moon: CelestialPosition;
  moonPhase: MoonPhaseInfo;
  sunriseSunset: SunriseSunsetInfo;
  dayPhases: LightBand[];
  moonUp: TimeWindow[];
}

export interface SpotLightSummary extends LightSummary {
  spotId: string;
  facingDeg: number | null;
  goodNow: boolean;
  nextGoodWindow: { start: string; end: string; phase: Phase; phaseLabel: string } | null;
  alignments: AlignmentWindow[];
}

export interface ShootPlanWindow {
  start: string;
  end: string;
  phase: Phase;
  phaseLabel: string;
  score: number;
  reasons: string[];
  goodTimeMatch: boolean;
  alignment: AlignmentWindow | null;
  weather: {
    tempC: number | null;
    cloudPct: number | null;
    precipProbPct: number | null;
    windKmh: number | null;
    fogLikely: boolean;
  } | null;
}

export interface SpotShootPlan {
  spotId: string;
  lat: number;
  lng: number;
  from: string;
  days: number;
  tzOffsetMin: number;
  goodNow: boolean;
  weatherIncluded: boolean;
  windows: ShootPlanWindow[];
}

function normDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

/** Signed shortest angular difference a - b in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = ((a - b + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Undo Bennett refraction from suncalc 2's apparent altitude to get true geometric altitude. */
export function trueAltitude(apparent: number): number {
  if (apparent <= HORIZON_REFRACTION) return apparent - HORIZON_REFRACTION;
  return apparent - 1 / 60 / Math.tan(((apparent + 7.31 / (apparent + 4.4)) * Math.PI) / 180);
}

export function sunPos(date: Date, lat: number, lng: number): CelestialPosition {
  const p = getPosition(date, lat, lng);
  return { azimuthDeg: round2(normDeg(p.azimuth)), altitudeDeg: round2(trueAltitude(p.altitude)) };
}

export function moonPos(date: Date, lat: number, lng: number): CelestialPosition {
  const p = getMoonPosition(date, lat, lng);
  return { azimuthDeg: round2(normDeg(p.azimuth)), altitudeDeg: round2(p.altitude) };
}

const MOON_NAMES = [
  'New moon',
  'Waxing crescent',
  'First quarter',
  'Waxing gibbous',
  'Full moon',
  'Waning gibbous',
  'Last quarter',
  'Waning crescent',
] as const;

export function moonPhase(date: Date): MoonPhaseInfo {
  const m = getMoonIllumination(date);
  return {
    fraction: round2(m.fraction),
    phase: round2(m.phase),
    name: MOON_NAMES[Math.round(m.phase * 8) % 8],
  };
}

export function phaseFor(alt: number, rising: boolean): Phase {
  if (alt >= 6) return 'day';
  if (alt >= -0.833 && alt < 2) return rising ? 'sunrise' : 'sunset';
  if (alt >= -4) return rising ? 'golden_am' : 'golden_pm';
  if (alt >= -6) return 'blue';
  if (alt >= -18) return 'night';
  return 'astro';
}

export function phaseAt(date: Date, lat: number, lng: number): Phase {
  const alt = trueAltitude(getPosition(date, lat, lng).altitude);
  const next = trueAltitude(getPosition(new Date(date.getTime() + MINUTE), lat, lng).altitude);
  return phaseFor(alt, next > alt);
}

/**
 * Default timezone offset in minutes east of UTC (e.g. +600 for AEST, +660 for AEDT).
 * Note: `Date.getTimezoneOffset()` returns minutes west of UTC, so negate it.
 */
export function defaultTzOffsetMin(date: Date): number {
  return -date.getTimezoneOffset();
}

/** Local calendar date (YYYY-MM-DD) and day-of-week/month for `date` in `tzOffsetMin` (east of UTC). */
function localParts(date: Date, tzOffsetMin: number): { year: number; month: number; day: number; dow: number; ymd: string } {
  const shifted = new Date(date.getTime() + tzOffsetMin * MINUTE);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dow = shifted.getUTCDay();
  const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dow, ymd };
}

/** UTC millisecond bounds [start, end) for a local calendar day in `tzOffsetMin`. */
function dayBoundsUtc(date: Date, tzOffsetMin: number): { startMs: number; endMs: number; noonDate: Date; ymd: string } {
  const { year, month, day, ymd } = localParts(date, tzOffsetMin);
  const startMs = Date.UTC(year, month - 1, day, 0, 0, 0) - tzOffsetMin * MINUTE;
  const endMs = startMs + DAY_MS;
  const noonDate = new Date(startMs + 12 * 3600_000);
  return { startMs, endMs, noonDate, ymd };
}

/** Parse a `YYYY-MM-DD` date string into its local noon UTC Date for `tzOffsetMin`. */
export function parseLocalDate(ymd: string, tzOffsetMin: number): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0) - tzOffsetMin * MINUTE);
}

/** Light phases across the local day at 1-minute resolution. */
export function dayPhases(date: Date, lat: number, lng: number, tzOffsetMin = defaultTzOffsetMin(date)): LightBand[] {
  const { startMs, endMs } = dayBoundsUtc(date, tzOffsetMin);
  const n = Math.round((endMs - startMs) / MINUTE);
  const alts: number[] = [];
  for (let i = 0; i <= n; i++) {
    alts.push(trueAltitude(getPosition(new Date(startMs + i * MINUTE), lat, lng).altitude));
  }
  const bands: LightBand[] = [];
  for (let i = 0; i < n; i++) {
    const phase = phaseFor(alts[i], alts[i + 1] > alts[i]);
    const t = startMs + i * MINUTE;
    const endIso = new Date(t + MINUTE).toISOString();
    const last = bands.at(-1);
    if (last && last.phase === phase) {
      last.end = endIso;
    } else {
      bands.push({ phase, label: PHASE_LABEL[phase], start: new Date(t).toISOString(), end: endIso });
    }
  }
  return bands;
}

/** Intervals when the moon is above the horizon on the local day (5-minute resolution). */
export function moonUpBands(date: Date, lat: number, lng: number, tzOffsetMin = defaultTzOffsetMin(date)): TimeWindow[] {
  const { startMs, endMs } = dayBoundsUtc(date, tzOffsetMin);
  const out: TimeWindow[] = [];
  for (let t = startMs; t < endMs; t += 5 * MINUTE) {
    if (getMoonPosition(new Date(t), lat, lng).altitude <= 0) continue;
    const startIso = new Date(t).toISOString();
    const endIso = new Date(t + 5 * MINUTE).toISOString();
    const last = out.at(-1);
    if (last && last.end === startIso) last.end = endIso;
    else out.push({ start: startIso, end: endIso });
  }
  return out;
}

/** Sunrise and sunset times and compass azimuths for the local day. */
export function sunriseSunset(date: Date, lat: number, lng: number, tzOffsetMin = defaultTzOffsetMin(date)): SunriseSunsetInfo {
  const { noonDate } = dayBoundsUtc(date, tzOffsetMin);
  const t = getTimes(noonDate, lat, lng);
  const at = (d: Date | null) =>
    d && !Number.isNaN(d.getTime())
      ? { time: d.toISOString(), azimuthDeg: round2(normDeg(getPosition(d, lat, lng).azimuth)) }
      : null;
  return { sunrise: at(t.sunrise), sunset: at(t.sunset) };
}

/** Complete lighting summary for any coordinate and timestamp/date. */
export function lightSummary(opts: { lat: number; lng: number; at?: Date; date?: Date; tzOffsetMin?: number }): LightSummary {
  const at = opts.at ?? new Date();
  const tzOffsetMin = opts.tzOffsetMin ?? defaultTzOffsetMin(at);
  const day = opts.date ?? at;
  const { ymd } = dayBoundsUtc(day, tzOffsetMin);
  const phase = phaseAt(at, opts.lat, opts.lng);
  return {
    lat: opts.lat,
    lng: opts.lng,
    at: at.toISOString(),
    date: ymd,
    tzOffsetMin,
    phase,
    phaseLabel: PHASE_LABEL[phase],
    sun: sunPos(at, opts.lat, opts.lng),
    moon: moonPos(at, opts.lat, opts.lng),
    moonPhase: moonPhase(at),
    sunriseSunset: sunriseSunset(day, opts.lat, opts.lng, tzOffsetMin),
    dayPhases: dayPhases(day, opts.lat, opts.lng, tzOffsetMin),
    moonUp: moonUpBands(day, opts.lat, opts.lng, tzOffsetMin),
  };
}

// --- Good times & alignments -------------------------------------------------

export function goodNow(spot: LightSpotInput, date: Date, tzOffsetMin = defaultTzOffsetMin(date)): boolean {
  const gt = spot.goodTimes;
  if (!gt.phases.length) return false;
  const { month, dow } = localParts(date, tzOffsetMin);
  if (gt.months.length && !gt.months.includes(month)) return false;
  const weekend = dow === 0 || dow === 6;
  if (gt.days === 'weekday' && weekend) return false;
  if (gt.days === 'weekend' && !weekend) return false;
  const p = phaseAt(date, spot.lat, spot.lng);
  const parent = PARENT[p];
  return gt.phases.includes(p) || (parent !== undefined && gt.phases.includes(parent));
}

export function nextGoodWindow(
  spot: LightSpotInput,
  from: Date,
  days = 7,
  stepMin = 10,
  tzOffsetMin = defaultTzOffsetMin(from),
): { start: string; end: string; phase: Phase; phaseLabel: string } | null {
  if (!spot.goodTimes.phases.length) return null;
  const step = stepMin * MINUTE;
  const stop = from.getTime() + days * DAY_MS;
  let start: number | null = null;
  for (let t = from.getTime(); t < stop; t += step) {
    const ok = goodNow(spot, new Date(t), tzOffsetMin);
    if (ok && start === null) start = t;
    if (!ok && start !== null) {
      const p = phaseAt(new Date(start), spot.lat, spot.lng);
      return { start: new Date(start).toISOString(), end: new Date(t).toISOString(), phase: p, phaseLabel: PHASE_LABEL[p] };
    }
  }
  if (start === null) return null;
  const p = phaseAt(new Date(start), spot.lat, spot.lng);
  return { start: new Date(start).toISOString(), end: new Date(stop).toISOString(), phase: p, phaseLabel: PHASE_LABEL[p] };
}

const ALIGN_STEP = 5 * MINUTE;
const MAX_ALT_RATE = 0.25; // deg/min

function scanBody(body: 'sun' | 'moon', lat: number, lng: number, facing: number, startMs: number, endMs: number): AlignmentWindow[] {
  const pos = body === 'sun' ? sunPos : moonPos;
  const out: AlignmentWindow[] = [];
  let cur: { startMs: number; endMs: number; azimuthDeg: number; altitudeDeg: number } | null = null;
  for (let t = startMs; t < endMs;) {
    const p = pos(new Date(t), lat, lng);
    const ok = p.altitudeDeg >= -1 && p.altitudeDeg <= 10 && Math.abs(angleDiff(p.azimuthDeg, facing)) <= 10;
    if (ok && cur) {
      cur.endMs = t + ALIGN_STEP;
    } else if (ok) {
      cur = { startMs: t, endMs: t + ALIGN_STEP, azimuthDeg: p.azimuthDeg, altitudeDeg: p.altitudeDeg };
    } else if (cur) {
      out.push({
        body,
        start: new Date(cur.startMs).toISOString(),
        end: new Date(cur.endMs).toISOString(),
        azimuthDeg: cur.azimuthDeg,
        altitudeDeg: cur.altitudeDeg,
      });
      cur = null;
    }
    const off = p.altitudeDeg > 10 ? p.altitudeDeg - 10 : p.altitudeDeg < -1 ? -1 - p.altitudeDeg : 0;
    t += Math.max(ALIGN_STEP, Math.floor(off / MAX_ALT_RATE / 5) * ALIGN_STEP);
  }
  if (cur) {
    out.push({
      body,
      start: new Date(cur.startMs).toISOString(),
      end: new Date(cur.endMs).toISOString(),
      azimuthDeg: cur.azimuthDeg,
      altitudeDeg: cur.altitudeDeg,
    });
  }
  return out;
}

/** Next `limit` windows (over `days` days) where sun or moon aligns within ±10° of `spot.facingDeg` at -1°..10° altitude. */
export function alignments(
  spot: LightSpotInput,
  from: Date,
  days = 365,
  limit = 3,
  tzOffsetMin = defaultTzOffsetMin(from),
): AlignmentWindow[] {
  if (spot.facingDeg == null) return [];
  const clampedDays = Math.max(1, Math.min(365, Math.floor(days)));
  const clampedLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  const out: AlignmentWindow[] = [];
  const baseBounds = dayBoundsUtc(from, tzOffsetMin);
  for (let d = 0; d < clampedDays && out.length < clampedLimit; d++) {
    const startMs = baseBounds.startMs + d * DAY_MS;
    const endMs = startMs + DAY_MS;
    const dayHits = [
      ...scanBody('sun', spot.lat, spot.lng, spot.facingDeg, startMs, endMs),
      ...scanBody('moon', spot.lat, spot.lng, spot.facingDeg, startMs, endMs),
    ].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    for (const w of dayHits) {
      if (Date.parse(w.end) <= from.getTime()) continue;
      const last = out.at(-1);
      if (last && last.body === w.body && last.end === w.start) {
        last.end = w.end;
      } else if (out.length < clampedLimit) {
        out.push({ ...w });
      }
    }
  }
  return out;
}

// --- Exact bearing golden-hour planning --------------------------------------

export type SunBearingPhase = 'sunrise' | 'sunset' | 'both';

export interface SunBearingPlanOptions {
  lat: number;
  lng: number;
  bearingDeg: number;
  phase: SunBearingPhase;
  startDate: Date;
  days: number;
  tzOffsetMin?: number;
  sunriseOffsetStartMin?: number;
  sunriseOffsetEndMin?: number;
  sunsetOffsetStartMin?: number;
  sunsetOffsetEndMin?: number;
}

function planCandidate(time: Date, lat: number, lng: number, bearingDeg: number, phase: 'sunrise' | 'sunset', tzOffsetMin: number): SunBearingHit {
  const pos = sunPos(time, lat, lng);
  const signedErrorDeg = round2(angleDiff(pos.azimuthDeg, bearingDeg));
  return {
    date: localParts(time, tzOffsetMin).ymd,
    time: time.toISOString(),
    azimuthDeg: pos.azimuthDeg,
    altitudeDeg: pos.altitudeDeg,
    signedErrorDeg,
    absoluteErrorDeg: round2(Math.abs(signedErrorDeg)),
    phase,
  };
}

function closestInWindow(
  lat: number,
  lng: number,
  bearingDeg: number,
  phase: 'sunrise' | 'sunset',
  start: number,
  end: number,
  tzOffsetMin: number,
): SunBearingHit | null {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  if (hi < lo) return null;

  let best: SunBearingHit | null = null;
  for (let t = lo; t <= hi; t += MINUTE) {
    const hit = planCandidate(new Date(t), lat, lng, bearingDeg, phase, tzOffsetMin);
    if (!best || hit.absoluteErrorDeg < best.absoluteErrorDeg) best = hit;
  }
  if (!best) return null;

  const bestMs = Date.parse(best.time);
  const refineStart = Math.ceil(Math.max(lo, bestMs - MINUTE) / SECOND) * SECOND;
  const refineEnd = Math.floor(Math.min(hi, bestMs + MINUTE) / SECOND) * SECOND;
  for (let t = refineStart; t <= refineEnd; t += SECOND) {
    const hit = planCandidate(new Date(t), lat, lng, bearingDeg, phase, tzOffsetMin);
    if (hit.absoluteErrorDeg < best.absoluteErrorDeg) best = hit;
  }
  return best;
}

export function planSunBearing(options: SunBearingPlanOptions): SunBearingHit[] {
  const days = Math.max(0, Math.min(366, Math.floor(options.days)));
  const bearingDeg = normDeg(options.bearingDeg);
  const tzOffsetMin = options.tzOffsetMin ?? defaultTzOffsetMin(options.startDate);
  const phases: ('sunrise' | 'sunset')[] = options.phase === 'both' ? ['sunrise', 'sunset'] : [options.phase];
  const baseBounds = dayBoundsUtc(options.startDate, tzOffsetMin);
  const hits: SunBearingHit[] = [];

  for (let i = 0; i < days; i++) {
    const dayNoon = new Date(baseBounds.startMs + i * DAY_MS + 12 * 3600_000);
    const times = getTimes(dayNoon, options.lat, options.lng);
    for (const phase of phases) {
      const eventTime = times[phase];
      if (!(eventTime instanceof Date) || Number.isNaN(eventTime.getTime())) continue;
      const startOffset =
        phase === 'sunrise'
          ? (options.sunriseOffsetStartMin ?? SUN_BEARING_DEFAULT_WINDOWS.sunriseOffsetStartMin)
          : (options.sunsetOffsetStartMin ?? SUN_BEARING_DEFAULT_WINDOWS.sunsetOffsetStartMin);
      const endOffset =
        phase === 'sunrise'
          ? (options.sunriseOffsetEndMin ?? SUN_BEARING_DEFAULT_WINDOWS.sunriseOffsetEndMin)
          : (options.sunsetOffsetEndMin ?? SUN_BEARING_DEFAULT_WINDOWS.sunsetOffsetEndMin);
      const hit = closestInWindow(
        options.lat,
        options.lng,
        bearingDeg,
        phase,
        eventTime.getTime() + startOffset * MINUTE,
        eventTime.getTime() + endOffset * MINUTE,
        tzOffsetMin,
      );
      if (hit) hits.push(hit);
    }
  }

  return hits.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export function sunriseSunsetAzimuthRange(
  lat: number,
  lng: number,
  startDate: Date,
  days: number,
  tzOffsetMin = defaultTzOffsetMin(startDate),
  windows: {
    sunriseOffsetStartMin: number;
    sunriseOffsetEndMin: number;
    sunsetOffsetStartMin: number;
    sunsetOffsetEndMin: number;
  } = SUN_BEARING_DEFAULT_WINDOWS,
): { sunrise: AzimuthExtreme | null; sunset: AzimuthExtreme | null } {
  type Acc = { ref: number; min: { d: number; date: string }; max: { d: number; date: string } } | null;
  const add = (acc: Acc, az: number, date: string): Acc => {
    if (!acc) return { ref: az, min: { d: 0, date }, max: { d: 0, date } };
    const d = angleDiff(az, acc.ref);
    if (d < acc.min.d) acc.min = { d, date };
    if (d > acc.max.d) acc.max = { d, date };
    return acc;
  };
  const sample = (acc: Acc, event: Date, fromMin: number, toMin: number): Acc => {
    const dateStr = localParts(event, tzOffsetMin).ymd;
    for (const off of [fromMin, 0, toMin]) {
      const t = new Date(event.getTime() + off * MINUTE);
      acc = add(acc, sunPos(t, lat, lng).azimuthDeg, dateStr);
    }
    return acc;
  };
  const baseBounds = dayBoundsUtc(startDate, tzOffsetMin);
  let rise: Acc = null;
  let set: Acc = null;
  for (let i = 0; i < days; i++) {
    const dayNoon = new Date(baseBounds.startMs + i * DAY_MS + 12 * 3600_000);
    const t = getTimes(dayNoon, lat, lng);
    if (t.sunrise && !Number.isNaN(t.sunrise.getTime())) {
      rise = sample(rise, t.sunrise, windows.sunriseOffsetStartMin, windows.sunriseOffsetEndMin);
    }
    if (t.sunset && !Number.isNaN(t.sunset.getTime())) {
      set = sample(set, t.sunset, windows.sunsetOffsetStartMin, windows.sunsetOffsetEndMin);
    }
  }
  const out = (acc: Acc): AzimuthExtreme | null =>
    acc && {
      minDeg: round2(normDeg(acc.ref + acc.min.d)),
      maxDeg: round2(normDeg(acc.ref + acc.max.d)),
      minDate: acc.min.date,
      maxDate: acc.max.date,
    };
  return { sunrise: out(rise), sunset: out(set) };
}

// --- Spot lighting & shoot planning ------------------------------------------

export function spotLightSummary(
  spot: LightSpotInput,
  opts: { at?: Date; date?: Date; days?: number; alignmentLimit?: number; tzOffsetMin?: number } = {},
): SpotLightSummary {
  const at = opts.at ?? new Date();
  const tzOffsetMin = opts.tzOffsetMin ?? defaultTzOffsetMin(at);
  const base = lightSummary({ lat: spot.lat, lng: spot.lng, at, date: opts.date, tzOffsetMin });
  return {
    ...base,
    spotId: spot.id,
    facingDeg: spot.facingDeg,
    goodNow: goodNow(spot, at, tzOffsetMin),
    nextGoodWindow: nextGoodWindow(spot, at, opts.days ?? 7, 10, tzOffsetMin),
    alignments: alignments(spot, at, 365, opts.alignmentLimit ?? 3, tzOffsetMin),
  };
}

function closestWeatherHour(forecast: WeatherForecast | null | undefined, targetMs: number): WeatherHour | null {
  if (!forecast?.hourly.length) return null;
  let best: WeatherHour | null = null;
  let bestDiff = Infinity;
  for (const h of forecast.hourly) {
    const diff = Math.abs(Date.parse(h.time) - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = h;
    }
  }
  return bestDiff <= 90 * MINUTE ? best : null;
}

/**
 * Rank upcoming photography windows for a spot across `[from, from + days)`.
 * Uses the spot's configured good times (falling back to golden hour / blue hour
 * when none are set), sun/moon alignments with `facingDeg`, and optional weather.
 */
export function spotShootPlan(
  spot: LightSpotInput,
  opts: { from?: Date; days?: number; tzOffsetMin?: number; weather?: WeatherForecast | null; limit?: number } = {},
): SpotShootPlan {
  const from = opts.from ?? new Date();
  const days = Math.max(1, Math.min(30, Math.floor(opts.days ?? 7)));
  const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 20)));
  const tzOffsetMin = opts.tzOffsetMin ?? defaultTzOffsetMin(from);
  const forecast = opts.weather ?? null;

  const baseBounds = dayBoundsUtc(from, tzOffsetMin);
  const rangeAlignments = alignments(spot, from, days + 1, 20, tzOffsetMin);
  const hasGoodPhases = spot.goodTimes.phases.length > 0;
  const targetPhases = new Set<Phase>(
    hasGoodPhases ? spot.goodTimes.phases : ['sunrise', 'golden_am', 'golden_pm', 'sunset', 'blue'],
  );

  const windows: ShootPlanWindow[] = [];

  for (let d = 0; d < days; d++) {
    const dayDate = new Date(baseBounds.startMs + d * DAY_MS + 12 * 3600_000);
    const { month, dow } = localParts(dayDate, tzOffsetMin);
    const monthOk = !spot.goodTimes.months.length || spot.goodTimes.months.includes(month);
    const weekend = dow === 0 || dow === 6;
    const dayTypeOk =
      spot.goodTimes.days === 'any' ||
      (spot.goodTimes.days === 'weekday' && !weekend) ||
      (spot.goodTimes.days === 'weekend' && weekend);

    const bands = dayPhases(dayDate, spot.lat, spot.lng, tzOffsetMin);
    for (const band of bands) {
      const startMs = Date.parse(band.start);
      const endMs = Date.parse(band.end);
      if (endMs <= from.getTime()) continue;
      const parent = PARENT[band.phase];
      const phaseMatches = targetPhases.has(band.phase) || (parent !== undefined && targetPhases.has(parent));
      if (!phaseMatches) continue;

      const midMs = Math.round((startMs + endMs) / 2);
      const goodTimeMatch = hasGoodPhases && monthOk && dayTypeOk;
      let score = GOLDEN_PHASES.has(band.phase) ? 65 : band.phase === 'blue' ? 58 : 50;
      const reasons: string[] = [band.label];

      if (goodTimeMatch) {
        score += 18;
        reasons.push('Matches spot good times');
      } else if (hasGoodPhases && (!monthOk || !dayTypeOk)) {
        score -= 15;
      }

      const alignment =
        rangeAlignments.find((a) => Date.parse(a.start) < endMs && Date.parse(a.end) > startMs) ?? null;
      if (alignment) {
        score += 15;
        reasons.push(`${alignment.body === 'sun' ? 'Sun' : 'Moon'} aligns at ${Math.round(alignment.azimuthDeg)}°`);
      }

      const wx = closestWeatherHour(forecast, midMs);
      let weatherOut: ShootPlanWindow['weather'] = null;
      if (wx) {
        weatherOut = {
          tempC: wx.tempC,
          cloudPct: wx.cloudPct,
          precipProbPct: wx.precipProbPct,
          windKmh: wx.windKmh,
          fogLikely: wx.fogLikely,
        };
        if (wx.precipProbPct != null && wx.precipProbPct >= 50) {
          score -= 22;
          reasons.push(`Rain risk (${Math.round(wx.precipProbPct)}%)`);
        } else if (wx.cloudPct != null) {
          if (GOLDEN_PHASES.has(band.phase) && wx.cloudPct >= 20 && wx.cloudPct <= 60) {
            score += 10;
            reasons.push(`Partly cloudy sky (${Math.round(wx.cloudPct)}%)`);
          } else if (band.phase === 'astro' && wx.cloudPct <= 15) {
            score += 14;
            reasons.push('Clear dark sky');
          } else if (wx.cloudPct >= 85) {
            score -= 14;
            reasons.push(`Heavy cloud (${Math.round(wx.cloudPct)}%)`);
          } else if (wx.cloudPct <= 20) {
            score += 6;
            reasons.push('Clear sky');
          }
        }
        if (wx.fogLikely) {
          score += spot.goodTimes.conditions.some((c) => /fog|mist/i.test(c)) ? 12 : -6;
          reasons.push('Fog/mist likely');
        }
        if (wx.windKmh != null && wx.windKmh >= 40) {
          score -= 8;
          reasons.push(`Windy (${Math.round(wx.windKmh)} km/h)`);
        }
      }

      windows.push({
        start: band.start,
        end: band.end,
        phase: band.phase,
        phaseLabel: band.label,
        score: Math.max(0, Math.min(100, Math.round(score))),
        reasons,
        goodTimeMatch,
        alignment,
        weather: weatherOut,
      });
    }
  }

  windows.sort((a, b) => b.score - a.score || Date.parse(a.start) - Date.parse(b.start));

  return {
    spotId: spot.id,
    lat: spot.lat,
    lng: spot.lng,
    from: from.toISOString(),
    days,
    tzOffsetMin,
    goodNow: goodNow(spot, from, tzOffsetMin),
    weatherIncluded: forecast !== null,
    windows: windows.slice(0, limit),
  };
}

/** Convenience helper to parse an optional query tzOffsetMin (minutes east of UTC, -720..840). */
export function parseTzOffsetMin(raw: unknown): number | undefined | null {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -720 || n > 840) return null;
  return n;
}

/** Round helper re-exported for tests/callers. */
export { round1 };
