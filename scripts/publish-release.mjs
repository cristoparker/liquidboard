/* Ship a desktop update.
   1) bump "version" in package.json, 2) npm run build:win (and/or build:mac), 3) run:

      $env:ADMIN_TOKEN="..."; npm run release -- --notes "What changed"

   Uploads the installers + latest*.yml from dist/ to the R2 bucket (served at /updates/ by the Worker),
   then tells the API about the new version. By default the release is FORCED: every older desktop build
   is blocked until it updates. Use --optional to only offer it (old builds keep working).

   Options:
     --notes "text"     release notes shown in the update window
     --optional         don't force; older builds get a "Later" button
     --min 0.2.0        oldest version still allowed (implies --optional style policy with this floor)
     --platform win32   only publish the policy for one platform (win32 | darwin); default: '*' (all)
     --url https://…    manual download page shown when auto-update can't run
     --skip-upload      only update the policy (files already uploaded)
     --bucket NAME      R2 bucket (default liquid-board-updates) */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const appCfg = JSON.parse(readFileSync(join(ROOT, 'app.config.json'), 'utf8'));

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : def; };
const version = pkg.version;
const bucket = opt('bucket', 'liquid-board-updates');
const notes = opt('notes', '');
const platform = opt('platform', '*');
const apiBase = String(process.env.LB_API_BASE || appCfg.apiBase).replace(/\/+$/, '');
const adminToken = process.env.ADMIN_TOKEN;

if (/YOUR-SUBDOMAIN/.test(apiBase)) { console.error('Set apiBase in app.config.json first.'); process.exit(1); }
if (!adminToken) { console.error('Set the ADMIN_TOKEN environment variable (same value as the Worker secret).'); process.exit(1); }

function wrangler(argv) {
  const r = spawnSync('npx', ['wrangler', ...argv], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('wrangler failed:', argv.join(' ')); process.exit(1); }
}

/* files referenced by an electron-builder update manifest */
function manifestFiles(yml) {
  const text = readFileSync(join(DIST, yml), 'utf8');
  const v = (text.match(/^version:\s*(.+)$/m) || [])[1];
  if (v && v.trim().replace(/['"]/g, '') !== version) { console.error(`${yml} is for ${v}, package.json says ${version}. Rebuild first.`); process.exit(1); }
  const names = new Set([...text.matchAll(/^\s*(?:-\s*)?url:\s*(.+)$/gm), ...text.matchAll(/^path:\s*(.+)$/gm)].map(m => m[1].trim().replace(/^['"]|['"]$/g, '')));
  const out = [];
  for (const n of names) {
    const f = join(DIST, decodeURIComponent(n));
    if (!existsSync(f)) { console.error('Missing file referenced by', yml, ':', n); process.exit(1); }
    out.push(f);
    if (existsSync(f + '.blockmap')) out.push(f + '.blockmap');
  }
  return out;
}

if (!opt('skip-upload', false)) {
  const manifests = ['latest.yml', 'latest-mac.yml', 'latest-linux.yml'].filter(m => existsSync(join(DIST, m)));
  if (!manifests.length) { console.error('No latest*.yml in dist/. Run npm run build:win / build:mac first.'); process.exit(1); }
  const binaries = [...new Set(manifests.flatMap(manifestFiles))];
  // the download page offers the .dmg / .exe installers even when the update manifest only lists the .zip
  for (const f of readdirSync(DIST)) {
    if (/\.(dmg|exe)$/i.test(f) && f.includes(version) && !binaries.some(b => basename(b) === f)) binaries.push(join(DIST, f));
  }
  // binaries first, manifests last: a client must never see a manifest that points at a file that isn't there yet
  for (const f of binaries) {
    console.log('↑', basename(f));
    wrangler(['r2', 'object', 'put', `${bucket}/${basename(f)}`, '--file', f, '--remote', '--content-type', 'application/octet-stream']);
  }
  for (const m of manifests) {
    console.log('↑', m);
    wrangler(['r2', 'object', 'put', `${bucket}/${m}`, '--file', join(DIST, m), '--remote', '--content-type', 'text/yaml', '--cache-control', 'no-store']);
  }
}

const min = opt('min', null);
// the "Open download page" button (used when auto-update can't run, e.g. unsigned macOS builds)
const body = { platform, version, notes: notes === true ? '' : notes, url: (opt('url', '') || '') || apiBase + '/download' };
if (min) { body.force = false; body.minVersion = min; }
else body.force = !opt('optional', false);
if (!body.force && !body.minVersion) body.minVersion = '0.0.0';

const res = await fetch(apiBase + '/api/admin/releases', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json', 'x-lb-client': 'release-script' },
  body: JSON.stringify(body)
});
const out = await res.json().catch(() => ({}));
if (!res.ok) { console.error('Publishing the release policy failed:', res.status, out); process.exit(1); }
console.log(`\nReleased v${out.version} for ${out.platform}. Oldest allowed version: ${out.minVersion}${out.minVersion === out.version ? ' (forced update)' : ''}.`);
