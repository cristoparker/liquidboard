/* Liquid Board — Cloudflare Worker entry.
   Serves the website (static assets from web-dist/), the JSON API under /api, and desktop update files under /updates. */
import { HttpError, json, now } from './lib.js';
import * as auth from './auth.js';
import * as boards from './boards.js';
import * as releases from './releases.js';
import * as teams from './teams.js';
export { BoardRoom } from './room.js';

const DESKTOP_ORIGIN = 'app://liquid';

/* X-LB-Client: "web" | "desktop/<version>/<platform>" */
function parseClient(req) {
  const h = req.headers.get('x-lb-client') || '';
  const [kind, version, platform] = h.split('/');
  if (kind === 'desktop') return { kind: 'desktop', version: version || '', platform: platform || '', raw: h };
  return { kind: 'web', version: '', platform: '', raw: h };
}

function allowedOrigins(env) {
  return new Set([DESKTOP_ORIGIN, ...String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)]);
}

function corsHeaders(req, env) {
  const origin = req.headers.get('origin');
  if (!origin || !allowedOrigins(env).has(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-lb-client',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}

/* Cookie-authenticated writes must come from our own pages: a custom header (forces a CORS preflight
   cross-site) plus an Origin check when the browser sends one. */
function checkCsrf(ctx) {
  const m = ctx.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return;
  if (!ctx.req.headers.get('x-lb-client')) throw new HttpError(403, 'csrf', 'Missing X-LB-Client header');
  const origin = ctx.req.headers.get('origin');
  if (origin && origin !== ctx.url.origin && origin !== new URL(ctx.publicUrl).origin && !allowedOrigins(ctx.env).has(origin))
    throw new HttpError(403, 'csrf', 'Origin not allowed');
}

const ROUTES = [
  ['GET', /^\/api\/health$/, ctx => json({ ok: true, time: now() })],
  ['GET', /^\/api\/config$/, ctx => json({
    google: auth.googleEnabled(ctx.env),
    passwordReset: auth.mailEnabled(ctx.env),
    registration: ctx.env.REGISTRATION_OPEN !== 'false',
    maxBoardMB: Number(ctx.env.MAX_BOARD_MB) || 25
  })],
  ['GET', /^\/api\/app\/version$/, releases.version],

  ['POST', /^\/api\/auth\/register$/, auth.register],
  ['POST', /^\/api\/auth\/login$/, auth.login],
  ['POST', /^\/api\/auth\/logout$/, auth.logout],
  ['GET', /^\/api\/auth\/me$/, auth.me],
  ['PATCH', /^\/api\/auth\/me$/, auth.updateProfile],
  ['DELETE', /^\/api\/auth\/me$/, auth.deleteAccount],
  ['POST', /^\/api\/auth\/password\/change$/, auth.changePassword],
  ['POST', /^\/api\/auth\/password\/forgot$/, auth.forgotPassword],
  ['POST', /^\/api\/auth\/password\/reset$/, auth.resetPassword],
  ['GET', /^\/api\/auth\/verify$/, auth.verifyEmail],
  ['POST', /^\/api\/auth\/verify\/resend$/, auth.resendVerification],
  ['GET', /^\/api\/auth\/google\/start$/, auth.googleStart],
  ['GET', /^\/api\/auth\/google\/callback$/, auth.googleCallback],
  ['POST', /^\/api\/auth\/desktop\/poll$/, auth.desktopPoll],

  ['GET', /^\/api\/auth\/sessions$/, auth.sessions],
  ['POST', /^\/api\/auth\/sessions\/revoke-others$/, auth.revokeOtherSessions],

  ['GET', /^\/api\/boards$/, boards.list],
  ['GET', /^\/api\/boards\/([^/]+)$/, boards.get],
  ['PUT', /^\/api\/boards\/([^/]+)$/, boards.put],
  ['DELETE', /^\/api\/boards\/([^/]+)$/, boards.remove],
  ['POST', /^\/api\/boards\/([^/]+)\/move$/, boards.move],
  ['GET', /^\/api\/boards\/([^/]+)\/access$/, boards.access],
  ['POST', /^\/api\/boards\/([^/]+)\/access$/, boards.share],
  ['DELETE', /^\/api\/boards\/([^/]+)\/access$/, boards.unshare],

  ['GET', /^\/api\/teams$/, teams.list],
  ['POST', /^\/api\/teams$/, teams.create],
  ['GET', /^\/api\/teams\/([^/]+)$/, teams.get],
  ['PATCH', /^\/api\/teams\/([^/]+)$/, teams.update],
  ['DELETE', /^\/api\/teams\/([^/]+)$/, teams.remove],
  ['POST', /^\/api\/teams\/([^/]+)\/members$/, teams.addMember],
  ['DELETE', /^\/api\/teams\/([^/]+)\/members$/, teams.removeMember],

  ['GET', /^\/api\/app\/downloads$/, releases.downloads],

  ['GET', /^\/api\/admin\/releases$/, releases.listReleases],
  ['POST', /^\/api\/admin\/releases$/, releases.publish]
];
/* routes an outdated desktop build may still call (so it can find out it must update) */
const ALWAYS_ALLOWED = /^\/api\/(health|config|app\/version|app\/downloads)$/;

async function handleApi(ctx) {
  const { req, url } = ctx;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
  checkCsrf(ctx);
  if (!ALWAYS_ALLOWED.test(url.pathname)) {
    const outdated = await releases.isOutdated(ctx.env, ctx.client);
    if (outdated) throw new HttpError(426, 'update_required', 'This version of Liquid Board is out of date. Please update.', {
      latest: outdated.version, minVersion: outdated.min_version, url: outdated.url || ''
    });
  }
  let pathMatched = false;
  for (const [method, re, fn] of ROUTES) {
    const m = re.exec(url.pathname);
    if (!m) continue;
    pathMatched = true;
    if (method === req.method) return fn(ctx, ...m.slice(1));
  }
  if (pathMatched) throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
  throw new HttpError(404, 'not_found', 'No such API route');
}

export default {
  async fetch(req, env, ectx) {
    const url = new URL(req.url);
    const ctx = {
      req, env, url,
      client: parseClient(req),
      publicUrl: (env.PUBLIC_URL || url.origin).replace(/\/+$/, ''),
      secure: url.protocol === 'https:',
      waitUntil: p => ectx.waitUntil(p)
    };

    const liveM = /^\/api\/boards\/([^/]+)\/live$/.exec(url.pathname);
    if (liveM) {
      try {
        if (!env.DB) throw new HttpError(500, 'no_db', 'D1 binding "DB" is missing');
        const outdated = await releases.isOutdated(env, ctx.client);
        if (outdated) throw new HttpError(426, 'update_required', 'Please update Liquid Board');
        return await boards.live(ctx, liveM[1]);
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
        console.error(e && e.stack || e);
        return json({ error: 'server_error', message: 'Something went wrong' }, 500);
      }
    }

    if (url.pathname.startsWith('/api/')) {
      let res;
      try {
        if (!env.DB) throw new HttpError(500, 'no_db', 'D1 binding "DB" is missing — see DEPLOY.md');
        res = await handleApi(ctx);
      } catch (e) {
        if (e instanceof HttpError) res = json({ error: e.code, message: e.message, ...(e.extra || {}) }, e.status);
        else { console.error(e && e.stack || e); res = json({ error: 'server_error', message: 'Something went wrong' }, 500); }
      }
      const h = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders(req, env))) h.set(k, v);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }

    if (url.pathname.startsWith('/updates/')) return releases.updateFile(ctx, url.pathname.slice('/updates/'.length));
    const dl = /^\/download\/(windows|mac-arm64|mac-x64)\/?$/.exec(url.pathname);
    if (dl) return releases.downloadRedirect(ctx, dl[1]);

    if (env.ASSETS) return env.ASSETS.fetch(req);
    return new Response('Not found', { status: 404 });
  },

  /* daily housekeeping (see [triggers] in wrangler.toml) */
  async scheduled(_event, env) {
    const t = now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(t),
      env.DB.prepare('DELETE FROM oauth_states WHERE created < ?').bind(t - 3600_000),
      env.DB.prepare('DELETE FROM desktop_logins WHERE created < ?').bind(t - 3600_000),
      env.DB.prepare('DELETE FROM email_tokens WHERE expires < ?').bind(t),
      env.DB.prepare('DELETE FROM login_attempts WHERE at < ?').bind(t - 24 * 3600_000),
      // tombstones only need to live long enough for every device to sync once
      env.DB.prepare('DELETE FROM boards WHERE deleted = 1 AND server_updated < ?').bind(t - 180 * 24 * 3600_000)
    ]);
  }
};
