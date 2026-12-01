/* Board sync + sharing API.
   A board has a global id and an owner (a user or a team). People reach it as its owner, through a team
   membership, or through a direct share. Writes are versioned with an integer `rev`: clients push with the rev
   they last saw, a mismatch is a 409 carrying the server copy so the client can merge (see cloud.js). */
import { HttpError, json, readJson, now, randomToken, BOARD_ID_RE, cleanName } from './lib.js';
import { requireUser } from './auth.js';
import { roleOf, loadBoard, teamRole, canEdit, canManage, checkRole, cleanRole, userByEmail, claimInvites, teamBoardRole } from './access.js';
import { roomStub, notifyRoom, kickFromRoom } from './room.js';

const CHUNK = 400_000;                         // chars per D1 row (worst case ~1.2 MB of UTF-8, under D1's 2 MB row cap)
const maxBoardBytes = env => (Number(env.MAX_BOARD_MB) || 25) * 1024 * 1024;
const MAX_BOARDS = 2000;

function boardId(raw) {
  const id = decodeURIComponent(raw || '');
  if (!BOARD_ID_RE.test(id)) throw new HttpError(400, 'bad_id', 'Bad board id');
  return id;
}

const meta = (r, role) => ({
  id: r.id, name: r.name, rev: r.rev, size: r.size, created: r.created, updated: r.updated,
  role, owner: { type: r.owner_type, id: r.owner_id, name: r.owner_name || '' }, updatedBy: r.updated_by_name || '',
  shared: Number(r.share_count || 0)
});

async function readState(env, row) {
  if (!row.ver) return null;
  const { results } = await env.DB.prepare('SELECT data FROM board_chunks WHERE board_id = ? AND ver = ? ORDER BY idx').bind(row.id, row.ver).all();
  return results.length ? JSON.parse(results.map(r => r.data).join('')) : null;
}

/* GET /api/boards -> every board the caller can open, plus their teams. No contents (cheap to poll). */
export async function list(ctx) {
  const user = await requireUser(ctx);
  await claimInvites(ctx.env, user);
  const { results } = await ctx.env.DB.prepare(
    `SELECT b.id, b.name, b.rev, b.size, b.created, b.updated, b.owner_type, b.owner_id,
       tm.role AS team_role, s.role AS share_role,
       COALESCE(t.name, ou.name, ou.email) AS owner_name,
       ub.name AS updated_by_name,
       (SELECT COUNT(*) FROM board_shares x WHERE x.board_id = b.id) AS share_count
     FROM boards b
     LEFT JOIN team_members tm ON b.owner_type = 'team' AND tm.team_id = b.owner_id AND tm.user_id = ?1
     LEFT JOIN board_shares s ON s.board_id = b.id AND s.user_id = ?1
     LEFT JOIN teams t ON b.owner_type = 'team' AND t.id = b.owner_id
     LEFT JOIN users ou ON b.owner_type = 'user' AND ou.id = b.owner_id
     LEFT JOIN users ub ON ub.id = b.updated_by
     WHERE b.deleted = 0 AND ((b.owner_type = 'user' AND b.owner_id = ?1) OR tm.user_id IS NOT NULL OR s.user_id IS NOT NULL)
     ORDER BY b.updated DESC`
  ).bind(user.id).all();
  const teams = await ctx.env.DB.prepare(
    'SELECT t.id, t.name, m.role FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? ORDER BY t.name COLLATE NOCASE'
  ).bind(user.id).all();
  return json({ now: now(), boards: results.map(r => meta(r, roleOf(r, user.id))), teams: teams.results });
}

/* GET /api/boards/:id[?rev=N] -> meta + state ({unchanged:true} when the caller already has rev N) */
export async function get(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const row = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(row, user.id);
  if (!row || !role || row.deleted) throw new HttpError(404, 'not_found', 'Board not found', row && role ? { board: { id, rev: row.rev, deleted: true } } : undefined);
  const have = ctx.url.searchParams.get('rev');
  if (have !== null && Number(have) === row.rev) return json({ id, rev: row.rev, role, unchanged: true });
  return json({ ...meta(row, role), state: await readState(ctx.env, row) });
}

/* PUT /api/boards/:id  { baseRev, name?, updated?, created?, state?, team? }
   - baseRev must equal the server rev (0 for a new board), else 409 with the server copy
   - `team` (only when creating) makes it a team board
   - state may be omitted for a rename-only change */
