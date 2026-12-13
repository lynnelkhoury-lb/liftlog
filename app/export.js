// =====================================================================================
// Export for a trainer: one workout, a week, a whole program (or one-off workout), or everything.
// Formats: printable report (Save as PDF), spreadsheet (CSV) and plain text for messages.
// Loaded before app.js; only runs on user actions.
// =====================================================================================

// ---------- collect what's in scope
// returns { title, groups: [{ p, week, label, days: [{ day, done, rows: [{ ex, e, planned, change, pr }] }] }] }
function collectExport(scope, pid, week, did) {
  const groups = [];
  const addPeriod = (p, w, onlyDid) => {
    const days = [];
    for (const day of daysFor(p, w)) {
      if (onlyDid && day.id !== onlyDid) continue;
      const extras = Object.keys(S.logs).filter(k => k.startsWith(`${p.id}|${w}|${day.id}|x-`)).map(k => ({ id: k.split('|')[3], name: S.logs[k].name, sets: '', reps: '', extra: true }));
      const rows = [...day.exercises, ...extras].map(ex => {
        const e = S.logs[logKey(p.id, w, day.id, ex.id)];
        const has = entryHasData(e);
        const prev = has ? previousEntry(p.id, w, day.id, ex.id, ex.name) : null;
        const a = has ? maxKg(e) : null, b = prev ? maxKg(prev.e) : null;
        let change = '';
        if (a != null && b != null) { const d = Math.round((a - b) * 10) / 10; change = d > 0 ? `+${fmtNum(d)} kg` : d < 0 ? `−${fmtNum(-d)} kg` : 'same'; }
        return { ex, e: has ? e : null, planned: [ex.sets && `${ex.sets} sets`, ex.reps, ex.rest && `rest ${ex.rest}`, ex.tempo && `tempo ${ex.tempo}`].filter(Boolean).join(' · '),
          change, pr: has && isPR(p.id, w, e) };
      });
      const done = S.done[dayKey(p.id, w, day.id)] || '';
      const doneDate = /^\d{4}-\d\d-\d\d$/.test(done) ? done : '';
      if (onlyDid || done || rows.some(r => r.e)) days.push({ day, done, doneDate, rows });
    }
    if (days.length) {
      const sess = p.kind === 'single' ? (p.sessions || []).find(s => s.n == w) : null;
      groups.push({ p, week: w, label: p.kind === 'single' ? `${p.name} · Session ${w}${sess ? ` (${sess.date})` : ''}` : `${p.name} · Week ${w}`, days });
    }
  };
  const periods = exportPeriods;
  const p = prog(pid);
  let title;
  if (scope === 'day' && p) { addPeriod(p, week, did); title = p.kind === 'single' ? `${p.name} · Session ${week}` : `${p.name} · Week ${week} · ${(daysFor(p, week).find(d => d.id === did) || {}).name || ''}`; }
  else if (scope === 'week' && p) { addPeriod(p, week); title = `${p.name} · Week ${week}`; }
  else if (scope === 'program' && p) { periods(p).forEach(w => addPeriod(p, w)); title = p.kind === 'single' ? `${p.name} · all sessions` : `${p.name} · full program`; }
  else { [...programs()].reverse().forEach(x => periods(x).forEach(w => addPeriod(x, w))); singles().forEach(x => periods(x).forEach(w => addPeriod(x, w))); title = 'All training'; }
  return { title, groups, scope };
}
const exportPeriods = p => p.kind === 'single' ? (p.sessions || []).map(s => s.n).sort((a, b) => a - b) : Array.from({ length: p.weeks || 5 }, (_, i) => i + 1);

