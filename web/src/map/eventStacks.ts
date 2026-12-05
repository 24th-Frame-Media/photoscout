/** Group events that share one spot, so the map draws a single stack instead of overlapping dots. Pure: no MapLibre. */
import type { EventItem } from '../api.js';
import { isOver } from '../events.js';

/** Events at one place, at the precision the map groups them by (5 decimal places, about a metre). */
export interface EventPlaceGroup {
  /** `lat,lng`, as grouped. */
  key: string;
  lat: number;
  lng: number;
  count: number;
  /** The event the stack is labelled with, and opened as when it holds only that one. */
  lead: EventItem;
  /** The lead first, then the rest in start order. */
  events: EventItem[];
}

const placeKey = (lat: number, lng: number) => `${lat.toFixed(5)},${lng.toFixed(5)}`;
const startOf = (ev: EventItem) => {
  const t = Date.parse(ev.startTime);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/** Starred, then going, then the higher photo score, then the earlier start. */
function compareLead(a: EventItem, b: EventItem): number {
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  const going = (ev: EventItem) => (ev.myRsvp === 'going' ? 1 : 0);
  if (going(a) !== going(b)) return going(b) - going(a);
  if (a.photoScore !== b.photoScore) return b.photoScore - a.photoScore;
  const d = startOf(a) - startOf(b);
  return Number.isNaN(d) ? 0 : d; // undated ties stay as they came
}

/**
 * One group per coordinate that more than one event can occupy. Events without a position, hidden or
 * already over are left out, exactly as the map leaves them out.
 */
export function groupEventsByPlace(events: EventItem[], now = Date.now()): EventPlaceGroup[] {
  const groups = new Map<string, EventPlaceGroup>();
  for (const ev of events) {
    if (ev.lat == null || ev.lng == null || ev.hidden || isOver(ev, now)) continue;
    const key = placeKey(ev.lat, ev.lng);
    const found = groups.get(key);
    if (found) found.events.push(ev);
    else groups.set(key, { key, lat: ev.lat, lng: ev.lng, count: 1, lead: ev, events: [ev] });
  }
  for (const group of groups.values()) {
    group.events.sort((a, b) => (startOf(a) - startOf(b)) || 0);
    group.lead = [...group.events].sort(compareLead)[0];
    group.count = group.events.length;
    group.events = [group.lead, ...group.events.filter((ev) => ev !== group.lead)];
  }
  return [...groups.values()];
}
