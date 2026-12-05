import crypto from 'node:crypto';
import { readCappedText } from '../nethost.js';
import { EventSourceAdapter, Location, MissingConfigError, RawEvent, Settings } from './types.js';
import { BROWSER_HEADERS } from '../useragent.js';
import { localitiesFrom } from '../venues.js';
import { AREA_SLACK, haversineKm } from '../shared/geo.js';
import { parseEnd, parseWhen } from '../shared/when.js';

/**
 * ALLEVENTS.IN — a public listing site that carries a schema.org ItemList in
 * the JSON-LD of each city page.
 *
 * https://allevents.in/sydney answers with twenty-two upcoming Sydney events,
 * each with a name, link, start/end date and usually a street address and
 * coordinates. The city page is chosen from the area's own name, so a Bathurst
 * area asks for https://allevents.in/bathurst. That page is a generic search
 * page with no ItemList — not an error, just a town the site does not cover,
 * so it yields no events.
 *
 * The site ignores `?page=2` today and repeats the first page, hence the
 * "stop as soon as a page adds nothing new" guard below. If it ever starts
 * paginating properly the same loop picks the later pages up.
 */

const BASE = 'https://allevents.in';

/**
 * Australian metros with an AllEvents city page, and roughly where each sits.
 *
 * A town the site does not cover has no page of its own, but its nearest city
 * page still lists the events people there might travel to. This is only ever
 * used as a fallback, and the events it returns still have to pass the area's
 * own radius check.
 */
export interface AlleventsMetro {
  slug: string;
  lat: number;
  lng: number;
}

export const ALLEVENTS_METROS: readonly AlleventsMetro[] = [
  { slug: 'sydney', lat: -33.8688, lng: 151.2093 },
  { slug: 'newcastle', lat: -32.9283, lng: 151.7817 },
  { slug: 'wollongong', lat: -34.4278, lng: 150.8931 },
  { slug: 'canberra', lat: -35.2809, lng: 149.13 },
  { slug: 'melbourne', lat: -37.8136, lng: 144.9631 },
  { slug: 'brisbane', lat: -27.4698, lng: 153.0251 },
  { slug: 'perth', lat: -31.9523, lng: 115.8613 },
  { slug: 'adelaide', lat: -34.9285, lng: 138.6007 },
  { slug: 'hobart', lat: -42.8821, lng: 147.3272 },
  { slug: 'darwin', lat: -12.4634, lng: 130.8456 },
];

/** How far an area may be from a metro page before the fallback is pointless. */
export const ALLEVENTS_METRO_KM = 300;

/** The nearest listed metro, or null when none is within `maxKm`. */
export function nearestAlleventsMetro(lat: number, lng: number, maxKm = ALLEVENTS_METRO_KM): AlleventsMetro | null {
  let nearest: AlleventsMetro | null = null;
  let nearestKm = Infinity;
  for (const metro of ALLEVENTS_METROS) {
    const km = haversineKm(lat, lng, metro.lat, metro.lng);
    if (km < nearestKm) {
      nearest = metro;
      nearestKm = km;
    }
  }
  return nearest && nearestKm <= maxKm ? nearest : null;
}

const PAGE_TIMEOUT_MS = 15_000;
const PAGE_SPACING_MS = 500;
const MAX_PAGE_BYTES = 10 * 1024 * 1024;

/** How long a fetched city page stays good for. */
const CACHE_TTL_MS = 5 * 60 * 1000;

/** Pages asked for at most, first included. */
export const ALLEVENTS_MAX_PAGES = 3;

/** A page with fewer rows than this has nothing to page through. */
const FIRST_PAGE_PLENTY = 15;

/** Events kept per area, so one bustling city page cannot swamp a refresh. */
export const ALLEVENTS_MAX_EVENTS = 60;

const cache = new Map<string, { at: number; events: RawEvent[] }>();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const LD_JSON = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

/**
 * The AllEvents city slug for an area: lowercase, regions and postcodes
 * dropped, words joined by hyphens. "Bathurst NSW" reads bathurst, and
 * "Central Coast" reads central-coast.
 */
