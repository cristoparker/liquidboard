/* Renders demo screenshots for the landing page into shots/. Run: npx electron build/shots.js  (needs the dev server on :5180) */
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-data.json'), 'utf8'));
const OUT = path.join(__dirname, '..', 'shots'); fs.mkdirSync(OUT, { recursive: true });
const URL0 = 'http://127.0.0.1:5180/index.html';
const wait = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: true, webPreferences: { partition: 'shots-tmp' } });
  const js = c => w.webContents.executeJavaScript(c);
  const shot = async name => { await wait(1400); let img = await w.webContents.capturePage(); const s = img.getSize(); if (s.width > 2000) img = img.resize({ width: 2000 }); fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG()); console.log('shot', name, s); };
  await w.loadURL(URL0); await js('localStorage.clear()');
  const seed = (extra = {}) => js(`(()=>{localStorage.setItem('wb-index',${JSON.stringify(JSON.stringify(D.idx))});` +
    Object.entries(D.boards).map(([id, d]) => `localStorage.setItem('wb-board-${id}',${JSON.stringify(JSON.stringify(d))});`).join('') +
    `localStorage.setItem('concept-board-lang','en');localStorage.setItem('wb-noanim','1');` +
    Object.entries(extra).map(([k, v]) => `localStorage.setItem('${k}','${v}');`).join('') + `})()`);
  const open = async (hash, extra) => { await js('localStorage.clear()'); await seed(extra); await w.loadURL(URL0 + (hash || '') + '?' + Date.now()); if (hash) await js(`location.hash='${hash}'`); };
  // 1 menu light, 2 menu dark
  await open('', { 'wb-menu-theme': 'light' }); await w.loadURL(URL0 + '?a'); await shot('menu-light');
  await open('', { 'wb-menu-theme': 'dark' }); await w.loadURL(URL0 + '?b'); await shot('menu-dark');
  // 3 board A light
  await js('localStorage.setItem("wb-menu-theme","light")');
  await w.loadURL(URL0 + '?c#b=bshotA'); await js('location.reload()'); await shot('board-client');
  // 4 board B dark
  await w.loadURL(URL0 + '?d#b=bshotB'); await js('location.reload()'); await shot('board-art-dark');
  // 5 board C translucent
  await js('localStorage.setItem("wb-trans","1")');
  await w.loadURL(URL0 + '?e#b=bshotC'); await js('location.reload()'); await wait(5000); await shot('board-translucent');
  // minimal boards
  await js('localStorage.setItem("wb-trans","0")');
  await w.loadURL(URL0 + '?g#b=bshotD'); await js('location.reload()'); await shot('board-minimal-white');
  await w.loadURL(URL0 + '?h#b=bshotE'); await js('location.reload()'); await shot('board-minimal-paper');
  await w.loadURL(URL0 + '?i#b=bshotF'); await js('location.reload()'); await shot('board-full');
  // 6 settings
  await js('localStorage.setItem("wb-trans","0")');
  await w.loadURL(URL0 + '?f#b=bshotA'); await js('location.reload()'); await wait(800);
  await js('document.getElementById("setbtn").click()'); await shot('settings');
  await js('localStorage.clear()'); app.quit();
});
