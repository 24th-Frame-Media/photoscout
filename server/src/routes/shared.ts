import type { Db } from '../db.js';
import { canEdit, canRead, isStaff, type SessionUser, type Visibility } from '../auth.js';
import { coverFields } from '../photos.js';
import { cruiseJson, readCruise } from '../cruise.js';
import { parseLocationEnrichment } from '../locationEnrich.js';

/** SQL fragment (with its params) restricting rows to what `user` may list. Unlisted rows never appear in a list, and a suspended owner's public rows are out of sight. */
export function listVisibilityWhere(user: SessionUser | null | undefined): { sql: string; params: string[] } {
  const publicRow = "(visibility = 'public' AND owner_id NOT IN (SELECT id FROM users WHERE banned = 1))";
  if (user) return { sql: `(${publicRow} OR (visibility = 'private' AND owner_id = ?))`, params: [user.id] };
  return { sql: publicRow, params: [] };
}

/** Who may delete a row: whoever may edit it, and a moderator for anything that is not private, so abuse on the public map can be removed. */
export function canRemove(row: { visibility: Visibility; owner_id: string }, user: SessionUser | null | undefined): boolean {
  return canEdit(row.owner_id, user ?? null) || (user?.role === 'moderator' && row.visibility !== 'private');
}

export function isVisibility(v: unknown): v is Visibility {
  return v === 'private' || v === 'unlisted' || v === 'public';
}

export interface PlaceRow {
  id: string; owner_id: string; name: string; notes: string; access: string; lat: number; lng: number;
  geom: string | null; visibility: Visibility; source: string; source_ref: string; created_at: string; updated_at: string;
}

export function placeJson(r: PlaceRow) {
  return {
    id: r.id, ownerId: r.owner_id, name: r.name, notes: r.notes, access: r.access, lat: r.lat, lng: r.lng,
    geom: r.geom ? JSON.parse(r.geom) : null, visibility: r.visibility, source: r.source, sourceRef: r.source_ref,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export interface SpotRow {
  id: string; place_id: string | null; owner_id: string; name: string; notes: string; lat: number; lng: number;
  tags: string; facing_deg: number | null; fov_deg: number | null; good_times: string;
  visibility: Visibility; source: string; source_ref: string; created_at: string; updated_at: string;
  ai_enrichment?: string | null; cover_image_url?: string | null; photo_count?: number; cover_id?: string | null;
}

export function spotJson(r: SpotRow) {
  const aiEnrichment = parseLocationEnrichment(r.ai_enrichment);
  return {
    id: r.id, placeId: r.place_id, ownerId: r.owner_id, name: r.name, notes: r.notes, lat: r.lat, lng: r.lng,
    tags: JSON.parse(r.tags), facingDeg: r.facing_deg, fovDeg: r.fov_deg, goodTimes: JSON.parse(r.good_times),
    visibility: r.visibility, source: r.source, sourceRef: r.source_ref, createdAt: r.created_at, updatedAt: r.updated_at,
    coverImageUrl: r.cover_image_url ?? null,
    ...(aiEnrichment ? { aiEnrichment } : {}),
    ...coverFields(r),
  };
}

export interface PhotoRow {
  id: string; spot_id: string; owner_id: string; kind: string; file: string; thumb: string;
  w: number; h: number; taken_at: string | null; caption: string; created_at: string;
  focal_length?: number | null; date_time_original?: string | null;
}

export function photoJson(r: PhotoRow) {
  return {
    id: r.id, spotId: r.spot_id, kind: r.kind, url: `/api/photos/${r.id}/file`, thumbUrl: `/api/photos/${r.id}/thumb`,
    w: r.w, h: r.h, takenAt: r.taken_at, caption: r.caption, createdAt: r.created_at,
    focalLength: r.focal_length ?? null,
    dateTimeOriginal: r.date_time_original ?? r.taken_at ?? null,
  };
}

export interface CommunityRow {
  id: string; owner_id: string; title: string; description: string; start_time: string; end_time: string | null;
  venue_name: string; address: string; lat: number; lng: number; price_text: string; visibility: 'public' | 'unlisted';
  created_at: string; updated_at: string;
  cruise?: string | null; hidden?: number; owner_name?: string; owner_avatar?: string; owner_banned?: number; going?: number | bigint; is_going?: number | bigint;
}

/** With no end time an event counts as on for twelve hours after it starts. */
export const STILL_ON = "COALESCE(e.end_time, strftime('%Y-%m-%dT%H:%M:%fZ', e.start_time, '+12 hours')) > ?";

export const COMMUNITY_SELECT =
  'SELECT e.*, u.username AS owner_name, u.avatar AS owner_avatar, u.banned AS owner_banned, ' +
  '(SELECT COUNT(*) FROM community_rsvps r JOIN users ru ON ru.id = r.user_id WHERE r.event_id = e.id AND ru.banned = 0) AS going, ' +
  'EXISTS (SELECT 1 FROM community_rsvps r WHERE r.event_id = e.id AND r.user_id = ?) AS is_going ' +
  'FROM community_events e JOIN users u ON u.id = e.owner_id';

/** `full` adds the cruise's line; a list leaves it out, since a list of 500 events would carry 500 routes. */
export function communityJson(r: CommunityRow, full = false) {
  return {
    id: r.id, ownerId: r.owner_id, owner: { username: r.owner_name ?? '', avatar: r.owner_avatar ?? '' },
    title: r.title, description: r.description, startTime: r.start_time, endTime: r.end_time,
    venueName: r.venue_name, address: r.address, lat: r.lat, lng: r.lng, priceText: r.price_text, visibility: r.visibility,
    going: Number(r.going ?? 0), isGoing: Number(r.is_going ?? 0) === 1,
    cruise: cruiseJson(readCruise(r.cruise), full),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function communityEvent(db: Db, id: string, userId: string | undefined): CommunityRow | undefined {
  return db.handle.prepare(`${COMMUNITY_SELECT} WHERE e.id = ?`).get(userId ?? '', id) as unknown as CommunityRow | undefined;
}

/** Public and unlisted can be read by anyone with the id; a suspended organiser's events are out of sight except to an admin. */
export function communityReadable(r: CommunityRow, user: SessionUser | null | undefined): boolean {
  const hiddenOk = r.hidden !== 1 || isStaff(user) || user?.id === r.owner_id;
  return canRead(r.visibility, r.owner_id, user ?? null) && (r.owner_banned !== 1 || user?.role === 'admin') && hiddenOk;
}
