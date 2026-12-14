/* Backend layer: Supabase (auth + one private data row per user) or a local demo backend. */
'use strict';

const Backend = (() => {
  const cfg = window.LIFTLOG_CONFIG || {};
  const URL_ = (cfg.supabaseUrl || '').replace(/\/+$/, '');
  const KEY = cfg.supabaseAnonKey || '';
  const remote = !!(URL_ && KEY);
  const SESSION_KEY = 'liftlog:session';

  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { session = null; }
  if (session && remote === (session.access_token === 'demo')) session = null; // a demo sign-in is not a cloud sign-in (and vice versa)
  function setSession(s) {
    session = s;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY);
  }
  const user = () => (session ? session.user : null);

  class ApiError extends Error {}
  function errMsg(body, fallback) {
    return (body && (body.msg || body.error_description || body.message || body.error)) || fallback;
  }

  // ------------------------------------------------------------------ Supabase
  async function sb(path, { method = 'GET', body, auth = true, headers = {}, keepalive = false } = {}, retried = false) {
    if (auth) await ensureFresh();
    const h = { apikey: KEY, 'Content-Type': 'application/json', ...headers };
    h.Authorization = `Bearer ${auth && session ? session.access_token : KEY}`;
    const payload = body ? JSON.stringify(body) : undefined;
    keepalive = keepalive && (!payload || payload.length < 60000); // browsers cap keepalive bodies at 64 KB
    let res;
    try {
      res = await fetch(URL_ + path, { method, headers: h, body: payload, keepalive });
    } catch (e) { throw new ApiError('offline'); }
    if (res.status === 401 && auth && !retried && session) {
      await refresh();
      return sb(path, { method, body, auth, headers, keepalive }, true);
    }
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
    if (!res.ok) throw new ApiError(errMsg(json, `Request failed (${res.status})`));
    return json;
  }
  function fromTokenResponse(t) {
    return {
      access_token: t.access_token, refresh_token: t.refresh_token,
      expires_at: t.expires_at || Math.floor(Date.now() / 1000) + (t.expires_in || 3600),
      user: { id: t.user.id, email: t.user.email, name: (t.user.user_metadata || {}).name || '' },
    };
  }
  async function refresh() {
    if (!session) throw new ApiError('Not signed in');
    try {
      const t = await sb('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: session.refresh_token } });
      setSession(fromTokenResponse(t));
    } catch (e) {
      if (e.message !== 'offline') { setSession(null); throw new ApiError('Session expired, please sign in again'); }
      throw e;
    }
  }
  async function ensureFresh() {
    if (session && session.expires_at - 60 < Date.now() / 1000) await refresh();
  }

  const supa = {
    async signUp(email, password, name) {
      const t = await sb(`/auth/v1/signup?redirect_to=${encodeURIComponent(location.origin + location.pathname)}`, {
        method: 'POST', auth: false, body: { email, password, data: { name } },
      });
      if (t && t.access_token) { setSession(fromTokenResponse(t)); return { signedIn: true }; }
      return { signedIn: false, needsConfirm: true };
    },
    async signIn(email, password) {
      const t = await sb('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email, password } });
      setSession(fromTokenResponse(t));
    },
    async signOut() {
      try { await sb('/auth/v1/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
      setSession(null);
    },
    async resetPassword(email) {
      await sb(`/auth/v1/recover?redirect_to=${encodeURIComponent(location.origin + location.pathname)}`, { method: 'POST', auth: false, body: { email } });
    },
    async updatePassword(password) { await sb('/auth/v1/user', { method: 'PUT', body: { password } }); },
    // Handle links from emails (confirm sign-up / reset password): #access_token=...&type=...
    async consumeUrlTokens() {
      const h = new URLSearchParams(location.hash.replace(/^#/, ''));
      if (!h.get('access_token')) {
        if (h.get('error_description')) { history.replaceState(null, '', location.pathname); return { error: h.get('error_description') }; }
        return null;
      }
      const tmp = { access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_at: Math.floor(Date.now() / 1000) + (+h.get('expires_in') || 3600), user: null };
      session = tmp;
      const u = await sb('/auth/v1/user', { auth: false, headers: { Authorization: `Bearer ${tmp.access_token}` } });
      tmp.user = { id: u.id, email: u.email, name: (u.user_metadata || {}).name || '' };
      setSession(tmp);
      history.replaceState(null, '', location.pathname);
      return { type: h.get('type') };
    },
    async loadData() {
      const me = user().id;
      const [urows, prows, lrows] = await Promise.all([
        sb(`/rest/v1/user_data?select=data,updated_at&user_id=eq.${me}`),
        sb(`/rest/v1/programs?select=id,data,updated_at&owner_id=eq.${me}`),
        sb(`/rest/v1/program_logs?select=program_id,data,updated_at&user_id=eq.${me}`),
      ]);
      if (!urows.length && !prows.length) { writeSnap({}); return null; }
      const { programOrder = [], logs: looseLogs = {}, done: looseDone = {}, ...rest } = (urows[0] && urows[0].data) || {};
      const pos = id => { const i = programOrder.indexOf(id); return i < 0 ? 1e9 : i; };
      const programs = prows.map(r => r.data).sort((a, b) => pos(a.id) - pos(b.id));
      const { weekNotes: looseNotes = {}, skipped: looseSkips = {}, ...rest2 } = rest;
      const state = { ...rest2, programs, logs: { ...looseLogs }, done: { ...looseDone }, weekNotes: { ...looseNotes }, skipped: { ...looseSkips } };
      for (const r of lrows) { Object.assign(state.logs, r.data.logs || {}); Object.assign(state.done, r.data.done || {}); Object.assign(state.weekNotes, r.data.weekNotes || {}); Object.assign(state.skipped, r.data.skipped || {}); }
      const times = [...urows, ...prows, ...lrows].map(r => new Date(r.updated_at).toISOString()).sort();
      writeSnap(hashes(await splitState(state)));
      return { data: state, updatedAt: times[times.length - 1] || null };
    },
    // Sends only the rows that changed since the last successful sync (usually one program's logs).
    saveData(state, updatedAt, keepalive) {
      const run = async () => {
        const me = user().id, docs = await splitState(state), now = hashes(docs), prev = readSnap();
        const changed = k => prev[k] !== now[k];
        const up = { method: 'POST', keepalive, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } };
        const progRows = docs.programs.filter(d => changed('p:' + d.id))
          .map(d => ({ id: d.id, owner_id: me, data: d.data, updated_at: updatedAt }));
        const logRows = docs.logs.filter(d => changed('l:' + d.id))
          .map(d => ({ user_id: me, program_id: d.id, data: d.data, updated_at: updatedAt }));
        const gone = Object.keys(prev).filter(k => k.startsWith('p:') && !(k in now)).map(k => k.slice(2));
        if (progRows.length) await sb('/rest/v1/programs?on_conflict=id', { ...up, body: progRows }); // before logs (foreign key)
        const tasks = [];
        if (changed('u')) tasks.push(sb('/rest/v1/user_data?on_conflict=user_id', { ...up, body: { user_id: me, data: docs.u, updated_at: updatedAt } }));
        if (logRows.length) tasks.push(sb('/rest/v1/program_logs?on_conflict=user_id,program_id', { ...up, body: logRows }));
        if (gone.length) tasks.push(sb(`/rest/v1/programs?owner_id=eq.${me}&id=in.(${gone.join(',')})`, { method: 'DELETE', keepalive })); // logs cascade
        await Promise.all(tasks);
        writeSnap(now);
      };
      return (saveChain = saveChain.then(run, run));
    },
    // ---------------------------------------------------------------- trainers & clients
    // A coach_links row joins a trainer and a client. Either side creates an invite (its own id set,
    // the other side empty); whoever opens the link and accepts fills the empty side.
    async myProfile() {
      const r = await sb(`/rest/v1/profiles?select=id,display_name,is_trainer&id=eq.${user().id}`);
      return r[0] || { id: user().id, display_name: '', is_trainer: false };
    },
    async updateMyProfile(fields) {
      await sb(`/rest/v1/profiles?id=eq.${user().id}`, { method: 'PATCH', body: fields, headers: { Prefer: 'return=minimal' } });
    },
    async coachLinks() {  // every link I'm part of (pending ones I created, active and ended), with the other person's name
      const me = user().id;
      const links = await sb('/rest/v1/coach_links?select=*&status=neq.ended&order=created_at.desc');  // * : newer columns appear once their migration runs
      const others = [...new Set(links.map(l => l.trainer_id === me ? l.client_id : l.trainer_id).filter(Boolean))];
      const names = others.length ? await sb(`/rest/v1/profiles?select=id,display_name&id=in.(${others.join(',')})`) : [];
      const nameOf = id => (names.find(n => n.id === id) || {}).display_name || '';
      return links.map(l => {
        const role = l.trainer_id === me ? 'trainer' : 'client', other = role === 'trainer' ? l.client_id : l.trainer_id;
        return { ...l, role, other, otherName: nameOf(other) };
      });
    },
    async createInvite(as) {  // as = 'trainer' (inviting a client) or 'client' (inviting my trainer)
      const me = user().id;
      const r = await sb('/rest/v1/coach_links?select=id,invite_code', { method: 'POST', headers: { Prefer: 'return=representation' },
        body: as === 'trainer' ? { trainer_id: me, created_by: me } : { client_id: me, created_by: me } });
      return r[0];
    },
    async cancelInvite(id) { await sb(`/rest/v1/coach_links?id=eq.${id}`, { method: 'DELETE' }); },
    async inviteInfo(code) { const r = await sb('/rest/v1/rpc/invite_info', { method: 'POST', body: { code } }); return r[0] || null; },
    async acceptInvite(code) { return sb('/rest/v1/rpc/accept_coach_invite', { method: 'POST', body: { code } }); },
    async pastLinks() {  // links that ended (names come from the app's own address book: profiles stay private after a link ends)
      const me = user().id;
      const [links, names] = await Promise.all([sb('/rest/v1/coach_links?select=*&status=eq.ended&order=ended_at.desc'),
        sb('/rest/v1/rpc/linked_names', { method: 'POST', body: {} }).catch(() => [])]);  // [] until migration 005 runs
      const nameOf = id => ((names || []).find(n => n.id === id) || {}).display_name || '';
      return links.filter(l => l.client_id).map(l => { const role = l.trainer_id === me ? 'trainer' : 'client', other = role === 'trainer' ? l.client_id : l.trainer_id; return { ...l, role, other, otherName: nameOf(other) }; });
    },
    async endLink(link) { await sb('/rest/v1/rpc/end_coach_link', { method: 'POST', body: { link } }); },
    async setSharing(link, share) { await sb('/rest/v1/rpc/set_link_sharing', { method: 'POST', body: { link, share } }); },
    // A client's training, read-only (the database only allows this while the link is active).
    // Their personal profile/bodyweight only comes back if they chose to share it.
    async loadClient(uid) {
      const [urows, prows, lrows, current] = await Promise.all([
        sb(`/rest/v1/user_data?select=data,updated_at&user_id=eq.${uid}`),
        sb(`/rest/v1/programs?select=id,data,updated_at&owner_id=eq.${uid}`),
        sb(`/rest/v1/program_logs?select=program_id,data,updated_at&user_id=eq.${uid}`),
        // which program they're on (migration 002); without it, the app falls back to the latest trained
        sb('/rest/v1/rpc/client_current_program', { method: 'POST', body: { athlete: uid } }).catch(() => null),
      ]);
      const shared = !!urows.length;
      const { programOrder = [], logs: looseLogs = {}, done: looseDone = {}, ...rest } = (urows[0] && urows[0].data) || {};
      const pos = id => { const i = programOrder.indexOf(id); return i < 0 ? 1e9 : i; };
      const programs = prows.map(r => r.data).sort((a, b) => pos(a.id) - pos(b.id));
      const state = { ...(shared ? rest : {}), programs, logs: { ...looseLogs }, done: { ...looseDone }, weekNotes: {}, skipped: {} };
      // rows: { source: 'self' | <my id> | 'legacy', program, set_at } (older function versions: no source / plain text)
      const rows = Array.isArray(current) ? current : typeof current === 'string' ? [{ program: current }] : [];
      const settings = state.settings = { ...(state.settings || {}) };
      for (const r of rows) {
        if (!r || !r.program) continue;
        if (!r.source || r.source === 'legacy') { settings.currentProgram = r.program; settings.currentSetAt = r.set_at || ''; }
        else (settings.currentBySource = { ...(settings.currentBySource || {}) })[r.source] = { pid: r.program, at: r.set_at || '' };
      }
      for (const r of lrows) { Object.assign(state.logs, r.data.logs || {}); Object.assign(state.done, r.data.done || {}); Object.assign(state.weekNotes, r.data.weekNotes || {}); Object.assign(state.skipped, r.data.skipped || {}); }
      const times = [...urows, ...prows, ...lrows].map(r => r.updated_at).sort();
      return { state, shared, updatedAt: times[times.length - 1] || null };
    },
    // Trainer writes a program straight into a client's account (the database allows it only while the
    // link is active, and only for programs the trainer wrote). Same row id the client's app uses.
    async saveClientProgram(uid, prog) {
      const id = await programUuid(prog.id, uid);
      await sb('/rest/v1/programs?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: { id, owner_id: uid, data: prog, updated_at: new Date().toISOString() } });
    },
    async getClientProgram(uid, pid) {  // the client's current copy of one program (null if they deleted it)
      const r = await sb(`/rest/v1/programs?select=data&id=eq.${await programUuid(pid, uid)}`);
      return r[0] ? r[0].data : null;
    },
    async setClientCurrent(uid, program) {
      await sb('/rest/v1/rpc/set_client_current_program', { method: 'POST', body: { athlete: uid, program } });
    },
    async deleteData() {
      const me = user().id;
      await sb(`/rest/v1/programs?owner_id=eq.${me}`, { method: 'DELETE' });
      await sb(`/rest/v1/user_data?user_id=eq.${me}`, { method: 'DELETE' });
      writeSnap({});
    },
  };

  // ------------------------------------------------------------------ Cloud storage layout
  // The app works on one state object; in the cloud it is split into rows:
  //   user_data     profile, bodyweight, settings (+ program order, + any logs not tied to a program)
  //   programs      one row per program definition
  //   program_logs  one row per program: that program's logged sets and completed workouts
  // A local snapshot of row fingerprints tells saveData which rows actually changed.
  let saveChain = Promise.resolve();
  const snapKey = () => 'liftlog:synced:' + user().id;
  function readSnap() { try { return JSON.parse(localStorage.getItem(snapKey()) || '{}'); } catch (e) { return {}; } }
  function writeSnap(s) { try { localStorage.setItem(snapKey(), JSON.stringify(s)); } catch (e) { /* storage full: next save resends */ } }
  function fingerprint(str) { // FNV-1a + length
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + '.' + str.length;
  }
  const uuidMemo = {};
  async function programUuid(pid, uid) { // stable per user + program, so edits and re-saves always hit the same row
    const k = (uid || user().id) + ':' + pid;
    if (!uuidMemo[k]) {
      const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('liftlog-program:' + k)));
      b[6] = (b[6] & 0x0f) | 0x50; b[8] = (b[8] & 0x3f) | 0x80;
      const x = [...b.slice(0, 16)].map(n => n.toString(16).padStart(2, '0')).join('');
      uuidMemo[k] = `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
    }
    return uuidMemo[k];
  }
  async function splitState(state) {
    const { programs = [], logs = {}, done = {}, weekNotes = {}, skipped = {}, updatedAt, ...rest } = state;
    const pids = new Set(programs.map(p => p.id));
    const per = {}, loose = { logs: {}, done: {} };
    const box = pid => (pids.has(pid) ? (per[pid] = per[pid] || { logs: {}, done: {} }) : loose);
    for (const k in logs) box(k.split('|')[0]).logs[k] = logs[k];
    for (const k in done) box(k.split('|')[0]).done[k] = done[k];
    for (const k in weekNotes) { const b = box(k.split('|')[0]); (b.weekNotes = b.weekNotes || {})[k] = weekNotes[k]; }  // why a week's workouts were missed
    for (const k in skipped) { const b = box(k.split('|')[0]); (b.skipped = b.skipped || {})[k] = skipped[k]; }  // skipped workouts and why
    const out = { u: { ...rest, programOrder: programs.map(p => p.id), logs: loose.logs, done: loose.done, ...(loose.weekNotes ? { weekNotes: loose.weekNotes } : {}), ...(loose.skipped ? { skipped: loose.skipped } : {}) }, programs: [], logs: [] };
    for (const p of programs) {
      const id = await programUuid(p.id);
      out.programs.push({ id, data: p });
      out.logs.push({ id, data: per[p.id] || { logs: {}, done: {} } });
    }
    return out;
  }
  function hashes(docs) {
    const h = { u: fingerprint(JSON.stringify(docs.u)) };
    for (const d of docs.programs) h['p:' + d.id] = fingerprint(JSON.stringify(d.data));
    for (const d of docs.logs) h['l:' + d.id] = fingerprint(JSON.stringify(d.data));
    return h;
  }

  // ------------------------------------------------------------------ Demo (this browser only)
  const ACC = 'liftlog:demo-accounts';
  const accounts = () => { try { return JSON.parse(localStorage.getItem(ACC) || '{}'); } catch (e) { return {}; } };
  async function hash(pw, salt) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pw));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const rid = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
  const demo = {
    async signUp(email, password, name) {
      const a = accounts(); email = email.toLowerCase();
      if (a[email]) throw new ApiError('An account with this email already exists');
      const salt = rid();
      a[email] = { id: rid(), salt, hash: await hash(password, salt), name };
      localStorage.setItem(ACC, JSON.stringify(a));
      setSession({ access_token: 'demo', refresh_token: 'demo', expires_at: 9e12, user: { id: a[email].id, email, name } });
      return { signedIn: true };
    },
    async signIn(email, password) {
      const a = accounts()[email.toLowerCase()];
      if (!a || (await hash(password, a.salt)) !== a.hash) throw new ApiError('Invalid email or password');
      setSession({ access_token: 'demo', refresh_token: 'demo', expires_at: 9e12, user: { id: a.id, email: email.toLowerCase(), name: a.name } });
    },
    async signOut() { setSession(null); },
    async resetPassword() { throw new ApiError('Password reset by email needs the cloud setup (demo mode).'); },
    async updatePassword(password) {
      const a = accounts(), e = user().email;
      a[e].salt = rid(); a[e].hash = await hash(password, a[e].salt);
      localStorage.setItem(ACC, JSON.stringify(a));
    },
    async consumeUrlTokens() { return null; },
    async loadData() {
      const raw = localStorage.getItem('liftlog:demo-data:' + user().id);
      return raw ? JSON.parse(raw) : null;
    },
    async saveData(data, updatedAt) {
      localStorage.setItem('liftlog:demo-data:' + user().id, JSON.stringify({ data, updatedAt }));
    },
    async deleteData() { localStorage.removeItem('liftlog:demo-data:' + user().id); },
  };
  // trainer features need the cloud (two people, two accounts)
  const needsCloud = async () => { throw new ApiError('Trainer features need cloud sync (not available in demo mode).'); };
  for (const k of ['updateMyProfile', 'coachLinks', 'pastLinks', 'createInvite', 'cancelInvite', 'inviteInfo', 'acceptInvite', 'endLink', 'setSharing', 'loadClient', 'saveClientProgram', 'setClientCurrent', 'getClientProgram']) demo[k] = needsCloud;
  demo.myProfile = async () => ({ id: user().id, display_name: user().name || '', is_trainer: false });

  return { remote, user, ApiError, ...(remote ? supa : demo) };
})();
