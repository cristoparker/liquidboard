/* Desktop update gate.
   1. On launch (and every 30 min) ask the Worker  GET /api/app/version  what the newest and the oldest
      allowed versions are (the policy you publish with `npm run release`).
   2. Older than min_version  -> forced update: a branded window blocks the app until it is updated.
      Newer version available -> the same window, but with a "Later" button.
   3. "Update" downloads the new installer with electron-updater (from /updates/ on the Worker) and restarts into it.
      If auto-install can't run (dev build, unsigned macOS build, files missing) it offers the download link instead. */
const { app, BrowserWindow, ipcMain, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const cfg = require('./config');

let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (_) {}

const CHECK_EVERY = 30 * 60 * 1000;
let win = null, info = null, forced = false, dismissedVersion = null, downloading = false, getMainWindow = () => null;

function compareVersions(a, b) {
  const parse = v => { const [core, pre = ''] = String(v || '0').replace(/^v/, '').split('-', 2); return { n: core.split('.').map(x => parseInt(x, 10) || 0), p: pre ? pre.split('.') : [] }; };
  const A = parse(a), B = parse(b);
  for (let i = 0; i < 3; i++) { const d = (A.n[i] || 0) - (B.n[i] || 0); if (d) return d > 0 ? 1 : -1; }
  if (!A.p.length || !B.p.length) return A.p.length === B.p.length ? 0 : (A.p.length ? -1 : 1);
  for (let i = 0; i < Math.max(A.p.length, B.p.length); i++) {
    const x = A.p[i], y = B.p[i];
    if (x === undefined) return -1; if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { const d = +x - +y; if (d) return d > 0 ? 1 : -1; }
    else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

async function fetchPolicy() {
  if (!cfg.apiBase) return null;
  const url = `${cfg.apiBase}/api/app/version?platform=${process.platform}&version=${encodeURIComponent(app.getVersion())}`;
  try {
    const res = await net.fetch(url, { headers: { 'x-lb-client': `desktop/${app.getVersion()}/${process.platform}` }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const p = await res.json();
    // trust our own comparison over the server's flags (cheap sanity check)
    p.required = compareVersions(app.getVersion(), p.minVersion) < 0;
    p.updateAvailable = compareVersions(app.getVersion(), p.latest) < 0;
    return p;
  } catch (_) { return null; }        // offline: let the app run, try again later
}

function uiLang() {
  try { return fs.readFileSync(path.join(app.getPath('userData'), 'data', 'concept-board-lang.json'), 'utf8').trim() === 'en' ? 'en' : 'bn'; }
  catch (_) { return 'bn'; }
}

function send(state, extra = {}) {
  if (win && !win.isDestroyed()) win.webContents.send('update:state', { state, ...extra });
}

function showWindow(policy, isForced) {
  info = policy;
  forced = isForced;
  const parent = getMainWindow();
  const parentOk = parent && !parent.isDestroyed() && parent.isVisible();
  if (win && !win.isDestroyed()) { win.webContents.send('update:info', payload()); win.show(); win.focus(); return win; }
  win = new BrowserWindow({
    width: 440, height: 560, resizable: false, minimizable: !isForced, maximizable: false, fullscreenable: false,
    title: 'Liquid Board Update', show: false, backgroundColor: '#efeee9', autoHideMenuBar: true,
    parent: parentOk ? parent : undefined, modal: parentOk && isForced,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'update-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'update.html'), { query: { lang: uiLang() } });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => {
    win = null;
    // a forced update can't be skipped: closing the window closes the app
    if (forced && !downloading) app.quit();
  });
  return win;
}

const payload = () => ({
  current: app.getVersion(), latest: info && info.latest, notes: (info && info.notes) || '',
  forced, url: (info && info.url) || '', platform: process.platform, canAuto: canAutoUpdate()
});

function canAutoUpdate() { return !!(autoUpdater && app.isPackaged && cfg.updatesUrl); }

function manualDownload() {
  const url = (info && info.url) || (cfg.apiBase ? cfg.apiBase + '/download' : '');
  if (url && /^https?:\/\//.test(url)) shell.openExternal(url);
}

async function startUpdate() {
  if (downloading) return;
  if (!canAutoUpdate()) { send('manual', { reason: app.isPackaged ? 'unavailable' : 'dev' }); manualDownload(); return; }
  downloading = true;
  send('checking');
  try {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = /-/.test((info && info.latest) || '');
    autoUpdater.setFeedURL({ provider: 'generic', url: cfg.updatesUrl });
    const r = await autoUpdater.checkForUpdates();
    if (!r || !r.updateInfo || compareVersions(r.updateInfo.version, app.getVersion()) <= 0) {
      downloading = false;
      send('error', { message: 'missing' });
      return;
    }
    send('downloading', { percent: 0 });
    await autoUpdater.downloadUpdate();
  } catch (e) {
    downloading = false;
    send('error', { message: String((e && e.message) || e).slice(0, 300) });
  }
}

function wireAutoUpdater() {
  if (!autoUpdater) return;
  autoUpdater.logger = null;
  autoUpdater.on('download-progress', p => send('downloading', { percent: Math.round(p.percent || 0), transferred: p.transferred, total: p.total, bps: p.bytesPerSecond }));
  autoUpdater.on('update-downloaded', () => {
    send('installing');
    // give the board a moment to flush its last save, then install silently and relaunch
    setTimeout(() => { try { autoUpdater.quitAndInstall(true, true); } catch (e) { downloading = false; send('error', { message: String(e.message || e) }); } }, 1200);
  });
  autoUpdater.on('error', e => { if (downloading) { downloading = false; send('error', { message: String((e && e.message) || e).slice(0, 300) }); } });
}

/* Run the gate. Returns the policy (or null when offline / not configured). */
async function check({ fromRenderer = false } = {}) {
  const p = await fetchPolicy();
  if (!p) return null;
  if (p.required) showWindow(p, true);
  else if (p.updateAvailable && (fromRenderer || dismissedVersion !== p.latest)) showWindow(p, false);
  return p;
}

function init(mainWindowGetter) {
  getMainWindow = mainWindowGetter;
  wireAutoUpdater();
  ipcMain.on('update:get-info', e => { e.returnValue = payload(); });
  ipcMain.on('update:start', () => startUpdate());
  ipcMain.on('update:download', () => manualDownload());
  ipcMain.on('update:later', () => { if (forced) return; dismissedVersion = info && info.latest; if (win) win.close(); });
  ipcMain.on('update:quit', () => app.quit());
  // the page got a 426 from the API (this build is no longer allowed): re-check right away
  ipcMain.on('update:required', () => check({ fromRenderer: true }));
  setInterval(() => check(), CHECK_EVERY);
}

module.exports = { init, check, compareVersions };
