/* End-to-end smoke test for the Worker API.
   Run against `npm run dev:web` (needs ADMIN_TOKEN in .dev.vars):
     node scripts/api-smoke-test.mjs http://localhost:8787 <ADMIN_TOKEN> */
const BASE = (process.argv[2] || 'http://localhost:8787').replace(/\/+$/, '');
const ADMIN = process.argv[3] || '';
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); } };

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
const S = Date.now().toString(36);
const D = 'desktop/0.2.0/win32';
const email = `a${S}@example.com`, emailB = `b${S}@example.com`, emailC = `c${S}@example.com`, pw = 'correct horse battery';

console.log('auth');
let r = await call('POST', '/api/auth/register', { body: { email, password: pw, name: 'Alice' }, client: '' });
ok(r.status === 403 && r.data.error === 'csrf', 'write without X-LB-Client is rejected', r);
r = await call('POST', '/api/auth/register', { body: { email, password: 'short' } });
ok(r.status === 400 && r.data.error === 'weak_password', 'short password rejected', r);
r = await call('POST', '/api/auth/register', { body: { email, password: pw, name: 'Alice' } });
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
r = await call('POST', '/api/auth/login', { body: { email, password: pw }, client: D });
ok(r.status === 200 && r.data.token, 'desktop login returns bearer token', r);
const token = r.data.token;
r = await call('GET', '/api/auth/me', { token, client: D });
ok(r.data.user && r.data.user.email === email, 'me with bearer token', r);
r = await call('POST', '/api/auth/register', { body: { email: 'x@example.com', password: pw }, headers: { origin: 'https://evil.example' } });
ok(r.status === 403 && r.data.error === 'csrf', 'foreign Origin rejected', r);
r = await call('OPTIONS', '/api/boards', { headers: { origin: 'app://liquid', 'access-control-request-method': 'PUT' } });
ok(r.headers.get('access-control-allow-origin') === 'app://liquid', 'CORS allows desktop origin');
r = await call('GET', '/api/auth/sessions', { cookie });
ok(r.status === 200 && r.data.sessions.length === 2 && r.data.sessions.some(s => s.current), 'sessions list shows 2 devices', r);
r = await call('PATCH', '/api/auth/me', { cookie, body: { name: 'Alice A.' } });
ok(r.status === 200 && r.data.user.name === 'Alice A.', 'rename profile', r);

console.log('boards');
const b1 = 'bOne' + S, bBig = 'bBig' + S;
r = await call('GET', '/api/boards');
ok(r.status === 401, 'boards need auth', r);
const st1 = { cards: [{ id: 'c1', type: 'card', x: 10, y: 20, title: 'হ্যালো', blocks: [] }], links: [], view: { x: 0, y: 0, k: 1 } };
r = await call('PUT', '/api/boards/' + b1, { cookie, body: { baseRev: 0, name: 'Board one', updated: Date.now(), state: st1 } });
ok(r.status === 200 && r.data.rev === 1 && r.data.role === 'owner', 'create board (web)', r);
r = await call('GET', '/api/boards/' + b1, { token, client: D });
ok(r.status === 200 && r.data.state.cards[0].title === 'হ্যালো' && r.data.name === 'Board one', 'read board from desktop', r);
r = await call('GET', `/api/boards/${b1}?rev=1`, { token, client: D });
ok(r.status === 200 && r.data.unchanged === true, 'cheap poll: ?rev= unchanged', r);
r = await call('PUT', '/api/boards/' + b1, { token, client: D, body: { baseRev: 1, name: 'Board one', state: { ...st1, cards: [] } } });
ok(r.status === 200 && r.data.rev === 2, 'desktop edits board', r);
r = await call('PUT', '/api/boards/' + b1, { cookie, body: { baseRev: 1, name: 'stale', state: st1 } });
ok(r.status === 409 && r.data.server && r.data.server.rev === 2 && r.data.server.state.cards.length === 0, 'stale write -> 409 with server copy', r);
r = await call('PUT', '/api/boards/' + b1, { cookie, body: { baseRev: 2, name: 'Renamed' } });
ok(r.status === 200 && r.data.rev === 3, 'rename only', r);
const big = { cards: Array.from({ length: 3 }, (_, i) => ({ id: 'g' + i, type: 'gallery', x: i, y: i, images: [{ id: 'i' + i, src: 'data:image/jpeg;base64,' + 'A'.repeat(450_000) }] })), links: [] };
r = await call('PUT', '/api/boards/' + bBig, { cookie, body: { baseRev: 0, name: 'Big', state: big } });
ok(r.status === 200 && r.data.size > 1_300_000, 'multi-chunk board (~1.35 MB) saved', r);
r = await call('GET', '/api/boards/' + bBig, { cookie });
ok(r.status === 200 && r.data.state.cards[2].images[0].src.length === big.cards[2].images[0].src.length, 'multi-chunk board reads back intact');
r = await call('GET', '/api/boards', { cookie });
ok(r.data.boards.length === 2 && r.data.boards.every(b => b.role === 'owner'), 'list shows my 2 boards', r.data);
r = await call('DELETE', '/api/boards/' + bBig, { cookie, body: {} });
ok(r.status === 200, 'delete board', r);
r = await call('GET', '/api/boards', { cookie });
ok(!r.data.boards.some(b => b.id === bBig), 'deleted board leaves the list', r.data);
r = await call('PUT', '/api/boards/' + bBig, { cookie, body: { baseRev: r.data.boards.length ? 1 : 1, state: big } });
ok(r.status === 409 && r.data.server && r.data.server.state === null, 'stale edit of a deleted board -> 409 tombstone', r);
r = await call('PUT', '/api/boards/bad id!', { cookie, body: { baseRev: 0, state: st1 } });
ok(r.status === 400, 'bad board id rejected', r);
r = await call('PUT', '/api/boards/bX' + S, { cookie, body: { baseRev: 0, state: { nope: 1 } } });
ok(r.status === 400, 'invalid board state rejected', r);

