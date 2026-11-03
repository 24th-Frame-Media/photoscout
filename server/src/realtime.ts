import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { db } from './db.js';
import { originAllowed, readCookie, SESSION_COOKIE } from './auth.js';
import { hashOf, onSessionsRevoked, sessionUser } from './authStore.js';
import { publicUrl } from './oauth.js';
import { parseClientMessage, type ClientMessage } from './wsMessages.js';

/**
 * The one WebSocket endpoint, `/ws`: the chat room's live delivery.
 * Everything the REST routes decide about who someone is still holds here, because the socket is opened with the same session cookie and
 * checked again on a timer, and ended the moment a session is.
 */

export const WS_PATH = '/ws';
/** A few KB: the biggest honest message is a short control frame. */
export const MAX_MESSAGE_BYTES = 4096;
const MAX_SOCKETS_PER_USER = 5;
const MAX_SOCKETS = 2000;
/** Ten messages at once, then five a second. */
const BUCKET = 10;
const REFILL_PER_SECOND = 5;
/** More messages than this refused inside ten seconds and the socket is closed on the sender. */
const FLOOD_DROPS = 50;

/** Close codes in the private range, so a client can tell why it was dropped and not retry in vain. */
export const CLOSE_SESSION_ENDED = 4401;
export const CLOSE_FLOODING = 1008;

interface Conn {
  ws: WebSocket;
  userId: string;
  token: string;
  tokenHash: string;
  alive: boolean;
  tokens: number;
  refilledAt: number;
  drops: number;
  dropsSince: number;
  chat: boolean;
}

export interface RealtimeOptions {
  heartbeatMs?: number;
}

const conns = new Set<Conn>();
const byUser = new Map<string, Set<Conn>>();

