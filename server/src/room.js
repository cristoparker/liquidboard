/* Realtime room for one board (a Durable Object, one instance per board id).
   Everyone who has the board open keeps a WebSocket here. The room only relays short-lived signals:
     cur  — a person's cursor position (world coordinates)
     mv   — cards someone is dragging right now (positions)
     end  — they let go (final positions)
     sel  — what they have selected (so others see who works on what)
   plus, from the server itself:
     rev  — the board was saved (new rev): pull it now
   Board content is never stored here; it stays in D1 and goes through the normal versioned PUT.
   Uses the hibernation API, so an idle room costs nothing. */
import { DurableObject } from 'cloudflare:workers';

const COLORS = ['#e5484d', '#f08c00', '#2f9e44', '#12a594', '#378add', '#7c4dff', '#d6409f', '#8e4ec6', '#0090ff', '#e54666'];
const MAX_MSG = 16 * 1024;            // bytes per message
const MAX_RATE = 60;                  // messages per second per connection (cursor ~20/s + drags)
const MAX_PEERS = 50;

const colorFor = uid => { let h = 0; for (const c of String(uid)) h = (h * 31 + c.charCodeAt(0)) | 0; return COLORS[Math.abs(h) % COLORS.length]; };
const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 10) / 10 : 0);
const sid = () => Math.random().toString(36).slice(2, 10);

export class BoardRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rate = new Map();            // ws -> {t, n}; in memory only (fine to reset when the room hibernates)
    // keep-alive pings are answered without waking the room
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  peers() {
    return this.ctx.getWebSockets().map(ws => ({ ws, p: ws.deserializeAttachment() })).filter(x => x.p);
  }

  send(ws, msg) { try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch (_) {} }

  broadcast(msg, exceptSid) {
    const data = JSON.stringify(msg);
    for (const { ws, p } of this.peers()) if (p.sid !== exceptSid) this.send(ws, data);
  }

  async fetch(req) {
    const url = new URL(req.url);

    // internal: the Worker tells us the board was saved
    if (url.pathname.endsWith('/notify') && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      this.broadcast({ t: 'rev', rev: Number(b.rev) || 0, by: String(b.by || ''), name: String(b.name || '').slice(0, 80), deleted: !!b.deleted });
      if (b.deleted) for (const { ws } of this.peers()) this.dismiss(ws, 4004, 'deleted');
      return new Response('ok');
    }
    // internal: someone's access changed: drop connections of people who lost it
    if (url.pathname.endsWith('/kick') && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      for (const { ws, p } of this.peers()) if (p.uid === b.uid) this.dismiss(ws, 4003, 'access');
      return new Response('ok');
    }

    if (req.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    let who;
    try { who = JSON.parse(req.headers.get('x-lb-peer') || ''); } catch (_) { return new Response('bad peer', { status: 400 }); }
    if (this.peers().length >= MAX_PEERS) return new Response('Room is full', { status: 503 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const me = {
      sid: sid(), uid: who.id, name: String(who.name || '').slice(0, 60), avatar: String(who.avatar || '').slice(0, 300),
      role: who.role, color: colorFor(who.id), client: who.client === 'desktop' ? 'desktop' : 'web', at: Date.now()
    };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(me);

    const others = this.peers().filter(x => x.p.sid !== me.sid).map(x => pub(x.p));
    this.send(server, { t: 'hello', self: pub(me), peers: others, now: Date.now() });
    this.broadcast({ t: 'join', peer: pub(me) }, me.sid);

    const headers = {};
    if (req.headers.get('x-lb-protocol')) headers['sec-websocket-protocol'] = req.headers.get('x-lb-protocol');
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws, data) {
    const me = ws.deserializeAttachment();
    if (!me) return;
    if (typeof data !== 'string' || data.length > MAX_MSG) return;
    // simple per-connection rate limit
    const t = Date.now(), r = this.rate.get(ws) || { t, n: 0 };
    if (t - r.t > 1000) { r.t = t; r.n = 0; }
    if (++r.n > MAX_RATE) { this.rate.set(ws, r); return; }
    this.rate.set(ws, r);

    let m;
    try { m = JSON.parse(data); } catch (_) { return; }
    if (!m || typeof m !== 'object') return;
    const ts = num(m.ts);                                   // sender's clock, used by receivers to de-jitter

    if (m.t === 'cur') {
      if (m.hide) return this.broadcast({ t: 'cur', s: me.sid, hide: 1 }, me.sid);
      return this.broadcast({ t: 'cur', s: me.sid, x: num(m.x), y: num(m.y), ts }, me.sid);
    }
    if (m.t === 'sel') {
      const ids = Array.isArray(m.ids) ? m.ids.slice(0, 200).map(String).filter(id => id.length < 40) : [];
      return this.broadcast({ t: 'sel', s: me.sid, ids }, me.sid);
    }
    if (m.t === 'mv' || m.t === 'end') {
      if (me.role === 'viewer') return;                     // viewers can't move things
      const items = Array.isArray(m.items) ? m.items.slice(0, 300)
        .filter(a => Array.isArray(a) && typeof a[0] === 'string' && a[0].length < 40)
        .map(a => [a[0], num(a[1]), num(a[2]), a[3] ? 1 : 0]) : [];
      return this.broadcast({ t: m.t, s: me.sid, items, ts }, me.sid);
    }
    if (m.t === 'bye') { try { ws.close(1000, 'bye'); } catch (_) {} }
  }

  /* tell a client to go away for good (it must not reconnect), then close.
     The explicit "bye" message matters: it reaches the client even if the close handshake is slow. */
  dismiss(ws, code, reason) {
    const me = ws.deserializeAttachment();
    this.send(ws, { t: 'bye', reason });
    if (me) { ws.serializeAttachment(null); this.broadcast({ t: 'leave', s: me.sid }, me.sid); }
    try { ws.close(code, reason); } catch (_) {}
  }

  async webSocketClose(ws) { this.left(ws); }
  async webSocketError(ws) { this.left(ws); }

  left(ws) {
    const me = ws.deserializeAttachment();
    this.rate.delete(ws);
    if (!me) return;
    ws.serializeAttachment(null);
    try { ws.close(1000, 'closed'); } catch (_) {}
    this.broadcast({ t: 'leave', s: me.sid }, me.sid);
  }
}

const pub = p => ({ sid: p.sid, uid: p.uid, name: p.name, avatar: p.avatar, role: p.role, color: p.color, client: p.client });

/* ---- helpers used by the Worker ---- */
export function roomStub(env, boardId) {
  if (!env.ROOMS) return null;
  return env.ROOMS.get(env.ROOMS.idFromName(boardId));
}

/* Fire-and-forget: tell everyone with the board open that it changed. */
export async function notifyRoom(env, boardId, payload) {
  const stub = roomStub(env, boardId);
  if (!stub) return;
  try { await stub.fetch('https://room/notify', { method: 'POST', body: JSON.stringify(payload) }); } catch (e) { console.error('notify room', e); }
}
export async function kickFromRoom(env, boardId, uid) {
  const stub = roomStub(env, boardId);
  if (!stub) return;
  try { await stub.fetch('https://room/kick', { method: 'POST', body: JSON.stringify({ uid }) }); } catch (_) {}
}
