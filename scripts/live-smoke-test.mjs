/* Realtime room test: two people on one shared board.
   Run against `npm run dev:web`:  node scripts/live-smoke-test.mjs http://127.0.0.1:8787 */
const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const WSB = BASE.replace(/^http/, 'ws');
const D = 'desktop/99.0.0/win32';
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, x !== undefined ? JSON.stringify(x).slice(0, 300) : ''); } };
const j = async (m, p, b, t) => { const r = await fetch(BASE + p, { method: m, headers: { 'x-lb-client': D, 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b && JSON.stringify(b) }); let d = null; try { d = await r.json(); } catch (_) {} return { status: r.status, data: d }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function open(id, token) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`${WSB}/api/boards/${id}/live`, ['lb', token]);
    const box = { ws, msgs: [], closed: null };
    ws.onmessage = e => { if (e.data !== 'pong') box.msgs.push(JSON.parse(e.data)); };
    ws.onclose = e => { box.closed = e.code; };
    ws.onopen = () => res(box);
    ws.onerror = () => rej(new Error('ws error'));
    setTimeout(() => rej(new Error('ws timeout')), 8000);
  });
}
const waitFor = async (box, pred, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const m = box.msgs.find(pred); if (m) return m; await sleep(30); } return null; };

const stamp = Date.now(), pw = 'correct horse battery';
const a = (await j('POST', '/api/auth/register', { email: `la${stamp}@example.com`, password: pw, name: 'Ana Live' })).data;
const b = (await j('POST', '/api/auth/register', { email: `lb${stamp}@example.com`, password: pw, name: 'Ben Live' })).data;
const c = (await j('POST', '/api/auth/register', { email: `lc${stamp}@example.com`, password: pw, name: 'Cy Live' })).data;
const id = 'bLive' + stamp.toString(36);
const st = { cards: [{ id: 'k1', type: 'card', x: 0, y: 0, title: 'x', blocks: [] }], links: [] };
await j('PUT', '/api/boards/' + id, { baseRev: 0, name: 'Live', state: st }, a.token);
await j('POST', `/api/boards/${id}/access`, { email: `lb${stamp}@example.com`, role: 'editor' }, a.token);
await j('POST', `/api/boards/${id}/access`, { email: `lc${stamp}@example.com`, role: 'viewer' }, a.token);

console.log('access');
const outsider = (await j('POST', '/api/auth/register', { email: `lo${stamp}@example.com`, password: pw, name: 'Out' })).data;
let refused = false;
try { const x = await open(id, outsider.token); await sleep(300); refused = x.closed !== null; } catch (_) { refused = true; }
ok(refused, 'someone without access cannot join the room');
refused = false;
try { await open(id, 'not-a-real-token'); } catch (_) { refused = true; }
ok(refused, 'bad token cannot join');
const http = await import(BASE.startsWith('https') ? 'node:https' : 'node:http');
const r0 = await new Promise(res => {
  const rq = http.request(`${BASE}/api/boards/${id}/live`, { headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13', origin: 'https://evil.example' } });
  rq.on('response', r => { res(r.statusCode); r.resume(); });
  rq.on('upgrade', () => res(101));
  rq.on('error', () => res(0));
  rq.end();
});
ok(r0 === 403, 'cookie socket from a foreign Origin is refused', r0);

console.log('presence');
const A = await open(id, a.token);
const hA = await waitFor(A, m => m.t === 'hello');
ok(hA && hA.self.name === 'Ana Live' && hA.peers.length === 0, 'first person gets hello with no peers', hA);
const B = await open(id, b.token);
const hB = await waitFor(B, m => m.t === 'hello');
ok(hB && hB.peers.length === 1 && hB.peers[0].name === 'Ana Live' && hB.peers[0].color, 'second person sees the first (with a color)', hB);
const join = await waitFor(A, m => m.t === 'join');
ok(join && join.peer.name === 'Ben Live' && join.peer.role === 'editor', 'first person is told someone joined', join);

console.log('cursors + live drag');
B.ws.send(JSON.stringify({ t: 'cur', x: 120.456, y: -40, ts: Date.now() }));
const cur = await waitFor(A, m => m.t === 'cur');
ok(cur && cur.x === 120.5 && cur.y === -40 && cur.s === hB.self.sid && cur.ts > 0, 'cursor relayed (rounded, with sender + timestamp)', cur);
ok(!B.msgs.some(m => m.t === 'cur'), 'sender does not get its own cursor back');
B.ws.send(JSON.stringify({ t: 'mv', items: [['k1', 300, 200, 0]], ts: Date.now() }));
const mv = await waitFor(A, m => m.t === 'mv');
ok(mv && mv.items[0][0] === 'k1' && mv.items[0][1] === 300, 'card drag relayed', mv);
B.ws.send(JSON.stringify({ t: 'sel', ids: ['k1'] }));
ok(!!(await waitFor(A, m => m.t === 'sel' && m.ids[0] === 'k1')), 'selection relayed');

const Cv = await open(id, c.token);
await waitFor(Cv, m => m.t === 'hello');
Cv.ws.send(JSON.stringify({ t: 'mv', items: [['k1', 999, 999, 0]], ts: Date.now() }));
Cv.ws.send(JSON.stringify({ t: 'cur', x: 1, y: 2, ts: Date.now() }));
await waitFor(A, m => m.t === 'cur' && m.x === 1);
ok(!A.msgs.some(m => m.t === 'mv' && m.items[0][1] === 999), 'viewer cannot move cards for others');
ok(A.msgs.some(m => m.t === 'cur' && m.x === 1), 'viewer cursor is still shown');

console.log('save notices');
const cur2 = (await j('GET', '/api/boards/' + id, null, b.token)).data;
const put = await j('PUT', '/api/boards/' + id, { baseRev: cur2.rev, name: 'Live', state: { ...st, cards: [{ ...st.cards[0], x: 300, y: 200 }] } }, b.token);
const rev = await waitFor(A, m => m.t === 'rev' && m.rev === put.data.rev);
ok(!!rev && rev.by === b.user.id, 'everyone gets a "rev" notice when the board is saved', rev);

console.log('access removed');
await j('DELETE', `/api/boards/${id}/access`, { userId: c.user.id }, a.token);
ok(!!(await waitFor(Cv, m => m.t === 'bye' && m.reason === 'access')), 'removing someone’s access tells their socket to leave (bye)');
B.ws.close();
ok(!!(await waitFor(A, m => m.t === 'leave' && m.s === hB.self.sid)), 'others are told when someone leaves');

console.log('board deleted');
await j('DELETE', '/api/boards/' + id, {}, a.token);
ok(!!(await waitFor(A, m => m.t === 'bye' && m.reason === 'deleted')), 'deleting the board tells everyone to leave (bye)');

for (const u of [a, b, c, outsider]) await j('DELETE', '/api/auth/me', { password: pw }, u.token);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
