/* Liquid Board — accounts + cloud sync engine (shared by the website and the desktop app).
   Loaded after the main script in index.html, so it can use its globals (Store, readIdx, writeIdx, state,
   BOARD_ID, render, renderMenu, applyBg, toast, LANG ...). The account page / share dialog / teams UI live in cloud-ui.js.

   Model: local-first. Every board is saved locally first (localStorage / desktop files). When signed in,
   changed boards are pushed to the Worker API and changes from other devices and other people are pulled in.
   Each board remembers the server `rev` it was last synced at plus a fingerprint of every card at that point
   (`base`). A push with a stale rev gets a 409 with the server copy; the two versions are then merged card by
   card against `base` (whoever changed a card wins it; both changed -> this device wins that card), so people can
   edit the same board at the same time. Boards can be personal, shared with people, or owned by a team. */
(function () {
  'use strict';
  const NATIVE = window.WB_NATIVE || null;
  const API = NATIVE ? String(NATIVE.apiBase || '').replace(/\/+$/, '') : '';
  const CLIENT = NATIVE ? `desktop/${NATIVE.version || '0.0.0'}/${NATIVE.platform || ''}` : 'web';
  const META_KEY = 'wb-sync';
  const PULL_EVERY = 45000;
  const L = (bn, en) => (typeof LANG !== 'undefined' && LANG === 'en') ? en : bn;
  const $ = (s, r = document) => r.querySelector(s);
  const RANK = { viewer: 1, editor: 2, admin: 3, owner: 4 };
  const canEdit = r => !r || RANK[r] >= 2;          // unknown role = a board the server hasn't seen yet = ours
  const canManage = r => !r || RANK[r] >= 3;

  /* ---------------- state ---------------- */
  let meta = loadMeta();
  let config = null;            // /api/config, null while unknown/unreachable
  let status = 'off';           // off | syncing | ok | offline | error
  let lastSyncAt = 0, lastError = '';
  let applying = 0;             // >0 while we write to Store ourselves (hooks ignore those writes)
  let pushT = null, inflight = null, again = false;
  let lastLocalEdit = 0, pointerDown = false, pendingOpen = null, lastOpenPoll = 0;
  let liveOn = false;           // live.js has a realtime connection to the open board: push edits almost immediately
  const listeners = new Set();
  const emit = () => listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });

  function loadMeta() {
    const m = Store.get(META_KEY);
    if (!m || m.v !== 1) return { v: 1, user: null, boards: {}, teams: [] };
    // older clients stored the account id as `owner`
    for (const b of Object.values(m.boards || {})) if (typeof b.owner === 'string') { b.acct = b.owner; delete b.owner; }
    m.teams = m.teams || [];
    return m;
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
  const newBoardId = () => 'b' + Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(8)), x => (x % 36).toString(36)).join('');
  const isOpen = id => typeof BOARD_ID !== 'undefined' && !!BOARD_ID && id === BOARD_ID;
  function localState(id) { return isOpen(id) ? state : Store.board.load(id); }
  function withApplying(fn) { applying++; try { return fn(); } finally { applying--; } }

  /* string hash (FNV-1a + a second rolling hash, base36) */
  function hash(s) {
    let h1 = 0x811c9dc5, h2 = 0;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = (h2 * 31 + c) | 0; }
    return s.length.toString(36) + (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  }
  const hj = v => hash(JSON.stringify(v === undefined ? null : v));
  /* content fingerprint, ignoring pan/zoom (`view`) so scrolling around doesn't trigger uploads */
  const sigOf = (st, name) => hash(JSON.stringify(st, (k, v) => (k === 'view' ? undefined : v)) + '\u0001' + (name || ''));

  /* per-card fingerprints at the last synced version: the common ancestor for 3-way merges */
  function baseOf(st, name) {
    const c = {}, l = {};
    (st.cards || []).forEach(x => { if (x && x.id) c[x.id] = hj(x); });
    (st.links || []).forEach(x => { if (x && x.id) l[x.id] = hj(x); });
    return { c, l, bg: hj(st.bg), n: name || '' };
  }

  function mergeList(baseMap, local, server) {
    const lm = new Map(local.filter(x => x && x.id).map(x => [x.id, x]));
    const sm = new Set();
    const out = [];
    for (const s of server) {
      if (!s || !s.id) { out.push(s); continue; }
      sm.add(s.id);
      const l = lm.get(s.id), b = baseMap[s.id];
      if (l) {
        if (b && hj(l) === b) out.push(s);            // only the server changed it (or nobody)
        else out.push(l);                             // we changed it (if both did, ours wins this item)
      } else if (b && hj(s) === b) { /* we deleted it, server didn't touch it -> stays deleted */ }
      else out.push(s);                               // new on the server, or changed there after we deleted it
    }
    for (const l of local) {
      if (!l || !l.id || sm.has(l.id)) continue;
      const b = baseMap[l.id];
      if (b && hj(l) === b) continue;                 // server deleted it and we didn't touch it
      out.push(l);                                    // new here (or edited here after the server deleted it)
    }
    return out;
  }
  function merge3(base, local, localName, server, serverName) {
    const out = Object.assign({}, server, local);
    out.cards = mergeList(base.c || {}, local.cards || [], server.cards || []);
    out.links = mergeList(base.l || {}, local.links || [], server.links || []);
    const ids = new Set(out.cards.map(c => c && c.id));
    out.links = out.links.filter(l => !l || !l.from || (ids.has(l.from) && ids.has(l.to)));
    out.bg = hj(local.bg) === base.bg ? server.bg : local.bg;
    out.view = local.view || server.view;
    const name = (localName || '') === base.n ? serverName : localName;
    return { state: out, name };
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
    meta.boards[id] = { rev: 0, acct: user() && user().id, dirty: true, name, sig: '' };
    again = true;
    return id;
  }
  const conflictName = n => (n || L('আমার বোর্ড', 'My board')) + ' ' + L('(কনফ্লিক্ট কপি)', '(conflict copy)');
  const copyName = n => (n || L('আমার বোর্ড', 'My board')) + ' ' + L('(কপি)', '(copy)');

  function syncedMeta(id, rev, st, name, extra) {
    const prev = meta.boards[id] || {};
    meta.boards[id] = {
      rev, acct: user().id, dirty: false, name, sig: sigOf(st, name), base: baseOf(st, name),
      role: extra && extra.role || prev.role || 'owner',
      space: extra && extra.owner || prev.space || { type: 'user', id: user().id },
      shared: extra && extra.shared !== undefined ? extra.shared : (prev.shared || 0)
    };
  }

  /* ---------------- hooks called from index.html's Store ---------------- */
  function onBoardSaved(id) {
    if (applying) return;
    lastLocalEdit = Date.now();
    const m = meta.boards[id];
    if (m && !m.dirty) { m.dirty = true; saveMeta(); }
    schedulePush(liveOn && isOpen(id) ? 500 : isCollab(m) ? 1200 : 2500);
  }
  function onBoardRemoved(id) {
    if (applying) return;
    const m = meta.boards[id];
    if (m && m.rev > 0) { m.deleted = true; m.dirty = true; saveMeta(); schedulePush(500); }
    else if (m) { delete meta.boards[id]; saveMeta(); }
  }
  function onIndexWritten(ix) {
    if (applying || !Array.isArray(ix)) return;
    let ch = false;
    ix.forEach(e => { const m = meta.boards[e.id]; if (m && !m.dirty && m.name !== e.name) { m.dirty = true; ch = true; } });
    if (ch) { saveMeta(); schedulePush(); }
  }
  const isCollab = m => !!m && ((m.space && m.space.type === 'team') || (m.role && m.role !== 'owner') || m.shared > 0);

  /* ---------------- sync engine ---------------- */
  function schedulePush(delay = 2500) {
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
        else if (e.status !== 426) { console.error(e); setStatus('error', e.message); }
      } finally {
        saveMeta();
        inflight = null;
        applyReadOnly();
        emit();
        if (again) { again = false; schedulePush(300); }
      }
    })();
    return inflight;
  }

  async function pull() {
    const u = user();
    const r = await api('GET', '/api/boards');
    if (user() !== u) return;
    meta.teams = r.teams || [];
    const remote = new Map(r.boards.map(b => [b.id, b]));
    let menuDirty = false;
    for (const rb of r.boards) {
      if (user() !== u) return;
      const m = meta.boards[rb.id];
      const local = entryOf(rb.id);
      if (m) {
        if (m.role !== rb.role || JSON.stringify(m.space) !== JSON.stringify(rb.owner) || m.shared !== rb.shared) menuDirty = true;
        m.role = rb.role; m.space = rb.owner; m.shared = rb.shared;
      }
      if (m && m.deleted) continue;                  // we deleted it here; pushAll() tells the server
      if (m && local && m.rev >= rb.rev) continue;   // already have it
      if (m && local && m.dirty) continue;           // local changes pending: pushAll() merges
      const full = await api('GET', '/api/boards/' + encodeURIComponent(rb.id));
      if (!full.state) continue;
      if (local && !m) {
        // same id exists locally but was never synced from this account: keep the local one as a copy
        const ls = Store.board.load(rb.id);
        if (ls && sigOf(ls, local.name) !== sigOf(full.state, full.name)) copyAsNewBoard(ls, conflictName(local.name));
      }
      saveLocalBoard(rb.id, full.state, { name: full.name, updated: full.updated, created: full.created });
      syncedMeta(rb.id, full.rev, full.state, full.name, rb);
      if (isOpen(rb.id)) applyToOpenBoard(full.state, full.name);
      menuDirty = true;
    }
    // boards we had from this account that the server no longer lists: deleted, or access removed
    for (const [id, m] of Object.entries(meta.boards)) {
      if (m.acct !== u.id || !(m.rev > 0) || remote.has(id) || m.deleted || m.dirty) continue;
      const wasOpen = isOpen(id);
      removeLocalBoard(id);
      menuDirty = true;
      if (wasOpen) { toast(L('এই বোর্ডটি মুছে ফেলা হয়েছে বা আপনার অ্যাক্সেস নেই', 'This board was deleted or you no longer have access')); setTimeout(() => goMenu(), 1200); }
    }
    saveMeta();
    if (menuDirty && !BOARD_ID) renderMenu();
  }

  async function pushAll() {
    const u = user();
    // deletions (for a board someone shared with us, the server treats this as "leave")
    for (const [id, m] of Object.entries(meta.boards)) {
      if (!m.deleted || !m.dirty || (m.acct && m.acct !== u.id)) continue;
      try { await api('DELETE', '/api/boards/' + encodeURIComponent(id), {}); }
      catch (e) {
        if (e.status !== 403) throw e;
        toast(L('শুধু টিম অ্যাডমিন এই বোর্ড মুছতে পারে', 'Only a team admin can delete this board'));
      }
      delete meta.boards[id];          // on 403 the board simply comes back on the next pull
      saveMeta();
      again = again || false;
    }
    // creates + edits
    for (const e of localIdx()) {
      if (user() !== u) return;
      const m = meta.boards[e.id];
      if (m && m.acct && m.acct !== u.id) continue;        // belongs to a different account on this device
      if (m && !m.dirty) continue;
      if (m && !canEdit(m.role)) { m.dirty = false; continue; }
      // a teammate is dragging cards on this board right now: those positions are theirs to save, not ours
      if (isOpen(e.id) && window.LBLive && LBLive.remoteMoving()) { schedulePush(1500); continue; }
      const st = localState(e.id);
      if (!st || !Array.isArray(st.cards)) continue;
      const sig = sigOf(st, e.name);
      if (m && m.rev > 0 && m.sig === sig) { m.dirty = false; m.name = e.name; continue; }
      await pushOne(e, st, m ? m.rev : 0);
      saveMeta();
    }
  }

  async function pushOne(e, st, baseRev, depth = 0) {
    const u = user();
    const m = meta.boards[e.id];
    const body = { baseRev, name: e.name, updated: e.updated, created: e.created, state: st };
    if (!baseRev && m && m.team) body.team = m.team;
    try {
      const r = await api('PUT', '/api/boards/' + encodeURIComponent(e.id), body, { timeout: 120000 });
      syncedMeta(e.id, r.rev, st, e.name, { role: r.role, owner: r.owner });
      delete meta.boards[e.id].team;
    } catch (err) {
      if (err.status === 413) { toast(L('বোর্ডটি অনেক বড়, সিঙ্ক হয়নি। কিছু ছবি ছোট করুন বা সরান।', 'Board is too large to sync. Shrink or remove some images.')); if (m) { m.dirty = false; m.sig = sigOf(st, e.name); } return; }
      if (err.status === 403 && err.code === 'read_only') { if (m) { m.role = 'viewer'; m.dirty = false; m.rev = -1; } again = true; return; }
      if ((err.status === 403 && err.code === 'no_access') || err.status === 404) {
        // the id is taken by someone else's board, or our access was removed: keep our work as a new personal board
        const wasOpen = isOpen(e.id);
        const nid = copyAsNewBoard(st, m && m.rev > 0 ? copyName(e.name) : e.name);
        removeLocalBoard(e.id);
        toast(L('আপনার পরিবর্তন একটি নতুন বোর্ডে রাখা হয়েছে', 'Your changes were saved to a new board'));
        if (wasOpen) { location.hash = 'b=' + nid; location.reload(); }
        return;
      }
      if (err.status !== 409 || depth > 3) throw err;
      let server = err.data && err.data.server;
      if (!server) {
        try { server = await api('GET', '/api/boards/' + encodeURIComponent(e.id)); }
        catch (x) { if (x.status !== 404) throw x; server = x.data && x.data.board ? { rev: x.data.board.rev, state: null } : null; }
        if (!server) return pushOne(e, st, 0, depth + 1);
      }
      if (!server.state) {                            // deleted on the server
        if (canManage(m && m.role)) return pushOne(e, st, server.rev, depth + 1);   // our edit brings it back
        const nid = copyAsNewBoard(st, copyName(e.name)); removeLocalBoard(e.id);
        if (isOpen(e.id)) { location.hash = 'b=' + nid; location.reload(); }
        return;
      }
      if (sigOf(server.state, server.name) === sigOf(st, e.name)) { syncedMeta(e.id, server.rev, st, e.name, server); return; }
      if (m && m.base) {
        // both sides changed since the last sync: merge card by card and push the result
        const mg = merge3(m.base, st, e.name, server.state, server.name);
        const ne = Object.assign({}, e, { name: mg.name, updated: Math.max(e.updated || 0, server.updated || 0) });
        await pushOne(ne, mg.state, server.rev, depth + 1);
        if (meta.boards[e.id] && meta.boards[e.id].rev > server.rev) {
          saveLocalBoard(e.id, mg.state, { name: mg.name, updated: ne.updated });
          if (isOpen(e.id) && sigOf(mg.state, mg.name) !== sigOf(st, e.name)) applyToOpenBoard(mg.state, mg.name, true);
        }
        return;
      }
      // no common ancestor (older sync data): newer edit keeps the board, the other version becomes a copy
      if ((e.updated || 0) >= (server.updated || 0)) {
        copyAsNewBoard(server.state, conflictName(server.name));
        return pushOne(e, st, server.rev, depth + 1);
      }
      copyAsNewBoard(st, conflictName(e.name));
      saveLocalBoard(e.id, server.state, { name: server.name, updated: server.updated });
      syncedMeta(e.id, server.rev, server.state, server.name, server);
      if (isOpen(e.id)) applyToOpenBoard(server.state, server.name);
      toast(L('অন্য ডিভাইসের পরিবর্তনের সাথে মিলিয়ে নেওয়া হয়েছে, আপনার ভার্সনের কপি রাখা হয়েছে', 'Merged with changes from another device; your version was kept as a copy'));
    }
  }

  /* Open board: poll it often (every 5 s when other people can edit it) so changes show up quickly. */
  async function pollOpenBoard() {
    if (!user() || typeof BOARD_ID === 'undefined' || !BOARD_ID || inflight || document.visibilityState !== 'visible') return;
    const m = meta.boards[BOARD_ID];
    if (!m || !(m.rev > 0) || m.deleted) return;
    const every = isCollab(m) ? 5000 : 20000;
    if (Date.now() - lastOpenPoll < every) return;
    lastOpenPoll = Date.now();
    try {
      const r = await api('GET', `/api/boards/${encodeURIComponent(BOARD_ID)}?rev=${m.rev}`, undefined, { timeout: 15000 });
      if (r.unchanged) { if (r.role && r.role !== m.role) { m.role = r.role; saveMeta(); applyReadOnly(); } return; }
      if (m.dirty || inflight) { sync(); return; }
      saveLocalBoard(BOARD_ID, r.state, { name: r.name, updated: r.updated });
      syncedMeta(BOARD_ID, r.rev, r.state, r.name, r);
      saveMeta();
      applyToOpenBoard(r.state, r.name);
      applyReadOnly();
    } catch (e) {
      if (e.status === 404) sync();
      else if (e.status === 401) signedOut(L('সেশন শেষ, আবার সাইন ইন করুন', 'Session expired, please sign in again'));
    }
  }

  /* Replace the open board's content with a newer version, without a reload. */
  function applyToOpenBoard(st, name, merged) {
    const busy = pointerDown || Date.now() - lastLocalEdit < 2500 ||
      (document.activeElement && (document.activeElement.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) && !document.activeElement.closest('#lbacct,#lbpage,#lbshare'));
    if (busy) { pendingOpen = { st, name, merged }; setTimeout(flushPendingOpen, 2000); return; }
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
      if (typeof multi !== 'undefined') { multi = new Set([...multi].filter(i => state.cards.some(c => c.id === i))); selected = multi.size === 1 ? [...multi][0] : null; }
      render();
      const h = $('#bar h1');
      if (h && name !== undefined && document.activeElement !== h) { h.textContent = name || L('আমার বোর্ড', 'My board'); document.title = h.textContent; }
    } catch (e) { console.error('apply remote board failed', e); location.reload(); }
    if (!merged) toast(L('বোর্ড আপডেট হয়েছে', 'Board updated'));
  }
  /* a teammate saved the open board (realtime notice from live.js): fetch it now instead of waiting for the poll */
  function pullOpenNow() { lastOpenPoll = 0; if (inflight) { again = true; return; } pollOpenBoard(); }
  function flushPendingOpen() { if (pendingOpen) applyToOpenBoard(pendingOpen.st, pendingOpen.name, pendingOpen.merged); }

  /* ---------------- read-only (viewer) mode for the open board ---------------- */
  let roOn = false;
  function applyReadOnly() {
    const m = typeof BOARD_ID !== 'undefined' && BOARD_ID ? meta.boards[BOARD_ID] : null;
    const on = !!(user() && m && m.role === 'viewer');
    if (on === roOn) return;
    roOn = on;
    document.documentElement.toggleAttribute('data-lbro', on);
    const h = $('#bar h1'); if (h) h.contentEditable = on ? 'false' : 'plaintext-only';
    emit();
  }
  const RO_KEYS = new Set(['Escape', 'Shift', 'Control', 'Meta', 'Alt', '+', '=', '-', '_', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);
  window.addEventListener('keydown', e => {
    if (!roOn || (e.target && e.target.closest && e.target.closest('#lbacct,#lbpage,#lbshare,#srch,.sbox'))) return;
    const k = e.key, mod = e.metaKey || e.ctrlKey;
    if (RO_KEYS.has(k) || (mod && /^[ck]$/i.test(k)) || (e.shiftKey && k === '!')) return;
    e.stopImmediatePropagation(); e.preventDefault();
  }, true);
  ['paste', 'drop', 'cut'].forEach(t => window.addEventListener(t, e => {
    if (roOn && !(e.target && e.target.closest && e.target.closest('#lbacct,#lbpage,#lbshare'))) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true));

  /* ---------------- sign in / out ---------------- */
  async function signedIn(u, token) {
    if (token) tokenStore.set(token);
    meta.user = u;
    saveMeta();
    renderAccount();
    await sync();
    if (!BOARD_ID) renderMenu();
    openLinkedBoard();
  }

  async function signedOut(msg) {
    const u = meta.user;
    tokenStore.clear();
    meta.user = null; meta.teams = [];
    // boards that came from (or were uploaded to) this account leave the device with it
    if (u) for (const [id, m] of Object.entries(meta.boards)) {
      if (m.acct === u.id) { withApplying(() => { Store.board.remove(id); writeIdx(localIdx().filter(b => b.id !== id)); }); delete meta.boards[id]; }
    }
    saveMeta();
    setStatus('off');
    renderAccount();
    applyReadOnly();
    emit();
    if (msg) toast(msg);
    if (BOARD_ID && !entryOf(BOARD_ID)) goMenu();
    else if (!BOARD_ID) renderMenu();
  }

  async function logout() {
    const u = user(); if (!u) return;
    try { await sync(); } catch (_) {}
    const unsynced = Object.values(meta.boards).some(m => m.acct === u.id && m.dirty && canEdit(m.role));
    if (unsynced && !confirm(L('কিছু পরিবর্তন এখনও সিঙ্ক হয়নি। সাইন আউট করলে এই ডিভাইস থেকে সেগুলো হারিয়ে যাবে। তবুও সাইন আউট করবেন?',
      'Some changes haven’t synced yet. Signing out removes them from this device. Sign out anyway?'))) return false;
    try { await api('POST', '/api/auth/logout', {}); } catch (_) {}
    closeAccount();
    await signedOut(L('সাইন আউট হয়েছে', 'Signed out'));
    return true;
  }

  /* a link like https://site/#b=<id> to a board shared with us that isn't on this device yet */
  function openLinkedBoard() {
    const want = (location.hash.match(/^#b=([\w-]+)/) || [])[1];
    if (!want || (typeof BOARD_ID !== 'undefined' && BOARD_ID) || !user()) return;
    if (entryOf(want)) { location.reload(); return; }
    toast(L('এই বোর্ডটি খোলার অ্যাক্সেস আপনার নেই', 'You don’t have access to this board'));
    history.replaceState(null, '', location.pathname + location.search);
  }

  /* Desktop "Continue with Google": open the system browser, then poll until the Worker has our token. */
  let googlePoll = null;
  async function googleLogin() {
    if (!NATIVE) { location.href = '/api/auth/google/start?redirect=' + encodeURIComponent(location.pathname + location.search + location.hash); return; }
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const hsh = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))));
    NATIVE.openExternal(API + '/api/auth/google/start?desktop=' + hsh);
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

  /* ---------------- sign-in dialog ---------------- */
  const css = `
#lbacct-btn{display:inline-flex;align-items:center;gap:7px;height:30px;padding:0 12px 0 5px;border-radius:999px;font-size:12.5px;font-weight:600;cursor:pointer;
  border:1px solid rgba(255,255,255,.7);background:rgba(255,255,255,.45);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:#1f1e1d;text-decoration:none}
#lbacct-btn.out,#lbdl{padding-left:12px}
#lbdl{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;font-size:12.5px;font-weight:600;color:#1f1e1d;text-decoration:none;
  border:1px solid rgba(255,255,255,.7);background:rgba(255,255,255,.45);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
#lbdl svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#lbacct-btn .av{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:11px;color:#fff;background:linear-gradient(135deg,#5b9bea,#7c4dff);overflow:hidden;flex:none}
#lbacct-btn .av img{width:100%;height:100%;object-fit:cover}
.lbdot{width:7px;height:7px;border-radius:50%;background:#a3a199;flex:none}
.lbdot[data-s=ok]{background:#2f9e44}.lbdot[data-s=syncing]{background:#378add;animation:lbpulse 1s infinite}.lbdot[data-s=offline]{background:#f08c00}.lbdot[data-s=error]{background:#e5484d}
@keyframes lbpulse{50%{opacity:.35}}
html[data-noanim] .lbdot{animation:none}
html[data-menu][data-mtheme=dark] #lbacct-btn,html[data-menu][data-mtheme=dark] #lbdl{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);color:#e8e8ee}
#lbsync,#lbsharebtn{display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0;margin-right:6px;position:relative}
#lbsync{width:30px}
#lbsync svg,#lbsharebtn svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
#lbsync .lbdot{position:absolute;right:3px;bottom:4px;box-shadow:0 0 0 2px rgba(255,255,255,.9)}
#lbsharebtn{gap:6px;padding:0 11px;width:auto;font-size:12.5px;font-weight:600}
#lbro{display:none;align-items:center;gap:5px;height:24px;padding:0 10px;margin-right:8px;border-radius:999px;font-size:11.5px;font-weight:650;background:rgba(240,140,0,.16);color:#a35a00}
html[data-lbro] #lbro{display:inline-flex}
html[data-lbro] #tools,html[data-lbro] #undobtn,html[data-lbro] #redobtn,html[data-lbro] #snapbtn,html[data-lbro] #minallbtn,html[data-lbro] #empty{display:none!important}
html[data-lbro] #world .card,html[data-lbro] #world .plus,html[data-lbro] #links{pointer-events:none!important}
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
#lbacct .or{display:flex;align-items:center;gap:10px;margin:16px 0 4px;font-size:11.5px;color:#8a887f}
#lbacct .or::before,#lbacct .or::after{content:'';flex:1;height:1px;background:rgba(20,20,40,.12)}
#lbacct .lnk{background:none;border:0;padding:0;color:#378add;cursor:pointer;font:inherit;font-size:12.5px}
#lbacct .row{display:flex;justify-content:space-between;align-items:center;margin-top:12px;font-size:12.5px;color:#6b6962}
#lbacct .err{margin:12px 0 0;padding:9px 11px;border-radius:10px;background:rgba(229,72,77,.1);color:#b4262b;font-size:12.5px;display:none}
#lbacct .err.ok{background:rgba(47,158,68,.12);color:#24773a}
#lbacct .err.show{display:block}
#lbacct .spin{width:26px;height:26px;margin:18px auto 6px;border-radius:50%;border:3px solid rgba(55,138,221,.2);border-top-color:#378add;animation:lbspin .9s linear infinite}
@keyframes lbspin{to{transform:rotate(360deg)}}
html[data-mtheme=dark][data-menu] #lbacct .pn,html[data-dui] #lbacct .pn{color:#e8e8ee;border-color:rgba(255,255,255,.14);background:linear-gradient(150deg,rgba(40,41,52,.92),rgba(28,29,38,.88))}
html[data-mtheme=dark][data-menu] #lbacct input,html[data-dui] #lbacct input{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14)}
html[data-mtheme=dark][data-menu] #lbacct .sub,html[data-mtheme=dark][data-menu] #lbacct label,html[data-mtheme=dark][data-menu] #lbacct .row,
html[data-dui] #lbacct .sub,html[data-dui] #lbacct label,html[data-dui] #lbacct .row{color:#a9a9b6}
html[data-mtheme=dark][data-menu] #lbacct .btn,html[data-dui] #lbacct .btn{background:#f2f2f6;color:#15161c}
html[data-mtheme=dark][data-menu] #lbacct .btn.g,html[data-dui] #lbacct .btn.g,html[data-mtheme=dark][data-menu] #lbacct .btn.soft,html[data-dui] #lbacct .btn.soft{background:rgba(255,255,255,.08);color:#e8e8ee;border-color:rgba(255,255,255,.14)}
html[data-mtheme=dark][data-menu] #lbacct .x,html[data-dui] #lbacct .x{background:rgba(255,255,255,.1)}`;
  const GOOGLE_SVG = '<svg viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
  const CLOUD_SVG = '<svg viewBox="0 0 24 24"><path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z"/></svg>';
  const SHARE_SVG = '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M17 8v6M14 11h6"/></svg>';
  const DL_SVG = '<svg viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>';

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

    // menu page: Download + account pill next to the theme switch
    const top = $('.mtop');
    if (top) {
      const b = document.createElement('button'); b.id = 'lbacct-btn'; b.type = 'button'; b.setAttribute('data-nolang', '');
      b.onclick = () => openAccount();
      top.prepend(b);
      if (!NATIVE) {
        const d = document.createElement('a'); d.id = 'lbdl'; d.href = '/download'; d.setAttribute('data-nolang', '');
        top.prepend(d);
      }
    }
    // board page: read-only badge, Share button and cloud status in the top bar
    const setb = $('#setbtn');
    if (setb) {
      const ro = document.createElement('span'); ro.id = 'lbro'; ro.setAttribute('data-nolang', '');
      const sh = document.createElement('button'); sh.id = 'lbsharebtn'; sh.className = 'ibtn'; sh.type = 'button'; sh.setAttribute('data-nolang', '');
      sh.onclick = () => { if (!user()) return openAccount('signin'); if (window.LBCloudUI) LBCloudUI.share(BOARD_ID); };
      const b = document.createElement('button'); b.id = 'lbsync'; b.className = 'ibtn'; b.type = 'button';
      b.innerHTML = CLOUD_SVG + '<span class="lbdot"></span>';
      b.onclick = () => openAccount();
      setb.parentNode.insertBefore(ro, setb);
      setb.parentNode.insertBefore(sh, setb);
      setb.parentNode.insertBefore(b, setb);
    }
    document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
    document.addEventListener('pointerup', () => { pointerDown = false; }, true);
    new MutationObserver(() => { renderAccount(); emit(); if ($('#lbacct').classList.contains('show')) showView(view); })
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
      b.hidden = !config && !u && !NATIVE && location.protocol === 'file:';
      b.classList.toggle('out', !u);
      b.title = statusText();
      b.innerHTML = u ? `<span class="av">${avatarHtml(u)}</span><span>${esc((u.name || u.email).split(' ')[0])}</span><span class="lbdot" data-s="${status}"></span>`
        : `<span>${L('সাইন ইন', 'Sign in')}</span>`;
    }
    const d = $('#lbdl'); if (d) d.innerHTML = DL_SVG + `<span>${L('ডাউনলোড', 'Download')}</span>`;
    const s = $('#lbsync');
    if (s) { s.title = statusText(); s.setAttribute('aria-label', s.title); s.querySelector('.lbdot').dataset.s = u ? status : 'off'; }
    const sh = $('#lbsharebtn');
    if (sh) {
      const m = BOARD_ID && meta.boards[BOARD_ID];
      sh.innerHTML = SHARE_SVG + `<span>${L('শেয়ার', 'Share')}</span>`;
      sh.title = m && m.shared ? L(`${m.shared} জনের সাথে শেয়ার করা`, `Shared with ${m.shared}`) : L('শেয়ার করুন', 'Share');
    }
    const ro = $('#lbro'); if (ro) ro.textContent = L('শুধু দেখা যাবে', 'View only');
  }
  function setStatus(s, err) { status = s; lastError = err || ''; renderAccount(); emit(); }

  /* signed in -> the account page (cloud-ui.js); signed out -> the sign-in dialog */
  function openAccount(v) {
    if (user() && v !== 'signin' && window.LBCloudUI) { LBCloudUI.open(v); return; }
    const ov = $('#lbacct'); ov.classList.add('show');
    showView(v && v !== 'account' ? v : 'signin');
    if (!config) loadConfig().then(() => { if (ov.classList.contains('show') && !user()) showView(view); });
  }
  function closeAccount() { cancelGoogle(); $('#lbacct').classList.remove('show'); }

  function formError(msg, ok) { const e = $('#lbacct .err'); if (!e) return; e.textContent = msg || ''; e.classList.toggle('show', !!msg); e.classList.toggle('ok', !!ok); }

  function showView(v) {
    view = v;
    const pn = $('#lbacct .pn');
    const head = (t, s) => `<button class="x" type="button" aria-label="${L('বন্ধ', 'Close')}">×</button><img class="logo" src="build/icon.png" alt=""><h2>${t}</h2>${s ? `<p class="sub">${s}</p>` : ''}`;
    const offline = !config;
    if (v === 'waiting') {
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
        : L('সাইন ইন করলে আপনার বোর্ড ওয়েব আর ডেস্কটপ অ্যাপে সিঙ্ক হবে, আর অন্যদের সাথে শেয়ার করতে পারবেন।', 'Sign in to sync your boards between the web and the desktop app, and share them with others.');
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
    applyReadOnly();
    if (user()) setStatus('syncing');
    await loadConfig();
    if (!config) { if (user()) setStatus('offline'); return scheduleRetry(); }
    try {
      const r = await api('GET', '/api/auth/me');
      if (r.user) { meta.user = r.user; saveMeta(); renderAccount(); await sync(); openLinkedBoard(); }
      else if (user()) await signedOut(L('সেশন শেষ, আবার সাইন ইন করুন', 'Session expired, please sign in again'));
    } catch (e) { if (e.status === 0) setStatus('offline'); }
    if (/^#reset=/.test(location.hash)) openAccount('reset');
    if (/^#account/.test(location.hash) && user()) openAccount();
  }
  function scheduleRetry() { setTimeout(async () => { if (!config && await loadConfig()) { if (user()) sync(); } else if (!config) scheduleRetry(); }, 30000); }

  setInterval(() => { if (user() && document.visibilityState === 'visible') sync(); }, PULL_EVERY);
  setInterval(pollOpenBoard, 2500);
  window.addEventListener('focus', () => { if (user()) schedulePush(500); });
  window.addEventListener('online', () => { if (!config) loadConfig().then(() => user() && sync()); else if (user()) sync(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && user() && Object.values(meta.boards).some(m => m.dirty)) sync(); });

  /* public surface for index.html hooks and cloud-ui.js */
  window.LBCloud = {
    onBoardSaved, onBoardRemoved, onIndexWritten, sync, openAccount, closeAccount, newBoardId, logout,
    user, status: () => status, statusText, api, meta: () => meta, entryOf, isOpen,
    canEdit, canManage, L, esc, avatarHtml, config: () => config, native: NATIVE, apiBase: API,
    setUser(u) { meta.user = u; saveMeta(); renderAccount(); emit(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /* create a board inside a team (or personal when teamId is null) and open it */
    async createBoard(teamId, name) {
      const id = newBoardId(), t = Date.now(), team = teamId && (meta.teams || []).find(x => x.id === teamId);
      const st = { cards: [], links: [], view: { x: 0, y: 0, k: 1 } };
      saveLocalBoard(id, st, { name: name || L('নতুন বোর্ড', 'New board'), created: t, updated: t });
      meta.boards[id] = { rev: 0, acct: user().id, dirty: true, name: name || '', sig: '', team: teamId || undefined,
        role: teamId ? (team && (team.role === 'owner' || team.role === 'admin') ? 'admin' : 'editor') : 'owner',
        space: teamId ? { type: 'team', id: teamId, name: team ? team.name : '' } : { type: 'user', id: user().id } };
      saveMeta();
      await sync();
      return id;
    },
    removeLocal(id) { removeLocalBoard(id); saveMeta(); },
    pullOpenNow, setLive(on) { liveOn = !!on; }, token: () => tokenStore.get()
  };
  boot();
})();
