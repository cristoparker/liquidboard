/* Liquid Board — account page, sharing and teams UI (web + desktop). Needs cloud.js (window.LBCloud). */
(function () {
  'use strict';
  const C = window.LBCloud;
  if (!C) return;
  const L = C.L;
  const $ = (s, r = document) => r.querySelector(s);

  /* tiny DOM builder: el('div.cls', {attr}, child, ...) — text children are always text, never HTML */
  function el(spec, attrs, ...kids) {
    const [tag, ...cls] = spec.split('.');
    const e = document.createElement(tag || 'div');
    if (cls.length) e.className = cls.join(' ');
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'html') e.innerHTML = v;          // only ever used with our own static SVG strings
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
    return e;
  }
  const avatar = (u, cls = 'lbav') => el('span.' + cls, { html: C.avatarHtml(u || {}) });
  const fmtDate = t => t ? new Date(t).toLocaleDateString(L('bn-BD', 'en-US'), { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round((n || 0) / 1024)) + ' KB';
  const ROLE = {
    owner: () => L('মালিক', 'Owner'), admin: () => L('অ্যাডমিন', 'Admin'), member: () => L('সদস্য', 'Member'),
    editor: () => L('এডিট করতে পারবে', 'Can edit'), viewer: () => L('শুধু দেখতে পারবে', 'Can view')
  };
  const roleLabel = r => (ROLE[r] ? ROLE[r]() : r);
  const ICON = {
    user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6"/></svg>',
    boards: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="7.5" height="6.5" rx="2"/><rect x="13" y="4.5" width="7.5" height="10" rx="2"/><rect x="3.5" y="13" width="7.5" height="6.5" rx="2"/><rect x="13" y="16.5" width="7.5" height="3" rx="1.5"/></svg>',
    team: '<svg viewBox="0 0 24 24"><circle cx="9" cy="9" r="3.2"/><circle cx="17" cy="10" r="2.5"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M15 14.6c2.6-.3 4.8 1.2 5.5 4.4"/></svg>',
    dl: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M14.5 6 8.5 12l6 6"/></svg>',
    share: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M17 8v6M14 11h6"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.5 6"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0L5 12.6a4.5 4.5 0 0 0 6.4 6.4l1.1-1"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'
  };
  const ico = n => el('i.lbi', { html: ICON[n] });

  const css = `
#lbpage{position:fixed;inset:0;z-index:1900;display:none;overflow:auto;color:#1f1e1d;font-size:14px;
  background:radial-gradient(60% 55% at 86% 4%,rgba(140,188,245,.45),transparent 70%),radial-gradient(55% 50% at 6% 100%,rgba(238,122,166,.28),transparent 70%),linear-gradient(135deg,#e6ebf7,#f5ebf1)}
#lbpage.show{display:block}
.lbwrap{display:grid;grid-template-columns:230px 1fr;gap:22px;max-width:1080px;margin:0 auto;padding:28px 22px 60px;min-height:100%;box-sizing:border-box}
html[data-native][data-plat=darwin] .lbwrap{padding-top:52px}
.lbnav{position:sticky;top:24px;align-self:start;padding:16px;border-radius:24px;border:1px solid rgba(255,255,255,.8);
  background:linear-gradient(150deg,rgba(255,255,255,.66),rgba(255,255,255,.36));-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);box-shadow:inset 1px 1px 1px -.5px #fff,0 24px 50px -24px rgba(20,20,60,.32)}
.lbme{display:flex;align-items:center;gap:10px;padding:4px 4px 14px;margin-bottom:8px;border-bottom:1px solid rgba(20,20,40,.08)}
.lbme b{display:block;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbme small{display:block;font-size:11.5px;color:#6b6962;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px}
.lbav{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;flex:none;overflow:hidden;color:#fff;font-weight:700;font-size:14px;background:linear-gradient(135deg,#5b9bea,#7c4dff)}
.lbav img{width:100%;height:100%;object-fit:cover}
.lbav.lg{width:64px;height:64px;font-size:26px}
.lbav.sm{width:28px;height:28px;font-size:12px}
.lbnav button,.lbnav a{display:flex;align-items:center;gap:10px;width:100%;height:38px;padding:0 10px;margin:2px 0;border:0;border-radius:12px;background:none;color:inherit;font:inherit;font-weight:550;text-decoration:none;cursor:pointer;text-align:left}
.lbnav button:hover,.lbnav a:hover{background:rgba(255,255,255,.6)}
.lbnav button.on{background:#fff;box-shadow:0 1px 2px rgba(20,20,40,.08),0 6px 16px -8px rgba(20,20,60,.3)}
.lbi{display:inline-grid;place-items:center;width:18px;height:18px;flex:none}
.lbi svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.lbnav .sep{height:1px;background:rgba(20,20,40,.08);margin:8px 2px}
.lbmain{min-width:0}
.lbh{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:6px 4px 16px;flex-wrap:wrap}
.lbh h1{margin:0;font-size:26px;font-weight:750;letter-spacing:-.01em}
.lbh p{margin:2px 0 0;color:#6b6962;font-size:13px}
.lbcard{padding:20px;margin-bottom:16px;border-radius:24px;border:1px solid rgba(255,255,255,.8);
  background:linear-gradient(150deg,rgba(255,255,255,.72),rgba(255,255,255,.44));-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);box-shadow:inset 1px 1px 1px -.5px #fff,0 24px 50px -26px rgba(20,20,60,.3)}
.lbcard h2{margin:0 0 4px;font-size:15.5px}
.lbcard .hint{margin:0 0 14px;font-size:12.5px;color:#6b6962;line-height:1.5}
.lbcard.danger{border-color:rgba(229,72,77,.25)}
.lbrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.lbrow.sp{justify-content:space-between}
.lbin{height:38px;padding:0 12px;border-radius:12px;border:1px solid rgba(20,20,40,.14);background:rgba(255,255,255,.85);font:inherit;color:inherit;outline:none;min-width:0}
.lbin:focus{border-color:#378add;box-shadow:0 0 0 3px rgba(55,138,221,.2)}
select.lbin{padding-right:28px;cursor:pointer}
.lbbtn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:38px;padding:0 16px;border-radius:12px;border:0;font:inherit;font-weight:600;cursor:pointer;background:#1f1e1d;color:#fff;white-space:nowrap}
.lbbtn:disabled{opacity:.5;cursor:default}
.lbbtn.soft{background:rgba(20,20,40,.07);color:inherit}
.lbbtn.red{background:rgba(229,72,77,.12);color:#c3343a}
.lbbtn.sm{height:30px;padding:0 11px;font-size:12.5px;border-radius:10px}
.lbbtn .lbi svg{width:16px;height:16px}
.lbmsg{margin:10px 0 0;font-size:12.5px;color:#b4262b;min-height:0}
.lbmsg.ok{color:#24773a}
.lbtag{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:650;background:rgba(55,138,221,.12);color:#2a6bb5;white-space:nowrap}
.lbtag.g{background:rgba(47,158,68,.13);color:#24773a}.lbtag.o{background:rgba(240,140,0,.15);color:#a35a00}.lbtag.p{background:rgba(124,77,255,.13);color:#5b34cc}.lbtag.n{background:rgba(20,20,40,.07);color:#5f5d57}
.lblist{display:flex;flex-direction:column}
.lbli{display:flex;align-items:center;gap:12px;padding:10px 6px;border-top:1px solid rgba(20,20,40,.07)}
.lbli:first-child{border-top:0}
.lbli .grow{flex:1;min-width:0}
.lbli b{display:block;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbli small{display:block;font-size:12px;color:#6b6962;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbthumb{width:46px;height:34px;border-radius:9px;flex:none;background:linear-gradient(135deg,rgba(225,232,250,.95),rgba(246,228,240,.95));border:1px solid rgba(255,255,255,.9);display:grid;place-items:center;color:#7b7a74}
.lbthumb .lbi svg{width:16px;height:16px}
.lbgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.lbteam{display:flex;flex-direction:column;gap:6px;padding:16px;border-radius:20px;cursor:pointer;border:1px solid rgba(255,255,255,.85);background:linear-gradient(160deg,rgba(255,255,255,.85),rgba(255,255,255,.6));box-shadow:0 1px 2px rgba(20,20,40,.06),0 12px 26px -14px rgba(20,20,60,.32);transition:transform .15s}
.lbteam:hover{transform:translateY(-2px)}
.lbteam .tn{display:flex;align-items:center;gap:10px;font-weight:650;font-size:15px}
.lbteam .tm{font-size:12px;color:#6b6962}
.lbmono{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;color:#fff;font-weight:750;flex:none;background:linear-gradient(135deg,#f08c00,#ee7aa6)}
.lbempty{padding:22px;text-align:center;color:#6b6962;font-size:13px}
.lbsec{margin:4px 2px 8px;font-size:12px;font-weight:650;color:#6b6962;letter-spacing:.04em;text-transform:uppercase}
.lbfoot{margin:22px 4px 0;font-size:12px;color:#8a887f}.lbfoot a{color:inherit}
#lbshare{position:fixed;inset:0;z-index:2100;display:none;align-items:center;justify-content:center;background:rgba(15,15,25,.3);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
#lbshare.show{display:flex}
#lbshare .pn{position:relative;width:min(500px,calc(100vw - 28px));max-height:calc(100vh - 28px);overflow:auto;padding:22px;border-radius:26px;color:#1f1e1d;font-size:14px;
  border:1px solid rgba(255,255,255,.85);background:linear-gradient(150deg,rgba(255,255,255,.92),rgba(255,255,255,.76));-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);box-shadow:inset 1px 1px 1px -.5px #fff,0 30px 70px -20px rgba(20,20,60,.45)}
#lbshare h2{margin:0 34px 4px 0;font-size:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#lbshare .x{position:absolute;right:14px;top:14px;width:30px;height:30px;border-radius:50%;border:0;background:rgba(0,0,0,.06);cursor:pointer;display:grid;place-items:center;color:inherit}
#lbshare .x svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2}
#lbshare .inv{display:flex;gap:8px;margin:14px 0 6px}
#lbshare .inv .lbin:first-child{flex:1}
.lbmenu-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:-4px 0 14px}
.lbmenu-tabs button{height:28px;padding:0 12px;border-radius:999px;border:1px solid rgba(255,255,255,.75);background:rgba(255,255,255,.4);font:inherit;font-size:12.5px;font-weight:600;color:#55534d;cursor:pointer}
.lbmenu-tabs button.on{background:#fff;color:#1f1e1d;box-shadow:0 2px 8px -2px rgba(20,20,60,.2)}
.lbbadge{display:inline-flex;align-items:center;gap:4px;margin-top:5px;max-width:100%;height:19px;padding:0 7px;border-radius:999px;font-size:10.5px;font-weight:650;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;background:rgba(55,138,221,.12);color:#2a6bb5}
.lbbadge.t{background:rgba(240,140,0,.14);color:#9a5600}.lbbadge.v{background:rgba(20,20,40,.07);color:#5f5d57}
.mcard .lbshr{position:absolute;right:16px;bottom:14px;z-index:3;width:28px;height:28px;padding:0;border-radius:50%;display:grid;place-items:center;opacity:0;transition:opacity .15s;background:rgba(255,255,255,.85)}
.mcard:hover .lbshr,.mcard:focus-within .lbshr{opacity:1}
.mcard .lbshr svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round}
@media (max-width:760px){.lbwrap{grid-template-columns:1fr}.lbnav{position:static}}
html[data-mtheme=dark][data-menu] #lbpage,html[data-dui] #lbpage{color:#e8e8ee;background:radial-gradient(60% 55% at 86% 4%,rgba(91,155,234,.18),transparent 70%),linear-gradient(135deg,#17181f,#1d1b24)}
html[data-mtheme=dark][data-menu] .lbnav,html[data-mtheme=dark][data-menu] .lbcard,html[data-dui] .lbnav,html[data-dui] .lbcard,
html[data-mtheme=dark][data-menu] #lbshare .pn,html[data-dui] #lbshare .pn{border-color:rgba(255,255,255,.12);background:linear-gradient(150deg,rgba(255,255,255,.09),rgba(255,255,255,.04));box-shadow:0 24px 50px -24px rgba(0,0,0,.7)}
html[data-mtheme=dark][data-menu] #lbshare .pn,html[data-dui] #lbshare .pn{background:linear-gradient(150deg,rgba(40,41,52,.95),rgba(28,29,38,.92));color:#e8e8ee}
html[data-mtheme=dark][data-menu] .lbnav button.on,html[data-dui] .lbnav button.on{background:rgba(255,255,255,.12);box-shadow:none}
html[data-mtheme=dark][data-menu] .lbnav button:hover,html[data-mtheme=dark][data-menu] .lbnav a:hover,html[data-dui] .lbnav button:hover,html[data-dui] .lbnav a:hover{background:rgba(255,255,255,.07)}
html[data-mtheme=dark][data-menu] .lbin,html[data-dui] .lbin{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14);color:#e8e8ee}
html[data-mtheme=dark][data-menu] .lbbtn,html[data-dui] .lbbtn{background:#f2f2f6;color:#15161c}
html[data-mtheme=dark][data-menu] .lbbtn.soft,html[data-dui] .lbbtn.soft{background:rgba(255,255,255,.09);color:#e8e8ee}
html[data-mtheme=dark][data-menu] .lbbtn.red,html[data-dui] .lbbtn.red{background:rgba(229,72,77,.18);color:#ff8a8e}
html[data-mtheme=dark][data-menu] .lbteam,html[data-dui] .lbteam{border-color:rgba(255,255,255,.12);background:linear-gradient(160deg,rgba(255,255,255,.1),rgba(255,255,255,.04))}
html[data-mtheme=dark][data-menu] .lbli,html[data-dui] .lbli,html[data-mtheme=dark][data-menu] .lbme,html[data-dui] .lbme{border-color:rgba(255,255,255,.08)}
html[data-mtheme=dark][data-menu] .lbli small,html[data-mtheme=dark][data-menu] .lbh p,html[data-mtheme=dark][data-menu] .lbcard .hint,html[data-mtheme=dark][data-menu] .lbme small,html[data-mtheme=dark][data-menu] .lbteam .tm,html[data-mtheme=dark][data-menu] .lbsec,
html[data-dui] .lbli small,html[data-dui] .lbh p,html[data-dui] .lbcard .hint,html[data-dui] .lbme small,html[data-dui] .lbteam .tm,html[data-dui] .lbsec{color:#a9a9b6}
html[data-mtheme=dark][data-menu] .lbthumb,html[data-dui] .lbthumb{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.1)}
html[data-menu][data-mtheme=dark] .lbmenu-tabs button{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.12);color:#c9c9d3}
html[data-menu][data-mtheme=dark] .lbmenu-tabs button.on{background:rgba(255,255,255,.16);color:#fff}
html[data-menu][data-mtheme=dark] .mcard .lbshr{background:rgba(255,255,255,.14);color:#f2f2f6}`;

  /* ================= account page ================= */
  let page = null, tab = 'boards', teamOpen = null, unsub = null;

  function mount() {
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    page = el('div', { id: 'lbpage', 'data-nolang': '' });
    page.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape' && !$('#lbshare.show')) close(); });
    ['keyup', 'keypress', 'paste', 'copy', 'cut'].forEach(t => page.addEventListener(t, e => e.stopPropagation()));
    document.body.append(page);
    C.onChange(() => { if (page.classList.contains('show') && !document.activeElement.closest('#lbpage input,#lbpage select')) render(); decorateMenu(); });
  }

  function open(which) {
    if (!C.user()) return C.openAccount('signin');
    if (which && ['profile', 'boards', 'teams'].includes(which)) tab = which;
    teamOpen = null;
    page.classList.add('show');
    render();
    C.sync();
    if (!/^#account/.test(location.hash) && !BOARD_ID) history.replaceState(null, '', '#account');
  }
  function close() {
    page.classList.remove('show');
    if (/^#account/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
  }

  function render() {
    const u = C.user();
    if (!u) { close(); return; }
    const nav = el('nav.lbnav', null,
      el('div.lbme', null, avatar(u), el('div', { style: 'min-width:0' }, el('b', null, u.name || u.email), el('small', null, u.email))),
      navBtn('boards', 'boards', L('বোর্ড', 'Boards')),
      navBtn('teams', 'team', L('টিম', 'Teams')),
      navBtn('profile', 'user', L('প্রোফাইল', 'Profile')),
      el('div.sep'),
      !C.native ? el('a', { href: '/download' }, ico('dl'), L('ডেস্কটপ অ্যাপ', 'Desktop app')) : null,
      el('button', { type: 'button', onclick: close }, ico('back'), C.isOpen(BOARD_ID) ? L('বোর্ডে ফিরুন', 'Back to board') : L('সব বোর্ডে ফিরুন', 'Back to boards'))
    );
    const main = el('main.lbmain');
    if (tab === 'profile') renderProfile(main, u);
    else if (tab === 'teams') teamOpen ? renderTeam(main, teamOpen) : renderTeams(main);
    else renderBoards(main);
    const scroll = page.scrollTop;
    page.replaceChildren(el('div.lbwrap', null, nav, main));
    page.scrollTop = scroll;
  }
  function navBtn(id, icon, label) {
    return el('button', { type: 'button', class: tab === id ? 'on' : null, onclick: () => { tab = id; teamOpen = null; render(); } }, ico(icon), label);
  }
  const header = (title, sub, ...right) => el('div.lbh', null, el('div', null, el('h1', null, title), sub ? el('p', null, sub) : null), el('div.lbrow', null, ...right));
  const msg = () => el('p.lbmsg');
  function say(m, text, ok) { m.textContent = text || ''; m.classList.toggle('ok', !!ok); }
  async function run(btn, m, fn) {
    if (btn) btn.disabled = true; if (m) say(m, '');
    try { return await fn(); } catch (e) { if (m) say(m, e.message); else toast(e.message); }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  }

  /* ---------- Boards tab ---------- */
  function allBoards() {
    const meta = C.meta(), ix = readIdx() || [];
    return ix.map(e => ({ e, m: meta.boards[e.id] || null })).sort((a, b) => (b.e.updated || 0) - (a.e.updated || 0));
  }
  function groupOf({ m }) {
    if (!m || !m.space || m.space.type === 'user') return m && m.role && m.role !== 'owner' ? 'shared' : 'mine';
    return 'team:' + m.space.id;
  }
  function renderBoards(main) {
    const meta = C.meta(), items = allBoards();
    const total = items.reduce((s, { e }) => s + ((Store.raw('wb-board-' + e.id) || '').length), 0);
    main.append(header(L('আপনার বোর্ড', 'Your boards'),
      L(`${items.length}টি বোর্ড · এই ডিভাইসে ${fmtSize(total)} · `, `${items.length} boards · ${fmtSize(total)} on this device · `) + C.statusText(),
      el('button.lbbtn.soft', { type: 'button', onclick: e => run(e.currentTarget, null, () => C.sync()) }, L('এখনই সিঙ্ক', 'Sync now')),
      el('button.lbbtn', { type: 'button', onclick: () => newBoardIn(null) }, ico('plus'), L('নতুন বোর্ড', 'New board'))));
    const groups = [['mine', L('আমার বোর্ড', 'My boards')], ['shared', L('আমার সাথে শেয়ার করা', 'Shared with me')],
      ...(meta.teams || []).map(t => ['team:' + t.id, t.name])];
    let any = false;
    for (const [g, title] of groups) {
      const rows = items.filter(x => groupOf(x) === g);
      if (!rows.length && g !== 'mine') continue;
      any = true;
      const card = el('section.lbcard', null, el('div.lbrow.sp', null, el('h2', null, title),
        g.startsWith('team:') && teamCanCreate(g.slice(5)) ? el('button.lbbtn.soft.sm', { type: 'button', onclick: () => newBoardIn(g.slice(5)) }, ico('plus'), L('এই টিমে নতুন বোর্ড', 'New board here')) : null));
      const list = el('div.lblist');
      if (!rows.length) list.append(el('div.lbempty', null, L('এখনো কোনো বোর্ড নেই', 'No boards yet')));
      rows.forEach(x => list.append(boardRow(x)));
      card.append(list);
      main.append(card);
    }
    if (!any) main.append(el('div.lbempty', null, L('কোনো বোর্ড নেই', 'No boards')));
  }
  function boardRow({ e, m }) {
    const role = m && m.role || 'owner';
    const tags = [];
    if (m && m.space && m.space.type === 'team') tags.push(el('span.lbtag.o', null, m.space.name || L('টিম', 'Team')));
    if (role === 'viewer') tags.push(el('span.lbtag.n', null, L('শুধু দেখা', 'View only')));
    else if (role === 'editor' && (!m.space || m.space.type === 'user')) tags.push(el('span.lbtag', null, L('এডিটর', 'Editor')));
    if (m && m.shared > 0 && C.canManage(role)) tags.push(el('span.lbtag.p', null, L(`${m.shared} জনের সাথে শেয়ার`, `Shared with ${m.shared}`)));
    if (m && m.dirty) tags.push(el('span.lbtag.g', null, L('সিঙ্ক বাকি', 'Not synced yet')));
    const by = m && m.space && m.space.type === 'user' && role !== 'owner' && m.space.name ? L(`${m.space.name} শেয়ার করেছে · `, `Shared by ${m.space.name} · `) : '';
    return el('div.lbli', null,
      el('span.lbthumb', null, ico('boards')),
      el('div.grow', null, el('b', null, e.name || L('আমার বোর্ড', 'My board')), el('small', null, by + L('আপডেট ', 'Updated ') + fmtDate(e.updated))),
      el('div.lbrow', null, ...tags,
        el('button.lbbtn.soft.sm', { type: 'button', onclick: () => share(e.id) }, ico('share'), C.canManage(role) ? L('শেয়ার', 'Share') : L('অ্যাক্সেস', 'Access')),
        el('button.lbbtn.sm', { type: 'button', onclick: () => openBoardId(e.id) }, L('খুলুন', 'Open'))));
  }
  function openBoardId(id) { close(); if (C.isOpen(id)) return; location.hash = 'b=' + id; location.reload(); }
  function teamCanCreate(teamId) { const t = (C.meta().teams || []).find(x => x.id === teamId); return t && t.role !== 'viewer'; }
  async function newBoardIn(teamId) {
    try { const id = await C.createBoard(teamId); openBoardId(id); }
    catch (e) { toast(e.message); }
  }

  /* ---------- Teams tab ---------- */
  async function renderTeams(main) {
    main.append(header(L('টিম', 'Teams'), L('টিমের সবাই টিমের বোর্ডগুলো দেখতে ও এডিট করতে পারে — স্টুডিও, ক্লাস বা অর্গানাইজেশনের জন্য।', 'Everyone in a team can see and edit the team’s boards — for a studio, a class or an organisation.')));
    const create = el('section.lbcard', null, el('h2', null, L('নতুন টিম', 'New team')));
    const inp = el('input.lbin', { placeholder: L('টিমের নাম, যেমন: Pixel Forge Studio', 'Team name, e.g. Pixel Forge Studio'), maxlength: '80', style: 'flex:1' });
    const m = msg();
    const btn = el('button.lbbtn', { type: 'button' }, L('টিম তৈরি করুন', 'Create team'));
    const go = () => run(btn, m, async () => {
      if (!inp.value.trim()) return say(m, L('টিমের নাম দিন', 'Give the team a name'));
      const t = await C.api('POST', '/api/teams', { name: inp.value });
      await C.sync(); teamOpen = t.id; render();
    });
    btn.onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go(); };
    create.append(el('div.lbrow', null, inp, btn), m);
    const listCard = el('section.lbcard', null, el('h2', null, L('আপনার টিম', 'Your teams')));
    const grid = el('div.lbgrid', null, el('div.lbempty', null, L('লোড হচ্ছে…', 'Loading…')));
    listCard.append(grid);
    main.append(listCard, create);
    try {
      const r = await C.api('GET', '/api/teams');
      grid.replaceChildren();
      if (!r.teams.length) grid.append(el('div.lbempty', null, L('আপনি এখনো কোনো টিমে নেই। নিচে একটা তৈরি করুন।', 'You’re not in any team yet. Create one below.')));
      r.teams.forEach(t => grid.append(el('div.lbteam', { role: 'button', tabindex: '0', onclick: () => { teamOpen = t.id; render(); }, onkeydown: e => { if (e.key === 'Enter') { teamOpen = t.id; render(); } } },
        el('div.tn', null, el('span.lbmono', null, (t.name.trim()[0] || '?').toUpperCase()), el('span', null, t.name)),
        el('div.tm', null, L(`${t.members} জন সদস্য · ${t.boards}টি বোর্ড`, `${t.members} members · ${t.boards} boards`)),
        el('div', null, el('span.lbtag' + (t.role === 'owner' ? '.p' : t.role === 'admin' ? '' : '.n'), null, roleLabel(t.role))))));
    } catch (e) { grid.replaceChildren(el('div.lbempty', null, e.message)); }
  }

  async function renderTeam(main, id) {
    const back = el('button.lbbtn.soft.sm', { type: 'button', onclick: () => { teamOpen = null; render(); } }, ico('back'), L('সব টিম', 'All teams'));
    main.append(el('div', { style: 'margin:0 4px 10px' }, back));
    const holder = el('div', null, el('div.lbempty', null, L('লোড হচ্ছে…', 'Loading…')));
    main.append(holder);
    let t;
    try { t = await C.api('GET', '/api/teams/' + encodeURIComponent(id)); }
    catch (e) { holder.replaceChildren(el('div.lbempty', null, e.message)); return; }
    const admin = t.myRole === 'owner' || t.myRole === 'admin';
    const me = C.user();
    holder.replaceChildren();
    // header + rename
    const nameIn = el('input.lbin', { value: t.name, maxlength: '80', style: 'flex:1;font-size:16px;font-weight:650' });
    const hm = msg();
    const head = el('section.lbcard', null,
      el('div.lbrow', null, el('span.lbmono', { style: 'width:44px;height:44px;font-size:18px;border-radius:14px' }, (t.name.trim()[0] || '?').toUpperCase()),
        admin ? nameIn : el('h1', { style: 'margin:0;font-size:22px' }, t.name),
        admin ? el('button.lbbtn.soft', { type: 'button', onclick: e => run(e.currentTarget, hm, async () => { await C.api('PATCH', '/api/teams/' + id, { name: nameIn.value }); await C.sync(); say(hm, L('সেভ হয়েছে', 'Saved'), true); }) }, L('নাম সেভ', 'Save name')) : null),
      el('p.hint', { style: 'margin:10px 0 0' }, L(`আপনি এই টিমের ${roleLabel(t.myRole)} · ${t.members.length} জন সদস্য · ${t.boards}টি বোর্ড`, `You’re ${roleLabel(t.myRole).toLowerCase()} of this team · ${t.members.length} members · ${t.boards} boards`)), hm);
    holder.append(head);

    // members
    const mem = el('section.lbcard', null, el('h2', null, L('সদস্য', 'Members')),
      el('p.hint', null, L('অ্যাডমিন: সদস্য ও বোর্ড ম্যানেজ করতে পারে · সদস্য: বোর্ড এডিট করতে পারে · দর্শক: শুধু দেখতে পারে', 'Admin: manages members and boards · Member: edits boards · Viewer: can only view')));
    const mm = msg();
    if (admin) {
      const em = el('input.lbin', { type: 'email', placeholder: L('ইমেইল দিয়ে যোগ করুন', 'Add by email'), style: 'flex:1' });
      const rs = roleSelect(['member', 'admin', 'viewer'], 'member', true);
      const add = el('button.lbbtn', { type: 'button' }, L('যোগ করুন', 'Add'));
      const go = () => run(add, mm, async () => {
        if (!em.value.trim()) return;
        const r = await C.api('POST', `/api/teams/${id}/members`, { email: em.value, role: rs.value });
        say(mm, r.invited ? L('ইনভাইট পাঠানো হয়েছে — ওই ইমেইল দিয়ে সাইন ইন করলেই টিমে যোগ হবে।', 'Invited — they join as soon as they sign in with that email.') : L('যোগ করা হয়েছে', 'Added'), true);
        em.value = ''; renderTeamInPlace();
      });
      add.onclick = go; em.onkeydown = e => { if (e.key === 'Enter') go(); };
      mem.append(el('div.lbrow', { style: 'margin-bottom:8px' }, em, rs, add));
    }
    mem.append(mm);
    const list = el('div.lblist');
    t.members.forEach(p => {
      const isMe = p.id === me.id;
      let roleEl;
      if (admin && p.role !== 'owner' && !isMe) {
        roleEl = roleSelect(['admin', 'member', 'viewer'], p.role, true);
        roleEl.onchange = () => run(roleEl, mm, async () => { await C.api('POST', `/api/teams/${id}/members`, { email: p.email, role: roleEl.value }); say(mm, L('রোল বদলানো হয়েছে', 'Role changed'), true); C.sync(); });
      } else roleEl = el('span.lbtag' + (p.role === 'owner' ? '.p' : '.n'), null, roleLabel(p.role));
      list.append(el('div.lbli', null, avatar(p, 'lbav sm'),
        el('div.grow', null, el('b', null, (p.name || p.email) + (isMe ? L(' (আপনি)', ' (you)') : '')), el('small', null, p.email)),
        roleEl,
        admin && p.role !== 'owner' && !isMe ? el('button.lbbtn.soft.sm', { type: 'button', title: L('সরিয়ে দিন', 'Remove'),
          onclick: e => { if (confirm(L(`${p.name || p.email}-কে টিম থেকে সরাবেন?`, `Remove ${p.name || p.email} from the team?`))) run(e.currentTarget, mm, async () => { await C.api('DELETE', `/api/teams/${id}/members`, { userId: p.id }); renderTeamInPlace(); C.sync(); }); } }, ico('x')) : null));
    });
    t.invites.forEach(inv => list.append(el('div.lbli', null, el('span.lbav.sm', { style: 'background:rgba(20,20,40,.12);color:#6b6962' }, '@'),
      el('div.grow', null, el('b', null, inv.email), el('small', null, L('ইনভাইট করা হয়েছে · সাইন ইনের অপেক্ষায়', 'Invited · waiting for them to sign in'))),
      el('span.lbtag.n', null, roleLabel(inv.role)),
      admin ? el('button.lbbtn.soft.sm', { type: 'button', title: L('ইনভাইট বাতিল', 'Cancel invite'), onclick: e => run(e.currentTarget, mm, async () => { await C.api('DELETE', `/api/teams/${id}/members`, { email: inv.email }); renderTeamInPlace(); }) }, ico('x')) : null)));
    mem.append(list);
    holder.append(mem);

    // team boards
    const items = allBoards().filter(x => x.m && x.m.space && x.m.space.type === 'team' && x.m.space.id === id);
    const bc = el('section.lbcard', null, el('div.lbrow.sp', null, el('h2', null, L('টিমের বোর্ড', 'Team boards')),
      t.myRole !== 'viewer' ? el('button.lbbtn.soft.sm', { type: 'button', onclick: () => newBoardIn(id) }, ico('plus'), L('নতুন বোর্ড', 'New board')) : null));
    const bl = el('div.lblist');
    if (!items.length) bl.append(el('div.lbempty', null, L('এই টিমে এখনো বোর্ড নেই। নতুন বোর্ড বানান, অথবা নিজের কোনো বোর্ডের “শেয়ার” থেকে টিমে সরিয়ে আনুন।', 'No boards in this team yet. Create one, or move one of your boards here from its Share dialog.')));
    items.forEach(x => bl.append(boardRow(x)));
    bc.append(bl);
    holder.append(bc);

    // leave / delete
    const dm = msg();
    const danger = el('section.lbcard.danger', null, el('h2', null, t.myRole === 'owner' ? L('টিম মুছুন', 'Delete team') : L('টিম ছাড়ুন', 'Leave team')),
      el('p.hint', null, t.myRole === 'owner' ? L('টিম আর এর সব বোর্ড সবার জন্য চিরতরে মুছে যাবে।', 'The team and all its boards are deleted for everyone, permanently.') : L('টিমের বোর্ডগুলো আপনার কাছ থেকে সরে যাবে।', 'The team’s boards will be removed from your devices.')),
      el('button.lbbtn.red', { type: 'button', onclick: e => {
        const owner = t.myRole === 'owner';
        if (owner) { const typed = prompt(L(`নিশ্চিত করতে টিমের নাম লিখুন: ${t.name}`, `Type the team name to confirm: ${t.name}`)); if (typed === null || typed.trim() !== t.name.trim()) return; }
        else if (!confirm(L('টিম ছাড়বেন?', 'Leave this team?'))) return;
        run(e.currentTarget, dm, async () => {
          if (owner) await C.api('DELETE', '/api/teams/' + id, {});
          else await C.api('DELETE', `/api/teams/${id}/members`, { userId: me.id });
          teamOpen = null; await C.sync(); render();
          toast(owner ? L('টিম মুছে ফেলা হয়েছে', 'Team deleted') : L('টিম ছেড়ে দিয়েছেন', 'You left the team'));
        });
      } }, t.myRole === 'owner' ? L('টিম মুছুন', 'Delete team') : L('টিম ছাড়ুন', 'Leave team')), dm);
    holder.append(danger);

    function renderTeamInPlace() { if (teamOpen === id && tab === 'teams') render(); }
  }

  function roleSelect(roles, value, team) {
    const s = el('select.lbin', null);
    roles.forEach(r => s.append(el('option', { value: r }, team && r === 'member' ? L('সদস্য (এডিট)', 'Member (edit)') : team && r === 'viewer' ? L('দর্শক (শুধু দেখা)', 'Viewer (view only)') : roleLabel(r))));
    s.value = value;
    return s;
  }

  /* ---------- Profile tab ---------- */
  function renderProfile(main, u) {
    main.append(header(L('প্রোফাইল', 'Profile'), L('আপনার অ্যাকাউন্ট আর সাইন-ইন', 'Your account and sign-in')));
    // identity
    const nameIn = el('input.lbin', { value: u.name || '', maxlength: '80', style: 'flex:1;min-width:180px' });
    const pm = msg();
    main.append(el('section.lbcard', null,
      el('div.lbrow', { style: 'gap:16px;margin-bottom:14px' }, avatar(u, 'lbav lg'),
        el('div', null, el('b', { style: 'font-size:17px;display:block' }, u.name || u.email), el('span', { style: 'color:#6b6962;font-size:13px' }, u.email), ' ',
          u.emailVerified ? el('span.lbtag.g', null, L('ভেরিফায়েড', 'Verified')) : el('span.lbtag.n', null, L('ভেরিফাই হয়নি', 'Not verified')))),
      el('label', { style: 'display:block;font-size:12px;font-weight:600;margin:0 0 6px;color:#6b6962' }, L('নাম', 'Name')),
      el('div.lbrow', null, nameIn, el('button.lbbtn', { type: 'button', onclick: e => run(e.currentTarget, pm, async () => {
        const r = await C.api('PATCH', '/api/auth/me', { name: nameIn.value }); C.setUser(r.user); say(pm, L('সেভ হয়েছে', 'Saved'), true);
      }) }, L('সেভ', 'Save'))), pm));

    // sign-in methods + password
    const cur = el('input.lbin', { type: 'password', placeholder: L('বর্তমান পাসওয়ার্ড', 'Current password'), autocomplete: 'current-password', style: 'flex:1;min-width:160px' });
    const nw = el('input.lbin', { type: 'password', placeholder: L('নতুন পাসওয়ার্ড (৮+ অক্ষর)', 'New password (8+ characters)'), autocomplete: 'new-password', style: 'flex:1;min-width:160px' });
    const wm = msg();
    main.append(el('section.lbcard', null, el('h2', null, L('সাইন-ইন', 'Sign-in')),
      el('div.lbrow', { style: 'margin:6px 0 14px' },
        el('span.lbtag' + (u.google ? '.g' : '.n'), null, 'Google · ' + (u.google ? L('যুক্ত', 'connected') : L('যুক্ত নয়', 'not connected'))),
        el('span.lbtag' + (u.hasPassword ? '.g' : '.n'), null, L('পাসওয়ার্ড · ', 'Password · ') + (u.hasPassword ? L('সেট করা', 'set') : L('নেই', 'not set')))),
      el('p.hint', null, u.hasPassword ? L('পাসওয়ার্ড বদলালে অন্য সব ডিভাইস থেকে সাইন আউট হয়ে যাবে।', 'Changing your password signs you out on every other device.') : L('একটা পাসওয়ার্ড সেট করলে Google ছাড়াও ইমেইল দিয়ে সাইন ইন করতে পারবেন।', 'Set a password to also sign in with your email, without Google.')),
      el('div.lbrow', null, u.hasPassword ? cur : null, nw, el('button.lbbtn', { type: 'button', onclick: e => run(e.currentTarget, wm, async () => {
        await C.api('POST', '/api/auth/password/change', { currentPassword: cur.value, newPassword: nw.value });
        cur.value = nw.value = ''; say(wm, L('পাসওয়ার্ড সেভ হয়েছে', 'Password saved'), true);
        const r = await C.api('GET', '/api/auth/me'); if (r.user) C.setUser(r.user);
      }) }, u.hasPassword ? L('বদলান', 'Change') : L('সেট করুন', 'Set password'))), wm));

    // devices
    const dv = el('p.hint', null, L('লোড হচ্ছে…', 'Loading…'));
    const dm = msg();
    main.append(el('section.lbcard', null, el('h2', null, L('ডিভাইস', 'Devices')), dv,
      el('div.lbrow', null,
        el('button.lbbtn.soft', { type: 'button', onclick: e => run(e.currentTarget, dm, async () => { const r = await C.api('POST', '/api/auth/sessions/revoke-others', {}); say(dm, L(`${r.signedOut}টি ডিভাইস থেকে সাইন আউট হয়েছে`, `Signed out of ${r.signedOut} other device(s)`), true); loadDevices(); }) }, L('অন্য সব ডিভাইস থেকে সাইন আউট', 'Sign out other devices')),
        el('button.lbbtn', { type: 'button', onclick: async () => { if (await C.logout()) close(); } }, L('সাইন আউট', 'Sign out'))), dm));
    const loadDevices = () => C.api('GET', '/api/auth/sessions').then(r => {
      const web = r.sessions.filter(s => s.client === 'web').length, desk = r.sessions.length - web;
      dv.textContent = L(`${r.sessions.length}টি ডিভাইসে সাইন ইন করা আছে (ওয়েব ${web}, ডেস্কটপ ${desk})।`, `Signed in on ${r.sessions.length} device(s) (web ${web}, desktop ${desk}).`);
    }).catch(e => { dv.textContent = e.message; });
    loadDevices();

    // delete account
    const xm = msg();
    main.append(el('section.lbcard.danger', null, el('h2', null, L('অ্যাকাউন্ট মুছুন', 'Delete account')),
      el('p.hint', null, L('আপনার অ্যাকাউন্ট আর আপনার নিজের সব বোর্ড চিরতরে মুছে যাবে। যেসব টিমের মালিক আপনি আর অন্য সদস্য আছে, আগে সেগুলো মুছতে হবে।', 'Permanently deletes your account and all boards you own. Teams you own that have other members must be deleted first.')),
      el('button.lbbtn.red', { type: 'button', onclick: e => {
        const v = prompt(u.hasPassword ? L('নিশ্চিত করতে আপনার পাসওয়ার্ড লিখুন', 'Enter your password to confirm') : L(`নিশ্চিত করতে আপনার ইমেইল লিখুন: ${u.email}`, `Type your email to confirm: ${u.email}`));
        if (!v) return;
        run(e.currentTarget, xm, async () => {
          await C.api('DELETE', '/api/auth/me', u.hasPassword ? { password: v } : { confirm: v });
          close(); C.closeAccount();
          location.hash = ''; await C.logout().catch(() => {}); location.reload();
        });
      } }, L('অ্যাকাউন্ট মুছুন', 'Delete account')), xm));
    main.append(el('p.lbfoot', null, el('a', { href: (C.native ? C.apiBase : '') + '/privacy', target: '_blank', rel: 'noopener' }, 'Privacy Policy'), ' · ',
      el('a', { href: (C.native ? C.apiBase : '') + '/tos', target: '_blank', rel: 'noopener' }, 'Terms of Service')));
  }

  /* ================= share dialog ================= */
  let sh = null, shId = null;
  function share(id) {
    if (!id) return;
    if (!C.user()) return C.openAccount('signin');
    shId = id;
    if (!sh) {
      sh = el('div', { id: 'lbshare', 'data-nolang': '' }, el('div.pn', { role: 'dialog', 'aria-modal': 'true' }));
      sh.addEventListener('mousedown', e => { if (e.target === sh) closeShare(); });
      sh.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeShare(); });
      ['keyup', 'keypress', 'paste', 'copy', 'cut'].forEach(t => sh.addEventListener(t, e => e.stopPropagation()));
      document.body.append(sh);
    }
    sh.classList.add('show');
    renderShare();
  }
  function closeShare() { if (sh) sh.classList.remove('show'); }

  async function renderShare() {
    const pn = sh.firstChild, id = shId, e = C.entryOf(id), m = C.meta().boards[id];
    const name = (e && e.name) || L('আমার বোর্ড', 'My board');
    const x = el('button.x', { type: 'button', 'aria-label': L('বন্ধ', 'Close'), onclick: closeShare, html: ICON.x });
    pn.replaceChildren(x, el('h2', null, L(`“${name}” শেয়ার করুন`, `Share “${name}”`)), el('div.lbempty', null, L('লোড হচ্ছে…', 'Loading…')));
    if (!m || !(m.rev > 0)) {
      // not on the server yet: push it first
      try { await C.sync(); } catch (_) {}
      if (!C.meta().boards[id] || !(C.meta().boards[id].rev > 0)) {
        pn.replaceChildren(x, el('h2', null, L(`“${name}” শেয়ার করুন`, `Share “${name}”`)), el('p.hint', { style: 'color:#6b6962' }, L('বোর্ডটি এখনো সার্ভারে সিঙ্ক হয়নি। অনলাইনে এসে আবার চেষ্টা করুন।', 'This board hasn’t synced to the server yet. Try again once you’re online.')));
        return;
      }
    }
    let a;
    try { a = await C.api('GET', `/api/boards/${encodeURIComponent(id)}/access`); }
    catch (err) { pn.replaceChildren(x, el('h2', null, name), el('p.lbmsg', null, err.message)); return; }
    const manage = a.myRole === 'owner' || a.myRole === 'admin';
    const me = C.user();
    const sm = msg();
    const kids = [x, el('h2', null, L(`“${a.name || name}” শেয়ার করুন`, `Share “${a.name || name}”`)),
      el('p', { style: 'margin:0;color:#6b6962;font-size:12.5px' }, manage ? L('যাকে যোগ করবেন তার Liquid Board অ্যাকাউন্টে বোর্ডটি দেখা যাবে।', 'People you add see this board in their Liquid Board account.') : L(`আপনার অ্যাক্সেস: ${roleLabel(a.myRole === 'admin' ? 'editor' : a.myRole)}`, `Your access: ${roleLabel(a.myRole === 'admin' ? 'editor' : a.myRole)}`))];
    if (manage) {
      const em = el('input.lbin', { type: 'email', placeholder: L('ইমেইল', 'Email address') });
      const rs = roleSelect(['editor', 'viewer'], 'editor');
      const btn = el('button.lbbtn', { type: 'button' }, L('ইনভাইট', 'Invite'));
      const go = () => run(btn, sm, async () => {
        if (!em.value.trim()) return;
        const r = await C.api('POST', `/api/boards/${encodeURIComponent(id)}/access`, { email: em.value, role: rs.value });
        em.value = '';
        await renderShare();
        const nm = $('#lbshare .lbmsg'); if (nm) say(nm, r.invited ? L('ইনভাইট রাখা হয়েছে — ওই ইমেইল দিয়ে অ্যাকাউন্ট খুললেই বোর্ডটি পাবে।', 'Invite saved — they get the board as soon as they sign up with that email.') : L('শেয়ার করা হয়েছে', 'Shared'), true);
        C.sync();
      });
      btn.onclick = go; em.onkeydown = ev => { if (ev.key === 'Enter') go(); };
      kids.push(el('div.inv', null, em, rs, btn));
    }
    kids.push(sm);
    const list = el('div.lblist', { style: 'margin-top:6px' });
    if (a.owner) list.append(el('div.lbli', null, avatar(a.owner, 'lbav sm'), el('div.grow', null, el('b', null, (a.owner.name || a.owner.email) + (a.owner.id === me.id ? L(' (আপনি)', ' (you)') : '')), el('small', null, a.owner.email)), el('span.lbtag.p', null, roleLabel('owner'))));
    if (a.team) list.append(el('div.lbli', null, el('span.lbmono', { style: 'width:28px;height:28px;font-size:12px;border-radius:9px' }, (a.team.name.trim()[0] || '?').toUpperCase()),
      el('div.grow', null, el('b', null, a.team.name), el('small', null, L(`টিমের সবাই (${a.team.members} জন)`, `Everyone in the team (${a.team.members})`))), el('span.lbtag.o', null, L('টিম', 'Team'))));
    a.people.forEach(p => {
      const isMe = p.id === me.id;
      let roleEl;
      if (manage) {
        roleEl = roleSelect(['editor', 'viewer'], p.role);
        roleEl.onchange = () => run(roleEl, sm, async () => { await C.api('POST', `/api/boards/${encodeURIComponent(id)}/access`, { email: p.email, role: roleEl.value }); say(sm, L('অ্যাক্সেস বদলানো হয়েছে', 'Access changed'), true); });
      } else roleEl = el('span.lbtag.n', null, roleLabel(p.role));
      list.append(el('div.lbli', null, avatar(p, 'lbav sm'), el('div.grow', null, el('b', null, (p.name || p.email) + (isMe ? L(' (আপনি)', ' (you)') : '')), el('small', null, p.email)), roleEl,
        manage ? el('button.lbbtn.soft.sm', { type: 'button', title: L('সরিয়ে দিন', 'Remove'), onclick: ev => run(ev.currentTarget, sm, async () => { await C.api('DELETE', `/api/boards/${encodeURIComponent(id)}/access`, { userId: p.id }); renderShare(); C.sync(); }) }, ico('x')) : null));
    });
    a.invites.forEach(inv => list.append(el('div.lbli', null, el('span.lbav.sm', { style: 'background:rgba(20,20,40,.12);color:#6b6962' }, '@'),
      el('div.grow', null, el('b', null, inv.email), el('small', null, L('ইনভাইট করা · অ্যাকাউন্টের অপেক্ষায়', 'Invited · no account yet'))), el('span.lbtag.n', null, roleLabel(inv.role)),
      manage ? el('button.lbbtn.soft.sm', { type: 'button', title: L('ইনভাইট বাতিল', 'Cancel invite'), onclick: ev => run(ev.currentTarget, sm, async () => { await C.api('DELETE', `/api/boards/${encodeURIComponent(id)}/access`, { email: inv.email }); renderShare(); }) }, ico('x')) : null)));
    kids.push(list);

    // location (personal / team)
    const teams = (C.meta().teams || []).filter(t => t.role !== 'viewer');
    if (manage && (teams.length || a.team)) {
      const loc = el('select.lbin', { style: 'flex:1' }, el('option', { value: '' }, L('ব্যক্তিগত (আমার বোর্ড)', 'Personal (my boards)')), ...teams.map(t => el('option', { value: t.id }, L('টিম: ', 'Team: ') + t.name)));
      loc.value = a.team ? a.team.id : '';
      const lm = msg();
      loc.onchange = () => run(loc, lm, async () => {
        await C.api('POST', `/api/boards/${encodeURIComponent(id)}/move`, { team: loc.value || null });
        await C.sync(); renderShare();
      });
      kids.push(el('div', { style: 'margin-top:16px' }, el('div', { style: 'font-size:12px;font-weight:650;color:#6b6962;margin-bottom:6px' }, L('বোর্ডটি কোথায় থাকবে', 'Where this board lives')), el('div.lbrow', null, loc), lm));
    }
    // footer: copy link + leave
    const base = C.native ? C.apiBase : location.origin;
    const foot = el('div.lbrow.sp', { style: 'margin-top:18px' },
      el('button.lbbtn.soft', { type: 'button', onclick: async ev => {
        const link = `${base}/#b=${id}`;
        try { await navigator.clipboard.writeText(link); toast(L('লিংক কপি হয়েছে — শুধু যাদের অ্যাক্সেস আছে তারাই খুলতে পারবে', 'Link copied — only people with access can open it')); }
        catch (_) { prompt(L('লিংক', 'Link'), link); }
      } }, ico('link'), L('লিংক কপি', 'Copy link')),
      !manage && a.people.some(p => p.id === me.id) ? el('button.lbbtn.red', { type: 'button', onclick: ev => {
        if (!confirm(L('এই বোর্ড থেকে নিজেকে সরাবেন?', 'Remove yourself from this board?'))) return;
        run(ev.currentTarget, sm, async () => { await C.api('DELETE', `/api/boards/${encodeURIComponent(id)}/access`, { userId: me.id }); closeShare(); await C.sync(); if (C.isOpen(id)) goMenu(); });
      } }, L('বোর্ড ছাড়ুন', 'Leave board')) : null);
    kids.push(foot);
    pn.replaceChildren(...kids);
  }

  /* ================= boards menu: filters, badges, share buttons ================= */
  let filter = 'all';
  function decorateMenu() {
    const box = $('#mlist');
    if (!box || BOARD_ID) return;
    const meta = C.meta(), u = C.user();
    let tabs = $('#lbtabs');
    const teams = u ? (meta.teams || []) : [];
    const hasShared = u && Object.values(meta.boards).some(m => m.role && m.role !== 'owner' && (!m.space || m.space.type === 'user'));
    if (!u || (!teams.length && !hasShared)) { if (tabs) tabs.remove(); filter = 'all'; }
    else {
      if (!tabs) { tabs = el('div.lbmenu-tabs', { id: 'lbtabs', 'data-nolang': '' }); box.parentNode.insertBefore(tabs, box); }
      const opts = [['all', L('সব', 'All')], ['mine', L('আমার', 'Mine')], ...(hasShared ? [['shared', L('শেয়ার করা', 'Shared with me')]] : []), ...teams.map(t => ['team:' + t.id, t.name])];
      if (!opts.some(o => o[0] === filter)) filter = 'all';
      tabs.replaceChildren(...opts.map(([k, label]) => el('button', { type: 'button', class: filter === k ? 'on' : null, onclick: () => { filter = k; decorateMenu(); } }, label)));
    }
    box.querySelectorAll('.mcard[data-id]').forEach(card => {
      const id = card.dataset.id, m = meta.boards[id];
      const g = groupOf({ m });
      card.hidden = !(filter === 'all' || filter === g);
      card.querySelectorAll('.lbbadge,.lbshr').forEach(n => n.remove());
      if (!u) return;
      const info = card.querySelector('.minfo');
      if (m && m.space && m.space.type === 'team') info.append(el('div.lbbadge.t', null, m.space.name || L('টিম', 'Team')));
      else if (m && m.role && m.role !== 'owner') info.append(el('div.lbbadge' + (m.role === 'viewer' ? '.v' : ''), null, (m.space && m.space.name ? m.space.name + ' · ' : '') + (m.role === 'viewer' ? L('শুধু দেখা', 'View only') : L('এডিটর', 'Editor'))));
      else if (m && m.shared > 0) info.append(el('div.lbbadge', null, L(`${m.shared} জনের সাথে শেয়ার`, `Shared with ${m.shared}`)));
      const b = el('button.lbshr', { type: 'button', title: L('শেয়ার', 'Share'), 'aria-label': L('শেয়ার', 'Share'), html: ICON.share,
        onclick: ev => { ev.stopPropagation(); share(id); } });
      card.append(b);
    });
    // "New board" creates the board in the selected team
    const nw = box.querySelector('.mnew');
    if (nw) {
      const team = filter.startsWith('team:') ? teams.find(t => 'team:' + t.id === filter) : null;
      const label = nw.querySelector('span:last-child');
      if (team && team.role !== 'viewer') { nw.onclick = () => newBoardIn(team.id); if (label) label.textContent = L(`${team.name}-এ নতুন বোর্ড`, `New board in ${team.name}`); nw.hidden = false; }
      else if (team) nw.hidden = true;
      else { nw.onclick = newBoard; nw.hidden = false; if (label) label.textContent = tr('নতুন বোর্ড'); }
    }
  }
  const origRender = window.renderMenu;
  window.renderMenu = function () { origRender.apply(this, arguments); try { decorateMenu(); } catch (e) { console.error(e); } };

  mount();
  window.LBCloudUI = { open, close, share, decorateMenu };
  decorateMenu();
  if (/^#account/.test(location.hash) && C.user()) open();
})();
