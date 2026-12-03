import { Router } from 'express';
import type { Db } from './db.js';
import { canEdit, canRead, type Visibility } from './auth.js';
import { parseGoodTimes } from './goodTimes.js';
import { enrichLocation } from './locationEnrich.js';
import { LlmError } from './events/llm/types.js';

interface SpotRow {
  id: string;
  owner_id: string;
  name: string;
  notes: string;
  lat: number;
  lng: number;
  tags: string;
  facing_deg: number | null;
  good_times: string;
  visibility: Visibility;
}

interface PlaceRow {
  id: string;
  owner_id: string;
  name: string;
  notes: string;
  access: string;
  lat: number;
  lng: number;
  visibility: Visibility;
}

interface CandidateRow {
  id: string;
  name: string;
  lat: number;
  lng: number;
  tags: string;
}

/**
 * On-demand AI enrichment routes for spots, places, and OSM candidates.
 *
 * Returns calibrated System One verdicts (worthShooting, photoScore, subject,
 * bestLight) plus optional generative scouting notes, tags, and goodTimes.
 * Pass `{ apply: true }` on a spot or place you own to non-destructively fill
 * blank notes/goodTimes and merge tags.
 */
export function locationEnrichRouter(db: Db): Router {
  const router = Router();

  router.post('/api/spots/:id/enrich', async (req, res) => {
    const spot = db.handle
      .prepare('SELECT id, owner_id, name, notes, lat, lng, tags, facing_deg, good_times, visibility FROM spots WHERE id = ?')
      .get(req.params.id) as SpotRow | undefined;
    if (!spot || !canRead(spot.visibility, spot.owner_id, req.user)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const apply = req.body?.apply === true || req.query.apply === 'true';
    if (apply && !canEdit(spot.owner_id, req.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const existingTags: string[] = JSON.parse(spot.tags || '[]');
    try {
      const enrichment = await enrichLocation({
        kind: 'spot',
        name: spot.name,
        notes: spot.notes,
        lat: spot.lat,
        lng: spot.lng,
        facingDeg: spot.facing_deg,
        tags: existingTags,
      });

      let applied = false;
      if (apply) {
        const nextNotes = spot.notes.trim() ? spot.notes : (enrichment.notes ?? '');
        const nextTags = [...new Set([...existingTags, ...enrichment.tags])].slice(0, 12);
        const curGt = parseGoodTimes(JSON.parse(spot.good_times || '{}'));
        const nextGt = parseGoodTimes({
          ...curGt,
          phases: curGt.phases.length > 0 ? curGt.phases : (enrichment.goodTimes?.phases ?? []),
          conditions: curGt.conditions.length > 0 ? curGt.conditions : (enrichment.goodTimes?.conditions ?? []),
          avoid: curGt.avoid || (enrichment.goodTimes?.avoid ?? ''),
        });
        db.handle
          .prepare('UPDATE spots SET notes = ?, tags = ?, good_times = ?, ai_enrichment = ?, updated_at = ? WHERE id = ?')
          .run(nextNotes, JSON.stringify(nextTags), JSON.stringify(nextGt), JSON.stringify(enrichment), new Date().toISOString(), spot.id);
        applied = true;
      } else if (canEdit(spot.owner_id, req.user)) {
        db.handle.prepare('UPDATE spots SET ai_enrichment = ? WHERE id = ?').run(JSON.stringify(enrichment), spot.id);
      }
      res.json({ enrichment, applied });
    } catch (err) {
      const status = err instanceof LlmError ? 502 : 500;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  router.post('/api/places/:id/enrich', async (req, res) => {
    const place = db.handle
      .prepare('SELECT id, owner_id, name, notes, access, lat, lng, visibility FROM places WHERE id = ?')
      .get(req.params.id) as PlaceRow | undefined;
    if (!place || !canRead(place.visibility, place.owner_id, req.user)) {
      return res.status(404).json({ error: 'Not found' });
    }
    const apply = req.body?.apply === true || req.query.apply === 'true';
    if (apply && !canEdit(place.owner_id, req.user)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    try {
      const enrichment = await enrichLocation({
        kind: 'place',
        name: place.name,
        notes: place.notes,
        access: place.access,
        lat: place.lat,
        lng: place.lng,
      });

      let applied = false;
      if (apply && !place.notes.trim() && enrichment.notes) {
        db.handle
          .prepare('UPDATE places SET notes = ?, updated_at = ? WHERE id = ?')
          .run(enrichment.notes, new Date().toISOString(), place.id);
        applied = true;
      }
      res.json({ enrichment, applied });
    } catch (err) {
      const status = err instanceof LlmError ? 502 : 500;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  router.post('/api/candidates/:id/enrich', async (req, res) => {
    const row = db.handle
      .prepare('SELECT id, name, lat, lng, tags FROM candidates WHERE id = ?')
      .get(req.params.id) as CandidateRow | undefined;
    if (!row) return res.status(404).json({ error: 'Not found' });
    let osmTags: Record<string, string> = {};
    try {
      osmTags = JSON.parse(row.tags);
    } catch {
      osmTags = {};
    }
    try {
      const enrichment = await enrichLocation({
        kind: 'candidate',
        name: row.name,
        lat: row.lat,
        lng: row.lng,
        tags: osmTags,
      });
      db.handle.prepare('UPDATE candidates SET ai_enrichment = ? WHERE id = ?').run(JSON.stringify(enrichment), row.id);
      res.json({ enrichment });
    } catch (err) {
      const status = err instanceof LlmError ? 502 : 500;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  return router;
}