console.log('sharing');
r = await call('POST', '/api/auth/register', { body: { email: emailB, password: pw, name: 'Bob' } });
const cookieB = (r.headers.get('set-cookie') || '').split(';')[0];
ok(r.status === 201, 'second user registers', r);
r = await call('GET', '/api/boards/' + b1, { cookie: cookieB });
ok(r.status === 404, 'not shared yet -> 404 for Bob', r);
r = await call('PUT', '/api/boards/' + b1, { cookie: cookieB, body: { baseRev: 0, state: st1 } });
ok(r.status === 403 && r.data.error === 'no_access', 'Bob cannot claim Alice’s board id', r);
r = await call('POST', `/api/boards/${b1}/access`, { cookie: cookieB, body: { email: emailB, role: 'editor' } });
ok(r.status === 404, 'Bob cannot share a board he can’t see', r);
r = await call('POST', `/api/boards/${b1}/access`, { cookie, body: { email: emailB, role: 'viewer' } });
ok(r.status === 200 && r.data.people.some(p => p.email === emailB && p.role === 'viewer'), 'Alice shares with Bob as viewer', r);
r = await call('GET', '/api/boards', { cookie: cookieB });
ok(r.data.boards.some(b => b.id === b1 && b.role === 'viewer' && b.owner.name), 'Bob sees it as viewer, with owner name', r.data);
r = await call('PUT', '/api/boards/' + b1, { cookie: cookieB, body: { baseRev: 3, state: st1 } });
ok(r.status === 403 && r.data.error === 'read_only', 'viewer cannot edit', r);
r = await call('POST', `/api/boards/${b1}/access`, { cookie, body: { email: emailB, role: 'editor' } });
ok(r.status === 200, 'Alice makes Bob an editor', r);
r = await call('PUT', '/api/boards/' + b1, { cookie: cookieB, body: { baseRev: 3, name: 'Renamed', state: st1 } });
ok(r.status === 200 && r.data.rev === 4, 'editor can edit', r);
r = await call('DELETE', '/api/boards/' + b1, { cookie: cookieB, body: {} });
ok(r.status === 200 && r.data.left === true, 'editor “delete” = leave the board', r);
r = await call('GET', '/api/boards/' + b1, { cookie });
ok(r.status === 200 && r.data.rev === 4, 'board still there for Alice', r);
r = await call('POST', `/api/boards/${b1}/access`, { cookie, body: { email: emailC, role: 'editor' } });
ok(r.status === 200 && r.data.invited && r.data.invites.some(i => i.email === emailC), 'share with an email that has no account -> pending invite', r);

console.log('teams');
r = await call('POST', '/api/teams', { cookie, body: { name: 'Game Studio' } });
ok(r.status === 201 && r.data.myRole === 'owner', 'create team', r);
const team = r.data.id;
r = await call('POST', `/api/teams/${team}/members`, { cookie, body: { email: emailB, role: 'member' } });
ok(r.status === 200 && r.data.members.some(m => m.email === emailB && m.role === 'member'), 'add Bob as member', r);
r = await call('POST', `/api/teams/${team}/members`, { cookie, body: { email: emailC, role: 'viewer' } });
ok(r.status === 200 && r.data.invited, 'invite an email without account to the team', r);
r = await call('POST', `/api/teams/${team}/members`, { cookie: cookieB, body: { email: 'x' + emailC, role: 'admin' } });
ok(r.status === 403, 'members cannot add members', r);
const bt = 'bTeam' + S;
r = await call('PUT', '/api/boards/' + bt, { cookie, body: { baseRev: 0, name: 'Level design', team, state: st1 } });
ok(r.status === 200 && r.data.owner.type === 'team', 'create a team board', r);
r = await call('GET', '/api/boards', { cookie: cookieB });
ok(r.data.boards.some(b => b.id === bt && b.role === 'editor' && b.owner.type === 'team' && b.owner.name === 'Game Studio') && r.data.teams.some(t => t.id === team), 'Bob sees the team board as editor', r.data);
r = await call('PUT', '/api/boards/' + bt, { cookie: cookieB, body: { baseRev: 1, state: { ...st1, cards: [] } } });
ok(r.status === 200, 'team member edits team board', r);
r = await call('DELETE', '/api/boards/' + bt, { cookie: cookieB, body: {} });
ok(r.status === 403, 'member cannot delete team board', r);
r = await call('POST', `/api/boards/${b1}/move`, { cookie, body: { team } });
ok(r.status === 200 && r.data.owner.type === 'team', 'move a personal board into the team', r);
r = await call('GET', '/api/boards/' + b1, { cookie: cookieB });
ok(r.status === 200 && r.data.role === 'editor', 'Bob reaches the moved board through the team', r);

