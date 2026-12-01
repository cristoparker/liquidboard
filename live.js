/* Liquid Board — realtime presence for the open board (web + desktop). Needs cloud.js (window.LBCloud).
   - everyone with the board open sees each other's cursors and avatars
   - cards someone is dragging move live on everyone's screen
   - when someone saves, the server pings the room and everyone pulls the new version at once

   Smoothness (like a networked game): positions arrive ~20 times a second and jitter on the network.
   Each remote cursor / card keeps a short buffer of timestamped snapshots and is drawn ~90 ms in the past,
   interpolating between snapshots; if packets are late it extrapolates along the last velocity (dead
   reckoning) for up to 150 ms, then eases to a stop. Sender timestamps are mapped onto our clock with a
   running minimum offset, so network jitter doesn't turn into visual jitter. */
(function () {
  'use strict';
  const C = window.LBCloud;
  if (!C || typeof BOARD_ID === 'undefined' || !BOARD_ID) return;
  const L = C.L;

  const SEND_EVERY = 50;          // ms between outgoing updates (20 Hz)
  const INTERP_DELAY = 90;        // ms behind real time we draw remote things
  const MAX_EXTRAP = 150;         // ms we're willing to predict past the newest snapshot
  const BUF = 12;                 // snapshots kept per track
  const IDLE_HIDE = 30000;        // hide a cursor that hasn't moved for this long

  let ws = null, connected = false, retry = 0, retryT = null, closedByUs = false, dismissed = false;
  let self = null;
  const peers = new Map();        // sid -> {peer, cur: Track|null, curHidden, lastCur, sel:Set, moving: Map(id->Track), endAt}
  let lastCurSent = 0, pendingCur = null, lastMvSent = 0, wasDragging = false, lastSelSig = '';

  /* ---------- clock sync: sender ts -> our clock ---------- */
  const offsets = new Map();      // sid -> running min of (localRecv - senderTs)
  function localTime(sid, ts) {
    const now = performance.now() + performance.timeOrigin;
    if (!ts) return now;
    const d = now - ts;
    let o = offsets.get(sid);
    // track the minimum (least delayed packet); let it drift up slowly so clock skew changes are followed
    o = o === undefined ? d : Math.min(d, o + 0.02 * SEND_EVERY);
    offsets.set(sid, o);
    return ts + o;
  }
  const nowMs = () => performance.now() + performance.timeOrigin;

  /* ---------- snapshot track with interpolation + dead reckoning ---------- */
  class Track {
    constructor() { this.s = []; this.out = null; }
    push(t, x, y) {
      const s = this.s;
      if (s.length && t <= s[s.length - 1].t) t = s[s.length - 1].t + 1;
      s.push({ t, x, y });
      if (s.length > BUF) s.shift();
    }
    sample(now) {
      const s = this.s;
      if (!s.length) return null;
      const rt = now - INTERP_DELAY;
      let p;
      if (rt <= s[0].t) p = { x: s[0].x, y: s[0].y };
      else {
        let i = s.length - 1;
        while (i > 0 && s[i - 1].t > rt) i--;
        const b = s[i];
        if (rt >= b.t && this.final) p = { x: b.x, y: b.y };   // they let go: settle exactly where it was dropped, never predict past it
        else if (rt >= b.t) {
          // past the newest snapshot: predict along the last velocity, then hold
          const a = s.length > 1 ? s[s.length - 2] : b, dt = Math.max(1, b.t - a.t);
          const ahead = Math.min(rt - b.t, MAX_EXTRAP);
          const damp = 1 - ahead / (MAX_EXTRAP * 2);
          p = { x: b.x + (b.x - a.x) / dt * ahead * damp, y: b.y + (b.y - a.y) / dt * ahead * damp };
        } else {
          const a = s[i - 1], k = (rt - a.t) / Math.max(1, b.t - a.t);
          p = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
        }
      }
      // light smoothing on top, so corrections never snap
      if (this.out) {
        this.out.x += (p.x - this.out.x) * 0.55; this.out.y += (p.y - this.out.y) * 0.55;
        if (Math.abs(p.x - this.out.x) < 0.5 && Math.abs(p.y - this.out.y) < 0.5) { this.out.x = p.x; this.out.y = p.y; }
      } else this.out = { x: p.x, y: p.y };
      return this.out;
    }
    get last() { return this.s[this.s.length - 1]; }
  }

  /* ---------- UI ---------- */
  const css = `
#lbcursors{position:absolute;inset:0;pointer-events:none;z-index:60;overflow:hidden}
.lbcur{position:absolute;left:0;top:0;will-change:transform;transition:opacity .25s}
.lbcur svg{width:22px;height:22px;display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,.25))}
.lbcur span{position:absolute;left:16px;top:18px;padding:3px 8px;border-radius:9px 9px 9px 3px;font:600 11.5px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;white-space:nowrap;box-shadow:0 4px 10px -4px rgba(0,0,0,.35)}
.lbcur.off{opacity:0}
.card.lbremote{outline:2px solid var(--lbc,#378add);outline-offset:3px;transition:none!important}
.card.lbsel{box-shadow:0 0 0 2px var(--lbc,#378add),0 10px 26px -12px rgba(0,0,0,.35)!important}
.card .lbtag{position:absolute;left:10px;top:-22px;padding:2px 7px;border-radius:7px;font:600 11px/1.3 system-ui,sans-serif;color:#fff;background:var(--lbc,#378add);pointer-events:none;z-index:5;white-space:nowrap}
#lbpresence{display:inline-flex;align-items:center;margin-right:8px;padding-left:6px}
#lbpresence .p{width:28px;height:28px;margin-left:-7px;border-radius:50%;display:grid;place-items:center;font:700 11.5px system-ui,sans-serif;color:#fff;overflow:hidden;
  border:2px solid var(--lbc,#fff);box-shadow:0 0 0 2px rgba(255,255,255,.85);cursor:pointer;position:relative;background:var(--lbc,#888);transition:transform .15s}
#lbpresence .p:hover{transform:translateY(-2px);z-index:2}
#lbpresence .p img{width:100%;height:100%;object-fit:cover}
#lbpresence .more{background:#55534d;border-color:#55534d}
#lbpresence .live{width:8px;height:8px;border-radius:50%;background:#2f9e44;margin-right:9px;box-shadow:0 0 0 3px rgba(47,158,68,.2)}
html[data-dui] #lbpresence .p{box-shadow:0 0 0 2px rgba(30,31,40,.9)}`;
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);

  const viewEl = document.getElementById('view');
  const layer = document.createElement('div'); layer.id = 'lbcursors'; viewEl.append(layer);
  const bar = document.getElementById('bar');
  const pres = document.createElement('div'); pres.id = 'lbpresence'; pres.setAttribute('data-nolang', '');
  const anchor = document.getElementById('lbsharebtn') || document.getElementById('lbsync') || document.getElementById('setbtn');
  if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(pres, anchor); else bar && bar.append(pres);

  const ARROW = c => `<svg viewBox="0 0 24 24"><path d="M4 2.5 20 11l-7 1.8L9.6 20z" fill="${c}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  const firstName = p => (p.name || '?').split(' ')[0];
  const initial = p => ((p.name || '?').trim()[0] || '?').toUpperCase();

  function cursorEl(sid) {
    let e = layer.querySelector(`.lbcur[data-s="${sid}"]`);
    if (!e) {
      const p = peers.get(sid).peer;
      e = document.createElement('div'); e.className = 'lbcur off'; e.dataset.s = sid;
      e.innerHTML = ARROW(p.color);
      const tag = document.createElement('span'); tag.style.background = p.color; tag.textContent = firstName(p);
      e.append(tag); layer.append(e);
    }
    return e;
  }

  function renderPresence() {
    pres.replaceChildren();
    const list = [...peers.values()].map(x => x.peer);
    if (!connected || !list.length) { pres.hidden = true; return; }
    pres.hidden = false;
    const live = document.createElement('i'); live.className = 'live'; live.title = L('লাইভ', 'Live'); pres.append(live);
    // one avatar per person (someone may have the board open on web and desktop)
    const seen = new Set(), people = [];
    for (const p of list) if (!seen.has(p.uid)) { seen.add(p.uid); people.push(p); }
    people.slice(0, 5).forEach(p => {
      const a = document.createElement('span'); a.className = 'p'; a.style.setProperty('--lbc', p.color);
      a.title = (p.name || '') + (p.role === 'viewer' ? ' · ' + L('দেখছেন', 'viewing') : '') + ' — ' + L('ক্লিক করলে তার কাছে যাবে', 'click to jump to them');
      if (p.avatar && /^https:\/\//.test(p.avatar)) { const im = document.createElement('img'); im.src = p.avatar; im.alt = ''; im.referrerPolicy = 'no-referrer'; a.append(im); }
      else a.textContent = initial(p);
      a.onclick = () => jumpTo(p.sid);
      pres.append(a);
    });
    if (people.length > 5) { const m = document.createElement('span'); m.className = 'p more'; m.textContent = '+' + (people.length - 5); pres.append(m); }
  }

  /* center the view on a teammate's cursor */
  function jumpTo(sid) {
    const pe = peers.get(sid);
    const pos = pe && pe.cur && pe.cur.last;
    if (!pos) { if (typeof toast === 'function') toast(L('ওনার কার্সর এখন বোর্ডে নেই', 'Their cursor isn’t on the board right now')); return; }
    const r = viewEl.getBoundingClientRect(), v = state.view;
    v.x = r.width / 2 - pos.x * v.k; v.y = r.height / 2 - pos.y * v.k;
    if (typeof applyView === 'function') applyView();
  }

  /* ---------- incoming ---------- */
  function onMessage(ev) {
    let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m.t === 'hello') {
      self = m.self; peers.clear(); layer.replaceChildren();
      (m.peers || []).forEach(p => addPeer(p));
      renderPresence();
      return;
    }
    if (m.t === 'join') { addPeer(m.peer); renderPresence(); return; }
    if (m.t === 'leave') { dropPeer(m.s); renderPresence(); return; }
    if (m.t === 'bye') {
      // access removed or board deleted: leave for good (cloud.js handles the board itself on its next sync)
      closedByUs = true; dismissed = true;
      try { ws && ws.close(1000); } catch (_) {}
      C.sync();
      return;
    }
    if (m.t === 'rev') {
      if (m.deleted) return;                               // cloud.js finds out on its next sync and leaves the board
      // pull right away (cheap: when it was our own save, the server answers "unchanged")
      C.pullOpenNow();
      return;
    }
    const pe = peers.get(m.s);
    if (!pe) return;
    if (m.t === 'cur') {
      if (m.hide) { pe.curHidden = true; return; }
      pe.curHidden = false; pe.lastCur = nowMs();
      (pe.cur || (pe.cur = new Track())).push(localTime(m.s, m.ts), m.x, m.y);
      return;
    }
    if (m.t === 'sel') { pe.sel = new Set(m.ids || []); paintSelections(); return; }
    if (m.t === 'mv' || m.t === 'end') {
      const t = localTime(m.s, m.ts);
      for (const [id, x, y, w] of m.items || []) {
        let tr = pe.moving.get(id);
        if (!tr) { tr = new Track(); tr.widget = !!w; pe.moving.set(id, tr); }
        tr.push(t, x, y);
        tr.final = m.t === 'end';
      }
      if (m.t === 'end') pe.endAt = nowMs(); else pe.endAt = 0;
    }
  }
  function addPeer(p) {
    if (!p || (self && p.sid === self.sid)) return;
    peers.set(p.sid, { peer: p, cur: null, curHidden: true, lastCur: 0, sel: new Set(), moving: new Map(), endAt: 0 });
  }
  function dropPeer(sid) {
    const pe = peers.get(sid);
    if (pe) for (const id of pe.moving.keys()) releaseCard(id);
    peers.delete(sid); offsets.delete(sid);
    const e = layer.querySelector(`.lbcur[data-s="${sid}"]`); if (e) e.remove();
    paintSelections();
  }

  /* ---------- outgoing ---------- */
  function send(m) { if (connected && ws && ws.readyState === 1) { m.ts = Math.round(nowMs()); ws.send(JSON.stringify(m)); } }

  viewEl.addEventListener('pointermove', e => {
    if (!connected || !peers.size) return;
    const p = toWorld(e.clientX, e.clientY);
    pendingCur = { x: p.x, y: p.y };
    pump(performance.now());          // send from the event too: rAF pauses in background windows
  }, { passive: true });
  // a drag ends on pointerup: send the final positions right away (runs after the board's own handlers)
  document.addEventListener('pointerup', () => setTimeout(() => pump(performance.now()), 0));
  if (typeof wlayer !== 'undefined') wlayer.addEventListener('pointermove', () => pump(performance.now()), { passive: true });
  viewEl.addEventListener('pointerleave', () => { pendingCur = null; if (connected) send({ t: 'cur', hide: 1 }); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && connected) send({ t: 'cur', hide: 1 }); });

  function localDragItems() {
    // cards on the canvas (world coordinates)
    if (typeof drag !== 'undefined' && drag && drag.type === 'card' && drag.moved && drag.items)
      return drag.items.filter(o => o && o.c).map(o => [o.c.id, o.c.x, o.c.y, 0]);
    // widgets live in their own screen-space layer
    if (typeof wdrag !== 'undefined' && wdrag && wdrag.moved && wdrag.c) return [[wdrag.c.id, wdrag.c.x, wdrag.c.y, 1]];
    return null;
  }

  function pump(now) {
    if (!connected) return;
    const canMove = C.canEdit((C.meta().boards[BOARD_ID] || {}).role);
    const items = canMove && peers.size ? localDragItems() : null;
    if (items && items.length) {
      if (now - lastMvSent >= SEND_EVERY) { send({ t: 'mv', items }); lastMvSent = now; }
      wasDragging = items;
    } else if (wasDragging) {
      // drag finished: final positions (taken from the cards themselves)
      const fin = wasDragging.map(([id, , , w]) => { const c = item(id); return c ? [id, c.x, c.y, w] : null; }).filter(Boolean);
      if (fin.length) send({ t: 'end', items: fin });
      wasDragging = false;
    }
    if (pendingCur && peers.size && now - lastCurSent >= SEND_EVERY) { send({ t: 'cur', x: pendingCur.x, y: pendingCur.y }); pendingCur = null; lastCurSent = now; }
    // selection (so teammates see what we're working on), at most 4 times a second
    if (peers.size && now - (pump.selAt || 0) > 250) {
      pump.selAt = now;
      const ids = typeof multi !== 'undefined' ? [...multi] : [];
      const sig = ids.join(',');
      if (sig !== lastSelSig) { lastSelSig = sig; send({ t: 'sel', ids }); }
    }
  }

  /* ---------- drawing remote things every frame ---------- */
  const touched = new Map();            // card id -> sid currently moving it
  function releaseCard(id) {
    const el = typeof itemEl === 'function' ? itemEl(id) : null;
    if (el) { el.classList.remove('lbremote'); el.style.removeProperty('--lbc'); }
    touched.delete(id);
  }

  function frame() {
    const now = nowMs();
    pump(performance.now());
    const v = state.view;
    let linksDirty = false;
    const mineDragging = new Set((localDragItems() || []).map(a => a[0]));

    for (const [sid, pe] of peers) {
      // cursor
      if (pe.cur) {
        const el = cursorEl(sid);
        const off = pe.curHidden || now - pe.lastCur > IDLE_HIDE;
        el.classList.toggle('off', off);
        if (!off) {
          const p = pe.cur.sample(now);
          if (p) el.style.transform = `translate(${p.x * v.k + v.x - 3}px,${p.y * v.k + v.y - 2}px)`;
        }
      }
      // cards being dragged by this person
      for (const [id, tr] of pe.moving) {
        if (mineDragging.has(id)) continue;               // we're holding it ourselves: ours wins locally
        const c = item(id);
        if (!c) { pe.moving.delete(id); continue; }
        const p = tr.sample(now);
        if (!p) continue;
        const nx = Math.round(p.x), ny = Math.round(p.y);
        const el = itemEl(id);
        if (c.x !== nx || c.y !== ny) {
          c.x = nx; c.y = ny;                              // keep state in step so links follow (not saved: the mover saves)
          if (el) { el.style.left = nx + 'px'; el.style.top = ny + 'px'; }
          if (!tr.widget) linksDirty = true;
        }
        if (el && touched.get(id) !== sid) { el.classList.add('lbremote'); el.style.setProperty('--lbc', pe.peer.color); touched.set(id, sid); }
      }
      // a while after "end", let go of the cards (the saved version arrives through normal sync)
      if (pe.endAt && now - pe.endAt > INTERP_DELAY + 400) {
        for (const [id, tr] of pe.moving) {
          // pin it exactly where they dropped it
          const c = item(id), fin = tr.last;
          if (c && fin && !mineDragging.has(id)) {
            c.x = Math.round(fin.x); c.y = Math.round(fin.y);
            const el = itemEl(id); if (el) { el.style.left = c.x + 'px'; el.style.top = c.y + 'px'; }
            if (!tr.widget) linksDirty = true;
          }
          releaseCard(id);
        }
        pe.moving.clear(); pe.endAt = 0;
      }
    }
    if (linksDirty && typeof drawLinks === 'function') drawLinks();
    requestAnimationFrame(frame);
  }

  /* who has what selected: outline + name tag on those cards */
  function paintSelections() {
    world.querySelectorAll('.card.lbsel').forEach(el => { el.classList.remove('lbsel'); el.style.removeProperty('--lbc'); const t = el.querySelector(':scope > .lbtag'); if (t) t.remove(); });
    for (const pe of peers.values()) for (const id of pe.sel) {
      const el = typeof worldEl === 'function' ? worldEl(id) : null;
      if (!el || el.classList.contains('lbsel')) continue;
      el.classList.add('lbsel'); el.style.setProperty('--lbc', pe.peer.color);
      const t = document.createElement('div'); t.className = 'lbtag'; t.textContent = firstName(pe.peer); el.append(t);
    }
  }
  // the board re-renders its cards on many edits: put the selection outlines back afterwards
  if (typeof window.render === 'function') {
    const orig = window.render;
    window.render = function () { const r = orig.apply(this, arguments); try { if (peers.size) paintSelections(); } catch (_) {} return r; };
  }

  /* ---------- connection ---------- */
  function liveUrl() {
    const base = C.apiBase || location.origin;
    return base.replace(/^http/, 'ws') + '/api/boards/' + encodeURIComponent(BOARD_ID) + '/live';
  }
  function canConnect() {
    const m = C.meta().boards[BOARD_ID];
    return !!(C.user() && C.config() && m && m.rev > 0 && !m.deleted);
  }

  function connect() {
    clearTimeout(retryT);
    if (ws || dismissed || !canConnect()) return;
    closedByUs = false;
    let sock;
    try {
      if (C.native) {
        const tok = C.token();
        if (!tok) return;
        sock = new WebSocket(liveUrl(), ['lb', tok]);
      } else sock = new WebSocket(liveUrl());
    } catch (_) { return schedule(); }
    ws = sock;
    sock.onopen = () => { connected = true; retry = 0; C.setLive(true); renderPresence(); };
    sock.onmessage = onMessage;
    sock.onclose = ev => {
      const was = connected;
      ws = null; connected = false; C.setLive(false);
      for (const sid of [...peers.keys()]) dropPeer(sid);
      self = null; renderPresence();
      if (ev.code === 4003 || ev.code === 4004) return;   // access removed / board deleted: don't come back
      if (!closedByUs) schedule(was);
    };
    sock.onerror = () => {};
  }
  function schedule(wasConnected) {
    clearTimeout(retryT);
    retry = wasConnected ? 0 : Math.min(retry + 1, 6);
    retryT = setTimeout(connect, Math.min(30000, 800 * 2 ** retry) + Math.random() * 500);
  }
  // keep-alive (answered by the room without waking it)
  setInterval(() => { if (ws && ws.readyState === 1) try { ws.send('ping'); } catch (_) {} }, 25000);
  // the board may become syncable later (first upload, sign-in, came back online)
  C.onChange(() => { if (!ws && canConnect()) connect(); if (ws && !canConnect()) { closedByUs = true; try { ws.close(1000); } catch (_) {} } });
  window.addEventListener('online', () => { if (!ws) connect(); });
  window.addEventListener('pagehide', () => { closedByUs = true; try { ws && ws.close(1000, 'bye'); } catch (_) {} });

  requestAnimationFrame(frame);
  connect();
  window.LBLive = {
    peers: () => [...peers.values()].map(p => p.peer), connected: () => connected, jumpTo,
    remoteMoving: () => [...peers.values()].some(p => p.moving.size > 0)
  };
})();
