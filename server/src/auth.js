/* Accounts: email + password, Continue with Google (web and desktop), sessions, password reset. */
import {
  HttpError, json, readJson, now, randomToken, randomId, sha256, hashPassword, verifyPassword,
  normEmail, checkPassword, cleanName, getCookie, cookie, escapeHtml
} from './lib.js';
import { deleteTeam } from './teams.js';

export const SESSION_COOKIE = 'lb_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;      // 30 days, sliding
const STATE_TTL = 10 * 60 * 1000;               // OAuth round trip
const DESKTOP_LOGIN_TTL = 5 * 60 * 1000;        // desktop must poll within 5 min
const RESET_TTL = 60 * 60 * 1000;
const VERIFY_TTL = 3 * 24 * 3600 * 1000;
const MAX_FAILS = 8, FAIL_WINDOW = 15 * 60 * 1000;

const publicUser = u => ({
  id: u.id, email: u.email, name: u.name, avatar: u.avatar,
  emailVerified: !!u.email_verified, hasPassword: !!u.password_hash, google: !!u.google_sub
});

/* ---------------- sessions ---------------- */
async function createSession(env, userId, client, req) {
  const token = randomToken(32), t = now();
  await env.DB.prepare('INSERT INTO sessions (token_hash,user_id,client,user_agent,created,last_seen,expires) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256(token), userId, client, (req.headers.get('user-agent') || '').slice(0, 200), t, t, t + SESSION_TTL).run();
  return token;
}

function sessionToken(req, ctx) {
  if (ctx && ctx.bearer) return ctx.bearer;            // desktop WebSocket: token arrives as a subprotocol
  const h = req.headers.get('authorization') || '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return getCookie(req, SESSION_COOKIE);
}

/* Returns { user, tokenHash } or null. Slides the expiry at most once a day. */
export async function getSession(ctx) {
  if (ctx._session !== undefined) return ctx._session;
  const token = sessionToken(ctx.req, ctx);
  ctx._session = null;
  if (!token || token.length > 200) return null;
  const th = await sha256(token);
  const row = await ctx.env.DB.prepare(
    'SELECT s.token_hash, s.expires, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).bind(th).first();
  if (!row) return null;
  const t = now();
  if (row.expires < t) {
    await ctx.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(th).run();
    return null;
  }
  if (t - row.last_seen > 24 * 3600 * 1000) {
    ctx.waitUntil(ctx.env.DB.prepare('UPDATE sessions SET last_seen = ?, expires = ? WHERE token_hash = ?').bind(t, t + SESSION_TTL, th).run());
  }
  ctx._session = { user: row, tokenHash: th };
  return ctx._session;
}

export async function requireUser(ctx) {
  const s = await getSession(ctx);
  if (!s) throw new HttpError(401, 'unauthorized', 'Please sign in');
  return s.user;
}

/* Web gets an HttpOnly cookie; the desktop app gets the token in the body (it stores it encrypted). */
function sessionResponse(ctx, token, user, status = 200) {
  const body = { user: publicUser(user) };
  if (ctx.client.kind === 'desktop') return json({ ...body, token }, status);
  return json(body, status, { 'set-cookie': cookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL / 1000, secure: ctx.secure }) });
}

/* ---------------- throttling ---------------- */
async function checkThrottle(ctx, key) {
  const r = await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND at > ?').bind(key, now() - FAIL_WINDOW).first();
  if (r && r.n >= MAX_FAILS) throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Try again in 15 minutes.');
}
const recordFail = (ctx, key) => ctx.env.DB.prepare('INSERT INTO login_attempts (key, at) VALUES (?, ?)').bind(key, now()).run();
const clientIp = req => req.headers.get('cf-connecting-ip') || 'local';

/* ---------------- email (optional, via Resend) ---------------- */
export const mailEnabled = env => !!(env.RESEND_API_KEY && env.MAIL_FROM);
async function sendMail(env, to, subject, html) {
  if (!mailEnabled(env)) return false;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, html })
  });
  if (!r.ok) console.error('mail failed', r.status, await r.text());
  return r.ok;
}
const mailLayout = (title, body, btnText, href) => `<!doctype html><div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px;color:#1f1e1d">
<h2 style="margin:0 0 12px">${escapeHtml(title)}</h2><p style="line-height:1.5">${body}</p>
<p><a href="${escapeHtml(href)}" style="display:inline-block;background:#378add;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none">${escapeHtml(btnText)}</a></p>
<p style="color:#8a887f;font-size:12px">Liquid Board</p></div>`;

