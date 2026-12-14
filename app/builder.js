// =====================================================================================
// Program builder + one-off workouts.
// Loaded before app.js; everything here only runs on user actions, after app.js has loaded.
// A one-off workout is stored like a program with kind:'single' and one workout day ('w');
// each time it is done is a numbered session that plays the role of a "week", so logs,
// history, coach tips and exports work exactly like they do for programs.
// =====================================================================================
let draft = null;            // { key, isNew, single, vi, p }
const rid = () => Math.random().toString(36).slice(2, 8);
const slugOf = s => norm(s).replace(/\s+/g, '-').slice(0, 40) || 'ex';
const blankEx = () => ({ id: '', name: '', sets: '3', reps: '10', rest: '', tempo: '', notes: '' });
const blankDay = n => ({ id: '', name: `Day ${n}`, title: '', kind: 'sets', rounds: '', note: '', exercises: [blankEx()] });
const fmtDay = d => { try { return new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); } catch (e) { return d; } };

// ---------- one-off workout sessions
const sessionsOf = p => [...(p.sessions || [])].sort((a, b) => a.n - b.n);
const lastSession = p => sessionsOf(p).slice(-1)[0] || null;
function periodLabel(pid, week, short) {
  const p = prog(pid);
  if (p && p.kind === 'single') return short ? `#${week}` : `Session ${week}`;
  return short ? `W${week}` : `Week ${week}`;
}
function sessionHasData(p, n) {
  const pre = `${p.id}|${n}|`;
  return Object.keys(S.logs).some(k => k.startsWith(pre) && entryHasData(S.logs[k]));
}
// Where a new session sits in the timeline: just after the program week you're in now
function sessionAt() {
  const cur = programs().length ? currentProgram() : null;
  const base = cur ? sortIdx(cur.id, currentWeek(cur)) : 0;
  const same = singles().flatMap(p => p.sessions || []).filter(s => Math.floor(s.at) === base).length;
  return base + 0.5 + Math.min(same, 400) * 0.001;
}
function startSession(pid) {
  const p = prog(pid); if (!p) return;
  p.sessions = p.sessions || [];
  let s = lastSession(p);
  // Re-use an untouched session instead of piling up empty ones
  if (s && !sessionHasData(p, s.n) && !isDayDone(pid, s.n, 'w')) { s.date = today(); s.at = sessionAt(); }
  else { s = { n: (s ? s.n : 0) + 1, date: today(), at: sessionAt() }; p.sessions.push(s); }
  save();
  location.hash = `#/day/${encodeURIComponent(pid)}/${s.n}/w`;
}
function openWorkoutSheet(pid) {
  const p = prog(pid); if (!p) return;
  const st = styleOf(p), ss = sessionsOf(p).reverse();
  const close = sheet(`<div class="style-head"><div class="style-icon">${icon(st.icon, 24)}</div><div class="grow">
      <span class="eyebrow">One-off workout · ${esc(st.short)}</span><h2 style="margin:2px 0 0">${esc(p.name)}</h2>
      <div class="muted small">${p.variants[0].days[0].exercises.length} exercises · ${ss.length ? `done ${ss.length}× · last ${esc(fmtDay(ss[0].date))}` : 'not done yet'}</div></div></div>
    ${p.rules ? `<p class="small muted" style="margin:12px 0 0">${esc(p.rules)}</p>` : ''}
    <button class="btn" style="margin-top:14px" data-w="start">Start a new session</button>
    ${ss.length ? `<div class="eyebrow" style="margin:16px 0 6px">Sessions</div><div class="pick-list">${ss.map(s => {
      const done = isDayDone(p.id, s.n, 'w'), n = p.variants[0].days[0].exercises.filter(x => entryHasData(S.logs[logKey(p.id, s.n, 'w', x.id)])).length;
      return `<button class="pick-item" data-w="open" data-n="${s.n}"><span class="pick-check" style="${done ? '' : 'background:var(--surface-3);color:var(--muted)'}">${done ? ICON_CHECK : s.n}</span>
        <span class="grow"><b style="font-weight:650">Session ${s.n}</b><span class="muted small" style="display:block">${esc(fmtDay(s.date))} · ${n} exercise${n === 1 ? '' : 's'} logged${done ? ' · done' : ''}</span></span>${ICON_CHEV}</button>`;
    }).join('')}</div>` : ''}
    <div class="grid2" style="margin-top:14px"><button class="btn secondary" data-w="edit">Edit workout</button><button class="btn secondary" data-w="export">Export</button></div>
    <button class="btn danger" style="margin-top:8px" data-w="delete">Delete workout</button>`);
  document.querySelectorAll('[data-w]').forEach(b => b.addEventListener('click', () => {
    const a = b.dataset.w; close();
    if (a === 'start') startSession(pid);
    else if (a === 'open') location.hash = `#/day/${encodeURIComponent(pid)}/${b.dataset.n}/w`;
    else if (a === 'edit') location.hash = `#/build/${encodeURIComponent(pid)}`;
    else if (a === 'export') openExport({ pid, scope: 'program' });
    else if (a === 'delete') deleteProgram(pid);
  }));
}
function changeSessionDate(pid, n) {
  const p = prog(pid), s = (p.sessions || []).find(x => x.n == n); if (!s) return;
  sheet(`<h2 style="margin-bottom:14px">Session date</h2><form>
    <label class="field"><span>When did you do it?</span><input name="date" type="date" value="${esc(s.date)}" max="${today()}" required></label>
    <button class="btn" type="submit">Save</button></form>`, f => { s.date = f.date; save(); route(); });
}
function singlesSection() {
  const list = singles();
  return `<div class="section"><span class="eyebrow">One-off workouts</span><button class="link-btn small" data-act="new-single">+ New</button></div>
    ${list.length ? list.map(p => {
      const st = styleOf(p), s = lastSession(p), n = (p.sessions || []).length;
      return `<div class="card day-card">
        <button class="icon-tile" data-act="open-single" data-id="${esc(p.id)}" aria-label="${esc(p.name)} sessions" >${icon(st.icon, 20)}</button>
        <button class="meta" data-act="open-single" data-id="${esc(p.id)}" style="text-align:left;background:none;border:0;color:inherit;padding:0">
          <h3>${esc(p.name)}</h3><div class="muted small">${esc(st.short)} · ${n ? `done ${n}× · last ${esc(fmtDay(s.date))}` : 'not done yet'}</div></button>
        <button class="chip on" data-act="start-single" data-id="${esc(p.id)}">${n ? 'Do again' : 'Start'}</button>
      </div>`;
    }).join('') : `<div class="card empty-mini"><div class="grow"><b>Tried a workout outside your program?</b>
      <div class="muted small">Log it here. Do it again later and the coach tracks it just like your program workouts.</div></div>
      <button class="chip on" data-act="new-single">+ Add</button></div>`}`;
}

