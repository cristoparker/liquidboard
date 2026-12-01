/* End-to-end smoke test for the Worker API.
   Run against `npm run dev:web` (needs ADMIN_TOKEN in .dev.vars):
     node scripts/api-smoke-test.mjs http://localhost:8787 <ADMIN_TOKEN> */
const BASE = (process.argv[2] || 'http://localhost:8787').replace(/\/+$/, '');
const ADMIN = process.argv[3] || '';
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };

async function call(method, path, { body, cookie, token, client = 'web', headers = {} } = {}) {
  const h = { ...headers };
  if (client) h['x-lb-client'] = client;
  if (body !== undefined) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  if (token) h.authorization = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  let data = null; try { data = await r.json(); } catch (_) {}
  return { status: r.status, data, headers: r.headers };
}

const email = `t${Date.now()}@example.com`, pw = 'correct horse battery';
console.log('auth');
let r = await call('POST', '/api/auth/register', { body: { email, password: pw, name: 'Tester' }, client: '' });
ok(r.status === 403 && r.data.error === 'csrf', 'write without X-LB-Client is rejected', r);
r = await call('POST', '/api/auth/register', { body: { email, password: 'short' } });
ok(r.status === 400 && r.data.error === 'weak_password', 'short password rejected', r);
r = await call('POST', '/api/auth/register', { body: { email, password: pw, name: 'Tester' } });
ok(r.status === 201 && r.data.user.email === email, 'register', r);
const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
ok(/^lb_session=/.test(cookie) && /HttpOnly/i.test(r.headers.get('set-cookie')), 'web gets HttpOnly session cookie');
ok(!r.data.token, 'web response has no raw token');
r = await call('POST', '/api/auth/register', { body: { email, password: pw } });
ok(r.status === 409, 'duplicate email rejected', r);
r = await call('GET', '/api/auth/me', { cookie });
ok(r.data.user && r.data.user.email === email, 'me with cookie', r);
r = await call('POST', '/api/auth/login', { body: { email, password: 'wrong password' } });
ok(r.status === 401, 'wrong password', r);
r = await call('POST', '/api/auth/login', { body: { email, password: pw }, client: 'desktop/0.1.0-beta.1/win32' });
ok(r.status === 200 && r.data.token, 'desktop login returns bearer token', r);
const token = r.data.token;
r = await call('GET', '/api/auth/me', { token, client: 'desktop/0.1.0-beta.1/win32' });
ok(r.data.user && r.data.user.email === email, 'me with bearer token', r);
r = await call('POST', '/api/auth/register', { body: { email: 'x@example.com', password: pw }, headers: { origin: 'https://evil.example' } });
ok(r.status === 403 && r.data.error === 'csrf', 'foreign Origin rejected', r);
r = await call('OPTIONS', '/api/boards', { headers: { origin: 'app://liquid', 'access-control-request-method': 'PUT' } });
ok(r.headers.get('access-control-allow-origin') === 'app://liquid', 'CORS allows desktop origin');

