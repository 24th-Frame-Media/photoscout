/**
 * What a client may say on the socket, checked before anything acts on it.
 * Every message is one JSON object with a `t` that names it; anything else
 * refuses the whole message.
 */

export type ClientMessage =
  | { t: 'ping' }
  | { t: 'chat.sub' }
  | { t: 'chat.unsub' };

export type ParsedMessage = { ok: true; message: ClientMessage } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseClientMessage(raw: string): ParsedMessage {
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return { ok: false, error: 'Messages are JSON' }; }
  if (!isObject(o) || typeof o.t !== 'string') return { ok: false, error: 'Expected an object with a t' };
  switch (o.t) {
    case 'ping':
      return { ok: true, message: { t: 'ping' } };
    case 'chat.sub':
    case 'chat.unsub':
      return { ok: true, message: { t: o.t } };
    default:
      return { ok: false, error: 'Unknown message' };
  }
}
