/**
 * Group raw OSM/Commons candidate rows into one marker per real-world place.
 *
 * The `candidates` table keeps one row per source element (a silo can be 13
 * separate ways, a lookout several stacked nodes). None of those rows are
 * deleted: this module groups them at read time and again when promoting, so
 * the map and the promoted spot show one consolidated entry.
 */
import { haversine } from './geo.js';

export interface CandidateRow {
  id: string;
  source: string;
  ref: string;
  name: string;
  lat: number;
  lng: number;
  tags: Record<string, unknown>;
  fetchedAt?: string;
  aiEnrichment?: unknown;
}

export interface CandidateGroup extends CandidateRow {
  ids: string[];
  refs: string[];
  sources: string[];
  count: number;
  kind: string;
  kinds: string[];
}

/** Tokens too common to identify a place; only rule 3 ignores them. */
const GENERIC_TOKENS = new Set([
  'lookout', 'viewpoint', 'view', 'walk', 'walking', 'track', 'trail',
  'park', 'reserve', 'area', 'site', 'point',
]);

/** Tag keys that can act as the group's display kind, in priority order. */
const KIND_KEYS = ['tourism', 'historic', 'natural', 'leisure', 'amenity', 'man_made', 'railway'] as const;

const SAME_NAME_M = 250;
const CONTAINED_NAME_M = 150;
const SHARED_TOKENS_M = 80;
const SAME_KIND_M = 80;
const EMPTY_NAME_M = 25;
const DISTINCT_NEAR_M = 15;
const MAX_GROUP_RADIUS_M = 300;

