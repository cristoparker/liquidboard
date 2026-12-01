# Liquid Board

A macOS-style glassmorphic canvas board for productivity. Indie project, **v0.1.0 Beta**.
Design by Tasrif Ibnmizan.

**Live:** https://liquidboard.devsuki.com

- `index.html` - the whole board app (single file, vanilla HTML/CSS/JS)
- `cloud.js` - accounts + cloud sync, shared by the website and the desktop app
- `server/` - Cloudflare Worker (API) + D1 migrations
- `electron/` - desktop wrapper (macOS + Windows) with the forced-update window
- `scripts/` - web build, release publishing, API smoke test
- `backgrounds/` - CC0 nature wallpapers (see `backgrounds/CREDITS.json`), `fonts/` - Sora
- `FEATURES.md` - feature checklist and notes, `DEPLOY.md` - **Cloudflare setup, releases, sync design**

## Run
- Web + API locally: `npm install`, `npm run db:migrate:local`, `npm run dev:web` → http://localhost:8787
- Desktop: `npm start` (uses `apiBase` from `app.config.json`; `$env:LB_API_BASE="http://localhost:8787"` to use the local API)

## Deploy / release
- Website + API: `npm run deploy` (first-time setup in `DEPLOY.md`)
- Desktop installers: `npm run build:win`, `npm run build:mac` → `dist/`
- Ship a desktop update (forces old versions to update): `npm run release -- --notes "..."`