console.log('boards');
r = await call('GET', '/api/boards');
ok(r.status === 401, 'boards need auth', r);
const st1 = { cards: [{ id: 'c1', type: 'card', x: 10, y: 20, title: 'হ্যালো', blocks: [] }], links: [], view: { x: 0, y: 0, k: 1 } };
r = await call('PUT', '/api/boards/bTest1', { cookie, body: { baseRev: 0, name: 'Board one', updated: Date.now(), state: st1 } });
ok(r.status === 200 && r.data.rev === 1, 'create board (web)', r);
r = await call('GET', '/api/boards/bTest1', { token, client: 'desktop/0.1.0-beta.1/win32' });
ok(r.status === 200 && r.data.state.cards[0].title === 'হ্যালো' && r.data.name === 'Board one', 'read board from desktop', r);
r = await call('PUT', '/api/boards/bTest1', { token, client: 'desktop/0.1.0-beta.1/win32', body: { baseRev: 1, name: 'Board one', state: { ...st1, cards: [] } } });
ok(r.status === 200 && r.data.rev === 2, 'desktop edits board', r);
r = await call('PUT', '/api/boards/bTest1', { cookie, body: { baseRev: 1, name: 'stale', state: st1 } });
ok(r.status === 409 && r.data.server && r.data.server.rev === 2 && r.data.server.state.cards.length === 0, 'stale write -> 409 with server copy', r);
r = await call('PUT', '/api/boards/bTest1', { cookie, body: { baseRev: 2, name: 'Renamed' } });
ok(r.status === 200 && r.data.rev === 3, 'rename only', r);
const since = (await call('GET', '/api/boards', { cookie })).data.now;
const big = { cards: Array.from({ length: 3 }, (_, i) => ({ id: 'g' + i, type: 'gallery', x: i, y: i, images: [{ id: 'i' + i, src: 'data:image/jpeg;base64,' + 'A'.repeat(450_000) }] })), links: [] };
r = await call('PUT', '/api/boards/bBig', { cookie, body: { baseRev: 0, name: 'Big', state: big } });
ok(r.status === 200 && r.data.size > 1_300_000, 'multi-chunk board (~1.35 MB) saved', r);
r = await call('GET', '/api/boards/bBig', { cookie });
ok(r.status === 200 && r.data.state.cards[2].images[0].src.length === big.cards[2].images[0].src.length, 'multi-chunk board reads back intact');
r = await call('GET', '/api/boards?since=' + since, { cookie });
ok(r.data.boards.length === 1 && r.data.boards[0].id === 'bBig', 'incremental pull returns only changed boards', r.data);
r = await call('DELETE', '/api/boards/bBig', { cookie, body: {} });
ok(r.status === 200, 'delete board', r);
r = await call('GET', '/api/boards?since=' + since, { cookie });
ok(r.data.boards.some(b => b.id === 'bBig' && b.deleted), 'tombstone visible to other devices', r.data);
r = await call('GET', '/api/boards', { cookie });
ok(!r.data.boards.some(b => b.id === 'bBig'), 'full list hides deleted boards', r.data);
r = await call('PUT', '/api/boards/bad id!', { cookie, body: { baseRev: 0, state: st1 } });
ok(r.status === 400, 'bad board id rejected', r);
r = await call('PUT', '/api/boards/bX', { cookie, body: { baseRev: 0, state: { nope: 1 } } });
ok(r.status === 400, 'invalid board state rejected', r);

console.log('desktop updates');
r = await call('GET', '/api/app/version?platform=win32&version=0.1.0-beta.1');
ok(r.status === 200 && r.data.required === false, 'no policy yet -> not required', r);
if (ADMIN) {
  r = await call('POST', '/api/admin/releases', { body: { version: '0.1.0' }, client: 'x', token: 'nope' });
  ok(r.status === 401, 'admin endpoint needs token', r);
  r = await call('POST', '/api/admin/releases', { body: { platform: '*', version: '0.1.0', notes: 'Stable!' }, token: ADMIN, client: 'release-script' });
  ok(r.status === 200 && r.data.minVersion === '0.1.0', 'publish forced release 0.1.0', r);
  r = await call('GET', '/api/app/version?platform=win32&version=0.1.0-beta.1');
  ok(r.data.required === true && r.data.updateAvailable === true && r.data.notes === 'Stable!', 'beta.1 must update to 0.1.0', r);
  r = await call('GET', '/api/boards', { token, client: 'desktop/0.1.0-beta.1/win32' });
  ok(r.status === 426 && r.data.error === 'update_required', 'outdated desktop is blocked from the API (426)', r);
  r = await call('GET', '/api/boards', { token, client: 'desktop/0.1.0/win32' });
  ok(r.status === 200, 'updated desktop allowed', r);
  r = await call('GET', '/api/boards', { cookie });
  ok(r.status === 200, 'web unaffected by desktop policy', r);
  r = await call('POST', '/api/admin/releases', { body: { platform: '*', version: '0.0.1', force: false, minVersion: '0.0.0' }, token: ADMIN, client: 'release-script' });
  ok(r.status === 200, 'reset policy', r);
}

console.log('logout');
r = await call('POST', '/api/auth/logout', { cookie, body: {} });
ok(r.status === 200, 'logout', r);
r = await call('GET', '/api/auth/me', { cookie });
ok(r.data.user === null, 'session gone after logout', r);
r = await call('DELETE', '/api/auth/me', { token, client: 'desktop/0.1.0/win32', body: { password: pw } });
ok(r.status === 200, 'delete account', r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
