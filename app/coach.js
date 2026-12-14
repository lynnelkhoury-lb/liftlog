// =====================================================================================
// Trainers & clients (phase 1: a trainer follows a client's progress, read-only)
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
  return Coach.me;
}
async function coachLoadLinks() {
  Coach.links = Backend.remote ? await Backend.coachLinks() : [];
  return Coach.links;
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
  catch (e) { prompt('Copy this invite link:', url); }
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
          <div class="muted small">Your trainer · since ${esc((l.accepted_at || '').slice(0, 10))} · sees your programs and workouts</div></div>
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
    // current program: the one they set, else the one trained most recently
    const lastByProg = {};
    for (const [k, d] of Object.entries(S.done)) { const pid = k.split('|')[0]; if (/^\d{4}/.test(d) && (!lastByProg[pid] || d > lastByProg[pid])) lastByProg[pid] = d; }
    const cur = prog(S.settings.currentProgram) || [...S.programs].sort((a, b) => (lastByProg[b.id] || '').localeCompare(lastByProg[a.id] || ''))[0] || null;
    let wk = null;
    if (cur && cur.kind !== 'single') { wk = 1; for (let w = 1; w <= (cur.weeks || 5); w++) if (daysFor(cur, w).some(d => S.done[dayKey(cur.id, w, d.id)])) wk = w; }
    return { last, week, prs, cur, wk, programs: S.programs.length };
  });
}
async function loadClientCached(uid, force) {
  const c = Coach.clients[uid];
  if (c && !force && Date.now() - c.at < 60000) return c;
  const r = await Backend.loadClient(uid);
  return (Coach.clients[uid] = { ...r, at: Date.now() });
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
  data.sort((a, b) => ((b.d && clientGlance(b.d.state).last) || '').localeCompare((a.d && clientGlance(a.d.state).last) || ''));
  view.innerHTML = `
    <div class="row" style="margin:4px 0 14px;gap:10px"><div class="large-title grow" style="margin:0">Clients</div>
      <button class="chip on" data-cact="invite" data-as="trainer">${icon('plus', 16)}Invite</button></div>
    ${data.length ? '<div class="clients-grid">' + data.map(({ l, d }) => {
      if (!d) return `<div class="card list-item"><div class="grow"><b>${esc(l.otherName || 'Client')}</b><div class="muted small">Could not load (offline?)</div></div></div>`;
      const g = clientGlance(d.state);
      return `<a class="card client-card" href="#/client/${encodeURIComponent(l.other)}">
        <div class="row" style="gap:12px"><div class="avatar" style="width:44px;height:44px;font-size:16px">${esc(initialsOf(l.otherName))}</div>
          <div class="grow"><div style="font-weight:700;font-size:17px">${esc(l.otherName || 'Client')}</div>
            <div class="muted small">${g.cur ? esc(g.cur.name) + (g.wk ? ` · week ${g.wk} of ${g.cur.weeks || 5}` : '') : 'No program yet'}</div></div>
          ${icon('chevronRight', 18)}</div>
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
    <div class="row" style="justify-content:center;margin-top:14px"><button class="link-btn small" data-cact="enter-code">I have an invite from a client</button></div>`;
}

// ---------- #/client/<id> (trainer): one client's training
const clientUi = { pid: null };
async function renderClient(uid) {
  coachWide(true); setTab('clients'); setTitle('Client', '#/clients');
  if (!Coach.links) { try { await coachLoadLinks(); } catch (e) { /* shown below */ } }
  const l = (Coach.links || []).find(x => x.role === 'trainer' && x.other === uid && x.status === 'active');
  if (!l) { view.innerHTML = '<div class="card empty">This client is not linked with you (any more).</div>'; return; }
  if (!Coach.clients[uid]) view.innerHTML = '<div class="empty"><div class="spinner" role="status" aria-label="Loading"></div>Loading their training…</div>';
  let d;
  try { d = await loadClientCached(uid); } catch (e) { view.innerHTML = '<div class="card empty">Could not load their training. Check your connection.</div>'; return; }
  if (!location.hash.startsWith('#/client/')) return;
  setTitle(l.otherName || 'Client', '#/clients');
  const g = clientGlance(d.state);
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
        <div class="grow"><h2>${esc(l.otherName || 'Client')}</h2><div class="muted small">Your client since ${esc((l.accepted_at || '').slice(0, 10))} · last workout ${esc(agoText(g.last))}</div></div></div>
      <div class="glance card"><div><b class="num">${g.week}</b><span>workouts, last 7 days</span></div><div><b class="num">${g.programs}</b><span>programs</span></div><div><b class="num ${g.prs ? 'pr-num' : ''}">${g.prs}</b><span>PRs, last 2 weeks</span></div></div>
      <div class="cl-cols"><div class="cl-prof">
      ${d.shared ? `<div class="section"><span class="eyebrow">Profile</span><span class="muted tiny">shared by ${esc(firstName(l.otherName) || 'them')}</span></div><div class="card flush">
        ${[['Goal', pr.goal], ['Experience', pr.experience], ['Training days / week', pr.daysPerWeek], ['Age', age(pr.dob) ? age(pr.dob) + ' years' : ''], ['Bodyweight', bw ? `${fmtNum(bw.kg)} kg (${bw.date})` : '']].filter(x => x[1]).map(([k, v]) => `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>`).join('')}
        ${pr.injuries ? `<div class="kv" style="display:block"><span>Injuries / limitations</span><div style="margin-top:4px">${esc(pr.injuries)}</div></div>` : ''}
        ${!pr.goal && !pr.experience && !pr.injuries && !bw ? '<div class="muted small" style="padding:14px 0">Nothing filled in yet.</div>' : ''}</div>`
        : `<div class="muted tiny" style="margin:12px 2px 0">${icon('info', 14)} Their personal profile and bodyweight are private (they can choose to share them).</div>`}
      </div><div class="cl-main">
      <div class="section"><span class="eyebrow">Program progress</span>${p ? `<button class="link-btn small" data-cact="client-pdf" data-uid="${esc(uid)}">${icon('share', 14)} Summary PDF</button>` : ''}</div>
      ${progs.length > 1 ? `<div class="chips-scroll" style="margin-bottom:10px">${progs.map(x => `<button class="chip ${x.id === clientUi.pid ? 'on' : ''}" data-cact="client-prog" data-uid="${esc(uid)}" data-pid="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</div>` : ''}
      <div class="card">${p ? `<div style="font-weight:700;margin-bottom:2px">${esc(p.name)}</div><div class="muted small" style="margin-bottom:10px">${esc(styleOf(p).short)} · top set each week (weight × reps)</div>${matrix}` : '<div class="muted small">No programs yet.</div>'}</div>
      </div><div class="cl-recent">
      <div class="section"><span class="eyebrow">Recent workouts</span></div>
      <div class="card">${recent || '<div class="muted small">No workouts marked done yet.</div>'}</div>
      </div></div>
      <div class="row" style="justify-content:center;margin:18px 0 6px;gap:8px">
        <button class="link-btn small" data-cact="client-refresh" data-uid="${esc(uid)}">Refresh</button>
        <button class="link-btn small" data-cact="client-report" data-uid="${esc(uid)}">Full report PDF</button></div>`;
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

// ---------- actions (own attribute so they never clash with app.js's data-act)
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-cact]');
  if (!t || t.matches('input')) return;
  const a = t.dataset.cact;
  if (a === 'invite') newInvite(t.dataset.as);
  else if (a === 'share-invite') shareInvite(t.dataset.code, t.dataset.as);
  else if (a === 'enter-code') enterInviteCode();
  else if (a === 'cancel-invite') {
    if (!confirm('Cancel this invite? The link will stop working.')) return;
    try { await Backend.cancelInvite(t.dataset.id); await coachLoadLinks(); location.hash.startsWith('#/clients') ? renderClients() : coachFillAccount(); } catch (e) { coachErr(e); }
  } else if (a === 'end-link') {
    const who = t.dataset.name || 'your trainer';
    if (!confirm(`Remove ${who}? They will immediately stop seeing your training. You can invite them again later.`)) return;
    try { await Backend.endLink(t.dataset.id); await coachLoadLinks(); coachFillAccount(); toast(`${who} removed`); } catch (e) { coachErr(e); }
  } else if (a === 'accept-invite') { t.disabled = true; await acceptInvite(t.dataset.code, t.dataset.from); t.disabled = false; }
  else if (a === 'decline-invite') location.hash = '#/';
  else if (a === 'client-prog') { clientUi.pid = t.dataset.pid; renderClient(t.dataset.uid); }
  else if (a === 'client-refresh') { delete Coach.clients[t.dataset.uid]; renderClient(t.dataset.uid); }
  else if (a === 'client-pdf') clientPdf(t.dataset.uid, true);
  else if (a === 'client-report') clientPdf(t.dataset.uid, false);
});
document.addEventListener('change', async ev => {
  const t = ev.target.closest('input[data-cact]');
  if (!t) return;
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
