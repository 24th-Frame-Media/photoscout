import { haversineKm } from './shared/geo.js';
import { localDay } from './day.js';
import crypto from 'node:crypto';

export interface DedupeInput {
  id: number;
  title: string;
  startTime: string;
  endTime?: string | null;
  lat: number | null;
  lng: number | null;
  /** For the second pass: the same place, however each listing spelled it. */
  venueName?: string | null;
  /** A day with no time is never matched on its start: every one is midnight. */
  dateOnly?: number | boolean | null;
  /** The listing's own link. Two rows from one URL are the same event. */
  url?: string | null;
  /** Street line, for two geocodes of one address that land apart. */
  address?: string | null;
}

const STOPWORDS = new Set(['the', 'a', 'an', 'at', 'of', 'in', 'on', 'and', '&', 'with', 'presents', 'live', 'tour', 'show']);

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b20\d\d\b/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w))
    .join(' ');
}

function splitTitleSegments(title: string): string[] {
  return title.split(/\s*\|\s*|\s+[-–—]\s+/);
}

/** The prefix of a pipelined title before the first ' | ' or ' - ', normalized. */
export function coreTitle(title: string): string {
  const parts = splitTitleSegments(title);
  return normalizeTitle(parts[0].trim());
}

export function extractVenueFromTitle(title: string): string | null {
  const parts = splitTitleSegments(title);
  if (parts.length >= 2) {
    const trailing = parts[parts.length - 1].trim();
    if (trailing.length > 0) return trailing;
  }
  return null;
}

/** The part of a pipelined title after the LAST ' | ', cleaned as a venue name. */
function titleVenue(title: string): string {
  const parts = title.split(' | ');
  if (parts.length < 2) return '';
  return parts[parts.length - 1].trim();
}

/** Words that say what kind of listing it is, not which event. */
const GENERIC_WORDS = new Set([
  'concert', 'support', 'supported', 'featuring', 'feat', 'special', 'guest', 'guests', 'night', 'event',
  'music', 'gig', 'ticket', 'edition', 'annual', 'free', 'entry', 'pres', 'presented', 'plus', 'for',
  'day', 'from', 'by', 'to', 'our', 'your', 'all', 'new',
]);
/** Words in a venue's name that every venue of its kind shares. */
const GENERIC_VENUE_WORDS = new Set([
  'hotel', 'pub', 'irish', 'club', 'bar', 'inn', 'tavern', 'park', 'hall', 'centre', 'center', 'theatre',
  'theater', 'street', 'road', 'showground', 'oval', 'reserve', 'rsl', 'bowling', 'leagues', 'sports',
]);

/** "Duggans" and "Duggan" are one word. */
const stem = (w: string): string => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

function sameUrl(a: Prepared, b: Prepared): boolean {
  return a.urlKey !== null && a.urlKey === b.urlKey;
}

/** The street line of an address, lowercased: "70 Keppel Street" from "70 Keppel Street, Bathurst". */
function streetLine(address: string | null | undefined): string {
  return (address ?? '').split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * The pieces of one event every pass asks for, worked out once.
 * Titles, venues and date spans are read by several nested loops; normalizing
 * them per pair made the passes O(pairs * text) instead of O(events + pairs).
 */
interface Prepared {
  id: number;
  startTime: string;
  lat: number | null;
  lng: number | null;
  venueName?: string | null;
  dateOnly?: number | boolean | null;
  normTitle: string;
  core: string;
  urlKey: string | null;
  /** words(title) */
  titleWords: Set<string>;
  /** words(venueName), for samePlaceWithin's effective venue */
  rawVenueWords: Set<string>;
  /** words(venueName) minus generic venue words, as both list and set */
  rawVenueFiltered: string[];
  rawVenueFilteredSet: Set<string>;
  /** words(venueName || titleVenue(title)) minus generic venue words */
  effectiveVenueWords: string[];
  effectiveVenueSet: Set<string>;
  street: string;
  startDay: string;
  endDay: string;
  /** Index of this event's initial dedupe group, ordered lexicographically by group id. */
  groupIdx: number;
}

function wordsFromNorm(norm: string): Set<string> {
  return new Set(
    norm
      .split(' ')
      .map(stem)
      .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC_WORDS.has(w))
  );
}

