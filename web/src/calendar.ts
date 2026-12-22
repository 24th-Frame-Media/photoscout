/**
 * The calendar's pure bits: how an event or a shoot is coloured, labelled, merged
 * with the other list and sorted. Kept free of React so the page and the tests
 * read the same rules.
 */
import type { EventItem, Shoot } from './api.js';
import { categoryColour, compareEventStart, dayKey } from './events.js';

/** What a calendar row is, in the order the colours outrank each other. */
export type EventStatus = 'going' | 'shortlisted' | 'interested' | 'normal';
/** An event's status, plus the one kind of row that is not an event. */
export type CalendarStatus = EventStatus | 'shoot';

/** The status checkboxes on the calendar page; a shoot is its own kind. */
export type CalendarFilter = 'going' | 'shortlisted' | 'interested' | 'shoots';

/**
 * Does a row pass the status filter? No selected statuses matches nothing.
 * A selection is ORed: a row shows when its own status (or "shoots" for a
 * shoot) is in the set, and a plain event never matches because there is no
 * "normal" filter.
 */
export function matchesFilter(
  item: Pick<CalendarItem, 'kind' | 'status'>,
  filters: ReadonlySet<CalendarFilter>,
): boolean {
  if (filters.size === 0) return false;
  if (item.kind === 'shoot') return filters.has('shoots');
  return filters.has(item.status as CalendarFilter);
}

export const CALENDAR_COLOURS = {
  going: 'var(--green)',
  shortlisted: 'var(--accent)',
  interested: 'var(--blue)',
  shoot: 'var(--violet, #c084fc)',
} as const;

/** Going beats the shortlist, which beats interested; a plain event is normal. */
export function eventStatus(ev: Pick<EventItem, 'myRsvp' | 'starred'>): EventStatus {
  if (ev.myRsvp === 'going') return 'going';
  if (ev.starred) return 'shortlisted';
  if (ev.myRsvp === 'interested') return 'interested';
  return 'normal';
}

export interface CalendarItem {
  kind: 'event' | 'shoot';
  /** The event group or the shoot id. */
  id: string;
  title: string;
  startTime: string;
  endTime: string | null;
  allDay: boolean;
  status: CalendarStatus;
  /** Set on an event row, for the detail dialog and its category colour. */
  event?: EventItem;
  /** Set on a shoot row, for the edit dialog. */
  shoot?: Shoot;
}

/**
 * The colour of a row: the RSVP or shortlist first, then a shoot, then the
 * event's own category, so a starred event keeps its category only when it is
 * neither going nor shortlisted.
 */
export function calendarColour(item: Pick<CalendarItem, 'kind' | 'status' | 'event'>): string {
  if (item.kind === 'shoot') return CALENDAR_COLOURS.shoot;
  if (item.status === 'going' || item.status === 'shortlisted' || item.status === 'interested') {
    return CALENDAR_COLOURS[item.status];
  }
  return categoryColour(item.event?.category || 'Event');
}

/** The text of a status badge; '' for a plain event, which gets no badge. */
export function statusLabel(status: CalendarStatus): string {
  switch (status) {
    case 'going': return 'Going';
    case 'shortlisted': return 'Shortlisted';
    case 'interested': return 'Interested';
    case 'shoot': return 'Shoot';
    default: return '';
  }
}

/** Events and shoots as one list. Hidden events are left to the caller to drop. */
export function mergeCalendar(events: EventItem[], shoots: Shoot[]): CalendarItem[] {
  const items: CalendarItem[] = events.map((ev) => ({
    kind: 'event',
    id: ev.group,
    title: ev.title,
    startTime: ev.startTime,
    endTime: ev.endTime,
    allDay: ev.dateOnly,
    status: eventStatus(ev),
    event: ev,
  }));
  for (const shoot of shoots) {
    items.push({
      kind: 'shoot',
      id: shoot.id,
      title: shoot.title,
      startTime: shoot.startTime,
      endTime: shoot.endTime,
      allDay: false,
      status: 'shoot',
      shoot,
    });
  }
  return items;
}

/**
 * Rows in the shared start order: all-day rows lead their own day (they start
 * at local midnight), then the earlier start, then the same tie-breaks the
 * Events list uses; an unreadable start goes last.
 */
export function sortCalendar(items: CalendarItem[]): CalendarItem[] {
  return [...items].sort(compareEventStart);
}

/** Rows by the day they start, each day in calendar order. */
export function groupCalendarByDay(items: CalendarItem[]): Map<string, CalendarItem[]> {
  const map = new Map<string, CalendarItem[]>();
  for (const item of sortCalendar(items)) {
    const key = dayKey(new Date(item.startTime));
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

/** Whether a row starts on the local day `todayKey` or later; ongoing multi-day rows with a past start do not. */
export function startsTodayOrLater(item: Pick<CalendarItem, 'startTime'>, todayKey: string): boolean {
  return dayKey(new Date(item.startTime)) >= todayKey;
}

/** The order month cells give their three chips: the rows the user acted on first. */
const MONTH_RANK: Record<CalendarStatus, number> = {
  going: 0,
  shortlisted: 1,
  shoot: 2,
  interested: 3,
  normal: 4,
};

/** Lower comes first in a cramped month cell. */
export function monthPriority(item: Pick<CalendarItem, 'status'>): number {
  return MONTH_RANK[item.status];
}

/**
 * Month-cell order only: going, then shortlisted, then shoots, then interested,
 * then everything else; within a rank all-day before timed, then by start.
 * The agenda and the selected-day list stay chronological.
 */
export function monthSort(items: CalendarItem[]): CalendarItem[] {
  return [...items].sort((a, b) => monthPriority(a) - monthPriority(b) || compareEventStart(a, b));
}
