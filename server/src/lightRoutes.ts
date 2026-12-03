import { Router } from 'express';
import type { Db } from './db.js';
import { canRead, type Visibility } from './auth.js';
import { parseGoodTimes } from './goodTimes.js';
import { fetchWeather } from './feeds/weather.js';
import {
  defaultTzOffsetMin,
  lightSummary,
  parseLocalDate,
  parseTzOffsetMin,
  planSunBearing,
  spotLightSummary,
  spotShootPlan,
  sunriseSunsetAzimuthRange,
  type SunBearingPhase,
} from './light.js';

interface SpotLightRow {
  id: string;
  owner_id: string;
  visibility: Visibility;
  lat: number;
  lng: number;
  facing_deg: number | null;
  good_times: string;
}

function parseLatLngQuery(latRaw: unknown, lngRaw: unknown): { lat: number; lng: number } | string {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (latRaw === undefined || lngRaw === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return 'lat and lng query parameters are required numbers';
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return 'lat must be in [-90, 90] and lng in [-180, 180]';
  }
  return { lat, lng };
}

function parseIsoOrNow(raw: unknown, field: string): Date | string {
  if (raw === undefined || raw === '') return new Date();
  if (typeof raw !== 'string') return `${field} must be an ISO-8601 timestamp`;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return `${field} is not a valid timestamp`;
  return d;
}