interface TitleFields {
  norm: string;
  core: string;
  words: Set<string>;
}

interface VenueFields {
  rawWords: Set<string>;
  filteredWords: string[];
  filteredSet: Set<string>;
}

interface PrepareCache {
  days: Map<string, string>;
  norms: Map<string, string>;
  titles: Map<string, TitleFields>;
  venues: Map<string, VenueFields>;
  titleVenues: Map<string, string>;
  streets: Map<string, string>;
}

function cachedNorm(ctx: PrepareCache, text: string): string {
  let norm = ctx.norms.get(text);
  if (norm === undefined) {
    norm = normalizeTitle(text);
    ctx.norms.set(text, norm);
  }
  return norm;
}

function cachedTitleFields(ctx: PrepareCache, title: string): TitleFields {
  let fields = ctx.titles.get(title);
  if (fields === undefined) {
    const norm = cachedNorm(ctx, title);
    const parts = splitTitleSegments(title);
    // With no separator the whole title is its own core; normalizing the
    // prefix again would just repeat norm.
    const core = parts.length === 1 ? norm : cachedNorm(ctx, parts[0].trim());
    fields = { norm, core, words: wordsFromNorm(norm) };
    ctx.titles.set(title, fields);
  }
  return fields;
}

function cachedVenueFields(ctx: PrepareCache, text: string | null | undefined): VenueFields {
  const key = text ?? '';
  let fields = ctx.venues.get(key);
  if (fields === undefined) {
    const rawWords = wordsFromNorm(cachedNorm(ctx, key));
    const filteredWords = [...rawWords].filter((w) => !GENERIC_VENUE_WORDS.has(w));
    fields = { rawWords, filteredWords, filteredSet: new Set(filteredWords) };
    ctx.venues.set(key, fields);
  }
  return fields;
}

function cachedDay(ctx: PrepareCache, iso: string): string {
  let day = ctx.days.get(iso);
  if (day === undefined) {
    day = localDay(iso);
    ctx.days.set(iso, day);
  }
  return day;
}

function cachedTitleVenue(ctx: PrepareCache, title: string): string {
  let venue = ctx.titleVenues.get(title);
  if (venue === undefined) {
    venue = titleVenue(title);
    ctx.titleVenues.set(title, venue);
  }
  return venue;
}

function cachedStreet(ctx: PrepareCache, address: string | null | undefined): string {
  const key = address ?? '';
  let street = ctx.streets.get(key);
  if (street === undefined) {
    street = streetLine(key);
    ctx.streets.set(key, street);
  }
  return street;
}

function prepare(ev: DedupeInput, ctx: PrepareCache): Prepared {
  const startDay = cachedDay(ctx, ev.startTime);
  let endDay = ev.endTime ? cachedDay(ctx, ev.endTime) : startDay;
  if (endDay < startDay) endDay = startDay;
  const titleFields = cachedTitleFields(ctx, ev.title);
  const rawVenue = cachedVenueFields(ctx, ev.venueName);
  // samePlaceWithin treats an empty venueName as absent and falls back to the
  // venue in a pipelined title.
  const effectiveVenue = ev.venueName
    ? rawVenue
    : cachedVenueFields(ctx, cachedTitleVenue(ctx, ev.title));
  return {
    id: ev.id,
    startTime: ev.startTime,
    lat: ev.lat,
    lng: ev.lng,
    venueName: ev.venueName,
    dateOnly: ev.dateOnly,
    normTitle: titleFields.norm,
    core: titleFields.core,
    urlKey: ev.url ? ev.url : null,
    titleWords: titleFields.words,
    rawVenueWords: rawVenue.rawWords,
    rawVenueFiltered: rawVenue.filteredWords,
    rawVenueFilteredSet: rawVenue.filteredSet,
    effectiveVenueWords: effectiveVenue.filteredWords,
    effectiveVenueSet: effectiveVenue.filteredSet,
    street: cachedStreet(ctx, ev.address),
    startDay,
    endDay,
    groupIdx: 0,
  };
}

