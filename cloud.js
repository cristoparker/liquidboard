/* Liquid Board — accounts + cloud sync (shared by the website and the desktop app).
   Loaded after the main script in index.html, so it can use its globals (Store, readIdx, writeIdx, state,
   BOARD_ID, render, renderMenu, applyBg, toast, LANG ...).

   Model: local-first. Every board is still saved locally first (localStorage / desktop files). When signed in,
   changed boards are pushed to the Worker API and other devices' changes are pulled in. Each board carries the
   server `rev` it was last synced at; a push with a stale rev gets a 409 and is merged here (newer edit wins the
   board, the other version is kept as a "conflict copy" so nothing is lost). Deletes are tombstones. */
(function () {
  'use strict';
  const NATIVE = window.WB_NATIVE || null;
  const API = NATIVE ? String(NATIVE.apiBase || '').replace(/\/+$/, '') : '';
  const CLIENT = NATIVE ? `desktop/${NATIVE.version || '0.0.0'}/${NATIVE.platform || ''}` : 'web';
  const META_KEY = 'wb-sync';
  const PUSH_DELAY = 2500, PULL_EVERY = 45000;
  const L = (bn, en) => (typeof LANG !== 'undefined' && LANG === 'en') ? en : bn;
  const $ = (s, r = document) => r.querySelector(s);

  /* ---------------- state ---------------- */
  let meta = loadMeta();
  let config = null;            // /api/config, null while unknown/unreachable
  let status = 'off';           // off | syncing | ok | offline | error
  let lastSyncAt = 0, lastError = '';
  let applying = 0;             // >0 while we write to Store ourselves (hooks ignore those writes)
  let pushT = null, inflight = null, again = false;
  let lastLocalEdit = 0, pointerDown = false, pendingOpen = null;

  function loadMeta() {
    const m = Store.get(META_KEY);
    return m && m.v === 1 ? m : { v: 1, user: null, since: 0, boards: {} };
  }
  const saveMeta = () => { applying++; try { Store.set(META_KEY, meta); } finally { applying--; } };
  const user = () => meta.user;

  /* ---------------- token storage ---------------- */
  const tokenStore = {
    get: () => (NATIVE && NATIVE.auth ? NATIVE.auth.getToken() : null),
    set: t => { if (NATIVE && NATIVE.auth) NATIVE.auth.setToken(t); },
    clear: () => { if (NATIVE && NATIVE.auth) NATIVE.auth.clearToken(); }
  };

  /* ---------------- API ---------------- */
  class ApiError extends Error { constructor(status, data) { super((data && data.message) || ('HTTP ' + status)); this.status = status; this.code = data && data.error; this.data = data || {}; } }
  async function api(method, path, body, { timeout = 30000 } = {}) {
    if (NATIVE && !API) throw new ApiError(0, { error: 'no_api', message: 'No API configured' });
    const headers = { 'x-lb-client': CLIENT };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const tok = tokenStore.get();
    if (tok) headers.authorization = 'Bearer ' + tok;
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), timeout);
    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: NATIVE ? 'omit' : 'same-origin', signal: ac.signal });
    } catch (e) { throw new ApiError(0, { error: 'offline', message: L('সার্ভারে পৌঁছানো যাচ্ছে না', 'Can’t reach the server') }); }
    finally { clearTimeout(to); }
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (res.status === 426) {
      if (NATIVE && NATIVE.updateRequired) NATIVE.updateRequired(data || {});
      setStatus('error', L('অ্যাপ আপডেট করা দরকার', 'App update required'));
    }
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  /* ---------------- local board helpers ---------------- */
  const localIdx = () => readIdx() || [];
  const entryOf = id => localIdx().find(b => b.id === id);
  const newBoardId = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function localState(id) { return (typeof BOARD_ID !== 'undefined' && id === BOARD_ID) ? state : Store.board.load(id); }
  function withApplying(fn) { applying++; try { return fn(); } finally { applying--; } }

  /* cheap content fingerprint, ignoring pan/zoom (`view`) so scrolling around doesn't trigger uploads */
  function sigOf(st, name) {
    const s = JSON.stringify(st, (k, v) => (k === 'view' ? undefined : v)) + '\u0001' + (name || '');
    let h1 = 0x811c9dc5, h2 = 0;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = (h2 * 31 + c) | 0; }
    return s.length + ':' + (h1 >>> 0).toString(36) + ':' + (h2 >>> 0).toString(36);
  }

  function saveLocalBoard(id, st, info) {
    withApplying(() => {
      Store.board.save(id, st);
      const ix = localIdx();
      let e = ix.find(b => b.id === id);
      if (!e) { e = { id, name: '', created: info.created || Date.now(), updated: Date.now() }; ix.push(e); }
      if (info.name !== undefined) e.name = info.name;
      if (info.updated) e.updated = info.updated;
      if (info.created) e.created = info.created;
      writeIdx(ix);
    });
  }
  function removeLocalBoard(id) {
    withApplying(() => { Store.board.remove(id); writeIdx(localIdx().filter(b => b.id !== id)); });
    delete meta.boards[id];
  }
  function copyAsNewBoard(st, name) {
    const id = newBoardId();
    saveLocalBoard(id, JSON.parse(JSON.stringify(st)), { name, created: Date.now(), updated: Date.now() });
    meta.boards[id] = { rev: 0, owner: user() && user().id, dirty: true, name, sig: '' };
    again = true;                     // upload the copy right after the current sync pass
    if (!BOARD_ID) setTimeout(() => renderMenu(), 0);
    return id;
  }
  const conflictName = n => (n || L('আমার বোর্ড', 'My board')) + ' ' + L('(কনফ্লিক্ট কপি)', '(conflict copy)');

  /* ---------------- hooks called from index.html's Store ---------------- */
  function onBoardSaved(id) {
    if (applying) return;
    lastLocalEdit = Date.now();
    const m = meta.boards[id];
    if (m) { if (!m.dirty) { m.dirty = true; saveMeta(); } }
    schedulePush();
  }
  function onBoardRemoved(id) {
    if (applying) return;
    const m = meta.boards[id];
    if (m && m.rev > 0) { m.deleted = true; m.dirty = true; saveMeta(); schedulePush(); }
    else if (m) { delete meta.boards[id]; saveMeta(); }
  }
  function onIndexWritten(ix) {
    if (applying || !Array.isArray(ix)) return;
    let ch = false;
    ix.forEach(e => { const m = meta.boards[e.id]; if (m && !m.dirty && m.name !== e.name) { m.dirty = true; ch = true; } });
    if (ch) { saveMeta(); schedulePush(); }
  }

  /* ---------------- sync engine ---------------- */
  function schedulePush(delay = PUSH_DELAY) {
    if (!user()) return;
    clearTimeout(pushT);
    pushT = setTimeout(() => sync(), delay);
  }

  function sync() {
    if (!user()) return Promise.resolve();
    if (inflight) { again = true; return inflight; }
    inflight = (async () => {
      setStatus('syncing');
      try {
        await pull();
        await pushAll();
        lastSyncAt = Date.now();
        setStatus('ok');
      } catch (e) {
        if (e.status === 401) { await signedOut(L('সেশন শেষ, আবার সাইন ইন করুন', 'Session expired, please sign in again')); }
        else if (e.status === 0) setStatus('offline');
        else if (e.status !== 426) setStatus('error', e.message);
      } finally {
        saveMeta();
        inflight = null;
        if (again) { again = false; schedulePush(300); }
      }
    })();
    return inflight;
  }

  async function pull() {
    const u = user();
    const r = await api('GET', '/api/boards?since=' + (meta.since || 0));
    let menuDirty = false;
    for (const rb of r.boards) {
      if (user() !== u) return;
      const m = meta.boards[rb.id];
      const local = entryOf(rb.id);
      if (rb.deleted) {
        if (!local) { delete meta.boards[rb.id]; continue; }
        if (m && m.dirty && !m.deleted) { m.rev = rb.rev; continue; }   // edited here after it was deleted elsewhere: edit wins, re-upload
        if (rb.id === BOARD_ID) { removeLocalBoard(rb.id); toast(L('এই বোর্ডটি অন্য ডিভাইসে মুছে ফেলা হয়েছে', 'This board was deleted on another device')); setTimeout(() => goMenu(), 1200); continue; }
        removeLocalBoard(rb.id); menuDirty = true; continue;
      }
      if (m && m.rev >= rb.rev) continue;            // already have it
      if (m && m.dirty) continue;                    // local changes pending: pushAll() resolves the conflict
      const full = await api('GET', '/api/boards/' + encodeURIComponent(rb.id));
      if (!full.state) continue;
      if (local && !m) {
        // same id exists locally but was never synced from this account: keep the local one as a copy
        const ls = Store.board.load(rb.id);
        if (ls && sigOf(ls, local.name) !== sigOf(full.state, full.name)) copyAsNewBoard(ls, conflictName(local.name));
      }
      saveLocalBoard(rb.id, full.state, { name: full.name, updated: full.updated, created: full.created });
      meta.boards[rb.id] = { rev: full.rev, owner: u.id, dirty: false, name: full.name, sig: sigOf(full.state, full.name) };
      if (rb.id === BOARD_ID) applyToOpenBoard(full.state, full.name);
      menuDirty = true;
    }
    meta.since = r.now;
    saveMeta();
    if (menuDirty && !BOARD_ID) renderMenu();
  }

  async function pushAll() {
    const u = user();
    // deletions
    for (const [id, m] of Object.entries(meta.boards)) {
      if (!m.deleted || !m.dirty) continue;
      if (m.owner && m.owner !== u.id) continue;
      await api('DELETE', '/api/boards/' + encodeURIComponent(id));
      delete meta.boards[id];
      saveMeta();
    }
    // creates + edits
    for (const e of localIdx()) {
      if (user() !== u) return;
      let m = meta.boards[e.id];
      if (m && m.owner && m.owner !== u.id) continue;          // belongs to a different account
      if (m && !m.dirty) continue;
      const st = localState(e.id);
      if (!st || !Array.isArray(st.cards)) continue;
      const sig = sigOf(st, e.name);
      if (m && m.rev > 0 && m.sig === sig) { m.dirty = false; m.name = e.name; continue; }
      await pushOne(e, st, sig, m ? m.rev : 0);
      saveMeta();
    }
  }

  async function pushOne(e, st, sig, baseRev, depth = 0) {
    const u = user();
    try {
      const r = await api('PUT', '/api/boards/' + encodeURIComponent(e.id), { baseRev, name: e.name, updated: e.updated, created: e.created, state: st }, { timeout: 120000 });
      meta.boards[e.id] = { rev: r.rev, owner: u.id, dirty: false, name: e.name, sig };
    } catch (err) {
      if (err.status === 413) { toast(L('বোর্ডটি অনেক বড়, সিঙ্ক হয়নি। কিছু ছবি ছোট করুন বা সরান।', 'Board is too large to sync. Shrink or remove some images.')); markHeld(e.id, sig); return; }
      if (err.status !== 409 || depth > 2) throw err;
      const server = err.data && err.data.server;
      if (!server) {
        // deleted on the server, or a race: look again
        let cur = null;
        try { cur = await api('GET', '/api/boards/' + encodeURIComponent(e.id)); }
        catch (x) { if (x.status !== 404) throw x; cur = x.data && x.data.board ? { ...x.data.board, state: null } : null; }
        return pushOne(e, st, sig, cur ? cur.rev : 0, depth + 1);
      }
      if (!server.state) return pushOne(e, st, sig, server.rev, depth + 1);     // tombstone: our edit resurrects it
      if (sigOf(server.state, server.name) === sig) { meta.boards[e.id] = { rev: server.rev, owner: u.id, dirty: false, name: e.name, sig }; return; }
      // true conflict: both sides changed since the last sync
      if ((e.updated || 0) >= (server.updated || 0)) {
        copyAsNewBoard(server.state, conflictName(server.name));
        return pushOne(e, st, sig, server.rev, depth + 1);
      }
      copyAsNewBoard(st, conflictName(e.name));
      saveLocalBoard(e.id, server.state, { name: server.name, updated: server.updated });
      meta.boards[e.id] = { rev: server.rev, owner: u.id, dirty: false, name: server.name, sig: sigOf(server.state, server.name) };
      if (e.id === BOARD_ID) applyToOpenBoard(server.state, server.name);
      toast(L('অন্য ডিভাইসের পরিবর্তনের সাথে মিলিয়ে নেওয়া হয়েছে, আপনার ভার্সনের কপি রাখা হয়েছে', 'Merged with changes from another device; your version was kept as a copy'));
    }
  }
  function markHeld(id, sig) { const m = meta.boards[id]; if (m) { m.dirty = false; m.sig = sig; } }

  /* Replace the open board's content with a newer version from another device, without a reload. */
  function applyToOpenBoard(st, name) {
    const busy = pointerDown || Date.now() - lastLocalEdit < 4000 ||
      (document.activeElement && (document.activeElement.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)));
    if (busy) { pendingOpen = { st, name }; setTimeout(flushPendingOpen, 3000); return; }
    pendingOpen = null;
    const view = state.view;
    Object.keys(state).forEach(k => { if (k !== 'view') delete state[k]; });
    Object.assign(state, JSON.parse(JSON.stringify(st)), { view });
    state.links = state.links || [];
    state.cards = state.cards || [];
    try {
      if (typeof maxId !== 'undefined' && maxId && typeof closeMax === 'function') closeMax();
      if (typeof applyBg === 'function' && state.bg) { applyBg(); document.documentElement.toggleAttribute('data-dui', !!state.bg.darkUI); }
      if (typeof H !== 'undefined' && typeof hsnap === 'function') { H.undo = []; H.redo = []; H.last = hsnap(); if (typeof hupdate === 'function') hupdate(); }
      if (typeof multi !== 'undefined') { multi = new Set(); selected = null; }
      render();
      const h = $('#bar h1');
      if (h && name !== undefined && document.activeElement !== h) { h.textContent = name || L('আমার বোর্ড', 'My board'); document.title = h.textContent; }
    } catch (e) { console.error('apply remote board failed', e); location.reload(); }
    toast(L('অন্য ডিভাইস থেকে আপডেট হয়েছে', 'Updated from another device'));
  }
  function flushPendingOpen() { if (pendingOpen) applyToOpenBoard(pendingOpen.st, pendingOpen.name); }

  /* ---------------- sign in / out ---------------- */
  async function signedIn(u, token) {
    if (token) tokenStore.set(token);
    const prev = meta.user;
    meta.user = u;
    if (!prev || prev.id !== u.id) meta.since = 0;
    saveMeta();
    renderAccount();
    await sync();
    if (!BOARD_ID) renderMenu();
  }

  async function signedOut(msg) {
    const u = meta.user;
    tokenStore.clear();
    meta.user = null; meta.since = 0;
    // boards that came from (or were uploaded to) this account leave the device with it
    if (u) for (const [id, m] of Object.entries(meta.boards)) {
      if (m.owner === u.id) { withApplying(() => { Store.board.remove(id); writeIdx(localIdx().filter(b => b.id !== id)); }); delete meta.boards[id]; }
    }
    saveMeta();
    setStatus('off');
    renderAccount();
    if (msg) toast(msg);
    if (BOARD_ID && !entryOf(BOARD_ID)) goMenu();
    else if (!BOARD_ID) renderMenu();
  }

  async function logout() {
    const u = user(); if (!u) return;
    try { await sync(); } catch (_) {}
    const unsynced = Object.values(meta.boards).some(m => m.owner === u.id && m.dirty);
    if (unsynced && !confirm(L('কিছু পরিবর্তন এখনও সিঙ্ক হয়নি। সাইন আউট করলে এই ডিভাইস থেকে সেগুলো হারিয়ে যাবে। তবুও সাইন আউট করবেন?',
      'Some changes haven’t synced yet. Signing out removes them from this device. Sign out anyway?'))) return;
    try { await api('POST', '/api/auth/logout', {}); } catch (_) {}
    closeAccount();
    await signedOut(L('সাইন আউট হয়েছে', 'Signed out'));
  }

  /* Desktop "Continue with Google": open the system browser, then poll until the Worker has our token. */
  let googlePoll = null;
  async function googleLogin() {
    if (!NATIVE) { location.href = '/api/auth/google/start?redirect=' + encodeURIComponent(location.pathname + location.search + location.hash); return; }
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))));
    NATIVE.openExternal(API + '/api/auth/google/start?desktop=' + hash);
    showView('waiting');
    const started = Date.now();
    clearInterval(googlePoll);
    googlePoll = setInterval(async () => {
      if (Date.now() - started > 5 * 60 * 1000) { cancelGoogle(); formError(L('সময় শেষ, আবার চেষ্টা করুন', 'Timed out, please try again')); return; }
      try {
        const r = await api('POST', '/api/auth/desktop/poll', { nonce });
        if (r.token) { cancelGoogle(); closeAccount(); await signedIn(r.user, r.token); toast(L('সাইন ইন হয়েছে', 'Signed in')); }
      } catch (e) { if (e.status === 410) { cancelGoogle(); formError(e.message); } }
    }, 2000);
  }
  function cancelGoogle() { clearInterval(googlePoll); googlePoll = null; if (view === 'waiting') showView('signin'); }
  const b64url = a => btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  /* ---------------- UI ---------------- */
  const css = `
#lbacct-btn{display:inline-flex;align-items:center;gap:7px;height:30px;padding:0 12px 0 5px;border-radius:999px;font-size:12.5px;font-weight:600;cursor:pointer;
  border:1px solid rgba(255,255,255,.7);background:rgba(255,255,255,.45);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:#1f1e1d}
#lbacct-btn.out{padding-left:12px}
#lbacct-btn .av{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:11px;color:#fff;background:linear-gradient(135deg,#5b9bea,#7c4dff);overflow:hidden;flex:none}
#lbacct-btn .av img{width:100%;height:100%;object-fit:cover}
.lbdot{width:7px;height:7px;border-radius:50%;background:#a3a199;flex:none}
.lbdot[data-s=ok]{background:#2f9e44}.lbdot[data-s=syncing]{background:#378add;animation:lbpulse 1s infinite}.lbdot[data-s=offline]{background:#f08c00}.lbdot[data-s=error]{background:#e5484d}
@keyframes lbpulse{50%{opacity:.35}}
html[data-noanim] .lbdot{animation:none}
html[data-menu][data-mtheme=dark] #lbacct-btn{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);color:#e8e8ee}
#lbsync{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;margin-right:6px}
#lbsync svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
#lbsync{position:relative}#lbsync .lbdot{position:absolute;right:3px;bottom:4px;box-shadow:0 0 0 2px rgba(255,255,255,.9)}
#lbacct{position:fixed;inset:0;z-index:2000;display:none;align-items:center;justify-content:center;background:rgba(15,15,25,.28);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
#lbacct.show{display:flex}
#lbacct .pn{position:relative;width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;padding:26px 24px 22px;border-radius:26px;color:#1f1e1d;text-align:left;
  border:1px solid rgba(255,255,255,.8);background:linear-gradient(150deg,rgba(255,255,255,.88),rgba(255,255,255,.7));-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);
  box-shadow:inset 1px 1px 1px -.5px #fff,0 30px 70px -20px rgba(20,20,60,.45);font-size:14px}
#lbacct .x{position:absolute;right:14px;top:14px;width:28px;height:28px;border-radius:50%;border:0;background:rgba(0,0,0,.06);cursor:pointer;font-size:16px;line-height:1;color:inherit}
#lbacct .logo{width:52px;height:52px;display:block;margin:0 auto 10px;border-radius:14px}
#lbacct h2{margin:0 0 4px;font-size:19px;text-align:center}
#lbacct .sub{margin:0 0 18px;font-size:12.5px;color:#6b6962;text-align:center;line-height:1.45}
#lbacct label{display:block;font-size:12px;font-weight:600;color:#5f5d57;margin:10px 0 5px}
#lbacct input{width:100%;box-sizing:border-box;height:40px;padding:0 12px;border-radius:12px;border:1px solid rgba(20,20,40,.14);background:rgba(255,255,255,.85);font:inherit;color:inherit;outline:none}
#lbacct input:focus{border-color:#378add;box-shadow:0 0 0 3px rgba(55,138,221,.2)}
#lbacct .btn{width:100%;height:42px;margin-top:14px;border-radius:12px;border:0;font:inherit;font-weight:600;cursor:pointer;background:#1f1e1d;color:#fff;display:flex;align-items:center;justify-content:center;gap:9px}
#lbacct .btn:disabled{opacity:.55;cursor:default}
#lbacct .btn.g{background:#fff;color:#1f1e1d;border:1px solid rgba(20,20,40,.16);margin-top:0}
#lbacct .btn.g svg{width:18px;height:18px}
#lbacct .btn.soft{background:rgba(0,0,0,.06);color:inherit}
#lbacct .btn.danger{background:rgba(229,72,77,.1);color:#c9353a}
#lbacct .or{display:flex;align-items:center;gap:10px;margin:16px 0 4px;font-size:11.5px;color:#8a887f}
#lbacct .or::before,#lbacct .or::after{content:'';flex:1;height:1px;background:rgba(20,20,40,.12)}
#lbacct .lnk{background:none;border:0;padding:0;color:#378add;cursor:pointer;font:inherit;font-size:12.5px}
#lbacct .row{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12.5px;color:#6b6962}
#lbacct .err{margin:12px 0 0;padding:9px 11px;border-radius:10px;background:rgba(229,72,77,.1);color:#b4262b;font-size:12.5px;display:none}
#lbacct .err.ok{background:rgba(47,158,68,.12);color:#24773a}
#lbacct .err.show{display:block}
#lbacct .who{display:flex;align-items:center;gap:12px;padding:12px;border-radius:16px;background:rgba(255,255,255,.6);border:1px solid rgba(20,20,40,.08)}
#lbacct .who .av{width:42px;height:42px;font-size:17px;border-radius:50%;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,#5b9bea,#7c4dff);overflow:hidden;flex:none}
#lbacct .who .av img{width:100%;height:100%;object-fit:cover}
#lbacct .who b{display:block;font-size:14.5px}#lbacct .who small{color:#6b6962;font-size:12px;word-break:break-all}
#lbacct .st{display:flex;align-items:center;gap:8px;margin:14px 2px 2px;font-size:12.5px;color:#5f5d57}
#lbacct .spin{width:26px;height:26px;margin:18px auto 6px;border-radius:50%;border:3px solid rgba(55,138,221,.2);border-top-color:#378add;animation:lbspin .9s linear infinite}
@keyframes lbspin{to{transform:rotate(360deg)}}
html[data-mtheme=dark][data-menu] #lbacct .pn,html[data-dui] #lbacct .pn{color:#e8e8ee;border-color:rgba(255,255,255,.14);background:linear-gradient(150deg,rgba(40,41,52,.92),rgba(28,29,38,.88))}
html[data-mtheme=dark][data-menu] #lbacct input,html[data-dui] #lbacct input{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14)}
html[data-mtheme=dark][data-menu] #lbacct .sub,html[data-mtheme=dark][data-menu] #lbacct label,html[data-mtheme=dark][data-menu] #lbacct .row,html[data-mtheme=dark][data-menu] #lbacct .st,html[data-mtheme=dark][data-menu] #lbacct .who small,
html[data-dui] #lbacct .sub,html[data-dui] #lbacct label,html[data-dui] #lbacct .row,html[data-dui] #lbacct .st,html[data-dui] #lbacct .who small{color:#a9a9b6}
html[data-mtheme=dark][data-menu] #lbacct .btn,html[data-dui] #lbacct .btn{background:#f2f2f6;color:#15161c}
html[data-mtheme=dark][data-menu] #lbacct .btn.g,html[data-dui] #lbacct .btn.g,html[data-mtheme=dark][data-menu] #lbacct .btn.soft,html[data-dui] #lbacct .btn.soft{background:rgba(255,255,255,.08);color:#e8e8ee;border-color:rgba(255,255,255,.14)}
html[data-mtheme=dark][data-menu] #lbacct .who,html[data-dui] #lbacct .who{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.1)}
html[data-mtheme=dark][data-menu] #lbacct .x,html[data-dui] #lbacct .x{background:rgba(255,255,255,.1)}`;
  const GOOGLE_SVG = '<svg viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
  const CLOUD_SVG = '<svg viewBox="0 0 24 24"><path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z"/></svg>';

  let view = 'signin', busy = false;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initial = u => esc(((u.name || u.email || '?').trim()[0] || '?').toUpperCase());
  const avatarHtml = u => (u.avatar && /^https:\/\//.test(u.avatar)) ? `<img src="${esc(u.avatar)}" alt="" referrerpolicy="no-referrer">` : initial(u);

  function mountUi() {
    const st = document.createElement('style'); st.textContent = css; document.head.append(st);
    const ov = document.createElement('div'); ov.id = 'lbacct'; ov.setAttribute('data-nolang', '');
    ov.innerHTML = '<div class="pn" role="dialog" aria-modal="true"></div>';
    ov.addEventListener('mousedown', e => { if (e.target === ov) closeAccount(); });
    ov.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') closeAccount(); });
    ['keyup', 'keypress', 'paste', 'copy', 'cut'].forEach(t => ov.addEventListener(t, e => e.stopPropagation()));
    document.body.append(ov);

    // menu page: account pill next to the theme switch
    const top = $('.mtop');
    if (top) {
      const b = document.createElement('button'); b.id = 'lbacct-btn'; b.type = 'button'; b.setAttribute('data-nolang', '');
      b.onclick = () => openAccount();
      top.prepend(b);
    }
    // board page: small cloud status button in the top bar
    const setb = $('#setbtn');
    if (setb) {
      const b = document.createElement('button'); b.id = 'lbsync'; b.className = 'ibtn'; b.type = 'button';
      b.innerHTML = CLOUD_SVG + '<span class="lbdot"></span>';
      b.onclick = () => openAccount();
      setb.parentNode.insertBefore(b, setb);
    }
    document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
    document.addEventListener('pointerup', () => { pointerDown = false; }, true);
    new MutationObserver(() => { renderAccount(); if ($('#lbacct').classList.contains('show')) showView(view); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }

  function statusText() {
    if (!user()) return L('সাইন ইন করা নেই', 'Not signed in');
    if (status === 'syncing') return L('সিঙ্ক হচ্ছে…', 'Syncing…');
    if (status === 'offline') return L('অফলাইন — অনলাইনে এলে সিঙ্ক হবে', 'Offline — will sync when online');
    if (status === 'error') return L('সিঙ্ক হয়নি', 'Sync failed') + (lastError ? ': ' + lastError : '');
    if (lastSyncAt) return L('সিঙ্ক হয়েছে · ', 'Synced · ') + new Date(lastSyncAt).toLocaleTimeString(L('bn-BD', 'en-US'), { hour: 'numeric', minute: '2-digit' });
    return L('সিঙ্ক চালু', 'Sync on');
  }

  function renderAccount() {
    const b = $('#lbacct-btn'), u = user();
    if (b) {
      const unavailable = !config && !u;
      b.hidden = unavailable && !NATIVE && location.protocol === 'file:';
      b.classList.toggle('out', !u);
      b.title = statusText();
      b.innerHTML = u ? `<span class="av">${avatarHtml(u)}</span><span>${esc((u.name || u.email).split(' ')[0])}</span><span class="lbdot" data-s="${status}"></span>`
        : `<span>${L('সাইন ইন', 'Sign in')}</span>`;
    }
    const s = $('#lbsync');
    if (s) {
      s.title = statusText(); s.setAttribute('aria-label', s.title);
      const d = s.querySelector('.lbdot'); d.dataset.s = u ? status : 'off';
    }
    const live = $('#lbacct .st span:last-child'); if (live) live.textContent = statusText();
    const dot = $('#lbacct .st .lbdot'); if (dot) dot.dataset.s = status;
    const ver = $('.mver'); if (ver && NATIVE && NATIVE.version) ver.textContent = 'v' + NATIVE.version.replace(/-beta\.?(\d+)?/, (m, n) => ' · Beta' + (n ? ' ' + n : ''));
  }
  function setStatus(s, err) { status = s; lastError = err || ''; renderAccount(); }

  function openAccount(v) {
    const ov = $('#lbacct'); ov.classList.add('show');
    showView(v || (user() ? 'account' : 'signin'));
    if (!config) loadConfig().then(() => { if (ov.classList.contains('show') && !user()) showView(view); });
  }
  function closeAccount() { cancelGoogle(); $('#lbacct').classList.remove('show'); }

  function formError(msg, ok) { const e = $('#lbacct .err'); if (!e) return; e.textContent = msg || ''; e.classList.toggle('show', !!msg); e.classList.toggle('ok', !!ok); }

  function showView(v) {
    view = v;
    const pn = $('#lbacct .pn'), u = user();
    const head = (t, s) => `<button class="x" type="button" aria-label="${L('বন্ধ', 'Close')}">×</button><img class="logo" src="build/icon.png" alt=""><h2>${t}</h2>${s ? `<p class="sub">${s}</p>` : ''}`;
    const offline = !config;
    if (v === 'account' && u) {
      pn.innerHTML = head(L('আপনার অ্যাকাউন্ট', 'Your account')) +
        `<div class="who"><span class="av">${avatarHtml(u)}</span><div><b>${esc(u.name || u.email)}</b><small>${esc(u.email)}</small></div></div>
         <div class="st"><span class="lbdot" data-s="${status}"></span><span>${esc(statusText())}</span></div>
         <button class="btn" data-a="sync" type="button">${L('এখনই সিঙ্ক করুন', 'Sync now')}</button>
         <button class="btn soft" data-a="logout" type="button">${L('সাইন আউট', 'Sign out')}</button>
         <p class="err"></p>`;
    } else if (v === 'waiting') {
      pn.innerHTML = head(L('ব্রাউজারে সাইন ইন করুন', 'Finish in your browser'), L('ব্রাউজারে Google দিয়ে সাইন ইন শেষ করুন, তারপর এখানে ফিরে আসুন।', 'Complete the Google sign-in in your browser, then come back here.')) +
        `<div class="spin"></div><button class="btn soft" data-a="cancel" type="button">${L('বাতিল', 'Cancel')}</button><p class="err"></p>`;
    } else if (v === 'forgot') {
      pn.innerHTML = head(L('পাসওয়ার্ড রিসেট', 'Reset password'), L('আপনার ইমেইলে একটি রিসেট লিংক পাঠানো হবে।', 'We’ll email you a reset link.')) +
        `<form data-f="forgot"><label>${L('ইমেইল', 'Email')}</label><input name="email" type="email" autocomplete="email" required>
         <button class="btn" type="submit">${L('লিংক পাঠান', 'Send link')}</button></form>
         <div class="row"><button class="lnk" data-a="signin" type="button">‹ ${L('সাইন ইনে ফিরুন', 'Back to sign in')}</button></div><p class="err"></p>`;
    } else if (v === 'reset') {
      pn.innerHTML = head(L('নতুন পাসওয়ার্ড', 'New password')) +
        `<form data-f="reset"><label>${L('নতুন পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)', 'New password (8+ characters)')}</label><input name="password" type="password" autocomplete="new-password" minlength="8" required>
         <button class="btn" type="submit">${L('পাসওয়ার্ড সেভ করুন', 'Save password')}</button></form><p class="err"></p>`;
    } else {
      const up = v === 'signup';
      const sub = offline
        ? L('এখন সার্ভারে পৌঁছানো যাচ্ছে না। আপনার বোর্ড এই ডিভাইসে নিরাপদে সেভ হচ্ছে।', 'Can’t reach the server right now. Your boards are saved safely on this device.')
        : L('সাইন ইন করলে আপনার বোর্ড ওয়েব আর ডেস্কটপ অ্যাপে সিঙ্ক হবে। এই ডিভাইসের বোর্ডগুলোও অ্যাকাউন্টে যোগ হবে।', 'Sign in to sync your boards between the web and the desktop app. Boards on this device are added to your account.');
      pn.innerHTML = head(up ? L('অ্যাকাউন্ট খুলুন', 'Create your account') : L('সাইন ইন', 'Sign in'), sub) +
        (config && config.google ? `<button class="btn g" data-a="google" type="button">${GOOGLE_SVG}<span>${L('Google দিয়ে চালিয়ে যান', 'Continue with Google')}</span></button><div class="or">${L('অথবা', 'or')}</div>` : '') +
        `<form data-f="${up ? 'signup' : 'signin'}">
          ${up ? `<label>${L('নাম', 'Name')}</label><input name="name" autocomplete="name" maxlength="80">` : ''}
          <label>${L('ইমেইল', 'Email')}</label><input name="email" type="email" autocomplete="email" required>
          <label>${L('পাসওয়ার্ড', 'Password')}${up ? L(' (কমপক্ষে ৮ অক্ষর)', ' (8+ characters)') : ''}</label>
          <input name="password" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" ${up ? 'minlength="8"' : ''} required>
          <button class="btn" type="submit" ${offline ? 'disabled' : ''}>${up ? L('অ্যাকাউন্ট খুলুন', 'Create account') : L('সাইন ইন', 'Sign in')}</button>
        </form>
        <div class="row">
          <button class="lnk" data-a="${up ? 'signin' : 'signup'}" type="button">${up ? L('আগে থেকেই অ্যাকাউন্ট আছে? সাইন ইন', 'Have an account? Sign in') : L('নতুন? অ্যাকাউন্ট খুলুন', 'New here? Create an account')}</button>
          ${!up && config && config.passwordReset ? `<button class="lnk" data-a="forgot" type="button">${L('পাসওয়ার্ড ভুলে গেছেন?', 'Forgot password?')}</button>` : ''}
        </div><p class="err"></p>`;
    }
    pn.querySelector('.x').onclick = closeAccount;
    pn.querySelectorAll('[data-a]').forEach(b => b.onclick = () => action(b.dataset.a));
    const f = pn.querySelector('form'); if (f) { f.onsubmit = e => { e.preventDefault(); submit(f); }; setTimeout(() => { const i = f.querySelector('input'); i && i.focus(); }, 30); }
  }

  async function action(a) {
    if (a === 'signin' || a === 'signup' || a === 'forgot') return showView(a);
    if (a === 'google') return googleLogin().catch(e => formError(e.message));
    if (a === 'cancel') return cancelGoogle();
    if (a === 'logout') return logout();
    if (a === 'sync') { await sync(); showView('account'); if (status === 'error') formError(lastError); }
  }

  async function submit(f) {
    if (busy) return;
    const d = Object.fromEntries(new FormData(f).entries()), kind = f.dataset.f, btn = f.querySelector('button[type=submit]');
    busy = true; btn.disabled = true; formError('');
    try {
      if (kind === 'signin' || kind === 'signup') {
        const r = await api('POST', kind === 'signin' ? '/api/auth/login' : '/api/auth/register', d);
        closeAccount();
        await signedIn(r.user, r.token);
        toast(kind === 'signin' ? L('সাইন ইন হয়েছে', 'Signed in') : L('অ্যাকাউন্ট তৈরি হয়েছে', 'Account created'));
      } else if (kind === 'forgot') {
        await api('POST', '/api/auth/password/forgot', d);
        formError(L('ইমেইলটি অ্যাকাউন্টে থাকলে রিসেট লিংক পাঠানো হয়েছে।', 'If that email has an account, a reset link is on its way.'), true);
      } else if (kind === 'reset') {
        const token = (location.hash.match(/reset=([^&]+)/) || [])[1];
        const r = await api('POST', '/api/auth/password/reset', { token: decodeURIComponent(token || ''), password: d.password });
        history.replaceState(null, '', location.pathname + location.search);
        closeAccount();
        await signedIn(r.user, r.token);
        toast(L('পাসওয়ার্ড বদলানো হয়েছে', 'Password changed'));
      }
    } catch (e) { formError(e.message); }
    finally { busy = false; if (btn.isConnected) btn.disabled = false; }
  }

  /* ---------------- boot ---------------- */
  async function loadConfig() {
    try { config = await api('GET', '/api/config', undefined, { timeout: 8000 }); }
    catch (e) { config = null; }
    renderAccount();
    return config;
  }

  async function boot() {
    mountUi();
    renderAccount();
    if (user()) setStatus('syncing');
    await loadConfig();
    if (!config) { if (user()) setStatus('offline'); return scheduleRetry(); }
    try {
      const r = await api('GET', '/api/auth/me');
      if (r.user) { meta.user = r.user; saveMeta(); renderAccount(); await sync(); }
      else if (user()) await signedOut(L('সেশন শেষ, আবার সাইন ইন করুন', 'Session expired, please sign in again'));
    } catch (e) { if (e.status === 0) setStatus('offline'); }
    if (/^#reset=/.test(location.hash)) openAccount('reset');
  }
  function scheduleRetry() { setTimeout(async () => { if (!config && await loadConfig()) { if (user()) sync(); } else if (!config) scheduleRetry(); }, 30000); }

  setInterval(() => { if (user() && document.visibilityState === 'visible') sync(); }, PULL_EVERY);
  window.addEventListener('focus', () => { if (user()) schedulePush(500); });
  window.addEventListener('online', () => { if (!config) loadConfig().then(() => user() && sync()); else if (user()) sync(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && user() && Object.values(meta.boards).some(m => m.dirty)) sync(); });

  window.LBCloud = { onBoardSaved, onBoardRemoved, onIndexWritten, sync, openAccount, newBoardId, user, status: () => status };
  boot();
})();
