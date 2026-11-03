import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoff, CONNECTION_TIMEOUT_MS, HEARTBEAT_MS, LINGER_MS, MAX_WAIT_MS, RealtimeClient, SESSION_ENDED, UNAVAILABLE_AFTER, type Env, type SocketLike } from '../src/realtime/client.js';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closedWith: number | undefined;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  send(data: string) { this.sent.push(data); }
  close(code?: number) { this.closedWith = code; this.readyState = 3; }
  // What the network does.
  hello() { this.readyState = 1; this.onopen?.({}); this.onmessage?.({ data: JSON.stringify({ t: 'hello', me: 'u1' }) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
}

function harness() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const env: Env = {
    open: () => { const s = new FakeSocket(); sockets.push(s); return s; },
    url: () => 'wss://x/ws',
    random: () => 1,
    setTimeout: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimeout: (h) => { (h as { live: boolean }).live = false; },
  };
  const client = new RealtimeClient(env);
  const fire = () => { const t = timers.filter((x) => x.live).pop(); assert.ok(t, 'a timer was set'); t.live = false; t.fn(); return t.ms; };
  return { client, sockets, timers, fire };
}

test('the wait doubles from a second, caps at 30, and is jittered between half and all of it', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((n) => backoff(n, 1)), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(backoff(2, 0), 2000);
  assert.ok(backoff(20, 0.5) <= MAX_WAIT_MS);
});

test('it connects when asked, is open on the hello, and reconnects after a drop with a growing wait', () => {
  const { client, sockets, fire } = harness();
  const statuses: string[] = [];
  client.onStatus((s) => statuses.push(s));
  const release = client.acquire();
  assert.equal(sockets.length, 1);
  sockets[0].hello();
  assert.equal(client.status, 'open');
  assert.equal(client.send({ t: 'chat.sub' }), true);
  assert.deepEqual(sockets[0].sent, ['{"t":"chat.sub"}']);

  sockets[0].drop();
  assert.equal(client.status, 'retrying');
  assert.equal(client.send({ t: 'chat.sub' }), false, 'nothing is queued while it is down');
  assert.equal(fire(), 1000);
  assert.equal(sockets.length, 2);
  sockets[1].drop(); // never opened
  assert.equal(fire(), 1000);
  sockets[2].drop();
  assert.equal(fire(), 2000);
  sockets[3].hello();
  assert.equal(client.status, 'open');
  assert.deepEqual(statuses.slice(0, 4), ['connecting', 'open', 'retrying', 'connecting']);
  release();
});

test('after a few failures in a row the page is told to poll, and it is still trying', () => {
  const { client, sockets, fire } = harness();
  client.acquire();
  for (let i = 0; i < UNAVAILABLE_AFTER; i++) { sockets[i].drop(); if (i < UNAVAILABLE_AFTER - 1) fire(); }
  assert.equal(client.status, 'unavailable');
  fire();
  assert.equal(sockets.length, UNAVAILABLE_AFTER + 1, 'it keeps trying');
  sockets[UNAVAILABLE_AFTER].hello();
  assert.equal(client.status, 'open', 'and recovers');
});

test('a session that has ended is not retried', () => {
  const { client, sockets, timers } = harness();
  client.acquire();
  sockets[0].hello();
  sockets[0].drop(SESSION_ENDED);
  assert.equal(client.status, 'ended');
  assert.equal(timers.filter((t) => t.live).length, 0);
});

test('the socket outlives a page change by a moment and then goes', () => {
  const { client, sockets, timers, fire } = harness();
  const first = client.acquire();
  sockets[0].hello();
  first();
  const second = client.acquire(); // the next page, straight away
  assert.equal(sockets.length, 1, 'no reconnect');
  assert.equal(timers.filter((t) => t.live && t.ms === LINGER_MS).length, 0, 'and the pending close was cancelled');
  second();
  assert.equal(fire(), LINGER_MS);
  assert.equal(sockets[0].closedWith, undefined);
  assert.equal(sockets[0].readyState, 3);
  assert.equal(client.status, 'idle');
});

test('messages go to listeners, and garbage is ignored', () => {
  const { client, sockets } = harness();
  const got: string[] = [];
  client.onMessage((m) => got.push(m.t));
  client.acquire();
  sockets[0].hello();
  sockets[0].onmessage?.({ data: 'nonsense' });
  sockets[0].onmessage?.({ data: JSON.stringify({ t: 'chat.gone', id: 'x' }) });
  assert.deepEqual(got, ['hello', 'chat.gone']);
});

test('stalled handshakes and half-open connections time out and reconnect', () => {
  const { client, sockets, fire } = harness();
  client.acquire();
  assert.equal(fire(), CONNECTION_TIMEOUT_MS);
  assert.equal(client.status, 'retrying');
  assert.equal(sockets[0].readyState, 3);
  fire();
  sockets[1].hello();
  assert.equal(fire(), HEARTBEAT_MS);
  assert.deepEqual(JSON.parse(sockets[1].sent[0]), { t: 'ping' });
  assert.equal(fire(), CONNECTION_TIMEOUT_MS);
  assert.equal(client.status, 'retrying');
  fire();
  sockets[2].hello();
  client.reconnect();
  assert.equal(sockets[2].readyState, 3);
  assert.equal(sockets.length, 4);
  sockets[2].onmessage?.({ data: JSON.stringify({ t: 'hello', me: 'stale', rooms: [] }) });
  assert.equal(client.status, 'connecting', 'old socket cannot overwrite the new connection');
});

test('a heartbeat reply keeps the connection alive without leaking timers', () => {
  const { client, sockets, timers, fire } = harness();
  const release = client.acquire();
  sockets[0].hello();
  fire();
  sockets[0].onmessage?.({ data: '{"t":"pong"}' });
  assert.equal(timers.filter((t) => t.live).length, 1);
  assert.equal(timers.find((t) => t.live)!.ms, HEARTBEAT_MS);
  release();
  fire();
  assert.equal(timers.filter((t) => t.live).length, 0);
});
