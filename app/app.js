/* Lift Log — workout tracker with per-user accounts. */
'use strict';

const LB = 0.45359237;
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const today = () => new Date().toISOString().slice(0, 10);
const fmtNum = n => (Math.round(n * 10) / 10).toString();
// All icons come from icons.js (one stroke family); these are the shared shortcuts
const ICON_CHECK = icon('check', 16, 'ic-bold');
const ICON_CHEV = icon('chevronRight', 16);
const ICON_TRASH = icon('trash', 18);
const ICON_MORE = icon('more', 20);
// the Level up mark (a barbell bent into an up arrow), same as the app icon
const ICON_LOGO = '<svg viewBox="0 0 120 120" width="28" height="28" aria-hidden="true"><g transform="translate(60 60) scale(.84) translate(-60 -65)" fill="currentColor"> <path d="M33.5 68.5 60 42l26.5 26.5" fill="none" stroke="currentColor" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/> <rect x="24" y="59" width="10" height="30" rx="4" transform="rotate(-45 29 74)"/> <rect x="16.5" y="69.5" width="6" height="18" rx="3" transform="rotate(-45 19.5 78.5)" /> <rect x="86" y="59" width="10" height="30" rx="4" transform="rotate(45 91 74)"/> <rect x="97.5" y="69.5" width="6" height="18" rx="3" transform="rotate(45 100.5 78.5)"/> </g></svg>';

function toast(msg) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
}

// =====================================================================================
// State + sync (one private data document per user)
// =====================================================================================
function blank() {
  return {
    programs: [], logs: {}, done: {}, weekNotes: {}, skipped: {},
    profile: { name: '', dob: '', sex: '', heightCm: '', goal: '', experience: '', trainer: '', daysPerWeek: '', injuries: '', unit: 'kg' },
    bodyweight: [],
    settings: { currentProgram: null, weekByProgram: {}, lastBackup: null },
    updatedAt: null,
  };
}
function normalize(s) {
  const b = blank();
  s = s || {};
  return { ...b, ...s, profile: { ...b.profile, ...(s.profile || {}) }, settings: { ...b.settings, ...(s.settings || {}) },
    done: s.done || {}, logs: s.logs || {}, weekNotes: s.weekNotes || {}, skipped: s.skipped || {}, programs: s.programs || [], bodyweight: s.bodyweight || [] };
}
let S = blank();
const sync = { status: 'synced', timer: null, retry: null };
const cacheKey = () => 'liftlog:cache:' + Backend.user().id;

function readCache() { try { return JSON.parse(localStorage.getItem(cacheKey()) || 'null'); } catch (e) { return null; } }
function writeCache(dirty) {
  if (typeof VIEWING !== 'undefined' && VIEWING) return;
  const c = readCache() || {};
  try { localStorage.setItem(cacheKey(), JSON.stringify({ state: S, dirty, syncedAt: dirty ? c.syncedAt || null : S.updatedAt })); }
  catch (e) { toast('Phone storage is full — could not save offline copy'); }
}
async function loadUserData() {
  const cached = readCache();
  let remote = null, offline = false;
  try { remote = await Backend.loadData(); } catch (e) { offline = true; }
  if (cached && cached.dirty && (!remote || !remote.updatedAt || cached.state.updatedAt > remote.updatedAt)) {
    S = normalize(cached.state);
    // unsynced changes on this phone win, except programs a trainer sent or changed meanwhile
    for (const rp of (remote && remote.data && remote.data.programs) || []) {
      if (!rp.from || !rp.trainerAt) continue;
      const i = S.programs.findIndex(x => x.id === rp.id);
      if (i < 0) S.programs.push(rp); else if ((S.programs[i].trainerAt || '') < rp.trainerAt) S.programs[i] = rp;
    }
    setSync('pending'); pushSoon(0);
  } else if (remote) {
    S = normalize(remote.data); S.updatedAt = remote.updatedAt; writeCache(false); setSync('synced');
  } else if (cached) {
    S = normalize(cached.state); setSync(offline ? 'offline' : 'synced');
  } else {
    S = blank(); setSync(offline ? 'offline' : 'synced');
  }
  if (!S.profile.name && Backend.user().name) S.profile.name = Backend.user().name;
  coachDropRemoved();
  currentMap();  // convert older single-current data
  sync.loadedAt = Date.now();
}
// Coming back to the app after a while: pick up what a trainer sent (not mid-workout or mid-edit)
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !Backend.remote || !Backend.user() || Date.now() - (sync.loadedAt || 0) < 120000) return;
  if (/^#\/(day|build|client|clients|invite)\b/.test(location.hash) || document.querySelector('.sheet-bg')) return;
  const c = readCache(); if (c && c.dirty) return;
  const before = JSON.stringify(S.programs);
  const curBefore = JSON.stringify(S.settings.currentBySource || {}) + S.settings.currentProgram;
  await loadUserData(); await coachApplyCurrent();
  if (JSON.stringify(S.programs) !== before || JSON.stringify(S.settings.currentBySource || {}) + S.settings.currentProgram !== curBefore) route();
});
function save() {
  if (typeof VIEWING !== 'undefined' && VIEWING) return;  // showing a client's training (read-only)
  S.updatedAt = new Date().toISOString();
  writeCache(true);
  setSync('pending');
  pushSoon(1200);
}
function pushSoon(ms) { clearTimeout(sync.timer); sync.timer = setTimeout(push, ms); }
async function push(keepalive) {
  if (!Backend.user()) return;
  const c = readCache();
  if (!c || !c.dirty) return;
  try {
    await Backend.saveData(S, S.updatedAt, keepalive);
    writeCache(false); setSync('synced');
  } catch (e) {
    if (/sign in again/i.test(e.message)) { toast(e.message); return showAuth('signin'); }
    setSync('offline');
    clearTimeout(sync.retry); sync.retry = setTimeout(() => push(), 30000);
  }
}
function setSync(st) {
  sync.status = st;
  const el = $('#sync');
  if (!el) return;
  const label = { synced: Backend.remote ? 'Synced' : 'Saved', pending: 'Saving…', offline: 'Offline' }[st];
  el.className = 'sync ' + (st === 'synced' ? '' : st);
  el.innerHTML = `<i></i>${label}`;
}
window.addEventListener('online', () => push());
document.addEventListener('visibilitychange', () => { if (document.hidden) push(true); });

