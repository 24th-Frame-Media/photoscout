import crypto from 'node:crypto';
import express from 'express';
import type { Db } from '../db.js';
import { canEdit, canRead, isStaff, type SessionUser } from '../auth.js';
import { findUserById } from '../authStore.js';
import { parseReport, parseSuggestion } from '../bodyLimits.js';
import { addSuggestion, listSuggestions, resolveSuggestion, suggestionJson, suggestionRefusal } from '../suggestions.js';
import {
  isRouteType, parseRouteSnap, parseRouteStaging, parseRouteVertices, serializeRouteWaypoints, routeJson, type RouteRow,
} from '../routes.js';
import { communityEvent, communityReadable, isVisibility, listVisibilityWhere } from './shared.js';

const MAX_REPORTS_PER_DAY = 20;

export function routesAndModerationRouter(db: Db): express.Router {
  const router = express.Router();

  // --- rolling routes ---------------------------------------------------------

  router.get('/api/routes', (req, res) => {
    const { sql, params } = listVisibilityWhere(req.user);
    const rows = db.handle.prepare(`SELECT * FROM routes WHERE ${sql} ORDER BY name`).all(...params) as unknown as RouteRow[];
    res.json(rows.map(routeJson));
  });

  router.post('/api/routes', (req, res) => {
    const b = req.body as Record<string, unknown>;
    if (typeof b.name !== 'string' || !b.name.trim()) return res.status(400).json({ error: 'name is required' });
    let vertices;
    let waypoints;
    let snap;
    let staging;
    try {
      vertices = parseRouteVertices(b.vertices);
      waypoints = serializeRouteWaypoints(b.waypoints);
      snap = b.snap === undefined ? false : parseRouteSnap(b.snap);
      staging = parseRouteStaging(b.staging);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
    const type = isRouteType(b.type) ? b.type : 'sprint';
    const visibility = isVisibility(b.visibility) ? b.visibility : 'private';
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.handle
      .prepare('INSERT INTO routes (id, owner_id, name, notes, access, type, vertices, waypoints, snap, staging, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, req.user!.id, b.name.trim(), String(b.notes ?? ''), String(b.access ?? ''), type,
        JSON.stringify(vertices), waypoints, snap ? 1 : 0, staging ? JSON.stringify(staging) : null, visibility, now, now);
    res.status(201).json(routeJson(db.handle.prepare('SELECT * FROM routes WHERE id = ?').get(id) as unknown as RouteRow));
  });

  router.get('/api/routes/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM routes WHERE id = ?').get(req.params.id) as unknown as RouteRow | undefined;
    if (!row || !canRead(row.visibility, row.owner_id, req.user)) return res.status(404).json({ error: 'Not found' });
    res.json(routeJson(row));
  });

  router.patch('/api/routes/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM routes WHERE id = ?').get(req.params.id) as unknown as RouteRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    const b = req.body as Record<string, unknown>;
    let vertices = row.vertices;
    let waypoints = row.waypoints;
    let snap = !!row.snap;
    let staging = row.staging;
    try {
      if (b.vertices !== undefined) vertices = JSON.stringify(parseRouteVertices(b.vertices));
      if (b.waypoints !== undefined) waypoints = serializeRouteWaypoints(b.waypoints);
      if (b.snap !== undefined) snap = parseRouteSnap(b.snap);
      if (b.staging !== undefined) {
        const parsed = parseRouteStaging(b.staging);
        staging = parsed ? JSON.stringify(parsed) : null;
      }
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
    const next = {
      name: typeof b.name === 'string' ? b.name.trim() : row.name,
      notes: typeof b.notes === 'string' ? b.notes : row.notes,
      access: typeof b.access === 'string' ? b.access : row.access,
      type: isRouteType(b.type) ? b.type : row.type,
      vertices,
      waypoints,
      snap,
      staging,
      visibility: isVisibility(b.visibility) ? b.visibility : row.visibility,
    };
    db.handle
      .prepare('UPDATE routes SET name=?, notes=?, access=?, type=?, vertices=?, waypoints=?, snap=?, staging=?, visibility=?, updated_at=? WHERE id=?')
      .run(next.name, next.notes, next.access, next.type, next.vertices, next.waypoints, next.snap ? 1 : 0, next.staging, next.visibility, new Date().toISOString(), row.id);
    res.json(routeJson(db.handle.prepare('SELECT * FROM routes WHERE id = ?').get(row.id) as unknown as RouteRow));
  });

  router.delete('/api/routes/:id', (req, res) => {
    const row = db.handle.prepare('SELECT * FROM routes WHERE id = ?').get(req.params.id) as unknown as RouteRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (!canEdit(row.owner_id, req.user)) return res.status(403).json({ error: 'Forbidden' });
    db.handle.prepare('DELETE FROM routes WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  // --- reports & moderation ---------------------------------------------------

  function madeToday(sql: string, userId: string): number {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    return Number((db.handle.prepare(sql).get(userId, since) as { n: number | bigint }).n);
  }

  function reportTarget(kind: string, id: string, viewer?: SessionUser): { text: string; ownerId: string } | undefined {
    const seen = viewer !== undefined;
    const one = (sql: string) => db.handle.prepare(sql).get(id) as Record<string, any> | undefined;
    switch (kind) {
      case 'community_event': {
        const r = communityEvent(db, id, viewer?.id);
        return r && (!seen || communityReadable(r, viewer)) ? { text: `${r.title}. ${r.description}`, ownerId: r.owner_id } : undefined;
      }
      case 'spot': {
        const r = one('SELECT owner_id, name, notes, visibility FROM spots WHERE id = ?');
        return r && (!seen || canRead(r.visibility, r.owner_id, viewer ?? null)) ? { text: [r.name, r.notes].filter(Boolean).join('. '), ownerId: r.owner_id } : undefined;
      }
    }
    return undefined;
  }

  router.post('/api/reports', (req, res) => {
    const input = parseReport(req.body);
    if (!input.ok) return res.status(400).json({ error: input.error });
    const v = input.value;
    if (!reportTarget(v.targetKind, v.targetId, req.user!)) return res.status(404).json({ error: 'No such thing to report' });
    if (db.handle.prepare('SELECT 1 FROM reports WHERE reporter_id = ? AND target_kind = ? AND target_id = ? AND resolved_at IS NULL').get(req.user!.id, v.targetKind, v.targetId)) {
      return res.status(409).json({ error: 'You have already reported that' });
    }
    if (madeToday('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at > ?', req.user!.id) >= MAX_REPORTS_PER_DAY) {
      return res.status(429).json({ error: `You can file ${MAX_REPORTS_PER_DAY} reports a day` });
    }
    db.handle.prepare('INSERT INTO reports (id, reporter_id, target_kind, target_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), req.user!.id, v.targetKind, v.targetId, v.reason, new Date().toISOString());
    res.status(201).json({ ok: true });
  });

  router.get('/api/reports', (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ error: 'Staff only' });
    const rows = db.handle
      .prepare(
        `SELECT r.id, r.target_kind, r.target_id, r.reason, r.created_at, r.resolved_at, u.username AS reporter
           FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
          ORDER BY r.resolved_at IS NOT NULL, CASE WHEN r.resolved_at IS NULL THEN r.created_at END, r.resolved_at DESC LIMIT 200`
      )
      .all() as unknown as { id: string; target_kind: string; target_id: string; reason: string; created_at: string; resolved_at: string | null; reporter: string | null }[];
    res.json(rows.map((r) => {
      const target = reportTarget(r.target_kind, r.target_id);
      const author = target && findUserById(db, target.ownerId);
      return {
        ...r,
        snapshot: target ? target.text.slice(0, 200) : null,
        author: author ? { id: author.id, username: author.username, role: author.role, banned: author.banned } : null,
      };
    }));
  });

  router.post('/api/reports/:id/resolve', (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ error: 'Staff only' });
    const action = (req.body as { action?: unknown } | undefined)?.action;
    if (action !== 'dismiss' && action !== 'hide') return res.status(400).json({ error: 'action must be dismiss or hide' });
    const r = db.handle.prepare('SELECT id, target_kind, target_id, resolved_at FROM reports WHERE id = ?').get(req.params.id) as
      { id: string; target_kind: string; target_id: string; resolved_at: string | null } | undefined;
    if (!r) return res.status(404).json({ error: 'Not found' });
    if (r.resolved_at) return res.status(409).json({ error: 'Already resolved' });
    const now = new Date().toISOString();
    if (action === 'dismiss') {
      db.handle.prepare('UPDATE reports SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(now, req.user!.id, r.id);
      return res.json({ ok: true });
    }
    if (r.target_kind === 'community_event') {
      db.handle.prepare('UPDATE community_events SET hidden = 1 WHERE id = ?').run(r.target_id);
    }
    db.handle.prepare('UPDATE reports SET resolved_at = ?, resolved_by = ? WHERE target_kind = ? AND target_id = ? AND resolved_at IS NULL')
      .run(now, req.user!.id, r.target_kind, r.target_id);
    res.json({ ok: true });
  });

  // --- suggested spots --------------------------------------------------------

  router.post('/api/suggestions', (req, res) => {
    const input = parseSuggestion(req.body);
    if (!input.ok) return res.status(400).json({ error: input.error });
    const refusal = suggestionRefusal(db, req.user!.id);
    if (refusal) return res.status(429).json({ error: refusal });
    res.status(201).json(suggestionJson(addSuggestion(db, req.user!.id, input.value)));
  });

  router.get('/api/suggestions', (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ error: 'Staff only' });
    res.json(listSuggestions(db).map(suggestionJson));
  });

  router.post('/api/suggestions/:id/resolve', (req, res) => {
    if (!isStaff(req.user)) return res.status(403).json({ error: 'Staff only' });
    const action = (req.body as { action?: unknown } | undefined)?.action;
    if (action !== 'approve' && action !== 'reject') return res.status(400).json({ error: 'action must be approve or reject' });
    const done = resolveSuggestion(db, req.params.id, req.user!.id, action);
    if (!done.ok) return res.status(done.status).json({ error: done.error });
    res.json({ ok: true, spotId: done.spotId });
  });

  return router;
}
