import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseSitemap } from '../src/sitemap.js';

test('parseSitemap reads a urlset, relative locs and CDATA', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://example.com/events/spring-fair</loc></url>
      <url><loc><![CDATA[https://example.com/events/winter-magic]]></loc></url>
      <url><loc>/events/car-show</loc></url>
    </urlset>`;
  assert.deepEqual(parseSitemap(xml, 'https://example.com/sitemap.xml'), {
    pages: [
      'https://example.com/events/spring-fair',
      'https://example.com/events/winter-magic',
      'https://example.com/events/car-show',
    ],
    sitemaps: [],
  });
});

test('parseSitemap reads a sitemap index as child sitemaps, not pages', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://example.com/sitemap-events.xml</loc></sitemap>
      <sitemap><loc>https://example.com/sitemap-pages.xml</loc></sitemap>
    </sitemapindex>`;
  assert.deepEqual(parseSitemap(xml, 'https://example.com/sitemap_index.xml'), {
    pages: [],
    sitemaps: ['https://example.com/sitemap-events.xml', 'https://example.com/sitemap-pages.xml'],
  });
});
