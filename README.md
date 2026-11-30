# Liquid Board

A macOS-style glassmorphic canvas board for productivity. Indie project, **v0.1.0 Beta**.
Design by Tasrif Ibnmizan.

- `index.html` - the whole app (single file, vanilla HTML/CSS/JS)
- `electron/` - desktop wrapper (macOS + Windows), `build/` - icon and screenshot tooling
- `backgrounds/` - CC0 nature wallpapers (see `backgrounds/CREDITS.json`), `fonts/` - Sora
- `FEATURES.md` - feature checklist and notes

## Run
- In a browser: serve this folder (e.g. `python3 -m http.server 5180`) and open `index.html`.
- Desktop: `npm install`, then `npm start`.

## Build installers
`npm run build:mac`, `npm run build:win`, `npm run build:all` -> `dist/` (unsigned).
