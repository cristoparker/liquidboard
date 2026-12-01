/* Who may do what with a board or a team. */
import { HttpError, now, normEmail } from './lib.js';
import { mailEnabled } from './auth.js';

export const RANK = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const canEdit = role => RANK[role] >= RANK.editor;
export const canManage = role => RANK[role] >= RANK.admin;       // share, move, delete
const best = (...roles) => roles.filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0] || null;

/* team role -> what it means for the team's boards */
export const teamBoardRole = r => (r === 'owner' || r === 'admin') ? 'admin' : r === 'member' ? 'editor' : r === 'viewer' ? 'viewer' : null;

export function roleOf(row, userId) {
  if (!row) return null;
  const own = row.owner_type === 'user' && row.owner_id === userId ? 'owner' : null;
  return best(own, teamBoardRole(row.team_role), row.share_role);
}

/* Board row + the caller's team/share roles in one query. */
export async function loadBoard(env, id, userId) {
  return env.DB.prepare(
    `SELECT b.*,
       (SELECT role FROM team_members tm WHERE b.owner_type = 'team' AND tm.team_id = b.owner_id AND tm.user_id = ?1) AS team_role,
       (SELECT role FROM board_shares s WHERE s.board_id = b.id AND s.user_id = ?1) AS share_role
     FROM boards b WHERE b.id = ?2`
  ).bind(userId, id).first();
}

export async function teamRole(env, teamId, userId) {
  const r = await env.DB.prepare('SELECT role FROM team_members WHERE team_id = ? AND user_id = ?').bind(teamId, userId).first();
  return r ? r.role : null;
}

export function checkRole(role, allowed, msg) {
  if (!allowed.includes(role)) throw new HttpError(403, 'forbidden', msg || 'You don’t have permission to do that');
}

export const cleanRole = (r, allowed, def) => (allowed.includes(r) ? r : def);

export async function userByEmail(env, email) {
  return env.DB.prepare('SELECT id, email, name, avatar FROM users WHERE email = ?').bind(normEmail(email)).first();
}

/* Turn pending email invites into real memberships once the address belongs to a signed-in user.
   Requires a verified email when email verification is available (so nobody can claim invites for
   an address they registered but don't own). */
export async function claimInvites(env, user) {
  if (!user.email_verified && mailEnabled(env)) return;
  const { results } = await env.DB.prepare('SELECT * FROM invites WHERE email = ?').bind(user.email).all();
  if (!results.length) return;
  const t = now(), stmts = [];
  for (const inv of results) {
    if (inv.kind === 'team')
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO team_members (team_id, user_id, role, created) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM teams WHERE id = ?)')
        .bind(inv.target_id, user.id, inv.role, t, inv.target_id));
    else
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO board_shares (board_id, user_id, role, invited_by, created) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM boards WHERE id = ? AND deleted = 0)')
        .bind(inv.target_id, user.id, inv.role, inv.invited_by, t, inv.target_id));
  }
  stmts.push(env.DB.prepare('DELETE FROM invites WHERE email = ?').bind(user.email));
  await env.DB.batch(stmts);
}