async function issueEmailToken(env, userId, kind, ttl) {
  const token = randomToken(32);
  await env.DB.prepare('DELETE FROM email_tokens WHERE user_id = ? AND kind = ?').bind(userId, kind).run();
  await env.DB.prepare('INSERT INTO email_tokens (token_hash,user_id,kind,expires) VALUES (?,?,?,?)').bind(await sha256(token), userId, kind, now() + ttl).run();
  return token;
}
async function consumeEmailToken(env, token, kind) {
  if (!token || token.length > 200) return null;
  const th = await sha256(token);
  const row = await env.DB.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND kind = ?').bind(th, kind).first();
  if (!row) return null;
  await env.DB.prepare('DELETE FROM email_tokens WHERE token_hash = ?').bind(th).run();
  return row.expires >= now() ? row.user_id : null;
}
async function sendVerification(ctx, user) {
  if (!mailEnabled(ctx.env) || user.email_verified) return;
  const token = await issueEmailToken(ctx.env, user.id, 'verify', VERIFY_TTL);
  const href = `${ctx.publicUrl}/api/auth/verify?token=${encodeURIComponent(token)}`;
  await sendMail(ctx.env, user.email, 'Confirm your Liquid Board email', mailLayout('Confirm your email', 'Tap the button to confirm this address for your Liquid Board account.', 'Confirm email', href));
}

/* ---------------- routes ---------------- */
export async function register(ctx) {
  if (ctx.env.REGISTRATION_OPEN === 'false') throw new HttpError(403, 'registration_closed', 'Sign-ups are closed right now');
  const b = await readJson(ctx.req);
  const email = normEmail(b.email), password = checkPassword(b.password), name = cleanName(b.name) || email.split('@')[0];
  await checkThrottle(ctx, 'reg:' + clientIp(ctx.req));
  const exists = await ctx.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (exists) {
    await recordFail(ctx, 'reg:' + clientIp(ctx.req));
    throw new HttpError(409, 'email_taken', 'An account with this email already exists. Sign in instead.');
  }
  const t = now(), id = randomId();
  await ctx.env.DB.prepare('INSERT INTO users (id,email,email_verified,password_hash,name,avatar,created,updated) VALUES (?,?,0,?,?,\'\',?,?)')
    .bind(id, email, await hashPassword(password), name, t, t).run();
  const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  ctx.waitUntil(sendVerification(ctx, user).catch(e => console.error(e)));
  return sessionResponse(ctx, await createSession(ctx.env, id, ctx.client.kind, ctx.req), user, 201);
}

export async function login(ctx) {
  const b = await readJson(ctx.req);
  const email = normEmail(b.email), password = String(b.password || '');
  const key = 'login:' + email;
  await checkThrottle(ctx, key);
  await checkThrottle(ctx, 'ip:' + clientIp(ctx.req));
  const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    await recordFail(ctx, key);
    await recordFail(ctx, 'ip:' + clientIp(ctx.req));
    if (user && !user.password_hash && user.google_sub) throw new HttpError(401, 'use_google', 'This account uses Continue with Google');
    throw new HttpError(401, 'bad_credentials', 'Wrong email or password');
  }
  await ctx.env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run();
  return sessionResponse(ctx, await createSession(ctx.env, user.id, ctx.client.kind, ctx.req), user);
}

export async function logout(ctx) {
  const s = await getSession(ctx);
  if (s) await ctx.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(s.tokenHash).run();
  return json({ ok: true }, 200, { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure: ctx.secure }) });
}

export async function me(ctx) {
  const s = await getSession(ctx);
  return json({ user: s ? publicUser(s.user) : null });
}

export async function updateProfile(ctx) {
  const user = await requireUser(ctx);
  const b = await readJson(ctx.req);
  const name = cleanName(b.name);
  if (!name) throw new HttpError(400, 'bad_name', 'Name cannot be empty');
  await ctx.env.DB.prepare('UPDATE users SET name = ?, updated = ? WHERE id = ?').bind(name, now(), user.id).run();
  return json({ user: publicUser({ ...user, name }) });
}

