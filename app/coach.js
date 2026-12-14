// =====================================================================================
// Trainers & clients
//   Phase 1: a trainer follows a client's progress (read-only).
//   Phase 2: a trainer assigns programs to a client (build, import a file, or copy one of theirs) and
//   edits the ones they assigned. The client can still change them, and keeps them if they unlink.
//   Client side (Account): invite my trainer, see who coaches me, share profile on/off, remove.
//   Trainer side: "I'm a trainer" switch, Clients tab (#/clients), one client (#/client/<id>).
//   Invite links (#/invite/<code>) work from either side; whoever accepts fills the empty side.
// The database enforces every rule (see supabase/migrations/001_trainer_phase1.sql); this file is UI.
// Loaded before app.js; only defines functions, runs on user actions and routes.
// =====================================================================================
const Coach = { me: null, links: null, clients: {}, };
const INVITE_KEY = 'liftlog:pending-invite';

// ---------- small helpers
const inviteUrl = code => `${location.origin}${location.pathname}#/invite/${encodeURIComponent(code)}`;
const firstName = n => (n || '').trim().split(/\s+/)[0] || '';
const initialsOf = n => (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('') || '?';
const daysAgo = iso => { if (!iso) return null; const d = Math.floor((Date.now() - new Date(iso + (iso.length === 10 ? 'T12:00:00' : '')).getTime()) / 864e5); return d < 0 ? 0 : d; };
const agoText = iso => { const d = daysAgo(iso); return d == null ? 'never' : d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
const coachErr = e => toast(e.message === 'offline' ? 'No connection. Try again when you are online.' : e.message);

// Render with someone else's training in place of yours (read-only): every helper in the app
// reads the global S, so swap it for the duration of a synchronous render.
let VIEWING = false;
function withState(state, fn) {
  const keep = S; S = normalize(state); VIEWING = true;
  try { return fn(); } finally { S = keep; VIEWING = false; }
}

// ---------- who am I (trainer flag + the name others see)
async function coachRefreshMe() {
  if (!Backend.remote) { Coach.me = { is_trainer: false }; return Coach.me; }
  try {
    Coach.me = await Backend.myProfile();
    const name = (S.profile.name || '').trim();
    if (name && name !== Coach.me.display_name) { await Backend.updateMyProfile({ display_name: name }); Coach.me.display_name = name; }
  } catch (e) { Coach.me = Coach.me || { is_trainer: false }; }
  document.body.classList.toggle('is-trainer', !!Coach.me.is_trainer);
  if (Coach.me.is_trainer && Backend.remote) setTimeout(coachBackgroundCheck, 1500);
  return Coach.me;
}
async function coachLoadLinks() {
  Coach.links = Backend.remote ? await Backend.coachLinks() : [];
  Coach.past = Backend.remote ? await Backend.pastLinks().catch(() => []) : [];
  rememberPeople([...Coach.links, ...Coach.past]);
  return Coach.links;
}
// History: names of people I've worked with, kept in my own data (their profile is private once a link ends)
function rememberPeople(links) {
  if (typeof VIEWING !== 'undefined' && VIEWING) return;
  const book = S.settings.people = S.settings.people || {}; let changed = false;
  for (const l of links) if (l.status !== 'pending' && l.other && l.otherName && book[l.other] !== l.otherName) { book[l.other] = l.otherName; changed = true; }
  if (changed) save();
}
const personName = uid => (S.settings.people || {})[uid] || '';
const longDate = t => { try { return t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; } catch (e) { return ''; } };
const monthYear = t => { try { return new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }); } catch (e) { return ''; } };
// past links grouped per person (skipping anyone I'm linked with again now)
function pastPeople(role) {
  const now = new Set((Coach.links || []).filter(l => l.role === role && l.status !== 'ended').map(l => l.other));
  const by = {};
  for (const l of Coach.past || []) {
    if (l.role !== role || now.has(l.other)) continue;
    (by[l.other] = by[l.other] || { uid: l.other, name: l.otherName || personName(l.other), periods: [] }).periods.push({ from: l.accepted_at || l.created_at, to: l.ended_at });
  }
  return Object.values(by).sort((a, b) => String(b.periods[0].to).localeCompare(String(a.periods[0].to)));
}
const periodText = ps => ps.map(x => `${monthYear(x.from)} – ${monthYear(x.to)}`).join(', ');
// Trainer's program library: a copy of every program they write for a client (programs only, never the client's workouts)
function libSave(p, t) {
  S.library = (S.library || []).filter(x => !(x.id === p.id && x.lib && x.lib.uid === t.uid));
  const c = JSON.parse(JSON.stringify(p)); delete c.removedByTrainer;
  c.lib = { uid: t.uid, name: t.name || personName(t.uid) || '', at: new Date().toISOString() };
  S.library.unshift(c); save();
}

// ---------- invites
async function shareInvite(code, as) {
  const url = inviteUrl(code);
  const who = S.profile.name ? firstName(S.profile.name) : 'I';
  const text = as === 'client'
    ? `${who === 'I' ? 'I' : who} would like you to be my trainer on Lift Log, so you can follow my workouts and progress. Open this link to accept: ${url}`
    : `Join me on Lift Log so I can follow your training. Open this link to accept: ${url}`;
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Invite link copied. Paste it into a message'); }
  catch (e) {  // no clipboard access: show the link to copy by hand
    sheet(`<h2 style="margin-bottom:6px">Invite link</h2><div class="muted small" style="margin-bottom:10px">Copy it and send it in a message.</div>
      <input readonly value="${esc(url)}" onfocus="this.select()" style="margin-bottom:12px"><button class="btn" data-close>Done</button>`);
  }
}
async function newInvite(as) {
  try {
    const inv = await Backend.createInvite(as);
    await coachLoadLinks();
    if (location.hash.startsWith('#/account')) coachFillAccount(); else if (location.hash.startsWith('#/clients')) renderClients();
    shareInvite(inv.invite_code, as);
  } catch (e) { coachErr(e); }
}
function enterInviteCode() {
  sheet(`<h2 style="margin-bottom:4px">Have an invite?</h2>
    <div class="muted small" style="margin-bottom:14px">Paste the link or the code you were sent.</div>
    <form><label class="field"><span>Invite link or code</span><input name="code" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <button class="btn" type="submit">Continue</button></form>`, f => {
    const m = String(f.code).trim().match(/invite\/([A-Za-z0-9]+)/) || String(f.code).trim().match(/^([A-Za-z0-9]{6,})$/);
    if (!m) { toast('That does not look like an invite link or code'); return false; }
    location.hash = '#/invite/' + m[1];
  });
}

// ---------- #/invite/<code>
async function renderInvite(code) {
  setTab(''); setTitle('Invite', '#/');
  localStorage.removeItem(INVITE_KEY);
  view.innerHTML = '<div class="empty"><div class="spinner" role="status" aria-label="Loading"></div>Checking the invite…</div>';
  if (!Backend.remote) { view.innerHTML = '<div class="card empty">Trainer invites need cloud sync (not available in demo mode).</div>'; return; }
  let info;
  try { info = await Backend.inviteInfo(code); } catch (e) { view.innerHTML = `<div class="card empty">${esc(e.message === 'offline' ? 'No connection. Try again when you are online.' : e.message)}</div>`; return; }
  if (!info) { view.innerHTML = '<div class="card empty"><h3 style="color:var(--text)">Invite not found</h3><p>Check the link, or ask for a new one.</p></div>'; return; }
  if (info.status !== 'pending') { view.innerHTML = '<div class="card empty"><h3 style="color:var(--text)">This invite was already used</h3><p>Ask for a new link if you still need to connect.</p></div>'; return; }
  const fromTrainer = info.from_role === 'trainer', name = esc(info.from_name);
  view.innerHTML = `<div class="card" style="margin-top:8px">
      <div class="row" style="gap:14px;margin-bottom:12px"><div class="avatar" style="width:52px;height:52px;font-size:20px">${esc(initialsOf(info.from_name))}</div>
        <div class="grow"><h2>${name}</h2><div class="muted small">${fromTrainer ? 'Trainer' : 'Wants you as their trainer'}</div></div></div>
      <p>${fromTrainer
        ? `<b>${name}</b> invited you to train with them on Lift Log.`
        : `<b>${name}</b> would like you to be their trainer on Lift Log.`}</p>
      <div class="muted small" style="margin:10px 0 16px">${fromTrainer
        ? `If you accept, ${name} can see your programs, logged workouts and progress (read-only). Your personal profile and bodyweight stay private unless you choose to share them. You can remove them any time in Account.`
        : `If you accept, you become ${name}’s trainer: you can follow their programs, logged workouts and progress (read-only). They can remove you any time.`}</div>
      <div class="stack"><button class="btn" data-cact="accept-invite" data-code="${esc(code)}" data-from="${fromTrainer ? 'trainer' : 'client'}">Accept</button>
        <button class="btn secondary" data-cact="decline-invite">Not now</button></div>
    </div>`;
}
async function acceptInvite(code, from) {
  try {
    await Backend.acceptInvite(code);
    await Promise.all([coachRefreshMe(), coachLoadLinks()]);
    toast(from === 'client' ? 'Connected. They are now in your Clients' : 'Connected with your trainer');
    location.hash = from === 'client' ? '#/clients' : '#/account';
  } catch (e) { coachErr(e); }
}

