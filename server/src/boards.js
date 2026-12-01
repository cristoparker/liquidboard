/* Board sync API. Boards are opaque JSON documents owned by one user, versioned with an integer `rev`
   for optimistic concurrency. Clients push with the rev they last saw; a mismatch is a 409 with the
   server copy so the client can merge (see cloud.js). Deletes are tombstones so other devices learn about them. */
import { HttpError, json, readJson, now, randomToken, BOARD_ID_RE, cleanName } from './lib.js';
import { requireUser } from './auth.js';

const CHUNK = 400_000;                         // chars per D1 row (worst case ~1.2 MB of UTF-8, under D1's 2 MB row cap)
const maxBoardBytes = env => (Number(env.MAX_BOARD_MB) || 25) * 1024 * 1024;
const MAX_BOARDS = 2000;

const meta = r => ({ id: r.id, name: r.name, rev: r.rev, size: r.size, created: r.created, updated: r.updated, deleted: !!r.deleted });

function boardId(ctx, raw) {
  const id = decodeURIComponent(raw || '');
  if (!BOARD_ID_RE.test(id)) throw new HttpError(400, 'bad_id', 'Bad board id');
  return id;
}

async function readState(env, userId, row) {
  if (!row.ver) return null;
  const { results } = await env.DB.prepare('SELECT data FROM board_chunks WHERE user_id = ? AND board_id = ? AND ver = ? ORDER BY idx')
    .bind(userId, row.id, row.ver).all();
  if (!results.length) return null;
  return JSON.parse(results.map(r => r.data).join(''));
}

/* GET /api/boards?since=<serverMs>  -> { now, boards:[meta...] } (includes tombstones when since > 0) */
export async function list(ctx) {
  const user = await requireUser(ctx);
  const since = Number(ctx.url.searchParams.get('since')) || 0;
  const t = now();
  const q = since > 0
    ? ctx.env.DB.prepare('SELECT * FROM boards WHERE user_id = ? AND server_updated > ? ORDER BY server_updated').bind(user.id, since)
    : ctx.env.DB.prepare('SELECT * FROM boards WHERE user_id = ? AND deleted = 0 ORDER BY updated DESC').bind(user.id);
  const { results } = await q.all();
  return json({ now: t, boards: results.map(meta) });
}

/* GET /api/boards/:id -> meta + state */
export async function get(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(ctx, rawId);
  const row = await ctx.env.DB.prepare('SELECT * FROM boards WHERE user_id = ? AND id = ?').bind(user.id, id).first();
  if (!row || row.deleted) throw new HttpError(404, 'not_found', 'Board not found', row ? { board: meta(row) } : undefined);
  return json({ ...meta(row), state: await readState(ctx.env, user.id, row) });
}

/* PUT /api/boards/:id  { baseRev, name?, updated?, state? }
   - baseRev must equal the server rev (0 for a board the server has never seen), else 409 with the server copy.
   - state may be omitted for a rename-only change. */
