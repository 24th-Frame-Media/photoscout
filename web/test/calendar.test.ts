import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EventItem, Shoot } from '../src/api.js';
import {
  calendarColour, CALENDAR_COLOURS, eventStatus, groupCalendarByDay, matchesFilter, mergeCalendar, monthPriority, monthSort,
  sortCalendar, startsTodayOrLater, statusLabel, type CalendarFilter, type CalendarItem,
} from '../src/calendar.js';
import { categoryColour, dayKey } from '../src/events.js';

const at = (day: number, hour = 10) => new Date(2030, 0, day, hour).toISOString();

function event(group: string, over: Partial<EventItem> = {}): EventItem {
  return {
    group, title: `Event ${group}`, description: '', startTime: at(10), endTime: null, venueName: '', address: '', locality: '',
    lat: null, lng: null, imageUrl: '', category: 'Motorsport', priceText: '', isOnline: false, dateOnly: false, photoScore: 0,
    series: '', url: '', sources: [], foundAt: null, starred: false, hidden: false, ...over,
  };
}

function shoot(id: string, over: Partial<Shoot> = {}): Shoot {
  return {
    id, spotId: null, title: `Shoot ${id}`, notes: '', startTime: at(12, 6), endTime: at(12, 8), status: 'planned',
    lat: null, lng: null, spotName: '', ...over,
  };
}

const ids = (list: CalendarItem[]) => list.map((i) => i.id);

test('eventStatus: going beats shortlisted, which beats interested', () => {
  assert.equal(eventStatus({ myRsvp: 'going', starred: false }), 'going');
  assert.equal(eventStatus({ myRsvp: 'going', starred: true }), 'going', 'going outranks the shortlist');
  assert.equal(eventStatus({ myRsvp: null, starred: true }), 'shortlisted');
  assert.equal(eventStatus({ myRsvp: 'interested', starred: true }), 'shortlisted', 'the shortlist outranks interested');
  assert.equal(eventStatus({ myRsvp: 'interested', starred: false }), 'interested');
  assert.equal(eventStatus({ myRsvp: null, starred: false }), 'normal');
});

test('calendarColour: status first, then shoot, then the event category', () => {
  assert.equal(calendarColour({ kind: 'event', status: 'going', event: event('a') }), CALENDAR_COLOURS.going);
  assert.equal(calendarColour({ kind: 'event', status: 'shortlisted', event: event('a') }), CALENDAR_COLOURS.shortlisted);
  assert.equal(calendarColour({ kind: 'event', status: 'interested', event: event('a') }), CALENDAR_COLOURS.interested);
  assert.equal(calendarColour({ kind: 'event', status: 'normal', event: event('a', { category: 'Market' }) }), categoryColour('Market'));
  assert.equal(calendarColour({ kind: 'shoot', status: 'shoot' }), CALENDAR_COLOURS.shoot);
});

test('statusLabel: the words on the badges, and none for a plain event', () => {
  assert.equal(statusLabel('going'), 'Going');
  assert.equal(statusLabel('shortlisted'), 'Shortlisted');
  assert.equal(statusLabel('interested'), 'Interested');
  assert.equal(statusLabel('shoot'), 'Shoot');
  assert.equal(statusLabel('normal'), '');
});

test('mergeCalendar: events and shoots as one list, each with its own status', () => {
  const items = mergeCalendar(
    [event('a', { starred: true }), event('b', { myRsvp: 'going' }), event('c')],
    [shoot('s1')]
  );
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((i) => i.kind), ['event', 'event', 'event', 'shoot']);
  assert.deepEqual(items.map((i) => i.status), ['shortlisted', 'going', 'normal', 'shoot']);
  assert.equal(items[3].shoot?.id, 's1');
  assert.equal(items[3].title, 'Shoot s1');
  assert.equal(items[1].event?.group, 'b');
  assert.equal(items[2].event?.category, 'Motorsport');
});

test('sortCalendar: all-day rows first, then by start', () => {
  const items = sortCalendar([
    { kind: 'shoot', id: 'late', title: 'Late', startTime: at(11, 18), endTime: null, allDay: false, status: 'shoot' },
    { kind: 'event', id: 'allday', title: 'All day', startTime: at(11, 0), endTime: null, allDay: true, status: 'normal' },
    { kind: 'event', id: 'early', title: 'Early', startTime: at(11, 8), endTime: null, allDay: false, status: 'normal' },
  ]);
  assert.deepEqual(ids(items), ['allday', 'early', 'late']);
});