// ---------- Account: "Trainer" section (client side) + trainer switch
function coachAccountSection() {
  return `<div class="section"><span class="eyebrow">Trainer</span></div><div class="card flush" id="coachBox">
    ${Backend.remote ? '<div class="muted small" style="padding:14px 0">Loading…</div>' : '<div class="muted small" style="padding:14px 0">Linking with a trainer needs cloud sync (not available in demo mode).</div>'}</div>`;
}
async function coachFillAccount() {
  const box = document.getElementById('coachBox');
  if (!box || !Backend.remote) return;
  try { if (!Coach.links) await coachLoadLinks(); if (!Coach.me) await coachRefreshMe(); }
  catch (e) { box.innerHTML = '<div class="muted small" style="padding:14px 0">Could not load your trainer (offline?).</div>'; return; }
  if (!document.getElementById('coachBox')) return;
  const name = (S.profile.name || '').trim();  // keep the name others see in step with the profile
  if (name && Coach.me && Coach.me.display_name !== name) { Coach.me.display_name = name; Backend.updateMyProfile({ display_name: name }).catch(() => {}); }
  const mine = Coach.links.filter(l => l.role === 'client');
  const active = mine.filter(l => l.status === 'active'), pending = mine.filter(l => l.status === 'pending');
  box.innerHTML = `
    ${active.map(l => `<div class="list-item" style="flex-wrap:wrap">
        <div class="avatar" style="width:40px;height:40px;font-size:15px">${esc(initialsOf(l.otherName))}</div>
        <div class="grow"><div style="font-weight:600">${esc(l.otherName || 'Your trainer')}</div>
          <div class="muted small">Your trainer · since ${esc(longDate(l.accepted_at))} · sees your programs and workouts</div></div>
        <button class="chip" data-cact="end-link" data-id="${esc(l.id)}" data-name="${esc(l.otherName)}">Remove</button>
        <label class="share-row"><input type="checkbox" class="switch-input" data-cact="share" data-id="${esc(l.id)}" ${l.share_profile ? 'checked' : ''}>
          <span class="switch" aria-hidden="true"></span><span class="grow small">Also share my profile and bodyweight</span></label>
      </div>`).join('')}
    ${pending.map(l => `<div class="list-item">
        <div class="icon-tile">${icon('share', 18)}</div>
        <div class="grow"><div style="font-weight:600">Invite for your trainer</div><div class="muted small">Waiting for them to open the link</div></div>
        <button class="chip" data-cact="share-invite" data-code="${esc(l.invite_code)}" data-as="client">Send again</button>
        <button class="icon-btn del-btn" data-cact="cancel-invite" data-id="${esc(l.id)}" aria-label="Cancel invite">${icon('x', 18)}</button></div>`).join('')}
    ${!active.length && !pending.length ? '<div class="muted small" style="padding:14px 0 4px">Invite your trainer so they can follow your workouts and progress. They only see your training, and you can remove them any time.</div>' : ''}
    ${pastPeople('client').map(x => { const n = S.programs.filter(p => p.from && p.from.id === x.uid).length;
      return `<div class="list-item past-item"><div class="avatar" style="width:40px;height:40px;font-size:14px">${esc(initialsOf(x.name || '?'))}</div>
        <div class="grow"><div style="font-weight:600">${esc(x.name || 'A past trainer')} <span class="pill neutral">Past trainer</span></div>
          <div class="muted small">${esc(periodText(x.periods))} · ${n ? `${n} program${n === 1 ? '' : 's'} from them, still yours` : 'no programs from them'}</div></div>
        <button class="chip" data-cact="invite" data-as="client">Invite again</button></div>`; }).join('')}
    <div class="row" style="gap:8px;padding:12px 0;flex-wrap:wrap">
      <button class="chip on" data-cact="invite" data-as="client">${icon('plus', 16)}Invite my trainer</button>
      <button class="chip" data-cact="enter-code">I have an invite</button></div>
    <label class="list-item share-row" style="border-top:1px solid var(--border)">
      <div class="grow"><div style="font-weight:600">I’m a trainer</div><div class="muted small">Adds a Clients tab to follow the people you coach</div></div>
      <input type="checkbox" class="switch-input" data-cact="trainer-mode" ${Coach.me && Coach.me.is_trainer ? 'checked' : ''}><span class="switch" aria-hidden="true"></span></label>
    ${Coach.me && Coach.me.is_trainer ? `<div class="row" style="gap:8px;padding:4px 0 14px;flex-wrap:wrap">
      <button class="chip on" data-cact="invite" data-as="trainer">${icon('plus', 16)}Invite a client</button>
      <a class="chip" href="#/clients">Open my clients</a></div>` : ''}`;
}

