import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsFromEmbedded } from '../src/extract/embedded.js';
import { crawlableLinks, linksWithTextFrom } from '../src/extract/links.js';
import { eventsFromLanguage } from '../src/extract/language.js';

const NOW = new Date('2030-01-10T09:00:00Z');

test('eventsFromEmbedded extracts hydrated Next.js / JSON event payloads', () => {
  const html = `
    <html><head><title>Track Calendar</title></head><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            events: [
              {
                title: 'Bathurst Sprint & Track Day',
                startDate: '2030-06-15T08:30:00+10:00',
                endDate: '2030-06-15T16:30:00+10:00',
                url: '/events/bathurst-sprint',
                venue: {
                  name: 'Mount Panorama Circuit',
                  address: 'Mountain Straight, Bathurst NSW 2795',
                  lat: -33.4488,
                  lng: 149.555,
                },
                priceText: '$195',
                description: 'Open pit lane sprints for road and track cars.',
              },
            ],
          },
        },
      })}</script>
    </body></html>
  `;

  const events = eventsFromEmbedded(html, 'https://motorsport.example.com/calendar', NOW);
  assert.equal(events.length, 1);
  assert.equal(events[0].title, 'Bathurst Sprint & Track Day');
  assert.equal(events[0].venueName, 'Mount Panorama Circuit');
  assert.equal(events[0].lat, -33.4488);
  assert.equal(events[0].lng, 149.555);
  assert.equal(events[0].url, 'https://motorsport.example.com/events/bathurst-sprint');
});

test('crawlableLinks ranks links higher when anchor text indicates motorsport or events', () => {
  const html = `
    <nav>
      <a href="/about-us">About Us</a>
      <a href="/p/19482">Track Days &amp; Rally Calendar</a>
      <a href="/p/99111">Privacy Policy</a>
    </nav>
  `;
  const links = linksWithTextFrom(html, 'https://club.example.com/');
  assert.equal(links.length, 3);
  const ranked = crawlableLinks(html, 'https://club.example.com/', 10);
  assert.equal(ranked[0].url, 'https://club.example.com/p/19482');
  assert.ok(ranked[0].score > ranked[1].score);
});

test('eventsFromLanguage extracts labeled venue, address, price, geo meta, and motorsport events', async () => {
  const html = `
    <html>
      <head>
        <title>Winter Drift Matsuri &amp; Time Attack</title>
        <meta property="og:title" content="Winter Drift Matsuri &amp; Time Attack" />
        <meta property="place:location:latitude" content="-33.805" />
        <meta property="place:location:longitude" content="150.871" />
      </head>
      <body>
        <main>
          <h1>Winter Drift Matsuri &amp; Time Attack</h1>
          <p>When: <time datetime="2030-07-20T09:00:00+10:00">20 July 2030, 9:00 AM</time></p>
          <p>Venue: Sydney Motorsport Park<br/>Address: 1 Ferrers Rd, Eastern Creek NSW 2766<br/>Entry: $35 spectators</p>
          <p>Full day drift practice, tandem battles, and superlap time attack for JDM street cars.</p>
        </main>
      </body>
    </html>
  `;

  const found = await eventsFromLanguage(html, 'https://drift.example.com/matsuri-2030', ['Eastern Creek'], NOW);
  assert.equal(found.length, 1);
  assert.equal(found[0].title, 'Winter Drift Matsuri & Time Attack');
  assert.equal(found[0].lat, -33.805);
  assert.equal(found[0].lng, 150.871);
  assert.ok(found[0].venueName?.includes('Sydney Motorsport Park'));
  assert.ok(found[0].address?.includes('1 Ferrers Rd'));
  assert.equal(found[0].priceText, '$35');
});
