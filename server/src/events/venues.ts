import { isCountry, isPostcode, isRegion } from './regions.js';

/** Words that only ever appear as part of a longer region name. */
const REGION_WORDS = new Set(['new', 'south', 'north', 'east', 'west', 'wales', 'territory', 'capital', 'island', 'columbia']);

/**
 * One venue, one name.
 *
 * Sources name the same place every way they can think of. Mount Panorama
 * arrived as seven venues — "Mount Panorama", "Mount Panorama Circuit",
 * "Mount Panorama Bathurst", "Mount Panorama Motor Racing Circuit", "Mount
 * Panorama Racing Circuit, Bathurst, NSW, Australia", "Panorama Bathurst" and
 * "Mount Panorama, Bathurst" — which is seven headings in the by-place sort,
 * seven rows on the map, and seven chances for a dedupe to miss.
 *
 * Coordinates cannot settle it: those seven carried positions up to 3 km
 * apart, well past any sane radius, because each was geocoded from its own
 * spelling. So the names are matched against each other instead.
 */

/**
 * Words that describe what a venue is rather than which one it is. Dropping
 * them lets "Mount Panorama" meet "Mount Panorama Motor Racing Circuit".
 *
 * Deliberately short. "Showground", "Park", "Hotel" and "Centre" are NOT here:
 * Bathurst Showground is not Bathurst, and folding those would merge places
 * that only share a town.
 */
const GENERIC = new Set(['circuit', 'racing', 'motor', 'club', 'inc', 'ltd', 'pty', 'co']);

/**
 * Leading words that sources drop at will — "Mount Panorama" is written
 * "Panorama Bathurst" by at least one of them.
 */
const NOISE = new Set(['the', 'mount', 'mt', 'st', 'saint']);

/** Trailing scraps: "s/s", a bracketed aside, an acronym after a dash. */
function trimTail(name: string): string {
  return name
    .replace(/\s+-\s+[A-Z]{2,8}\s*$/, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+s\/s\s*$/i, '')
    .trim();
}

/**
 * The comparable core of a venue name: its distinguishing words, sorted.
 *
 * Only the part before the first comma is read. A name like "Mount Panorama
 * Racing Circuit, Bathurst, NSW, Australia" is a venue with an address glued
 * on, and the address is what makes it look unique.
 */
export function venueKey(name: string): string[] {
  return trimTail(name.split(',')[0])
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !GENERIC.has(w) && !NOISE.has(w))
    .sort();
}

/**
 * Whether `a` is the same place as `b`, said with fewer words.
 *
 * True when every word of `a` appears in `b` and the words `b` adds are all
 * town names. That last condition is the whole safety of this: "Mount
 * Panorama" and "Mount Panorama Bathurst" differ only by a town, so they
 * merge, while "Rydges Mount Panorama" adds "rydges" — a hotel across the
 * valley from the circuit, and a place in its own right — so it does not.
 */
function absorbs(a: string[], b: string[], localities: Set<string>): boolean {
  if (a.length === 0 || a.length > b.length) return false;
  if (!a.every((w) => b.includes(w))) return false;
  const extra = b.filter((w) => !a.includes(w));
  return extra.length > 0 && extra.every((w) => localities.has(w));
}

/**
 * Map every venue spelling to the one spelling that will be used for it.
 *
 * Clusters are merged transitively, so "Panorama Bathurst" reaching "Mount
 * Panorama" pulls in everything else already on it. The spelling that wins is
 * the most frequently used one — that is the name already recognisable — and
 * a tie goes to the shorter, since what separates two equally common
 * spellings is almost always something stapled to the end of one of them
 * ("Orange Showground" against "Orange Showground s/s").
 */