export async function changePassword(ctx) {
  const user = await requireUser(ctx);
  const b = await readJson(ctx.req);
  const next = checkPassword(b.newPassword);
  if (user.password_hash && !(await verifyPassword(String(b.currentPassword || ''), user.password_hash)))
    throw new HttpError(401, 'bad_credentials', 'Current password is wrong');
  await ctx.env.DB.prepare('UPDATE users SET password_hash = ?, updated = ? WHERE id = ?').bind(await hashPassword(next), now(), user.id).run();
  // sign out every other device
  await ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, ctx._session.tokenHash).run();
  return json({ ok: true });
}

/* POST /api/auth/sessions/revoke-others -> sign out every other device */
export async function revokeOtherSessions(ctx) {
  const user = await requireUser(ctx);
  const r = await ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, ctx._session.tokenHash).run();
  return json({ ok: true, signedOut: r.meta.changes || 0 });
}

/* GET /api/auth/sessions -> how many devices are signed in */
export async function sessions(ctx) {
  const user = await requireUser(ctx);
  const { results } = await ctx.env.DB.prepare('SELECT client, user_agent, created, last_seen, token_hash FROM sessions WHERE user_id = ? AND expires > ? ORDER BY last_seen DESC')
    .bind(user.id, now()).all();
  return json({ sessions: results.map(s => ({ client: s.client, userAgent: s.user_agent, created: s.created, lastSeen: s.last_seen, current: s.token_hash === ctx._session.tokenHash })) });
}

export async function forgotPassword(ctx) {
  if (!mailEnabled(ctx.env)) throw new HttpError(501, 'mail_disabled', 'Password reset by email is not set up yet');
  const b = await readJson(ctx.req);
  const email = normEmail(b.email);
  await checkThrottle(ctx, 'forgot:' + clientIp(ctx.req));
  await recordFail(ctx, 'forgot:' + clientIp(ctx.req));
  const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (user) {
    const token = await issueEmailToken(ctx.env, user.id, 'reset', RESET_TTL);
    const href = `${ctx.publicUrl}/#reset=${encodeURIComponent(token)}`;
    ctx.waitUntil(sendMail(ctx.env, user.email, 'Reset your Liquid Board password',
      mailLayout('Reset your password', 'Someone (hopefully you) asked to reset your password. The link works for one hour.', 'Choose a new password', href)));
  }
  return json({ ok: true }); // same answer either way: don't reveal which emails exist
}

export async function resetPassword(ctx) {
  const b = await readJson(ctx.req);
  const password = checkPassword(b.password);
  const userId = await consumeEmailToken(ctx.env, String(b.token || ''), 'reset');
  if (!userId) throw new HttpError(400, 'bad_token', 'This reset link is invalid or has expired');
  // the email link proves ownership of the address
  await ctx.env.DB.prepare('UPDATE users SET password_hash = ?, email_verified = 1, updated = ? WHERE id = ?').bind(await hashPassword(password), now(), userId).run();
  await ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  const user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  return sessionResponse(ctx, await createSession(ctx.env, userId, ctx.client.kind, ctx.req), user);
}

export async function verifyEmail(ctx) {
  const userId = await consumeEmailToken(ctx.env, ctx.url.searchParams.get('token') || '', 'verify');
  if (userId) await ctx.env.DB.prepare('UPDATE users SET email_verified = 1, updated = ? WHERE id = ?').bind(now(), userId).run();
  return infoPage(userId ? 'Email confirmed' : 'Link expired', userId ? 'Your email is confirmed. You can close this tab.' : 'This confirmation link is invalid or has expired.', '/');
}

export async function resendVerification(ctx) {
  const user = await requireUser(ctx);
  if (!mailEnabled(ctx.env)) throw new HttpError(501, 'mail_disabled', 'Email is not set up yet');
  await checkThrottle(ctx, 'verify:' + user.id);
  await recordFail(ctx, 'verify:' + user.id);
  await sendVerification(ctx, user);
  return json({ ok: true });
}

