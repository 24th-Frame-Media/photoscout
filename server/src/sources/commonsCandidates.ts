/**
 * Wikimedia Commons candidate spots: geotagged photos clustered into likely
 * photography locations. A place with three or more geotagged photos within
 * 150 m is probably worth a camera, even if OSM has no viewpoint there.
 *
 * Pure clustering/naming functions live here so they can be tested without
 * the network. Refreshed weekly by the `candidates` task, alongside OSM.
 */
import { haversine } from '../geo.js';

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
/** Wikimedia asks bots to identify themselves; keep the app's existing token. */
const USER_AGENT = 'photoscout/0.1 (photo spot candidate discovery)';
const FETCH_TIMEOUT_MS = 20_000;
const REQUEST_GAP_MS = 500;
const INFO_TITLES_PER_CALL = 50;

export const COMMONS_CLUSTER_RADIUS_M = 150;
export const COMMONS_MIN_PHOTOS = 3;
export const COMMONS_MAX_CLUSTERS = 40;
const GEOSEARCH_LIMIT = 500;
const MAX_GEOSEARCH_RADIUS_M = 10_000;

export interface CommonsPhoto {
  /** File title including the `File:` prefix, as MediaWiki returns it. */
  title: string;
  lat: number;
  lng: number;
  pageUrl?: string;
  /** Scaled thumbnail URL (`iiurlwidth`), usable as a spot cover image. */
  thumbUrl?: string;
  categories?: string[];
}

export interface CommonsCandidateRow {
  ref: string;
  name: string;
  lat: number;
  lng: number;
  tags: Record<string, unknown>;
}

export interface ClusterOptions {
  radiusM?: number;
  minPhotos?: number;
  maxClusters?: number;
  /** Used only for the `Photo spot near <area>` fallback name. */
  areaName?: string;
}

interface GeosearchResult {
  title: string;
  lat: number;
  lon: number;
}

interface ImageInfoPage {
  title: string;
  imageinfo?: { descriptionurl?: string; thumburl?: string }[];
  categories?: { title: string }[];
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'at', 'by', 'de', 'der', 'des', 'du', 'en', 'for', 'from',
  'in', 'la', 'le', 'of', 'on', 'or', 'the', 'to', 'view', 'views', 'photo',
  'photos', 'image', 'images', 'file', 'picture', 'panoramio', 'unsplash',
  'wikimedia', 'wikipedia', 'commons', 'upload', '500px',
]);

/** Split a name into lower-case searchable tokens, dropping noise words and bare numbers. */
function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/**
 * A camera dump or purely numeric file name says nothing about the place.
 * These are dropped from the naming vote and fall back to the area label.
 */
export function isGenericCommonsName(name: string): boolean {
  const compact = name.replace(/[^a-z0-9]/gi, '');
  if (compact.length < 3) return true;
  if (/^\d+$/.test(compact)) return true;
  return /^(img|image|photo|picture|dsc|dscn|dji|gopr|pano|panorama|p|px)\d*$/i.test(compact);
}