// ---------- a client's numbers at a glance
function clientGlance(state) {
  return withState(state, () => {
    const dates = Object.values(S.done).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)).sort();
    const last = dates[dates.length - 1] || null;
    const week = dates.filter(d => daysAgo(d) <= 6).length;
    const prs = prEvents().filter(x => x.e && x.e.date && daysAgo(x.e.date) <= 14).length;
    // current programs I can see (theirs + the one from me); headline: mine, else theirs, else latest trained
    const curs = currents(), me = Backend.user().id;
    const lastByProg = {};
    for (const [k, d] of Object.entries(S.done)) { const pid = k.split('|')[0]; if (/^\d{4}/.test(d) && (!lastByProg[pid] || d > lastByProg[pid])) lastByProg[pid] = d; }
    const known = curs.find(p => sourceOf(p) === me) || curs.find(p => sourceOf(p) === 'self') || null;
    const cur = known || [...S.programs].filter(p => p.kind !== 'single').sort((a, b) => (lastByProg[b.id] || '').localeCompare(lastByProg[a.id] || ''))[0] || null;
    let wk = null;
    if (cur && cur.kind !== 'single') { wk = 1; for (let w = 1; w <= (cur.weeks || 5); w++) if (daysFor(cur, w).some(d => S.done[dayKey(cur.id, w, d.id)])) wk = w; }
    const curKnown = !!known;  // false = best guess (latest trained)
    // how far along + reminders: last week of a program, or a program that just ended with nothing new after it
    const pr = cur && cur.kind !== 'single' ? programProgress(cur) : null;
    const alerts = [];
    const watch = [...new Set([...curs, cur].filter(p => p && p.kind !== 'single'))];
    for (const p of watch) {
      const x = programProgress(p);
      // undated programs: only remind while they're actually being trained (a workout in the last 14 days)
      const active = x.sched || Object.entries(S.done).some(([k, d]) => k.startsWith(p.id + '|') && /^\d{4}/.test(d) && daysBetween(d.slice(0, 10), todayLocal()) <= 14);
      if (x.lastWeek && active) alerts.push({ type: 'last', p, x });
      else if (x.ended && x.sched && daysBetween(x.sched.end, todayLocal()) <= 21 &&
        !watch.some(q => q !== p && sourceOf(q) === sourceOf(p) && !programProgress(q).ended)) alerts.push({ type: 'ended', p, x });
    }
    const lp = pr && pr.lastPast, recentMissed = lp && lp.range && daysBetween(lp.range.to, todayLocal()) <= 7 ? lp.missed : 0;
    return { last, week, prs, cur, curKnown, curIds: curs.map(p => p.id), wk, programs: S.programs.length, pr, alerts, recentMissed, recentWeek: recentMissed ? lp : null };
  });
}
// Current programs: one per source (client's own, each trainer's). Either side can set one; for each
// source the most recent choice wins. A trainer's choice lives on their coach link.
const timeOf = t => { const n = t ? new Date(t).getTime() : 0; return isNaN(n) ? 0 : n; };
async function loadClientCached(uid, force) {
  const c = Coach.clients[uid];
  if (c && !force && Date.now() - c.at < 60000) return c;
  const r = await Backend.loadClient(uid);
  r.state.programs = r.state.programs.filter(p => !p.removedByTrainer);
  const st = r.state.settings = { ...(r.state.settings || {}) };
  const m = st.currentBySource = { ...(st.currentBySource || {}) };
  if (!Object.keys(m).length && st.currentProgram) {  // older single value
    const p0 = r.state.programs.find(p => p.id === st.currentProgram);
    if (p0) m[sourceOf(p0)] = { pid: p0.id, at: st.currentSetAt || '' };
  }
  const l = (Coach.links || []).find(x => x.role === 'trainer' && x.other === uid && x.status === 'active');
  const lp = l && l.current_program && r.state.programs.find(p => p.id === l.current_program);
  if (lp && lp.kind !== 'single') { const src = sourceOf(lp); if (!m[src] || timeOf(l.current_set_at) > timeOf(m[src].at)) m[src] = { pid: lp.id, at: l.current_set_at }; }
  return (Coach.clients[uid] = { ...r, at: Date.now() });
}
// Client side: apply a trainer's choice if it's newer than mine
async function coachApplyCurrent() {
  if (!Backend.remote) return;
  try { await coachLoadLinks(); } catch (e) { return; }
  const m = currentMap(); let dirty = false, news = null;
  for (const l of Coach.links.filter(x => x.role === 'client' && x.status === 'active' && x.current_program && x.current_set_at)) {
    const p = prog(l.current_program); if (!p || p.kind === 'single') continue;  // not on this phone (yet)
    const src = sourceOf(p), e = m[src], at = new Date(l.current_set_at).toISOString();
    if (e && timeOf(e.at) >= timeOf(at)) continue;  // I chose more recently
    dirty = true;
    if (e && e.pid === p.id) { e.at = at; continue; }
    m[src] = { pid: p.id, at }; S.settings.currentProgram = p.id; news = { p, l };
  }
  if (!dirty) return;
  save();
  if (news) setTimeout(() => toast(`${firstName(news.l.otherName) || 'Your trainer'} set a current program: ${news.p.name}`), 300);
}