console.log('invites are claimed on sign-up');
r = await call('POST', '/api/auth/register', { body: { email: emailC, password: pw, name: 'Cara' } });
const cookieC = (r.headers.get('set-cookie') || '').split(';')[0];
r = await call('GET', '/api/boards', { cookie: cookieC });
ok(r.data.boards.some(b => b.id === bt && b.role === 'viewer') && r.data.boards.some(b => b.id === b1), 'Cara gets the team (viewer) and the shared board', r.data);
r = await call('GET', `/api/teams/${team}`, { cookie: cookieC });
ok(r.status === 200 && r.data.myRole === 'viewer' && r.data.invites.length === 0, 'invite became membership', r);
r = await call('DELETE', `/api/teams/${team}/members`, { cookie: cookieC, body: { userId: r.data.members.find(m => m.email === emailC).id } });
ok(r.status === 200 && r.data.left, 'Cara leaves the team', r);
r = await call('DELETE', '/api/auth/me', { cookie, body: { password: pw } });
ok(r.status === 409 && r.data.error === 'owns_teams', 'cannot delete account while owning a team with members', r);
r = await call('DELETE', `/api/teams/${team}`, { cookie: cookieB, body: {} });
ok(r.status === 403, 'only the owner deletes a team', r);
r = await call('DELETE', `/api/teams/${team}`, { cookie, body: {} });
ok(r.status === 200, 'owner deletes the team', r);
r = await call('GET', '/api/boards', { cookie: cookieB });
ok(!r.data.boards.some(b => b.id === bt || b.id === b1), 'team boards are gone for members', r.data);

console.log('desktop updates');
r = await call('GET', '/api/app/version?platform=win32&version=0.1.0-beta.1');
ok(r.status === 200, 'version endpoint', r);
r = await call('GET', '/api/app/downloads');
ok(r.status === 200 && 'windows' in r.data, 'downloads endpoint', r);
if (ADMIN) {
  r = await call('POST', '/api/admin/releases', { body: { version: '0.1.0' }, client: 'x', token: 'nope' });
  ok(r.status === 401, 'admin endpoint needs token', r);
  r = await call('POST', '/api/admin/releases', { body: { platform: 'win32', version: '9.0.0', notes: 'Big one' }, token: ADMIN, client: 'release-script' });
  ok(r.status === 200 && r.data.minVersion === '9.0.0', 'publish forced release 9.0.0 (win32)', r);
  r = await call('GET', '/api/app/version?platform=win32&version=0.2.0');
  ok(r.data.required === true && r.data.notes === 'Big one', 'win 0.2.0 must update', r);
  r = await call('GET', '/api/boards', { token, client: D });
  ok(r.status === 426 && r.data.error === 'update_required', 'outdated desktop is blocked from the API (426)', r);
  r = await call('GET', '/api/boards', { token, client: 'desktop/0.2.0/darwin' });
  ok(r.status === 200, 'other platform unaffected', r);
  r = await call('GET', '/api/boards', { cookie });
  ok(r.status === 200, 'web unaffected by desktop policy', r);
  r = await call('POST', '/api/admin/releases', { body: { platform: 'win32', version: '0.0.1', force: false, minVersion: '0.0.0' }, token: ADMIN, client: 'release-script' });
  ok(r.status === 200, 'reset policy', r);
}

console.log('logout + delete');
r = await call('POST', '/api/auth/sessions/revoke-others', { cookie, body: {} });
ok(r.status === 200 && r.data.signedOut === 1, 'sign out other devices', r);
r = await call('GET', '/api/auth/me', { token, client: D });
ok(r.data.user === null, 'desktop session revoked', r);
r = await call('POST', '/api/auth/logout', { cookie: cookieB, body: {} });
ok(r.status === 200, 'logout', r);
r = await call('GET', '/api/auth/me', { cookie: cookieB });
ok(r.data.user === null, 'session gone after logout', r);
for (const [c, n] of [[cookie, 'Alice'], [cookieC, 'Cara']]) {
  r = await call('DELETE', '/api/auth/me', { cookie: c, body: { password: pw } });
  ok(r.status === 200, `delete account (${n})`, r);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
