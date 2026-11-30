const { app, BrowserWindow } = require('electron');
const fs=require('fs'),path=require('path');
const D=JSON.parse(fs.readFileSync(path.join(__dirname,'demo-data.json'),'utf8'));
app.whenReady().then(async()=>{
  const w=new BrowserWindow({width:1000,height:700,show:false,webPreferences:{partition:'probe-tmp'}});
  const js=c=>w.webContents.executeJavaScript(c);
  await w.loadURL('http://127.0.0.1:5180/index.html');await js('localStorage.clear()');
  await js(`localStorage.setItem('wb-index',${JSON.stringify(JSON.stringify(D.idx))});localStorage.setItem('wb-board-bshotA',${JSON.stringify(JSON.stringify(D.boards.bshotA))})`);
  await w.loadURL('http://127.0.0.1:5180/index.html?p#b=bshotA');await js('location.reload()');await new Promise(r=>setTimeout(r,1500));
  console.log('PROBE',await js(`JSON.stringify({cls:document.getElementById('view').className,bg:JSON.parse(localStorage.getItem('wb-board-bshotA')).bg,bgimg:getComputedStyle(document.getElementById('view')).backgroundImage.slice(0,80)})`));
  app.quit();
});