export async function put(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const limit = maxBoardBytes(ctx.env);
  const body = await readJson(ctx.req, limit + 64 * 1024);
  const baseRev = Number(body.baseRev) || 0;
  const hasState = body.state !== undefined;
  if (hasState && (!body.state || typeof body.state !== 'object' || !Array.isArray(body.state.cards)))
    throw new HttpError(400, 'bad_state', 'state.cards must be an array');
  const t = now();
  const updated = Math.min(Number(body.updated) || t, t + 60_000);

  const cur = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(cur, user.id);
  if (cur) {
    if (!role) throw new HttpError(403, 'no_access', 'You don’t have access to this board');
    if (cur.deleted && !canManage(role)) throw new HttpError(404, 'not_found', 'Board not found');
    if (!canEdit(role)) throw new HttpError(403, 'read_only', 'You can only view this board');
  }
  const curRev = cur ? cur.rev : 0;
  if (baseRev !== curRev) {
    const server = cur ? { ...meta(cur, role), state: cur.deleted ? null : await readState(ctx.env, cur) } : null;
    throw new HttpError(409, 'conflict', 'Board changed on another device', { server });
  }

  let owner = { type: 'user', id: user.id };
  if (!cur) {
    if (!hasState) throw new HttpError(400, 'bad_state', 'New boards need a state');
    if (body.team) {
      const tr = teamBoardRole(await teamRole(ctx.env, String(body.team), user.id));
      if (!canEdit(tr)) throw new HttpError(403, 'forbidden', 'You can’t add boards to this team');
      owner = { type: 'team', id: String(body.team) };
    } else {
      const n = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM boards WHERE owner_type = \'user\' AND owner_id = ? AND deleted = 0').bind(user.id).first();
      if (n.n >= MAX_BOARDS) throw new HttpError(403, 'board_limit', 'Board limit reached');
    }
  }
  const name = body.name !== undefined ? cleanName(body.name) : (cur ? cur.name : '');
  const newRev = curRev + 1;

  if (!hasState) {
    if (!cur || cur.deleted) throw new HttpError(404, 'not_found', 'Board not found');
    const r = await ctx.env.DB.prepare('UPDATE boards SET name = ?, rev = ?, updated = ?, server_updated = ?, updated_by = ? WHERE id = ? AND rev = ?')
      .bind(name, newRev, updated, t, user.id, id, curRev).run();
    if (!r.meta.changes) throw new HttpError(409, 'conflict', 'Board changed on another device', { server: null });
    ctx.waitUntil(notifyRoom(ctx.env, id, { rev: newRev, by: user.id, name }));
    return json({ id, rev: newRev, name, updated, role });
  }

  const text = JSON.stringify(body.state);
  const size = new TextEncoder().encode(text).length;
  if (size > limit) throw new HttpError(413, 'board_too_large', `Board is larger than ${Math.round(limit / 1048576)} MB. Remove or shrink some images.`);

  // 1) new chunk set under a fresh random ver (invisible until the row points at it)
  const ver = randomToken(9);
  const stmts = [];
  for (let i = 0, k = 0; i < text.length; i += CHUNK, k++)
    stmts.push(ctx.env.DB.prepare('INSERT INTO board_chunks (board_id, ver, idx, data) VALUES (?, ?, ?, ?)').bind(id, ver, k, text.slice(i, i + CHUNK)));
  for (let i = 0; i < stmts.length; i += 20) await ctx.env.DB.batch(stmts.slice(i, i + 20));

  // 2) flip the row to the new ver, only if nobody else got there first
  let r;
  if (cur) {
    r = await ctx.env.DB.prepare('UPDATE boards SET name = ?, rev = ?, ver = ?, size = ?, updated = ?, server_updated = ?, updated_by = ?, deleted = 0 WHERE id = ? AND rev = ?')
      .bind(name, newRev, ver, size, updated, t, user.id, id, curRev).run();
  } else {
    r = await ctx.env.DB.prepare('INSERT OR IGNORE INTO boards (id, owner_type, owner_id, created_by, updated_by, name, rev, ver, size, created, updated, server_updated, deleted) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)')
      .bind(id, owner.type, owner.id, user.id, user.id, name, newRev, ver, size, Number(body.created) || t, updated, t).run();
  }
  if (!r.meta.changes) {
    await ctx.env.DB.prepare('DELETE FROM board_chunks WHERE board_id = ? AND ver = ?').bind(id, ver).run();
    // somebody else's board already has this id
    if (!cur) throw new HttpError(403, 'no_access', 'This board id is taken');
    throw new HttpError(409, 'conflict', 'Board changed on another device', { server: null });
  }
  // 3) drop old chunk sets
  ctx.waitUntil(ctx.env.DB.prepare('DELETE FROM board_chunks WHERE board_id = ? AND ver != ?').bind(id, ver).run());
  if (cur) ctx.waitUntil(notifyRoom(ctx.env, id, { rev: newRev, by: user.id, name }));
  return json({ id, rev: newRev, name, updated, size, role: role || 'owner', owner });
}