// ---------- builder
function initDraft(key) {
  if (key === 'new') draft = { key, isNew: true, single: false, vi: 0, p: { id: '', name: '', weeks: 5, rules: '', variants: [{ fromWeek: 1, label: '', days: [blankDay(1)] }] } };
  else if (key === 'new-single') draft = { key, isNew: true, single: true, vi: 0, p: { id: '', kind: 'single', name: '', rules: '', sessions: [], variants: [{ fromWeek: 1, label: '', days: [{ ...blankDay(1), id: 'w', name: 'Workout' }] }] } };
  else {
    const p = prog(key); if (!p) { draft = null; return; }
    draft = { key, isNew: false, single: p.kind === 'single', vi: 0, p: JSON.parse(JSON.stringify(p)) };
    draft.p.rules = draft.p.rules || '';
    draft.p.variants.forEach(v => v.days.forEach(d => { d.kind = d.kind || 'sets'; d.exercises.forEach(e => { ['sets', 'reps', 'rest', 'tempo', 'notes'].forEach(f => { if (e[f] == null) e[f] = ''; }); }); }));
  }
}
const fld = (label, attrs, value, extra = '') => `<label class="field"><span>${label}</span><input ${attrs} value="${esc(value == null ? '' : value)}" ${extra}></label>`;
function renderBuilder(key) {
  if (!draft || draft.key !== key) initDraft(key);
  if (!draft) { location.hash = '#/'; return; }
  setTab(draft.single ? 'home' : 'home');
  const { p, single } = draft;
  const v = p.variants[draft.vi] || p.variants[0];
  const tgt = draft.target;  // set when a trainer builds a program for a client (coach.js)
  setTitle(tgt ? `For ${tgt.name || 'client'}` : draft.isNew ? (single ? 'New workout' : 'New program') : (single ? 'Edit workout' : 'Edit program'), tgt ? tgt.back : '#/');
  const styleSel = `<label class="field"><span>Training type</span><select data-bp="style">
      <option value="">Auto-detect from exercises</option>${Object.entries(TrainStyle.STYLES).map(([id, s]) => `<option value="${id}" ${p.style === id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>`;
  const dayCard = (d, di) => `<div class="card build-day" data-di="${di}">
      ${single ? '' : `<div class="row" style="gap:8px;margin-bottom:6px"><span class="eyebrow grow">Workout ${di + 1}</span>
        <button class="icon-btn sm" data-bact="day-up" data-d="${di}" aria-label="Move workout up" ${di === 0 ? 'disabled' : ''}>${icon('chevronUp', 18)}</button>
        <button class="icon-btn sm" data-bact="day-down" data-d="${di}" aria-label="Move workout down" ${di === v.days.length - 1 ? 'disabled' : ''}>${icon('chevronDown', 18)}</button>
        <button class="icon-btn sm del-btn" data-bact="day-del" data-d="${di}" aria-label="Delete workout">${ICON_TRASH}</button></div>
      <div class="grid2">${fld('Name', `data-bd="${di}" data-f="name" placeholder="Day 1"`, d.name)}${fld('Focus', `data-bd="${di}" data-f="title" placeholder="e.g. Lower, Upper, Core"`, d.title)}</div>`}
      <div class="segmented build-seg"><button class="${d.kind !== 'circuit' ? 'on' : ''}" data-bact="kind" data-d="${di}" data-k="sets">Straight sets</button><button class="${d.kind === 'circuit' ? 'on' : ''}" data-bact="kind" data-d="${di}" data-k="circuit">Circuit</button></div>
      ${d.kind === 'circuit' ? fld('Rounds', `data-bd="${di}" data-f="rounds" placeholder="e.g. 3 rounds"`, d.rounds) : ''}
      ${fld(single ? 'Notes (optional)' : 'Workout notes (optional)', `data-bd="${di}" data-f="note" placeholder="e.g. 90 s rest between rounds"`, d.note)}
      <div class="build-exs">${d.exercises.map((e, ei) => `<div class="build-ex">
        <div class="row" style="gap:6px"><span class="build-num">${ei + 1}</span>
          <span class="build-ex-label grow">Exercise ${ei + 1}</span>
          <button class="icon-btn sm" data-bact="ex-up" data-d="${di}" data-e="${ei}" aria-label="Move exercise up" ${ei === 0 ? 'disabled' : ''}>${icon('chevronUp', 18)}</button>
          <button class="icon-btn sm" data-bact="ex-down" data-d="${di}" data-e="${ei}" aria-label="Move exercise down" ${ei === d.exercises.length - 1 ? 'disabled' : ''}>${icon('chevronDown', 18)}</button>
          <button class="icon-btn sm del-btn" data-bact="ex-del" data-d="${di}" data-e="${ei}" aria-label="Remove exercise">${icon('x', 18)}</button></div>
        <div class="ex-name"><input data-be="${di}.${ei}" data-f="name" role="combobox" aria-label="Exercise name" aria-autocomplete="list" aria-expanded="false" aria-controls="exPick" autocomplete="off" autocapitalize="words" placeholder="Choose or type an exercise" value="${esc(e.name)}"><button type="button" class="ex-list-btn" tabindex="-1" aria-label="Show exercise list">${icon('chevronDown', 18)}</button></div>
        <div class="build-grid">
          <label><span>Sets</span><input data-be="${di}.${ei}" data-f="sets" inputmode="numeric" placeholder="${d.kind === 'circuit' ? '–' : '3'}" value="${esc(e.sets)}"></label>
          <label><span>Reps / time</span><input data-be="${di}.${ei}" data-f="reps" placeholder="10, 8-12, 45s" value="${esc(e.reps)}"></label>
          <label><span>Rest</span><input data-be="${di}.${ei}" data-f="rest" placeholder="60s" value="${esc(e.rest)}"></label>
          <label><span>Tempo</span><input data-be="${di}.${ei}" data-f="tempo" placeholder="3-1-1" value="${esc(e.tempo)}"></label>
        </div>
        <input class="build-note" data-be="${di}.${ei}" data-f="notes" aria-label="Notes or cues for this exercise" placeholder="Notes / cues (optional)" value="${esc(e.notes)}">
      </div>`).join('')}</div>
      <button class="btn secondary" data-bact="ex-add" data-d="${di}">+ Add exercise</button>
    </div>`;
  view.innerHTML = `
    <div class="day-head"><div class="eyebrow">${single ? 'One-off workout' : 'Program builder'}</div>
      <div class="large-title" style="margin-top:2px">${esc(p.name || (single ? 'New workout' : 'New program'))}</div>
      ${tgt ? `<div class="notice ok" style="margin:10px 0 4px">${draft.isNew ? 'Building for' : 'Editing for'} <b>${esc(tgt.name || 'your client')}</b>. ${draft.isNew ? 'When you send it, it appears in their Programs.' : 'They see the changes next time they open the app. Their logged workouts are kept.'}</div>` : ''}
      ${draft.notice ? `<div class="notice info" style="margin:10px 0 4px">${esc(draft.notice)}</div>` : ''}
      <div class="muted small">${single ? 'Save it once, then log it whenever you do it. Repeats are tracked like program weeks.' : 'Design the weeks, workouts and exercises. You can edit it any time; logged data is kept.'}</div></div>
    <div class="card">
      ${fld('Name', 'data-bp="name" placeholder="' + (single ? 'e.g. Calisthenics full body (YouTube)' : 'e.g. Program 8') + '"', p.name, 'required')}
      ${single ? '' : `<div class="grid2">${fld('Weeks', 'data-bp="weeks" type="number" min="1" max="52" inputmode="numeric"', p.weeks || 5)}${styleSel}</div>`}
      ${single ? styleSel : ''}
      <label class="field"><span>${single ? 'Where it’s from / notes' : 'Program rules'}</span><textarea data-bp="rules" rows="3" placeholder="${single ? 'e.g. link to the video, rest 60 s between exercises' : 'e.g. Rest 60–90 s. Add weight when you hit the top of the rep range. Deload in week 5.'}">${esc(p.rules)}</textarea></label>
    </div>
    ${!single && p.variants.length > 1 ? `<div class="section"><span class="eyebrow">Plan version</span></div><div class="segmented build-seg">${p.variants.map((x, i) =>
      `<button class="${i === draft.vi ? 'on' : ''}" data-bact="variant" data-v="${i}">${esc(x.label || 'Plan')}${x.fromWeek > 1 ? ` · wk ${x.fromWeek}+` : ''}</button>`).join('')}</div>` : ''}
    ${single ? '' : `<div class="section"><span class="eyebrow">Workouts (${v.days.length})</span></div>`}
    ${single ? '<div class="section"><span class="eyebrow">Exercises</span></div>' : ''}
    ${v.days.map(dayCard).join('')}
    ${single ? '' : '<button class="btn secondary" data-bact="day-add">+ Add workout day</button>'}
    <div class="day-footer"><button class="btn" data-bact="save">${tgt ? (draft.isNew ? `Send to ${esc(firstName(tgt.name) || 'client')}` : `Save changes for ${esc(firstName(tgt.name) || 'client')}`) : draft.isNew ? (single ? 'Save & start workout' : 'Create program') : 'Save changes'}</button></div>`;
}
function rerenderBuilder(focusSel) {
  const y = window.scrollY; renderBuilder(draft.key); window.scrollTo(0, y);
  if (focusSel) { const el = document.querySelector(focusSel); if (el) el.focus(); }
}
document.addEventListener('input', ev => {
  if (!draft || !location.hash.startsWith('#/build')) return;
  const t = ev.target, v = draft.p.variants[draft.vi];
  if (t.dataset.bp) { draft.p[t.dataset.bp] = t.value; if (t.dataset.bp === 'name') { const h = document.querySelector('.day-head .large-title'); if (h) h.textContent = t.value || 'New'; } }
  else if (t.dataset.bd) v.days[+t.dataset.bd][t.dataset.f] = t.value;
  else if (t.dataset.be) { const [di, ei] = t.dataset.be.split('.').map(Number); v.days[di].exercises[ei][t.dataset.f] = t.value; }
});
document.addEventListener('change', ev => {
  if (draft && location.hash.startsWith('#/build') && ev.target.dataset.bp === 'style') draft.p.style = ev.target.value;
});
const swap = (a, i, j) => { if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; };
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-bact]'); if (!b || !draft) return;
  const v = draft.p.variants[draft.vi], di = +b.dataset.d, ei = +b.dataset.e;
  switch (b.dataset.bact) {
    case 'ex-add': v.days[di].exercises.push(blankEx()); return rerenderBuilder(`[data-be="${di}.${v.days[di].exercises.length - 1}"][data-f="name"]`);
    case 'ex-del': v.days[di].exercises.splice(ei, 1); return rerenderBuilder();
    case 'ex-up': swap(v.days[di].exercises, ei, ei - 1); return rerenderBuilder();
    case 'ex-down': swap(v.days[di].exercises, ei, ei + 1); return rerenderBuilder();
    case 'day-add': v.days.push(blankDay(v.days.length + 1)); return rerenderBuilder(`[data-bd="${v.days.length - 1}"][data-f="title"]`);
    case 'day-del': if (v.days[di].exercises.some(e => e.name.trim()) && !(await askUser(`Remove ${v.days[di].name || 'this workout'} from the plan? Anything you already logged for it is kept.`, { ok: 'Remove', danger: true }))) return;
      v.days.splice(di, 1); return rerenderBuilder();
    case 'day-up': swap(v.days, di, di - 1); return rerenderBuilder();
    case 'day-down': swap(v.days, di, di + 1); return rerenderBuilder();
    case 'kind': v.days[di].kind = b.dataset.k; return rerenderBuilder();
    case 'variant': draft.vi = +b.dataset.v; return rerenderBuilder();
    case 'save': return saveDraft();
  }
});
function saveDraft() {
  const { p, single, isNew } = draft;
  p.name = (p.name || '').trim();
  if (!p.name) { toast(single ? 'Give the workout a name' : 'Give the program a name'); document.querySelector('[data-bp="name"]').focus(); return; }
  const usedDayIds = new Set(p.variants.flatMap(v => v.days.map(d => d.id).filter(Boolean)));
  let total = 0;
  p.variants.forEach(v => {
    v.days = v.days.map(d => ({ ...d, exercises: d.exercises.map(e => ({ ...e, name: e.name.trim() })).filter(e => e.name) }))
      .filter(d => d.exercises.length || single);
    v.days.forEach((d, i) => {
      if (!d.id) { let n = i + 1; while (usedDayIds.has('d' + n)) n++; d.id = 'd' + n; usedDayIds.add(d.id); }
      d.name = (d.name || '').trim() || (single ? 'Workout' : `Day ${i + 1}`);
      if (d.kind !== 'circuit') delete d.rounds;
      const used = new Set(d.exercises.map(e => e.id).filter(Boolean));
      d.exercises.forEach(e => {
        if (!e.id) { const base = slugOf(e.name); let id = base, k = 2; while (used.has(id)) id = `${base}-${k++}`; e.id = id; used.add(id); }
        ['sets', 'reps', 'rest', 'tempo', 'notes'].forEach(f => { e[f] = String(e[f] || '').trim(); });
      });
      total += d.exercises.length;
    });
  });
  if (!total) { toast('Add at least one exercise'); return; }
  if (!single) p.weeks = Math.max(1, Math.min(52, parseInt(p.weeks) || 5));
  p.rules = (p.rules || '').trim();
  if (!p.style) delete p.style;
  if (draft.target) return coachSaveDraft(draft);
  if (isNew) {
    p.id = (single ? 's' : 'u') + rid();
    p.order = single ? 0 : Math.max(0, ...programs().map(x => x.order || 0)) + 1;
    p.source = p.source || (single ? 'One-off workout' : 'Created in app');
    p.custom = true; p.addedAt = today();
    S.programs.push(p);
    if (!single) { setCurrent(p.id); delete S.settings.weekByProgram[p.id]; }
  } else {
    const i = S.programs.findIndex(x => x.id === p.id);
    if (i >= 0) S.programs[i] = p;
  }
  save();
  draft = null;
  const st = styleOf(p);
  toast(`${isNew ? 'Saved' : 'Changes saved'}. Training type: ${st.label}`);
  if (single && isNew) startSession(p.id);
  else location.hash = '#/';
}
