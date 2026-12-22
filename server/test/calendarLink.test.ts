import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './httpHarness.js';

const app = await startApp({ ADMIN_IDS: 'discord:900' });
const { eventSource } = await import('../src/events.js');
after(() => app.close());

const ev = (group: string, extra: Record<string, unknown> = {}) => ({
  group, title: `Event ${group}`, description: '', startTime: '2030-01-05T09:00:00.000Z', endTime: null, venueName: 'Venue', address: '',
  locality: '', lat: -33.4, lng: 149.5, imageUrl: '', images: [], category: '', priceText: '', isOnline: false, dateOnly: false, photoScore: 0,
  series: '', sources: [], hidden: false, culled: null, ...extra,
});
eventSource.read = () => [ev('one'), ev('two'), ev('three'), ev('four'), ev('gone', { hidden: true })];

const anon = app.client();
const alice = app.client();
const bob = app.client();
const admin = app.client();
await app.signIn(alice, 'google', { id: '111', name: 'Alice' });
await app.signIn(bob, 'google', { id: '222', name: 'Bobby' });
await app.signIn(admin, 'discord', { id: '900', name: 'Rootuser' });
const bobId = (await bob('GET', '/api/auth/status')).json.user.id;

const tokenOf = (url: string): string => url.split('/').pop()!.replace('.ics', '');
const feed = (token: string, query = '') => anon('GET', `/api/calendar/${token}.ics${query}`);
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const meet = (extra: Record<string, unknown> = {}) => ({
  title: 'Community coffee', description: 'Bring a camera', startTime: inDays(5), endTime: inDays(5.1),
  venueName: 'Bathurst Showground', address: 'Kendall Ave', lat: -33.42, lng: 149.58, priceText: 'Free', visibility: 'public', ...extra,
});

test('the link needs a sign-in, shows its token once, and its feed starts with no unselected events', async () => {
  assert.equal((await anon('POST', '/api/calendar-link')).status, 401);
  assert.equal((await anon('GET', '/api/calendar-link')).status, 401);
  assert.deepEqual((await alice('GET', '/api/calendar-link')).json, { exists: false, createdAt: null });

  const made = await alice('POST', '/api/calendar-link');
  assert.equal(made.status, 201);
  assert.match(made.json.token, /^[0-9a-f]{64}$/);
  assert.equal(made.json.url, `https://photoscout.test/api/calendar/${made.json.token}.ics`);
  const status = await alice('GET', '/api/calendar-link');
  assert.equal(status.json.exists, true);
  assert.ok(!status.text.includes(made.json.token), 'the token cannot be read back');

  const res = await feed(made.json.token);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/calendar/);
  assert.match(res.text, /X-WR-CALNAME:PhotoScout - your selections/);
  assert.ok(!res.text.includes('Event one'), 'an unselected event does not come through');
  assert.ok(!res.text.includes('Event four'), 'another unselected event does not come through');
  assert.ok(!res.text.includes('Event gone'), 'what the engine hides stays hidden');
});

test('a wrong token is a 404, whatever shape it has', async () => {
  for (const wrong of ['0'.repeat(64), 'f'.repeat(64), 'abc', 'x'.repeat(64), '%2e%2e']) {
    assert.equal((await anon('GET', `/api/calendar/${wrong}.ics`)).status, 404, wrong);
  }
  assert.equal((await anon('GET', '/api/calendar/nothing')).status, 404);
});

test('a new link ends the old one; deleting it ends them all', async () => {
  const first = tokenOf((await alice('POST', '/api/calendar-link')).json.url);
  const second = tokenOf((await alice('POST', '/api/calendar-link')).json.url);
  assert.notEqual(first, second);
  assert.equal((await feed(first)).status, 404, 'the old one stopped working');
  assert.equal((await feed(second)).status, 200);
  assert.equal((await alice('DELETE', '/api/calendar-link')).status, 200);
  assert.equal((await feed(second)).status, 404);
  assert.equal((await alice('GET', '/api/calendar-link')).json.exists, false);
});

test('your feed carries starred and going/interested events, skips hidden even when selected, and the shortlist is only stars', async () => {
  await bob('PUT', '/api/events/one/state', { starred: true });
  await bob('PUT', '/api/events/two/rsvp', { status: 'going' });
  await bob('PUT', '/api/events/three/rsvp', { status: 'interested' });
  const token = tokenOf((await bob('POST', '/api/calendar-link')).json.url);
  const all = (await feed(token)).text;
  assert.ok(all.includes('Event one'), 'a starred event is selected');
  assert.ok(all.includes('Event two'), 'a going event is selected');
  assert.ok(all.includes('Event three'), 'an interested event is selected');
  assert.ok(!all.includes('Event four'), 'an unselected event is left out');
  assert.ok(!all.includes('Event gone'), 'what the engine hides stays hidden');

  const shortlist = (await feed(token, '?starred=1')).text;
  assert.ok(shortlist.includes('Event one') && !shortlist.includes('Event two') && !shortlist.includes('Event three'));
  assert.ok(!shortlist.includes('Event four'));

  await bob('PUT', '/api/events/one/state', { hidden: true });
  const hidden = (await feed(token)).text;
  assert.ok(!hidden.includes('Event one'), 'a hidden starred event stays hidden');
  assert.ok(hidden.includes('Event two'), 'hiding another selection leaves this one');
  assert.ok(!(await feed(token, '?starred=1')).text.includes('Event one'), 'hidden stays hidden in the shortlist too');
  await bob('PUT', '/api/events/one/state', { hidden: false });
});

