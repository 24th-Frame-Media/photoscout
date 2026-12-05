import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { photosDir, type Db } from '../db.js';
import { canEdit, canRead, type Visibility } from '../auth.js';
import { groupCandidates, type CandidateRow } from '../candidateGroups.js';
import { bboxFromRadius, haversine, parseBbox, parseLatLng } from '../geo.js';
import { parseGoodTimes, GoodTimesError } from '../goodTimes.js';
import { deleteImages, detectImageType, MAX_PHOTO_BYTES, parseMultipart, photoMeta, saveImage, SPOT_COVER_COLS } from '../photos.js';
import { tfnswKey } from '../settings.js';
import { combinedFeedData, nextPasses } from '../feeds/trains.js';
import { nearbyFor } from '../feeds/eventScout.js';
import { commonsNearbyCached, lensStats } from '../sources/commons.js';
import { candidatePromotionDefaults, parseLocationEnrichment } from '../locationEnrich.js';
import {
  canRemove, isVisibility, listVisibilityWhere, photoJson, placeJson, spotJson,
  type PhotoRow, type PlaceRow, type SpotRow,
} from './shared.js';

const MAX_PHOTOS_PER_DAY = 200;
const MAX_PROMOTE_IDS = 200;
const CANDIDATE_BBOX_PAD_DEG = 0.002;

interface CandidateDbRow {
  id: string;
  source: string;
  ref: string;
  name: string;
  lat: number;
  lng: number;
  tags: string;
  fetched_at: string;
  ai_enrichment?: string | null;
}

/** Build the pure grouping input from a stored candidate row. */
function candidateRowFromDb(r: CandidateDbRow): CandidateRow {
  let tags: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.tags);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) tags = parsed as Record<string, unknown>;
  } catch {
    // ignore malformed tag blob
  }
  const aiEnrichment = parseLocationEnrichment(r.ai_enrichment);
  return {
    id: r.id,
    source: r.source,
    ref: r.ref,
    name: r.name,
    lat: r.lat,
    lng: r.lng,
    tags,
    fetchedAt: r.fetched_at,
    ...(aiEnrichment ? { aiEnrichment } : {}),
  };
}

/** Accept only an http(s) cover image; `undefined`/`null`/blank clears it. */
function parseCoverImageUrl(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const raw = value.trim();
  if (!raw) return { ok: true, value: null };
  if (raw.length > 2048) return { ok: false };
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false };
    return { ok: true, value: url.toString() };
  } catch {
    return { ok: false };
  }
}

