/* Copies the website files into web-dist/ for Cloudflare Workers static assets.
   Run: npm run build:web   (npm run deploy and npm run dev:web run it for you) */
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'web-dist');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (const f of ['index.html', 'cloud.js', 'cloud-ui.js', 'live.js', 'privacy.html', 'tos.html', 'download.html']) cpSync(join(ROOT, f), join(OUT, f));
for (const d of ['fonts', 'backgrounds']) cpSync(join(ROOT, d), join(OUT, d), { recursive: true });
mkdirSync(join(OUT, 'build'), { recursive: true });
cpSync(join(ROOT, 'build', 'icon.png'), join(OUT, 'build', 'icon.png'));
if (existsSync(join(ROOT, 'build', 'favicon.png'))) cpSync(join(ROOT, 'build', 'favicon.png'), join(OUT, 'favicon.png'));

writeFileSync(join(OUT, 'manifest.webmanifest'), JSON.stringify({
  name: 'Liquid Board', short_name: 'Liquid Board', start_url: '/', display: 'standalone',
  background_color: '#efeee9', theme_color: '#efeee9',
  icons: [{ src: '/build/icon.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' }]
}, null, 2));

/* Workers static-assets header rules */
writeFileSync(join(OUT, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/index.html
  Cache-Control: no-cache
/
  Cache-Control: no-cache
/cloud.js
  Cache-Control: no-cache
/cloud-ui.js
  Cache-Control: no-cache
/live.js
  Cache-Control: no-cache
/fonts/*
  Cache-Control: public, max-age=31536000, immutable
/backgrounds/*
  Cache-Control: public, max-age=604800
`);

writeFileSync(join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /api/\n');
console.log('web-dist ready');
