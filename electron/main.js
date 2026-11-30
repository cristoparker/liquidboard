const { app, BrowserWindow, Menu, shell, ipcMain, protocol, net, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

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

/* ---- open another desktop app by name (the "open app" button card) ---- */
ipcMain.handle('open-app', (_e, name) => new Promise((resolve, reject) => {
  name = name.trim(); if (!name) return reject(new Error('empty'));
  const done = err => err ? reject(err) : resolve(true);
  if (isMac) execFile('open', ['-a', name], done);
  else if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', name], { windowsHide: true }, done);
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
    backgroundColor: '#efeee9',
    titleBarStyle: isMac ? 'hiddenInset' : (isWin ? 'hidden' : 'default'),
    titleBarOverlay: isWin ? { color: '#00000000', symbolColor: '#1f1e1d', height: 52 } : undefined,
    trafficLightPosition: isMac ? { x: 18, y: 18 } : undefined,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false }
  });
  if (st.max) win.maximize();
  const save = () => { if (win.isDestroyed()) return; const b = win.getNormalBounds(); try { fs.writeFileSync(stateFile, JSON.stringify({ ...b, max: win.isMaximized() })); } catch (_) {} };
  win.on('close', save);
  win.loadURL('app://liquid/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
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
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  buildMenu();
  const win = createWindow();

  /* self-test: `WB_SELFTEST=1 npx electron .` prints a few facts and quits */
  if (process.env.WB_SELFTEST) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const r = await win.webContents.executeJavaScript(`(async()=>{
          WB_NATIVE.store.set('selftest','ok');
          let clip='n/a'; try{await navigator.clipboard.writeText('lb-test'); clip=await navigator.clipboard.readText()}catch(e){clip='ERR '+e.message}
          return JSON.stringify({native:!!window.WB_NATIVE,plat:WB_NATIVE.platform,store:WB_NATIVE.store.get('selftest'),secure:isSecureContext,clip,title:document.title,font:document.fonts.check('800 20px Sora'),menu:document.documentElement.hasAttribute('data-menu')})})()`);
        console.log('SELFTEST', r);
      } catch (e) { console.log('SELFTEST ERROR', e.message); }
      WB_NATIVE_CLEAN(); app.quit();
    });
  }
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
function WB_NATIVE_CLEAN() { try { fs.unlinkSync(fileFor('selftest')); } catch (_) {} }
app.on('window-all-closed', () => { if (!isMac) app.quit(); });