export async function deleteAccount(ctx) {
  const user = await requireUser(ctx);
  const b = await readJson(ctx.req);
  if (user.password_hash && !(await verifyPassword(String(b.password || ''), user.password_hash)))
    throw new HttpError(401, 'bad_credentials', 'Password is wrong');
  if (!user.password_hash && String(b.confirm || '').toLowerCase() !== user.email.toLowerCase()) throw new HttpError(400, 'confirm_email', 'Type your email to confirm');
  // teams this user owns: refuse while other people are in them (they'd lose their boards)
  const owned = (await ctx.env.DB.prepare(
    'SELECT t.id, t.name, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS n FROM teams t WHERE t.owner_id = ?'
  ).bind(user.id).all()).results;
  const busy = owned.filter(t => t.n > 1);
  if (busy.length) throw new HttpError(409, 'owns_teams', `You own teams with other members (${busy.map(t => t.name).join(', ')}). Delete those teams first.`);
  for (const t of owned) await deleteTeam(ctx.env, t.id, user.id);
  const mine = 'SELECT id FROM boards WHERE owner_type = \'user\' AND owner_id = ?';
  await ctx.env.DB.batch([
    ctx.env.DB.prepare(`DELETE FROM board_chunks WHERE board_id IN (${mine})`).bind(user.id),
    ctx.env.DB.prepare(`DELETE FROM board_shares WHERE board_id IN (${mine})`).bind(user.id),
    ctx.env.DB.prepare(`DELETE FROM invites WHERE kind = 'board' AND target_id IN (${mine})`).bind(user.id),
    ctx.env.DB.prepare('DELETE FROM boards WHERE owner_type = \'user\' AND owner_id = ?').bind(user.id),
    ctx.env.DB.prepare('DELETE FROM board_shares WHERE user_id = ?').bind(user.id),
    ctx.env.DB.prepare('DELETE FROM team_members WHERE user_id = ?').bind(user.id),
    ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    ctx.env.DB.prepare('DELETE FROM email_tokens WHERE user_id = ?').bind(user.id),
    ctx.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id)
  ]);
  return json({ ok: true }, 200, { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure: ctx.secure }) });
}

/* ---------------- Continue with Google ---------------- */
export const googleEnabled = env => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const googleRedirectUri = ctx => `${ctx.publicUrl}/api/auth/google/callback`;

/* GET /api/auth/google/start?redirect=/path            (web)
   GET /api/auth/google/start?desktop=<sha256(nonce)>   (desktop app opens this in the system browser) */
export async function googleStart(ctx) {
  if (!googleEnabled(ctx.env)) throw new HttpError(501, 'google_disabled', 'Google sign-in is not set up yet');
  const q = ctx.url.searchParams;
  const desktop = q.get('desktop');
  if (desktop && !/^[A-Za-z0-9_-]{43}$/.test(desktop)) throw new HttpError(400, 'bad_request', 'Bad desktop login id');
  let redirect = q.get('redirect') || '/';
  if (!redirect.startsWith('/') || redirect.startsWith('//')) redirect = '/';
  const state = randomToken(24), verifier = randomToken(48);
  await ctx.env.DB.prepare('INSERT INTO oauth_states (state,verifier,desktop_hash,redirect,created) VALUES (?,?,?,?,?)')
    .bind(state, verifier, desktop || null, redirect, now()).run();
  const p = new URLSearchParams({
    client_id: ctx.env.GOOGLE_CLIENT_ID,
    redirect_uri: googleRedirectUri(ctx),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account'
  });
  return Response.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + p, 302);
}