function shareRawVenue(a: Prepared, b: Prepared): boolean {
  return a.rawVenueFiltered.some((w) => b.rawVenueFilteredSet.has(w));
}

function shareEffectiveVenue(a: Prepared, b: Prepared): boolean {
  return a.effectiveVenueWords.some((w) => b.effectiveVenueSet.has(w));
}

/**
 * samePlace at a chosen radius. The primary pass keys on the exact same title
 * and day, so two geocodes of one address that land 900 m apart (Bathurst's
 * 70 Keppel Street does) are safe to join; two different titles still need the
 * tighter radius below.
 */
function samePlaceWithin(a: Prepared, b: Prepared, km: number): boolean {
  if (a.lat != null && a.lng != null && b.lat != null && b.lng != null) {
    const dist = haversineKm(a.lat, a.lng, b.lat, b.lng);
    if (dist <= km) return true;
    return dist <= 5.0 && shareEffectiveVenue(a, b);
  }
  return shareEffectiveVenue(a, b);
}

function samePlace(a: Prepared, b: Prepared): boolean {
  return samePlaceWithin(a, b, 0.6);
}

function sameArea(a: Prepared, b: Prepared): boolean {
  if (samePlace(a, b)) return true;
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return false;
  return haversineKm(a.lat, a.lng, b.lat, b.lng) <= AREA_MERGE_KM;
}

/**
 * Whether two titles name the same event, the venue's own words set aside.
 *
 * Three conditions, each earned on the live data:
 *
 *   - at least two distinctive words in common ("kavisha", "mazzella");
 *   - one title adds at most one word the other lacks. Two New Year's Eve
 *     cruises from the same wharf at the same time share "sydney fireworks
 *     cruise", but one is MV Bubbles and the other Whale Dreamer — each has
 *     words the other does not, and they are two boats;
 *   - no clash of numbers. "8:30AM Shotgun Start" and "1:00PM Shotgun Start"
 *     are the same words about two different sessions.
 */
function titlesMatch(a: Prepared, b: Prepared): boolean {
  const va = a.rawVenueWords;
  const vb = b.rawVenueWords;
  const ta = a.titleWords;
  const tb = b.titleWords;

  let shared = 0;
  let onlyA = 0;
  let onlyB = 0;
  let numberedA = false;
  let numberedB = false;

  for (const w of ta) {
    if (va.has(w) || vb.has(w)) continue;
    if (tb.has(w)) {
      shared++;
    } else {
      onlyA++;
      if (/\d/.test(w)) numberedA = true;
    }
  }
  if (shared < 2) return false;

  for (const w of tb) {
    if (va.has(w) || vb.has(w)) continue;
    if (!ta.has(w)) {
      onlyB++;
      if (/\d/.test(w)) numberedB = true;
    }
  }
  if (Math.min(onlyA, onlyB) > 1) return false;
  return !(numberedA && numberedB);
}

/** Both events are unplaced: no coordinates and no venue name. */
function unplaced(ev: Prepared): boolean {
  return ev.lat == null && !ev.venueName;
}

/**
 * How far apart two landmarks in the same town can be and still be "the same
 * area" — wider than samePlace's own radius, which is tuned for two
 * geocoders placing one address slightly differently, not for two different
 * venues that happen to host the same market.
 */
const AREA_MERGE_KM = 8;

/**
 * The same event under two titles.
 *
 * "Kavisha Mazzella live at Jack Duggans" and "Kavisha Mazzella in concert
 * with Support The Skinks", both 7:30pm on the 16th at one pub, were two cards:
 * the first pass needs the titles to match exactly. So a second: the same start
 * to the minute, the same place — within 300 m, or a venue name in common —
 * and at least two distinctive words in both titles once the venue's own are
 * set aside. The exact minute is what makes the rest safe; a day with no time
 * is midnight for every listing, and is never matched this way.
 */