// ---------- #/clients (trainer)
function coachWide(on) { document.body.classList.toggle('wide', on); }
window.addEventListener('hashchange', () => coachWide(/^#\/clients?(\/|$)/.test(location.hash)));
async function renderClients() {
  coachWide(true); setTab('clients'); setTitle('Clients');
  view.innerHTML = '<div class="empty"><div class="spinner" role="status" aria-label="Loading"></div>Loading your clients…</div>';
  if (!Backend.remote) { view.innerHTML = '<div class="card empty">Clients need cloud sync (not available in demo mode).</div>'; return; }
  try { await Promise.all([coachLoadLinks(), Coach.me ? null : coachRefreshMe()]); }
  catch (e) { view.innerHTML = '<div class="card empty">Could not load your clients. Check your connection and try again.</div>'; return; }
  const mine = Coach.links.filter(l => l.role === 'trainer');
  const active = mine.filter(l => l.status === 'active'), pending = mine.filter(l => l.status === 'pending');
  const data = await Promise.all(active.map(l => loadClientCached(l.other).then(d => ({ l, d })).catch(() => ({ l, d: null }))));
  if (!location.hash.startsWith('#/clients')) return;
  for (const x of data) x.g = x.d ? clientGlance(x.d.state) : null;
  data.sort((a, b) => ((b.g && b.g.last) || '').localeCompare((a.g && a.g.last) || ''));
  const ok = data.filter(x => x.g), alerts = ok.flatMap(x => x.g.alerts.map(a => ({ ...a, l: x.l })));
  setClientsBadge(alerts.length);
  const tile = (v, label, cls = '') => `<div class="dash-tile ${cls}"><b class="num">${v}</b><span>${label}</span></div>`;
  view.innerHTML = `
    <div class="row" style="margin:4px 0 14px;gap:10px"><div class="large-title grow" style="margin:0">Clients</div>
      <button class="chip" data-cact="clients-refresh" aria-label="Refresh clients">${icon('repeat', 16)}Refresh</button>
      <button class="chip on" data-cact="invite" data-as="trainer">${icon('plus', 16)}Invite</button></div>
    ${data.length ? `<div class="dash-tiles">
      ${tile(active.length, 'active clients')}
      ${tile(ok.filter(x => x.g.week > 0).length, 'trained in the last 7 days')}
      ${tile(alerts.filter(a => a.type === 'last').length, 'in their last week', alerts.some(a => a.type === 'last') ? 'warn' : '')}
      ${tile(ok.reduce((n, x) => n + x.g.recentMissed, 0), 'workouts missed last week', ok.some(x => x.g.recentMissed) ? 'bad' : '')}
    </div>` : ''}
    ${alerts.length ? `<div class="section"><span class="eyebrow">Reminders</span></div><div class="card flush">
      ${alerts.map(a => `<div class="list-item"><div class="icon-tile ${a.type === 'last' ? 'pr-tile' : ''}">${icon(a.type === 'last' ? 'flag' : 'calendar', 18)}</div>
        <div class="grow"><div style="font-weight:600">${esc(a.l.otherName || 'Client')}</div>
          <div class="muted small">${a.type === 'last' ? `Last week of ${esc(a.p.name)}${a.x.sched ? ` · ${a.x.daysLeft <= 0 ? 'ends today' : a.x.daysLeft === 1 ? '1 day left' : a.x.daysLeft + ' days left'}` : ''}`
            : `Finished ${esc(a.p.name)} on ${fmtShort(a.x.sched.end)} · nothing new yet`}</div></div>
        <button class="chip on" data-cact="assign" data-uid="${esc(a.l.other)}" aria-label="Assign the next program to ${esc(a.l.otherName || 'this client')}">Assign next</button></div>`).join('')}</div>` : ''}
    ${data.length ? '<div class="section"><span class="eyebrow">Your clients</span></div>' : ''}
    ${data.length ? '<div class="clients-grid">' + data.map(({ l, d, g }) => {
      if (!d) return `<div class="card list-item"><div class="grow"><b>${esc(l.otherName || 'Client')}</b><div class="muted small">Could not load (offline?)</div></div></div>`;
      return `<a class="card client-card" href="#/client/${encodeURIComponent(l.other)}">
        <div class="row" style="gap:12px"><div class="avatar" style="width:44px;height:44px;font-size:16px">${esc(initialsOf(l.otherName))}</div>
          <div class="grow"><div style="font-weight:700;font-size:17px">${esc(l.otherName || 'Client')}</div>
            <div class="muted small">${g.cur ? esc(g.cur.name) : 'No program yet'}</div>
            ${quietPill(g.last, l.accepted_at)}</div>
          ${icon('chevronRight', 18)}</div>
        ${g.pr ? `<div class="prog-meter"><div class="row small" style="justify-content:space-between;gap:8px"><span>${esc(progressLine(g.pr))}</span><span class="num muted">${g.pr.pct}%</span></div>
          <div class="bar"><i style="width:${g.pr.pct}%"></i></div>
          ${g.pr.missed ? `<div class="small ${g.pr.unexplained ? 'bad-text' : 'muted'}">${g.pr.missed} workout${g.pr.missed === 1 ? '' : 's'} missed${g.pr.unexplained ? ` · ${g.pr.unexplained} week${g.pr.unexplained === 1 ? '' : 's'} without a reason` : ''}</div>` : ''}
          ${g.alerts.some(a => a.type === 'last') ? '<span class="pill warn" style="margin-top:6px">Last week</span>' : ''}</div>` : ''}
        <div class="glance">
          <div><b class="num">${g.week}</b><span>workouts, last 7 days</span></div>
          <div><b>${esc(agoText(g.last))}</b><span>last workout</span></div>
          <div><b class="num ${g.prs ? 'pr-num' : ''}">${g.prs}</b><span>PRs, last 2 weeks</span></div>
        </div></a>`;
    }).join('') + '</div>' : `<div class="card empty"><div class="empty-ic">${icon('person', 26)}</div><h3 style="color:var(--text)">No clients yet</h3>
        <p>Send an invite link to the people you coach. Once they accept, their workouts and progress show up here.</p>
        <button class="btn" data-cact="invite" data-as="trainer">Invite a client</button></div>`}
    ${pending.length ? `<div class="section"><span class="eyebrow">Waiting for</span></div><div class="card flush">
      ${pending.map(l => `<div class="list-item"><div class="icon-tile">${icon('share', 18)}</div>
        <div class="grow"><div style="font-weight:600">Client invite</div><div class="muted small">Sent ${esc(agoText(l.created_at.slice(0, 10)))} · not opened yet</div></div>
        <button class="chip" data-cact="share-invite" data-code="${esc(l.invite_code)}" data-as="trainer">Send again</button>
        <button class="icon-btn del-btn" data-cact="cancel-invite" data-id="${esc(l.id)}" aria-label="Cancel invite">${icon('x', 18)}</button></div>`).join('')}</div>` : ''}
    ${pastClientsSection()}
    <div class="row" style="justify-content:center;margin-top:14px"><button class="link-btn small" data-cact="enter-code">I have an invite from a client</button></div>`;
}

function pastClientsSection() {
  const past = pastPeople('trainer'); if (!past.length) return '';
  return `<div class="section"><span class="eyebrow">Past clients</span></div><div class="card flush">
    ${past.map(x => { const progs = (S.library || []).filter(p => p.lib && p.lib.uid === x.uid);
      return `<div class="list-item past-item"><div class="avatar" style="width:40px;height:40px;font-size:14px">${esc(initialsOf(x.name || '?'))}</div>
        <div class="grow"><div style="font-weight:600">${esc(x.name || 'A past client')}</div>
          <div class="muted small">${esc(periodText(x.periods))}</div>
          ${progs.length ? `<div class="muted small">Programs you wrote: ${progs.map(p => esc(p.name)).join(', ')}</div>` : ''}</div>
        <button class="chip" data-cact="invite" data-as="trainer">Invite again</button></div>`; }).join('')}
    <div class="muted small" style="padding:10px 0 12px">Their training is private now. Programs you wrote for them stay in your library: assign one to anyone from <b>Assign a program</b>.</div></div>`;
}

// ---------- #/client/<id> (trainer): one client's training
const clientUi = { pid: null, exProg: 'all', ex: null, metric: 'max', exQ: '' };
async function renderClient(uid) {
  if (clientUi.uid !== uid) Object.assign(clientUi, { uid, pid: null, exProg: 'all', ex: null, exQ: '' });
  coachWide(true); setTab('clients'); setTitle('Client', '#/clients');
  if (!Coach.links) { try { await coachLoadLinks(); } catch (e) { /* shown below */ } }
  const l = (Coach.links || []).find(x => x.role === 'trainer' && x.other === uid && x.status === 'active');
  if (!l) { view.innerHTML = '<div class="card empty">This client is not linked with you (any more).<div style="height:10px"></div><a class="btn secondary" href="#/clients">Back to clients</a></div>'; return; }
  if (!Coach.clients[uid]) view.innerHTML = '<div class="empty"><div class="spinner" role="status" aria-label="Loading"></div>Loading their training…</div>';
  let d;
  try { d = await loadClientCached(uid); } catch (e) { view.innerHTML = '<div class="card empty">Could not load their training. Check your connection.</div>'; return; }
  if (!location.hash.startsWith('#/client/')) return;
  setTitle(l.otherName || 'Client', '#/clients');
  const g = clientGlance(d.state);
  const curId = g.cur && g.cur.id;
  const isCur = id => g.curIds.includes(id);
  const curPill = id => isCur(id) ? '<span class="pill good">Current</span>' : !g.curKnown && id === curId ? '<span class="pill neutral">Latest trained</span>' : '';
  const html = withState(d.state, () => {
    const progs = [...programs(), ...singles()];
    if (!progs.some(p => p.id === clientUi.pid)) clientUi.pid = (g.cur || progs[0] || {}).id || null;
    const p = prog(clientUi.pid);
    const pr = S.profile, bw = [...(S.bodyweight || [])].sort((a, b) => b.date.localeCompare(a.date))[0];
    // recent workouts, newest first
    const recent = Object.entries(S.done).filter(([, dt]) => /^\d{4}/.test(dt)).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 8).map(([k, dt]) => {
      const [pid, w, did] = k.split('|'); const pp = prog(pid); if (!pp) return '';
      const day = daysFor(pp, +w).find(x => x.id === did); if (!day) return '';
      const rows = day.exercises.map(ex => { const e = S.logs[logKey(pid, w, did, ex.id)]; return entryHasData(e) ? { ex, e, pr: isPR(pid, +w, e) } : null; }).filter(Boolean);
      return `<div class="session"><div class="row" style="gap:8px"><b class="grow">${esc(pp.kind === 'single' ? pp.name : `${day.name}${day.title ? ' · ' + day.title : ''}`)}</b><span class="muted small">${esc(dt)}</span></div>
        <div class="muted small" style="margin:2px 0 6px">${esc(pp.kind === 'single' ? 'One-off workout' : `${pp.name} · week ${w}`)}</div>
        ${rows.length ? rows.map(r => `<div class="small" style="padding:2px 0"><span style="color:var(--text)">${esc(r.ex.name)}</span> <span class="muted">${esc(loggedText(r.e))}</span>${r.pr ? ' <span class="badge">PR</span>' : ''}${r.e.note ? `<div class="faint tiny">“${esc(r.e.note)}”</div>` : ''}</div>`).join('') : '<div class="faint small">Marked done, nothing logged</div>'}</div>`;
    }).join('');
    let matrix = '';
    if (p) {
      const data = collectExport('program', p.id), m = summaryMatrix(data)[0];
      if (m) {
        let day = null;
        matrix = `<div class="mx-wrap"><table class="mx"><thead><tr><th>Exercise</th>${m.cols.map(c => `<th>${esc(c.label)}<small>${c.done}/${c.total}</small></th>`).join('')}<th>Change</th></tr></thead><tbody>
          ${m.rows.map(r => (r.day !== day ? (day = r.day, `<tr class="mx-day"><td colspan="${m.cols.length + 2}"><span>${esc(r.day)}</span></td></tr>`) : '') +
            `<tr><td><b>${esc(r.name)}</b><small>${esc(r.plan)}</small></td>${m.cols.map(c => { const x = r.cells[c.week]; return `<td class="${x ? '' : 'mx-empty'}">${x ? esc(x.text || 'done') + (x.pr ? '<i class="mx-pr">PR</i>' : '') : '–'}</td>`; }).join('')}<td class="mx-chg">${esc(r.change)}</td></tr>`).join('')}
          </tbody></table></div>`;
      } else matrix = '<div class="muted small" style="padding:8px 0">Nothing logged in this program yet.</div>';
    }
    return `
      <div class="row" style="gap:14px;margin:6px 0 16px"><div class="avatar" style="width:56px;height:56px;font-size:21px">${esc(initialsOf(l.otherName))}</div>
        <div class="grow"><h2>${esc(l.otherName || 'Client')}</h2><div class="muted small">Your client since ${esc(longDate(l.accepted_at))} · last workout ${esc(agoText(g.last))}</div></div></div>
      <div class="glance card"><div><b class="num">${g.week}</b><span>workouts, last 7 days</span></div><div><b class="num">${g.programs}</b><span>programs</span></div><div><b class="num ${g.prs ? 'pr-num' : ''}">${g.prs}</b><span>PRs, last 2 weeks</span></div></div>
      <div class="cl-cols"><div class="cl-prof">
      ${d.shared ? `<div class="section"><span class="eyebrow">Profile</span><span class="muted tiny">shared by ${esc(firstName(l.otherName) || 'them')}</span></div><div class="card flush">
        ${[['Goal', pr.goal], ['Experience', pr.experience], ['Training days / week', pr.daysPerWeek], ['Age', age(pr.dob) ? age(pr.dob) + ' years' : ''], ['Bodyweight', bw ? `${fmtNum(bw.kg)} kg (${bw.date})` : '']].filter(x => x[1]).map(([k, v]) => `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>`).join('')}
        ${pr.injuries ? `<div class="kv" style="display:block"><span>Injuries / limitations</span><div style="margin-top:4px">${esc(pr.injuries)}</div></div>` : ''}
        ${!pr.goal && !pr.experience && !pr.injuries && !bw ? '<div class="muted small" style="padding:14px 0">Nothing filled in yet.</div>' : ''}</div>`
        : `<div class="muted tiny" style="margin:12px 2px 0">${icon('info', 14)} Their personal profile and bodyweight are private (they can choose to share them).</div>`}
      </div><div class="cl-main">
      <div class="section"><span class="eyebrow">Programs</span><button class="link-btn small" data-cact="assign" data-uid="${esc(uid)}">${icon('plus', 14)} Assign a program</button></div>
      <div class="card flush">${progs.length ? progs.map(x => { const mine = x.from && x.from.id === Backend.user().id;
        return `<div class="list-item"><div class="grow"><div style="font-weight:600">${esc(x.name)} ${curPill(x.id)}</div>
          <div class="muted small">${x.kind === 'single' ? 'One-off workout' : `${esc(schedOf(x) ? progressLine(programProgress(x)) : `${programWeeksDone(x)}/${x.weeks || 5} weeks done`)}`} · ${mine ? 'assigned by you' : x.from ? 'from ' + esc(x.from.name || 'a trainer') : 'their own'}${schedOf(x) ? `<br>${esc(fmtRange(schedOf(x).start, schedOf(x).end))}` : ''}</div></div>
          <div class="pl-actions">${isCur(x.id) || x.kind === 'single' ? '' : `<button class="chip" data-cact="client-current" data-uid="${esc(uid)}" data-pid="${esc(x.id)}">Make current</button>`}
          ${mine && x.kind !== 'single' ? `<button class="chip" data-cact="client-dates" data-uid="${esc(uid)}" data-pid="${esc(x.id)}">${icon('calendar', 14)}Dates</button>` : ''}
          ${mine ? `<button class="chip" data-cact="client-edit" data-uid="${esc(uid)}" data-pid="${esc(x.id)}">${icon('pencil', 14)}Edit</button>
            <button class="chip danger-chip" data-cact="client-remove" data-uid="${esc(uid)}" data-pid="${esc(x.id)}" aria-label="Remove ${esc(x.name)}">${icon('trash', 14)}Remove</button>` : ''}</div></div>`; }).join('')
        : `<div class="muted small" style="padding:14px 0">${esc(firstName(l.otherName) || 'They')} has no programs yet. Assign one and it appears on their phone.</div>`}</div>
      <div class="section"><span class="eyebrow">Program progress</span>${p ? `<button class="link-btn small" data-cact="client-pdf" data-uid="${esc(uid)}">${icon('share', 14)} Summary PDF</button>` : ''}</div>
      ${progs.length > 1 ? `<label class="field prog-select"><span>Show progress for</span><select data-cact="client-prog" data-uid="${esc(uid)}">
        ${progs.map(x => `<option value="${esc(x.id)}" ${x.id === clientUi.pid ? 'selected' : ''}>${esc(x.name)}${isCur(x.id) ? '  (current)' : !g.curKnown && x.id === curId ? '  (latest trained)' : ''}</option>`).join('')}</select></label>` : ''}
      <div class="card">${p ? `<div style="font-weight:700;margin-bottom:2px">${esc(p.name)} ${curPill(p.id)}</div><div class="muted small" style="margin-bottom:10px">${esc(styleOf(p).short)} · top set each week (weight × reps)</div>${matrix}` : '<div class="muted small">No programs yet.</div>'}</div>
      ${p && p.kind !== 'single' ? weekByWeekCard(p, uid) : ''}
      <div id="exProg">${exerciseProgress(uid)}</div>
      </div><div class="cl-recent">
      <div class="section"><span class="eyebrow">Recent workouts</span></div>
      <div class="card">${recent || '<div class="muted small">No workouts marked done yet.</div>'}</div>
      </div></div>
      <div class="row" style="justify-content:center;margin:18px 0 6px;gap:8px">
        <button class="link-btn small" data-cact="client-refresh" data-uid="${esc(uid)}">Refresh</button>
        <button class="link-btn small" data-cact="client-report" data-uid="${esc(uid)}">Full report PDF</button></div>
      <div class="row" style="justify-content:center;margin:4px 0 10px">
        <button class="link-btn small danger-link" data-cact="stop-coaching" data-uid="${esc(uid)}" data-id="${esc(l.id)}">Stop coaching ${esc(firstName(l.otherName) || 'this client')}</button></div>`;
  });
  view.innerHTML = html;
}
function clientPdf(uid, summary) {
  const c = Coach.clients[uid], l = (Coach.links || []).find(x => x.other === uid);
  if (!c) return;
  try {
    withState(c.state, () => {
      const p = prog(clientUi.pid);
      const data = p ? collectExport('program', p.id) : collectExport('all');
      if (!data.groups.length) { toast('Nothing logged yet'); return; }
      data.title = `${l && l.otherName ? l.otherName + ' · ' : ''}${data.title}`;
      const keepName = S.profile.name; S.profile.name = l ? l.otherName : '';
      const pdf = summary ? summaryPDF(data) : reportPDF(data);
      S.profile.name = keepName;
      deliverFile(`liftlog-${fileSlug(data.title)}${summary ? '-summary' : ''}-${today()}.pdf`, 'application/pdf', pdf);
    });
  } catch (e) { console.error(e); toast('Could not make the PDF'); }
}

// ---------- Phase 2: assigning programs
let coachTarget = null;  // set while a trainer picks a file to import for a client
const clientTarget = uid => { const l = (Coach.links || []).find(x => x.other === uid && x.role === 'trainer'); return { uid, name: (l && l.otherName) || '', back: '#/client/' + encodeURIComponent(uid) }; };
function coachImportTarget() {
  if (!coachTarget || Date.now() - coachTarget.at > 10 * 60000 || !location.hash.startsWith('#/client/')) return null;
  return coachTarget;
}
const myCoachName = () => (Coach.me && Coach.me.display_name) || S.profile.name || 'Your trainer';
function editableCopy(p) {
  const c = JSON.parse(JSON.stringify(p));
  c.rules = c.rules || '';
  c.variants.forEach(v => v.days.forEach(d => { d.kind = d.kind || 'sets'; d.exercises.forEach(e => { ['sets', 'reps', 'rest', 'tempo', 'notes'].forEach(f => { if (e[f] == null) e[f] = ''; }); }); }));
  return c;
}
function assignProgram(uid) {
  const t = clientTarget(uid), mine = S.programs.filter(p => p.kind !== 'single');
  const lib = (S.library || []).filter(p => p.kind !== 'single');
  const close = sheet(`<h2 style="margin-bottom:4px">Assign a program</h2>
    <div class="muted small" style="margin-bottom:14px">It appears in ${esc(firstName(t.name) || 'their')}’s Programs. You can edit it later; they can too.</div>
    <div class="stack">
      <button class="btn" data-as="build">${icon('plus', 18)} Build a new program</button>
      <button class="btn secondary" data-as="import">${icon('fileText', 18)} Import a PDF or Excel sheet</button>
      ${mine.length ? `<div class="eyebrow" style="margin:10px 0 2px">Or copy one of your programs</div>
        ${mine.map(p => `<button class="btn secondary" style="justify-content:flex-start;text-align:left" data-as="copy" data-pid="${esc(p.id)}">${esc(p.name)}<span class="muted small" style="margin-left:auto">${esc(styleOf(p).short)}</span></button>`).join('')}` : ''}
      ${lib.length ? `<div class="eyebrow" style="margin:10px 0 2px">Or reuse one you wrote for a client</div>
        ${lib.map((p, i) => `<button class="btn secondary" style="justify-content:flex-start;text-align:left" data-as="lib" data-i="${i}">${esc(p.name)}<span class="muted small" style="margin-left:auto">for ${esc(firstName(p.lib.name) || 'a client')}</span></button>`).join('')}` : ''}
    </div>`);
  document.querySelectorAll('.sheet [data-as]').forEach(b => b.addEventListener('click', () => {
    close();
    const a = b.dataset.as;
    if (a === 'import') { coachTarget = { ...t, at: Date.now() }; $('#fileInput').click(); return; }
    let p;
    if (a === 'build') p = { id: '', name: '', weeks: 5, rules: '', variants: [{ fromWeek: 1, label: '', days: [blankDay(1)] }] };
    else {
      p = editableCopy(a === 'lib' ? lib[+b.dataset.i] : prog(b.dataset.pid));
      ['id', 'order', 'addedAt', 'sessions', 'from', 'trainerAt', 'assignedAt', 'lib', 'schedule', 'removedByTrainer'].forEach(k => delete p[k]);
      p.source = 'From ' + myCoachName();
    }
    draft = { key: 'client-new', isNew: true, single: false, vi: 0, p, target: t,
      notice: a === 'copy' || a === 'lib' ? 'A copy of your program. Adjust it for them, then tap Send.' : '' };
    location.hash = '#/build/client-new';
  }));
}
function editClientProgram(uid, pid) {
  const c = Coach.clients[uid]; if (!c) return;
  const p = c.state.programs.find(x => x.id === pid); if (!p) return;
  draft = { key: 'client-edit', isNew: false, single: p.kind === 'single', vi: 0, p: editableCopy(p), target: clientTarget(uid), orig: JSON.stringify(p) };
  location.hash = '#/build/client-edit';
}
async function coachSaveDraft(d) {
  const { p, target: t, isNew } = d, now = new Date().toISOString();
  const btn = document.querySelector('[data-bact="save"]'); if (btn) btn.disabled = true;
  const c = Coach.clients[t.uid];
  if (isNew) {
    p.id = 'u' + rid();
    p.order = Math.max(0, ...((c && c.state.programs) || []).map(x => x.order || 0)) + 1;
    p.source = p.source && !/^Created in app$/.test(p.source) ? p.source : 'From ' + myCoachName();
    p.custom = true; p.addedAt = today(); p.assignedAt = now;
  }
  p.from = { id: Backend.user().id, name: myCoachName() };
  p.trainerAt = now;  // the client's app shows "new" / "updated" from this
  try {
    if (!isNew && d.orig) {  // did they change it (or delete it) while we were editing?
      const theirs = await Backend.getClientProgram(t.uid, p.id), who = firstName(t.name) || 'Your client';
      if (!theirs && !(await askUser(`${who} deleted this program from their app. Send it to them again?`, { ok: 'Send it again' }))) { if (btn) btn.disabled = false; return; }
      if (theirs && JSON.stringify(theirs) !== d.orig &&
        !(await askUser(`${who} changed this program since you opened it. Save your version anyway? Their changes to it will be replaced (their logged workouts are kept).`, { ok: 'Save my version', cancel: 'Keep theirs', title: 'They changed it too' }))) { if (btn) btn.disabled = false; return; }
    }
    await Backend.saveClientProgram(t.uid, p);
  }
  catch (e) { if (isNew) p.id = ''; if (btn) btn.disabled = false; return coachErr(e); }
  libSave(p, t);
  draft = null; delete Coach.clients[t.uid]; clientUi.pid = p.id;
  toast(isNew ? `Sent to ${firstName(t.name) || 'your client'}` : 'Changes saved. They see them next time they open the app');
  location.hash = t.back;
}

// Trainer removes a program they assigned. Only when nothing is logged in it, so no history is lost.
// It's flagged here; the client's app then deletes it (only the owner can delete).
async function removeClientProgram(uid, pid) {
  const c = Coach.clients[uid], p = c && c.state.programs.find(x => x.id === pid); if (!p) return;
  const logged = Object.keys(c.state.logs).some(k => k.startsWith(pid + '|') && entryHasData(c.state.logs[k])) || Object.keys(c.state.done).some(k => k.startsWith(pid + '|'));
  const who = firstName(clientTarget(uid).name) || 'your client';
  if (logged) return tellUser(`${who} has already logged workouts in ${p.name}, so it can't be removed from here (that would delete their history). Ask them to delete it if they don't need it.`, "Can't remove this one");
  if (!(await askUser(`Remove ${p.name} from ${who}'s programs?`, { ok: 'Remove', danger: true }))) return;
  try {
    await Backend.saveClientProgram(uid, { ...p, removedByTrainer: true, trainerAt: new Date().toISOString() });
    if (Object.values((c.state.settings && c.state.settings.currentBySource) || {}).some(x => x.pid === pid)) toast('That was one of their current programs; it is removed from their app');
    else toast(`Removed from ${who}'s programs`);
    delete Coach.clients[uid]; if (clientUi.pid === pid) clientUi.pid = null;
    renderClient(uid);
  } catch (e) { coachErr(e); }
}
// ---------- per-exercise progress (trainer): all programs, or one program's workouts only. Runs inside withState.
const EX_METRICS = { max: ['Heaviest', () => maxKg], orm: ['Est. 1RM', () => est1RM], vol: ['Volume', () => volumeKg] };
function exerciseProgress(uid) {
  const progs = S.programs.filter(p => Object.keys(S.logs).some(k => k.startsWith(p.id + '|')));
  if (clientUi.exProg !== 'all' && !progs.some(p => p.id === clientUi.exProg)) clientUi.exProg = 'all';
  const f = clientUi.exProg, inScope = s => f === 'all' || s.pid === f;
  const exs = allExercises().map(x => {
    const h = x.h.filter(inScope), pts = h.map(s => maxKg(s.e)).filter(v => v != null);
    const first = pts[0], best = pts.length ? Math.max(...pts) : null, last = pts[pts.length - 1];
    return { ...x, h, pts, best, last, gain: pts.length > 1 && first ? (last - first) / first : null, lastIdx: h.length ? h[h.length - 1].idx : 0 };
  }).filter(x => x.h.length).sort((a, b) => b.lastIdx - a.lastIdx || a.name.localeCompare(b.name));
  const q = clientUi.exQ.toLowerCase(), shown = q ? exs.filter(x => x.name.toLowerCase().includes(q)) : exs;
  const head = `<div class="section"><span class="eyebrow">Exercise progress</span><span class="faint tiny">${exs.length} exercise${exs.length === 1 ? '' : 's'}</span></div>`;
  if (!Object.keys(S.logs).length) return head + '<div class="card"><div class="muted small">No logged sets yet.</div></div>';
  return head + `<div class="card">
    <div class="ex-filters">
      <label class="field" style="margin:0"><span>Workouts from</span><select data-cact="client-exprog" data-uid="${esc(uid)}">
        <option value="all" ${f === 'all' ? 'selected' : ''}>All programs</option>
        ${progs.map(p => `<option value="${esc(p.id)}" ${f === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      ${exs.length > 6 ? `<label class="field" style="margin:0"><span>Find</span><input type="search" data-cact="client-exq" data-uid="${esc(uid)}" value="${esc(clientUi.exQ)}" placeholder="Exercise name"></label>` : ''}
    </div>
    <div class="ex-list">${shown.map(x => {
      const open = clientUi.ex === x.key;
      return `<div class="ex-item ${open ? 'open' : ''}"><button class="ex-row" data-cact="client-ex" data-uid="${esc(uid)}" data-key="${esc(x.key)}" aria-expanded="${open}">
        <div class="grow" style="text-align:left"><div style="font-weight:600">${esc(x.name)}</div>
          <div class="muted small">${x.best != null ? `Best <b class="num" style="color:var(--text)">${fmtNum(x.best)} kg</b> · ` : ''}${x.h.length} session${x.h.length === 1 ? '' : 's'}</div></div>
        ${x.pts.length > 1 ? sparkline(x.pts) : ''}
        ${x.gain != null ? `<span class="pill ${x.gain > 0 ? 'good' : x.gain < 0 ? 'down' : 'neutral'} num">${x.gain > 0 ? '+' : ''}${Math.round(x.gain * 100)}%</span>` : ''}
        <span class="faint">${icon(open ? 'chevronUp' : 'chevronDown', 16)}</span></button>
        ${open ? exerciseDetail(x, uid, f === 'all') : ''}</div>`; }).join('') || '<div class="muted small" style="padding:10px 0">No exercise matches.</div>'}</div></div>`;
}
function exerciseDetail(x, uid, multi) {
  const avail = Object.entries(EX_METRICS).filter(([, m]) => x.h.some(s => m[1]()(s.e) != null));
  const mk = avail.some(([k]) => k === clientUi.metric) ? clientUi.metric : (avail[0] || ['max'])[0], fn = EX_METRICS[mk][1]();
  let best = null;
  const pts = x.h.map(s => ({ s, v: fn(s.e) })).filter(o => o.v != null).map(o => {
    const pr = best != null && o.v > best + 0.01; best = Math.max(best || 0, o.v);
    const date = /^\d{4}/.test(S.done[dayKey(o.s.pid, o.s.week, o.s.did)] || '') ? fmtShort(S.done[dayKey(o.s.pid, o.s.week, o.s.did)]) : '';
    return { v: o.v, pr, tip: `${o.s.p ? o.s.p.name : ''} · Week ${o.s.week}${date ? ' · ' + date : ''}`, group: multi && o.s.p ? o.s.p.name.slice(0, 14) : '' };
  });
  const last = pts.length ? pts[pts.length - 1].v : null;
  return `<div class="ex-detail">
    ${avail.length > 1 ? `<div class="metric-tabs">${avail.map(([k, m]) => `<button class="chip ${k === mk ? 'on' : ''}" data-cact="client-metric" data-uid="${esc(uid)}" data-v="${k}">${m[0]}</button>`).join('')}</div>` : ''}
    <div class="readout"><span class="v num">${last != null ? fmtNum(last) : '–'}</span><span class="muted">kg · latest</span></div>
    ${pts.length > 1 ? areaChart(pts, 'cex') : '<div class="muted small">Needs at least 2 sessions to draw a chart.</div>'}
    ${pts.length > 1 ? '<div class="faint tiny" style="margin:6px 0 4px">Tap the chart to see each session. Lime dots are PRs.</div>' : ''}
    <div class="ex-sessions">${x.h.slice().reverse().map(s => { const dd = S.done[dayKey(s.pid, s.week, s.did)];
      return `<div class="session"><div class="row" style="gap:8px"><b>Week ${s.week}</b><span class="muted small">${esc(dayName(s))}${multi && s.p ? ' · ' + esc(s.p.name) : ''}</span>${isPR(s.pid, s.week, s.e) ? '<span class="badge">PR</span>' : ''}<span class="spacer"></span><span class="faint tiny">${/^\d{4}/.test(dd || '') ? esc(fmtShort(dd)) : ''}</span></div>
        <div class="small" style="margin-top:4px;color:#d6d6d6">${esc(fmtEntry(s.e)) || '<span class="muted">—</span>'}</div></div>`; }).join('')}</div>
  </div>`;
}
function refreshExerciseProgress(uid) {
  const c = Coach.clients[uid], box = document.getElementById('exProg'); if (!c || !box) return;
  box.innerHTML = withState(c.state, () => exerciseProgress(uid));
}
function weekByWeekCard(p, uid) {
  const rows = weekReport(p), s = schedOf(p), mine = p.from && p.from.id === Backend.user().id;
  return `<div class="section"><span class="eyebrow">Week by week</span>${mine ? `<button class="link-btn small" data-cact="client-dates" data-uid="${esc(uid)}" data-pid="${esc(p.id)}">${icon('calendar', 14)} ${s ? 'Change dates' : 'Set dates'}</button>` : ''}</div>
    <div class="card flush">${!s ? `<div class="muted small" style="padding:12px 0 0">${mine ? 'Set a start and end date to track missed workouts week by week.' : 'No dates set (they can set them in their app), so missed workouts aren’t tracked.'}</div>` : ''}
    ${rows.map(r => `<div class="wk-row ${r.state}">
      <div class="wk-n"><b>Week ${r.w}</b><small>${r.range ? esc(fmtRange(r.range.from, r.range.to)) : ''}</small></div>
      <div class="wk-done num">${r.done}/${r.total}</div>
      <div class="wk-what grow">${r.state === 'current' ? '<span class="pill neutral">This week</span>' : r.state === 'future' ? '<span class="faint small">Upcoming</span>'
        : r.missed ? `<span class="bad-text small"><b>${r.missed} missed</b>${r.note ? ` · ${esc(reasonLabel(r.note))}` : ' · no reason given'}</span>` : r.complete ? `<span class="good-text small">${r.skipped ? 'Done' : 'All done'}</span>` : '<span class="faint small">–</span>'}</div>
      ${r.skips.length ? `<div class="wk-skips">${r.skips.map(x => `<span><b>Skipped ${esc(x.day.name)}</b> · ${esc(reasonLabel(x.s))}</span>`).join('')}</div>` : ''}
    </div>`).join('')}</div>`;
}
async function trainerProgramDates(uid, pid) {
  const c = Coach.clients[uid], p = c && c.state.programs.find(x => x.id === pid); if (!p) return;
  editProgramDates(p, async (sched, weeks) => {
    try {
      const base = (await Backend.getClientProgram(uid, pid)) || p;  // their latest copy, so their edits aren't lost
      const np = { ...base, trainerAt: new Date().toISOString() };
      if (sched) { np.schedule = sched; np.weeks = weeks; } else delete np.schedule;
      await Backend.saveClientProgram(uid, np);
      libSave(np, clientTarget(uid));
      delete Coach.clients[uid]; toast(sched ? `Dates saved: ${fmtRange(sched.start, sched.end)}` : 'Dates removed'); renderClient(uid);
    } catch (e) { coachErr(e); return false; }
  }, clientTarget(uid).name);
}
function setClientsBadge(n) {
  const a = document.querySelector('.tabbar a[data-tab="clients"]'); if (!a) return;
  let b = a.querySelector('.tab-badge');
  if (!n) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('span'); b.className = 'tab-badge'; a.appendChild(b); }
  b.textContent = n > 9 ? '9+' : n; b.setAttribute('aria-label', `${n} reminder${n === 1 ? '' : 's'}`);
}
// Trainer opens the app: check all clients in the background, badge the Clients tab, remind once a day
async function coachBackgroundCheck() {
  try {
    await coachLoadLinks();
    const active = Coach.links.filter(l => l.role === 'trainer' && l.status === 'active');
    const res = await Promise.all(active.map(l => loadClientCached(l.other).then(d => ({ l, g: clientGlance(d.state) })).catch(() => null)));
    const alerts = res.filter(Boolean).flatMap(x => x.g.alerts.map(a => ({ ...a, l: x.l })));
    setClientsBadge(alerts.length);
    const last = alerts.filter(a => a.type === 'last'), key = 'liftlog:reminded', stamp = todayLocal() + ':' + alerts.length;
    if (alerts.length && localStorage.getItem(key) !== stamp && !location.hash.startsWith('#/clients')) {
      localStorage.setItem(key, stamp);
      toast(last.length === 1 ? `${firstName(last[0].l.otherName) || 'A client'} is in the last week of ${last[0].p.name}` : last.length ? `${last.length} clients are in their last program week` : `${alerts.length} client program${alerts.length === 1 ? ' has' : 's have'} ended`);
    }
  } catch (e) { /* offline: try next time */ }
}
function quietPill(last, since) {
  const d = daysAgo(last || (since || '').slice(0, 10));
  if (d == null || d < 5) return '';
  return `<span class="pill warn" style="margin-top:6px">${last ? `No workout in ${d} days` : `No workouts yet · linked ${d} days ago`}</span>`;
}

// ---------- client side: programs from a trainer
function coachDropRemoved() {  // after loading: delete programs my trainer removed (unless I logged in them)
  const gone = S.programs.filter(p => p.removedByTrainer);
  if (!gone.length) return;
  for (const p of gone) {
    const logged = Object.keys(S.logs).some(k => k.startsWith(p.id + '|') && entryHasData(S.logs[k])) || Object.keys(S.done).some(k => k.startsWith(p.id + '|'));
    if (logged) { delete p.removedByTrainer; continue; }  // keep it: I've trained in it
    S.programs = S.programs.filter(x => x !== p);
    forgetCurrent(p.id);
    setTimeout(() => toast(`${firstName(p.from && p.from.name) || 'Your trainer'} removed ${p.name}`), 400);
  }
  save();
}

// ---------- client side: programs from a trainer (news)
const SEEN_KEY = 'liftlog:trainer-seen';
const seenMap = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch (e) { return {}; } };
function markSeen(pid, at) { const m = seenMap(); m[pid] = at; localStorage.setItem(SEEN_KEY, JSON.stringify(m)); }
function trainerNews() {
  const m = seenMap();
  return S.programs.filter(p => p.from && p.trainerAt && p.from.id !== Backend.user().id && (!m[p.id] || m[p.id] < p.trainerAt));
}
function trainerNewsBanner() {
  return trainerNews().map(p => { const fresh = !seenMap()[p.id];  // never seen on this phone: new, even if edited since
    return `<div class="card trainer-news"><div class="row" style="gap:12px"><div class="icon-tile pr-tile">${icon('clipboard', 20)}</div>
      <div class="grow"><div style="font-weight:700">${fresh ? 'New program' : 'Program updated'}: ${esc(p.name)}</div>
        <div class="muted small">${fresh ? 'From' : 'Changed by'} ${esc(p.from.name || 'your trainer')}</div></div></div>
      <div class="row" style="gap:8px;margin-top:12px">
        ${isCurrent(p.id) ? '' : `<button class="chip on" data-cact="news-start" data-pid="${esc(p.id)}">Make it a current program</button>`}
        <button class="chip" data-cact="news-ok" data-pid="${esc(p.id)}">${isCurrent(p.id) ? 'Got it' : 'Later'}</button></div></div>`; }).join('');
}

// ---------- actions (own attribute so they never clash with app.js's data-act)
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-cact]');
  if (!t || t.matches('input, select')) return;
  const a = t.dataset.cact;
  if (a === 'invite') newInvite(t.dataset.as);
  else if (a === 'share-invite') shareInvite(t.dataset.code, t.dataset.as);
  else if (a === 'enter-code') enterInviteCode();
  else if (a === 'cancel-invite') {
    if (!(await askUser('Cancel this invite? The link will stop working.', { ok: 'Cancel invite', cancel: 'Keep it', danger: true }))) return;
    try { await Backend.cancelInvite(t.dataset.id); await coachLoadLinks(); location.hash.startsWith('#/clients') ? renderClients() : coachFillAccount(); } catch (e) { coachErr(e); }
  } else if (a === 'end-link') {
    const who = t.dataset.name || 'your trainer';
    if (!(await askUser(`Remove ${who}? They will immediately stop seeing your training. You can invite them again later.`, { ok: 'Remove', danger: true }))) return;
    try { await Backend.endLink(t.dataset.id); await coachLoadLinks(); coachFillAccount(); toast(`${who} removed`); } catch (e) { coachErr(e); }
  } else if (a === 'accept-invite') { t.disabled = true; await acceptInvite(t.dataset.code, t.dataset.from); t.disabled = false; }
  else if (a === 'decline-invite') location.hash = '#/';
  else if (a === 'client-refresh') { delete Coach.clients[t.dataset.uid]; renderClient(t.dataset.uid); }
  else if (a === 'client-pdf') clientPdf(t.dataset.uid, true);
  else if (a === 'client-report') clientPdf(t.dataset.uid, false);
  else if (a === 'assign') assignProgram(t.dataset.uid);
  else if (a === 'client-dates') trainerProgramDates(t.dataset.uid, t.dataset.pid);
  else if (a === 'client-ex') { clientUi.ex = clientUi.ex === t.dataset.key ? null : t.dataset.key; refreshExerciseProgress(t.dataset.uid); }
  else if (a === 'client-metric') { clientUi.metric = t.dataset.v; refreshExerciseProgress(t.dataset.uid); }
  else if (a === 'stop-coaching') {
    const uid = t.dataset.uid, who = clientTarget(uid).name || 'this client', fn = firstName(who) || 'They';
    if (!(await askUser(`${fn} keeps all their programs and workouts, including the ones you wrote. You stop seeing their training straight away. The programs you wrote for them stay in your library. They can invite you again later.`,
      { ok: 'Stop coaching', danger: true, title: `Stop coaching ${who}?` }))) return;
    try { await Backend.endLink(t.dataset.id); delete Coach.clients[uid]; await coachLoadLinks(); toast(`You no longer coach ${who}`); location.hash = '#/clients'; } catch (e) { coachErr(e); }
  }
  else if (a === 'client-remove') removeClientProgram(t.dataset.uid, t.dataset.pid);
  else if (a === 'clients-refresh') { Coach.clients = {}; renderClients(); }
  else if (a === 'client-current') {
    const uid = t.dataset.uid, c = Coach.clients[uid], p = c && c.state.programs.find(x => x.id === t.dataset.pid);
    if (!p) return;
    t.disabled = true;
    try {
      await Backend.setClientCurrent(uid, p.id);
      await coachLoadLinks(); delete Coach.clients[uid]; clientUi.pid = p.id;
      toast(`${p.name} is now their current program. Their app switches when they open it`);
      renderClient(uid);
    } catch (e) { t.disabled = false; coachErr(e); }
  }
  else if (a === 'client-edit') editClientProgram(t.dataset.uid, t.dataset.pid);
  else if (a === 'news-start' || a === 'news-ok') {
    const p = prog(t.dataset.pid); if (!p) return;
    markSeen(p.id, p.trainerAt);
    if (a === 'news-start') { setCurrent(p.id); save(); toast(`${p.name} is now one of your current programs`); }
    route();
  }
});
document.addEventListener('input', ev => {  // exercise search: filter the rows in place (keeps the keyboard open)
  const t = ev.target; if (!t.matches || !t.matches('[data-cact="client-exq"]')) return;
  clientUi.exQ = t.value; const q = t.value.trim().toLowerCase();
  document.querySelectorAll('#exProg .ex-item').forEach(el => { el.hidden = !!q && !el.querySelector('.ex-row .grow div').textContent.toLowerCase().includes(q); });
});
document.addEventListener('change', async ev => {
  const t = ev.target.closest('input[data-cact], select[data-cact]');
  if (!t) return;
  if (t.dataset.cact === 'client-prog') { clientUi.pid = t.value; return renderClient(t.dataset.uid); }
  if (t.dataset.cact === 'client-exprog') { clientUi.exProg = t.value; clientUi.ex = null; return refreshExerciseProgress(t.dataset.uid); }
  if (t.dataset.cact === 'share') {
    try { await Backend.setSharing(t.dataset.id, t.checked); await coachLoadLinks(); toast(t.checked ? 'Your trainer can now see your profile and bodyweight' : 'Profile and bodyweight are private again'); }
    catch (e) { t.checked = !t.checked; coachErr(e); }
  } else if (t.dataset.cact === 'trainer-mode') {
    try {
      await Backend.updateMyProfile({ is_trainer: t.checked });
      Coach.me = { ...(Coach.me || {}), is_trainer: t.checked };
      document.body.classList.toggle('is-trainer', t.checked);
      coachFillAccount();
      toast(t.checked ? 'Trainer mode on: see the Clients tab' : 'Trainer mode off');
    } catch (e) { t.checked = !t.checked; coachErr(e); }
  }
});