/** `File:Sydney_Opera_House_(1).jpg` -> `Sydney Opera House`. */
export function cleanCommonsTitle(title: string): string {
  let s = title.trim().replace(/^File:/i, '');
  s = s.replace(/\.[a-z0-9]{2,5}$/i, ''); // file extension
  s = s.replace(/_/g, ' ');
  s = s.replace(/\s*\(\s*\d+\s*\)\s*$/g, ''); // trailing "(1)", "(23)"
  // A leading capture timestamp such as "2019-05-01 12.30.45".
  s = s.replace(/^\d{4}[-.]\d{2}[-.]\d{2}[ T-]+\d{2}[.:]\d{2}(?:[.:]\d{2})?[ -]*/, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[-–—:;,.]+|[-–—:;,.]+$/g, '').trim();
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function titleCaseWords(value: string): string {
  return value
    .split(' ')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * Pick the common, representative name for a cluster. Tokens shared by at
 * least half the file titles form the name; otherwise the best-scoring title
 * is used as-is. Returns null when every title is a camera dump.
 */
export function representativeName(names: string[]): string | null {
  const usable = names.map((n) => n.trim()).filter((n) => n && !isGenericCommonsName(n));
  if (!usable.length) return null;
  if (usable.length === 1) return usable[0];

  const tokenLists = usable.map(nameTokens);
  const freq = new Map<string, number>();
  for (const tokens of tokenLists) {
    for (const token of new Set(tokens)) freq.set(token, (freq.get(token) ?? 0) + 1);
  }

  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < tokenLists.length; i++) {
    const unique = [...new Set(tokenLists[i])];
    const score = unique.reduce((sum, token) => sum + (freq.get(token) ?? 0), 0);
    const betterTie = score === bestScore && usable[i].length < usable[bestIdx].length;
    if (score > bestScore || betterTie) {
      bestScore = score;
      bestIdx = i;
    }
  }

  const threshold = Math.ceil(usable.length / 2);
  const common: string[] = [];
  for (const token of tokenLists[bestIdx]) {
    if ((freq.get(token) ?? 0) >= threshold && !common.includes(token)) common.push(token);
  }
  if (common.length < 2) return usable[bestIdx];
  return titleCaseWords(common.join(' '));
}

/** Stable candidate ref from the averaged, rounded cluster centre. */
export function commonsCandidateRef(lat: number, lng: number): string {
  return `commons:${lat.toFixed(5)}:${lng.toFixed(5)}`;
}

function commonsFileUrl(title: string): string {
  return `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`;
}

function areaFallbackName(lat: number, lng: number, areaName?: string): string {
  const label = areaName?.trim() || `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  return `Photo spot near ${label}`;
}

interface Cluster {
  photos: CommonsPhoto[];
  latSum: number;
  lngSum: number;
  lat: number;
  lng: number;
}

/** Keep the categories shared by the most photos in a cluster, as `Category:Foo` text. */
function topCategories(photos: CommonsPhoto[], limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const photo of photos) {
    for (const raw of photo.categories ?? []) {
      const name = raw.replace(/^Category:/i, '').trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
}

/**
 * Pure: cluster geotagged photos, keeping clusters of at least `minPhotos`.
 * Greedy centroid clustering: a photo joins the nearest existing cluster if it
 * is within `radiusM` of that cluster's running centre. Input is sorted by
 * title so the result (and therefore the ref) is stable across fetches.
 */
export function clusterCommonsPhotos(photos: CommonsPhoto[], options: ClusterOptions = {}): CommonsCandidateRow[] {
  const radiusM = options.radiusM ?? COMMONS_CLUSTER_RADIUS_M;
  const minPhotos = options.minPhotos ?? COMMONS_MIN_PHOTOS;
  const maxClusters = options.maxClusters ?? COMMONS_MAX_CLUSTERS;

  const sorted = photos
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
    .sort((a, b) => a.title.localeCompare(b.title));

  const clusters: Cluster[] = [];
  for (const photo of sorted) {
    let best: Cluster | null = null;
    let bestDistance = Infinity;
    for (const cluster of clusters) {
      const distance = haversine(photo.lat, photo.lng, cluster.lat, cluster.lng);
      if (distance <= radiusM && distance < bestDistance) {
        best = cluster;
        bestDistance = distance;
      }
    }
    if (best) {
      best.photos.push(photo);
      best.latSum += photo.lat;
      best.lngSum += photo.lng;
      best.lat = best.latSum / best.photos.length;
      best.lng = best.lngSum / best.photos.length;
    } else {
      clusters.push({ photos: [photo], latSum: photo.lat, lngSum: photo.lng, lat: photo.lat, lng: photo.lng });
    }
  }

  const rows: CommonsCandidateRow[] = [];
  for (const cluster of clusters) {
    if (cluster.photos.length < minPhotos) continue;
    const first = cluster.photos[0];
    const names = cluster.photos.map((p) => cleanCommonsTitle(p.title));
    const fallback = areaFallbackName(cluster.lat, cluster.lng, options.areaName);
    const name = representativeName(names) || fallback;
    const categories = topCategories(cluster.photos);
    // A geotagged photo with a scaled thumbnail doubles as the spot's cover
    // image, so a promoted spot has a visual even when nobody uploaded one.
    const coverPhoto = cluster.photos.find((p) => p.thumbUrl);
    const tags: Record<string, unknown> = {
      photos: cluster.photos.length,
      sourceUrl: first.pageUrl || commonsFileUrl(first.title),
    };
    if (coverPhoto?.thumbUrl) {
      tags.image = coverPhoto.thumbUrl;
      tags.imageTitle = cleanCommonsTitle(coverPhoto.title);
      tags.imagePageUrl = coverPhoto.pageUrl || commonsFileUrl(coverPhoto.title);
    }
    if (categories.length) tags.categories = categories;
    rows.push({
      ref: commonsCandidateRef(cluster.lat, cluster.lng),
      name,
      lat: cluster.lat,
      lng: cluster.lng,
      tags,
    });
  }

  rows.sort((a, b) => (b.tags.photos as number) - (a.tags.photos as number) || a.ref.localeCompare(b.ref));
  return rows.slice(0, maxClusters);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `Retry-After` is either seconds or an HTTP date. Returns 0 when absent/invalid. */
function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const when = Date.parse(value);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : 0;
}

const COMMONS_MAX_ATTEMPTS = 3;

async function commonsApi(params: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<any> {
  const url = new URL(COMMONS_API);
  for (const [k, v] of Object.entries({ format: 'json', formatversion: '2', maxlag: '5', ...params })) {
    url.searchParams.set(k, v);
  }
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < COMMONS_MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let backoffMs = 0;
    try {
      const res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
      if (res.status === 429 || res.status === 503) {
        // Honour Retry-After (capped) instead of hammering the shared API.
        backoffMs = retryAfterMs(res.headers.get('retry-after')) || 2000 * (attempt + 1);
        throw new Error(`Commons returned ${res.status}`);
      }
      if (!res.ok) {
        // A 4xx other than 429 will not fix itself on retry.
        throw Object.assign(new Error(`Commons returned ${res.status}`), { noRetry: true });
      }
      const body = await res.json();
      if (body?.error?.code === 'maxlag') {
        backoffMs = 5000 * (attempt + 1);
        throw new Error('Commons maxlag');
      }
      return body;
    } catch (err) {
      lastError = err as Error;
      if ((err as { noRetry?: boolean }).noRetry || attempt === COMMONS_MAX_ATTEMPTS - 1) break;
      await sleep(Math.min(backoffMs || 1500 * (attempt + 1), 15_000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error('Commons request failed');
}

/** Pure: the `query.geosearch` array from a MediaWiki response -> photos. */
export function parseCommonsGeosearch(body: unknown): CommonsPhoto[] {
  const raw = (body as { query?: { geosearch?: unknown } } | null)?.query?.geosearch;
  if (!Array.isArray(raw)) return [];
  const out: CommonsPhoto[] = [];
  for (const item of raw as GeosearchResult[]) {
    const lat = Number(item?.lat);
    const lng = Number(item?.lon);
    if (!item?.title || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    out.push({ title: String(item.title), lat, lng });
  }
  return out;
}

/** Geotagged Commons files near a point, with page URLs and categories. */
export async function fetchCommonsPhotosNear(
  lat: number,
  lng: number,
  radiusM: number,
  fetchImpl: typeof fetch = fetch,
): Promise<CommonsPhoto[]> {
  const radius = Math.round(Math.min(MAX_GEOSEARCH_RADIUS_M, Math.max(100, radiusM)));
  const geo = await commonsApi(
    {
      action: 'query',
      list: 'geosearch',
      gsnamespace: '6',
      gscoord: `${lat}|${lng}`,
      gsradius: String(radius),
      gslimit: String(GEOSEARCH_LIMIT),
    },
    fetchImpl,
  );
  const results = parseCommonsGeosearch(geo);
  if (!results.length) return [];

  const infoByTitle = new Map<string, ImageInfoPage>();
  for (let i = 0; i < results.length; i += INFO_TITLES_PER_CALL) {
    if (i > 0) await sleep(REQUEST_GAP_MS);
    const chunk = results.slice(i, i + INFO_TITLES_PER_CALL);
    const info = await commonsApi(
      {
        action: 'query',
        titles: chunk.map((r) => r.title).join('|'),
        prop: 'imageinfo|categories',
        iiprop: 'url|commonmetadata',
        iiurlwidth: '400',
        cllimit: 'max',
        clshow: '!hidden',
      },
      fetchImpl,
    );
    const pages = (info?.query?.pages ?? []) as ImageInfoPage[];
    for (const page of pages) infoByTitle.set(page.title, page);
  }

  return results.map((result) => {
    const page = infoByTitle.get(result.title);
    return {
      title: result.title,
      lat: result.lat,
      lng: result.lng,
      pageUrl: page?.imageinfo?.[0]?.descriptionurl ?? commonsFileUrl(result.title),
      thumbUrl: page?.imageinfo?.[0]?.thumburl,
      categories: (page?.categories ?? []).map((c) => c.title),
    };
  });
}

interface CommonsArea {
  lat: number;
  lng: number;
  radiusKm: number;
}

/**
 * Candidate rows for every area. One failing area is logged and skipped; the
 * task fails only when every area failed.
 */
export async function fetchCommonsCandidates(
  areas: CommonsArea[],
  fetchImpl: typeof fetch = fetch,
  log?: (msg: string) => void,
): Promise<CommonsCandidateRow[]> {
  const out: CommonsCandidateRow[] = [];
  const seen = new Set<string>();
  const errors: string[] = [];
  let succeeded = 0;

  for (const area of areas) {
    try {
      const photos = await fetchCommonsPhotosNear(area.lat, area.lng, area.radiusKm * 1000, fetchImpl);
      const clusters = clusterCommonsPhotos(photos, {
        areaName: `${area.lat.toFixed(2)}, ${area.lng.toFixed(2)}`,
      });
      for (const cluster of clusters) {
        if (seen.has(cluster.ref)) continue;
        seen.add(cluster.ref);
        out.push(cluster);
      }
      succeeded++;
      if (areas.length > 1) await sleep(REQUEST_GAP_MS);
    } catch (err) {
      const message = `${area.lat.toFixed(3)},${area.lng.toFixed(3)}: ${(err as Error).message}`;
      errors.push(message);
      log?.(`Commons area failed — ${message}`);
    }
  }

  if (areas.length > 0 && succeeded === 0) {
    throw new Error(`Commons candidates unavailable (${errors.join('; ')})`);
  }
  return out;
}