function mergeAcrossTitles(events: Prepared[], result: Map<number, string>, groupIds: string[]): void {
  // Group ids are sorted lexicographically, so taking the smaller index makes
  // the lexicographically smallest group id the root, matching the old
  // Map<string, string> union.
  const parent = new Int32Array(groupIds.length);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  let merged = false;
  const find = (g: number): number => {
    let root = g;
    while (parent[root] !== root) root = parent[root];
    while (parent[g] !== g) {
      const next = parent[g];
      parent[g] = root;
      g = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    merged = true;
    // The smaller group id wins, so the same events always end up with the same group.
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  // 1. Overlapping date-span matching for multi-day events with matching normalized title at the same venue.
  // Note: dateOnly does not block merging when normalized title and venue match on overlapping dates.
  // This also subsumes the old mergeAcrossSpans pass: it checks the same
  // normalized title, overlapping spans and same-place-within-1.5km rule
  // (plus its unconditional same-URL rule), for every non-empty title.
  const byNormTitle = new Map<string, Prepared[]>();
  for (const ev of events) {
    if (!ev.normTitle) continue;
    const list = byNormTitle.get(ev.normTitle);
    if (list) list.push(ev);
    else byNormTitle.set(ev.normTitle, [ev]);
  }
  for (const list of byNormTitle.values()) {
    if (list.length < 2) continue;
    // A shared URL joins the events outright, even when their dates do not
    // overlap. Do those in linear time, then check only non-URL pairs whose
    // date spans actually overlap.
    const byUrl = new Map<string, Prepared[]>();
    for (const ev of list) {
      if (!ev.urlKey) continue;
      const sameUrlList = byUrl.get(ev.urlKey);
      if (sameUrlList) sameUrlList.push(ev);
      else byUrl.set(ev.urlKey, [ev]);
    }
    for (const sameUrlList of byUrl.values()) {
      if (sameUrlList.length < 2) continue;
      const first = sameUrlList[0].groupIdx;
      for (let i = 1; i < sameUrlList.length; i++) {
        union(first, sameUrlList[i].groupIdx);
      }
    }

    // Sweep events sorted by start day; keep only spans still open at the
    // current event's start. A span covers a contiguous local-day range, so
    // this considers exactly the pairs whose spans overlap.
    const byStart = [...list].sort((a, b) => (a.startDay < b.startDay ? -1 : a.startDay > b.startDay ? 1 : 0));
    const active: Prepared[] = [];
    for (const b of byStart) {
      let keep = 0;
      for (let i = 0; i < active.length; i++) {
        if (active[i].endDay >= b.startDay) active[keep++] = active[i];
      }
      active.length = keep;
      const gb = b.groupIdx;
      for (let i = 0; i < active.length; i++) {
        const a = active[i];
        const ga = a.groupIdx;
        if (find(ga) === find(gb)) continue;
        if (sameUrl(a, b)) continue; // already joined above
        if (samePlaceWithin(a, b, 1.5)) union(ga, gb);
      }
      active.push(b);
    }
  }

  // 2. Sub-event / pipelined title merging:
  // Check events on the same day or overlapping date span at the same venue where
  // one title has the other as its prefix before ` | ` or ` - `
  // (e.g. `Challenge Bathurst` and `Challenge Bathurst | Regularity Event | Mount Panorama`).
  // Note: dateOnly does not block merging when core title and venue match on overlapping dates.
  const byCoreTitle = new Map<string, Prepared[]>();
  for (const ev of events) {
    if (!ev.core) continue;
    const list = byCoreTitle.get(ev.core);
    if (list) list.push(ev);
    else byCoreTitle.set(ev.core, [ev]);
  }
  for (const [core, list] of byCoreTitle) {
    if (list.length < 2) continue;
    // Within one core-title group, isPrefixTitleMatch is true exactly between
    // a plain title (whole normalized title equals the core) and a pipelined
    // one (it has extra words after the core). Same-kind pairs never match.
    const plain: Prepared[] = [];
    const pipelined: Prepared[] = [];
    for (const ev of list) {
      if (ev.normTitle === core) plain.push(ev);
      else pipelined.push(ev);
    }
    if (plain.length === 0 || pipelined.length === 0) continue;
    for (const a of plain) {
      const ga = a.groupIdx;
      for (const b of pipelined) {
        const gb = b.groupIdx;
        if (find(ga) === find(gb)) continue;
        if (samePlace(a, b) && a.startDay <= b.endDay && b.startDay <= a.endDay) {
          union(ga, gb);
        }
      }
    }
  }

  const byStart = new Map<string, Prepared[]>();
  for (const ev of events) {
    if (ev.dateOnly) continue;
    const list = byStart.get(ev.startTime);
    if (list) list.push(ev);
    else byStart.set(ev.startTime, [ev]);
  }
  for (const list of byStart.values()) {
    if (list.length < 2) continue;
    const postings = new Map<string, number[]>();
    const counts = new Int32Array(list.length);
    const touched: number[] = [];
    for (let bi = 0; bi < list.length; bi++) {
      const b = list[bi];
      eachWordPairCandidate(b, list, postings, counts, touched, (a) => {
        const ga = a.groupIdx;
        const gb = b.groupIdx;
        if (find(ga) === find(gb)) return;
        if (samePlace(a, b) && titlesMatch(a, b)) union(ga, gb);
      });
      addToPostings(b, bi, postings);
    }
  }

  const byDay = new Map<string, Prepared[]>();
  for (const ev of events) {
    const day = ev.startDay;
    const list = byDay.get(day);
    if (list) list.push(ev);
    else byDay.set(day, [ev]);
  }
  // Two listings for the same market from two sites rarely agree on a start
  // time — one says 8am, the other gives the whole day — so the exact-minute
  // pass above misses "BX THRIFT MARKETS" at Mount Panorama and "Gather BX
  // Thrift Market" at Bathurst Showground, the same stall day at two
  // landmarks in one town. Same day is enough once sameArea (wider than
  // samePlace) and titlesMatch (two shared distinctive words, at most one
  // word neither shares) both agree; a second, differently named market the
  // same day never clears titlesMatch on "market" alone.
  for (const list of byDay.values()) {
    // Same reason byStart skips them: a date-only listing's stored time is
    // midnight regardless of when the event actually runs, so "the same day"
    // is not a fact about it the way it is for a timed listing.
    const timed = list.filter((ev) => !ev.dateOnly);
    if (timed.length < 2) continue;
    const postings = new Map<string, number[]>();
    const counts = new Int32Array(timed.length);
    const touched: number[] = [];
    for (let bi = 0; bi < timed.length; bi++) {
      const b = timed[bi];
      eachWordPairCandidate(b, timed, postings, counts, touched, (a) => {
        const ga = a.groupIdx;
        const gb = b.groupIdx;
        if (find(ga) === find(gb)) return;
        if (sameArea(a, b) && titlesMatch(a, b)) union(ga, gb);
      });
      addToPostings(b, bi, postings);
    }
  }
  // A post that names an event but not where it is, nor when to the minute —
  // "SMSP OPEN PIT LANE 23 SEPTEMBER" on Instagram — joins the one listing
  // that day whose title matches. Only when there is exactly one: a post
  // saying "cars and coffee" matches every meet that Sunday, and joins none.
  for (const list of byDay.values()) {
    let placedPostings: Map<string, number[]> | null = null;
    let counts: Int32Array | null = null;
    let touched: number[] | null = null;
    for (const a of list) {
      if (!unplaced(a)) continue;
      if (!placedPostings) {
        placedPostings = new Map();
        counts = new Int32Array(list.length);
        touched = [];
        for (let bi = 0; bi < list.length; bi++) {
          const b = list[bi];
          if (unplaced(b)) continue;
          addToPostings(b, bi, placedPostings);
        }
      }
      const groups = new Set<number>();
      eachWordPairCandidate(a, list, placedPostings, counts!, touched!, (b) => {
        if (titlesMatch(a, b)) groups.add(find(b.groupIdx));
      });
      if (groups.size === 1) union(a.groupIdx, [...groups][0]);
    }
  }

  if (!merged) return;
  for (const ev of events) result.set(ev.id, groupIds[find(ev.groupIdx)]);
}

/** Add an event's title words to the word index used for candidate pairs. */
function addToPostings(ev: Prepared, index: number, postings: Map<string, number[]>): void {
  // titlesMatch needs two shared distinctive words, so a one-word title can
  // never form a matching pair.
  if (ev.titleWords.size < 2) return;
  for (const w of ev.titleWords) {
    const list = postings.get(w);
    if (list) list.push(index);
    else postings.set(w, [index]);
  }
}

/**
 * Call `cb` for each earlier/posted event sharing at least two raw title
 * words with `ev`. Two shared title words are a necessary condition for
 * titlesMatch (which only removes venue words and can drop the count, never
 * raise it).
 */
function eachWordPairCandidate(
  ev: Prepared,
  list: Prepared[],
  postings: Map<string, number[]>,
  counts: Int32Array,
  touched: number[],
  cb: (other: Prepared) => void,
): void {
  if (ev.titleWords.size < 2) return;
  touched.length = 0;
  for (const w of ev.titleWords) {
    const seen = postings.get(w);
    if (!seen) continue;
    for (let i = 0; i < seen.length; i++) {
      const index = seen[i];
      if (counts[index] === 0) touched.push(index);
      counts[index]++;
    }
  }
  for (let i = 0; i < touched.length; i++) {
    const index = touched[i];
    const count = counts[index];
    counts[index] = 0;
    if (count >= 2) cb(list[index]);
  }
}

/**
 * Assigns a dedupe group id to each event. Events match when their normalized
 * title and calendar date agree, and their venues are within 300m (events
 * missing coordinates match on title+date alone) — or, failing that, when they
 * start at the same minute at the same place under titles that share their
 * distinctive words. See mergeAcrossTitles.
 */
export function assignDedupeGroups(events: DedupeInput[]): Map<number, string> {
  const ctx: PrepareCache = {
    days: new Map(),
    norms: new Map(),
    titles: new Map(),
    venues: new Map(),
    titleVenues: new Map(),
    streets: new Map(),
  };
  const prepared = events.map((ev) => prepare(ev, ctx));
  const sorted = prepared.sort((a, b) => a.startTime.localeCompare(b.startTime) || a.id - b.id);
  const result = new Map<number, string>();
  const byKey = new Map<string, Prepared[][]>(); // key -> clusters

  for (const ev of sorted) {
    // The local day, not the UTC one: a 10am start here is the previous
    // evening in UTC, and a listing that gave only the date is stored at
    // local midnight — on the UTC day before. See day.ts.
    const key = `${ev.normTitle}|${ev.startDay}`;
    let clusters = byKey.get(key);
    if (!clusters) {
      clusters = [];
      byKey.set(key, clusters);
    }
    let placed = false;
    for (const cluster of clusters) {
      const compatible = cluster.every((other) => clusterCompatible(ev, other));
      if (compatible) {
        cluster.push(ev);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([ev]);
  }

  const groupIds: string[] = [];
  for (const [key, clusters] of byKey) {
    for (const cluster of clusters) {
      cluster.sort((a, b) => a.id - b.id);
    }
    clusters.sort((a, b) => {
      const minA = clusterMinId(a);
      const minB = clusterMinId(b);
      return minA - minB;
    });
    for (const cluster of clusters) {
      const minId = clusterMinId(cluster);
      const group = crypto.createHash('sha1').update(`${key}#${minId}`).digest('hex').slice(0, 16);
      groupIds.push(group);
      for (const ev of cluster) result.set(ev.id, group);
    }
  }
  groupIds.sort();
  const groupIndex = new Map<string, number>();
  for (let i = 0; i < groupIds.length; i++) groupIndex.set(groupIds[i], i);
  for (const ev of sorted) ev.groupIdx = groupIndex.get(result.get(ev.id)!)!;
  mergeAcrossTitles(sorted, result, groupIds);
  return result;
}

function clusterMinId(cluster: Prepared[]): number {
  let min = cluster[0].id;
  for (let i = 1; i < cluster.length; i++) {
    if (cluster[i].id < min) min = cluster[i].id;
  }
  return min;
}

function clusterCompatible(ev: Prepared, other: Prepared): boolean {
  if (sameUrl(ev, other)) return true;
  if (ev.lat == null || ev.lng == null || other.lat == null || other.lng == null) return true;
  const km = haversineKm(ev.lat, ev.lng, other.lat, other.lng);
  if (km <= 1.5) return true;
  if (km <= 5.0) {
    if (ev.street && ev.street === other.street) return true;
    return shareRawVenue(ev, other);
  }
  return false;
}
