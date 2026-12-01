/* Teams: a group of people who share a set of boards (a studio, a class, an organisation).
   Roles: owner (one, created the team) · admin (manage members + boards) · member (edit boards) · viewer (view boards) */
import { HttpError, json, readJson, now, randomId, cleanName } from './lib.js';
import { requireUser } from './auth.js';
import { teamRole, checkRole, cleanRole, userByEmail, claimInvites } from './access.js';

const MAX_TEAMS = 50, MAX_MEMBERS = 200;
const ROLES = ['admin', 'member', 'viewer'];

function teamId(raw) {
  const id = decodeURIComponent(raw || '');
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(400, 'bad_id', 'Bad team id');
  return id;
}

async function detail(env, id, myRole) {
  const team = await env.DB.prepare('SELECT id, name, owner_id, created FROM teams WHERE id = ?').bind(id).first();
  if (!team) throw new HttpError(404, 'not_found', 'Team not found');
  const members = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.avatar, m.role, m.created FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ?
     ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, u.name COLLATE NOCASE`
  ).bind(id).all();
  const invites = await env.DB.prepare('SELECT email, role, created FROM invites WHERE kind = \'team\' AND target_id = ? ORDER BY created').bind(id).all();
  const boards = await env.DB.prepare('SELECT COUNT(*) AS n FROM boards WHERE owner_type = \'team\' AND owner_id = ? AND deleted = 0').bind(id).first();
  return { ...team, myRole, members: members.results, invites: invites.results, boards: boards.n };
}

async function requireMember(ctx, id, allowed) {
  const user = await requireUser(ctx);
  const role = await teamRole(ctx.env, id, user.id);
  if (!role) throw new HttpError(404, 'not_found', 'Team not found');
  if (allowed) checkRole(role, allowed, 'Only team admins can do that');
  return { user, role };
}

/* GET /api/teams */
export async function list(ctx) {
  const user = await requireUser(ctx);
  await claimInvites(ctx.env, user);
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.id, t.name, m.role,
       (SELECT COUNT(*) FROM team_members x WHERE x.team_id = t.id) AS members,
       (SELECT COUNT(*) FROM boards b WHERE b.owner_type = 'team' AND b.owner_id = t.id AND b.deleted = 0) AS boards
     FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? ORDER BY t.name COLLATE NOCASE`
  ).bind(user.id).all();
  return json({ teams: results });
}

/* POST /api/teams { name } */
export async function create(ctx) {
  const user = await requireUser(ctx);
  const b = await readJson(ctx.req);
  const name = cleanName(b.name);
  if (!name) throw new HttpError(400, 'bad_name', 'Give the team a name');
  const n = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM teams WHERE owner_id = ?').bind(user.id).first();
  if (n.n >= MAX_TEAMS) throw new HttpError(403, 'team_limit', 'Team limit reached');
  const id = 't' + randomId(), t = now();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO teams (id, name, owner_id, created, updated) VALUES (?,?,?,?,?)').bind(id, name, user.id, t, t),
    ctx.env.DB.prepare('INSERT INTO team_members (team_id, user_id, role, created) VALUES (?,?,\'owner\',?)').bind(id, user.id, t)
  ]);
  return json(await detail(ctx.env, id, 'owner'), 201);
}

/* GET /api/teams/:id */
export async function get(ctx, raw) {
  const id = teamId(raw);
  const { role } = await requireMember(ctx, id);
  return json(await detail(ctx.env, id, role));
}

/* PATCH /api/teams/:id { name } */
export async function update(ctx, raw) {
  const id = teamId(raw);
  const { role } = await requireMember(ctx, id, ['owner', 'admin']);
  const b = await readJson(ctx.req);
  const name = cleanName(b.name);
  if (!name) throw new HttpError(400, 'bad_name', 'Give the team a name');
  await ctx.env.DB.prepare('UPDATE teams SET name = ?, updated = ? WHERE id = ?').bind(name, now(), id).run();
  return json(await detail(ctx.env, id, role));
}