export function alleventsSlug(city: string): string {
  return city
    .toLowerCase()
    .replace(/\b(?:australia|new zealand|nz)\b/g, ' ')
    .replace(/\b(?:nsw|vic|qld|wa|sa|nt|act|tas)\b/g, ' ')
    .replace(/\b\d{4}\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The page to ask for. Page one is the canonical city URL. */
export function alleventsPageUrl(slug: string, page = 1): string {
  return page <= 1 ? `${BASE}/${slug}` : `${BASE}/${slug}?page=${page}`;
}

/** How many pages are worth asking for, given what the first one held. */
export function alleventsPageCount(firstPageItems: number): number {
  return firstPageItems >= FIRST_PAGE_PLENTY ? ALLEVENTS_MAX_PAGES : 1;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    for (const v of value) {
      const text = textOf(v);
      if (text) return text;
    }
    return undefined;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return textOf(obj.url) ?? textOf(obj.name) ?? textOf(obj['@id']);
  }
  return undefined;
}

function numberOf(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function isItemList(node: Record<string, unknown>): boolean {
  const type = node['@type'];
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => t === 'ItemList');
}

/**
 * Every ItemList in a parsed JSON-LD document. The page emits one on its own,
 * but a top-level array or an @graph wrapper is just as valid.
 */
function collectItemLists(node: unknown, out: Record<string, unknown>[], depth = 0): void {
  if (depth > 6 || !node) return;
  if (Array.isArray(node)) {
    for (const item of node) collectItemLists(item, out, depth + 1);
    return;
  }
  if (typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if (isItemList(obj)) out.push(obj);
  for (const key of ['@graph', 'mainEntity', 'hasPart']) {
    if (obj[key]) collectItemLists(obj[key], out, depth + 1);
  }
}

interface PlaceParts {
  venueName?: string;
  address?: string;
  lat?: number;
  lng?: number;
}

/**
 * AllEvents writes some Australian states in their first two letters: "NS" for
 * NSW, "QL" for QLD, "VI" for VIC, "TS" for TAS, "CT" for ACT. Left as they
 * are, "NS" reads as Nova Scotia and validateLocation rejects every NSW event
 * as being in the wrong region. WA, SA and NT already come through as
 * themselves, so only the truncated ones need saying again.
 */
const AU_REGION: Record<string, string> = { NS: 'NSW', QL: 'QLD', VI: 'VIC', TS: 'TAS', CT: 'ACT' };

function regionText(region: string | undefined, country: string | undefined): string | undefined {
  if (!region) return undefined;
  if (!country || !/^(australia|au)$/i.test(country.trim())) return region;
  return AU_REGION[region.trim().toUpperCase()] ?? region;
}

function placeOf(value: unknown): PlaceParts {
  const place = Array.isArray(value) ? value[0] : value;
  if (!place) return {};
  if (typeof place === 'string') return { venueName: place.trim() || undefined };
  if (typeof place !== 'object') return {};
  const obj = place as Record<string, unknown>;

  let address: string | undefined;
  const rawAddress = Array.isArray(obj.address) ? obj.address[0] : obj.address;
  if (typeof rawAddress === 'string') address = rawAddress.trim() || undefined;
  else if (rawAddress && typeof rawAddress === 'object') {
    const a = rawAddress as Record<string, unknown>;
    address = [
      textOf(a.streetAddress),
      textOf(a.addressLocality),
      regionText(textOf(a.addressRegion), textOf(a.addressCountry)),
    ]
      .filter((part): part is string => Boolean(part))
      .join(', ') || undefined;
  }

  const geo = Array.isArray(obj.geo) ? obj.geo[0] : obj.geo;
  const g = geo && typeof geo === 'object' ? (geo as Record<string, unknown>) : undefined;

  return {
    venueName: textOf(obj.name),
    address,
    lat: g ? numberOf(g.latitude) : undefined,
    lng: g ? numberOf(g.longitude) : undefined,
  };
}

/**
 * A stable id from the event's own URL path — AllEvents paths carry the city,
 * the title slug and the numeric id — or a hash of the fallback when a listing
 * arrives with no link of its own.
 */
export function alleventsEventId(url: string | undefined, fallback: string): string {
  if (url) {
    try {
      const path = new URL(url).pathname.replace(/\/+$/, '');
      if (path && path !== '/') return `allevents:${path}`;
    } catch {
      // Not a URL after all; fall through to the hash.
    }
  }
  return `allevents:${crypto.createHash('sha1').update(fallback).digest('hex').slice(0, 16)}`;
}

function eventFromNode(node: Record<string, unknown>, pageUrl: string): RawEvent | null {
  const title = textOf(node.name);
  const startDate = typeof node.startDate === 'string' ? node.startDate : undefined;
  const when = startDate ? parseWhen(startDate) : null;
  if (!title || !when) return null;

  const url = textOf(node.url);
  const place = placeOf(node.location);
  const mode = textOf(node.eventAttendanceMode) ?? '';

  return {
    sourceId: alleventsEventId(url, `${pageUrl}|${title}|${when.startTime}`),
    title,
    description: textOf(node.description) ?? '',
    startTime: when.startTime,
    endTime: typeof node.endDate === 'string' ? parseEnd(node.endDate) : undefined,
    dateOnly: when.dateOnly,
    venueName: place.venueName,
    address: place.address,
    lat: place.lat,
    lng: place.lng,
    url: url ?? pageUrl,
    imageUrl: textOf(node.image),
    category: 'Community',
    isOnline: /OnlineEventAttendanceMode/i.test(mode),
  };
}

/**
 * Read the city page's ItemList into RawEvents. Pure, so the parser can be
 * tested without the network; a page with no list (or broken JSON-LD) is
 * simply empty.
 */
export function parseAlleventsPage(html: string, pageUrl: string): RawEvent[] {
  const parsed: unknown[] = [];
  for (const block of html.matchAll(LD_JSON)) {
    const text = block[1].trim().replace(/;\s*$/, '');
    if (!text) continue;
    try {
      parsed.push(JSON.parse(text));
    } catch {
      // Ad-blocked or truncated scripts are common; ignore just this block.
    }
  }

  const lists: Record<string, unknown>[] = [];
  for (const doc of parsed) collectItemLists(doc, lists);

  const events: RawEvent[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    const entries = Array.isArray(list.itemListElement) ? list.itemListElement : [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const item = (entry as Record<string, unknown>).item ?? entry;
      if (!item || typeof item !== 'object') continue;
      const event = eventFromNode(item as Record<string, unknown>, pageUrl);
      if (event && !seen.has(event.sourceId)) {
        seen.add(event.sourceId);
        events.push(event);
      }
    }
  }
  return events;
}

async function fetchPage(slug: string, page: number): Promise<RawEvent[]> {
  const key = `${slug}:${page}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.events;

  const url = alleventsPageUrl(slug, page);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: BROWSER_HEADERS, redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const events = parseAlleventsPage(await readCappedText(res, MAX_PAGE_BYTES), url);
    cache.set(key, { at: Date.now(), events });
    return events;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether a city-page row belongs anywhere near the area being searched.
 *
 * AllEvents gives coordinates for nearly every listing, so those decide it:
 * a generous 1.5x the area radius keeps a neighbouring town while dropping
 * the other end of the state. A listing without coordinates is judged on the
 * words in its address and venue instead.
 */
export function nearAlleventsArea(ev: RawEvent, loc: Location, localities?: Set<string>): boolean {
  if (ev.lat != null && ev.lng != null && Number.isFinite(ev.lat) && Number.isFinite(ev.lng)) {
    const radiusKm = (Number.isFinite(loc.radiusKm) && loc.radiusKm > 0 ? loc.radiusKm : 50) * AREA_SLACK;
    return haversineKm(loc.lat, loc.lng, ev.lat, ev.lng) <= radiusKm;
  }

  const words = localities ?? localitiesFrom([loc.city].filter(Boolean), []);
  if (words.size === 0) return true;
  const text = `${ev.venueName ?? ''} ${ev.address ?? ''}`.toLowerCase();
  for (const word of text.replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
    if (word.length > 2 && words.has(word)) return true;
  }
  return false;
}

export const allevents: EventSourceAdapter = {
  name: 'allevents',
  label: 'AllEvents.in (unofficial)',
  unofficial: true,
  description: 'Upcoming public events from AllEvents city pages.',

  async fetchEvents(loc: Location, _settings: Settings): Promise<RawEvent[]> {
    const slug = alleventsSlug(loc.city);
    if (!slug) {
      throw new MissingConfigError('Set a city for the area so AllEvents knows which page to read.');
    }

    // Drawn from the area's own name, so the fallback filter follows whatever
    // the user configured rather than a baked-in list.
    const localities = localitiesFrom([loc.city].filter(Boolean), []);

    const events: RawEvent[] = [];
    const seen = new Set<string>();

    const add = (batch: RawEvent[]): void => {
      for (const raw of batch) {
        if (seen.has(raw.sourceId)) continue;
        seen.add(raw.sourceId);
        if (!nearAlleventsArea(raw, loc, localities)) continue;
        if (events.length >= ALLEVENTS_MAX_EVENTS) continue;
        events.push(raw);
      }
    };

    const failures: string[] = [];
    let attempted = 0;
    let failed = 0;
    // Unknown until page one answers. A failed page one still leaves the later
    // ones worth a try, so the loop starts out willing to read all of them.
    let pages = ALLEVENTS_MAX_PAGES;

    for (let page = 1; page <= pages; page++) {
      if (page > 1) await sleep(PAGE_SPACING_MS);
      attempted++;
      const seenBefore = seen.size;

      let batch: RawEvent[];
      try {
        batch = await fetchPage(slug, page);
      } catch (err) {
        // One page failing costs only its own rows. Only when every page
        // failed is the source itself broken.
        failed++;
        failures.push(`page ${page}: ${(err as Error).message}`);
        continue;
      }

      if (page === 1) pages = alleventsPageCount(batch.length);
      add(batch);
      if (events.length >= ALLEVENTS_MAX_EVENTS) break;
      // The site currently repeats page one whatever the query says. A page
      // that adds no new ids is that repeat, so stop rather than ask again.
      if (page > 1 && seen.size === seenBefore) break;
    }

    if (attempted > 0 && failed === attempted) {
      throw new Error(`Every AllEvents page failed — ${failures[0] ?? 'no page answered'}`);
    }

    // Bathurst and other towns AllEvents does not cover answer with a generic
    // search page and no ItemList. Borrow the nearest metro's first page once,
    // then let the existing area filter throw away anything too far away —
    // Kandos, for instance, keeps none of Sydney's events.
    if (events.length === 0) {
      const metro = nearestAlleventsMetro(loc.lat, loc.lng);
      if (metro && metro.slug !== slug) {
        try {
          add(await fetchPage(metro.slug, 1));
        } catch {
          // A fallback that does not answer is still a clean empty result:
          // the area's own page did answer, it simply had nothing.
        }
      }
    }
    return events;
  },
};