export function unifyVenueNames(
  venues: { name: string; count: number }[],
  localities: Iterable<string>
): Map<string, string> {
  const localitySet = new Set([...localities].map((l) => l.toLowerCase()));
  const named = venues
    .filter((v) => v.name.trim())
    .map((v) => ({ ...v, key: venueKey(v.name) }))
    .filter((v) => v.key.length > 0);
  if (named.length < 2) return new Map();

  const n = named.length;
  const keys = named.map((v) => v.key);
  const keyStrings = keys.map((k) => k.join(' '));

  // Sorted unique words for each key. Absorbs() only cares whether a word
  // value is present, plus array length; candidates can be indexed by this.
  const uniqueValues: string[][] = [];
  const signatures: string[] = [];
  for (const key of keys) {
    const values: string[] = [];
    for (const word of key) {
      if (values.length === 0 || values[values.length - 1] !== word) values.push(word);
    }
    uniqueValues.push(values);
    signatures.push(values.join(' '));
  }

  // Candidate pairs only: exact-key groups, and keys that absorb another by
  // dropping only locality words. Keeping these in order lets the union pass
  // below reproduce the original pair order exactly.
  const adjacency: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const addPair = (i: number, j: number): void => {
    if (i === j || named[i].name === named[j].name) return;
    adjacency[i].add(j);
    adjacency[j].add(i);
  };

  const byExact = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const list = byExact.get(keyStrings[i]);
    if (list) list.push(i);
    else byExact.set(keyStrings[i], [i]);
  }
  for (const list of byExact.values()) {
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) addPair(list[a], list[b]);
    }
  }

  const bySignature = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const sig = signatures[i];
    const list = bySignature.get(sig);
    if (list) list.push(i);
    else bySignature.set(sig, [i]);
  }

  for (let b = 0; b < n; b++) {
    const bKey = keys[b];
    if (bKey.length === 0) continue;
    const values = uniqueValues[b];
    const localityValues = values.filter((w) => localitySet.has(w));
    if (localityValues.length === 0) continue;

    const consider = (a: number): void => {
      if (a === b || named[a].name === named[b].name) return;
      if (absorbs(keys[a], bKey, localitySet)) addPair(a, b);
    };

    if (localityValues.length <= 16) {
      const total = 1 << localityValues.length;
      for (let mask = 1; mask < total; mask++) {
        const removed = new Set<string>();
        for (let bit = 0; bit < localityValues.length; bit++) {
          if (mask & (1 << bit)) removed.add(localityValues[bit]);
        }
        const sig = values.filter((w) => !removed.has(w)).join(' ');
        const candidates = bySignature.get(sig);
        if (candidates) for (const a of candidates) consider(a);
      }
    } else {
      // Pathological key full of town names: fall back to checking every
      // shorter-or-equal name rather than enumerating 2^k subsets.
      for (let a = 0; a < n; a++) if (keys[a].length <= bKey.length) consider(a);
    }
  }

  const ordered = adjacency.map((set) => [...set].sort((a, b) => a - b));
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    while (parent[x] !== root) {
      const next = parent[x];
      parent[x] = root;
      x = next;
    }
    return root;
  };

  // The localities a cluster has picked up so far. Clustering is transitive —
  // "Showground" bridges "Bathurst Showground" and "Orange Showground" unless
  // this is tracked — so a cluster that has already claimed a locality may
  // only absorb names naming that same locality or none at all.
  const clusterLocalities: Set<string>[] = keys.map(
    (key) => new Set(key.filter((w) => localitySet.has(w)))
  );

  const overlaps = (a: Set<string>, b: Set<string>): boolean => {
    if (a.size === 0 || b.size === 0) return true;
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    for (const word of small) if (large.has(word)) return true;
    return false;
  };

  for (let i = 0; i < n; i++) {
    for (const j of ordered[i]) {
      const ri = find(i);
      const rj = find(j);
      if (ri === rj) continue;
      const li = clusterLocalities[ri];
      const lj = clusterLocalities[rj];
      // Both clusters already name a locality, and not the same one: two
      // different towns' venues, not one venue two ways.
      if (!overlaps(li, lj)) continue;
      if (li.size < lj.size) {
        parent[ri] = rj;
        for (const word of li) lj.add(word);
      } else {
        parent[rj] = ri;
        for (const word of lj) li.add(word);
      }
    }
  }

  const byCluster = new Map<number, typeof named>();
  for (let i = 0; i < n; i++) {
    const id = find(i);
    const list = byCluster.get(id);
    if (list) list.push(named[i]);
    else byCluster.set(id, [named[i]]);
  }

  const out = new Map<string, string>();
  for (const list of byCluster.values()) {
    if (list.length < 2) continue;
    const winner = list.slice().sort(
      (x, y) => y.count - x.count || x.name.length - y.name.length || x.name.localeCompare(y.name)
    )[0];
    for (const v of list) if (v.name !== winner.name) out.set(v.name, winner.name);
  }
  return out;
}

/**
 * Town names to treat as "same place, said with the town attached".
 *
 * Drawn from the areas being searched rather than a list baked in here, so it
 * follows the user's settings — plus the localities the addresses themselves
 * name, which is how suburbs like Kelso get counted without being configured.
 */
export function localitiesFrom(areaNames: string[], addresses: string[]): Set<string> {
  const out = new Set<string>();
  const add = (text: string): void => {
    // Region abbreviations ride along on area names ("Penrith NSW"), and the
    // long forms arrive split across words ("New South Wales"), so both the
    // whole component and each word are checked.
    if (isRegion(text) || isCountry(text)) return;
    for (const word of text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/)) {
      if (word.length > 2 && !isRegion(word) && !isCountry(word) && !REGION_WORDS.has(word)) out.add(word);
    }
  };
  for (const name of areaNames) add(name);

  // A component that shows up late in several addresses is a town, not a
  // street: streets lead an address, towns follow one. Collapse repeated
  // addresses first — sources repeat the same venue address many times — and
  // weight their parts by how often the address occurred.
  const frequencies = new Map<string, number>();
  for (const address of addresses) frequencies.set(address, (frequencies.get(address) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const [address, frequency] of frequencies) {
    const parts = address.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts.slice(1)) {
      if (/\d/.test(part) || part.split(/\s+/).length > 3) continue;
      if (isRegion(part) || isCountry(part) || isPostcode(part)) continue;
      const key = part.toLowerCase();
      seen.set(key, (seen.get(key) ?? 0) + frequency);
    }
  }
  for (const [part, count] of seen) if (count >= 3) add(part);
  return out;
}

/**
 * Known short names and misspellings mapped to the canonical venue.
 *
 * Small and deliberately so: `unifyVenueNames` already folds most spelling
 * differences by shared words, but an acronym like "SMSP" shares no words
 * with "Sydney Motorsport Park", and a typo like "Mt Panarama" shares no
 * word with "Mount Panorama" either — both need a name told to them directly.
 */
const VENUE_ALIASES: [RegExp, string][] = [
  [/\bsmsp\b/i, 'Sydney Motorsport Park'],
  [/\bmt\.?\s*pan[ao]rama\b/i, 'Mount Panorama'],
  [/\bmount\s*pan[ao]rama\b/i, 'Mount Panorama'],
];

/**
 * The canonical venue for a known alias, checked against the venue name
 * itself and, when the venue is empty, against the title — a source that
 * drops the venue still usually names it in the title ("SMSP Open Pit Lane").
 */
export function resolveVenueAlias(venueName: string, title: string): string {
  const text = venueName.trim() || title;
  for (const [pattern, canonical] of VENUE_ALIASES) if (pattern.test(text)) return canonical;
  return venueName;
}
