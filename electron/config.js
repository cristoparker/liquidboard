/* Desktop runtime config: where the Liquid Board API lives.
   app.config.json is bundled with the app; LB_API_BASE overrides it for local testing:
     PowerShell:  $env:LB_API_BASE="http://localhost:8787"; npm start */
const path = require('path');
const fs = require('fs');

let file = {};
try { file = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.config.json'), 'utf8')); } catch (_) {}

function clean(u) {
  u = String(u || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u) || /YOUR-SUBDOMAIN/i.test(u)) return '';   // placeholder = cloud features off
  return u;
}

const apiBase = clean(process.env.LB_API_BASE || file.apiBase);
module.exports = {
  apiBase,
  updatesUrl: clean(process.env.LB_UPDATES_URL || file.updatesUrl) || (apiBase ? apiBase + '/updates' : '')
};