/* DELETE /api/boards/:id
   owner / team admin -> delete the board for everyone (tombstone)
   someone it was shared with -> leave it (remove their own access) */
export async function remove(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const cur = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(cur, user.id);
  if (!cur || cur.deleted) return json({ ok: true, rev: cur ? cur.rev : 0 });
  if (!role) throw new HttpError(403, 'no_access', 'You don’t have access to this board');
  if (!canManage(role)) {
    if (cur.share_role) {
      await ctx.env.DB.prepare('DELETE FROM board_shares WHERE board_id = ? AND user_id = ?').bind(id, user.id).run();
      return json({ ok: true, left: true });
    }
    throw new HttpError(403, 'forbidden', 'Only the owner or a team admin can delete this board');
  }
  const t = now();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE boards SET deleted = 1, ver = \'\', size = 0, rev = rev + 1, server_updated = ?, updated_by = ? WHERE id = ?').bind(t, user.id, id),
    ctx.env.DB.prepare('DELETE FROM board_chunks WHERE board_id = ?').bind(id),
    ctx.env.DB.prepare('DELETE FROM board_shares WHERE board_id = ?').bind(id),
    ctx.env.DB.prepare('DELETE FROM invites WHERE kind = \'board\' AND target_id = ?').bind(id)
  ]);
  ctx.waitUntil(notifyRoom(ctx.env, id, { rev: cur.rev + 1, by: user.id, deleted: true }));
  return json({ ok: true, rev: cur.rev + 1 });
}

/* POST /api/boards/:id/move { team: "<teamId>" | null }  -> move between personal and a team */
export async function move(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const b = await readJson(ctx.req);
  const cur = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(cur, user.id);
  if (!cur || cur.deleted || !role) throw new HttpError(404, 'not_found', 'Board not found');
  checkRole(role, ['owner', 'admin'], 'Only the owner or a team admin can move this board');
  let owner;
  if (b.team) {
    const tr = await teamRole(ctx.env, String(b.team), user.id);
    if (!['owner', 'admin', 'member'].includes(tr)) throw new HttpError(403, 'forbidden', 'You can’t add boards to that team');
    owner = { type: 'team', id: String(b.team) };
  } else owner = { type: 'user', id: user.id };
  await ctx.env.DB.prepare('UPDATE boards SET owner_type = ?, owner_id = ?, rev = rev + 1, server_updated = ?, updated_by = ? WHERE id = ?')
    .bind(owner.type, owner.id, now(), user.id, id).run();
  ctx.waitUntil(notifyRoom(ctx.env, id, { rev: cur.rev + 1, by: user.id, name: cur.name }));
  return json({ ok: true, owner, rev: cur.rev + 1 });
}

/* ---------------- sharing ---------------- */
async function accessPayload(env, row, role) {
  const people = await env.DB.prepare(
    'SELECT u.id, u.name, u.email, u.avatar, s.role FROM board_shares s JOIN users u ON u.id = s.user_id WHERE s.board_id = ? ORDER BY u.name COLLATE NOCASE'
  ).bind(row.id).all();
  const invites = await env.DB.prepare('SELECT email, role FROM invites WHERE kind = \'board\' AND target_id = ? ORDER BY created').bind(row.id).all();
  let owner = null, team = null;
  if (row.owner_type === 'user') owner = await env.DB.prepare('SELECT id, name, email, avatar FROM users WHERE id = ?').bind(row.owner_id).first();
  else team = await env.DB.prepare('SELECT t.id, t.name, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS members FROM teams t WHERE t.id = ?').bind(row.owner_id).first();
  return { id: row.id, name: row.name, myRole: role, owner, team, people: people.results, invites: invites.results };
}

/* GET /api/boards/:id/access */
export async function access(ctx, rawId) {
  const user = await requireUser(ctx);
  const row = await loadBoard(ctx.env, boardId(rawId), user.id);
  const role = roleOf(row, user.id);
  if (!row || row.deleted || !role) throw new HttpError(404, 'not_found', 'Board not found');
  return json(await accessPayload(ctx.env, row, role));
}