/** Lower-case alphanumeric word tokens; punctuation and case are ignored. */
export function nameTokens(name: string | null | undefined): string[] {
  return (name ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function tagString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The display kind of one row, matching the map's existing OSM `kind` tag. */
function rowKind(tags: Record<string, unknown>): string | undefined {
  const explicit = tagString(tags.kind);
  if (explicit) return explicit;
  for (const key of KIND_KEYS) {
    const value = tagString(tags[key]);
    if (value) return value;
  }
  return undefined;
}

/** Ordered containment: every token of `short` appears in `long` in order. */
function containsTokens(long: string[], short: string[]): boolean {
  if (short.length === 0 || short.length > long.length) return false;
  let j = 0;
  for (const token of long) {
    if (token === short[j]) j++;
    if (j === short.length) return true;
  }
  return false;
}

function sharedNonGenericCount(a: string[], b: string[]): number {
  const setA = new Set(a.filter((t) => !GENERIC_TOKENS.has(t)));
  let shared = 0;
  for (const token of new Set(b)) {
    if (setA.has(token)) shared++;
  }
  return shared;
}

function distinctTokens(a: string[], b: string[]): boolean {
  return a.join(' ') !== b.join(' ');
}

function titleCase(kind: string): string {
  return kind
    .replace(/[_-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

interface WorkingGroup {
  leader: CandidateRow;
  leaderTokens: string[];
  members: CandidateRow[];
  sumLat: number;
  sumLng: number;
}

/** Whether a leader and candidate pair pass any grouping rule. */
function rulesMatch(leader: CandidateRow, leaderTokens: string[], candidate: CandidateRow, candidateTokens: string[], distance: number): boolean {
  const leaderNamed = leaderTokens.length > 0;
  const candidateNamed = candidateTokens.length > 0;

  if (leaderNamed && candidateNamed) {
    if (leaderTokens.join(' ') === candidateTokens.join(' ') && distance <= SAME_NAME_M) return true;
    if (
      distance <= CONTAINED_NAME_M &&
      (containsTokens(leaderTokens, candidateTokens) || containsTokens(candidateTokens, leaderTokens))
    ) {
      return true;
    }
    if (distance <= SHARED_TOKENS_M && sharedNonGenericCount(leaderTokens, candidateTokens) >= 2) return true;
    if (distance <= DISTINCT_NEAR_M && distinctTokens(leaderTokens, candidateTokens)) return true;
  } else if (!leaderNamed || !candidateNamed) {
    const leaderKind = rowKind(leader.tags);
    const candidateKind = rowKind(candidate.tags);
    if (distance <= SAME_KIND_M && leaderKind && candidateKind && leaderKind === candidateKind) return true;
    if (distance <= EMPTY_NAME_M) return true;
  }

  return false;
}

function centreWithin(groups: WorkingGroup, candidate: CandidateRow): boolean {
  const count = groups.members.length;
  const lat = (groups.sumLat + candidate.lat) / (count + 1);
  const lng = (groups.sumLng + candidate.lng) / (count + 1);
  for (const member of groups.members) {
    if (haversine(lat, lng, member.lat, member.lng) > MAX_GROUP_RADIUS_M) return false;
  }
  return haversine(lat, lng, candidate.lat, candidate.lng) <= MAX_GROUP_RADIUS_M;
}

function mergedTags(members: CandidateRow[]): Record<string, unknown> {
  const tags: Record<string, unknown> = {};
  for (const member of members) {
    for (const [key, value] of Object.entries(member.tags ?? {})) {
      if (!(key in tags)) tags[key] = value;
    }
  }
  // Cover images can sit on any member; keep the first non-empty one (leader first).
  for (const key of ['image', 'imageUrl'] as const) {
    const value = members.map((m) => tagString(m.tags?.[key])).find((v): v is string => !!v);
    if (value) tags[key] = value;
    else if (key in tags && !tagString(tags[key])) delete tags[key];
  }
  // Commons clusters store a numeric photo count; keep it numeric and take the max.
  const photoCounts = members
    .map((m) => m.tags?.photos)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (photoCounts.length > 0) tags.photos = Math.max(...photoCounts);
  return tags;
}

function groupFromLeader(group: WorkingGroup): CandidateGroup {
  const leader = group.leader;
  const tags = mergedTags(group.members);
  const kinds = uniqueSorted(
    group.members.map((m) => rowKind(m.tags)).filter((k): k is string => !!k),
  );
  if (typeof tags.photos === 'number') kinds.push('photos');
  const kind = rowKind(tags) ?? (typeof tags.photos === 'number' ? 'photos' : undefined);

  const name = group.leaderTokens.length > 0
    ? leader.name.trim()
    : kind
      ? `${titleCase(kind)} cluster`
      : 'Candidate spot';

  const aiEnrichment = group.members.find((m) => m.aiEnrichment != null)?.aiEnrichment;
  const fetchedAt = group.members.reduce<string | undefined>(
    (latest, m) => (m.fetchedAt && (!latest || m.fetchedAt > latest) ? m.fetchedAt : latest),
    undefined,
  );

  return {
    id: leader.id,
    source: leader.source,
    ref: leader.ref,
    name,
    lat: group.sumLat / group.members.length,
    lng: group.sumLng / group.members.length,
    tags,
    ids: group.members.map((m) => m.id),
    refs: group.members.map((m) => m.ref),
    sources: [...new Set(group.members.map((m) => m.source))],
    count: group.members.length,
    kind: kind ?? '',
    kinds: uniqueSorted(kinds),
    ...(fetchedAt ? { fetchedAt } : {}),
    ...(aiEnrichment != null ? { aiEnrichment } : {}),
  };
}

/**
 * Group overlapping candidate rows. Greedy: a candidate joins the first group
 * whose leader matches a rule and whose new centre stays within 300 m of every
 * member, which stops chains of unrelated POIs from merging.
 */
export function groupCandidates(rows: CandidateRow[]): CandidateGroup[] {
  const sorted = [...rows].sort((a, b) => {
    const aNamed = nameTokens(a.name).length > 0;
    const bNamed = nameTokens(b.name).length > 0;
    if (aNamed !== bNamed) return aNamed ? -1 : 1;
    const aTags = Object.keys(a.tags ?? {}).length;
    const bTags = Object.keys(b.tags ?? {}).length;
    if (aTags !== bTags) return bTags - aTags;
    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });

  const groups: WorkingGroup[] = [];
  for (const candidate of sorted) {
    const tokens = nameTokens(candidate.name);
    let target: WorkingGroup | undefined;
    for (const group of groups) {
      const distance = haversine(group.leader.lat, group.leader.lng, candidate.lat, candidate.lng);
      if (rulesMatch(group.leader, group.leaderTokens, candidate, tokens, distance) && centreWithin(group, candidate)) {
        target = group;
        break;
      }
    }
    if (target) {
      target.members.push(candidate);
      target.sumLat += candidate.lat;
      target.sumLng += candidate.lng;
    } else {
      groups.push({
        leader: candidate,
        leaderTokens: tokens,
        members: [candidate],
        sumLat: candidate.lat,
        sumLng: candidate.lng,
      });
    }
  }

  return groups
    .map(groupFromLeader)
    .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name));
}