test('your own shoots ride along, in the full feed and the shortlist, and stay private', async () => {
  const made = await alice('POST', '/api/shoots', {
    title: 'Alice private shoot',
    notes: 'bring the 70-200',
    startTime: '2035-06-01T05:00:00.000Z',
    endTime: '2035-06-01T07:00:00.000Z',
    status: 'booked',
  });
  assert.equal(made.status, 201, made.text);
  const shootId = made.json.shoot.id as string;
  await alice('PUT', '/api/events/four/state', { starred: true });

  const aliceToken = tokenOf((await alice('POST', '/api/calendar-link')).json.url);
  const full = (await feed(aliceToken)).text;
  assert.ok(full.includes('Alice private shoot'), 'the feed has the shoot title');
  assert.ok(full.includes('UID:shoot:'), 'the shoot has its own UID namespace');
  assert.ok(full.includes(`UID:shoot:${shootId}@event-scout`), 'the shoot UID names the shoot');
  assert.ok(full.includes('Event four'), 'your own selected event comes through');
  assert.ok(!full.includes('Event one'), "someone else's selection does not come through");

  const shortlist = (await feed(aliceToken, '?starred=1')).text;
  assert.ok(shortlist.includes('Alice private shoot'), 'the shortlist keeps your own shoots');
  assert.ok(shortlist.includes('Event four'), 'the shortlist keeps your starred events');
  assert.ok(!shortlist.includes('Event one'), 'the shortlist has only your stars');

  const bobToken = tokenOf((await bob('POST', '/api/calendar-link')).json.url);
  const bobs = (await feed(bobToken)).text;
  assert.ok(!bobs.includes('Alice private shoot'), "someone else's feed does not get your shoot");
  assert.ok(!bobs.includes(`UID:shoot:${shootId}@event-scout`));
  assert.ok(bobs.includes('Event one') && !bobs.includes('Event four'), 'each feed is its own owner selections');
});

test('community events appear only when you RSVP, while hidden ones and other people stays out', async () => {
  const coffee = (await alice('POST', '/api/community-events', meet())).json.id as string;
  const other = (await alice('POST', '/api/community-events', meet({ title: 'Other meet' }))).json.id as string;
  const hidden = (await alice('POST', '/api/community-events', meet({ title: 'Hidden meet' }))).json.id as string;
  assert.equal((await bob('PUT', `/api/community-events/${coffee}/rsvp`)).status, 200);
  assert.equal((await bob('PUT', `/api/community-events/${hidden}/rsvp`)).status, 200);

  const bobToken = tokenOf((await bob('POST', '/api/calendar-link')).json.url);
  const bobs = (await feed(bobToken)).text;
  assert.ok(bobs.includes('Community coffee'), "a community event you RSVP'd to comes through");
  assert.ok(!bobs.includes('Other meet'), "a community event you did not RSVP to stays out");
  assert.ok(!(await feed(bobToken, '?starred=1')).text.includes('Community coffee'), 'the shortlist leaves community events out');

  const aliceToken = tokenOf((await alice('POST', '/api/calendar-link')).json.url);
  const beforeRsvp = (await feed(aliceToken)).text;
  assert.ok(!beforeRsvp.includes('Community coffee'), 'being the organiser alone does not add it');
  assert.equal((await alice('PUT', `/api/community-events/${coffee}/rsvp`)).status, 200);
  const afterRsvp = (await feed(aliceToken)).text;
  assert.ok(afterRsvp.includes('Community coffee'), 'your own RSVP adds it');
  assert.ok(!afterRsvp.includes('Other meet'));
  assert.ok(!afterRsvp.includes('Hidden meet'));

  await bob('POST', '/api/reports', { targetKind: 'community_event', targetId: hidden, reason: 'spam' });
  const queue = (await admin('GET', '/api/reports')).json as { id: string; target_id: string }[];
  const report = queue.find((r) => r.target_id === hidden);
  assert.ok(report, 'the report is in the queue');
  assert.equal((await admin('POST', `/api/reports/${report.id}/resolve`, { action: 'hide' })).status, 200);
  assert.ok(!(await feed(bobToken)).text.includes('Hidden meet'), 'a hidden community event stays out even with an RSVP');
});

test('suspending someone ends their link for good', async () => {
  const token = tokenOf((await bob('POST', '/api/calendar-link')).json.url);
  assert.equal((await feed(token)).status, 200);
  assert.equal((await admin('PATCH', `/api/users/${bobId}`, { banned: true })).status, 200);
  assert.equal((await feed(token)).status, 404);
  await admin('PATCH', `/api/users/${bobId}`, { banned: false });
  assert.equal((await feed(token)).status, 404, 'reinstating does not bring it back');
});
