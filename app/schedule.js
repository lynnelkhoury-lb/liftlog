// =====================================================================================
// Program dates and week-by-week tracking (shared by the client's app and the trainer's views)
//   p.schedule = { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' }  (stored with the program)
//   Week n runs start + 7(n-1) … +6. A week that is over counts planned workouts not marked done as missed.
//   S.weekNotes['pid|week'] = { reason, note, at }: why workouts were missed (stored with that program's logs,
//   so the trainer can read it).
// Everything reads the global S, so the trainer views call these inside withState(clientState, …).
// =====================================================================================
const pad2 = n => String(n).padStart(2, '0');
const isoLocal = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dateOf = s => new Date(s + 'T12:00:00');
const addDays = (s, n) => { const d = dateOf(s); d.setDate(d.getDate() + n); return isoLocal(d); };
const daysBetween = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);
const todayLocal = () => isoLocal(new Date());
const fmtShort = s => { try { return dateOf(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (e) { return s; } };
const fmtRange = (a, b) => `${fmtShort(a)} – ${fmtShort(b)}`;

const MISS_REASONS = [['sick', 'Sick'], ['injury', 'Injury / pain'], ['travel', 'Travel'], ['busy', 'Work / busy'], ['rest', 'Needed rest'], ['other', 'Other']];
const reasonLabel = r => r ? ((MISS_REASONS.find(x => x[0] === r.reason) || [, 'Other'])[1] + (r.note ? ` · ${r.note}` : '')) : '';

function schedOf(p) {
  if (!p || p.kind === 'single' || !p.schedule || !p.schedule.start) return null;
  const weeks = p.weeks || 5;
  return { start: p.schedule.start, end: p.schedule.end || addDays(p.schedule.start, weeks * 7 - 1), weeks };
}
function weekRange(p, w) {
  const s = schedOf(p); if (!s) return null;
  const from = addDays(s.start, (w - 1) * 7);
  let to = addDays(from, 6); if (w === s.weeks && s.end < to) to = s.end;
  return { from, to };
}
function weekByDate(p, day = todayLocal()) {  // 0 = not started, weeks+1 = ended
  const s = schedOf(p); if (!s) return null;
  if (day < s.start) return 0;
  if (day > s.end) return s.weeks + 1;
  return Math.min(s.weeks, Math.floor(daysBetween(s.start, day) / 7) + 1);
}
// One row per week: planned, done, missed (only once the week is over), and the reason if given
function weekReport(p) {
  const weeks = p.weeks || 5, s = schedOf(p), t = todayLocal();
  return Array.from({ length: weeks }, (_, i) => {
    const w = i + 1, st = weekStatus(p, w), r = s ? weekRange(p, w) : null;
    const state = !r ? (st.complete ? 'past' : 'unknown') : r.to < t ? 'past' : r.from <= t ? 'current' : 'future';
    const missed = state === 'past' && r ? Math.max(0, st.total - st.done - st.skipped) : 0;  // skipped (with a reason) isn't missed
    const skips = daysFor(p, w).map(d => ({ day: d, s: skipOf(p.id, w, d.id) })).filter(x => x.s);
    return { w, ...st, skips, range: r, state, missed, note: (S.weekNotes || {})[`${p.id}|${w}`] || null };
  });
}
// How far along: week by calendar if dated, else by completed weeks
function programProgress(p) {
  const s = schedOf(p), rows = weekReport(p);
  const total = rows.reduce((a, r) => a + r.total, 0), done = rows.reduce((a, r) => a + Math.min(r.done, r.total), 0), skipped = rows.reduce((a, r) => a + r.skipped, 0);
  const weeks = p.weeks || 5;
  let week = s ? weekByDate(p) : null;
  if (week == null) { week = 1; for (const r of rows) if (r.done + r.skipped > 0) week = r.w; if (rows[week - 1] && rows[week - 1].complete && week < weeks) week++; }
  const ended = s ? week > weeks : rows.every(r => r.complete);
  const lastWeek = !ended && (s ? week === weeks : week === weeks);
  const daysLeft = s ? daysBetween(todayLocal(), s.end) : null;
  const missed = rows.reduce((a, r) => a + r.missed, 0), unexplained = rows.filter(r => r.missed && !r.note).length;
  const lastPast = [...rows].reverse().find(r => r.state === 'past') || null;
  return { sched: s, rows, total, done, skipped, pct: total ? Math.round(Math.min(done + skipped, total) / total * 100) : 0, week: Math.min(Math.max(week, 0), weeks + 1), weeks,
    ended, lastWeek, daysLeft, missed, unexplained, lastPast, notStarted: s ? week === 0 : false };
}
function progressLine(pr) {
  if (pr.notStarted) return `Starts ${fmtShort(pr.sched.start)}`;
  if (pr.ended) return pr.sched ? `Ended ${fmtShort(pr.sched.end)}` : 'All weeks done';
  return `Week ${pr.week} of ${pr.weeks}${pr.sched ? ` · ends ${fmtShort(pr.sched.end)}` : ''}`;
}

// ---------- setting dates (client: any program; trainer: programs they assigned, saved via onSave)
function editProgramDates(p, onSave, whoFor) {
  const s = schedOf(p), weeks = p.weeks || 5;
  const start = s ? s.start : todayLocal(), end = s ? s.end : addDays(start, weeks * 7 - 1);
  sheet(`<h2 style="margin-bottom:4px">Program dates</h2>
    <div class="muted small" style="margin-bottom:14px">${esc(p.name)}${whoFor ? ` · for ${esc(whoFor)}` : ''}. Weeks follow the calendar from the start date; workouts not done by the end of a week count as missed.</div>
    <form>
      <div class="grid2"><label class="field"><span>Start</span><input type="date" name="start" required value="${esc(start)}"></label>
        <label class="field"><span>End</span><input type="date" name="end" required value="${esc(end)}"></label></div>
      <div class="muted small" id="datesHint" style="margin:-4px 0 14px"></div>
      <button class="btn" type="submit">Save dates</button>
      ${s ? '<div style="height:8px"></div><button class="btn secondary" type="button" data-clear-dates>Remove dates</button>' : ''}
    </form>`, async f => {
    if (f.end < f.start) { toast('The end date is before the start'); return false; }
    const newWeeks = Math.max(1, Math.ceil((daysBetween(f.start, f.end) + 1) / 7));
    return onSave({ start: f.start, end: f.end }, newWeeks);
  });
  const form = document.querySelector('.sheet form'), hint = document.getElementById('datesHint');
  const upd = (changed) => {
    const st = form.start.value; if (!st) return;
    if (changed === 'start') form.end.value = addDays(st, weeks * 7 - 1);
    const n = Math.max(1, Math.ceil((daysBetween(st, form.end.value) + 1) / 7));
    hint.textContent = n === weeks ? `${weeks} weeks, as planned.` : `That's ${n} weeks (the plan has ${weeks}). The program will be set to ${n} weeks.`;
  };
  form.start.addEventListener('change', () => upd('start')); form.end.addEventListener('change', () => upd('end')); upd();
  const clear = document.querySelector('[data-clear-dates]');
  if (clear) clear.addEventListener('click', async () => { if (await onSave(null) !== false) document.querySelector('.sheet-bg').remove(); });
}
function myProgramDates(pid) {  // client, own app
  const p = prog(pid); if (!p) return;
  editProgramDates(p, (sched, weeks) => {
    if (sched) { p.schedule = sched; p.weeks = weeks; } else delete p.schedule;
    delete S.settings.weekByProgram[p.id];  // let the Workout tab follow the calendar
    save(); toast(sched ? `Dates saved: ${fmtRange(sched.start, sched.end)}` : 'Dates removed'); route();
  });
}

// ---------- client: skip a workout on purpose, with a reason (shown to the trainer)
function skipWorkout(pid, w, did) {
  const p = prog(pid), d = p && daysFor(p, w).find(x => x.id === did); if (!d) return;
  const cur = skipOf(pid, w, did) || {};
  const close = sheet(`<h2 style="margin-bottom:4px">Skip ${esc(d.name)}?</h2>
    <div class="muted small" style="margin-bottom:14px">It won't count as missed, and week ${w} can still be completed.${p.from ? ` ${esc(firstName(p.from.name) || 'Your trainer')} will see the reason.` : ''}</div>
    <form><div class="chips-wrap" role="radiogroup" aria-label="Reason" style="margin-bottom:14px">${MISS_REASONS.map(([k, l]) => `<button type="button" class="chip ${cur.reason === k ? 'on' : ''}" role="radio" aria-checked="${cur.reason === k}" data-skip-r="${k}">${l}</button>`).join('')}</div>
      <label class="field"><span>Note <span class="faint">(optional, required for Other)</span></span><input name="note" maxlength="140" value="${esc(cur.note || '')}" placeholder="e.g. knee sore, swapped for a run"></label>
      <div class="notice err" id="skipErr" hidden>Pick a reason first</div>
      <button class="btn" type="submit">Skip workout</button></form>`, f => {
    const r = document.querySelector('[data-skip-r].on'), err = document.getElementById('skipErr');
    if (!r || (r.dataset.skipR === 'other' && !f.note.trim())) { err.textContent = r ? 'Add a few words for Other' : 'Pick a reason first'; err.hidden = false; return false; }
    const before = weekDone(p, w);
    S.skipped[dayKey(pid, w, did)] = { reason: r.dataset.skipR, note: f.note.trim(), at: new Date().toISOString() };
    save();
    toast(!before && weekDone(p, w) ? `Skipped. Week ${w} complete` : 'Workout skipped');
    location.hash = '#/';
  });
  document.querySelectorAll('[data-skip-r]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('[data-skip-r]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    document.getElementById('skipErr').hidden = true;
  }));
}

