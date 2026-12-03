import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { photosDir, type Db } from '../db.js';
import { requireAdmin } from '../auth.js';
import { getSettings } from '../settings.js';
import { buildGpx } from '../gpx.js';
import { buildFeatureCollection, ImportError, importFeatureCollection, syncRemote, type ShareBundle } from '../share.js';
import { assertPublicUrl } from '../ssrf.js';
import { tasks } from '../tasks/tasks.js';
import type { PhotoRow } from './shared.js';

interface ShareRow { token: string; owner_id: string; filter: string; created_at: string; revoked_at: string | null }
interface RemoteRow { id: string; owner_id: string; url: string; last_sync: string | null; last_error: string | null; created_at: string }

const MAX_SHARES = 20;

export function transferAndAdminRouter(db: Db): express.Router {
  const router = express.Router();

  // --- import / export --------------------------------------------------------

  router.post('/api/import', (req, res) => {
    const bundle = req.body as ShareBundle;
    if (!bundle || bundle.type !== 'FeatureCollection' || !Array.isArray(bundle.features)) {
      return res.status(400).json({ error: 'A GeoJSON FeatureCollection is required' });
    }
    try {
      res.json(importFeatureCollection(db, bundle, req.user!.id));
    } catch (err) {
      if (err instanceof ImportError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });

  router.get('/api/export.geojson', (req, res) => {
    const bundle = buildFeatureCollection(db, req.user!.id, (id, variant) => `/api/photos/${id}/${variant}`);
    res.json(bundle);
  });

  router.get('/api/export.gpx', (req, res) => {
    const rows = db.handle.prepare('SELECT name, notes, lat, lng FROM spots WHERE owner_id = ?').all(req.user!.id) as
      { name: string; notes: string; lat: number; lng: number }[];
    res.type('application/gpx+xml').send(buildGpx(rows.map((r) => ({ lat: r.lat, lng: r.lng, name: r.name, desc: r.notes }))));
  });

  // --- shares -----------------------------------------------------------------

  router.get('/api/shares', (req, res) => {
    const rows = req.user!.role === 'admin'
      ? db.handle.prepare('SELECT * FROM shares').all()
      : db.handle.prepare('SELECT * FROM shares WHERE owner_id = ?').all(req.user!.id);
    res.json(rows);
  });

  router.post('/api/shares', (req, res) => {
    const live = db.handle.prepare('SELECT COUNT(*) AS n FROM shares WHERE owner_id = ? AND revoked_at IS NULL').get(req.user!.id) as { n: number };
    if (live.n >= MAX_SHARES) return res.status(400).json({ error: `You can have ${MAX_SHARES} share links at once: revoke one first` });
    const token = crypto.randomBytes(18).toString('base64url');
    db.handle
      .prepare('INSERT INTO shares (token, owner_id, filter, created_at) VALUES (?, ?, ?, ?)')
      .run(token, req.user!.id, '{}', new Date().toISOString());
    res.status(201).json({ token });
  });

  router.delete('/api/shares/:token', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM shares WHERE token = ?').get(req.params.token) as unknown as ShareRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (row.owner_id !== req.user!.id && req.user!.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    db.handle.prepare('UPDATE shares SET revoked_at = ? WHERE token = ?').run(new Date().toISOString(), req.params.token);
    res.json({ ok: true });
  });

  function activeShare(token: string): ShareRow | null {
    const row = db.handle.prepare('SELECT * FROM shares WHERE token = ?').get(token) as unknown as ShareRow | undefined;
    return row && !row.revoked_at ? row : null;
  }

  router.get('/api/share/:token', (req, res) => {
    const share = activeShare(req.params.token);
    if (!share) return res.status(404).json({ error: 'Unknown or revoked share' });
    res.json(buildFeatureCollection(db, share.owner_id, (id, variant) => `/api/share/${req.params.token}/photos/${id}/${variant}`));
  });

  router.get('/api/share/:token/photos/:id/:variant', (req, res) => {
    const share = activeShare(req.params.token);
    if (!share) return res.status(404).json({ error: 'Unknown or revoked share' });
    const variant = req.params.variant === 'thumb' ? 'thumb' : 'file';
    const row = db.handle.prepare('SELECT p.* FROM photos p JOIN spots s ON s.id = p.spot_id WHERE p.id = ? AND s.owner_id = ?')
      .get(req.params.id, share.owner_id) as unknown as PhotoRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.sendFile(path.join(photosDir, variant === 'file' ? row.file : row.thumb));
  });

  // --- remotes ----------------------------------------------------------------

  router.use('/api/remotes', (req, res, next) => { if (requireAdmin(req, res)) next(); });

  router.get('/api/remotes', (_req, res) => {
    res.json(db.handle.prepare('SELECT * FROM remotes').all());
  });

  router.post('/api/remotes', async (req, res) => {
    const { url } = (req.body ?? {}) as { url?: unknown };
    if (typeof url !== 'string' || !url || url.length > 2000) return res.status(400).json({ error: 'url is required' });
    try {
      await assertPublicUrl(url, getSettings(db).allowPrivateRemotes);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
    const id = crypto.randomUUID();
    db.handle.prepare('INSERT INTO remotes (id, owner_id, url, created_at) VALUES (?, ?, ?, ?)').run(id, req.user!.id, url, new Date().toISOString());
    res.status(201).json(db.handle.prepare('SELECT * FROM remotes WHERE id = ?').get(id));
  });

  router.delete('/api/remotes/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM remotes WHERE id = ?').get(req.params.id) as unknown as RemoteRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (row.owner_id !== req.user!.id && req.user!.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    db.handle.prepare('DELETE FROM remotes WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });

  router.post('/api/remotes/:id/sync', async (req, res, next) => {
    try {
      const row = db.handle.prepare('SELECT * FROM remotes WHERE id = ?').get(req.params.id) as unknown as RemoteRow | undefined;
      if (!row) return res.status(404).json({ error: 'Not found' });
      if (row.owner_id !== req.user!.id && req.user!.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
      const result = await syncRemote(db, row, getSettings(db).allowPrivateRemotes);
      db.handle.prepare('UPDATE remotes SET last_sync = ?, last_error = NULL WHERE id = ?').run(new Date().toISOString(), row.id);
      res.json(result);
    } catch (err) {
      db.handle.prepare('UPDATE remotes SET last_error = ? WHERE id = ?').run((err as Error).message, req.params.id);
      next(err);
    }
  });

  // --- tasks ------------------------------------------------------------------

  router.get('/api/tasks', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const since = Number(req.query.since ?? 0);
    res.json({ tasks: tasks.statuses(), ...tasks.since(since) });
  });

  router.post('/api/tasks/:name/run', (req, res, next) => {
    if (!requireAdmin(req, res)) return;
    tasks.run(req.params.name, { force: true }).then((result) => res.json(result)).catch(next);
  });

  return router;
}