const send = (conn: Conn, message: unknown): void => {
  // A stalled phone must not accumulate an unbounded queue of chat.
  if (conn.ws.bufferedAmount > 256 * 1024) { conn.ws.terminate(); return; }
  if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(message));
};
function reject(socket: Duplex, status: number, reason: string): void {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function close(conn: Conn, code: number, reason: string): void {
  try { conn.ws.close(code, reason); } catch { conn.ws.terminate(); }
}

/** Stop one user's sockets: for a ban or a deleted account. */
function evictUser(userId: string): void {
  for (const conn of [...(byUser.get(userId) ?? [])]) close(conn, CLOSE_SESSION_ENDED, 'Session ended');
  // Their chat lines are hidden from a read; tell the open chat windows to read again.
  chatFeed.refresh();
}

function handle(conn: Conn, m: ClientMessage): void {
  const reply = (message: unknown) => send(conn, message);
  switch (m.t) {
    case 'ping':
      return reply({ t: 'pong' });
    case 'chat.sub':
      conn.chat = true;
      return reply({ t: 'chat.ready' });
    case 'chat.unsub':
      conn.chat = false;
      return;
  }
}

/** A token bucket per socket. Returns whether this message may be acted on. */
function allowed(conn: Conn, now: number): boolean {
  conn.tokens = Math.min(BUCKET, conn.tokens + ((now - conn.refilledAt) / 1000) * REFILL_PER_SECOND);
  conn.refilledAt = now;
  if (conn.tokens >= 1) { conn.tokens -= 1; return true; }
  if (now - conn.dropsSince > 10_000) { conn.dropsSince = now; conn.drops = 0; }
  if (++conn.drops > FLOOD_DROPS) close(conn, CLOSE_FLOODING, 'Slow down');
  return false;
}

/**
 * Attach the WebSocket endpoint to an HTTP server. Returns a function that
 * closes every socket and stops the timers (for tests and a clean shutdown).
 */
export function attachRealtime(server: http.Server, opts: RealtimeOptions = {}): () => void {
  const heartbeatMs = opts.heartbeatMs ?? 30_000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });

  server.on('upgrade', onUpgrade);
  function onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    if (new URL(req.url ?? '/', 'http://x').pathname !== WS_PATH) return void socket.destroy();
    // A browser always says where the page came from. `ws://` is not covered by CORS, so this is the only thing
    // that stops another site's page opening a socket with the visitor's cookie. Same rule as a POST.
    if (!originAllowed('POST', req.headers.origin, publicUrl())) return reject(socket, 403, 'Forbidden');
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    const user = sessionUser(db, token);
    if (!user || !token) return reject(socket, 401, 'Unauthorized');
    if (conns.size >= MAX_SOCKETS || (byUser.get(user.id)?.size ?? 0) >= MAX_SOCKETS_PER_USER) return reject(socket, 429, 'Too Many Requests');
    wss.handleUpgrade(req, socket, head, (ws) => open(ws, user.id, token));
  }

  function open(ws: WebSocket, userId: string, token: string): void {
    const now = Date.now();
    const conn: Conn = { ws, userId, token, tokenHash: hashOf(token), alive: true, tokens: BUCKET, refilledAt: now, drops: 0, dropsSince: now, chat: false };
    conns.add(conn);
    let mine = byUser.get(userId);
    if (!mine) byUser.set(userId, (mine = new Set()));
    mine.add(conn);

    ws.on('pong', () => { conn.alive = true; });
    ws.on('message', (data, isBinary) => {
      if (!sessionUser(db, conn.token)) return close(conn, CLOSE_SESSION_ENDED, 'Session ended');
      conn.alive = true;
      if (isBinary) return close(conn, 1003, 'Text only');
      if (!allowed(conn, Date.now())) return;
      const parsed = parseClientMessage((data as Buffer).toString('utf8'));
      if (!parsed.ok) return send(conn, { t: 'error', error: parsed.error });
      try { handle(conn, parsed.message); } catch (err) { console.error('[ws] handler failed:', (err as Error).message); }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      conns.delete(conn);
      mine!.delete(conn);
      if (mine!.size === 0) byUser.delete(userId);
    });

    send(conn, { t: 'hello', me: userId });
  }

  const unhook = onSessionsRevoked((what) => {
    if ('userId' in what) return evictUser(what.userId);
    for (const conn of [...conns]) if (conn.tokenHash === what.session) close(conn, CLOSE_SESSION_ENDED, 'Session ended');
  });

  // Ping everyone; whoever did not answer the last one is gone. The same pass looks again at each session, which
  // is what ends a socket whose session simply ran out.
  const beat = setInterval(() => {
    for (const conn of [...conns]) {
      if (!sessionUser(db, conn.token)) { close(conn, CLOSE_SESSION_ENDED, 'Session ended'); continue; }
      if (!conn.alive) { conn.ws.terminate(); continue; }
      conn.alive = false;
      try { conn.ws.ping(); } catch { conn.ws.terminate(); }
    }
  }, heartbeatMs);
  beat.unref();

  return () => {
    clearInterval(beat);
    unhook();
    server.off('upgrade', onUpgrade);
    for (const conn of [...conns]) conn.ws.terminate();
    wss.close();
  };
}

/**
 * Live delivery for the chat room. The REST routes in app.ts write the row and
 * then call these; a socket that never subscribed hears nothing, and a client
 * that cannot connect carries on polling.
 */
export const chatFeed = {
  /** A line was posted. `message` is the same JSON the REST list returns. */
  posted(message: unknown): void {
    for (const conn of conns) if (conn.chat) send(conn, { t: 'chat', message });
  },
  /** A line was deleted, by its author or by staff. */
  removed(id: string): void {
    for (const conn of conns) if (conn.chat) send(conn, { t: 'chat.gone', id });
  },
  /** Something changed that a client cannot work out for itself, such as an author being suspended. */
  refresh(): void {
    for (const conn of conns) if (conn.chat) send(conn, { t: 'chat.refresh' });
  },
};