// =====================================================================================
// Exercise naming + categories
// =====================================================================================
function norm(n) {
  return n.toLowerCase().replace(/['’]/g, '').replace(/&/g, ' and ').replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\bdbs?\b/g, 'dumbbell').replace(/\bdumbbells\b/g, 'dumbbell')
    .replace(/\s+/g, ' ').trim();
}
const ALIASES = {
  'dumbbell romanian deadlift': 'Romanian Deadlift', 'romanian deadlift': 'Romanian Deadlift',
  'cable kickbacks': 'Cable Glute Kickback', 'cable glute kickback': 'Cable Glute Kickback', 'standing cable glute kickbacks': 'Cable Glute Kickback',
  'dumbbell bulgarian split squat': 'Bulgarian Split Squat', 'bulgarian split squat': 'Bulgarian Split Squat',
  'dumbbell shoulder press': 'Dumbbell Shoulder Press',
  'hammer dumbbell curl': 'Hammer Curl', 'hammer curl': 'Hammer Curl', 'hammer curls': 'Hammer Curl',
  'pull ups': 'Pull-Ups', 'pullups': 'Pull-Ups',
  'vertical box jumps': 'Box Jumps', 'box jumps': 'Box Jumps',
  'good mornings': 'Barbell Good Morning', 'barbell good mornings': 'Barbell Good Morning', 'barbell good morning': 'Barbell Good Morning',
  'chest supported dumbbell row': 'Chest-Supported Dumbbell Row', 'incline chest supported dumbbell row': 'Chest-Supported Dumbbell Row',
  'sandbag walking lunges': 'Sandbag Lunges', 'sandbag lunges': 'Sandbag Lunges',
  'battle rope': 'Battle Ropes', 'battle ropes': 'Battle Ropes',
  'lateral side lunges': 'Side Lunges', 'dumbbell side lunges': 'Side Lunges',
  'farmers carry': "Farmer's Carry",
  'banded side walks': 'Banded Side Walks', 'banded shuffle walk': 'Banded Side Walks', 'banded lateral walks': 'Banded Side Walks',
  'dumbbell step ups': 'Dumbbell Step-Ups',
  'face pull': 'Face Pulls', 'face pulls': 'Face Pulls',
  'leg curl': 'Leg Curls', 'leg curls': 'Leg Curls',
};
const canonName = n => ALIASES[norm(n)] || n;
const exKey = n => norm(canonName(n));

const CATEGORIES = [
  { id: 'legs', name: 'Glutes & Legs' },
  { id: 'back', name: 'Back' },
  { id: 'chest', name: 'Chest' },
  { id: 'shoulders', name: 'Shoulders' },
  { id: 'arms', name: 'Arms' },
  { id: 'core', name: 'Core' },
  { id: 'cardio', name: 'Conditioning' },
  { id: 'other', name: 'Other' },
];
const CAT_RULES = [
  ['core', /crunch|plank|v ups|dead bug|russian|flutter|leg raise|knee raise|pallof|hollow|heel touch|woodchop|mountain climb|bear|ghd isometric|reach out/],
  ['cardio', /run|sprint|bike|rowing machine|ski erg|sled|battle rope|burpee|jump rope|wall ball|carry|assault|treadmill|incline walk|bicycle|step over|jump over|slam|throw|thruster|snatch|running/],
  ['arms', /curl(?!s? leg)|tricep|pushdown|(?<!hip |back |leg )extension(?! leg)/],
  ['legs', /squat|lunge|step up|step down|hip thrust|glute|rdl|deadlift|good morning|leg press|leg extension|leg curl|kickback|abduct|frog|bridge|calf|wall sit|box jump|skater|pogo|broad jump|pull through|hip extension|side walk|swing|box step/],
  ['back', /pull up|chin up|row|pulldown|dead hang|back extension|hyperextension/],
  ['shoulders', /shoulder|lateral raise|face pull|rear delt|push press|wall angel|neutral press/],
  ['chest', /push up|chest press|bench/],
];
function categoryOf(name) {
  const n = norm(canonName(name));
  for (const [id, re] of CAT_RULES) if (re.test(n)) return id;
  return 'other';
}

// =====================================================================================
// Program helpers
// =====================================================================================
const programs = () => S.programs.filter(p => p.kind !== 'single').sort((a, b) => b.order - a.order);
const singleLast = p => Math.max(0, ...(p.sessions || []).map(s => s.at || 0));
const singles = () => S.programs.filter(p => p.kind === 'single').sort((a, b) => singleLast(b) - singleLast(a) || (b.addedAt || '').localeCompare(a.addedAt || ''));
const prog = id => S.programs.find(p => p.id === id);
function variantFor(p, week) { let v = p.variants[0]; for (const x of p.variants) if (x.fromWeek <= week) v = x; return v; }
const daysFor = (p, week) => variantFor(p, week).days;
const logKey = (pid, week, did, eid) => `${pid}|${week}|${did}|${eid}`;
const dayKey = (pid, week, did) => `${pid}|${week}|${did}`;
const sortIdx = (pid, week) => {
  const p = prog(pid);
  if (p && p.kind === 'single') { const s = (p.sessions || []).find(x => x.n == week); return s ? s.at : 0; }  // one-off: placed in time
  return (p ? p.order : 0) * 100 + Number(week);
};

// Current programs: one per source (the client's own, and one from each trainer), so a trainer's
// program never knocks out yours or another trainer's. settings.currentBySource = { self|trainerId: { pid, at } }.
// settings.currentProgram is just which one the Workout tab is showing.
const sourceOf = p => (p && p.from && p.from.id) || 'self';
function currentMap() {
  const st = S.settings;
  if (!st.currentBySource) {  // older data: one current program
    st.currentBySource = {};
    const p = prog(st.currentProgram);
    if (p && p.kind !== 'single') st.currentBySource[sourceOf(p)] = { pid: p.id, at: st.currentSetAt || '' };
  }
  return st.currentBySource;
}
function currents() {  // current programs, own first, then trainers' in the order they were chosen
  const m = currentMap();
  return Object.entries(m).map(([src, x]) => ({ src, at: x.at, p: prog(x.pid) })).filter(x => x.p && sourceOf(x.p) === x.src)
    .sort((a, b) => (a.src === 'self' ? -1 : b.src === 'self' ? 1 : (a.at || '').localeCompare(b.at || ''))).map(x => x.p);
}
const isCurrent = pid => currents().some(p => p.id === pid);
function setCurrent(pid, at) {  // make it current for its source (replacing only that source's) and show it
  const p = prog(pid); if (!p) return;
  if (p.kind !== 'single') currentMap()[sourceOf(p)] = { pid, at: at || new Date().toISOString() };
  S.settings.currentProgram = pid;
}
function forgetCurrent(pid) {
  const m = currentMap();
  for (const k of Object.keys(m)) if (m[k].pid === pid) delete m[k];
  if (S.settings.currentProgram === pid) S.settings.currentProgram = null;
}
function currentProgram() {
  let p = prog(S.settings.currentProgram);
  if (!p) { p = currents()[0] || programs()[0]; if (p) S.settings.currentProgram = p.id; }
  return p;
}
function currentWeek(p) {
  const w = S.settings.weekByProgram[p.id];
  if (w) return w;
  const wd = weekByDate(p);  // dated program: follow the calendar
  if (wd != null) return Math.min(Math.max(wd, 1), p.weeks || 5);
  for (let i = 1; i <= (p.weeks || 5); i++) if (!weekDone(p, i)) return i;
  return p.weeks || 5;
}
const isDayDone = (pid, week, did) => !!S.done[dayKey(pid, week, did)];
// skipped on purpose, with a reason the trainer can see: { reason, note, at }. Done wins over skipped.
const skipOf = (pid, week, did) => { const k = dayKey(pid, week, did); return !S.done[k] && (S.skipped || {})[k] || null; };
const isDaySettled = (pid, week, did) => isDayDone(pid, week, did) || !!skipOf(pid, week, did);
function weekStatus(p, week) {
  const req = daysFor(p, week);
  const n = req.filter(d => isDayDone(p.id, week, d.id)).length, sk = req.filter(d => skipOf(p.id, week, d.id)).length;
  return { done: n, skipped: sk, total: req.length, complete: req.length > 0 && n + sk === req.length };
}
const weekDone = (p, week) => weekStatus(p, week).complete;
// Training style: the user's choice if they set one, otherwise the rule-based prediction (trainstyle.js)
const styleCache = new WeakMap();
function styleOf(p) {
  let pred = styleCache.get(p);
  if (!pred) { pred = TrainStyle.predict(p); styleCache.set(p, pred); }
  if (p.style && TrainStyle.STYLES[p.style]) return { ...pred, ...TrainStyle.STYLES[p.style], id: p.style, manual: true, predicted: pred };
  return { ...pred, predicted: pred };
}
function programWeeksDone(p) { let n = 0; for (let w = 1; w <= (p.weeks || 5); w++) if (weekDone(p, w)) n++; return n; }

function plannedSetCount(day, ex) {
  const n = parseInt(ex.sets);
  if (n > 0) return Math.min(n, 10);
  if (day.kind === 'circuit') return parseInt(day.rounds) || 3;
  return 1;
}
function entryHasData(e) {
  return !!e && ((e.sets || []).some(s => (s.w !== '' && s.w != null) || (s.r !== '' && s.r != null)) || !!(e.note || '').trim());
}
const toKg = (v, unit) => unit === 'lb' ? v * LB : v;
function maxKg(e) {
  let m = null;
  for (const s of (e && e.sets) || []) { const v = parseFloat(s.w); if (!isNaN(v) && v > 0) m = Math.max(m || 0, toKg(v, e.unit)); }
  return m;
}
function est1RM(e) {
  let m = null;
  for (const s of (e && e.sets) || []) {
    const w = parseFloat(s.w), r = parseInt(s.r);
    if (!isNaN(w) && w > 0 && r > 0 && r <= 15 && /^\s*\d+\s*$/.test(s.r)) m = Math.max(m || 0, toKg(w, e.unit) * (1 + r / 30));
  }
  return m;
}
function volumeKg(e) {
  let v = 0, any = false;
  for (const s of (e && e.sets) || []) {
    const w = parseFloat(s.w), r = parseInt(s.r);
    if (!isNaN(w) && w > 0 && r > 0) { v += toKg(w, e.unit) * r * (e.each ? 2 : 1); any = true; }
  }
  return any ? v : null;
}
function fmtEntry(e) {
  if (!e) return '';
  const parts = [];
  const ws = (e.sets || []).map(s => s.w).filter(w => w !== '' && w != null);
  const rs = (e.sets || []).map(s => s.r).filter(r => r !== '' && r != null);
  if (ws.length) parts.push(`${ws.join(' · ')} ${e.unit || 'kg'}${e.each ? ' ×2' : ''}`);
  if (rs.length) parts.push(`${ws.length ? 'reps ' : ''}${rs.join(' · ')}`);
  if (e.note) parts.push(e.note);
  return parts.join(' — ');
}
// Timed sets: "45s", "1 min", "0:30", "30''" -> seconds (0 if the plan isn't a time)
// A plan that starts with a rep count is reps, even if it mentions a pause or hold: "10 (2s hold)", "8 w/ 3s pause"
const REP_COUNT = /^\d+(?:\s*[-–]\s*\d+)?(?!\s*(?:[\d.:'"’”\-–]|s\b|secs?\b|seconds?\b|mins?\b|minutes?\b))/;
function timedSecs(txt) {
  let t = String(txt || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim();
  t = t.replace(/^\d+\s*[x×]\s*/, '');  // "3 x 30s": the time per set
  if (REP_COUNT.test(t) || /pause|tempo/.test(t)) return 0;  // a pause is part of a rep, not the set's time
  return /\d\s*(s|sec|secs|seconds|min|mins|minutes)\b|\d\s*:\s*\d\d|\d\s*['"’”]/.test(t) ? parseRest(t.replace(/^[^\d]+/, '')) : 0;
}
const isHoldName = name => /hang|plank|hold|wall sit|l-sit|hollow|dead bug hold|isometric/i.test(name) && !/tap|drag|jack|walk|raise|pull|row/i.test(name);
const fmtSecs = n => n < 60 ? `${n}s` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
function parseRest(r) {                              // "90s", "2 min", "1:30", "1'30\"", "1 min 30s" -> seconds
  r = String(r || '').toLowerCase().replace(/[’‘`´]/g, "'").replace(/[”“]|''/g, '"');
  let m = r.match(/(\d+)\s*:\s*(\d{1,2})/); if (m) return +m[1] * 60 + +m[2];
  m = r.match(/^\s*(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*(?:'|min)/); if (m) return Math.round(+m[1] * 60);  // "2-3 min": the shorter rest
  m = r.match(/(\d+(?:\.\d+)?)\s*(?:'|min\w*)\s*(?:(\d+)\s*(?:"|s\w*)?)?/); if (m) return Math.round(+m[1] * 60) + (+m[2] || 0);
  const n = parseFloat(r); return isNaN(n) ? 0 : n;
}

// =====================================================================================
// Analytics
// =====================================================================================
function historyFor(key) {
  const out = [];
  for (const [k, e] of Object.entries(S.logs)) {
    if (!entryHasData(e) || exKey(e.name) !== key) continue;
    const [pid, week, did, eid] = k.split('|');
    out.push({ k, pid, week: +week, did, eid, e, p: prog(pid), idx: sortIdx(pid, week) });
  }
  return out.sort((a, b) => a.idx - b.idx || a.did.localeCompare(b.did));
}
function allExercises() {
  const map = new Map();
  for (const [k, e] of Object.entries(S.logs)) {
    if (!entryHasData(e)) continue;
    const key = exKey(e.name);
    if (!map.has(key)) map.set(key, { key, name: canonName(e.name), cat: categoryOf(e.name) });
  }
  return [...map.values()].map(x => {
    const h = historyFor(x.key);
    const pts = h.map(s => ({ s, v: maxKg(s.e) })).filter(o => o.v != null);
    const first = pts.length ? pts[0].v : null, best = pts.length ? Math.max(...pts.map(o => o.v)) : null;
    const last = h[h.length - 1];
    return { ...x, h, pts, first, best, sessions: h.length, lastIdx: last ? last.idx : 0, last,
      gain: first && best && pts.length > 1 ? (best - first) / first : null };
  });
}
function prEvents() {
  const events = [];
  const byKey = new Map();
  for (const [k, e] of Object.entries(S.logs)) {
    if (!entryHasData(e)) continue;
    const key = exKey(e.name);
    (byKey.get(key) || byKey.set(key, []).get(key)).push(k);
  }
  for (const key of byKey.keys()) {
    let best = null;
    for (const s of historyFor(key)) {
      const m = maxKg(s.e);
      if (m == null) continue;
      if (best != null && m > best + 0.01) events.push({ ...s, v: m, prev: best, name: canonName(s.e.name) });
      best = Math.max(best || 0, m);
    }
  }
  return events.sort((a, b) => b.idx - a.idx);
}
function previousEntry(pid, week, did, eid, name) {
  for (let w = week - 1; w >= 1; w--) {
    const e = S.logs[logKey(pid, w, did, eid)];
    if (entryHasData(e)) return { e, pid, week: w, sameProgram: true };
  }
  const cur = sortIdx(pid, week);
  const h = historyFor(exKey(name)).filter(x => x.idx < cur);
  const x = h[h.length - 1];
  return x ? { e: x.e, pid: x.pid, week: x.week, sameProgram: x.pid === pid } : null;
}
function isPR(pid, week, e) {
  const m = maxKg(e); if (m == null) return false;
  const cur = sortIdx(pid, week);
  const prev = historyFor(exKey(e.name)).filter(x => x.idx < cur).map(x => maxKg(x.e)).filter(v => v != null);
  return prev.length > 0 && m > Math.max(...prev) + 0.01;
}

// =====================================================================================
// Coach: rule-based progression tips (progressive overload / double progression)
// =====================================================================================
const num = s => { const v = parseFloat(String(s).replace(',', '.')); return isNaN(v) ? null : v; };
const nice = v => fmtNum(Math.round(v * 2) / 2);   // round to 0.5
function parseTime(s) {                              // "5:21" -> 321 s, "1min30" -> 90, "45s" -> 45
  s = String(s || '').toLowerCase().trim();
  let m = s.match(/^(\d+):(\d{1,2})$/); if (m) return +m[1] * 60 + +m[2];
  m = s.match(/^(?:(\d+)\s*min)?\s*(?:(\d+)\s*s(?:ec)?)?$/); if (m && (m[1] || m[2])) return (+m[1] || 0) * 60 + (+m[2] || 0);
  return null;
}
const fmtTime = t => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
// Planned reps -> per-set targets ("12/10/10/8"), a range ("12-15"), or a single number ("10/Leg")
function repTargets(reps, n) {
  const r = String(reps || '');
  if (/max|failure/i.test(r)) return { max: true };
  const per = r.split('/').map(x => parseInt(x)).filter(x => x > 0);
  if (per.length > 1 && !/leg|side|arm|each/i.test(r)) return { per, pyramid: per[0] > per[per.length - 1] };
  const range = r.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/i);
  if (range) return { min: +range[1], top: +range[2] };
  const one = parseInt(r);
  return one > 0 ? { min: one, top: one } : {};
}
function increment(e, kg, cat, sty) {
  if (sty === 'olympic') return e.unit === 'lb' ? 2.5 : kg < 40 ? 1 : 2;   // small, technique-friendly jumps
  if (e.unit === 'lb') return 5;
  if (e.each) return kg < 10 ? 1 : 2.5;          // dumbbells: next pair up
  if (cat === 'legs' && kg >= 40) return 5;       // big lower-body lifts
  return 2.5;                                     // barbell / cable / machine
}
// Calisthenics: the next harder variation instead of adding weight
const HARDER = [
  [/pull ?ups?|chin ?ups?/i, 'slow 3–4 s negatives, then archer or weighted pull-ups'],
  [/push ?ups?/i, 'feet-elevated, archer or deficit push-ups'],
  [/\bdips?\b/i, 'weighted dips (belt or backpack)'],
  [/squat|lunge/i, 'Bulgarian split squats, shrimp squats or pistols'],
  [/knee raise/i, 'straight-leg raises, then toes-to-bar'],
  [/leg raise/i, 'toes-to-bar or L-sit leg raises'],
  [/plank/i, 'long-lever or RKC plank (squeeze everything for shorter sets)'],
  [/v ?ups?|sit ?ups?|crunch/i, 'slower reps with a 2 s pause, or hold a light plate'],
  [/hollow/i, 'hollow rocks or arms-overhead hollow hold'],
  [/row/i, 'feet-elevated or one-arm inverted rows'],
];
const harderFor = name => (HARDER.find(([re]) => re.test(name)) || [null, 'a harder variation, slower tempo or a weight vest'])[1];
const STATION = /sled|wall ball|sandbag|carry|farmer|thruster|burpee/i;
const isCondDay = day => day.exercises.length > 0 && day.exercises.filter(e => categoryOf(e.name) === 'cardio').length / day.exercises.length >= 0.5;
// One-line guidance for a whole workout, by training type and kind of day
function dayTip(p, day) {
  const st = styleOf(p), sty = st.id;
  const names = day.exercises.map(e => e.name).join(' ');
  const condDay = isCondDay(day);
  const coreDay = day.exercises.length && day.exercises.filter(e => categoryOf(e.name) === 'core').length / day.exercises.length >= 0.5;
  if (coreDay) return 'Core: quality over speed. Keep ribs down and lower back flat, then add reps or seconds each week.';
  if (condDay) return {
    hybrid: 'Race practice: run at a pace you can hold, move straight into each station and avoid breaking sets. Write your total time in the notes to beat it next week.',
    hiit: 'Work hard, rest exactly as planned. Next time do more work in the same time or cut rest by 10–15 s.',
    endurance: 'Keep most of this easy enough to talk. Add distance or time gradually, about 10% a week.',
  }[sty] || 'Conditioning: steady, repeatable effort. Aim to keep every round about the same speed, then get faster week to week.';
  if (sty === 'snc') return 'S&C: do the jumps and throws fresh and fast (full rest, stop if they slow down). On lifts leave 2 reps in reserve so speed stays high.';
  const plyo = /jump|bound|pogo|slam|throw/i.test(names) && sty !== 'olympic' ? 'Do the jumps/throws first while fresh: fast reps, full rest. ' : '';
  return plyo + ({
    hypertrophy: 'Hypertrophy: take sets to 1–2 reps short of failure, control the lowering (2–3 s) and rest 60–120 s. Add reps first, then weight.',
    strength: 'Strength: rest 2–3 min on the main lifts, leave 1–2 reps in reserve and keep every rep crisp. Small weight jumps, often.',
    powerlifting: 'Powerlifting: rest 3–5 min on squat, bench and deadlift, keep 1–2 reps in reserve, and stop a set if bar speed drops sharply.',
    olympic: 'Weightlifting: every rep fast with clean positions. Miss two in a row? Drop 5–10% and rebuild.',
    hybrid: 'Hybrid: lift with 2 reps in reserve. Your circuit days also tire your legs, so don’t grind lifts to failure.',
    calisthenics: 'Calisthenics: strict form and full range. When you hit the top of the rep range, move to a harder variation.',
    hiit: 'Keep the effort high but form clean. Shorter rest beats heavier weights here.',
    endurance: 'Strength work supports your running: moderate weights, 2–3 reps in reserve, no need to go to failure.',
    mobility: 'Move slowly into each position and breathe. Progress by holding longer or going a bit deeper.',
  }[sty] || '');
}
// Returns { status, title, text, weights? } or null
function recommend(p, week, day, ex) {
  const key = exKey(ex.name), cat = categoryOf(ex.name);
  const sty = styleOf(p).id;
  const heavyStyle = ['strength', 'powerlifting', 'olympic'].includes(sty);
  const condStyle = ['hybrid', 'hiit', 'snc', 'endurance'].includes(sty);
  const cur = sortIdx(p.id, week);
  const h = historyFor(key).filter(x => x.idx < cur);
  if (!h.length) {
    const loaded = /weighted|cable|dumbbell|barbell|kettlebell|machine|medicine ball|band/i.test(ex.name);
    const timed = !loaded && (/hang|plank|hold|wall sit/i.test(ex.name) && !/tap|drag|jack|walk|raise|pull/i.test(ex.name) && !REP_COUNT.test(String(ex.reps || '').trim()) || timedSecs(ex.reps) > 0);
    const bw = !loaded && (sty === 'calisthenics' && !/leg press|machine|smith/i.test(ex.name)) || !loaded && /pistol|air squat|muscle ?ups?|handstand|l-?sit|lever|nordic|plank|crunch|v-?ups?|sit-?ups?|knee raise|leg raise|heel touch|hollow|push-?ups?|pull-?ups?|chin-?ups?|dips?\b|burpee|mountain climber|bird dog|dead ?bug|flutter|scissor|russian twist|bicycle/i.test(ex.name);
    if (timed) return { status: 'new', title: 'First time', text: 'Tap the lime play button to time each set: the time is logged for you, then your rest starts. Leave weight empty. Next time I’ll give you a time to beat.' };
    if (bw) return { status: 'new', title: 'First time', text: 'Bodyweight: log the reps you get each set in the reps box and leave weight empty. Next time I’ll tell you how to progress.' };
    const rir = heavyStyle || condStyle ? '2' : '1–2';
    return { status: 'new', title: 'First time', text: `Pick a weight that leaves ${rir} reps in the tank on the last set${heavyStyle ? ' and moves fast' : ''}, then log it. Next time I’ll tell you when to go up.` };
  }
  const last = h[h.length - 1], e = last.e;
  const fromOther = last.pid !== p.id ? ` (from ${last.p ? last.p.name : 'an earlier program'})` : '';
  const sets = (e.sets || []).filter(s => s.w !== '' || s.r !== '');
  const note = e.note || '';
  const hard = /hard|fail|couldn|struggl|pain|heavy for/i.test(note);
  const plannedN = plannedSetCount(day, ex);
  const tgt = repTargets(ex.reps, plannedN);

  // --- timed conditioning (runs/rows: lower is better) and distance sprints (higher is better)
  const times = sets.map(s => parseTime(s.r)).filter(v => v != null && v > 0);
  if (times.length && /run|row|ski|bike|walk|carry/i.test(ex.name) && !/sprint/i.test(ex.name) && !num(sets[0].w)) {
    const avg = times.reduce((a, b) => a + b, 0) / times.length, best = Math.min(...times);
    return { status: 'up', title: 'Beat your pace', text: `Last time averaged ${fmtTime(avg)} per round (best ${fmtTime(best)}). Aim for ≈${fmtTime(avg - Math.max(2, avg * 0.015))} on average, and keep the rounds even.` };
  }
  if (/sprint/i.test(ex.name)) {
    const d = sets.map(s => parseInt(s.r)).filter(v => v > 0);
    if (d.length) return { status: 'up', title: 'Go further', text: `Best was ${Math.max(...d)} m. Aim for +10 m on each round.` };
  }
  // --- holds (dead hang, plank, wall sit) measured in time
  const isHold = /hang|plank|hold|wall sit/i.test(ex.name);
  if (isHold && times.length && !num(sets[0].w)) {
    const best = Math.max(...times);
    return { status: 'up', title: 'Hold longer', text: `Best hold was ${fmtTime(best)}. Add 5–10 s to every set (aim ${fmtTime(best + 5)}+).` };
  }

  const ws = sets.map(s => num(s.w)).filter(v => v != null && v > 0);
  // --- race / circuit stations (sled, wall balls, sandbag, carries) in conditioning-style programs: speed first
  if (STATION.test(ex.name) && isCondDay(day)) {
    if (ws.length) {
      const t = Math.max(...ws), u = e.unit || 'kg', step = increment(e, toKg(t, u), cat, sty);
      return { status: hard ? 'hold' : 'up', title: hard ? `Hold ${fmtNum(t)} ${u}` : 'Move faster', weights: Array(plannedSetCount(day, ex)).fill(nice(t)),
        text: `Last time${fromOther}: ${ws.map(fmtNum).join(' · ')} ${u}. ${hard ? 'It felt hard, so keep the load and smooth out the pace.' : `In ${styleOf(p).short} training the goal is getting through the station faster without breaking. Once it feels smooth and unbroken, go up ${fmtNum(step)} ${u}.`}` };
    }
    const rs = sets.map(s => s.r).filter(Boolean);
    if (rs.length && !rs.some(r => parseTime(r))) return { status: 'up', title: 'Fewer breaks', text: `Last time: ${rs.join(' · ')}. Do the same work with fewer pauses: aim to go unbroken, or split it into 2 big chunks.` };
  }
  // --- bodyweight / reps-only
  if (!ws.length) {
    const rs = sets.map(s => s.r).filter(Boolean);
    const assisted = rs.filter(r => /a/i.test(r));
    if (assisted.length) {
      const total = rs.reduce((a, r) => a + (parseInt((r.match(/(\d+)\s*a/i) || [])[1]) || 0), 0);
      return { status: 'up', title: 'Fewer assisted reps', text: `Last time: ${rs.join(' · ')} (${total} assisted). Turn 1 assisted rep per set into a full rep. Strength comes from those last hard reps.` };
    }
    const reps = rs.map(r => parseInt(r)).filter(v => v > 0);
    if (reps.length) {
      const goal = tgt.top || (tgt.per ? Math.max(...tgt.per) : null);
      if (goal && Math.min(...reps) >= goal) {
        if (sty === 'calisthenics') return { status: 'up', title: 'Next variation', text: `You hit ${reps.join(' · ')}, the top of the range. Progress to ${harderFor(ex.name)}, and build the reps back up.` };
        if (sty === 'hiit' || sty === 'hybrid' && day.kind === 'circuit') return { status: 'up', title: 'Go faster', text: `You hit ${reps.join(' · ')}, the full target. Keep the reps and finish them faster, or cut 10 s of rest.` };
        return { status: 'up', title: 'Make it harder', text: `You hit ${reps.join(' · ')}, the top of the range. Add load (vest or dumbbell), or slow the lowering to 3–4 s.` };
      }
      if (sty === 'calisthenics') return { status: 'up', title: 'Add a rep', text: `Last time ${reps.join(' · ')}. Aim for +1 rep on each set with strict form${goal ? `. At ${goal} on every set, move to ${harderFor(ex.name)}` : ''}.` };
      return { status: 'up', title: 'Add a rep', text: `Last time ${reps.join(' · ')}. Aim for +1 rep on each set${goal ? ` until you reach ${goal}` : ''}.` };
    }
    if (/band/i.test(note)) return { status: 'hold', title: 'Band progression', text: `Last time: ${note}. When every rep feels easy with full squeeze, move to the next stronger band.` };
    return null;
  }

  // --- weighted exercises: double progression
  const top = Math.max(...ws);
  const unit = e.unit || 'kg';
  const kgTop = toKg(top, unit);
  const inc = increment(e, kgTop, cat, sty);
  const pyramidPlan = !!(tgt.per && tgt.pyramid);
  // In strength-type programs a top set plus lighter back-off sets is normal, so don't ask to level them
  const uneven = !pyramidPlan && !heavyStyle && ws.length > 1 && Math.min(...ws) < top;
  // reps achieved? (if reps were logged)
  const repNums = sets.map(s => /^\s*\d+\s*$/.test(s.r) ? +s.r : null);
  let missed = false;
  if (repNums.some(v => v != null)) {
    repNums.forEach((r, i) => {
      if (r == null) return;
      const need = tgt.per ? tgt.per[i] || tgt.per[tgt.per.length - 1] : tgt.min;
      if (need && r < need) missed = true;
    });
  }
  // how many sessions in a row at this top weight, and was the last one a new weight?
  let streak = 0;
  for (let i = h.length - 1; i >= 0; i--) {
    const m = maxKg(h[i].e);
    if (m == null) continue;
    if (Math.abs(m - kgTop) < 0.01) streak++; else break;
  }
  const prevTop = (() => { for (let i = h.length - 1 - streak; i >= 0; i--) { const m = maxKg(h[i].e); if (m != null) return m; } return null; })();
  const justIncreased = streak === 1 && prevTop != null && kgTop > prevTop + 0.01;
  const per = `${unit}${e.each ? ' each hand' : ''}`;
  const fill = arr => arr.map(v => nice(v));
  const lastStr = `${ws.map(fmtNum).join(' · ')} ${per}`;

  if (/throw|slam|medicine ball|box jump|jump/i.test(ex.name) || sty !== 'olympic' && condStyle && /snatch|clean|swing|push press/i.test(ex.name)) {
    return { status: 'hold', title: 'Stay explosive', weights: fill(Array(plannedN).fill(top)),
      text: `Last time${fromOther}: ${lastStr}. For power moves, speed beats load. Only go heavier if every rep stays fast and crisp.` };
  }
  if (hard || missed) {
    const advice = heavyStyle ? `Repeat it. If it stalls again next time, take a lighter week at about ${nice(top * 0.9)} ${unit} (−10%) and build back up.`
      : sty === 'hybrid' ? 'Repeat it. If your circuit days were tough this week, that’s normal fatigue: hold the weight rather than forcing it.'
      : 'Repeat it and own every rep before adding weight.';
    return { status: 'hold', title: `Hold ${fmtNum(top)} ${unit}`, weights: fill(ws.length >= plannedN ? ws : Array(plannedN).fill(top)),
      text: `Last time${fromOther}: ${lastStr}${missed ? ' and some sets fell short of the target reps' : ''}${hard ? ` (“${note}”)` : ''}. ${advice}` };
  }
  if (uneven) {
    return { status: 'level', title: `All sets at ${fmtNum(top)} ${unit}`, weights: fill(Array(Math.max(plannedN, ws.length)).fill(top)),
      text: `Last time${fromOther}: ${lastStr}. Bring every set up to ${fmtNum(top)} before going heavier. ${sty === 'hypertrophy' || sty === 'general'
        ? 'Straight sets build more muscle than one heavy set.' : 'That way all your working sets get stronger, not just the first one.'}` };
  }
  if (streak >= 3) {
    const nw = ws.map(v => v + inc);
    const fallback = {
      strength: `If the reps drop, do a lighter week at ${nice(top * 0.9)} ${unit} and build back. Strength usually jumps after a deload.`,
      powerlifting: `If the reps drop, do a lighter week at ${nice(top * 0.9)} ${unit} and build back. Strength usually jumps after a deload.`,
      olympic: `Only if every rep is fast with clean positions. Otherwise spend a week on technique at 70–80% (≈${nice(top * 0.75)} ${unit}).`,
      snc: `If the reps drop, stay at ${fmtNum(top)} and add a rep per set instead. Don’t grind: you want to stay fast for the jumps and sprints.`,
      hybrid: `If the reps drop, stay at ${fmtNum(top)} and add a rep per set. Don’t grind: your circuit days need fresh legs too.`,
      hiit: `Or keep ${fmtNum(top)} and cut rest by 10–15 s. More work in less time is progress here too.`,
      calisthenics: `Or keep the weight and slow the lowering to 3–4 s.`,
      endurance: `Or keep ${fmtNum(top)} and add a rep. Strength work here supports your running, so there’s no need to max out.`,
    }[sty] || `If the reps drop, stay at ${fmtNum(top)} and slow the lowering to 3–4 s, or add a drop set on the last set.`;
    return { status: 'plateau', title: `Plateau: try ${nice(top + inc)} ${unit}`, weights: fill(pyramidPlan ? nw : Array(plannedN).fill(top + inc)),
      text: `Same weight for ${streak} sessions (${lastStr}). Go up ${fmtNum(inc)} ${unit}. ${fallback}` };
  }
  // Strength-type programs: linear progression, so add weight every session while all reps are completed
  const allRepsLogged = repNums.length > 0 && repNums.every(v => v != null);
  if (heavyStyle && justIncreased && allRepsLogged && !missed) {
    return { status: 'up', title: `Go up to ${nice(top + inc)} ${unit}`, weights: fill(pyramidPlan ? ws.map(v => v + inc) : Array(plannedN).fill(top + inc)),
      text: `You hit every rep at ${lastStr}${fromOther}. In ${styleOf(p).short.toLowerCase()} programs you can keep adding ${fmtNum(inc)} ${unit} each session while reps stay solid.` };
  }
  if (justIncreased || streak === 1 && prevTop == null) {
    return { status: 'hold', title: `Repeat ${fmtNum(top)} ${unit}`, weights: fill(pyramidPlan ? ws : Array(plannedN).fill(top)),
      text: `${prevTop != null ? `You moved up last time${fromOther}` : `Last time${fromOther}`}: ${lastStr}. Repeat it. If every set feels solid with 1–2 reps to spare, go up ${fmtNum(inc)} ${unit} next time.` };
  }
  const nw = ws.map(v => v + inc);
  return { status: 'up', title: `Go up to ${nice(top + inc)} ${unit}`, weights: fill(pyramidPlan ? nw : Array(plannedN).fill(top + inc)),
    text: `You’ve done ${lastStr} for ${streak} sessions${fromOther}. Time to add ${fmtNum(inc)} ${unit}. ${{
      hypertrophy: 'Keep the same reps and a controlled 2–3 s lowering.',
      snc: 'Keep 2 reps in reserve so every rep stays fast.',
      hybrid: 'Keep 2 reps in reserve. No need to grind on lifting days.',
      strength: 'Keep 1–2 reps in reserve and rest 2–3 min.',
      powerlifting: 'Keep 1–2 reps in reserve and rest 3–5 min.',
      olympic: 'Only if every rep is fast with clean positions.',
    }[sty] || 'Keep the same reps and tempo.'}` };
}
const COACH_STYLE = { up: [icon('trendingUp', 16), 'good'], plateau: [icon('chevronsUp', 16), 'warn'], level: [icon('equal', 16), 'warn'], hold: [icon('repeat', 16), 'info'], new: [icon('flag', 16), 'neutral'] };

// =====================================================================================
// Charts
// =====================================================================================
function sparkline(vals, color = '#a3a3a3') {
  if (vals.length < 2) return '<svg class="spark"></svg>';
  const W = 72, H = 28, lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
  const pts = vals.map((v, i) => `${(i * (W - 4) / (vals.length - 1) + 2).toFixed(1)},${(H - 3 - (v - lo) / r * (H - 6)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}"><polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${pts[pts.length - 1].split(',')[0]}" cy="${pts[pts.length - 1].split(',')[1]}" r="2.6" fill="${color}"/></svg>`;
}
// points: [{v, label, tip, group}]
function areaChart(points, id, unit = 'kg') {
  const W = 340, H = 180, pl = 30, pr = 8, pt = 10, pb = 24;
  const vs = points.map(p => p.v);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi += pad;
  const X = i => pl + (points.length === 1 ? (W - pl - pr) / 2 : i * (W - pl - pr) / (points.length - 1));
  const Y = v => pt + (1 - (v - lo) / (hi - lo)) * (H - pt - pb);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L${X(points.length - 1).toFixed(1)},${H - pb} L${X(0).toFixed(1)},${H - pb} Z`;
  const ticks = [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1];
  let groups = '', lastG = null;
  points.forEach((p, i) => {
    if (p.group !== lastG) {
      lastG = p.group;
      groups += `<line x1="${X(i)}" x2="${X(i)}" y1="${pt}" y2="${H - pb}" stroke="rgba(255,255,255,.06)"/><text x="${X(i) + 3}" y="${H - 8}" font-size="10" font-weight="600" fill="#90959d">${esc(p.group)}</text>`;
    }
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" data-chart="${id}">
    
    ${ticks.map(t => `<line x1="${pl}" x2="${W - pr}" y1="${Y(t)}" y2="${Y(t)}" stroke="rgba(255,255,255,.05)"/><text x="${pl - 6}" y="${Y(t) + 3.5}" font-size="10" fill="#90959d" text-anchor="end">${Math.round(t)}</text>`).join('')}
    ${groups}
    <path d="${area}" fill="rgba(212,242,90,.08)"/>
    <path d="${line}" fill="none" stroke="#f2f2f2" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${points.map((p, i) => `<circle cx="${X(i)}" cy="${Y(p.v)}" r="${i === points.length - 1 ? 5 : 3.5}" fill="${p.pr ? '#d4f25a' : '#f2f2f2'}" stroke="#151515" stroke-width="2"/>
      <rect x="${X(i) - 12}" y="${pt}" width="24" height="${H - pt - pb}" fill="transparent" data-tip="${esc(fmtNum(p.v) + ' ' + unit)}" data-sub="${esc(p.tip)}" data-act="chart-tip"/>`).join('')}
  </svg>`;
}

// =====================================================================================
// Router
// =====================================================================================
const view = $('#view');
function chrome(on) { document.body.classList.toggle('no-chrome', !on); }
function setTitle(t, back) {
  $('#title').textContent = t;
  $('#backBtn').hidden = !back;
  $('#backBtn').onclick = back ? () => { location.hash = back; } : null;
}
function setTab(t) { document.querySelectorAll('.tabbar a').forEach(a => { const on = a.dataset.tab === t; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }); }

let ui = { progressTab: 'overview', cat: 'all', metric: 'max' };
function route() {
  if (!Backend.user()) return showAuth(authMode);
  chrome(true); setSync(sync.status);
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  window.scrollTo(0, 0);
  switch (parts[0]) {
    case 'day': return renderDay(parts[1], +parts[2], parts[3]);
    case 'progress': return parts[1] ? renderExercise(parts[1]) : renderProgress();
    case 'account': return renderAccount();
    case 'build': return renderBuilder(parts[1]);
    case 'clients': return renderClients();
    case 'client': return renderClient(parts[1]);
    case 'invite': return renderInvite(parts[1]);
    default: return programs().length ? renderHome() : renderEmpty();
  }
}
window.addEventListener('hashchange', () => { if (Backend.user()) route(); });

// =====================================================================================
// Auth screens
// =====================================================================================
let authMode = 'signin';
// Remember emails used in this browser (most recent first) to prefill and suggest them
const RECENT_EMAILS = 'liftlog:recent-emails';
function recentEmails() { try { return JSON.parse(localStorage.getItem(RECENT_EMAILS) || '[]'); } catch (e) { return []; } }
function rememberEmail(email) {
  email = (email || '').trim().toLowerCase(); if (!email) return;
  localStorage.setItem(RECENT_EMAILS, JSON.stringify([email, ...recentEmails().filter(x => x !== email)].slice(0, 5)));
}
function emailInput(prefill) {
  const list = recentEmails();
  return `<input name="email" type="email" autocomplete="email" required list="recentEmails" value="${esc(prefill ? list[0] || '' : '')}">
    <datalist id="recentEmails">${list.map(e => `<option value="${esc(e)}">`).join('')}</datalist>`;
}
function showAuth(mode, notice) {
  authMode = mode; chrome(false);
  const brand = `<div class="brand"><div class="brand-mark">${ICON_LOGO}</div><b>Lift Log</b></div>`;
  const demo = Backend.remote ? '' : '<div class="demo-banner">Demo mode: accounts are only stored in this browser until the cloud is connected.</div>';
  const n = notice ? `<div class="notice ${notice.type}">${esc(notice.text)}</div>` : '';
  if (mode === 'signup') {
    view.innerHTML = `<div class="auth">${brand}
      <h2>Create account</h2><div class="muted">Track every set, every program, every PR.</div>${n}
      <form data-form="signup">
        <label class="field"><span>Name</span><input name="name" autocomplete="name" required></label>
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters"></label>
        <button class="btn" type="submit">Create account</button>
      </form>
      <div class="alt">Already have an account? <button class="link-btn" data-act="auth" data-mode="signin">Sign in</button></div>${demo}</div>`;
  } else if (mode === 'forgot') {
    view.innerHTML = `<div class="auth">${brand}
      <h2>Reset password</h2><div class="muted">We’ll email you a link to choose a new password.</div>${n}
      <form data-form="forgot">
        <label class="field"><span>Email</span>${emailInput(true)}</label>
        <button class="btn" type="submit">Send reset link</button>
      </form>
      <div class="alt"><button class="link-btn" data-act="auth" data-mode="signin">Back to sign in</button></div>${demo}</div>`;
  } else if (mode === 'newpass') {
    view.innerHTML = `<div class="auth">${brand}
      <h2>New password</h2><div class="muted">Choose a new password for your account.</div>${n}
      <form data-form="newpass">
        <label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
        <button class="btn" type="submit">Save password</button>
      </form></div>`;
  } else {
    view.innerHTML = `<div class="auth">${brand}
      <h2>Welcome back</h2><div class="muted">Sign in to continue your training.</div>${n}
      <form data-form="signin">
        <label class="field"><span>Email</span>${emailInput(true)}</label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn" type="submit">Sign in</button>
      </form>
      ${recentEmails().length ? '<div class="alt"><button class="link-btn" data-act="other-email">Use a different email</button></div>' : ''}
      <div class="alt"><button class="link-btn" data-act="auth" data-mode="forgot">Forgot password?</button></div>
      <div class="alt">New here? <button class="link-btn" data-act="auth" data-mode="signup">Create an account</button></div>${demo}</div>`;
    // Email already filled in: jump straight to the password (not on phones, where it would pop the keyboard)
    if (recentEmails().length && !/Mobi|iPhone|Android/.test(navigator.userAgent)) view.querySelector('input[name=password]').focus();
  }
}
async function onAuthSubmit(form) {
  const f = Object.fromEntries(new FormData(form));
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (form.dataset.form === 'signin') { await Backend.signIn(f.email.trim(), f.password); rememberEmail(f.email); await afterLogin(); }
    else if (form.dataset.form === 'signup') {
      const r = await Backend.signUp(f.email.trim(), f.password, f.name.trim());
      rememberEmail(f.email);
      if (r.signedIn) { await afterLogin(); S.profile.name = f.name.trim(); save(); }
      else showAuth('signin', { type: 'ok', text: 'Almost done! Check your email and tap the confirmation link, then sign in.' });
    } else if (form.dataset.form === 'forgot') {
      await Backend.resetPassword(f.email.trim());
      showAuth('signin', { type: 'ok', text: 'If that email has an account, a reset link is on its way.' });
    } else if (form.dataset.form === 'newpass') {
      await Backend.updatePassword(f.password); toast('Password updated'); await afterLogin();
    }
  } catch (e) {
    btn.disabled = false;
    const msg = e.message === 'offline' ? 'No connection. Check your internet and try again.' : e.message;
    const old = form.parentElement.querySelector('.notice'); if (old) old.remove();
    form.insertAdjacentHTML('beforebegin', `<div class="notice err">${esc(msg)}</div>`);
  }
}
async function afterLogin() {
  view.innerHTML = '<div class="empty"><div class="spinner" role="status" aria-label="Loading"></div>Loading your training…</div>';
  await loadUserData();
  await coachRefreshMe();
  await coachApplyCurrent();
  const inv = localStorage.getItem(INVITE_KEY);
  if (inv && !location.hash.startsWith('#/invite/')) location.hash = '#/invite/' + inv;
  const home = !location.hash || location.hash === '#' || location.hash === '#/';
  if (home) location.hash = Coach.me && Coach.me.is_trainer ? '#/clients' : '#/';  // trainers open on their clients
  route();
}
async function signOut() {
  await push();
  const c = readCache();
  if (c && c.dirty && !(await askUser('Some changes have not reached the cloud yet (offline). Sign out anyway and lose them?', { ok: 'Sign out anyway', danger: true }))) return;
  localStorage.removeItem(cacheKey());
  await Backend.signOut();
  S = blank(); stopTimer(); location.hash = ''; showAuth('signin');
  Coach.me = null; Coach.links = null; Coach.clients = {}; document.body.classList.remove('is-trainer');
}

// =====================================================================================
// Workout tab
// =====================================================================================
function renderEmpty() {
  setTab('home'); setTitle('Workout');
  view.innerHTML = `<div class="large-title">Hi${S.profile.name ? ', ' + esc(S.profile.name.split(' ')[0]) : ''}</div>
    <div class="card empty" style="margin-top:16px"><div class="empty-ic">${icon('clipboard', 28)}</div>
      <h3 style="color:var(--text)">No programs yet</h3>
      <p>Build your own program, or import your trainer’s PDF or Excel sheet (or a Lift Log backup file).</p>
      <button class="btn" data-act="new-program">+ Create a program</button>
      <div style="height:8px"></div><button class="btn secondary" data-act="import">Import PDF, Excel or file</button></div>
    ${singlesSection()}`;
}

// Workout tab program dropdown: every program, current ones first
const CHEV_DOWN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function programSub(x) {
  const who = x.from ? 'from ' + (firstName(x.from.name) || 'trainer') : 'my program';
  const wd = programWeeksDone(x), total = x.weeks || 5;
  return `${who} · ${wd >= total ? 'completed' : `${wd} of ${total} weeks done`}`;
}
function currentSwitcher(shown) {
  const all = programs();
  if (!all.length) return '';
  const cur = all.filter(x => isCurrent(x.id)), rest = all.filter(x => !isCurrent(x.id));
  const item = x => `<button type="button" role="option" aria-selected="${x.id === shown.id}" class="pdd-item ${x.id === shown.id ? 'on' : ''}" data-act="view-current" data-id="${esc(x.id)}">
      <span class="grow"><b>${esc(x.name)}</b><small>${esc(programSub(x))}</small></span>${x.id === shown.id ? `<span class="pdd-check">${ICON_CHECK}</span>` : ''}</button>`;
  return `<div class="pdd-row"><div class="pdd" id="progDD">
    <button type="button" class="pdd-btn" data-act="prog-dd" aria-haspopup="listbox" aria-expanded="false" aria-controls="progDDList">
      <span class="grow"><small>${isCurrent(shown.id) ? 'Current program' : 'Viewing'}${all.length > 1 ? ` · ${all.length} programs` : ''}</small><b>${esc(shown.name)}</b></span>${CHEV_DOWN}</button>
    <div class="pdd-list" id="progDDList" role="listbox" aria-label="Your programs" hidden>
      ${cur.length ? `<div class="pdd-group">Current</div>${cur.map(item).join('')}` : ''}
      ${rest.length ? `<div class="pdd-group">Other programs</div>${rest.map(item).join('')}` : ''}
      <div class="pdd-foot"><button type="button" class="pdd-link" data-act="open-programs">All programs</button><button type="button" class="pdd-link" data-act="add-program">+ Add program</button></div>
    </div></div>
    <button type="button" class="pdd-add" data-act="add-program" aria-label="Add a program">${icon('plus', 22)}</button></div>`;
}
// Add a program: build one, or import a trainer's PDF / Excel (or a backup file)
function openAddProgram() {
  toggleProgDD(false);
  sheet(`<h2 style="margin-bottom:4px">Add a program</h2><div class="muted small" style="margin-bottom:14px">It shows up in your program list on the Workout tab.</div>
    <div class="add-opts">
      <button class="add-opt" data-close data-act="new-program"><span class="icon-tile">${icon('pencil', 20)}</span><span class="grow"><b>Build your own</b><small>Weeks, workouts and exercises, step by step</small></span>${ICON_CHEV}</button>
      <button class="add-opt" data-close data-act="import"><span class="icon-tile">${icon('fileText', 20)}</span><span class="grow"><b>Import a file</b><small>Your trainer’s PDF or Excel sheet, or a Lift Log backup</small></span>${ICON_CHEV}</button>
    </div>`);
}
function toggleProgDD(open) {
  const dd = document.getElementById('progDD'); if (!dd) return;
  const btn = dd.querySelector('.pdd-btn'), list = dd.querySelector('.pdd-list');
  open = open == null ? list.hidden : open;
  list.hidden = !open; btn.setAttribute('aria-expanded', String(open)); dd.classList.toggle('open', open);
  if (open) (list.querySelector('.pdd-item.on') || list.querySelector('.pdd-item')).focus();
}
document.addEventListener('click', ev => { const dd = document.getElementById('progDD'); if (dd && dd.classList.contains('open') && !dd.contains(ev.target)) toggleProgDD(false); });
document.addEventListener('keydown', ev => {
  const dd = document.getElementById('progDD'); if (!dd || !dd.classList.contains('open')) return;
  if (ev.key === 'Escape') { toggleProgDD(false); dd.querySelector('.pdd-btn').focus(); return; }
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault(); const items = [...dd.querySelectorAll('.pdd-item')], i = items.indexOf(document.activeElement);
    items[(i + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }
});
function ring(frac, size = 64, stroke = 7) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return `<svg viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${frac >= 1 ? '#d4f25a' : '#d4f25a'}" stroke-width="${stroke}" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - frac)}"/></svg>`;
}

function renderHome() {
  setTab('home');
  if (!programs().length) return renderEmpty();  // e.g. a link to a workout that isn't in this account
  const p = currentProgram();
  const week = currentWeek(p);
  const v = variantFor(p, week);
  const ws = weekStatus(p, week);
  const wd = programWeeksDone(p);
  setTitle('Workout');
  const first = (S.profile.name || '').split(' ')[0];
  const hr = new Date().getHours(), hello = hr < 5 ? 'Good evening' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const pr = programProgress(p), weeks = p.weeks || 5;
  const next = v.days.find(d => !isDaySettled(p.id, week, d.id));
  const sched = schedOf(p);
  view.innerHTML = `
    <div class="home-date">${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
    <div class="large-title">${first ? `${hello}, ${esc(first)}` : hello}</div>
    ${trainerNewsBanner()}
    ${missedPrompt()}
    ${currentSwitcher(p)}
    <div class="hero v2">
      <div class="hero-top">
        <div class="hero-prog"><span>Week ${week} of ${weeks}</span></div>
        ${pr.lastWeek ? '<span class="pill good">Last week</span>' : pr.ended ? '<span class="pill neutral">Finished</span>' : ''}
      </div>
      <div class="hero-num">
        <div><div class="big">${pr.pct}<small>%</small></div><div class="cap">${pr.done} of ${pr.total} workouts done${pr.skipped ? ` · ${pr.skipped} skipped` : ''}${wd ? ` · ${wd} week${wd === 1 ? '' : 's'} complete` : ''}</div></div>
      </div>
      <div class="seg" role="img" aria-label="${wd} of ${weeks} weeks complete">${Array.from({ length: weeks }, (_, i) => { const st = weekStatus(p, i + 1); return `<i class="${st.complete ? 'on' : st.done + st.skipped ? 'part' : ''}"></i>`; }).join('')}</div>
      <div class="hero-foot">
        ${styleChips(p)}
        ${sched ? `<span class="muted">${esc(fmtRange(sched.start, sched.end))} · <button class="link-btn tiny" data-sact="my-dates" data-pid="${esc(p.id)}">Change dates</button></span>`
          : `<button class="link-btn tiny" data-sact="my-dates" data-pid="${esc(p.id)}">Set start and end dates</button>`}
      </div>
      ${p.variants.length > 1 ? `<div class="muted small" style="margin-top:8px">Using ${esc(v.label || '')}</div>` : ''}
    </div>
    ${next ? `<div class="today-card">
      <div class="eb">Up next · week ${week}</div>
      <h2>${esc(next.name)}${next.title ? ` · ${esc(next.title)}` : ''}</h2>
      <div class="sub">${esc(next.exercises.slice(0, 3).map(x => x.name).join(', '))}${next.exercises.length > 3 ? ` +${next.exercises.length - 3} more` : ''}</div>
      <a class="btn" href="#/day/${p.id}/${week}/${next.id}">Start workout ${icon('chevronRight', 18)}</a>
    </div>` : ''}
    <div class="weeks" style="grid-template-columns:repeat(${Math.min(p.weeks || 5, 6)}, minmax(0, 1fr))">
      ${Array.from({ length: p.weeks || 5 }, (_, i) => i + 1).map(w => {
        const st = weekStatus(p, w);
        return `<button data-act="pick-week" data-week="${w}" class="${w === week ? 'on' : ''} ${st.complete ? 'complete' : ''}">
          <span>W${w}</span>
          ${st.complete ? '<small>Done</small>' : `<span class="dots">${Array.from({ length: st.total }, (_, i) => `<i class="${i < st.done ? 'on' : i < st.done + st.skipped ? 'skip' : ''}"></i>`).join('')}</span>`}
        </button>`;
      }).join('')}
    </div>
    ${ws.complete ? `<div class="celebrate"><div class="celebrate-ic">${icon('trophy', 24)}</div><div class="grow"><b>Week ${week} complete!</b><div class="small muted">${ws.skipped ? `${ws.done} done, ${ws.skipped} skipped.` : `All ${ws.total} workouts done.`}</div></div>
      ${week < (p.weeks || 5) ? `<button class="chip on" data-act="pick-week" data-week="${week + 1}">Week ${week + 1} ›</button>` : ''}</div>` : ''}
    <div class="section"><span class="eyebrow">Week ${week} · Workouts</span><button class="link-btn small" data-act="trainer-export" data-pid="${esc(p.id)}" data-week="${week}">Export week</button></div>
    ${v.days.map(d => {
      const total = d.exercises.length;
      const logged = d.exercises.filter(x => entryHasData(S.logs[logKey(p.id, week, d.id, x.id)])).length;
      const done = isDayDone(p.id, week, d.id), sk = skipOf(p.id, week, d.id);
      return `<div class="card day-card ${done ? 'is-done' : ''} ${sk ? 'is-skipped' : ''}">
        <button class="check ${done ? 'on' : ''}" data-act="toggle-day" data-day="${esc(d.id)}" aria-label="Mark ${esc(d.name)} done">${ICON_CHECK}</button>
        <a class="meta" href="#/day/${p.id}/${week}/${d.id}">
          <h3>${esc(d.name)}${d.title ? ` <span class="muted" style="font-weight:500">· ${esc(d.title)}</span>` : ''}</h3>
          <div class="muted small">${sk ? `<span class="skip-tag">Skipped · ${esc(reasonLabel(sk))}</span>` : `${total} exercises`}${d.kind === 'circuit' && d.rounds && !sk ? ' · ' + esc(d.rounds) : ''}${logged ? ` · <span style="color:var(--info)">${logged} logged</span>` : ''}</div>
        </a>
        <a class="chev" href="#/day/${p.id}/${week}/${d.id}" aria-label="Open ${esc(d.name)}" tabindex="-1">${ICON_CHEV}</a>
      </div>`;
    }).join('')}
    ${singlesSection()}`;
}

function toggleDay(pid, week, did, forceOn) {
  const k = dayKey(pid, week, did);
  const p = prog(pid);
  const before = weekDone(p, week);
  const on = forceOn != null ? forceOn : !S.done[k];
  if (on) { S.done[k] = today(); if (S.skipped) delete S.skipped[k]; } else delete S.done[k];
  save();
  const after = weekDone(p, week);
  if (p.kind === 'single') { if (on) toast('Session marked as done'); }
  else if (!before && after) toast(`Week ${week} complete`);
  else if (on) toast('Workout marked as done');
  return on;
}

function renderDay(pid, week, did) {
  setTab('home');
  const p = prog(pid); if (!p) return renderHome();
  const day = daysFor(p, week).find(d => d.id === did); if (!day) return renderHome();
  const single = p.kind === 'single';
  const sess = single ? (p.sessions || []).find(s => s.n == week) : null;
  if (single && !sess) return renderHome();
  setTitle(single ? p.name : `${p.name} · Week ${week}`, '#/');
  const extras = Object.keys(S.logs).filter(k => k.startsWith(`${pid}|${week}|${did}|x-`)).map(k => ({ id: k.split('|')[3], name: S.logs[k].name, sets: '', reps: '', extra: true }));
  const done = isDayDone(pid, week, did);
  const sub = [day.title, day.rounds, day.note].filter(Boolean).map(esc).join(' · ');
  view.innerHTML = `
    <div class="day-head">
      <div class="row"><div class="eyebrow grow">${single ? `One-off workout · Session ${week}` : `${esc(p.name)} · Week ${week}`}</div>
        <button class="link-btn small" data-act="trainer-export" data-pid="${esc(pid)}" data-week="${week}" data-did="${esc(did)}">Export</button></div>
      <div class="large-title" style="margin-top:2px">${esc(single ? p.name : day.name)}</div>
      ${single ? `<div class="muted meta-line">${icon('calendar', 16)}<button class="date-btn" data-act="session-date" data-id="${esc(pid)}" data-n="${week}">${esc(fmtDay(sess.date))}</button>${sub ? ' · ' + sub : ''}
        · <button class="date-btn" data-act="open-single" data-id="${esc(pid)}">All sessions</button></div>` : `<div class="muted">${sub}</div>`}
    </div>
    ${p.rules ? `<div class="card rules-card">${icon('book', 18)}<div><b style="color:var(--text)">${single ? 'Notes' : 'Program rules'}</b><br>${esc(p.rules)}</div></div>` : ''}
    ${(() => { const tip = dayTip(p, day), st = styleOf(p); return tip ? `<button class="day-tip" data-act="style-info" data-id="${esc(p.id)}">
      <span class="day-tip-ico">${icon(st.icon, 20)}</span><span class="grow"><span class="eyebrow">${esc(st.short)} coaching</span><span class="day-tip-text">${esc(tip)}</span></span></button>` : ''; })()}
    ${[...day.exercises, ...extras].map(ex => exCard(p, week, day, ex)).join('')}
    <button class="btn secondary" data-act="add-extra">+ Add an exercise (not in plan)</button>
    ${(() => { const sk = !single && skipOf(pid, week, did); return sk ? `<div class="card skip-card"><div class="grow"><b>Skipped</b><div class="muted small">${esc(reasonLabel(sk))}${p.from ? ` · ${esc(firstName(p.from.name) || 'your trainer')} can see this` : ''}</div></div>
      <button class="chip" data-act="day-unskip">Undo skip</button></div>` : ''; })()}
    <div class="day-footer ${single || done ? '' : 'two'}">
      ${single || done ? '' : `<button class="btn secondary skip-btn" data-act="day-skip">${skipOf(pid, week, did) ? 'Change reason' : 'Skip'}</button>`}
      <button class="btn ${done ? 'done' : ''}" data-act="day-done">${done ? 'Workout completed. Tap to undo' : 'Mark workout as done'}</button>
    </div>`;
}

function exCard(p, week, day, ex) {
  const k = logKey(p.id, week, day.id, ex.id);
  const e = S.logs[k];
  const prev = previousEntry(p.id, week, day.id, ex.id, ex.name);
  const n = e && e.sets && e.sets.length ? e.sets.length : plannedSetCount(day, ex);
  const repPlan = (ex.reps || '').split('/').map(s => s.trim());
  const perSetReps = repPlan.length > 1 && !/leg|side|arm|each/i.test(ex.reps) ? repPlan : null;
  const unit = (e && e.unit) || (prev && prev.e.unit) || S.profile.unit || 'kg';
  const each = e ? !!e.each : !!(prev && prev.e.each);
  const rest = parseRest(ex.rest);
  const label = day.kind === 'circuit' ? 'Round' : 'Set';
  const pr = e && isPR(p.id, week, e);
  const rec = ex.extra ? null : recommend(p, week, day, ex);
  let rows = '';
  for (let i = 0; i < n; i++) {
    const s = (e && e.sets && e.sets[i]) || { w: '', r: '' };
    const pw = rec && rec.weights && rec.weights[i] ? rec.weights[i] : prev && prev.e.sets && prev.e.sets[i] ? prev.e.sets[i].w : '';
    const rp = perSetReps ? (perSetReps[i] || '') : (ex.reps || '');
    rows += `<span class="lbl">${label} ${i + 1}</span>
      <input inputmode="decimal" data-f="w" data-i="${i}" value="${esc(s.w)}" placeholder="${esc(pw || '–')}" aria-label="Set ${i + 1} weight">
      <input data-f="r" data-i="${i}" value="${esc(s.r)}" placeholder="${esc(rp || '–')}" aria-label="Set ${i + 1} reps">`;
  }
  return `<div class="card ex" data-key="${esc(k)}" data-name="${esc(ex.name)}" data-sets="${n}">
    <div class="ex-head">
      <h3>${esc(ex.name)}${ex.extra ? '<span class="extra-tag">added</span>' : ''} <span class="badge" ${pr ? '' : 'hidden'}>PR</span></h3>
      <span class="ex-timers">${(() => {
        const secs = (perSetReps || [ex.reps || '']).map(timedSecs);
        if (secs.some(Boolean)) return `<button class="chip work" data-act="set-timer" data-secs="${secs.join(',')}" data-rest="${rest}" aria-label="Start the set timer">${icon('play', 14)}${esc(fmtSecs(secs.find(Boolean)))}</button>`;
        if (!ex.extra && isHoldName(ex.name) && !REP_COUNT.test(String(ex.reps || '').trim())) return `<button class="chip work" data-act="set-timer" data-secs="0" data-rest="${rest}" aria-label="Start a stopwatch for this set">${icon('play', 14)}Time it</button>`;
        return '';
      })()}
      ${rest ? `<button class="chip accent" data-act="timer" data-sec="${rest}" aria-label="Start ${esc(ex.rest)} rest timer">${icon('timer', 16)}${esc(ex.rest)}</button>` : ''}</span>
    </div>
    ${ex.extra ? '' : `<div class="rx">
      ${ex.sets ? `<span><b>${esc(ex.sets)}</b> ${+ex.sets === 1 ? 'set' : 'sets'}</span>` : ''}${ex.reps ? `<span><b>${esc(ex.reps)}</b>${/^\d+(\s*-\s*\d+)?$/.test(String(ex.reps).trim()) ? ' reps' : ''}</span>` : ''}
      ${ex.tempo ? `<span>Tempo <b>${esc(ex.tempo)}</b></span>` : ''}
      ${ex.rest ? `<span>Rest <b>${esc(ex.rest)}</b></span>` : ''}
    </div>
    ${ex.notes ? `<div class="ex-notes">${esc(ex.notes)}</div>` : ''}`}
    ${prev ? `<div class="last"><div class="txt"><b>${prev.sameProgram ? periodLabel(prev.pid, prev.week) : esc((prog(prev.pid) || {}).name || '') + ' · ' + periodLabel(prev.pid, prev.week, true)}</b><br>${esc(fmtEntry(prev.e))}</div>
      <button class="chip" data-act="copy-last">Copy</button></div>` : ''}
    ${rec ? `<div class="coach ${COACH_STYLE[rec.status][1]}">
      <div class="coach-ico">${COACH_STYLE[rec.status][0]}</div>
      <div class="grow"><div class="coach-title">${esc(rec.title)}</div><div class="coach-text">${esc(rec.text)}</div></div>
      ${rec.weights ? `<button class="chip" data-act="use-rec">Use</button>` : ''}
    </div>` : ''}
    <div class="sets"><span></span><span class="hdr">Weight · ${unit}</span><span class="hdr">Reps / time</span>${rows}</div>
    <div class="ex-tools">
      <button class="chip" data-act="add-set">+ ${label}</button>
      ${n > 1 ? `<button class="chip" data-act="del-set">− ${label}</button>` : ''}
      <button class="chip" data-act="unit">${unit === 'lb' ? 'Switch to kg' : 'Switch to lb'}</button>
      <button class="chip ${each ? 'on' : ''}" data-act="each">×2 each hand</button>
      <a class="chip" href="#/progress/${encodeURIComponent(exKey(ex.name))}">History</a>
      ${ex.extra ? `<button class="chip" data-act="del-extra">Remove</button>` : ''}
    </div>
    <textarea data-f="note" rows="1" aria-label="Notes" placeholder="Notes: band colour, assistance, how it felt…">${esc(e ? e.note : '')}</textarea>
  </div>`;
}
function entryFor(card) {
  const k = card.dataset.key;
  let e = S.logs[k];
  if (!e) {
    const [pid, week, did, eid] = k.split('|');
    const prev = previousEntry(pid, +week, did, eid, card.dataset.name);
    e = S.logs[k] = { name: card.dataset.name, sets: Array.from({ length: +card.dataset.sets }, () => ({ w: '', r: '' })),
      unit: prev ? prev.e.unit || 'kg' : S.profile.unit || 'kg', each: prev ? !!prev.e.each : false, note: '' };
    if (eid.startsWith('x-')) e.extra = true;
  }
  e.date = e.date || today();
  delete e.imported;
  return e;
}
function rerenderCard(card) {
  const [pid, week, did, eid] = card.dataset.key.split('|');
  const p = prog(pid), day = daysFor(p, +week).find(d => d.id === did);
  const ex = day.exercises.find(x => x.id === eid) || { id: eid, name: card.dataset.name, sets: '', reps: '', extra: true };
  const tmp = document.createElement('div'); tmp.innerHTML = exCard(p, +week, day, ex);
  card.replaceWith(tmp.firstElementChild);
}

// =====================================================================================
// Progress tab
// =====================================================================================
function renderProgress() {
  setTab('progress'); setTitle('Progress');
  const exs = allExercises();
  view.innerHTML = `
    <div class="large-title">Progress</div>
    <div class="segmented">
      <button data-act="ptab" data-v="overview" class="${ui.progressTab === 'overview' ? 'on' : ''}">Overview</button>
      <button data-act="ptab" data-v="exercises" class="${ui.progressTab === 'exercises' ? 'on' : ''}">Exercises</button>
    </div>
    ${!exs.length ? '<div class="card empty"><div class="empty-ic">' + icon('chart', 28) + '</div>Log a few workouts and your progress shows up here.</div>'
      : ui.progressTab === 'overview' ? progressOverview(exs) : progressExercises(exs)}`;
}
// Exercises in the current week that are ready to progress (go up / plateau / level up)
function coachSummary(p) {
  if (!p) return '';
  const week = currentWeek(p);
  const items = [];
  for (const d of daysFor(p, week)) for (const ex of d.exercises) {
    const r = recommend(p, week, d, ex);
    if (r && ['up', 'plateau', 'level'].includes(r.status) && r.weights) items.push({ d, ex, r });
  }
  const order = { plateau: 0, up: 1, level: 2 };
  items.sort((a, b) => order[a.r.status] - order[b.r.status]);
  return `<div class="section"><span class="eyebrow">Coach · ${esc(p.name)} week ${week}</span><span class="faint tiny">${items.length} to progress</span></div>
    <div class="card flush">${items.length ? items.slice(0, 8).map(({ d, ex, r }) => `
      <a class="list-item" href="#/day/${p.id}/${week}/${d.id}">
        <div class="icon-tile" style="color:${r.status === 'up' ? 'var(--good)' : 'var(--warn)'}">${COACH_STYLE[r.status][0]}</div>
        <div class="grow"><div style="font-weight:600">${esc(ex.name)}</div><div class="muted small">${esc(d.name)} · ${esc(r.title)}</div></div>
        <span class="chev faint">${ICON_CHEV}</span>
      </a>`).join('') : '<div class="muted small" style="padding:14px 0">Nothing to increase yet this week. Repeat last week’s weights and own every rep.</div>'}
    </div>`;
}
function progressOverview(exs) {
  const prs = prEvents();
  const daysDone = Object.keys(S.done).length;
  let weeksDone = 0; for (const p of programs()) weeksDone += programWeeksDone(p);
  const p = currentProgram();
  const gains = exs.filter(x => x.gain != null && x.gain > 0).sort((a, b) => b.gain - a.gain).slice(0, 5);
  const bw = [...S.bodyweight].sort((a, b) => a.date.localeCompare(b.date));
  return `
    <div class="grid2">
      <div class="stat"><div class="v num">${daysDone}</div><div class="l">Workouts done</div></div>
      <div class="stat"><div class="v num">${weeksDone}</div><div class="l">Weeks completed</div></div>
      <div class="stat"><div class="v num grad-text">${prs.length}</div><div class="l">Personal records</div></div>
      <div class="stat"><div class="v num">${exs.length}</div><div class="l">Exercises tracked</div></div>
    </div>

    ${p ? `<div class="section"><span class="eyebrow">${esc(p.name)} · consistency</span></div>
    <div class="card">
      <div class="row"><b class="grow">${programWeeksDone(p)} of ${p.weeks || 5} weeks complete</b><span class="pill ${programWeeksDone(p) === (p.weeks || 5) ? 'good' : 'neutral'}">${Math.round(programWeeksDone(p) / (p.weeks || 5) * 100)}%</span></div>
      <div class="bars">${Array.from({ length: p.weeks || 5 }, (_, i) => {
        const st = weekStatus(p, i + 1), f = st.total ? st.done / st.total : 0;
        return `<div class="b"><i class="${f === 1 ? 'full' : f ? 'part' : ''}" style="height:${Math.max(8, f * 100)}%"></i><small>W${i + 1}</small></div>`;
      }).join('')}</div>
    </div>` : ''}

    ${coachSummary(p)}

    <div class="section"><span class="eyebrow">Biggest gains</span><span class="faint tiny">First to best</span></div>
    <div class="card flush">${gains.length ? gains.map(x => `
      <a class="list-item" href="#/progress/${encodeURIComponent(x.key)}">
        <div class="grow"><div style="font-weight:600">${esc(x.name)}</div><div class="muted small num">${fmtNum(x.first)} to ${fmtNum(x.best)} kg</div></div>
        ${sparkline(x.pts.map(o => o.v))}
        <span class="pill good num">+${Math.round(x.gain * 100)}%</span>
      </a>`).join('') : '<div class="muted small" style="padding:14px 0">Keep logging weights to see your gains.</div>'}</div>

    <div class="section"><span class="eyebrow">Recent PRs</span></div>
    <div class="card flush">${prs.slice(0, 6).map(e => `
      <a class="list-item" href="#/progress/${encodeURIComponent(exKey(e.name))}">
        <div class="icon-tile pr-tile">${icon('trophy', 18)}</div>
        <div class="grow"><div style="font-weight:600">${esc(e.name)}</div><div class="muted small">${esc(e.p ? e.p.name : '')} · Week ${e.week}</div></div>
        <div style="text-align:right"><div class="num" style="font-weight:700">${fmtNum(e.v)} kg</div><div class="tiny" style="color:var(--good)">+${fmtNum(e.v - e.prev)} kg</div></div>
      </a>`).join('') || '<div class="muted small" style="padding:14px 0">No PRs yet. They’ll appear here when you beat a previous best.</div>'}</div>

    <div class="section"><span class="eyebrow">Body weight</span><a class="link-btn small" href="#/account">Log weight</a></div>
    ${bw.length > 1 ? `<div class="card"><div class="readout" data-readout="bw"><span class="v num">${fmtNum(bw[bw.length - 1].kg)}</span><span class="muted">kg · latest</span></div>
      ${areaChart(bw.map(b => ({ v: b.kg, tip: b.date, group: '' })), 'bw')}</div>`
      : `<div class="card muted small">${bw.length ? `Latest: <b style="color:var(--text)">${fmtNum(bw[0].kg)} kg</b> on ${esc(bw[0].date)}. Add another entry to see a trend.` : 'Log your body weight in the Account tab to track it here.'}</div>`}`;
}
function progressExercises(exs) {
  const counts = {}; exs.forEach(x => counts[x.cat] = (counts[x.cat] || 0) + 1);
  const cats = CATEGORIES.filter(c => counts[c.id]);
  const list = exs.filter(x => ui.cat === 'all' || x.cat === ui.cat).sort((a, b) => b.lastIdx - a.lastIdx || a.name.localeCompare(b.name));
  return `
    <input type="search" placeholder="Search exercises" data-act="search" style="margin-bottom:10px">
    <div class="chips-scroll">
      <button class="chip ${ui.cat === 'all' ? 'on' : ''}" data-act="cat" data-v="all">All · ${exs.length}</button>
      ${cats.map(c => `<button class="chip ${ui.cat === c.id ? 'on' : ''}" data-act="cat" data-v="${c.id}">${c.name} · ${counts[c.id]}</button>`).join('')}
    </div>
    <div class="card flush" id="exList">${list.map(x => `
      <a class="list-item" href="#/progress/${encodeURIComponent(x.key)}" data-name="${esc(x.name.toLowerCase())}">
        <div class="grow"><div style="font-weight:600">${esc(x.name)}</div>
          <div class="muted small">${x.best != null ? `Best <b style="color:var(--text)" class="num">${fmtNum(x.best)} kg</b> · ` : ''}${x.sessions} session${x.sessions > 1 ? 's' : ''} · last ${esc(x.last.p ? 'P' + x.last.p.order : '')} W${x.last.week}</div></div>
        ${x.pts.length > 1 ? sparkline(x.pts.map(o => o.v)) : ''}
        ${x.gain != null ? `<span class="pill ${x.gain > 0 ? 'good' : x.gain < 0 ? 'down' : 'neutral'} num">${x.gain > 0 ? '+' : ''}${Math.round(x.gain * 100)}%</span>` : ''}
      </a>`).join('')}</div>`;
}
function renderExercise(key) {
  setTab('progress');
  const h = historyFor(key);
  if (!h.length) { setTitle('Exercise', '#/progress'); view.innerHTML = '<div class="card empty">No history yet for this exercise.</div>'; return; }
  const name = canonName(h[h.length - 1].e.name);
  setTitle(name, '#/progress');
  const metrics = {
    max: { label: 'Heaviest', fn: maxKg, unit: 'kg' },
    orm: { label: 'Est. 1RM', fn: est1RM, unit: 'kg' },
    vol: { label: 'Volume', fn: volumeKg, unit: 'kg' },
  };
  const avail = Object.entries(metrics).filter(([, m]) => h.filter(s => m.fn(s.e) != null).length >= 1);
  if (!avail.find(([k]) => k === ui.metric)) ui.metric = avail.length ? avail[0][0] : 'max';
  const m = metrics[ui.metric];
  let best = null;
  const pts = h.map(s => ({ s, v: m.fn(s.e) })).filter(o => o.v != null).map(o => {
    const pr = best != null && o.v > best + 0.01; best = Math.max(best || 0, o.v);
    return { v: o.v, pr, tip: `${o.s.p ? o.s.p.name : ''} · Week ${o.s.week}`, group: o.s.p ? 'P' + o.s.p.order : '' };
  });
  const first = pts.length ? pts[0].v : null, last = pts.length ? pts[pts.length - 1].v : null, top = pts.length ? Math.max(...pts.map(p => p.v)) : null;
  const change = first && last && pts.length > 1 ? (last - first) / first : null;
  const cat = CATEGORIES.find(c => c.id === categoryOf(name));
  // group sessions by program, newest first
  const byProg = [];
  h.slice().reverse().forEach(s => { const g = byProg.find(x => x.pid === s.pid); g ? g.items.push(s) : byProg.push({ pid: s.pid, p: s.p, items: [s] }); });
  view.innerHTML = `
    <div class="eyebrow">${esc(cat ? cat.name : '')}</div>
    <div class="large-title" style="font-size:28px">${esc(name)}</div>
    <div class="grid2" style="margin:12px 0">
      <div class="stat"><div class="v num">${top != null ? fmtNum(top) : '–'}<span class="small muted"> kg</span></div><div class="l">Best ${esc(m.label.toLowerCase())}</div></div>
      <div class="stat"><div class="v num" style="color:${change > 0 ? 'var(--good)' : change < 0 ? '#ff8589' : 'var(--text)'}">${change != null ? (change > 0 ? '+' : '') + Math.round(change * 100) + '%' : '–'}</div><div class="l">Since first session</div></div>
    </div>
    ${avail.length ? `<div class="card">
      <div class="metric-tabs">${avail.map(([k, x]) => `<button class="chip ${k === ui.metric ? 'on' : ''}" data-act="metric" data-v="${k}">${x.label}</button>`).join('')}</div>
      <div class="readout" data-readout="ex"><span class="v num">${last != null ? fmtNum(last) : '–'}</span><span class="muted">kg · latest</span></div>
      ${pts.length > 1 ? areaChart(pts, 'ex') : '<div class="muted small">Need at least 2 sessions to draw a chart.</div>'}
      <div class="faint tiny" style="margin-top:6px">Tap the chart to see each session. Lime dots are PRs. Lb converted to kg.</div>
    </div>` : ''}
    <div class="section"><span class="eyebrow">All sessions · ${h.length}</span></div>
    <div class="card flush">
      ${byProg.map(g => `<div class="prog-group">${esc(g.p ? g.p.name : g.pid)}</div>
        ${g.items.map(s => `<div class="session">
          <div class="row"><b>${periodLabel(s.pid, s.week)}</b><span class="muted small">${esc(dayName(s))}</span>${isPR(s.pid, s.week, s.e) ? '<span class="badge">PR</span>' : ''}<span class="spacer"></span>
            <a class="chip" href="#/day/${s.pid}/${s.week}/${s.did}">Open</a></div>
          <div class="small" style="margin-top:4px;color:#d6d6d6">${esc(fmtEntry(s.e)) || '<span class="muted">—</span>'}</div>
          ${norm(s.e.name) !== key ? `<div class="faint tiny">logged as “${esc(s.e.name)}”</div>` : ''}
        </div>`).join('')}`).join('')}
    </div>`;
}
function dayName(x) { const d = x.p && daysFor(x.p, x.week).find(d => d.id === x.did); return d ? d.name : ''; }

// =====================================================================================
// Account tab
// =====================================================================================
const GOALS = ['Build muscle', 'Lose fat', 'Get stronger', 'Athletic performance', 'General fitness'];
const EXPERIENCE = ['Beginner (< 1 year)', 'Intermediate (1–3 years)', 'Advanced (3+ years)'];
function age(dob) {
  if (!dob) return '';
  const d = new Date(dob), n = new Date();
  let a = n.getFullYear() - d.getFullYear();
  if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--;
  return a > 0 && a < 120 ? a : '';
}
function renderAccount() {
  setTab('account'); setTitle('Account');
  const pr = S.profile, u = Backend.user();
  const initials = (pr.name || u.email).split(/[\s@]/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('');
  const bw = [...S.bodyweight].sort((a, b) => b.date.localeCompare(a.date));
  const nLogs = Object.values(S.logs).filter(entryHasData).length;
  const row = (k, v) => `<div class="kv"><span>${k}</span><span>${v ? esc(v) : '<span class="faint">Not set</span>'}</span></div>`;
  view.innerHTML = `
    <div class="row" style="margin:8px 0 18px">
      <div class="avatar">${esc(initials)}</div>
      <div class="grow"><h2>${esc(pr.name || 'Your profile')}</h2><div class="muted small">${esc(u.email)}</div>
        <div class="small" style="margin-top:4px">${Backend.remote ? '<span class="pill good">' + icon('cloud', 14) + 'Cloud sync on</span>' : '<span class="pill warn">Demo mode · this browser only</span>'}</div></div>
    </div>

    <div class="section"><span class="eyebrow">Profile</span><button class="link-btn small" data-act="edit-profile">Edit</button></div>
    <div class="card flush">
      ${row('Name', pr.name)}
      ${row('Age', age(pr.dob) ? age(pr.dob) + ' years' : '')}
      ${row('Sex', pr.sex)}
      ${row('Height', pr.heightCm ? pr.heightCm + ' cm' : '')}
      ${row('Goal', pr.goal)}
      ${row('Experience', pr.experience)}
      ${row('Training days / week', pr.daysPerWeek)}
      ${row('Trainer', pr.trainer)}
      ${row('Preferred unit', pr.unit === 'lb' ? 'Pounds (lb)' : 'Kilograms (kg)')}
      ${pr.injuries ? `<div class="kv" style="display:block"><span>Injuries / limitations</span><div style="margin-top:4px">${esc(pr.injuries)}</div></div>` : row('Injuries / limitations', '')}
    </div>

    <div class="section"><span class="eyebrow">Body weight</span><button class="link-btn small" data-act="log-bw">+ Log</button></div>
    <div class="card flush">
      ${bw.length ? bw.slice(0, 5).map(b => `<div class="kv"><span>${esc(b.date)}</span><span class="row" style="gap:12px"><b class="num">${fmtNum(b.kg)} kg</b><button class="link-btn tiny" data-act="del-bw" data-date="${esc(b.date)}" aria-label="Delete entry">${icon('x', 16)}</button></span></div>`).join('')
        : '<div class="muted small" style="padding:14px 0">No entries yet. Log your weight to track it on the Progress tab.</div>'}
    </div>

    ${coachAccountSection()}

    <div class="section"><span class="eyebrow">Programs</span><span class="row" style="gap:4px"><button class="link-btn small" data-act="new-program">+ New</button><button class="link-btn small" data-act="import">+ Import</button></span></div>
    <div class="card flush">
      ${programs().map(p => { const dup = programs().filter(x => x.name.trim().toLowerCase() === p.name.trim().toLowerCase()).length > 1;
        return `<div class="list-item"><div class="grow"><div style="font-weight:600">${esc(p.name)}${dup ? ' <span class="pill warn">Possible duplicate</span>' : ''}</div>
        <div class="muted small">${esc(styleOf(p).short)} · ${programWeeksDone(p)}/${p.weeks || 5} weeks done · ${esc(p.source || '')}${dup ? ` · ${p.addedAt ? `imported ${esc(p.addedAt)}` : 'original'}` : ''}</div></div>
        ${isCurrent(p.id) ? '<span class="pill good">Current</span>' : `<button class="chip" data-act="set-current" data-id="${esc(p.id)}">Make current</button>`}
        <button class="icon-btn del-btn" data-act="program-menu" data-id="${esc(p.id)}" aria-label="More for ${esc(p.name)}">${ICON_MORE}</button></div>`; }).join('')
        || '<div class="muted small" style="padding:14px 0">No programs yet.</div>'}
    </div>

    <div class="section"><span class="eyebrow">Rest timer</span></div>
    <div class="card flush">
      <div class="list-item"><div class="grow"><div style="font-weight:600">End-of-rest sound</div>
        <div class="muted small">${timerSoundOn() ? esc(TIMER_SOUNDS[timerTone()].name) : 'Muted (vibrate only)'} · this device</div></div>
        <button class="chip" data-act="pick-timer-sound">Change</button></div>
    </div>

    <div class="section"><span class="eyebrow">Data</span></div>
    <div class="card">
      <div class="muted small" style="margin-bottom:12px">${programs().length} programs · ${singles().length} one-off workouts · ${nLogs} logged exercises · ${Object.keys(S.done).length} workouts done. ${Backend.remote ? 'Saved to your private cloud account.' : 'Saved in this browser.'}</div>
      <button class="btn" data-act="trainer-export" data-pid="${esc((currentProgram() || {}).id || '')}">Export for my trainer</button>
      <div style="height:8px"></div>
      <button class="btn secondary" data-act="export">Download a backup file</button>
    </div>

    <div class="section"><span class="eyebrow">Security</span></div>
    <div class="card stack">
      <button class="btn secondary" data-act="change-pass">Change password</button>
      <button class="btn secondary" data-act="signout">Sign out</button>
      <button class="btn danger" data-act="wipe">Delete all my training data</button>
    </div>
    <p class="faint tiny" style="text-align:center">Lift Log v2 · your data is private to your account</p>`;
  coachFillAccount();
}
function sheet(html, onSubmit, onClose) {
  const bg = document.createElement('div'); bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab" aria-hidden="true"></div>${html}</div>`;
  const h = bg.querySelector('h2'); if (h) { h.id = h.id || 'sh' + Math.random().toString(36).slice(2, 8); bg.firstChild.setAttribute('aria-labelledby', h.id); }
  const opener = document.activeElement;  // focus goes back here when the sheet closes
  document.body.appendChild(bg);
  const onKey = ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); return; }
    if (ev.key !== 'Tab') return;  // keep keyboard focus inside the sheet
    const f = [...bg.querySelectorAll('button,a[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.offsetParent);
    if (!f.length) return;
    if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
    else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
  };
  document.addEventListener('keydown', onKey);
  const close = () => { if (!bg.isConnected) return; bg.remove(); document.removeEventListener('keydown', onKey); if (opener && opener.isConnected && opener.focus) opener.focus({ preventScroll: true }); if (onClose) onClose(); };
  bg.addEventListener('click', ev => { if (ev.target === bg || ev.target.closest('[data-close]')) close(); });
  const form = bg.querySelector('form');
  if (form) form.addEventListener('submit', async ev => { ev.preventDefault(); if (await onSubmit(Object.fromEntries(new FormData(form)), form) !== false) close(); });
  const first = bg.querySelector('input,select,textarea'); if (first && !/Mobi/.test(navigator.userAgent)) first.focus();
  return close;
}
// In-app questions instead of the browser's confirm()/alert(): they look like the app, and work in
// places that block browser pop-ups. askUser resolves true/false; tellUser resolves when dismissed.
function askUser(msg, { ok = 'OK', cancel = 'Cancel', danger = false, title = '' } = {}) {
  return new Promise(resolve => {
    let answer = false;
    const close = sheet(`${title ? `<h2 style="margin-bottom:6px">${esc(title)}</h2>` : ''}<p class="ask-msg">${esc(msg)}</p>
      <div class="stack"><button class="btn ${danger ? 'danger-solid' : ''}" data-ask="yes">${esc(ok)}</button>
      ${cancel ? `<button class="btn secondary" data-ask="no">${esc(cancel)}</button>` : ''}</div>`, null, () => resolve(answer));
    document.querySelectorAll('[data-ask]').forEach(b => b.addEventListener('click', () => { answer = b.dataset.ask === 'yes'; close(); }));
    const yes = document.querySelector('[data-ask="yes"]'); if (yes && !/Mobi/.test(navigator.userAgent)) yes.focus();
  });
}
const tellUser = (msg, title) => askUser(msg, { cancel: '', title });
function pickTimerSound() {
  const rows = () => [...Object.entries(TIMER_SOUNDS).map(([k, s]) => [k, s.name, s.hint]), ['off', 'Silent', 'Vibrate only']].map(([k, name, hint]) => {
    const on = timerSoundOn() ? timerTone() === k : k === 'off';
    return `<div class="list-item sound-opt${on ? ' on' : ''}">
      <button class="grow sound-pick" data-tone="${k}" aria-pressed="${on}"><span class="sound-dot" aria-hidden="true"></span>
        <span><span style="font-weight:600;display:block">${esc(name)}</span><span class="muted small">${esc(hint)}</span></span></button>
      ${k === 'off' ? '' : `<button class="icon-btn" data-preview="${k}" aria-label="Play ${esc(name)}">${icon('play', 18)}</button>`}</div>`;
  }).join('');
  sheet(`<h2 style="margin-bottom:4px">End-of-rest sound</h2>
    <p class="muted small" style="margin:0 0 12px">Plays when your rest is over. Tap the play button to hear it.</p>
    <div class="card flush sound-list">${rows()}</div>
    <button class="btn" data-close style="margin-top:14px">Done</button>`);
  const list = $('.sound-list');
  list.addEventListener('click', ev => {
    const pv = ev.target.closest('[data-preview]'), pk = ev.target.closest('[data-tone]');
    if (pv) { unlockAudio(); playTimerSound(pv.dataset.preview); return; }
    if (!pk) return;
    const k = pk.dataset.tone;
    if (k === 'off') localStorage.setItem(SOUND_KEY, 'off');
    else { localStorage.setItem(SOUND_KEY, 'on'); localStorage.setItem(TONE_KEY, k); unlockAudio(); playTimerSound(k); }
    list.innerHTML = rows(); renderSoundBtn(); if (location.hash.startsWith('#/account')) renderAccount();
  });
}
const opt = (list, cur) =>`<option value="">—</option>` + list.map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
function editProfile() {
  const p = S.profile;
  sheet(`<h2 style="margin-bottom:14px">Edit profile</h2>
    <form>
      <label class="field"><span>Name</span><input name="name" value="${esc(p.name)}"></label>
      <div class="grid2">
        <label class="field"><span>Date of birth</span><input name="dob" type="date" value="${esc(p.dob)}"></label>
        <label class="field"><span>Sex</span><select name="sex">${opt(['Female', 'Male', 'Other', 'Prefer not to say'], p.sex)}</select></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Height (cm)</span><input name="heightCm" inputmode="decimal" value="${esc(p.heightCm)}"></label>
        <label class="field"><span>Days / week</span><select name="daysPerWeek">${opt(['1', '2', '3', '4', '5', '6', '7'], p.daysPerWeek)}</select></label>
      </div>
      <label class="field"><span>Main goal</span><select name="goal">${opt(GOALS, p.goal)}</select></label>
      <label class="field"><span>Training experience</span><select name="experience">${opt(EXPERIENCE, p.experience)}</select></label>
      <label class="field"><span>Trainer name</span><input name="trainer" value="${esc(p.trainer)}"></label>
      <label class="field"><span>Preferred unit for new exercises</span><select name="unit"><option value="kg" ${p.unit !== 'lb' ? 'selected' : ''}>Kilograms (kg)</option><option value="lb" ${p.unit === 'lb' ? 'selected' : ''}>Pounds (lb)</option></select></label>
      <label class="field"><span>Injuries / limitations</span><textarea name="injuries" rows="3" placeholder="e.g. left knee pain on deep lunges">${esc(p.injuries)}</textarea></label>
      <button class="btn" type="submit">Save profile</button>
      <div style="height:8px"></div><button class="btn secondary" type="button" data-close>Cancel</button>
    </form>`, f => { Object.assign(S.profile, f); save(); toast('Profile saved'); renderAccount(); });
}
function logBodyweight() {
  const last = [...S.bodyweight].sort((a, b) => b.date.localeCompare(a.date))[0];
  sheet(`<h2 style="margin-bottom:14px">Log body weight</h2>
    <form>
      <div class="grid2">
        <label class="field"><span>Weight</span><input name="w" inputmode="decimal" required placeholder="${last ? fmtNum(last.kg) : ''}"></label>
        <label class="field"><span>Unit</span><select name="unit"><option value="kg">kg</option><option value="lb" ${S.profile.unit === 'lb' ? 'selected' : ''}>lb</option></select></label>
      </div>
      <label class="field"><span>Date</span><input name="date" type="date" value="${today()}" required></label>
      <button class="btn" type="submit">Save</button>
    </form>`, f => {
    const v = parseFloat(String(f.w).replace(',', '.'));
    if (!(v > 0)) { toast('Enter a valid weight'); return false; }
    S.bodyweight = S.bodyweight.filter(b => b.date !== f.date);
    S.bodyweight.push({ date: f.date, kg: Math.round(toKg(v, f.unit) * 10) / 10 });
    save(); toast('Weight logged'); route();
  });
}
function changePassword() {
  sheet(`<h2 style="margin-bottom:14px">Change password</h2>
    <form><label class="field"><span>New password</span><input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
    <button class="btn" type="submit">Update password</button></form>`, async (f, form) => {
    try { await Backend.updatePassword(f.password); toast('Password updated'); }
    catch (e) { form.insertAdjacentHTML('afterbegin', `<div class="notice err">${esc(e.message === 'offline' ? 'No connection' : e.message)}</div>`); return false; }
  });
}

function exportBackup() {
  const data = { type: 'wpa-backup', version: 2, exportedAt: new Date().toISOString(), ...S };
  const name = `liftlog-backup-${today()}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  const done = () => { S.settings.lastBackup = today(); save(); };
  const download = () => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); done();
  };
  if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).then(done).catch(err => { if (err.name !== 'AbortError') download(); });
  else download();
}
function styleChips(p) {
  const st = styleOf(p);
  return `<div class="style-row"><button class="style-chip" data-act="style-info" data-id="${esc(p.id)}" aria-label="Training type: ${esc(st.label)}">
      ${icon(st.icon, 16)}<b>${esc(st.label)}</b>${st.manual ? '' : '<i>auto</i>'}</button>
    ${st.tags.map(t => `<span class="style-tag">${esc(t)}</span>`).join('')}</div>`;
}
function openStyleInfo(pid) {
  const p = prog(pid); if (!p) return;
  const st = styleOf(p), pred = st.predicted;
  const conf = Math.round(pred.confidence * 100);
  const confText = pred.confidence >= 0.75 ? 'Strong match' : pred.confidence >= 0.55 ? 'Likely' : `Mixed: also close to ${pred.runnerUp}`;
  const close = sheet(`<div class="style-head"><div class="style-icon">${icon(st.icon, 24)}</div><div class="grow">
      <span class="eyebrow">${esc(p.name)} · training type</span><h2 style="margin:2px 0 0">${esc(st.label)}</h2>
      <div class="muted small">${st.manual ? 'Set by you' : `Predicted from the exercises · ${confText} (${conf}%)`}</div></div></div>
    <p class="small" style="margin:12px 0">${esc(st.about)}</p>
    ${st.tags.length ? `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:12px">${st.tags.map(t => `<span class="style-tag">${esc(t)}</span>`).join('')}</div>` : ''}
    ${pred.reasons.length ? `<div class="eyebrow" style="margin-bottom:6px">${st.manual ? `Why the app guessed ${esc(pred.short)}` : 'Why'}</div>
      <ul class="style-why">${pred.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
    <div class="eyebrow" style="margin:14px 0 8px">Not right? Pick the type</div>
    <div class="style-grid">${Object.entries(TrainStyle.STYLES).map(([id, s]) =>
      `<button class="chip ${id === st.id ? 'on' : ''}" data-style="${id}">${icon(s.icon, 16)}${esc(s.short)}</button>`).join('')}</div>
    ${st.manual ? `<button class="btn secondary" data-style="" style="margin-top:14px">Use the prediction (${esc(pred.short)})</button>` : ''}`);
  document.querySelectorAll('[data-style]').forEach(b => b.addEventListener('click', () => {
    const v = b.dataset.style;
    if (v && v === pred.id && !p.style) { close(); return; }
    if (v && v !== pred.id) p.style = v; else delete p.style;
    save(); close(); toast(p.style ? `Set to ${TrainStyle.STYLES[v].label}` : 'Using the prediction again'); route();
  }));
}
function deleteProgram(pid) {
  const p = prog(pid); if (!p) return;
  const pre = pid + '|';
  const logKeys = Object.keys(S.logs).filter(k => k.startsWith(pre));
  const typed = logKeys.filter(k => !S.logs[k].imported && entryHasData(S.logs[k])).length;
  const doneKeys = Object.keys(S.done).filter(k => k.startsWith(pre));
  const close = sheet(`<h2 style="margin-bottom:8px">Delete ${esc(p.name)}?</h2>
    <p class="muted small" style="margin-bottom:14px">This removes the program, its ${logKeys.length} logged exercise${logKeys.length === 1 ? '' : 's'}${typed ? ` (${typed} you typed yourself)` : ''} and ${doneKeys.length} workout${doneKeys.length === 1 ? '' : 's'} marked done. Your other programs aren’t touched. This can’t be undone unless you have a backup file.</p>
    <button class="btn danger" type="button" data-confirm-del>Delete program</button>
    <div style="height:8px"></div><button class="btn secondary" type="button" data-close>Cancel</button>`);
  document.querySelector('[data-confirm-del]').addEventListener('click', () => {
    S.programs = S.programs.filter(x => x.id !== pid);
    logKeys.forEach(k => delete S.logs[k]);
    doneKeys.forEach(k => delete S.done[k]);
    delete S.settings.weekByProgram[pid];
    forgetCurrent(pid);
    save(); close(); toast(`${p.name} deleted`); route();
  });
}
function programMenu(pid) {
  const p = prog(pid); if (!p) return;
  const isCur = isCurrent(pid);
  const close = sheet(`<h2 style="margin-bottom:4px">${esc(p.name)}</h2><div class="muted small" style="margin-bottom:14px">${esc(styleOf(p).label)} · ${programWeeksDone(p)}/${p.weeks || 5} weeks done</div>
    <div class="stack">
      ${isCur ? '' : '<button class="btn secondary" data-m="current">Make current</button>'}
      <button class="btn secondary" data-m="dates">${schedOf(p) ? `Dates: ${esc(fmtRange(schedOf(p).start, schedOf(p).end))}` : 'Set start & end dates'}</button>
      <button class="btn secondary" data-m="edit">Edit program (weeks, workouts, exercises, rules)</button>
      <button class="btn secondary" data-m="export">Export for my trainer</button>
      <button class="btn danger" data-m="delete">Delete program</button>
    </div>`);
  document.querySelectorAll('[data-m]').forEach(b => b.addEventListener('click', () => {
    const a = b.dataset.m; close();
    if (a === 'current') { setCurrent(pid); save(); route(); }
    else if (a === 'edit') location.hash = '#/build/' + encodeURIComponent(pid);
    else if (a === 'dates') myProgramDates(pid);
    else if (a === 'export') openExport({ pid, scope: 'program' });
    else if (a === 'delete') deleteProgram(pid);
  }));
}
async function importData(obj) {
  if (!obj || !Array.isArray(obj.programs)) throw new Error('This is not a Lift Log file');
  if (obj.type === 'wpa-backup') {
    if ((S.programs.length || Object.keys(S.logs).length) && !(await askUser('Restore this backup? It replaces all training data in your account.', { ok: 'Restore backup', danger: true }))) return;
    const keepProfile = S.profile;
    S = normalize(obj);
    if (!obj.profile) S.profile = keepProfile;
    S.settings.currentProgram = null; S.settings.currentBySource = {}; S.settings.weekByProgram = {};
    save(); toast('Backup restored'); location.hash = '#/'; route(); return;
  }
  let addedL = 0, newProgram = false;
  for (const p of obj.programs) {
    const i = S.programs.findIndex(x => x.id === p.id);
    if (i >= 0) S.programs[i] = { ...p, addedAt: S.programs[i].addedAt, style: S.programs[i].style }; else { S.programs.push({ ...p, addedAt: today() }); newProgram = true; }
  }
  // Add new history; refresh entries that came from an earlier import (never overwrite what the user typed)
  for (const [k, e] of Object.entries(obj.logs || {})) if (!S.logs[k] || S.logs[k].imported) { if (!S.logs[k]) addedL++; S.logs[k] = e; }
  for (const [k, d] of Object.entries(obj.done || {})) if (!S.done[k]) S.done[k] = d;
  if (newProgram) setCurrent([...obj.programs].sort((a, b) => b.order - a.order)[0].id);
  save();
  const one = obj.programs.length === 1 ? styleOf(prog(obj.programs[0].id)) : null;
  toast(`Imported ${obj.programs.length} program${obj.programs.length > 1 ? 's' : ''}${addedL ? ` and ${addedL} history entries` : ''}${one ? `. Looks like ${one.label}` : ''}`);
  location.hash = '#/'; route();
}

// =====================================================================================
// Events
// =====================================================================================
document.addEventListener('submit', ev => {
  const f = ev.target.closest('form[data-form]');
  if (f) { ev.preventDefault(); onAuthSubmit(f); }
});
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act, card = t.closest('.ex');
  switch (act) {
    case 'auth': showAuth(t.dataset.mode); break;
    case 'open-programs': openProgramPicker(); break;
    case 'other-email': { const i = view.querySelector('input[name=email]'); i.value = ''; i.focus(); t.closest('.alt').remove(); break; }
    case 'pick-week': { const p = currentProgram(); S.settings.weekByProgram[p.id] = +t.dataset.week; save(); renderHome(); window.scrollTo(0, 0); break; }
    case 'toggle-day': {
      const p = currentProgram(); toggleDay(p.id, currentWeek(p), t.dataset.day); renderHome(); break;
    }
    case 'day-skip': case 'day-unskip': {
      const [, pid, week, did] = location.hash.replace(/^#\/?/, '').split('/');
      if (act === 'day-unskip') { delete S.skipped[dayKey(decodeURIComponent(pid), +week, did)]; save(); toast('Skip removed'); renderDay(decodeURIComponent(pid), +week, did); }
      else skipWorkout(decodeURIComponent(pid), +week, did);
      break;
    }
    case 'day-done': {
      const [, pid, week, did] = location.hash.replace(/^#\/?/, '').split('/');
      const on = toggleDay(decodeURIComponent(pid), +week, did);
      if (on) { if (prog(decodeURIComponent(pid)).kind !== 'single') S.settings.weekByProgram[pid] = +week; location.hash = '#/'; } else renderDay(decodeURIComponent(pid), +week, did);
      break;
    }
    case 'new-program': draft = null; if (location.hash === '#/build/new') route(); else location.hash = '#/build/new'; break;
    case 'new-single': draft = null; if (location.hash === '#/build/new-single') route(); else location.hash = '#/build/new-single'; break;
    case 'open-single': openWorkoutSheet(t.dataset.id); break;
    case 'start-single': startSession(t.dataset.id); break;
    case 'session-date': changeSessionDate(t.dataset.id, t.dataset.n); break;
    case 'edit-program': location.hash = '#/build/' + encodeURIComponent(t.dataset.id); break;
    case 'program-menu': programMenu(t.dataset.id); break;
    case 'trainer-export': openExport({ pid: t.dataset.pid, week: t.dataset.week ? +t.dataset.week : null, did: t.dataset.did || null }); break;
    case 'timer': unlockAudio(); startTimer(+t.dataset.sec); break;
    case 'timer-add': if (timer.mode === 'watch') break; if (timer.beeped && timer.mode === 'rest') startTimer(15); else { timer.end += 15000; timer.total += 15; timer.counted = -1; tick(); } break;
    case 'timer-stop': timer.mode === 'rest' ? stopTimer() : finishSetTimer(true); break;
    case 'set-timer': {
      unlockAudio();
      const ins = [...card.querySelectorAll('input[data-f="r"]')], i = Math.max(0, ins.findIndex(x => !x.value.trim()));
      const idx = ins.length && ins.every(x => x.value.trim()) ? ins.length - 1 : i;
      const list = t.dataset.secs.split(',').map(Number), secs = list[idx] || list.find(Boolean) || 0;
      startSetTimer({ key: card.dataset.key, name: card.dataset.name, sets: +card.dataset.sets, i: idx, secs, rest: +t.dataset.rest || 0 });
      break;
    }
    case 'timer-sound': localStorage.setItem(SOUND_KEY, timerSoundOn() ? 'off' : 'on'); renderSoundBtn(); if (timerSoundOn()) { unlockAudio(); countTick(); } break;
    case 'use-rec': {
      const [pid, week, did, eid] = card.dataset.key.split('|');
      const p = prog(pid), day = daysFor(p, +week).find(d => d.id === did), ex = day.exercises.find(x => x.id === eid);
      const rec = recommend(p, +week, day, ex);
      if (!rec || !rec.weights) break;
      if (entryHasData(S.logs[card.dataset.key]) && !(await askUser('Replace the weights you entered with the suggested ones?', { ok: 'Replace' }))) break;
      const prev = previousEntry(pid, +week, did, eid, ex.name);
      const e = entryFor(card);
      e.sets = rec.weights.map((w, i) => ({ w, r: (e.sets[i] && e.sets[i].r) || '' }));
      if (prev) { e.unit = prev.e.unit || 'kg'; e.each = !!prev.e.each; }
      save(); rerenderCard(card); toast('Suggested weights filled in'); break;
    }
    case 'copy-last': {
      const [pid, week, did, eid] = card.dataset.key.split('|');
      const prev = previousEntry(pid, +week, did, eid, card.dataset.name);
      if (!prev) break;
      if (entryHasData(S.logs[card.dataset.key]) && !(await askUser('Replace what you entered with last time’s numbers?', { ok: 'Replace' }))) break;
      const e = entryFor(card);
      e.sets = prev.e.sets.map(s => ({ w: s.w, r: s.r })); e.unit = prev.e.unit || 'kg'; e.each = !!prev.e.each;
      save(); rerenderCard(card); break;
    }
    case 'add-set': { const e = entryFor(card); e.sets.push({ w: '', r: '' }); save(); rerenderCard(card); break; }
    case 'del-set': { const e = entryFor(card); if (e.sets.length > 1) e.sets.pop(); save(); rerenderCard(card); break; }
    case 'unit': { const e = entryFor(card); e.unit = e.unit === 'lb' ? 'kg' : 'lb'; save(); rerenderCard(card); break; }
    case 'each': { const e = entryFor(card); e.each = !e.each; save(); rerenderCard(card); break; }
    case 'del-extra': if (await askUser('Remove this added exercise for this week?', { ok: 'Remove', danger: true })) { delete S.logs[card.dataset.key]; save(); card.remove(); } break;
    case 'add-extra': {
      sheet(`<h2 style="margin-bottom:14px">Add an exercise</h2><form>
        <label class="field"><span>Exercise name</span><input name="name" list="exNames" required placeholder="e.g. Leg Curls"></label>
        <datalist id="exNames">${[...new Set(allExercises().map(x => x.name))].sort().map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        <button class="btn" type="submit">Add</button></form>`, f => {
        const [, pid, week, did] = location.hash.replace(/^#\/?/, '').split('/');
        const name = f.name.trim(); if (!name) return false;
        const k = logKey(pid, +week, did, 'x-' + slug(name));
        if (!S.logs[k]) S.logs[k] = { name, extra: true, sets: [{ w: '', r: '' }, { w: '', r: '' }, { w: '', r: '' }], unit: S.profile.unit || 'kg', each: false, note: '', date: today() };
        save(); route();
      });
      break;
    }
    case 'ptab': ui.progressTab = t.dataset.v; renderProgress(); break;
    case 'cat': ui.cat = t.dataset.v; renderProgress(); break;
    case 'metric': ui.metric = t.dataset.v; renderExercise(location.hash.split('/')[2] ? decodeURIComponent(location.hash.split('/')[2]) : ''); break;
    case 'chart-tip': {
      const svg = t.closest('svg'), ro = svg.closest('.card').querySelector('.readout');
      if (ro) ro.innerHTML = `<span class="v num">${esc(t.dataset.tip.split(' ')[0])}</span><span class="muted">${esc(t.dataset.tip.split(' ')[1] || '')} · ${esc(t.dataset.sub)}</span>`;
      break;
    }
    case 'edit-profile': editProfile(); break;
    case 'pick-timer-sound': pickTimerSound(); break;
    case 'log-bw': logBodyweight(); break;
    case 'del-bw': if (await askUser('Delete this weight entry?', { ok: 'Delete', danger: true })) { S.bodyweight = S.bodyweight.filter(b => b.date !== t.dataset.date); save(); renderAccount(); } break;
    case 'set-current': setCurrent(t.dataset.id); save(); renderAccount(); break;
    case 'view-current': S.settings.currentProgram = t.dataset.id; save(); renderHome(); break;
    case 'prog-dd': toggleProgDD(); break;
    case 'add-program': openAddProgram(); break;
    case 'del-program': deleteProgram(t.dataset.id); break;
    case 'style-info': openStyleInfo(t.dataset.id); break;
    case 'export': exportBackup(); break;
    case 'import': coachTarget = null; $('#fileInput').click(); break;
    case 'change-pass': changePassword(); break;
    case 'signout': signOut(); break;
    case 'wipe':
      if (await askUser('Delete ALL your programs, logs and progress? This cannot be undone. Download a backup first if unsure.', { ok: 'Delete everything', danger: true })
        && await askUser('Really delete everything? There is no way to get it back.', { ok: 'Yes, delete it all', danger: true })) {
        const profile = S.profile; S = blank(); S.profile = profile; save(); toast('Training data deleted'); location.hash = '#/'; route();
      }
      break;
  }
});
function openProgramPicker() {
  const cur = currentProgram();
  const close = sheet(`<h2 style="margin-bottom:4px">Choose program</h2><div class="muted small" style="margin-bottom:12px">Switch which program the Workout tab shows.</div>
    <div class="pick-list">${programs().map(x => {
      const wd = programWeeksDone(x), total = x.weeks || 5, on = x.id === cur.id;
      return `<button class="pick-item ${on ? 'on' : ''}" data-pick="${esc(x.id)}">
        <div class="ring sm">${ring(wd / total, 36, 4)}</div>
        <div class="grow"><div style="font-weight:650">${esc(x.name)}${isCurrent(x.id) ? ' <span class="pill good">Current</span>' : ''}</div>
          <div class="muted small">${esc(styleOf(x).short)} · ${wd === total ? 'Completed' : `${wd} of ${total} weeks done`}${x.variants.length > 1 ? ' · adjusted plan' : ''}${x.from ? ' · from ' + esc(firstName(x.from.name) || 'trainer') : ''}</div></div>
        ${on ? `<span class="pick-check">${ICON_CHECK}</span>` : ''}
      </button>`;
    }).join('')}</div>
    <div class="grid2" style="margin-top:14px"><button class="btn secondary" data-close data-act="new-program">+ Create program</button><button class="btn secondary" data-close data-act="edit-program" data-id="${esc(cur.id)}">Edit ${esc(cur.name)}</button></div>`);
  document.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
    setCurrent(b.dataset.pick); save(); close(); renderHome(); window.scrollTo(0, 0);
  }));
}
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.dataset.act === 'search') {
    const q = t.value.toLowerCase().trim();
    document.querySelectorAll('#exList .list-item').forEach(el => { el.style.display = el.dataset.name.includes(q) ? '' : 'none'; });
    return;
  }
  const card = t.closest('.ex');
  if (!card || !t.dataset.f) return;
  const e = entryFor(card);
  if (t.dataset.f === 'note') e.note = t.value;
  else { const i = +t.dataset.i; while (e.sets.length <= i) e.sets.push({ w: '', r: '' }); e.sets[i][t.dataset.f] = t.value.trim(); }
  save();
  const [pid, week] = card.dataset.key.split('|');
  const badge = card.querySelector('.badge'); if (badge) badge.hidden = !isPR(pid, +week, e);
});
$('#fileInput').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = '';
  if (!f) return;
  if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') return importPdf(f);
  if (/\.(xlsx|xlsm|xls|csv)$/i.test(f.name) || /spreadsheet|ms-excel|csv/.test(f.type)) return importSheet(f);
  if (coachImportTarget()) { coachTarget = null; return tellUser('For a client, import a PDF or Excel program file.'); }
  try { await importData(JSON.parse(await f.text())); } catch (e) { tellUser('Could not import: ' + e.message); }
});

// =====================================================================================
// Rest timer: rings + vibrates when rest is over.
// iPhone notes: Safari has no vibration API, so a haptic tick is triggered through an iOS 18+
// switch control instead (Android uses navigator.vibrate). Sound needs the AudioContext to be
// unlocked by a tap (starting the timer does that), and the screen is kept awake while resting
// because iOS pauses web apps when the phone locks.
// =====================================================================================
const timer = { end: 0, total: 0, iv: null, hide: null, beeped: false, counted: -1, mode: 'rest', ctx: null, start: 0 };
let audioCtx = null, wakeLock = null;
const SOUND_KEY = 'liftlog:timer-sound';
const timerSoundOn = () => localStorage.getItem(SOUND_KEY) !== 'off';
function unlockAudio() {
  try {
    // short alert sounds: mix with (and duck) music instead of stopping it
    if (navigator.audioSession) navigator.audioSession.type = 'transient';
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume();
    // play one silent sample inside the tap so iOS fully unlocks output
    const b = audioCtx.createBuffer(1, 1, 22050), s = audioCtx.createBufferSource();
    s.buffer = b; s.connect(audioCtx.destination); s.start(0);
  } catch (e) { /* no audio */ }
}
function tone(freq, at, len, vol = 0.6, type = 'triangle') {
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type; o.frequency.value = freq; o.connect(g); g.connect(audioCtx.destination);
  const t0 = audioCtx.currentTime + at;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
  g.gain.setValueAtTime(vol, t0 + len * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
  o.start(t0); o.stop(t0 + len + 0.05);
}
// iOS 18+: toggling a native switch gives a haptic tick (no vibration API on iPhone)
let hapticEl = null;
function hapticTick() {
  try {
    if (navigator.vibrate) return;  // Android handles it with vibrate()
    if (!hapticEl) {
      hapticEl = document.createElement('label');
      hapticEl.setAttribute('aria-hidden', 'true');
      hapticEl.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
      hapticEl.innerHTML = '<input type="checkbox" switch tabindex="-1">';
      document.body.appendChild(hapticEl);
    }
    hapticEl.click();
  } catch (e) { /* no haptics */ }
}
function buzz(pattern) {
  if (navigator.vibrate) { navigator.vibrate(pattern); return; }
  let t = 0;
  pattern.forEach((ms, i) => { if (i % 2 === 0) for (let k = 0; k < ms; k += 120) setTimeout(hapticTick, t + k); t += ms; });
}
// struck note: instant attack, natural fade (sounds like a bell/mallet, not a buzzer)
function pluck(freq, at, decay, vol, partials = [[1, 1]]) {
  const t0 = audioCtx.currentTime + at, g = audioCtx.createGain();
  g.connect(audioCtx.destination);
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
  partials.forEach(([mult, amp]) => {
    const o = audioCtx.createOscillator(), pg = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = freq * mult; pg.gain.value = amp;
    o.connect(pg); pg.connect(g); o.start(t0); o.stop(t0 + decay + 0.05);
  });
}
// end-of-rest sounds, chosen per device in Account
const TIMER_SOUNDS = {
  chime: { name: 'Soft chime', hint: 'Two gentle notes', play: () => { pluck(659, 0, 1.4, 0.32, [[1, 1], [2, 0.15]]); pluck(988, 0.28, 1.8, 0.3, [[1, 1], [2, 0.12]]); } },
  bell: { name: 'Bell', hint: 'One warm strike', play: () => pluck(523, 0, 2.6, 0.34, [[1, 1], [2.76, 0.18], [5.4, 0.06]]) },
  marimba: { name: 'Marimba', hint: 'Two soft wooden notes', play: () => { pluck(523, 0, 0.6, 0.4, [[1, 1], [4, 0.1]]); pluck(784, 0.18, 0.8, 0.38, [[1, 1], [4, 0.1]]); } },
  rise: { name: 'Rise', hint: 'Three notes going up', play: () => [523, 659, 784].forEach((f, i) => pluck(f, i * 0.16, 1.1, 0.28, [[1, 1], [2, 0.1]])) },
  classic: { name: 'Classic beep', hint: 'Loud, repeats 3 times', loud: true, play: () => [0, 0.7, 1.4].forEach(d => { tone(988, d, 0.22, 0.75); tone(1319, d + 0.24, 0.32, 0.75); }) },
};
const TONE_KEY = 'liftlog:timer-tone';
const timerTone = () => TIMER_SOUNDS[localStorage.getItem(TONE_KEY)] ? localStorage.getItem(TONE_KEY) : 'chime';
function countTick() {  // last 3 seconds: a quiet tick (the classic sound keeps its beeps)
  if (timerSoundOn() && audioCtx) {
    if (TIMER_SOUNDS[timerTone()].loud) tone(660, 0, 0.12, 0.35, 'sine');
    else pluck(1320, 0, 0.09, 0.07);
  }
  buzz([40]);
}
function playTimerSound(key) {
  if (!audioCtx) return;
  if (audioCtx.state !== 'running') audioCtx.resume();
  try { TIMER_SOUNDS[key].play(); } catch (e) { /* no audio */ }
}
function ringAlarm() {
  if (timerSoundOn()) playTimerSound(timerTone());
  buzz([400, 150, 400, 150, 400]);
}
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { wakeLock = null; }
}
function renderSoundBtn() {
  const b = $('#timerSound'); if (!b) return;
  const on = timerSoundOn();
  b.innerHTML = icon(on ? 'bell' : 'bellOff', 18);
  b.setAttribute('aria-label', on ? 'Mute timer sound' : 'Turn timer sound on');
  b.setAttribute('aria-pressed', on ? 'false' : 'true');
  b.classList.toggle('muted', !on);
}
function setTimerLook(label, stop) {
  $('#timerLabel').textContent = label; $('#timerStop').textContent = stop;
  $('#timer').classList.toggle('work', timer.mode !== 'rest');
}
function startTimer(sec) {
  timer.mode = 'rest'; timer.ctx = null; setTimerLook('Rest', 'Done');
  timer.total = sec; timer.end = Date.now() + sec * 1000; timer.beeped = false; timer.counted = -1;
  $('#timer').hidden = false; $('#timer').classList.remove('done'); document.body.classList.add('timer-on');
  renderSoundBtn(); keepAwake(true);
  clearInterval(timer.iv); clearTimeout(timer.hide); timer.iv = setInterval(tick, 200); tick();
}
function stopTimer() {
  clearInterval(timer.iv); clearTimeout(timer.hide); timer.beeped = false; $('#timer').hidden = true; document.body.classList.remove('timer-on'); keepAwake(false);
}
// ---------- set timer: counts a timed set down (or up, for "hold as long as you can"), logs it, then rests
function startSetTimer(ctx) {
  timer.mode = ctx.secs ? 'work' : 'watch'; timer.ctx = ctx; timer.start = Date.now();
  timer.total = ctx.secs || 1; timer.end = Date.now() + (ctx.secs || 0) * 1000; timer.beeped = false; timer.counted = -1;
  setTimerLook(`Set ${ctx.i + 1}`, 'Stop');
  $('#timer').hidden = false; $('#timer').classList.remove('done'); document.body.classList.add('timer-on');
  renderSoundBtn(); keepAwake(true);
  clearInterval(timer.iv); clearTimeout(timer.hide); timer.iv = setInterval(tick, 200); tick();
}
function logSetTime(ctx, secs) {
  const val = fmtSecs(secs);
  const card = [...document.querySelectorAll('.ex')].find(c => c.dataset.key === ctx.key);
  const input = card && card.querySelector(`input[data-f="r"][data-i="${ctx.i}"]`);
  if (input) { input.value = val; input.dispatchEvent(new Event('input', { bubbles: true })); return; }
  let e = S.logs[ctx.key];
  if (!e) e = S.logs[ctx.key] = { name: ctx.name, sets: Array.from({ length: ctx.sets }, () => ({ w: '', r: '' })), unit: S.profile.unit || 'kg', each: false, note: '', date: today() };
  while (e.sets.length <= ctx.i) e.sets.push({ w: '', r: '' });
  e.sets[ctx.i].r = val; save();
}
function finishSetTimer(early) {
  const ctx = timer.ctx; if (!ctx) return stopTimer();
  const secs = timer.mode === 'watch' || early ? Math.round((Date.now() - timer.start) / 1000) : ctx.secs;
  clearInterval(timer.iv);
  if (secs >= 1) { logSetTime(ctx, secs); toast(`Set ${ctx.i + 1} logged: ${fmtSecs(secs)}`); }
  if (ctx.rest) startTimer(ctx.rest); else stopTimer();
}
function tick() {
  if (timer.mode === 'watch') {  // stopwatch: counts up until Stop
    const up = Math.floor((Date.now() - timer.start) / 1000);
    $('#timerTime').textContent = `${Math.floor(up / 60)}:${String(up % 60).padStart(2, '0')}`;
    $('#timerFill').style.width = `${(up % 60) / 60 * 100}%`;
    return;
  }
  if (timer.beeped) return;  // finished: keep showing "Go!"
  const msLeft = timer.end - Date.now(), left = Math.max(0, Math.ceil(msLeft / 1000));
  $('#timerTime').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  $('#timerFill').style.width = `${100 - (left / timer.total) * 100}%`;
  if (left > 0 && left <= 3 && timer.counted !== left) { timer.counted = left; countTick(); }
  if (left === 0 && !timer.beeped && timer.mode === 'work') {  // set finished: ring, log the full time, start resting
    timer.beeped = true; clearInterval(timer.iv);
    if (msLeft > -15000) ringAlarm();
    $('#timer').classList.add('done'); $('#timerTime').textContent = 'Done';
    const ctx = timer.ctx; timer.hide = setTimeout(() => { if (timer.ctx === ctx) finishSetTimer(false); }, 1200);
    return;
  }
  if (left === 0 && !timer.beeped) {
    timer.beeped = true; clearInterval(timer.iv); $('#timer').classList.add('done'); $('#timerTime').textContent = 'Go!';
    if (msLeft > -15000) ringAlarm();  // don't ring late if the app was in the background for a while
    timer.hide = setTimeout(() => { if (timer.beeped) stopTimer(); }, 8000);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('#timer').hidden) return;
  if (audioCtx && audioCtx.state !== 'running') audioCtx.resume();
  keepAwake(true);  // iOS drops the wake lock when the app is hidden
});

// =====================================================================================
// Boot
// =====================================================================================
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
(async () => {
  try {
    const r = await Backend.consumeUrlTokens();
    if (r && r.error) return showAuth('signin', { type: 'err', text: r.error });
    if (r && r.type === 'recovery') return showAuth('newpass');
  } catch (e) { return showAuth('signin', { type: 'err', text: 'That link is invalid or expired. Please try again.' }); }
  const inv = location.hash.match(/^#\/invite\/([A-Za-z0-9]+)/);
  if (inv) localStorage.setItem(INVITE_KEY, inv[1]);
  if (Backend.user()) await afterLogin();
  else showAuth(inv ? 'signup' : 'signin', inv ? { type: 'ok', text: 'You were invited to connect on Lift Log. Create an account (or sign in) to accept.' } : undefined);
})();
