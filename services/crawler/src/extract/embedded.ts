import { CrawledEvent } from '../types.js';
import { isWorthKeeping, parseEnd, parseWhen } from '../shared/when.js';
import { cleanDescription, cleanLine } from '../shared/text.js';
import { tidyFind } from '../tidy.js';
import { findKey } from './jsonld.js';

/**
 * Extracts event listings embedded inside modern SPA / CMS JSON script tags
 * (`__NEXT_DATA__`, `__NUXT_DATA__`, Squarespace, WordPress Tribe / Eventbrite
 * hydration payloads, or generic `<script type="application/json">`).
 *
 * Many modern ticketing, circuit, and council event portals ship zero JSON-LD
 * on initial SSR and instead hydrate React/Vue components from an inline JSON
 * blob. Walking those blobs yields structured dates, venues, coordinates, and
 * canonical URLs without running a headless browser.
 */

const JSON_SCRIPT_RE =
  /<script\b([^>]*\b(?:id\s*=\s*["'](?:__NEXT_DATA__|__NUXT_DATA__)["']|type\s*=\s*["']application\/json["'])[^>]*)>([\s\S]*?)<\/script>/gi;

const MAX_SCRIPT_BYTES = 1_500_000;
const MAX_NODES = 12_000;

function pickStr(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const rec = v as Record<string, unknown>;
      const nested = pickStr(rec, ['text', 'html', 'name', 'title', 'label', 'rendered', 'utc', 'local', 'iso']);
      if (nested) return nested;
    }
  }
  return undefined;
}

function pickNum(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function resolveUrl(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

function looksLikeEventRecord(obj: Record<string, unknown>): boolean {
  const title = pickStr(obj, ['title', 'name', 'eventName', 'event_name', 'headline']);
  const start = pickStr(obj, ['startDate', 'start_date', 'startTime', 'start_time', 'startsAt', 'starts_at', 'doorTime']);
  if (!title || !start) return false;
  // Guard against generic blog articles / news posts that carry `title` + `publishedAt`
  if (title.length < 3 || title.length > 220) return false;
  // Require at least one date-like digit in start
  if (!/\d{4}/.test(start)) return false;
  return true;
}

function extractLocation(obj: Record<string, unknown>): {
  venueName?: string;
  address?: string;
  lat?: number;
  lng?: number;
  isOnline?: boolean;
} {
  const onlineFlag = obj.isOnline === true || obj.is_online === true || obj.onlineEvent === true;
  const loc = obj.venue ?? obj.location ?? obj.place;
  if (typeof loc === 'string') {
    return { venueName: cleanLine(loc) || undefined, isOnline: onlineFlag };
  }
  if (!loc || typeof loc !== 'object' || Array.isArray(loc)) {
    const lat = pickNum(obj, ['lat', 'latitude']);
    const lng = pickNum(obj, ['lng', 'lon', 'longitude']);
    return {
      venueName: pickStr(obj, ['venueName', 'venue_name']),
      address: pickStr(obj, ['address', 'streetAddress']),
      lat,
      lng,
      isOnline: onlineFlag,
    };
  }
  const l = loc as Record<string, unknown>;
  const venueName = pickStr(l, ['name', 'title', 'venueName', 'venue_name']);
  let address = pickStr(l, ['address', 'fullAddress', 'formattedAddress']);
  if (!address && l.address && typeof l.address === 'object') {
    const a = l.address as Record<string, unknown>;
    const parts = [
      pickStr(a, ['streetAddress', 'address1', 'street']),
      pickStr(a, ['addressLocality', 'city', 'suburb']),
      pickStr(a, ['addressRegion', 'state', 'region']),
      pickStr(a, ['postalCode', 'postcode', 'zip']),
    ].filter(Boolean);
    if (parts.length > 0) address = parts.join(', ');
  }
  const geo = (l.geo && typeof l.geo === 'object' ? l.geo : l) as Record<string, unknown>;
  const lat = pickNum(geo, ['latitude', 'lat']);
  const lng = pickNum(geo, ['longitude', 'lng', 'lon']);
  return {
    venueName: venueName ? cleanLine(venueName) : undefined,
    address: address ? cleanLine(address) : undefined,
    lat: lat != null && Math.abs(lat) <= 90 ? lat : undefined,
    lng: lng != null && Math.abs(lng) <= 180 ? lng : undefined,
    isOnline: onlineFlag || /online|virtual/i.test(pickStr(l, ['type', '@type']) ?? ''),
  };
}

function collectEmbeddedCandidates(root: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const stack: unknown[] = [root];
  let visited = 0;

  while (stack.length > 0 && visited < MAX_NODES) {
    const cur = stack.pop();
    visited++;
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
      continue;
    }
    const obj = cur as Record<string, unknown>;
    if (looksLikeEventRecord(obj)) {
      out.push(obj);
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return out;
}

/** Parse embedded JSON state blobs in `html` for structured events. */
export function eventsFromEmbedded(html: string, pageUrl: string, foundAt = new Date()): CrawledEvent[] {
  const out: CrawledEvent[] = [];
  const seen = new Set<string>();

  for (const m of html.matchAll(JSON_SCRIPT_RE)) {
    const attrs = m[1] ?? '';
    if (/ld\+json/i.test(attrs)) continue;
    const raw = (m[2] ?? '').trim();
    if (!raw || raw.length > MAX_SCRIPT_BYTES) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    for (const node of collectEmbeddedCandidates(parsed)) {
      const title = cleanLine(pickStr(node, ['title', 'name', 'eventName', 'event_name', 'headline']) ?? '');
      const startRaw = pickStr(node, ['startDate', 'start_date', 'startTime', 'start_time', 'startsAt', 'starts_at', 'doorTime']);
      if (!title || !startRaw) continue;

      const when = parseWhen(startRaw);
      if (!when || !isWorthKeeping(when.startTime, foundAt)) continue;

      const endRaw = pickStr(node, ['endDate', 'end_date', 'endTime', 'end_time', 'endsAt', 'ends_at']);
      const endTime = endRaw ? parseEnd(endRaw) : undefined;
      const loc = extractLocation(node);
      const url = resolveUrl(pickStr(node, ['url', 'eventUrl', 'event_url', 'href', 'permalink', 'canonicalUrl']), pageUrl) ?? pageUrl;

      let imgRaw: string | undefined;
      if (typeof node.image === 'string') imgRaw = node.image;
      else if (node.image && typeof node.image === 'object' && !Array.isArray(node.image)) {
        imgRaw = pickStr(node.image as Record<string, unknown>, ['url', 'src', 'contentUrl']);
      } else {
        imgRaw = pickStr(node, ['imageUrl', 'image_url', 'coverImage', 'bannerUrl', 'thumbnailUrl']);
      }
      const imageUrl = resolveUrl(imgRaw, pageUrl);

      const descRaw = pickStr(node, ['description', 'summary', 'excerpt', 'shortDescription']);
      const description = descRaw ? cleanDescription(descRaw) : undefined;
      const priceText = pickStr(node, ['priceText', 'price_text', 'price', 'cost', 'ticketPrice']);

      const key = findKey(url, title, when.startTime);
      if (seen.has(key)) continue;
      seen.add(key);

      const tidied = tidyFind({
        sourceId: key,
        title,
        description,
        startTime: when.startTime,
        endTime,
        venueName: loc.venueName,
        address: loc.address,
        lat: loc.lat,
        lng: loc.lng,
        url,
        imageUrl,
        priceText,
        isOnline: loc.isOnline || undefined,
        dateOnly: when.dateOnly || undefined,
        foundOn: pageUrl,
        foundAt: foundAt.toISOString(),
      }, foundAt);
      if (tidied) out.push(tidied);
    }
  }

  return out;
}
