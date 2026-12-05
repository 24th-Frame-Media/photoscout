/**
 * Candidate spots: photogenic OpenStreetMap features (viewpoints, ruins,
 * museums, bridges, peaks, parks, places of worship, abandoned infrastructure)
 * plus Commons photo clusters from `commonsCandidates.ts`. Refreshed weekly,
 * upserted into the `candidates` table by source+ref, promoted on request.
 */
import crypto from 'node:crypto';
import { Db } from '../db.js';
import { Bbox, bboxFromRadius } from '../geo.js';
import { overpassQuery } from './overpass.js';
import { fetchCommonsCandidates } from './commonsCandidates.js';
import type { TaskLog } from '../tasks/registry.js';
import type { RailArea } from './rail.js';

const FETCH_TIMEOUT_MS = 25_000;

interface OverpassCandidateElement {
  type: 'node' | 'way';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function bboxClause(b: Bbox): string {
  return `${b.south},${b.west},${b.north},${b.east}`;
}

/** Bounded photogenic tag groups: key -> Overpass regex for the value. */
const PHOTOGENIC_TAGS: [string, string][] = [
  ['tourism', '^(viewpoint|attraction|artwork|museum|gallery)$'],
  ['historic', '^(ruins|monument|memorial|castle|fort|archaeological_site)$'],
  ['man_made', '^(lighthouse|silo|water_tower|bridge|tower|observation_tower)$'],
  ['natural', '^(peak|waterfall|arch)$'],
  ['leisure', '^(park|garden|nature_reserve)$'],
  ['amenity', 'place_of_worship'],
];

function tagClause(key: string, value: string): string {
  const op = /^[a-z0-9_]+$/.test(value) ? '=' : '~';
  return `["${key}"${op}"${value}"]`;
}

/** One bounded Overpass query for every configured area. Exported for tests. */
export function candidatesQuery(bboxes: Bbox[]): string {
  const clauses = bboxes.flatMap((b) => {
    const bc = bboxClause(b);
    const tagClauses = PHOTOGENIC_TAGS.flatMap(([key, value]) => {
      const filter = tagClause(key, value);
      return [`node${filter}(${bc});`, `way${filter}(${bc});`];
    });
    return [
      ...tagClauses,
      `node["railway"="station"]["disused"](${bc});`,
      `way["railway"="station"]["disused"](${bc});`,
      `node["railway"="station"]["abandoned"](${bc});`,
      `way["railway"="station"]["abandoned"](${bc});`,
      `node[~"^(abandoned|disused):"~"."](${bc});`,
      `way[~"^(abandoned|disused):"~"."](${bc});`,
    ];
  });
  return `[out:json][timeout:60];(${clauses.join('\n')});out center tags;`;
}

async function overpassFetch(query: string): Promise<{ elements: OverpassCandidateElement[] }> {
  return overpassQuery(query, { timeoutMs: FETCH_TIMEOUT_MS });
}

export interface CandidateRow { ref: string; name: string; lat: number; lng: number; tags: Record<string, string> }

const KIND_KEYS = ['tourism', 'historic', 'natural', 'leisure', 'amenity', 'man_made', 'railway'] as const;

/** First meaningful OSM value, e.g. `museum` or `water-tower`, for map labels. */
function primaryKind(tags: Record<string, string>): string | undefined {
  for (const key of KIND_KEYS) {
    const value = tags[key];
    if (value) return value.replace(/_/g, '-');
  }
  return undefined;
}

/** Pure: Overpass elements -> candidate rows, deduped by ref. */
export function mapCandidateElements(elements: OverpassCandidateElement[]): CandidateRow[] {
  const seen = new Set<string>();
  const out: CandidateRow[] = [];
  for (const el of elements) {
    const ref = `${el.type}/${el.id}`;
    if (seen.has(ref)) continue;
    const coords = el.type === 'node' ? { lat: el.lat, lng: el.lon } : el.center ? { lat: el.center.lat, lng: el.center.lon } : null;
    if (!coords || coords.lat == null || coords.lng == null) continue;
    seen.add(ref);
    const tags = el.tags ?? {};
    const kind = primaryKind(tags);
    out.push({
      ref,
      name: tags.name ?? '',
      lat: coords.lat,
      lng: coords.lng,
      tags: kind && !tags.kind ? { ...tags, kind } : tags,
    });
  }
  return out;
}

export async function fetchCandidates(areas: RailArea[]): Promise<CandidateRow[]> {
  const bboxes = areas.map((a) => bboxFromRadius(a.lat, a.lng, a.radiusKm));
  const { elements } = await overpassFetch(candidatesQuery(bboxes));
  return mapCandidateElements(elements);
}

export interface CandidateUpsertRow {
  ref: string;
  name: string;
  lat: number;
  lng: number;
  tags: Record<string, unknown>;
}

/** Upsert candidate rows for one source in a transaction. Returns the row count. */
export function upsertCandidates(
  db: Db,
  source: string,
  rows: CandidateUpsertRow[],
  now: string = new Date().toISOString(),
): number {
  if (!rows.length) return 0;
  const stmt = db.handle.prepare(
    `INSERT INTO candidates (id, source, ref, name, lat, lng, tags, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source, ref) DO UPDATE SET name=excluded.name, lat=excluded.lat, lng=excluded.lng, tags=excluded.tags, fetched_at=excluded.fetched_at`,
  );
  db.handle.exec('BEGIN');
  try {
    for (const row of rows) {
      stmt.run(crypto.randomUUID(), source, row.ref, row.name, row.lat, row.lng, JSON.stringify(row.tags), now);
    }
    db.handle.exec('COMMIT');
  } catch (err) {
    db.handle.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

export async function runCandidatesTask(db: Db, areas: RailArea[], log: TaskLog): Promise<{ ok: boolean; message: string }> {
  // One slow or blocked source must not lose the other's results.
  const [osm, commons] = await Promise.allSettled([fetchCandidates(areas), fetchCommonsCandidates(areas, fetch, log)]);
  const now = new Date().toISOString();
  const parts: string[] = [];

  if (osm.status === 'fulfilled') {
    const count = upsertCandidates(db, 'osm', osm.value, now);
    log(`${count} OSM candidates upserted`);
    parts.push(`${count} OSM`);
  } else {
    log(`OSM candidates failed — ${(osm.reason as Error)?.message ?? String(osm.reason)}`);
  }

  if (commons.status === 'fulfilled') {
    const count = upsertCandidates(db, 'commons', commons.value, now);
    log(`${count} Commons candidates upserted`);
    parts.push(`${count} Commons`);
  } else {
    log(`Commons candidates failed — ${(commons.reason as Error)?.message ?? String(commons.reason)}`);
  }

  if (!parts.length) return { ok: false, message: 'candidate sources failed' };
  return { ok: true, message: `${parts.join(', ')} candidates` };
}

// --- building footprints (Plan shoot's building shadows) ------------------------------

interface OverpassBuildingWay { type: 'way'; id: number; geometry?: { lat: number; lon: number }[]; tags?: Record<string, string> }
export const BUILDING_LEVEL_M = 3;
export interface BuildingFeature { type: 'Feature'; id: number; properties: { height?: number }; geometry: { type: 'Polygon'; coordinates: number[][][] } }
export interface BuildingCollection { type: 'FeatureCollection'; features: BuildingFeature[] }

/** Overpass `out geom` building ways to GeoJSON footprints with a numeric `height` (tag, else levels × 3 m, else none). */
export function buildingsFromOverpass(elements: OverpassBuildingWay[]): BuildingCollection {
  const features: BuildingFeature[] = [];
  for (const el of elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const ring = el.geometry.map((p) => [p.lon, p.lat]);
    const [a, b] = [ring[0], ring[ring.length - 1]];
    if (a[0] !== b[0] || a[1] !== b[1]) ring.push(a);
    const t = el.tags ?? {};
    const h = parseFloat(t.height ?? '');
    const levels = parseFloat(t['building:levels'] ?? '');
    const height = Number.isFinite(h) ? h : Number.isFinite(levels) ? levels * BUILDING_LEVEL_M : undefined;
    features.push({ type: 'Feature', id: el.id, properties: height != null ? { height } : {}, geometry: { type: 'Polygon', coordinates: [ring] } });
  }
  return { type: 'FeatureCollection', features };
}

/** Building footprints within `radiusM` of a point, from Overpass. */
export async function fetchBuildings(lat: number, lng: number, radiusM: number): Promise<BuildingCollection> {
  const r = Math.round(Math.min(1000, Math.max(50, radiusM)));
  const q = `[out:json][timeout:20];way["building"](around:${r},${lat},${lng});out geom tags;`;
  const data = await overpassFetch(q) as unknown as { elements: OverpassBuildingWay[] };
  return buildingsFromOverpass(data.elements);
}