/** Merge candidate rows into one group and create a single spot from it. */
function createSpotFromCandidates(db: Db, userId: string, rows: CandidateDbRow[]): SpotRow {
  const group = groupCandidates(rows.map(candidateRowFromDb))[0];
  const aiEnrichment = group.aiEnrichment != null ? JSON.stringify(group.aiEnrichment) : null;
  const defaults = candidatePromotionDefaults({
    name: group.name,
    tags: JSON.stringify(group.tags),
    ai_enrichment: aiEnrichment,
  });
  // A Commons cluster carries a thumbnail; keep it as the spot's cover fallback.
  const promotedCover = parseCoverImageUrl(group.tags.image ?? group.tags.imageUrl);
  const coverImageUrl = promotedCover.ok ? promotedCover.value : null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.handle
    .prepare(
      `INSERT INTO spots (id, place_id, owner_id, name, notes, lat, lng, tags, facing_deg, fov_deg, good_times, visibility, source, source_ref, ai_enrichment, cover_image_url, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'private', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      userId,
      defaults.name,
      defaults.notes,
      group.lat,
      group.lng,
      JSON.stringify(defaults.tags),
      JSON.stringify(defaults.goodTimes),
      group.source,
      group.ref,
      aiEnrichment,
      coverImageUrl,
      now,
      now,
    );
  return db.handle.prepare(`SELECT spots.*, ${SPOT_COVER_COLS} FROM spots WHERE id = ?`).get(id) as unknown as SpotRow;
}

export function spotsRouter(db: Db, uploadLimit: express.RequestHandler): express.Router {
  const router = express.Router();

  // --- places ------------------------------------------------------------------

  router.get('/api/places', (req, res) => {
    const { sql, params } = listVisibilityWhere(req.user);
    const rows = db.handle.prepare(`SELECT * FROM places WHERE ${sql} ORDER BY name`).all(...params) as unknown as PlaceRow[];
    res.json(rows.map(placeJson));
  });

  router.post('/api/places', (req, res) => {
    const b = req.body as Record<string, unknown>;
    if (typeof b.name !== 'string' || !b.name.trim()) return res.status(400).json({ error: 'name is required' });
    if (typeof b.lat !== 'number' || typeof b.lng !== 'number') return res.status(400).json({ error: 'lat and lng must be numbers' });
    const visibility = isVisibility(b.visibility) ? b.visibility : 'private';
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.handle
      .prepare('INSERT INTO places (id, owner_id, name, notes, access, lat, lng, geom, visibility, source, source_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.user!.id, b.name.trim(), String(b.notes ?? ''), String(b.access ?? ''), b.lat, b.lng,
        b.geom ? JSON.stringify(b.geom) : null, visibility, 'manual', '', now, now);
    res.status(201).json(placeJson(db.handle.prepare('SELECT * FROM places WHERE id = ?').get(id) as unknown as PlaceRow));
  });

  router.get('/api/places/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM places WHERE id = ?').get(req.params.id) as unknown as PlaceRow | undefined;
    if (!row || !canRead(row.visibility, row.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    res.json(placeJson(row));
  });

  router.patch('/api/places/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM places WHERE id = ?').get(req.params.id) as unknown as PlaceRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const b = req.body as Record<string, unknown>;
    const next = {
      name: typeof b.name === 'string' ? b.name.trim() : row.name,
      notes: typeof b.notes === 'string' ? b.notes : row.notes,
      access: typeof b.access === 'string' ? b.access : row.access,
      lat: typeof b.lat === 'number' ? b.lat : row.lat,
      lng: typeof b.lng === 'number' ? b.lng : row.lng,
      geom: b.geom !== undefined ? (b.geom ? JSON.stringify(b.geom) : null) : row.geom,
      visibility: isVisibility(b.visibility) ? b.visibility : row.visibility,
    };
    db.handle
      .prepare('UPDATE places SET name=?, notes=?, access=?, lat=?, lng=?, geom=?, visibility=?, updated_at=? WHERE id=?')
      .run(next.name, next.notes, next.access, next.lat, next.lng, next.geom, next.visibility, new Date().toISOString(), row.id);
    res.json(placeJson(db.handle.prepare('SELECT * FROM places WHERE id = ?').get(row.id) as unknown as PlaceRow));
  });

  router.delete('/api/places/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM places WHERE id = ?').get(req.params.id) as unknown as PlaceRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canRemove(row, req.user)) return res.status(403).json({ error: 'Forbidden' });
    db.handle.prepare('UPDATE spots SET place_id = NULL WHERE place_id = ?').run(row.id);
    db.handle.prepare('DELETE FROM places WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  // --- spots -------------------------------------------------------------------

  router.get('/api/spots', (req, res) => {
    try {
      const { sql, params } = listVisibilityWhere(req.user);
      const clauses = [sql];
      const args: any[] = [...params];

      if (typeof req.query.placeId === 'string') {
        clauses.push('place_id = ?');
        args.push(req.query.placeId);
      }

      let bbox = null as ReturnType<typeof parseBbox> | null;
      if (typeof req.query.bbox === 'string') bbox = parseBbox(req.query.bbox);
      else if (typeof req.query.near === 'string') {
        const { lat, lng } = parseLatLng(req.query.near);
        const radiusKm = Number(req.query.radiusKm ?? 10);
        bbox = bboxFromRadius(lat, lng, radiusKm);
      }
      if (bbox) {
        clauses.push('lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?');
        args.push(bbox.south, bbox.north, bbox.west, bbox.east);
      }

      let rows = db.handle.prepare(`SELECT spots.*, ${SPOT_COVER_COLS} FROM spots WHERE ${clauses.join(' AND ')} ORDER BY name`).all(...args) as unknown as SpotRow[];

      if (typeof req.query.near === 'string') {
        const { lat, lng } = parseLatLng(req.query.near);
        const radiusM = Number(req.query.radiusKm ?? 10) * 1000;
        rows = rows.filter((r) => haversine(lat, lng, r.lat, r.lng) <= radiusM);
      }

      res.json(rows.map(spotJson));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/api/spots', (req, res) => {
    const b = req.body as Record<string, unknown>;
    if (typeof b.name !== 'string' || !b.name.trim()) return res.status(400).json({ error: 'name is required' });
    if (typeof b.lat !== 'number' || typeof b.lng !== 'number') return res.status(400).json({ error: 'lat and lng must be numbers' });
    let goodTimes;
    try {
      goodTimes = parseGoodTimes(b.goodTimes);
    } catch (err) {
      if (err instanceof GoodTimesError) return res.status(400).json({ error: err.message });
      throw err;
    }
    const cover = parseCoverImageUrl(b.coverImageUrl);
    if (!cover.ok) return res.status(400).json({ error: 'coverImageUrl must be an http(s) URL' });
    const visibility = isVisibility(b.visibility) ? b.visibility : 'private';
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.handle
      .prepare(
        `INSERT INTO spots (id, place_id, owner_id, name, notes, lat, lng, tags, facing_deg, fov_deg, good_times, visibility, source, source_ref, cover_image_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', '', ?, ?, ?)`
      )
      .run(id, b.placeId ? String(b.placeId) : null, req.user!.id, b.name.trim(), String(b.notes ?? ''), b.lat, b.lng,
        JSON.stringify(Array.isArray(b.tags) ? b.tags : []), typeof b.facingDeg === 'number' ? b.facingDeg : null,
        typeof b.fovDeg === 'number' ? b.fovDeg : null, JSON.stringify(goodTimes), visibility, cover.value, now, now);
    res.status(201).json(spotJson(db.handle.prepare(`SELECT spots.*, ${SPOT_COVER_COLS} FROM spots WHERE id = ?`).get(id) as unknown as SpotRow));
  });

  router.get('/api/spots/:id', (req, res) => {
    const row = db.handle.prepare(`SELECT spots.*, ${SPOT_COVER_COLS} FROM spots WHERE id = ?`).get(req.params.id) as unknown as SpotRow | undefined;
    if (!row || !canRead(row.visibility, row.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    res.json(spotJson(row));
  });

  router.patch('/api/spots/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const b = req.body as Record<string, unknown>;
    let goodTimes = JSON.parse(row.good_times);
    if (b.goodTimes !== undefined) {
      try {
        goodTimes = parseGoodTimes(b.goodTimes);
      } catch (err) {
        if (err instanceof GoodTimesError) return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    const cover = b.coverImageUrl === undefined ? { ok: true as const, value: row.cover_image_url ?? null } : parseCoverImageUrl(b.coverImageUrl);
    if (!cover.ok) return res.status(400).json({ error: 'coverImageUrl must be an http(s) URL' });
    const next = {
      place_id: b.placeId !== undefined ? (b.placeId ? String(b.placeId) : null) : row.place_id,
      name: typeof b.name === 'string' ? b.name.trim() : row.name,
      notes: typeof b.notes === 'string' ? b.notes : row.notes,
      lat: typeof b.lat === 'number' ? b.lat : row.lat,
      lng: typeof b.lng === 'number' ? b.lng : row.lng,
      tags: b.tags !== undefined ? JSON.stringify(Array.isArray(b.tags) ? b.tags : []) : row.tags,
      facing_deg: b.facingDeg !== undefined ? (typeof b.facingDeg === 'number' ? b.facingDeg : null) : row.facing_deg,
      fov_deg: b.fovDeg !== undefined ? (typeof b.fovDeg === 'number' ? b.fovDeg : null) : row.fov_deg,
      visibility: isVisibility(b.visibility) ? b.visibility : row.visibility,
      cover_image_url: cover.value,
    };
    db.handle
      .prepare('UPDATE spots SET place_id=?, name=?, notes=?, lat=?, lng=?, tags=?, facing_deg=?, fov_deg=?, good_times=?, visibility=?, cover_image_url=?, updated_at=? WHERE id=?')
      .run(next.place_id, next.name, next.notes, next.lat, next.lng, next.tags, next.facing_deg, next.fov_deg,
        JSON.stringify(goodTimes), next.visibility, next.cover_image_url, new Date().toISOString(), row.id);
    res.json(spotJson(db.handle.prepare(`SELECT spots.*, ${SPOT_COVER_COLS} FROM spots WHERE id = ?`).get(row.id) as unknown as SpotRow));
  });

  router.delete('/api/spots/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canRemove(row, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const photos = db.handle.prepare('SELECT file, thumb FROM photos WHERE spot_id = ?').all(row.id) as { file: string; thumb: string }[];
    deleteImages(photos.flatMap((p) => [p.file, p.thumb]));
    db.handle.prepare('DELETE FROM photos WHERE spot_id = ?').run(row.id);
    db.handle.prepare('DELETE FROM spots WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  // --- photos ------------------------------------------------------------------

  function photosToday(userId: string): number {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const r = db.handle.prepare('SELECT COUNT(*) AS n FROM photos WHERE owner_id = ? AND created_at > ?').get(userId, since) as { n: number };
    return r.n;
  }

  router.post('/api/spots/:id/photos', uploadLimit, async (req, res, next) => {
    try {
      const spot = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
      if (!spot) return res.status(404).json({ error: 'Not found' });
      if (!canEdit(spot.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
      if (photosToday(req.user!.id) >= MAX_PHOTOS_PER_DAY) return res.status(429).json({ error: 'Daily photo limit reached. Try again tomorrow.' });

      const { fields, files } = await parseMultipart(req, MAX_PHOTO_BYTES * 2 + 4096);
      if (!files.photo || !detectImageType(files.photo)) return res.status(400).json({ error: 'photo must be a JPEG, PNG or WebP file' });
      const thumbBuf = files.thumb && detectImageType(files.thumb) ? files.thumb : files.photo;

      const parsedFocal = fields.focalLength ? Number(fields.focalLength) : null;
      const focalLength = parsedFocal !== null && Number.isFinite(parsedFocal) && parsedFocal > 0 ? parsedFocal : null;
      const { w, h, takenAt } = photoMeta(fields);
      const dateTimeOriginal = takenAt;

      const file = saveImage(files.photo);
      const thumb = saveImage(thumbBuf);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const kind = fields.kind === 'of_location' ? 'of_location' : 'taken_here';
      db.handle
        .prepare('INSERT INTO photos (id, spot_id, owner_id, kind, file, thumb, w, h, taken_at, caption, created_at, focal_length, date_time_original) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, spot.id, req.user!.id, kind, file, thumb, w, h,
          takenAt, String(fields.caption ?? '').slice(0, 2000), now, focalLength, dateTimeOriginal);
      res.status(201).json(photoJson(db.handle.prepare('SELECT * FROM photos WHERE id = ?').get(id) as unknown as PhotoRow));
    } catch (err) { next(err); }
  });

  function servePhoto(variant: 'file' | 'thumb') {
    return (req: express.Request, res: express.Response) => {
      const row = db.handle.prepare('SELECT p.*, s.visibility as spot_visibility, s.owner_id as spot_owner_id FROM photos p JOIN spots s ON s.id = p.spot_id WHERE p.id = ?')
        .get(req.params.id) as (PhotoRow & { spot_visibility: Visibility; spot_owner_id: string }) | undefined;
      if (!row || !canRead(row.spot_visibility, row.spot_owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
      res.sendFile(path.join(photosDir, variant === 'file' ? row.file : row.thumb));
    };
  }
  router.get('/api/photos/:id/file', servePhoto('file'));
  router.get('/api/photos/:id/thumb', servePhoto('thumb'));

  router.get('/api/spots/:id/photos', (req, res) => {
    const spot = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
    if (!spot || !canRead(spot.visibility, spot.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    const rows = db.handle.prepare('SELECT * FROM photos WHERE spot_id = ? ORDER BY created_at').all(spot.id) as unknown as PhotoRow[];
    res.json(rows.map(photoJson));
  });

  router.patch('/api/photos/:id', (req, res) => {
    const row = db.handle.prepare('SELECT p.*, s.owner_id as spot_owner_id FROM photos p JOIN spots s ON s.id = p.spot_id WHERE p.id = ?')
      .get(req.params.id) as (PhotoRow & { spot_owner_id: string }) | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.spot_owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const b = req.body as Record<string, unknown>;
    const caption = typeof b.caption === 'string' ? b.caption.slice(0, 500) : row.caption;
    const kind = b.kind === 'of_location' || b.kind === 'taken_here' ? b.kind : row.kind;
    db.handle.prepare('UPDATE photos SET caption = ?, kind = ? WHERE id = ?').run(caption, kind, row.id);
    res.json(photoJson(db.handle.prepare('SELECT * FROM photos WHERE id = ?').get(row.id) as unknown as PhotoRow));
  });

  router.delete('/api/photos/:id', (req, res) => {
    const row = db.handle.prepare('SELECT p.*, s.owner_id as spot_owner_id FROM photos p JOIN spots s ON s.id = p.spot_id WHERE p.id = ?')
      .get(req.params.id) as (PhotoRow & { spot_owner_id: string }) | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.spot_owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    deleteImages([row.file, row.thumb]);
    db.handle.prepare('DELETE FROM photos WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  // --- spot / place contextual lookups -----------------------------------------

  router.get('/api/spots/:id/trains', (req, res) => {
    const spot = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
    if (!spot || !canRead(spot.visibility, spot.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    if (!tfnswKey(db)) return res.json({ configured: false, passes: [] });
    const hours = Number(req.query.hours ?? 6);
    const passes = nextPasses(combinedFeedData(db), spot, hours, new Date());
    res.json({ configured: true, passes });
  });

  function nearbyOriginForSpot(row: SpotRow): { lat: number; lng: number } {
    if (row.place_id) {
      const place = db.handle.prepare('SELECT lat, lng FROM places WHERE id = ?').get(row.place_id) as { lat: number; lng: number } | undefined;
      if (place) return place;
    }
    return { lat: row.lat, lng: row.lng };
  }

  router.get('/api/spots/:id/nearby', async (req, res, next) => {
    try {
      const spot = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
      if (!spot || !canRead(spot.visibility, spot.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
      const origin = nearbyOriginForSpot(spot);
      const goodTimes = JSON.parse(spot.good_times) as { eventKeywords?: string[] };
      res.json(await nearbyFor(db, origin.lat, origin.lng, goodTimes.eventKeywords ?? []));
    } catch (err) { next(err); }
  });

  router.get('/api/places/:id/nearby', async (req, res, next) => {
    try {
      const place = db.handle.prepare('SELECT * FROM places WHERE id = ?').get(req.params.id) as unknown as PlaceRow | undefined;
      if (!place || !canRead(place.visibility, place.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
      res.json(await nearbyFor(db, place.lat, place.lng, []));
    } catch (err) { next(err); }
  });

  router.get('/api/spots/:id/commons', async (req, res, next) => {
    try {
      const spot = db.handle.prepare('SELECT * FROM spots WHERE id = ?').get(req.params.id) as unknown as SpotRow | undefined;
      if (!spot || !canRead(spot.visibility, spot.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
      const images = await commonsNearbyCached(db, spot.lat, spot.lng);
      const ownRows = db.handle
        .prepare('SELECT focal_length, taken_at, date_time_original FROM photos WHERE spot_id = ?')
        .all(spot.id) as { focal_length: number | null; taken_at: string | null; date_time_original: string | null }[];
      const allPhotos = [
        ...images.map((c) => ({ focal35: c.focal35, focalRaw: c.focalRaw, takenAt: null })),
        ...ownRows.map((p) => ({
          focal35: null,
          focalRaw: p.focal_length,
          takenAt: p.date_time_original ?? p.taken_at,
        })),
      ];
      const stats = lensStats(allPhotos);
      res.json({ images, stats });
    } catch (err) { next(err); }
  });

  // --- candidates (OSM) --------------------------------------------------------

  router.get('/api/candidates', (req, res) => {
    try {
      let bbox: ReturnType<typeof parseBbox> | null = null;
      let rows: CandidateDbRow[];
      if (typeof req.query.bbox === 'string') {
        bbox = parseBbox(req.query.bbox);
        // Pad the query so a group straddling the viewport edge is not split;
        // groups are filtered back to the requested box below.
        rows = db.handle.prepare('SELECT * FROM candidates WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?').all(
          bbox.south - CANDIDATE_BBOX_PAD_DEG,
          bbox.north + CANDIDATE_BBOX_PAD_DEG,
          bbox.west - CANDIDATE_BBOX_PAD_DEG,
          bbox.east + CANDIDATE_BBOX_PAD_DEG,
        ) as unknown as CandidateDbRow[];
      } else {
        rows = db.handle.prepare('SELECT * FROM candidates').all() as unknown as CandidateDbRow[];
      }
      let groups = groupCandidates(rows.map(candidateRowFromDb));
      if (bbox) {
        const box = bbox;
        groups = groups.filter((g) =>
          g.lat >= box.south && g.lat <= box.north && g.lng >= box.west && g.lng <= box.east,
        );
      }
      res.json(groups);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Promote several overlapping candidates (or one) into a single spot.
  router.post('/api/candidates/promote', (req, res) => {
    const b = req.body as Record<string, unknown>;
    if (!Array.isArray(b.ids) || b.ids.length === 0) {
      return res.status(400).json({ error: 'ids must be a non-empty array of candidate ids' });
    }
    if (b.ids.length > MAX_PROMOTE_IDS) {
      return res.status(400).json({ error: `at most ${MAX_PROMOTE_IDS} ids may be promoted at once` });
    }
    if (!b.ids.every((id) => typeof id === 'string' && id.trim() !== '')) {
      return res.status(400).json({ error: 'ids must be candidate id strings' });
    }
    const ids = [...new Set(b.ids as string[])];
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.handle
      .prepare(`SELECT * FROM candidates WHERE id IN (${placeholders})`)
      .all(...ids) as unknown as CandidateDbRow[];
    if (rows.length !== ids.length) return res.status(400).json({ error: 'unknown candidate id' });
    res.status(201).json(spotJson(createSpotFromCandidates(db, req.user!.id, rows)));
  });

  router.post('/api/candidates/:id/promote', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM candidates WHERE id = ?').get(req.params.id) as unknown as CandidateDbRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.status(201).json(spotJson(createSpotFromCandidates(db, req.user!.id, [row])));
  });

  return router;
}