/* DELETE /api/teams/:id  (owner only) — deletes the team and its boards for everyone */
export async function remove(ctx, raw) {
  const id = teamId(raw);
  const { user } = await requireMember(ctx, id, ['owner']);
  await deleteTeam(ctx.env, id, user.id);
  return json({ ok: true });
}

export async function deleteTeam(env, id, byUser) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM board_chunks WHERE board_id IN (SELECT id FROM boards WHERE owner_type = \'team\' AND owner_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM board_shares WHERE board_id IN (SELECT id FROM boards WHERE owner_type = \'team\' AND owner_id = ?)').bind(id),
    env.DB.prepare('UPDATE boards SET deleted = 1, ver = \'\', size = 0, rev = rev + 1, server_updated = ?, updated_by = ? WHERE owner_type = \'team\' AND owner_id = ? AND deleted = 0').bind(t, byUser, id),
    env.DB.prepare('DELETE FROM invites WHERE kind = \'team\' AND target_id = ?').bind(id),
    env.DB.prepare('DELETE FROM team_members WHERE team_id = ?').bind(id),
    env.DB.prepare('DELETE FROM teams WHERE id = ?').bind(id)
  ]);
}

/* POST /api/teams/:id/members { email, role }  -> add someone or change their role */
export async function addMember(ctx, raw) {
  const id = teamId(raw);
  const { user, role } = await requireMember(ctx, id, ['owner', 'admin']);
  const b = await readJson(ctx.req);
  const r = cleanRole(b.role, ROLES, 'member');
  const target = await userByEmail(ctx.env, b.email);
  const t = now();
  if (target) {
    const cur = await teamRole(ctx.env, id, target.id);
    if (cur === 'owner') throw new HttpError(400, 'is_owner', 'The team owner’s role can’t be changed');
    if (!cur) {
      const n = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?').bind(id).first();
      if (n.n >= MAX_MEMBERS) throw new HttpError(403, 'member_limit', 'Member limit reached');
    }
    await ctx.env.DB.prepare('INSERT INTO team_members (team_id, user_id, role, created) VALUES (?,?,?,?) ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role')
      .bind(id, target.id, r, t).run();
  } else {
    await ctx.env.DB.prepare('INSERT INTO invites (kind, target_id, email, role, invited_by, created) VALUES (\'team\',?,?,?,?,?) ON CONFLICT(kind, target_id, email) DO UPDATE SET role = excluded.role')
      .bind(id, String(b.email).trim().toLowerCase(), r, user.id, t).run();
  }
  return json({ ...(await detail(ctx.env, id, role)), invited: !target });
}

/* DELETE /api/teams/:id/members { userId } | { email }  -> remove someone, or leave (your own userId) */
export async function removeMember(ctx, raw) {
  const id = teamId(raw);
  const { user, role } = await requireMember(ctx, id);
  const b = await readJson(ctx.req);
  const self = b.userId && b.userId === user.id;
  if (self) {
    if (role === 'owner') throw new HttpError(400, 'owner_cannot_leave', 'The owner can’t leave the team. Delete the team instead.');
    await ctx.env.DB.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').bind(id, user.id).run();
    return json({ ok: true, left: true });
  }
  checkRole(role, ['owner', 'admin'], 'Only team admins can remove members');
  if (b.userId) {
    const cur = await teamRole(ctx.env, id, String(b.userId));
    if (cur === 'owner') throw new HttpError(400, 'is_owner', 'The team owner can’t be removed');
    await ctx.env.DB.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').bind(id, String(b.userId)).run();
  } else if (b.email) {
    await ctx.env.DB.prepare('DELETE FROM invites WHERE kind = \'team\' AND target_id = ? AND email = ?').bind(id, String(b.email).trim().toLowerCase()).run();
  }
  return json(await detail(ctx.env, id, role));
}
