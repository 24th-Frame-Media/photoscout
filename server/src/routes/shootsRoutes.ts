import crypto from 'node:crypto';
import express from 'express';
import type { Db } from '../db.js';

const STATUSES = ['planned', 'booked', 'done', 'cancelled'] as const;
type ShootStatus = (typeof STATUSES)[number];

const MAX_TITLE = 200;
const MAX_NOTES = 2000;
const MAX_SPAN_MS = 7 * 86_400_000;
const MAX_RANGE_MS = 366 * 86_400_000;
const DEFAULT_RANGE_MS = 90 * 86_400_000;

interface ShootRow {
  id: string;
  owner_id: string;
  spot_id: string | null;
  title: string;
  notes: string;
  start_time: string;
  end_time: string | null;
  status: string;
  lat: number | null;
  lng: number | null;
  spot_name: string;
  created_at: string;
  updated_at: string;
}

interface SpotSnapshotRow {
  id: string;
  owner_id: string;
  name: string;
  lat: number;
  lng: number;
  visibility: string;
}

/** Why a body was refused, in the words the web shows. */
class BadRequest extends Error {}

function shootJson(r: ShootRow) {
  return {
    id: r.id,
    spotId: r.spot_id,
    title: r.title,
    notes: r.notes,
    startTime: r.start_time,
    endTime: r.end_time,
    status: r.status,
    lat: r.lat,
    lng: r.lng,
    spotName: r.spot_name,
  };
}

/** A parsed instant in ISO form, or null when the value is not a usable time. */
function isoTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function isStatus(value: unknown): value is ShootStatus {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value);
}

function isCoord(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
}

function titleValue(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequest('title must be a string');
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_TITLE) throw new BadRequest(`title must be 1..${MAX_TITLE} characters`);
  return title;
}

function notesValue(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequest('notes must be a string');
  if (value.length > MAX_NOTES) throw new BadRequest(`notes must be at most ${MAX_NOTES} characters`);
  return value;
}

function startValue(value: unknown): string {
  const start = isoTime(value);
  if (!start) throw new BadRequest('startTime must be a valid ISO date');
  return start;
}

/** An end time at or after `start`, lasting no longer than seven days. */
function endValue(value: unknown, start: string): string | null {
  if (value === null) return null;
  const end = isoTime(value);
  if (!end) throw new BadRequest('endTime must be a valid ISO date');
  const span = Date.parse(end) - Date.parse(start);
  if (span < 0) throw new BadRequest('endTime must not be before startTime');
  if (span > MAX_SPAN_MS) throw new BadRequest('a shoot cannot last longer than 7 days');
  return end;
}

/** A spot the user may attach a shoot to: their own, or one that is public/unlisted. */
function readableSpot(db: Db, id: string, userId: string): SpotSnapshotRow | null {
  const row = db.handle
    .prepare('SELECT id, owner_id, name, lat, lng, visibility FROM spots WHERE id = ?')
    .get(id) as SpotSnapshotRow | undefined;
  if (!row) return null;
  if (row.owner_id === userId || row.visibility === 'public' || row.visibility === 'unlisted') return row;
  return null;
}

function spotIdValue(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequest('spotId must be a string');
  return value;
}

