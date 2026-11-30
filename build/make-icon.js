/* Renders build/icon.html to build/icon.png (1024x1024, transparent). Run: npx electron build/make-icon.js */
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, useContentSize: true, frame: false, transparent: true, hasShadow: false, show: true, webPreferences: { offscreen: false } });
  await w.loadFile(path.join(__dirname, 'icon.html'));
  await new Promise(r => setTimeout(r, 800));
  let img = await w.webContents.capturePage();
  const s = img.getSize(); if (s.width !== 1024) img = img.resize({ width: 1024, height: 1024, quality: 'best' });
  fs.writeFileSync(path.join(__dirname, 'icon.png'), img.toPNG());
  console.log('icon written', s);
  app.quit();
});