export function lightRouter(db: Db): Router {
  const router = Router();

  router.get('/api/light', (req, res) => {
    const coords = parseLatLngQuery(req.query.lat, req.query.lng);
    if (typeof coords === 'string') return res.status(400).json({ error: coords });
    const at = parseIsoOrNow(req.query.at, 'at');
    if (typeof at === 'string') return res.status(400).json({ error: at });
    const tzOffsetMin = parseTzOffsetMin(req.query.tzOffsetMin);
    if (tzOffsetMin === null) return res.status(400).json({ error: 'tzOffsetMin must be an integer between -720 and 840' });
    const effectiveTz = tzOffsetMin ?? defaultTzOffsetMin(at);
    let date: Date | undefined;
    if (typeof req.query.date === 'string' && req.query.date.trim()) {
      const parsed = parseLocalDate(req.query.date, effectiveTz);
      if (!parsed) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      date = parsed;
    }
    res.json(lightSummary({ lat: coords.lat, lng: coords.lng, at, date, tzOffsetMin: effectiveTz }));
  });

  router.get('/api/light/bearing', (req, res) => {
    const coords = parseLatLngQuery(req.query.lat, req.query.lng);
    if (typeof coords === 'string') return res.status(400).json({ error: coords });
    const bearingDeg = Number(req.query.bearing);
    if (req.query.bearing === undefined || !Number.isFinite(bearingDeg)) {
      return res.status(400).json({ error: 'bearing query parameter is required (degrees 0-360)' });
    }
    const rawPhase = typeof req.query.phase === 'string' && req.query.phase ? req.query.phase : 'both';
    if (rawPhase !== 'both' && rawPhase !== 'sunrise' && rawPhase !== 'sunset') {
      return res.status(400).json({ error: 'phase must be sunrise, sunset or both' });
    }
    const phase: SunBearingPhase = rawPhase;
    const tzOffsetMin = parseTzOffsetMin(req.query.tzOffsetMin);
    if (tzOffsetMin === null) return res.status(400).json({ error: 'tzOffsetMin must be an integer between -720 and 840' });
    const now = new Date();
    const effectiveTz = tzOffsetMin ?? defaultTzOffsetMin(now);
    let startDate = now;
    if (typeof req.query.start === 'string' && req.query.start.trim()) {
      const parsed = parseLocalDate(req.query.start, effectiveTz);
      if (!parsed) return res.status(400).json({ error: 'start must be YYYY-MM-DD' });
      startDate = parsed;
    }
    const days = req.query.days === undefined || req.query.days === '' ? 365 : Number(req.query.days);
    if (!Number.isInteger(days) || days < 1 || days > 366) {
      return res.status(400).json({ error: 'days must be an integer from 1 to 366' });
    }
    const limit = req.query.limit === undefined || req.query.limit === '' ? 8 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 60) {
      return res.status(400).json({ error: 'limit must be an integer from 1 to 60' });
    }
    const maxErrorDeg = req.query.maxErrorDeg === undefined || req.query.maxErrorDeg === '' ? 5 : Number(req.query.maxErrorDeg);
    if (!Number.isFinite(maxErrorDeg) || maxErrorDeg <= 0 || maxErrorDeg > 180) {
      return res.status(400).json({ error: 'maxErrorDeg must be between 0 and 180' });
    }

    const allHits = planSunBearing({
      lat: coords.lat,
      lng: coords.lng,
      bearingDeg,
      phase,
      startDate,
      days,
      tzOffsetMin: effectiveTz,
    });
    const matched = allHits.filter((h) => h.absoluteErrorDeg <= maxErrorDeg);
    const hits = (matched.length > 0 ? matched : [...allHits].sort((a, b) => a.absoluteErrorDeg - b.absoluteErrorDeg)).slice(0, limit);
    const azimuthRange = sunriseSunsetAzimuthRange(coords.lat, coords.lng, startDate, days, effectiveTz);
    res.json({
      lat: coords.lat,
      lng: coords.lng,
      bearingDeg: ((bearingDeg % 360) + 360) % 360,
      phase,
      days,
      tzOffsetMin: effectiveTz,
      azimuthRange,
      hits,
    });
  });

  router.get('/api/spots/:id/light', (req, res) => {
    const row = db.handle
      .prepare('SELECT id, owner_id, visibility, lat, lng, facing_deg, good_times FROM spots WHERE id = ?')
      .get(req.params.id) as SpotLightRow | undefined;
    if (!row || !canRead(row.visibility, row.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    const at = parseIsoOrNow(req.query.at, 'at');
    if (typeof at === 'string') return res.status(400).json({ error: at });
    const tzOffsetMin = parseTzOffsetMin(req.query.tzOffsetMin);
    if (tzOffsetMin === null) return res.status(400).json({ error: 'tzOffsetMin must be an integer between -720 and 840' });
    const effectiveTz = tzOffsetMin ?? defaultTzOffsetMin(at);
    let date: Date | undefined;
    if (typeof req.query.date === 'string' && req.query.date.trim()) {
      const parsed = parseLocalDate(req.query.date, effectiveTz);
      if (!parsed) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      date = parsed;
    }
    const days = req.query.days === undefined || req.query.days === '' ? 7 : Number(req.query.days);
    if (!Number.isInteger(days) || days < 1 || days > 30) {
      return res.status(400).json({ error: 'days must be an integer from 1 to 30' });
    }
    const alignmentLimit = req.query.alignments === undefined || req.query.alignments === '' ? 3 : Number(req.query.alignments);
    if (!Number.isInteger(alignmentLimit) || alignmentLimit < 1 || alignmentLimit > 20) {
      return res.status(400).json({ error: 'alignments must be an integer from 1 to 20' });
    }
    const goodTimes = parseGoodTimes(JSON.parse(row.good_times));
    res.json(
      spotLightSummary(
        { id: row.id, lat: row.lat, lng: row.lng, facingDeg: row.facing_deg, goodTimes },
        { at, date, days, alignmentLimit, tzOffsetMin: effectiveTz },
      ),
    );
  });

  router.get('/api/spots/:id/shoot-plan', async (req, res, next) => {
    try {
      const row = db.handle
        .prepare('SELECT id, owner_id, visibility, lat, lng, facing_deg, good_times FROM spots WHERE id = ?')
        .get(req.params.id) as SpotLightRow | undefined;
      if (!row || !canRead(row.visibility, row.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
      const from = parseIsoOrNow(req.query.from, 'from');
      if (typeof from === 'string') return res.status(400).json({ error: from });
      const tzOffsetMin = parseTzOffsetMin(req.query.tzOffsetMin);
      if (tzOffsetMin === null) return res.status(400).json({ error: 'tzOffsetMin must be an integer between -720 and 840' });
      const effectiveTz = tzOffsetMin ?? defaultTzOffsetMin(from);
      const days = req.query.days === undefined || req.query.days === '' ? 7 : Number(req.query.days);
      if (!Number.isInteger(days) || days < 1 || days > 30) {
        return res.status(400).json({ error: 'days must be an integer from 1 to 30' });
      }
      const limit = req.query.limit === undefined || req.query.limit === '' ? 20 : Number(req.query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        return res.status(400).json({ error: 'limit must be an integer from 1 to 50' });
      }
      // Only fetch upstream weather when explicitly requested by a signed-in user (never proxy upstream for anonymous traffic).
      const wantWeather = req.query.weather === '1' || req.query.weather === 'true';
      let weather = null;
      if (wantWeather && req.user) {
        const baseUrl = process.env.OPEN_METEO_URL ?? 'https://api.open-meteo.com';
        weather = await fetchWeather(baseUrl, row.lat, row.lng, Math.min(days, 14)).catch(() => null);
      }
      const goodTimes = parseGoodTimes(JSON.parse(row.good_times));
      res.json(
        spotShootPlan(
          { id: row.id, lat: row.lat, lng: row.lng, facingDeg: row.facing_deg, goodTimes },
          { from, days, tzOffsetMin: effectiveTz, weather, limit },
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  return router;
}