export async function googleCallback(ctx) {
  const q = ctx.url.searchParams;
  const state = q.get('state') || '';
  const st = state && await ctx.env.DB.prepare('SELECT * FROM oauth_states WHERE state = ?').bind(state).first();
  if (st) await ctx.env.DB.prepare('DELETE FROM oauth_states WHERE state = ?').bind(state).run();
  if (!st || now() - st.created > STATE_TTL) return infoPage('Sign-in expired', 'That sign-in attempt expired. Please try again.', '/');
  if (q.get('error') || !q.get('code')) return infoPage('Sign-in cancelled', 'Google sign-in was cancelled.', st.desktop_hash ? null : '/');

  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: q.get('code'), client_id: ctx.env.GOOGLE_CLIENT_ID, client_secret: ctx.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: googleRedirectUri(ctx), grant_type: 'authorization_code', code_verifier: st.verifier
    })
  });
  if (!tr.ok) { console.error('google token', tr.status, await tr.text()); return infoPage('Sign-in failed', 'Google did not accept the sign-in. Please try again.', '/'); }
  const tok = await tr.json();
  const ir = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` } });
  if (!ir.ok) return infoPage('Sign-in failed', 'Could not read your Google profile.', '/');
  const g = await ir.json();
  if (!g.sub || !g.email) return infoPage('Sign-in failed', 'Your Google account has no email address.', '/');
  if (!g.email_verified) return infoPage('Sign-in failed', 'Please verify your Google email first.', '/');

  const email = String(g.email).toLowerCase(), t = now();
  let user = await ctx.env.DB.prepare('SELECT * FROM users WHERE google_sub = ?').bind(g.sub).first();
  if (!user) {
    const byEmail = await ctx.env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (byEmail) {
      // Link Google to the existing account. If that account's email was never verified, whoever
      // registered it may not own the address: drop its password and sessions (anti-takeover).
      const keepPw = byEmail.email_verified ? byEmail.password_hash : null;
      await ctx.env.DB.prepare('UPDATE users SET google_sub = ?, email_verified = 1, password_hash = ?, avatar = CASE WHEN avatar = \'\' THEN ? ELSE avatar END, updated = ? WHERE id = ?')
        .bind(g.sub, keepPw, g.picture || '', t, byEmail.id).run();
      if (!byEmail.email_verified) await ctx.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(byEmail.id).run();
      user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(byEmail.id).first();
    } else {
      if (ctx.env.REGISTRATION_OPEN === 'false') return infoPage('Sign-ups closed', 'New accounts cannot be created right now.', '/');
      const id = randomId();
      await ctx.env.DB.prepare('INSERT INTO users (id,email,email_verified,password_hash,name,avatar,google_sub,created,updated) VALUES (?,?,1,NULL,?,?,?,?,?)')
        .bind(id, email, cleanName(g.name) || email.split('@')[0], g.picture || '', g.sub, t, t).run();
      user = await ctx.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    }
  }

  if (st.desktop_hash) {
    const token = await createSession(ctx.env, user.id, 'desktop', ctx.req);
    await ctx.env.DB.prepare('INSERT OR REPLACE INTO desktop_logins (hash, token, created) VALUES (?,?,?)').bind(st.desktop_hash, token, t).run();
    return infoPage('Signed in', `You're signed in as ${user.email}. Go back to the Liquid Board app — you can close this tab.`, null);
  }
  const token = await createSession(ctx.env, user.id, 'web', ctx.req);
  return new Response(null, { status: 302, headers: { location: st.redirect || '/', 'set-cookie': cookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL / 1000, secure: ctx.secure }) } });
}

/* POST /api/auth/desktop/poll { nonce } -> { pending:true } | { token, user } */
export async function desktopPoll(ctx) {
  const b = await readJson(ctx.req);
  const nonce = String(b.nonce || '');
  if (nonce.length < 32 || nonce.length > 128) throw new HttpError(400, 'bad_request', 'Bad nonce');
  const hash = await sha256(nonce);
  const row = await ctx.env.DB.prepare('SELECT * FROM desktop_logins WHERE hash = ?').bind(hash).first();
  if (!row) return json({ pending: true });
  await ctx.env.DB.prepare('DELETE FROM desktop_logins WHERE hash = ?').bind(hash).run();
  if (now() - row.created > DESKTOP_LOGIN_TTL) throw new HttpError(410, 'expired', 'Sign-in expired, please try again');
  const s = await ctx.env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').bind(await sha256(row.token)).first();
  if (!s) throw new HttpError(410, 'expired', 'Sign-in expired, please try again');
  return json({ token: row.token, user: publicUser(s) });
}

/* Tiny branded HTML page for browser-facing auth results. */
export function infoPage(title, message, backHref) {
  const back = backHref ? `<a href="${escapeHtml(backHref)}">Open Liquid Board</a>` : '';
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Liquid Board</title><link rel="icon" href="/build/icon.png">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:linear-gradient(135deg,#e1e8fa,#f6e4f0);color:#1f1e1d}
.box{max-width:420px;margin:24px;padding:32px;border-radius:26px;text-align:center;background:rgba(255,255,255,.6);border:1px solid rgba(255,255,255,.8);backdrop-filter:blur(12px);box-shadow:0 24px 56px -20px rgba(20,20,60,.3)}
img{width:72px;height:72px}h1{font-size:22px;margin:12px 0 8px}p{line-height:1.5;color:#4d4b46}a{display:inline-block;margin-top:14px;padding:9px 18px;border-radius:12px;background:#378add;color:#fff;text-decoration:none}</style></head>
<body><div class="box"><img src="/build/icon.png" alt=""><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${back}</div></body></html>`,
  { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