// ---------- client: "you missed workouts last week, what happened?"
function missedPrompt() {
  const cards = [];
  for (const p of currents()) {
    const r = weekReport(p).filter(x => x.missed && !x.note).pop();
    if (!r) continue;
    cards.push(`<div class="card missed-card"><div style="font-weight:700">Week ${r.w} of ${esc(p.name)}: ${r.missed} of ${r.total} workout${r.total === 1 ? '' : 's'} not done</div>
      <div class="muted small" style="margin:2px 0 10px">${fmtRange(r.range.from, r.range.to)}${p.from ? ` · ${esc(firstName(p.from.name) || 'your trainer')} will see your answer` : ''}. What got in the way?</div>
      <div class="chips-wrap">${MISS_REASONS.map(([k, l]) => `<button class="chip" data-sact="reason" data-pid="${esc(p.id)}" data-w="${r.w}" data-r="${k}">${l}</button>`).join('')}</div>
      <button class="link-btn small" style="margin-top:8px" data-sact="did-them" data-pid="${esc(p.id)}" data-w="${r.w}">I did them, just didn't tick them</button></div>`);
  }
  return cards.join('');
}
function saveReason(pid, w, reason, note) {
  S.weekNotes = S.weekNotes || {};
  S.weekNotes[`${pid}|${w}`] = { reason, note: (note || '').trim(), at: new Date().toISOString() };
  save(); toast('Thanks, noted'); route();
}
document.addEventListener('click', async ev => {
  const t = ev.target.closest('[data-sact]'); if (!t) return;
  const a = t.dataset.sact, pid = t.dataset.pid, w = +t.dataset.w;
  if (a === 'reason') {
    if (t.dataset.r !== 'other') return saveReason(pid, w, t.dataset.r);
    sheet(`<h2 style="margin-bottom:10px">What happened?</h2><form><label class="field"><span>A few words</span><input name="note" required maxlength="140" placeholder="e.g. family event, gym closed"></label>
      <button class="btn" type="submit">Save</button></form>`, f => { saveReason(pid, w, 'other', f.note); });
  } else if (a === 'did-them') {
    const p = prog(pid), r = weekRange(p, w); if (!p) return;
    for (const d of daysFor(p, w)) { const k = dayKey(pid, w, d.id); if (!S.done[k]) S.done[k] = r ? r.to : today(); }
    save(); toast(`Week ${w} marked done`); route();
  } else if (a === 'my-dates') myProgramDates(pid);
});
