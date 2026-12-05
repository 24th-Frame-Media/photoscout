import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCommonsTitle,
  clusterCommonsPhotos,
  commonsCandidateRef,
  fetchCommonsPhotosNear,
  parseCommonsGeosearch,
  representativeName,
  type CommonsPhoto,
} from '../src/sources/commonsCandidates.js';
import { haversine } from '../src/geo.js';

function photo(title: string, lat: number, lng: number, pageUrl?: string, thumbUrl?: string): CommonsPhoto {
  return { title, lat, lng, pageUrl, thumbUrl };
}

test('parseCommonsGeosearch: reads a geosearch fixture and drops malformed rows', () => {
  const fixture = {
    query: {
      geosearch: [
        { title: 'File:A.jpg', lat: -33.8568, lon: 151.2153 },
        { title: 'File:B.jpg', lat: -33.8566, lon: 151.2155 },
        { title: 'File:C.jpg', lat: -33.857, lon: 151.2151 },
        { title: 'File:Bad.jpg', lat: 'oops', lon: 151.2 },
      ],
    },
  };
  const photos = parseCommonsGeosearch(fixture);
  assert.equal(photos.length, 3);

  const clusters = clusterCommonsPhotos(photos);
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].tags.photos, 3);
  assert.ok(haversine(clusters[0].lat, clusters[0].lng, -33.8568, 151.2153) < 150);
});

test('clusterCommonsPhotos: three photos within 150 m form a cluster, two do not', () => {
  // Three geotagged photos around the Opera House (each ~30 m apart).
  const kept = [
    photo('File:Sydney Opera House at night.jpg', -33.8568, 151.2153, 'https://commons.wikimedia.org/wiki/File:Sydney_Opera_House_at_night.jpg'),
    photo('File:Sydney Opera House from ferry.jpg', -33.8566, 151.2155),
    photo('File:Sydney Opera House.jpg', -33.857, 151.2151),
  ];
  // Two photos of somewhere else, ~500 m away: below the 3-photo threshold.
  const dropped = [
    photo('File:Circular Quay.jpg', -33.86, 151.22),
    photo('File:Circular Quay at dusk.jpg', -33.8598, 151.2202),
  ];

  const clusters = clusterCommonsPhotos([...kept, ...dropped]);

  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].tags.photos, 3);
  assert.equal(clusters[0].name, 'Sydney Opera House');
  assert.match(clusters[0].ref, /^commons:-33\.\d+:151\.\d+$/);
  assert.equal(clusters[0].tags.sourceUrl, kept[0].pageUrl);
});

test('clusterCommonsPhotos: ref and name are stable when input order changes', () => {
  const photos = [
    photo('File:Three Sisters lookout.jpg', -33.732, 150.312),
    photo('File:Three Sisters from the lookout.jpg', -33.7322, 150.3122),
    photo('File:Three Sisters.jpg', -33.7318, 150.3124),
  ];
  const forward = clusterCommonsPhotos(photos);
  const reversed = clusterCommonsPhotos([...photos].reverse());

  assert.equal(forward.length, 1);
  assert.equal(forward[0].ref, reversed[0].ref);
  assert.equal(forward[0].name, reversed[0].name);
  assert.equal(forward[0].lat, reversed[0].lat);
});

test('commonsCandidateRef: rounds to five decimal places', () => {
  assert.equal(commonsCandidateRef(-33.856784, 151.215296), 'commons:-33.85678:151.21530');
});

test('cleanCommonsTitle: strips File:, extension, underscores and numeric suffixes', () => {
  assert.equal(cleanCommonsTitle('File:Sydney_Opera_House_(1).jpg'), 'Sydney Opera House');
  assert.equal(cleanCommonsTitle('File:2019-05-01 12.30.45 Bondi Beach.jpg'), 'Bondi Beach');
  assert.equal(cleanCommonsTitle('File:DSC_1234.JPG'), 'DSC 1234');
});

test('representativeName: ignores camera dump names and falls back to the area', () => {
  assert.equal(representativeName(['DSC 1234', 'IMG 5678', 'P123456']), null);

  const clusters = clusterCommonsPhotos(
    [
      photo('File:DSC_1234.JPG', -33.9, 151.2),
      photo('File:IMG_5678.JPG', -33.9002, 151.2002),
      photo('File:P123456.JPG', -33.8998, 151.2004),
    ],
    { areaName: 'Test Area' },
  );
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].name, 'Photo spot near Test Area');
});

test('clusterCommonsPhotos: caps cluster count and keeps the biggest first', () => {
  const photos: CommonsPhoto[] = [];
  // 50 isolated three-photo clusters, each at its own 0.01-degree grid cell.
  for (let i = 0; i < 50; i++) {
    const lat = -34 + i * 0.01;
    const lng = 151 + i * 0.01;
    photos.push(photo(`File:Spot ${i} A.jpg`, lat, lng));
    photos.push(photo(`File:Spot ${i} B.jpg`, lat + 0.0002, lng));
    photos.push(photo(`File:Spot ${i} C.jpg`, lat, lng + 0.0002));
  }
  const clusters = clusterCommonsPhotos(photos, { maxClusters: 40 });
  assert.equal(clusters.length, 40);
});

test('clusterCommonsPhotos: carries the first thumbnail as the cover image', () => {
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/aa/Sydney.jpg/400px-Sydney.jpg';
  const page = 'https://commons.wikimedia.org/wiki/File:Sydney_Opera_House_from_ferry.jpg';
  const clusters = clusterCommonsPhotos([
    photo('File:Sydney Opera House at night.jpg', -33.8568, 151.2153),
    photo('File:Sydney Opera House from ferry.jpg', -33.8566, 151.2155, page, thumb),
    photo('File:Sydney Opera House.jpg', -33.857, 151.2151),
  ]);

  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].tags.image, thumb);
  assert.equal(clusters[0].tags.imageTitle, 'Sydney Opera House from ferry');
  assert.equal(clusters[0].tags.imagePageUrl, page);
  // The photo count and source URL remain the cluster-level values.
  assert.equal(clusters[0].tags.photos, 3);
  assert.ok(typeof clusters[0].tags.sourceUrl === 'string');
});

test('fetchCommonsPhotosNear: copies imageinfo thumburl onto the photo', async () => {
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/b/bb/Beach.jpg/400px-Beach.jpg';
  const page = 'https://commons.wikimedia.org/wiki/File:Beach.jpg';
  const calls: string[] = [];
  const fakeFetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.searchParams.get('list') ?? url.searchParams.get('prop') ?? '');
    const body = url.searchParams.get('list') === 'geosearch'
      ? { query: { geosearch: [{ title: 'File:Beach.jpg', lat: -33.9, lon: 151.2 }] } }
      : { query: { pages: [{ title: 'File:Beach.jpg', imageinfo: [{ descriptionurl: page, thumburl: thumb }], categories: [{ title: 'Category:Beaches' }] }] } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const photos = await fetchCommonsPhotosNear(-33.9, 151.2, 500, fakeFetch);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].thumbUrl, thumb);
  assert.equal(photos[0].pageUrl, page);
  assert.deepEqual(photos[0].categories, ['Category:Beaches']);
  assert.deepEqual(calls, ['geosearch', 'imageinfo|categories']);
});