// ---------- summary matrix: exercises down, weeks / sessions across, top set in each cell
// returns [{ p, cols: [{ week, label, done, total }], rows: [{ day, name, plan, cells: {week: {text, kg}}, change }] }]
function topSetText(e) {
  const sets = (e.sets || []).filter(s => (s.w !== '' && s.w != null) || (s.r !== '' && s.r != null));
  if (!sets.length) return e.note ? 'note' : '';
  let best = null;
  for (const s of sets) { const w = parseFloat(s.w); if (!isNaN(w) && w > 0 && (!best || w > best.w)) best = { w, r: s.r }; }
  const u = e.unit === 'lb' ? 'lb' : 'kg';
  if (best) return `${fmtNum(best.w)}${u}${best.r !== '' && best.r != null ? ' × ' + best.r : ''}${e.each ? ' each' : ''}`;
  return sets.map(s => s.r).filter(r => r !== '' && r != null).join('/');
}
function summaryMatrix(data) {
  const byProg = new Map();
  data.groups.forEach(g => { if (!byProg.has(g.p.id)) byProg.set(g.p.id, { p: g.p, groups: [] }); byProg.get(g.p.id).groups.push(g); });
  return [...byProg.values()].map(({ p, groups }) => {
    const weeks = data.scope === 'week' || data.scope === 'day' ? groups.map(g => g.week) : exportPeriods(p);
    const cols = weeks.map(w => {
      const days = daysFor(p, w), done = days.filter(d => S.done[dayKey(p.id, w, d.id)]).length;
      return { week: w, label: p.kind === 'single' ? `S${w}` : `Wk ${w}`, done, total: days.length };
    });
    const rows = [], idx = new Map();
    const rowFor = (day, ex) => {
      const k = `${day.name}|${exKey(ex.name)}`;
      if (!idx.has(k)) { const r = { day: `${day.name}${day.title ? ' · ' + day.title : ''}`, name: ex.name, plan: '', cells: {}, change: '' }; idx.set(k, r); rows.push(r); }
      return idx.get(k);
    };
    // every planned exercise gets a row (in program order), even if never logged
    weeks.forEach(w => daysFor(p, w).forEach(day => day.exercises.forEach(ex => {
      const r = rowFor(day, ex);
      if (!r.plan) r.plan = [ex.sets && `${ex.sets} ${+ex.sets === 1 ? 'set' : 'sets'}`, ex.reps && (/^\d+(\s*-\s*\d+)?$/.test(String(ex.reps).trim()) ? `${ex.reps} reps` : ex.reps)].filter(Boolean).join(' · ');
    })));
    groups.forEach(g => g.days.forEach(d => d.rows.forEach(x => {
      if (!x.e) return;
      const r = rowFor(d.day, x.ex);
      r.cells[g.week] = { text: topSetText(x.e), kg: maxKg(x.e), pr: x.pr };
    })));
    rows.forEach(r => {
      const kgs = weeks.map(w => r.cells[w] && r.cells[w].kg).filter(v => v != null);
      if (kgs.length > 1) { const d = Math.round((kgs[kgs.length - 1] - kgs[0]) * 10) / 10; r.change = d > 0 ? `+${fmtNum(d)} kg` : d < 0 ? `−${fmtNum(-d)} kg` : 'same'; }
    });
    return { p, cols, rows };
  });
}
function summaryText(data) {
  const who = S.profile.name ? `${S.profile.name} · ` : '';
  const out = [`${who}${data.title} · summary`, ''];
  summaryMatrix(data).forEach(m => {
    out.push(m.p.name.toUpperCase());
    // text: stop at the latest week with anything logged or done
    const last = Math.max(0, ...m.cols.map((c, i) => c.done || m.rows.some(r => r.cells[c.week]) ? i + 1 : 0));
    const cols = m.cols.slice(0, last || 1);
    out.push('Workouts done: ' + cols.map(c => `${c.label} ${c.done}/${c.total}`).join(' · '), '');
    let day = null;
    m.rows.forEach(r => {
      if (r.day !== day) { day = r.day; out.push(day); }
      const cells = cols.map(c => `${c.label} ${r.cells[c.week] ? r.cells[c.week].text || '✓' : '–'}`).join(' · ');
      out.push(`• ${r.name}${r.plan ? ` (${r.plan})` : ''}: ${cells}${r.change ? ` → ${r.change}` : ''}`);
    });
    out.push('');
  });
  out.push('Each week shows the top set: weight × reps.');
  return out.join('\n').trim();
}
function summaryCSV(data) {
  const q = v => { v = v == null ? '' : String(v); return /[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const out = [];
  summaryMatrix(data).forEach((m, i) => {
    if (i) out.push([]);
    out.push(['Program', 'Workout', 'Exercise', 'Plan', ...m.cols.map(c => c.label), 'Change']);
    out.push([m.p.name, 'Workouts done', '', '', ...m.cols.map(c => `${c.done}/${c.total}`), '']);
    m.rows.forEach(r => out.push([m.p.name, r.day, r.name, r.plan, ...m.cols.map(c => r.cells[c.week] ? r.cells[c.week].text || 'done' : ''), r.change]));
  });
  return '\ufeff' + out.map(r => r.map(q).join(',')).join('\r\n');
}
function summaryHTML(data) {
  const gen = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  return `<div class="rp-head"><div><div class="rp-brand">Lift Log · program summary</div><h1>${esc(data.title)}</h1>
      <div class="rp-meta">${S.profile.name ? esc(S.profile.name) + ' · ' : ''}Generated ${esc(gen)}</div></div></div>
    ${summaryMatrix(data).map(m => {
      let day = null;
      return `<section class="rp-group"><h2>${esc(m.p.name)}</h2><div class="rp-meta">${esc(styleOf(m.p).label)}${m.p.rules ? ' · ' + esc(m.p.rules) : ''}</div>
      <div class="rp-scroll"><table class="rp-matrix"><thead><tr><th>Exercise</th><th>Plan</th>${m.cols.map(c => `<th>${esc(c.label)}</th>`).join('')}<th>Change</th></tr></thead><tbody>
        <tr class="rp-done"><td>Workouts done</td><td></td>${m.cols.map(c => `<td class="${c.done === c.total ? 'rp-ok' : c.done ? '' : 'rp-no'}">${c.done}/${c.total}</td>`).join('')}<td></td></tr>
        ${m.rows.map(r => {
          const head = r.day !== day ? (day = r.day, `<tr class="rp-day"><td colspan="${m.cols.length + 3}"><span>${esc(r.day)}</span></td></tr>`) : '';
          return head + `<tr><td><b>${esc(r.name)}</b></td><td class="rp-plan">${esc(r.plan)}</td>${m.cols.map(c => { const x = r.cells[c.week];
            return `<td class="${x ? '' : 'rp-empty'}">${x ? esc(x.text || '✓') + (x.pr ? ' <b class="rp-pr">PR</b>' : '') : '–'}</td>`; }).join('')}<td class="rp-chg">${esc(r.change)}</td></tr>`;
        }).join('')}
      </tbody></table></div></section>`; }).join('')}
    <div class="rp-foot">Each cell is the top set of that week: weight × reps. “Change” compares the first and latest top weight.</div>`;
}
// First vs latest top weight per exercise inside the export (only when it spans several sessions)
function progressSummary(data) {
  const map = new Map();
  data.groups.forEach(g => g.days.forEach(d => d.rows.forEach(r => {
    if (!r.e) return; const kg = maxKg(r.e); if (kg == null) return;
    const key = exKey(r.ex.name), idx = sortIdx(g.p.id, g.week);
    const m = map.get(key) || { name: canonName(r.ex.name), first: null, last: null, n: 0 };
    if (!m.first || idx < m.first.idx) m.first = { idx, kg };
    if (!m.last || idx >= m.last.idx) m.last = { idx, kg };
    m.n++; map.set(key, m);
  })));
  return [...map.values()].filter(m => m.n > 1).map(m => ({ ...m, diff: m.last.kg - m.first.kg, pct: m.first.kg ? (m.last.kg - m.first.kg) / m.first.kg * 100 : 0 }))
    .sort((a, b) => b.pct - a.pct);
}
const loggedText = e => {
  if (!e) return '';
  const ws = (e.sets || []).map(s => s.w), rs = (e.sets || []).map(s => s.r);
  const parts = (e.sets || []).map((s, i) => {
    const w = ws[i] !== '' && ws[i] != null ? `${ws[i]}${e.unit || 'kg'}` : '', r = rs[i] !== '' && rs[i] != null ? rs[i] : '';
    return w && r ? `${w}×${r}` : w || r;
  }).filter(Boolean);
  return parts.join(', ') + (e.each ? ' (each hand)' : '');
};

// ---------- formats
function exportText(data) {
  const who = S.profile.name ? `${S.profile.name} · ` : '';
  const out = [`${who}${data.title}`, ''];
  data.groups.forEach(g => {
    out.push(`${g.label.toUpperCase()}`);
    g.days.forEach(d => {
      out.push(`${g.p.kind === 'single' ? 'Workout' : d.day.name}${d.day.title ? ' · ' + d.day.title : ''}${d.done ? ` (done${d.doneDate ? ' ' + d.doneDate : ''})` : ' (not marked done)'}`);
      d.rows.forEach(r => {
        if (!r.e) { out.push(`• ${r.ex.name}: not logged`); return; }
        const extra = [r.change && r.change !== 'same' ? r.change : '', r.pr ? 'PR' : ''].filter(Boolean).join(', ');
        const lt = loggedText(r.e);
        out.push(`• ${r.ex.name}${lt ? ': ' + lt : ''}${extra ? ` (${extra})` : ''}${r.e.note ? `${lt ? ' –' : ':'} ${r.e.note}` : ''}`);
      });
      out.push('');
    });
  });
  const sum = progressSummary(data);
  if (sum.length) { out.push('Progress (top weight):'); sum.slice(0, 15).forEach(m => out.push(`- ${m.name}: ${fmtNum(m.first.kg)} to ${fmtNum(m.last.kg)} kg (${m.diff >= 0 ? '+' : ''}${fmtNum(Math.round(m.diff * 10) / 10)})`)); }
  return out.join('\n').trim();
}
function exportCSV(data) {
  const q = v => { v = v == null ? '' : String(v); return /[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const rows = [['Program', 'Week / session', 'Workout', 'Done on', 'Exercise', 'Planned', 'Set', 'Weight', 'Unit', 'Reps / time', 'Change vs last', 'PR', 'Notes']];
  data.groups.forEach(g => g.days.forEach(d => d.rows.forEach(r => {
    const base = [g.p.name, periodLabel(g.p.id, g.week), g.p.kind === 'single' ? 'Workout' : `${d.day.name}${d.day.title ? ' · ' + d.day.title : ''}`, d.done ? d.doneDate || 'yes' : '', r.ex.name, r.planned];
    const sets = r.e ? (r.e.sets || []).filter(s => (s.w !== '' && s.w != null) || (s.r !== '' && s.r != null)) : [];
    if (!sets.length) rows.push([...base, '', '', '', '', r.change, r.pr ? 'yes' : '', r.e ? r.e.note || '' : 'not logged']);
    sets.forEach((s, i) => rows.push([...base, i + 1, s.w, s.w !== '' ? (r.e.unit || 'kg') + (r.e.each ? ' each' : '') : '', s.r, i === 0 ? r.change : '', i === 0 && r.pr ? 'yes' : '', i === 0 ? r.e.note || '' : '']));
  })));
  return '﻿' + rows.map(r => r.map(q).join(',')).join('\r\n');
}
function reportHTML(data) {
  const sum = progressSummary(data);
  const gen = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  return `<div class="rp-head"><div><div class="rp-brand">Lift Log · training report</div><h1>${esc(data.title)}</h1>
      <div class="rp-meta">${S.profile.name ? esc(S.profile.name) + ' · ' : ''}Generated ${esc(gen)}</div></div></div>
    ${data.groups.length ? '' : '<p>Nothing logged in this range yet.</p>'}
    ${data.groups.map(g => { const st = styleOf(g.p);
      return `<section class="rp-group"><h2>${esc(g.label)}</h2><div class="rp-meta">${esc(st.label)}${g.p.rules ? ' · ' + esc(g.p.rules) : ''}</div>
      ${g.days.map(d => `<h3>${esc(g.p.kind === 'single' ? 'Workout' : d.day.name)}${d.day.title ? ` · ${esc(d.day.title)}` : ''}
        <span class="${d.done ? 'rp-ok' : 'rp-no'}">${d.done ? `Done${d.doneDate ? ' ' + esc(d.doneDate) : ''}` : 'not marked done'}</span></h3>
        <table><thead><tr><th>Exercise</th><th>Plan</th><th>Logged</th><th>vs last</th><th>Notes</th></tr></thead><tbody>
        ${d.rows.map(r => `<tr class="${r.e ? '' : 'rp-miss'}"><td><b>${esc(r.ex.name)}</b>${r.ex.extra ? ' <i>(extra)</i>' : ''}</td><td>${esc(r.planned)}</td>
          <td>${r.e ? esc(loggedText(r.e)) : '—'}</td><td>${esc(r.change)}${r.pr ? ' <b class="rp-pr">PR</b>' : ''}</td><td>${r.e ? esc(r.e.note || '') : ''}</td></tr>`).join('')}
        </tbody></table>`).join('')}</section>`; }).join('')}
    ${sum.length ? `<section class="rp-group"><h2>Progress in this report</h2><table><thead><tr><th>Exercise</th><th>First</th><th>Latest</th><th>Change</th></tr></thead><tbody>
      ${sum.map(m => `<tr><td><b>${esc(m.name)}</b></td><td>${fmtNum(m.first.kg)} kg</td><td>${fmtNum(m.last.kg)} kg</td><td>${m.diff >= 0 ? '+' : ''}${fmtNum(Math.round(m.diff * 10) / 10)} kg (${m.pct >= 0 ? '+' : ''}${Math.round(m.pct)}%)</td></tr>`).join('')}
      </tbody></table></section>` : ''}
    <div class="rp-foot">Top weights in kg. “vs last” compares with the previous time this exercise was logged.</div>`;
}

// ---------- delivery
const fileSlug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
async function deliverFile(name, mime, content) {
  const blob = new Blob([content], { type: mime });
  const file = new File([blob], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Downloaded ' + name);
}
async function deliverText(text) {
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into a message to your trainer'); }
  catch (e) { deliverFile('training.txt', 'text/plain', text); }
}
function showReport(data, summary) {
  const ov = document.createElement('div'); ov.className = 'report-overlay';
  ov.innerHTML = `<div class="report-bar"><button class="chip" data-rp="close">${icon('x', 16)}Close</button><span class="grow"></span>
      <button class="chip" data-rp="text">${icon('message', 16)}Text</button><button class="chip on" data-rp="print">${icon('printer', 16)}Save as PDF</button></div>
    <div class="report">${summary ? summaryHTML(data) : reportHTML(data)}</div>`;
  document.body.appendChild(ov); document.body.classList.add('has-report');
  const close = () => { ov.remove(); document.body.classList.remove('has-report'); };
  ov.querySelector('[data-rp=close]').onclick = close;
  ov.querySelector('[data-rp=print]').onclick = () => window.print();
  ov.querySelector('[data-rp=text]').onclick = () => deliverText(summary ? summaryText(data) : exportText(data));
}

// ---------- the sheet
function openExport(opts = {}) {
  const p = prog(opts.pid);
  const single = p && p.kind === 'single';
  const scopes = [];
  if (p && opts.did && opts.week) scopes.push(['day', single ? `This session` : 'This workout']);
  if (p && !single) scopes.push(['week', 'One week']);
  if (p) scopes.push(['program', single ? 'All sessions' : 'Whole program']);
  scopes.push(['all', 'Everything']);
  let scope = opts.scope && scopes.some(s => s[0] === opts.scope) ? opts.scope : opts.did ? 'day' : opts.week && p && !single ? 'week' : scopes[0][0];
  let week = opts.week || (p && !single ? currentWeek(p) : 1);
  let layout = localStorage.getItem('liftlog:export-layout') === 'summary' ? 'summary' : 'detail';
  const close = sheet(`<h2 style="margin-bottom:4px">Export for your trainer</h2>
    <div class="muted small" style="margin-bottom:14px">${p ? esc(p.name) : 'All your training'}. Nothing is sent until you choose where to share it.</div>
    <div class="eyebrow" style="margin-bottom:8px">What to include</div>
    <div class="style-grid" id="xScopes">${scopes.map(([id, l]) => `<button class="chip ${id === scope ? 'on' : ''}" data-xs="${id}">${esc(l)}</button>`).join('')}</div>
    <div id="xWeeks" style="margin-top:8px"></div>
    <div class="muted small" id="xCount" style="margin:10px 0 14px"></div>
    <div id="xLayoutWrap"><div class="eyebrow" style="margin-bottom:8px">Layout</div>
    <div class="style-grid" id="xLayout" style="margin-bottom:6px">
      <button class="chip" data-xl="summary">${icon('table', 16)}Summary (matrix)</button><button class="chip" data-xl="detail">${icon('fileText', 16)}Full detail</button></div>
    <div class="muted small" id="xLayoutHint" style="margin-bottom:14px"></div></div>
    <div class="eyebrow" style="margin-bottom:8px">Format</div>
    <div class="stack">
      <button class="btn" data-xf="pdf">${icon('fileText', 20)}Report (PDF or print)</button>
      <button class="btn secondary" data-xf="csv">${icon('table', 20)}Spreadsheet (Excel, Numbers)</button>
      <button class="btn secondary" data-xf="text">${icon('message', 20)}Text for a message</button>
    </div>`);
  const data = () => collectExport(scope, opts.pid, week, opts.did);
  const refresh = () => {
    document.querySelectorAll('[data-xs]').forEach(b => b.classList.toggle('on', b.dataset.xs === scope));
    document.getElementById('xLayoutWrap').hidden = scope === 'day';
    document.querySelectorAll('[data-xl]').forEach(b => b.classList.toggle('on', b.dataset.xl === layout));
    document.getElementById('xLayoutHint').textContent = layout === 'summary'
      ? 'One table: every exercise down the side, each week across, with the top set and the change.'
      : 'Every workout with each set you logged, your notes and PRs.';
    const wk = document.getElementById('xWeeks');
    wk.innerHTML = scope === 'week' && p ? `<div class="style-grid">${Array.from({ length: p.weeks || 5 }, (_, i) => i + 1).map(w =>
      `<button class="chip ${w === week ? 'on' : ''}" data-xw="${w}">Week ${w}${weekDone(p, w) ? icon('check', 14) : ''}</button>`).join('')}</div>` : '';
    wk.querySelectorAll('[data-xw]').forEach(b => b.onclick = () => { week = +b.dataset.xw; refresh(); });
    const d = data(), n = d.groups.reduce((a, g) => a + g.days.length, 0), ex = d.groups.reduce((a, g) => a + g.days.reduce((x, dd) => x + dd.rows.filter(r => r.e).length, 0), 0);
    document.getElementById('xCount').textContent = n ? `${n} workout${n === 1 ? '' : 's'} · ${ex} logged exercise${ex === 1 ? '' : 's'}` : 'Nothing logged here yet.';
  };
  document.querySelectorAll('[data-xs]').forEach(b => b.onclick = () => { scope = b.dataset.xs; refresh(); });
  document.querySelectorAll('[data-xl]').forEach(b => b.onclick = () => { layout = b.dataset.xl; localStorage.setItem('liftlog:export-layout', layout); refresh(); });
  document.querySelectorAll('[data-xf]').forEach(b => b.onclick = () => {
    const d = data();
    if (!d.groups.length) { toast('Nothing logged in this range yet'); return; }
    const sum = layout === 'summary' && scope !== 'day';
    const name = `liftlog-${fileSlug(d.title)}${sum ? '-summary' : ''}-${today()}`;
    close();
    if (b.dataset.xf === 'pdf') showReport(d, sum);
    else if (b.dataset.xf === 'csv') deliverFile(name + '.csv', 'text/csv', sum ? summaryCSV(d) : exportCSV(d));
    else deliverText(sum ? summaryText(d) : exportText(d));
  });
  refresh();
}
