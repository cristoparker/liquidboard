/* Desktop release policy + update file hosting.
   - GET  /api/app/version?platform=win32&version=0.1.0   -> what the desktop app should do
   - POST /api/admin/releases (Bearer ADMIN_TOKEN)         -> publish a new policy row
   - GET  /updates/<file>                                  -> electron-updater feed files from the R2 bucket */
import { HttpError, json, readJson, now, compareVersions, safeEqual } from './lib.js';

const PLATFORMS = ['win32', 'darwin', 'linux', '*'];

export async function policyFor(env, platform) {
  const { results } = await env.DB.prepare('SELECT * FROM app_releases WHERE platform IN (?, \'*\')').bind(platform || '*').all();
  // a platform-specific row beats the '*' row
  const row = results.find(r => r.platform === platform) || results.find(r => r.platform === '*');
  if (row) return row;
  if (env.DESKTOP_LATEST_VERSION)
    return { platform: '*', version: env.DESKTOP_LATEST_VERSION, min_version: env.DESKTOP_MIN_VERSION || '0.0.0', notes: '', url: env.DESKTOP_DOWNLOAD_URL || '' };
  return null;
}

/* Is this desktop build still allowed to talk to the API? */
export async function isOutdated(env, client) {
  if (client.kind !== 'desktop' || !client.version) return null;
  const p = await policyFor(env, client.platform);
  if (p && compareVersions(client.version, p.min_version) < 0) return p;
  return null;
}

export async function version(ctx) {
  const q = ctx.url.searchParams;
  const platform = q.get('platform') || ctx.client.platform || '*';
  const current = q.get('version') || ctx.client.version || '0.0.0';
  const p = await policyFor(ctx.env, platform);
  if (!p) return json({ current, latest: current, minVersion: '0.0.0', updateAvailable: false, required: false, notes: '', url: '' });
  return json({
    current,
    latest: p.version,
    minVersion: p.min_version,
    updateAvailable: compareVersions(current, p.version) < 0,
    required: compareVersions(current, p.min_version) < 0,
    notes: p.notes,
    url: p.url || ctx.env.DESKTOP_DOWNLOAD_URL || ''
  });
}

function requireAdmin(ctx) {
  const want = ctx.env.ADMIN_TOKEN;
  const got = (ctx.req.headers.get('authorization') || '').replace(/^Bearer\s+/, '');
  if (!want || want.length < 24 || !safeEqual(got, want)) throw new HttpError(401, 'unauthorized', 'Admin token required');
}

/* POST /api/admin/releases { platform:'*'|'win32'|'darwin', version, minVersion?, force?, notes?, url? }
   force:true (the default) makes minVersion = version, i.e. every older desktop build must update. */
export async function publish(ctx) {
  requireAdmin(ctx);
  const b = await readJson(ctx.req);
  const platform = PLATFORMS.includes(b.platform) ? b.platform : '*';
  const ver = String(b.version || '').trim();
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(ver)) throw new HttpError(400, 'bad_version', 'version must look like 1.2.3 or 1.2.3-beta.1');
  const force = b.force !== false;
  const min = force ? ver : String(b.minVersion || '0.0.0').trim();
  if (compareVersions(min, ver) > 0) throw new HttpError(400, 'bad_version', 'minVersion cannot be newer than version');
  await ctx.env.DB.prepare('INSERT OR REPLACE INTO app_releases (platform,version,min_version,notes,url,created) VALUES (?,?,?,?,?,?)')
    .bind(platform, ver, min, String(b.notes || '').slice(0, 4000), String(b.url || '').slice(0, 500), now()).run();
  return json({ ok: true, platform, version: ver, minVersion: min });
}

export async function listReleases(ctx) {
  requireAdmin(ctx);
  const { results } = await ctx.env.DB.prepare('SELECT * FROM app_releases ORDER BY platform').all();
  return json({ releases: results });
}

/* electron-updater "generic" feed. Files are uploaded by scripts/publish-release.mjs. */
export async function updateFile(ctx, key) {
  if (!ctx.env.UPDATES) return new Response('Update hosting is not configured', { status: 404 });
  key = decodeURIComponent(key || '');
  if (!key || key.includes('..') || key.startsWith('/')) return new Response('Not found', { status: 404 });
  const obj = await ctx.env.UPDATES.get(key, { range: ctx.req.headers, onlyIf: ctx.req.headers });
  if (!obj) return new Response('Not found', { status: 404 });
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag);
  h.set('accept-ranges', 'bytes');
  // the yml manifests must never be cached, binaries are immutable (versioned names)
  h.set('cache-control', /\.ya?ml$/i.test(key) ? 'no-store' : 'public, max-age=31536000, immutable');
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers: h });
  let status = 200;
  if (obj.range && ctx.req.headers.has('range')) {
    const r = obj.range, start = r.offset ?? (obj.size - r.suffix), len = r.length ?? (obj.size - start);
    h.set('content-range', `bytes ${start}-${start + len - 1}/${obj.size}`);
    h.set('content-length', String(len));
    status = 206;
  } else h.set('content-length', String(obj.size));
  return new Response(obj.body, { status, headers: h });
}
