import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Client } from './httpHarness.js';
import { connected, refusal } from './socketHelpers.js';

// A short heartbeat so the dead-socket test does not take half a minute.
const app = await startApp({ ADMIN_IDS: 'discord:900' }, { heartbeatMs: 200 });
const { db } = await import('../src/db.js');
after(() => app.close());

const people: Record<string, Client> = {};
async function person(name: string, id = name): Promise<Client> {
  const c = app.client();
  await app.signIn(c, 'google', { id, name });
  return (people[name] = c);
}
const alice = await person('Alice', '111');
const bob = await person('Bobby', '222');
const carol = await person('Carol', '333');
const admin = app.client();
await app.signIn(admin, 'discord', { id: '900', name: 'Rootuser' });
const idOf = async (c: Client): Promise<string> => (await c('GET', '/api/auth/status')).json.user.id;

test('a socket needs a session cookie and this site as its Origin', async () => {
  assert.equal(await refusal(app.socket(undefined, { cookie: null })), 401, 'no cookie');
  assert.equal(await refusal(app.socket(alice, { cookie: '__Host-ps_session=not-a-real-session' })), 401, 'a made-up session');
  assert.equal(await refusal(app.socket(alice, { origin: 'https://evil.example' })), 403, 'another site');
  assert.equal(await refusal(app.socket(alice, { origin: 'http://photoscout.test' })), 403, 'the right host on the wrong scheme');
  const ok = await connected(app.socket(alice));
  assert.equal(ok.all[0].me, await idOf(alice));
  ok.ws.close();
  // Only /ws is a socket.
  const stray = new (await import('ws')).WebSocket(`${app.base.replace('http', 'ws')}/api/chat`, { headers: { Origin: 'https://photoscout.test' } });
  stray.on('error', () => {});
  assert.equal(await new Promise((r) => stray.once('close', r)), 1006);
});

test('suspending an account, or signing out, closes its sockets', async () => {
  const dave = await person('Dave', '444');
  const eve = await person('Eve', '555');
  const mine = await connected(app.socket(dave));
  const second = await connected(app.socket(dave));
  const evesBox = await connected(app.socket(eve));

  const ban = await admin('PATCH', `/api/users/${await idOf(dave)}`, { banned: true });
  assert.equal(ban.status, 200);
  assert.equal(await mine.closed, 4401);
  assert.equal(await second.closed, 4401);
  assert.equal(await refusal(app.socket(dave)), 401, 'and cannot come back');

  assert.equal(evesBox.ws.readyState, evesBox.ws.OPEN, 'someone else is left alone');
  await eve('POST', '/api/auth/logout');
  assert.equal(await evesBox.closed, 4401);
});

test('a session that just runs out ends its socket at the next heartbeat', async () => {
  const frank = await person('Frank', '666');
  const box = await connected(app.socket(frank));
  db.handle.prepare('DELETE FROM sessions WHERE user_id = ?').run(await idOf(frank));
  assert.equal(await box.closed, 4401);
});

test('a socket that stops answering pings is dropped', async () => {
  const box = await connected(app.socket(alice, { autoPong: false }));
  const code = await Promise.race([box.closed, new Promise<string>((r) => setTimeout(() => r('still open'), 3000))]);
  assert.equal(code, 1006);
});

test('a flood is dropped, then the socket is closed; big, binary and malformed messages are refused', async () => {
  const c = await connected(app.socket(carol));
  c.ws.send('not json');
  assert.match((await c.next((m) => m.t === 'error')).error, /JSON/);
  c.ws.send(JSON.stringify({ t: 'nope' }));
  assert.match((await c.next((m) => m.t === 'error')).error, /Unknown message/);
  assert.equal(c.ws.readyState, c.ws.OPEN, 'bad messages alone do not end the socket');

  const flood = await connected(app.socket(carol));
  for (let i = 0; i < 300; i++) flood.ws.send('{"t":"nope"}');
  assert.equal(await flood.closed, 1008);
  const answered = flood.all.filter((m) => m.t === 'error').length;
  assert.ok(answered >= 10 && answered <= 15, `${answered} of 300 were answered; the rest were dropped`);

  const big = await connected(app.socket(carol));
  big.ws.send(JSON.stringify({ t: 'ping', pad: 'x'.repeat(5000) }));
  assert.equal(await big.closed, 1009);

  const bin = await connected(app.socket(carol));
  bin.ws.send(Buffer.from([1, 2, 3]));
  assert.equal(await bin.closed, 1003);
  c.ws.close();
});

test('a chat line is pushed to the sockets that subscribed, and so is its removal', async () => {
  const listener = await connected(app.socket(bob));
  const deaf = await connected(app.socket(carol));
  listener.send({ t: 'chat.sub' });
  await listener.next((m) => m.t === 'chat.ready');

  const posted = await alice('POST', '/api/chat', { body: 'Anyone at the lookout?' });
  assert.equal(posted.status, 201);
  const pushed = await listener.next((m) => m.t === 'chat');
  assert.deepEqual(pushed.message, posted.json);
  assert.equal(await deaf.quietly((m) => m.t === 'chat'), 0, 'not subscribed, not told');

  assert.equal((await alice('DELETE', `/api/chat/${posted.json.id}`)).status, 200);
  assert.equal((await listener.next((m) => m.t === 'chat.gone')).id, posted.json.id);

  // A line a moderator hides on a report goes the same way.
  const rude = await alice('POST', '/api/chat', { body: 'something rude' });
  await listener.next((m) => m.t === 'chat' && m.message.id === rude.json.id);
  const filed = await bob('POST', '/api/reports', { targetKind: 'chat', targetId: rude.json.id, reason: 'rude' });
  assert.equal(filed.status, 201);
  const queue = await admin('GET', '/api/reports');
  const report = queue.json.find((r: { target_id: string }) => r.target_id === rude.json.id);
  assert.equal((await admin('POST', `/api/reports/${report.id}/resolve`, { action: 'hide' })).status, 200);
  assert.equal((await listener.next((m) => m.t === 'chat.gone')).id, rude.json.id);

  // Unsubscribed, the socket hears nothing more.
  listener.send({ t: 'chat.unsub' });
  await new Promise((r) => setTimeout(r, 100));
  await alice('POST', '/api/chat', { body: 'still here' });
  assert.equal(await listener.quietly((m) => m.t === 'chat', 300), 0);
  listener.ws.close(); deaf.ws.close();
});

test('history over REST still holds the thirty-minute window the socket does not replace', async () => {
  const bodies = (await bob('GET', '/api/chat')).json.map((m: { body: string }) => m.body);
  assert.ok(bodies.includes('still here'));
  assert.ok(!bodies.includes('something rude'));
});