export function shootsRouter(db: Db): express.Router {
  const router = express.Router();

  function current(id: string): ShootRow {
    return db.handle.prepare('SELECT * FROM shoots WHERE id = ?').get(id) as unknown as ShootRow;
  }

  router.get('/api/shoots', (req, res) => {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Sign in required' });

    const from = req.query.from !== undefined ? isoTime(req.query.from) : new Date().toISOString();
    if (!from) return res.status(400).json({ error: 'from must be a valid ISO date' });
    let to = req.query.to !== undefined ? isoTime(req.query.to) : new Date(Date.parse(from) + DEFAULT_RANGE_MS).toISOString();
    if (!to) return res.status(400).json({ error: 'to must be a valid ISO date' });
    if (Date.parse(to) < Date.parse(from)) return res.status(400).json({ error: 'to must not be before from' });
    if (Date.parse(to) - Date.parse(from) > MAX_RANGE_MS) {
      to = new Date(Date.parse(from) + MAX_RANGE_MS).toISOString();
    }

    const rows = db.handle
      .prepare('SELECT * FROM shoots WHERE owner_id = ? AND start_time >= ? AND start_time <= ? ORDER BY start_time')
      .all(user.id, from, to) as unknown as ShootRow[];
    res.json({ shoots: rows.map(shootJson) });
  });

  router.post('/api/shoots', (req, res) => {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    const b = (req.body ?? {}) as Record<string, unknown>;

    let spot: SpotSnapshotRow | null = null;
    try {
      const spotId = b.spotId !== undefined ? spotIdValue(b.spotId) : null;
      if (spotId) {
        spot = readableSpot(db, spotId, user.id);
        if (!spot) return res.status(404).json({ error: 'Not found' });
      }

      const title = b.title !== undefined && b.title !== ''
        ? titleValue(b.title)
        : spot
          ? spot.name
          : titleValue(b.title);
      const startTime = startValue(b.startTime);
      const endTime = b.endTime !== undefined ? endValue(b.endTime, startTime) : null;
      const status = b.status !== undefined ? b.status : 'planned';
      if (!isStatus(status)) throw new BadRequest('status must be planned, booked, done or cancelled');
      const notes = b.notes !== undefined ? notesValue(b.notes) : '';
      const lat = b.lat !== undefined ? b.lat : spot?.lat ?? null;
      if (lat !== null && !isCoord(lat, 90)) throw new BadRequest('lat must be a number between -90 and 90');
      const lng = b.lng !== undefined ? b.lng : spot?.lng ?? null;
      if (lng !== null && !isCoord(lng, 180)) throw new BadRequest('lng must be a number between -180 and 180');
      const spotName = b.spotName !== undefined
        ? (typeof b.spotName === 'string' ? b.spotName.trim() : null)
        : spot?.name ?? '';
      if (spotName === null) throw new BadRequest('spotName must be a string');

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.handle
        .prepare(
          `INSERT INTO shoots (id, owner_id, spot_id, title, notes, start_time, end_time, status, lat, lng, spot_name, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, user.id, spot?.id ?? null, title, notes, startTime, endTime, status, lat, lng, spotName, now, now);
      res.status(201).json({ shoot: shootJson(current(id)) });
    } catch (err) {
      if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
      throw err;
    }
  });

  router.get('/api/shoots/:id', (req, res) => {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    const row = db.handle.prepare('SELECT * FROM shoots WHERE id = ?').get(req.params.id) as unknown as ShootRow | undefined;
    if (!row || row.owner_id !== user.id) return res.status(404).json({ error: 'Not found' });
    res.json({ shoot: shootJson(row) });
  });

  router.patch('/api/shoots/:id', (req, res) => {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    const row = db.handle.prepare('SELECT * FROM shoots WHERE id = ?').get(req.params.id) as unknown as ShootRow | undefined;
    if (!row || row.owner_id !== user.id) return res.status(404).json({ error: 'Not found' });
    const b = (req.body ?? {}) as Record<string, unknown>;

    try {
      let spot: SpotSnapshotRow | null = null;
      const spotId = b.spotId !== undefined ? spotIdValue(b.spotId) : row.spot_id;
      if (spotId) {
        spot = readableSpot(db, spotId, user.id);
        if (!spot) return res.status(404).json({ error: 'Not found' });
      }

      const title = b.title !== undefined ? titleValue(b.title) : row.title;
      const startTime = b.startTime !== undefined ? startValue(b.startTime) : row.start_time;
      let endTime = row.end_time;
      if (b.endTime !== undefined) {
        endTime = endValue(b.endTime, startTime);
      } else if (endTime !== null) {
        // A moved start must still leave a sane end.
        const span = Date.parse(endTime) - Date.parse(startTime);
        if (span < 0) throw new BadRequest('startTime must not be after endTime');
        if (span > MAX_SPAN_MS) throw new BadRequest('a shoot cannot last longer than 7 days');
      }
      const status = b.status !== undefined ? b.status : row.status;
      if (!isStatus(status)) throw new BadRequest('status must be planned, booked, done or cancelled');
      const notes = b.notes !== undefined ? notesValue(b.notes) : row.notes;
      const lat = b.lat !== undefined ? b.lat : spot && b.spotId !== undefined ? spot.lat : row.lat;
      if (lat !== null && !isCoord(lat, 90)) throw new BadRequest('lat must be a number between -90 and 90');
      const lng = b.lng !== undefined ? b.lng : spot && b.spotId !== undefined ? spot.lng : row.lng;
      if (lng !== null && !isCoord(lng, 180)) throw new BadRequest('lng must be a number between -180 and 180');
      let spotName = row.spot_name;
      if (b.spotName !== undefined) {
        if (typeof b.spotName !== 'string') throw new BadRequest('spotName must be a string');
        spotName = b.spotName.trim();
      } else if (spot && b.spotId !== undefined) {
        spotName = spot.name;
      }

      db.handle
        .prepare(
          'UPDATE shoots SET spot_id=?, title=?, notes=?, start_time=?, end_time=?, status=?, lat=?, lng=?, spot_name=?, updated_at=? WHERE id=?'
        )
        .run(spot?.id ?? null, title, notes, startTime, endTime, status, lat, lng, spotName, new Date().toISOString(), row.id);
      res.json({ shoot: shootJson(current(row.id)) });
    } catch (err) {
      if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
      throw err;
    }
  });

  router.delete('/api/shoots/:id', (req, res) => {
    const user = req.user;
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    const row = db.handle.prepare('SELECT * FROM shoots WHERE id = ?').get(req.params.id) as unknown as ShootRow | undefined;
    if (!row || row.owner_id !== user.id) return res.status(404).json({ error: 'Not found' });
    db.handle.prepare('DELETE FROM shoots WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  return router;
}