export async function put(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(ctx, rawId);
  const limit = maxBoardBytes(ctx.env);
  const body = await readJson(ctx.req, limit + 64 * 1024);
  const baseRev = Number(body.baseRev) || 0;
  const hasState = body.state !== undefined;
  if (hasState && (!body.state || typeof body.state !== 'object' || !Array.isArray(body.state.cards)))
    throw new HttpError(400, 'bad_state', 'state.cards must be an array');
  const t = now();
  const updated = Math.min(Number(body.updated) || t, t + 60_000);     // don't trust client clocks far in the future

  const cur = await ctx.env.DB.prepare('SELECT * FROM boards WHERE user_id = ? AND id = ?').bind(user.id, id).first();
  const curRev = cur ? cur.rev : 0;
  if (baseRev !== curRev) {
    const server = cur ? { ...meta(cur), state: cur.deleted ? null : await readState(ctx.env, user.id, cur) } : null;
    throw new HttpError(409, 'conflict', 'Board changed on another device', { server });
  }
  if (!cur) {
    if (!hasState) throw new HttpError(400, 'bad_state', 'New boards need a state');
    const n = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM boards WHERE user_id = ? AND deleted = 0').bind(user.id).first();
    if (n.n >= MAX_BOARDS) throw new HttpError(403, 'board_limit', 'Board limit reached');
  }
  const name = body.name !== undefined ? cleanName(body.name) : (cur ? cur.name : '');
  const newRev = curRev + 1;

  if (!hasState) {
    if (cur.deleted) throw new HttpError(404, 'not_found', 'Board not found');
    const r = await ctx.env.DB.prepare('UPDATE boards SET name = ?, rev = ?, updated = ?, server_updated = ? WHERE user_id = ? AND id = ? AND rev = ?')
      .bind(name, newRev, updated, t, user.id, id, curRev).run();
    if (!r.meta.changes) throw new HttpError(409, 'conflict', 'Board changed on another device', { server: null });
    return json({ id, rev: newRev, name, updated });
  }

  const text = JSON.stringify(body.state);
  const size = new TextEncoder().encode(text).length;
  if (size > limit) throw new HttpError(413, 'board_too_large', `Board is larger than ${Math.round(limit / 1048576)} MB. Remove or shrink some images.`);

  // 1) write the new chunk set under a fresh random ver (invisible until the row points at it)
  const ver = randomToken(9);
  const stmts = [];
  for (let i = 0, k = 0; i < text.length; i += CHUNK, k++)
    stmts.push(ctx.env.DB.prepare('INSERT INTO board_chunks (user_id,board_id,ver,idx,data) VALUES (?,?,?,?,?)').bind(user.id, id, ver, k, text.slice(i, i + CHUNK)));
  for (let i = 0; i < stmts.length; i += 20) await ctx.env.DB.batch(stmts.slice(i, i + 20));

  // 2) flip the board row to the new ver, only if nobody else got there first
  let r;
  if (cur) {
    r = await ctx.env.DB.prepare('UPDATE boards SET name = ?, rev = ?, ver = ?, size = ?, updated = ?, server_updated = ?, deleted = 0 WHERE user_id = ? AND id = ? AND rev = ?')
      .bind(name, newRev, ver, size, updated, t, user.id, id, curRev).run();
  } else {
    r = await ctx.env.DB.prepare('INSERT OR IGNORE INTO boards (user_id,id,name,rev,ver,size,created,updated,server_updated,deleted) VALUES (?,?,?,?,?,?,?,?,?,0)')
      .bind(user.id, id, name, newRev, ver, size, Number(body.created) || t, updated, t).run();
  }
  if (!r.meta.changes) {
    await ctx.env.DB.prepare('DELETE FROM board_chunks WHERE user_id = ? AND board_id = ? AND ver = ?').bind(user.id, id, ver).run();
    throw new HttpError(409, 'conflict', 'Board changed on another device', { server: null });
  }
  // 3) drop the old chunk sets
  ctx.waitUntil(ctx.env.DB.prepare('DELETE FROM board_chunks WHERE user_id = ? AND board_id = ? AND ver != ?').bind(user.id, id, ver).run());
  return json({ id, rev: newRev, name, updated, size });
}

/* DELETE /api/boards/:id  -> tombstone (keeps the row so other devices delete their local copy too) */
export async function remove(ctx, rawId) {
  const user = await requireUser(ctx);
  const id = boardId(ctx, rawId);
  const t = now();
  const cur = await ctx.env.DB.prepare('SELECT rev FROM boards WHERE user_id = ? AND id = ?').bind(user.id, id).first();
  if (!cur) return json({ ok: true, rev: 0 });
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE boards SET deleted = 1, ver = \'\', size = 0, rev = rev + 1, server_updated = ? WHERE user_id = ? AND id = ?').bind(t, user.id, id),
    ctx.env.DB.prepare('DELETE FROM board_chunks WHERE user_id = ? AND board_id = ?').bind(user.id, id)
  ]);
  return json({ ok: true, rev: cur.rev + 1 });
}