test('sortCalendar: an unreadable start goes last, and ties keep their order', () => {
  const items = sortCalendar([
    { kind: 'event', id: 'bad', title: 'Bad', startTime: 'not a date', endTime: null, allDay: false, status: 'normal' },
    { kind: 'event', id: 'b', title: 'B', startTime: at(13, 9), endTime: null, allDay: false, status: 'normal' },
    { kind: 'event', id: 'a', title: 'A', startTime: at(13, 9), endTime: null, allDay: false, status: 'normal' },
  ]);
  assert.deepEqual(ids(items), ['a', 'b', 'bad']);
});

test('groupCalendarByDay: one bucket per start day, each in time order', () => {
  const grouped = groupCalendarByDay([
    { kind: 'event', id: 'day2', title: 'Next', startTime: at(14, 12), endTime: null, allDay: false, status: 'normal' },
    { kind: 'shoot', id: 'day1pm', title: 'Afternoon', startTime: at(13, 15), endTime: null, allDay: false, status: 'shoot' },
    { kind: 'event', id: 'day1am', title: 'Morning', startTime: at(13, 8), endTime: null, allDay: false, status: 'normal' },
    { kind: 'event', id: 'day1allday', title: 'All day', startTime: at(13, 0), endTime: null, allDay: true, status: 'normal' },
  ]);
  assert.deepEqual([...grouped.keys()], ['2030-01-13', '2030-01-14']);
  assert.deepEqual(ids(grouped.get('2030-01-13')!), ['day1allday', 'day1am', 'day1pm']);
  assert.deepEqual(ids(grouped.get('2030-01-14')!), ['day2']);
});

test('monthSort: going, shortlisted and shoots outrank a wall of all-day events', () => {
  const allday = Array.from({ length: 80 }, (_, i) => event(`all${i}`, { dateOnly: true, startTime: at(13, 0) }));
  const timed = event('timed', { startTime: at(13, 18) });
  const items = mergeCalendar(
    [...allday, event('going', { myRsvp: 'going', dateOnly: true }), event('shortlisted', { starred: true, dateOnly: true }), event('interested', { myRsvp: 'interested' }), timed],
    [shoot('s1', { startTime: at(13, 6) })]
  );
  const sorted = monthSort(items);
  assert.deepEqual(ids(sorted.slice(0, 3)), ['going', 'shortlisted', 's1'], 'the three chips the cell has room for');
  assert.deepEqual(sorted.slice(0, 4).map(monthPriority), [0, 1, 2, 3]);
  assert.ok(ids(sorted).slice(4, 84).every((id) => id.startsWith('all')), 'then the plain all-day events');
  assert.equal(sorted[sorted.length - 1].id, 'timed', 'plain timed events come after plain all-day ones');
});

/** One event of each status plus a shoot, which every matchesFilter test draws from. */
const mixed = () => mergeCalendar(
  [
    event('normal'),
    event('going', { myRsvp: 'going' }),
    event('shortlisted', { starred: true }),
    event('interested', { myRsvp: 'interested' }),
  ],
  [shoot('s1')]
);
const shown = (filters: CalendarFilter[]) =>
  ids(mixed().filter((item) => matchesFilter(item, new Set(filters))));

test('matchesFilter: an empty set matches nothing', () => {
  assert.deepEqual(shown([]), []);
});

test('matchesFilter: {shoots} matches only a shoot', () => {
  assert.deepEqual(shown(['shoots']), ['s1']);
});

test('matchesFilter: {going, shoots} matches going events and shoots only', () => {
  assert.deepEqual(shown(['going', 'shoots']), ['going', 's1']);
});

test('matchesFilter: any selected key excludes a normal event, and all four still exclude it', () => {
  const filters: CalendarFilter[] = ['going', 'shortlisted', 'interested', 'shoots'];
  for (const key of filters) {
    assert.ok(!shown([key]).includes('normal'), `normal is hidden when ${key} is selected`);
  }
  assert.deepEqual(shown(filters), ['going', 'shortlisted', 'interested', 's1'], 'all four selections exclude normal');
});

test('matchesFilter: {interested} matches interested events', () => {
  assert.deepEqual(shown(['interested']), ['interested']);
});

test('startsTodayOrLater: past start days are dropped, today and future start days kept', () => {
  const todayKey = dayKey(new Date(2030, 0, 15, 12));
  const item = (startTime: string) => ({ startTime });
  assert.equal(startsTodayOrLater(item(new Date(2030, 0, 14, 23, 59).toISOString()), todayKey), false);
  assert.equal(startsTodayOrLater(item(new Date(2030, 0, 15, 0, 0).toISOString()), todayKey), true);
  assert.equal(startsTodayOrLater(item(new Date(2030, 0, 16, 0, 0).toISOString()), todayKey), true);
  assert.equal(
    startsTodayOrLater(item(new Date(2030, 0, 14, 9, 0).toISOString()), todayKey),
    false,
    'an ongoing multi-day event with a past start is judged by its start day',
  );
});
