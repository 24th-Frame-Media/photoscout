import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLEVENTS_MAX_PAGES,
  alleventsPageCount,
  alleventsPageUrl,
  alleventsSlug,
  nearAlleventsArea,
  parseAlleventsPage,
} from '../../src/events/sources/allevents.js';
import type { Location, RawEvent } from '../../src/events/sources/types.js';

/**
 * A page shaped like https://allevents.in/sydney: one ItemList inside a
 * JSON-LD script, each entry a ListItem wrapping an Event. The event below is
 * trimmed from that page, keeping the fields the parser reads.
 */
const PAGE_URL = 'https://allevents.in/sydney';

function pageOf(items: unknown[], wrapInArray = false): string {
  const list = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item })),
  };
  const body = JSON.stringify(wrapInArray ? [list] : list);
  return `<!doctype html><html><head><script type="application/ld+json">${body}</script></head><body></body></html>`;
}

const GEO_EVENT = {
  '@type': 'Event',
  name: 'Sydney Tech Expo',
  description: 'A conference at the convention centre.',
  url: 'https://allevents.in/sydney/sydney-tech-expo/80002110594497',
  image: 'https://cdn-ip.allevents.in/s/rs:fill:500:250/tech-expo.avif',
  startDate: '2026-12-19T09:30:00+11:00',
  endDate: '2026-12-19T17:00:00+11:00',
  location: {
    '@type': 'Place',
    name: 'International Convention Centre',
    address: {
      '@type': 'PostalAddress',
      streetAddress: '14 Darling Dr',
      addressLocality: 'Sydney',
      addressRegion: 'NSW',
      addressCountry: 'Australia',
    },
    geo: {
      '@type': 'GeoCoordinates',
      latitude: -33.87485885620117,
      longitude: 151.1995086669922,
    },
  },
};

const DATE_ONLY_EVENT = {
  ...GEO_EVENT,
  name: 'Kundalini Energy Healing',
  url: 'https://allevents.in/sydney/kundalini-energy-healing/80002197663102',
  startDate: '2026-12-07',
  endDate: '2026-12-07',
};

test('an ItemList event keeps its date, venue, address, link and coordinates', () => {
  const events = parseAlleventsPage(pageOf([GEO_EVENT]), PAGE_URL);
  assert.equal(events.length, 1);
  const ev = events[0];

  assert.equal(ev.title, 'Sydney Tech Expo');
  assert.equal(ev.description, 'A conference at the convention centre.');
  assert.equal(ev.startTime, new Date('2026-12-19T09:30:00+11:00').toISOString());
  assert.equal(ev.endTime, new Date('2026-12-19T17:00:00+11:00').toISOString());
  assert.equal(ev.dateOnly, false);
  assert.equal(ev.venueName, 'International Convention Centre');
  assert.equal(ev.address, '14 Darling Dr, Sydney, NSW');
  assert.equal(ev.lat, -33.87485885620117);
  assert.equal(ev.lng, 151.1995086669922);
  assert.equal(ev.url, 'https://allevents.in/sydney/sydney-tech-expo/80002110594497');
  assert.equal(ev.imageUrl, 'https://cdn-ip.allevents.in/s/rs:fill:500:250/tech-expo.avif');
  assert.equal(ev.category, 'Community');
});

test('a bare date is read as local midnight and flagged dateOnly', () => {
  const [ev] = parseAlleventsPage(pageOf([DATE_ONLY_EVENT]), PAGE_URL);
  assert.equal(ev.dateOnly, true);
  // Built from parts in local time, not read as UTC midnight — see shared/when.ts.
  assert.equal(ev.startTime, new Date(2026, 11, 7).toISOString());
  // A date-only end covers the whole day, so it closes the following midnight.
  assert.equal(ev.endTime, new Date(2026, 11, 8).toISOString());
});

test('the city slug drops the region, postcode and country', () => {
  assert.equal(alleventsSlug('Bathurst NSW'), 'bathurst');
  assert.equal(alleventsSlug('Central Coast'), 'central-coast');
  assert.equal(alleventsSlug('Sydney, NSW, Australia'), 'sydney');
  assert.equal(alleventsSlug('Bathurst NSW 2795'), 'bathurst');
  assert.equal(alleventsSlug('  Wollongong  '), 'wollongong');
  assert.equal(alleventsSlug(''), '');
});

test('the page URL is the city page, with ?page= for later pages', () => {
  assert.equal(alleventsPageUrl('sydney'), 'https://allevents.in/sydney');
  assert.equal(alleventsPageUrl('sydney', 1), 'https://allevents.in/sydney');
  assert.equal(alleventsPageUrl('sydney', 2), 'https://allevents.in/sydney?page=2');
});

test('pages are read only when the first one is worth paging through', () => {
  assert.equal(alleventsPageCount(22), ALLEVENTS_MAX_PAGES);
  assert.equal(alleventsPageCount(3), 1);
  assert.equal(alleventsPageCount(0), 1);
});

test('a malformed or empty page yields no events', () => {
  assert.deepEqual(parseAlleventsPage('', PAGE_URL), []);
  assert.deepEqual(parseAlleventsPage('<html><body>Nothing here</body></html>', PAGE_URL), []);
  assert.deepEqual(
    parseAlleventsPage('<script type="application/ld+json">{ not json </script>', PAGE_URL),
    []
  );
  assert.deepEqual(parseAlleventsPage(pageOf([]), PAGE_URL), []);
});

test('a top-level array holding the ItemList is accepted', () => {
  const events = parseAlleventsPage(pageOf([GEO_EVENT], true), PAGE_URL);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Sydney Tech Expo');
});

test('the source id is stable for the same event URL and differs for another', () => {
  const first = parseAlleventsPage(pageOf([GEO_EVENT]), PAGE_URL)[0];
  const again = parseAlleventsPage(pageOf([GEO_EVENT]), PAGE_URL)[0];
  assert.equal(first.sourceId, again.sourceId);
  assert.equal(first.sourceId, 'allevents:/sydney/sydney-tech-expo/80002110594497');

  const other = {
    ...GEO_EVENT,
    name: 'Another event',
    url: 'https://allevents.in/sydney/another-event/80000000000000',
  };
  assert.notEqual(other.url, first.url);
  const otherId = parseAlleventsPage(pageOf([other]), PAGE_URL)[0].sourceId;
  assert.notEqual(otherId, first.sourceId);
});

test('the area filter follows coordinates, and falls back to the town name', () => {
  const loc: Location = { lat: -33.8688, lng: 151.2093, radiusKm: 50, city: 'Sydney' };
  const base: RawEvent = {
    sourceId: 'x',
    title: 'Test',
    startTime: '2026-12-19T00:00:00.000Z',
    lat: -33.8748,
    lng: 151.1995,
  };
  assert.equal(nearAlleventsArea(base, loc), true);
  assert.equal(nearAlleventsArea({ ...base, lat: -37.8136, lng: 144.9631 }, loc), false);

  const unplaced = { ...base, lat: undefined, lng: undefined, address: 'Bondi Junction, Sydney, NSW' };
  assert.equal(nearAlleventsArea(unplaced, loc), true);
  assert.equal(nearAlleventsArea({ ...unplaced, address: 'Perth, WA' }, loc), false);
});
