import express from 'express';
import type { Db } from '../db.js';
import { tfnswKey } from '../settings.js';
import { fetchPlanes, fetchPlaneInfo, isValidHex, isValidCallsign } from '../feeds/planes.js';
import { fetchWeather, fetchWindGrid } from '../feeds/weather.js';
import { fetchMarine } from '../feeds/marine.js';
import { fetchFires } from '../feeds/rfs.js';
import { fetchAurora } from '../feeds/spaceWeather.js';
import { fetchBuildings } from '../sources/osm.js';
import { fetchRoadCell, parseCell } from '../sources/roads.js';
import { fetchCameras } from '../feeds/cameras.js';
import { fetchRoadworks } from '../feeds/roadworks.js';
import { getCachedRail, requestTilesForUnsnapped, trackGraphFor } from '../sources/rail.js';
import {
  buildPointPassesResponse, combinedFeedData, combinedRealtime, emptyFeedData, parsePointPassRequest, predictTrainPositions, tripCount, TRAIN_FEEDS,
} from '../feeds/trains.js';

export function feedsRouter(db: Db): express.Router {
  const router = express.Router();

  // --- planes -----------------------------------------------------------------

  router.get('/api/planes', async (req, res, next) => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      const nm = Number(req.query.nm ?? 40);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: 'lat and lng are required' });
      const baseUrl = process.env.ADSB_URL ?? 'https://api.adsb.lol';
      res.json(await fetchPlanes(baseUrl, lat, lng, nm));
    } catch (err) { next(err); }
  });

  router.get('/api/planes/:hex/info', async (req, res, next) => {
    try {
      const { hex } = req.params;
      if (!isValidHex(hex)) return res.status(400).json({ error: 'Invalid hex: must be 6 hex characters' });
      let callsign: string | undefined = undefined;
      if (req.query.callsign !== undefined && req.query.callsign !== '') {
        const cs = String(req.query.callsign).trim();
        if (!isValidCallsign(cs)) return res.status(400).json({ error: 'Invalid callsign: must be alphanumeric and up to 8 characters' });
        callsign = cs;
      }
      res.json(await fetchPlaneInfo(hex, callsign));
    } catch (err) { next(err); }
  });

  // --- weather & marine -------------------------------------------------------

  router.get('/api/weather', async (req, res, next) => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      const days = Number(req.query.days ?? 7);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ error: 'lat and lng are required' });
      const baseUrl = process.env.OPEN_METEO_URL ?? 'https://api.open-meteo.com';
      res.json(await fetchWeather(baseUrl, lat, lng, Number.isFinite(days) ? days : 7));
    } catch (err) { next(err); }
  });

  router.get('/api/weather/wind-grid', async (req, res, next) => {
    try {
      const south = Number(req.query.south);
      const west = Number(req.query.west);
      const north = Number(req.query.north);
      const east = Number(req.query.east);
      const cols = Number(req.query.cols ?? 4);
      const rows = Number(req.query.rows ?? 4);
      const time = req.query.time == null ? undefined : Date.parse(String(req.query.time));
      if (!Number.isFinite(south) || !Number.isFinite(west) || !Number.isFinite(north) || !Number.isFinite(east)
        || south < -90 || north > 90 || west < -180 || east > 180 || south >= north || west >= east
        || (time != null && !Number.isFinite(time))) {
        return res.status(400).json({ error: 'valid south, west, north, east bounds and optional time are required' });
      }
      const baseUrl = process.env.OPEN_METEO_URL ?? 'https://api.open-meteo.com';
      res.json(await fetchWindGrid(baseUrl, { south, west, north, east }, cols, rows, time));
    } catch (err) { next(err); }
  });

  router.get('/api/marine', async (req, res, next) => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return res.status(400).json({ error: 'lat and lng are required' });
      }
      const baseUrl = process.env.OPEN_METEO_MARINE_URL ?? 'https://marine-api.open-meteo.com';
      res.json(await fetchMarine(baseUrl, lat, lng));
    } catch (err) { next(err); }
  });

  // --- fires & aurora ---------------------------------------------------------

  router.get('/api/fires', async (_req, res, next) => {
    try {
      res.json(await fetchFires());
    } catch (err) { next(err); }
  });

  router.get('/api/aurora', async (_req, res, next) => {
    try {
      res.json(await fetchAurora());
    } catch (err) { next(err); }
  });

  // --- buildings & roads (OSM) ------------------------------------------------

  router.get('/api/buildings', async (req, res, next) => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      const r = Number(req.query.r ?? 250);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({ error: 'lat and lng are required' });
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ error: 'lat and lng are out of range' });
      const radius = Math.min(500, Math.max(50, Math.round((Number.isFinite(r) ? r : 250) / 50) * 50));
      const key = `buildings:${lat.toFixed(4)},${lng.toFixed(4)}:${Math.round(radius)}`;
      const cached = db.getKv(key);
      if (cached) return res.type('application/json').send(cached);
      try {
        const fc = await fetchBuildings(lat, lng, radius);
        db.setKv(key, JSON.stringify(fc), new Date(Date.now() + 7 * 86_400_000).toISOString());
        res.json(fc);
      } catch (err) {
        res.status(503).json({ error: (err as Error).message });
      }
    } catch (err) { next(err); }
  });

  const roadsInflight = new Map<string, Promise<string>>();
  router.get('/api/roads', async (req, res) => {
    const c = parseCell(String(req.query.cell ?? ''));
    if (!c) return res.status(400).json({ error: 'cell must be south,west on the 0.05 degree grid' });
    const key = `roads:${c.south},${c.west}`;
    try {
      let json = db.getKv(key);
      if (!json) {
        let p = roadsInflight.get(key);
        if (!p) {
          p = fetchRoadCell(c).then((cell) => {
            const out = JSON.stringify(cell);
            db.setKv(key, out, new Date(Date.now() + 14 * 86_400_000).toISOString());
            return out;
          }).finally(() => roadsInflight.delete(key));
          roadsInflight.set(key, p);
        }
        json = await p;
      }
      res.type('json').send(`{"type":"FeatureCollection","features":${json}}`);
    } catch (err) {
      res.status(503).json({ error: (err as Error).message });
    }
  });

  // --- rail & trains ----------------------------------------------------------

  router.get('/api/rail', (_req, res) => res.json(getCachedRail(db)));

  router.get('/api/trains/status', (_req, res) => {
    const configured = Boolean(tfnswKey(db));
    const lastImport = TRAIN_FEEDS.map((f) => db.getKv(`trains:lastImport:${f}`)).filter((v): v is string => Boolean(v)).sort().at(-1) ?? null;
    res.json({ configured, lastImport, tripCount: tripCount(db) });
  });

  router.get('/api/trains', async (req, res, next) => {
    try {
      const key = tfnswKey(db);
      if (!key) return res.json({ configured: false, positions: [] });
      const at = req.query.at ? new Date(String(req.query.at)) : new Date();
      const nearNow = Math.abs(at.getTime() - Date.now()) < 5 * 60_000;
      const [feed, realtime] = [combinedFeedData(db), nearNow ? await combinedRealtime(key) : []];
      const unsnapped = predictTrainPositions(feed, at, realtime);
      const track = trackGraphFor(db, unsnapped);
      const positions = predictTrainPositions(feed, at, realtime, track);
      requestTilesForUnsnapped(db, positions);
      res.json({ configured: true, positions });
    } catch (err) { next(err); }
  });

  router.get('/api/trains/passes', (req, res) => {
    const parsed = parsePointPassRequest(req.query);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const key = tfnswKey(db);
    res.json(buildPointPassesResponse(Boolean(key), key ? combinedFeedData(db) : emptyFeedData(), parsed.point, parsed.hours, new Date()));
  });

  // --- NSW roadworks (TfNSW Live Traffic, public cached feed) -----------------

  router.get('/api/roadworks', async (_req, res, next) => {
    try {
      res.json(await fetchRoadworks());
    } catch (err) { next(err); }
  });

  // --- traffic cameras (TfNSW) ------------------------------------------------

  router.get('/api/cameras', async (_req, res) => {
    try {
      const key = tfnswKey(db);
      if (!key) return res.json({ configured: false, cameras: [] });
      const cameras = await fetchCameras(key);
      res.json({ configured: true, cameras });
    } catch (err) {
      const status = (err as any).status ?? 502;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  router.get('/api/cameras/:id/image', async (req, res, next) => {
    try {
      const key = tfnswKey(db);
      if (!key) return res.status(404).json({ error: 'Not configured' });
      const cameras = await fetchCameras(key);
      const camera = cameras.find((c) => c.id === req.params.id);
      if (!camera || !camera.imageUrl) return res.status(404).json({ error: 'Camera not found' });
      const url = new URL(camera.imageUrl);
      if (url.protocol !== 'https:') return res.status(502).json({ error: 'Camera image is not https' });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const headers: Record<string, string> = { 'User-Agent': 'photoscout/0.1' };
        if (url.hostname === 'api.transport.nsw.gov.au') headers.Authorization = `apikey ${key}`;
        const imgRes = await fetch(url, { headers, signal: controller.signal });
        if (!imgRes.ok) return res.status(502).json({ error: `Image fetch failed (${imgRes.status})` });
        const contentType = imgRes.headers.get('content-type') ?? '';
        if (!contentType.startsWith('image/')) return res.status(502).json({ error: 'Camera image is not an image' });
        res.setHeader('Content-Type', contentType);
        const buf = Buffer.from(await imgRes.arrayBuffer());
        res.send(buf);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) { next(err); }
  });

  return router;
}