/* POST /api/boards/:id/access { email, role: 'viewer'|'editor' }  -> share (or change role) */
export async function share(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const b = await readJson(ctx.req);
  const row = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(row, user.id);
  if (!row || row.deleted || !role) throw new HttpError(404, 'not_found', 'Board not found');
  checkRole(role, ['owner', 'admin'], 'Only the owner or a team admin can share this board');
  const r = cleanRole(b.role, ['viewer', 'editor'], 'viewer');
  const target = await userByEmail(ctx.env, b.email);
  const t = now();
  if (target) {
    if (row.owner_type === 'user' && target.id === row.owner_id) throw new HttpError(400, 'is_owner', 'That person owns this board');
    await ctx.env.DB.prepare('INSERT INTO board_shares (board_id, user_id, role, invited_by, created) VALUES (?,?,?,?,?) ON CONFLICT(board_id, user_id) DO UPDATE SET role = excluded.role')
      .bind(id, target.id, r, user.id, t).run();
  } else {
    await ctx.env.DB.prepare('INSERT INTO invites (kind, target_id, email, role, invited_by, created) VALUES (\'board\',?,?,?,?,?) ON CONFLICT(kind, target_id, email) DO UPDATE SET role = excluded.role')
      .bind(id, String(b.email).trim().toLowerCase(), r, user.id, t).run();
  }
  await ctx.env.DB.prepare('UPDATE boards SET server_updated = ? WHERE id = ?').bind(t, id).run();
  return json({ ...(await accessPayload(ctx.env, row, role)), invited: !target });
}

/* DELETE /api/boards/:id/access { userId } | { email }  -> remove someone (or yourself) */
export async function unshare(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(rawId);
  const b = await readJson(ctx.req);
  const row = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(row, user.id);
  if (!row || row.deleted || !role) throw new HttpError(404, 'not_found', 'Board not found');
  const self = b.userId && b.userId === user.id;
  if (!self) checkRole(role, ['owner', 'admin'], 'Only the owner or a team admin can change sharing');
  if (b.userId) {
    await ctx.env.DB.prepare('DELETE FROM board_shares WHERE board_id = ? AND user_id = ?').bind(id, String(b.userId)).run();
    ctx.waitUntil(kickFromRoom(ctx.env, id, String(b.userId)));
  }
  else if (b.email) await ctx.env.DB.prepare('DELETE FROM invites WHERE kind = \'board\' AND target_id = ? AND email = ?').bind(id, String(b.email).trim().toLowerCase()).run();
  if (self) return json({ ok: true, left: true });
  return json(await accessPayload(ctx.env, row, role));
}

/* ---------------- realtime ---------------- */
/* GET /api/boards/:id/live  (WebSocket upgrade) -> the board's BoardRoom Durable Object.
   Web: the session cookie, plus an Origin check (stops other sites opening sockets with your cookie).
   Desktop: browsers can't set headers on a WebSocket, so the token comes as a subprotocol: ["lb", "<token>"]. */
export async function live(ctx, rawId) {
  const req = ctx.req;
  if ((req.headers.get('upgrade') || '').toLowerCase() !== 'websocket') throw new HttpError(426, 'websocket_required', 'Expected a WebSocket');
  const id = boardId(rawId);
  const protos = (req.headers.get('sec-websocket-protocol') || '').split(',').map(s => s.trim()).filter(Boolean);
  let viaToken = false;
  if (protos[0] === 'lb' && protos[1]) { ctx.bearer = protos[1]; viaToken = true; }
  else {
    const origin = req.headers.get('origin');
    const okOrigins = new Set([ctx.url.origin, new URL(ctx.publicUrl).origin]);
    if (!origin || !okOrigins.has(origin)) throw new HttpError(403, 'csrf', 'Origin not allowed');
  }
  const user = await requireUser(ctx);
  const row = await loadBoard(ctx.env, id, user.id);
  const role = roleOf(row, user.id);
  if (!row || row.deleted || !role) throw new HttpError(404, 'not_found', 'Board not found');
  const stub = roomStub(ctx.env, id);
  if (!stub) throw new HttpError(501, 'realtime_disabled', 'Realtime is not configured');
  const h = new Headers(req.headers);
  h.delete('cookie'); h.delete('authorization');
  h.set('x-lb-peer', JSON.stringify({ id: user.id, name: user.name || user.email.split('@')[0], avatar: user.avatar || '', role, client: viaToken ? 'desktop' : 'web' }));
  if (viaToken) h.set('x-lb-protocol', 'lb');
  return stub.fetch(new Request(req.url, { headers: h }));
}
