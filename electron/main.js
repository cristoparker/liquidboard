const { app, BrowserWindow, Menu, shell, ipcMain, protocol, net, session, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');
const cfg = require('./config');
const updater = require('./updater');

const ROOT = path.join(__dirname, '..');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

/* One running copy only (the updater's installer also relies on this). A second launch focuses the first. */
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
let mainWin = null;
app.on('second-instance', () => { if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible()) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

/* Serve the app from a secure custom origin so navigator.clipboard, fetch() etc. work (file:// would not). */
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

/* ---- real-file storage: one JSON file per key under userData/data ---- */
const DATA = path.join(app.getPath('userData'), 'data');
fs.mkdirSync(DATA, { recursive: true });
const fileFor = k => path.join(DATA, encodeURIComponent(String(k)) + '.json');
ipcMain.on('store:get', (e, k) => { try { e.returnValue = fs.readFileSync(fileFor(k), 'utf8'); } catch (_) { e.returnValue = null; } });
ipcMain.on('store:set', (e, k, v) => {
  try { const f = fileFor(k), t = f + '.tmp'; fs.writeFileSync(t, String(v)); fs.renameSync(t, f); e.returnValue = true; }
  catch (_) { e.returnValue = false; }
});
ipcMain.on('store:remove', (e, k) => { try { fs.unlinkSync(fileFor(k)); } catch (_) {} e.returnValue = true; });

/* ---- account session token, encrypted with the OS keychain (DPAPI / Keychain / libsecret) ---- */
const AUTH_FILE = path.join(app.getPath('userData'), 'auth.bin');
ipcMain.on('auth:get', e => {
  try {
    const buf = fs.readFileSync(AUTH_FILE);
    e.returnValue = buf[0] === 1 ? safeStorage.decryptString(buf.subarray(1)) : buf.subarray(1).toString('utf8');
  } catch (_) { e.returnValue = null; }
});
ipcMain.on('auth:set', (e, token) => {
  try {
    const t = String(token || '');
    const enc = safeStorage.isEncryptionAvailable();
    const body = enc ? safeStorage.encryptString(t) : Buffer.from(t, 'utf8');
    fs.writeFileSync(AUTH_FILE, Buffer.concat([Buffer.from([enc ? 1 : 0]), body]), { mode: 0o600 });
    e.returnValue = true;
  } catch (_) { e.returnValue = false; }
});
ipcMain.on('auth:clear', e => { try { fs.unlinkSync(AUTH_FILE); } catch (_) {} e.returnValue = true; });

ipcMain.on('app:info', e => { e.returnValue = { version: app.getVersion(), apiBase: cfg.apiBase }; });

/* open http(s) links (e.g. "Continue with Google") in the user's real browser */
ipcMain.on('open-external', (_e, url) => { try { const u = new URL(String(url)); if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString()); } catch (_) {} });

/* ---- open another desktop app by name (the "open app" button card) ----
   Only plain app names: `cmd /c start` would otherwise run anything after & | < > etc. */
const APP_NAME_RE = /^[\p{L}\p{N} ._+()'-]{1,80}$/u;
ipcMain.handle('open-app', (_e, name) => new Promise((resolve, reject) => {
  name = String(name || '').trim();
  if (!name || !APP_NAME_RE.test(name)) return reject(new Error('invalid app name'));
  const done = err => err ? reject(err) : resolve(true);
  if (isMac) execFile('open', ['-a', name], done);
  else if (isWin) execFile('cmd', ['/c', 'start', '""', `"${name}"`], { windowsHide: true, windowsVerbatimArguments: true }, done);
  else execFile('xdg-open', [name], done);
}));

/* Windows: the page tells us when the chrome is dark so the min/max/close glyphs stay visible */
ipcMain.on('chrome-dark', (e, dark) => { if (!isWin) return; const w = BrowserWindow.fromWebContents(e.sender); try { w && w.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#f2f2f6' : '#1f1e1d', height: 52 }); } catch (_) {} });

/* ---- window size memory ---- */
const stateFile = path.join(app.getPath('userData'), 'window.json');
const loadState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (_) { return {}; } };

function createWindow() {
  const st = loadState();
  const win = new BrowserWindow({
    width: st.width || 1360, height: st.height || 860, x: st.x, y: st.y,
    minWidth: 760, minHeight: 520,
    title: 'Liquid Board',
    show: false,
    icon: path.join(ROOT, 'build', 'icon.png'),
    backgroundColor: '#efeee9',
    titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
    titleBarOverlay: isWin ? { color: '#00000000', symbolColor: '#1f1e1d', height: 52 } : undefined,
    trafficLightPosition: isMac ? { x: 18, y: 18 } : undefined,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  const save = () => { if (win.isDestroyed()) return; const b = win.getNormalBounds(); try { fs.writeFileSync(stateFile, JSON.stringify({ ...b, max: win.isMaximized() })); } catch (_) {} };
  win.on('close', save);
  win.loadURL('app://liquid/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win._restoreMax = !!st.max;
  return win;
}

/* On macOS the Edit menu gives text fields their Cmd+C/V/X/A/Z; registerAccelerator:false keeps the keystroke
   flowing to the page too, so the board's own card copy/paste/undo handlers (keydown) keep working. */
function buildMenu() {
  const noReg = role => ({ role, registerAccelerator: false });
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [isMac ? { role: 'close' } : { role: 'quit' }] },
    { label: 'Edit', submenu: [noReg('undo'), noReg('redo'), { type: 'separator' }, noReg('cut'), noReg('copy'), noReg('paste'), noReg('selectAll')] },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { label: 'Help', submenu: [{ label: 'Check for Updates…', click: () => updater.check({ fromRenderer: true }) }] },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  const ROOT_SEP = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT_SEP)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  buildMenu();

  mainWin = createWindow();
  updater.init(() => mainWin);

  /* Update gate: an outdated build never shows the board. We wait up to 2.5 s for the answer before showing
     the window; if the answer comes later and says "required", the update window opens as a blocking modal. */
  let blocked = false;
  const gate = process.env.WB_SELFTEST ? Promise.resolve(null) : updater.check().then(p => { if (p && p.required) { blocked = true; if (!mainWin.isDestroyed() && !mainWin.isVisible()) mainWin.hide(); } return p; });
  mainWin.once('ready-to-show', async () => {
    await Promise.race([gate, new Promise(r => setTimeout(r, 2500))]);
    if (blocked || mainWin.isDestroyed()) return;
    if (mainWin._restoreMax) mainWin.maximize();
    mainWin.show();
  });

  /* self-test: `WB_SELFTEST=1 npx electron .` prints a few facts and quits */
  if (process.env.WB_SELFTEST) {
    mainWin.webContents.once('did-finish-load', async () => {
      try {
        const r = await mainWin.webContents.executeJavaScript(`(async()=>{
          WB_NATIVE.store.set('selftest','ok');
          let clip='n/a'; try{await navigator.clipboard.writeText('lb-test'); clip=await navigator.clipboard.readText()}catch(e){clip='ERR '+e.message}
          return JSON.stringify({native:!!window.WB_NATIVE,plat:WB_NATIVE.platform,ver:WB_NATIVE.version,api:WB_NATIVE.apiBase,cloud:!!window.LBCloud,store:WB_NATIVE.store.get('selftest'),secure:isSecureContext,clip,title:document.title,font:document.fonts.check('800 20px Sora'),menu:document.documentElement.hasAttribute('data-menu')})})()`);
        console.log('SELFTEST', r);
      } catch (e) { console.log('SELFTEST ERROR', e.message); }
      try { fs.unlinkSync(fileFor('selftest')); } catch (_) {}
      app.quit();
    });
  }
  app.on('activate', () => {
    if (!mainWin || mainWin.isDestroyed()) { mainWin = createWindow(); mainWin.once('ready-to-show', () => mainWin.show()); }
    else if (mainWin.isVisible()) mainWin.focus();
  });
});
app.on('window-all-closed', () => { if (!isMac) app.quit(); });
