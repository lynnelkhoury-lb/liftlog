// =====================================================================================
// PDF program import. Reads the PDF on the device with PDF.js (bundled in vendor/pdfjs,
// loaded only when needed), rebuilds table rows from where the text sits on the page,
// and turns them into a draft program that opens in the builder for review before saving.
// Works best with table-style plans (Exercise | Sets | Reps | Tempo | Rest | Notes),
// and also picks up simple lines such as "Squat 3x10" or "Plank 3 x 45s".
// =====================================================================================

// ---------- 1. PDF -> lines of positioned text
async function extractPdfLines(data, pdfjsLib) {
  if (!pdfjsLib) {
    pdfjsLib = await import(new URL('vendor/pdfjs/pdf.min.js', document.baseURI).href);
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', document.baseURI).href;
  }
  const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  const items = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    for (const it of tc.items) {
      const str = (it.str || '').replace(/\s+/g, ' ');
      if (!str.trim()) continue;
      const h = Math.abs(it.transform[3]) || it.height || 10;
      items.push({ str, x0: it.transform[4], x1: it.transform[4] + (it.width || str.length * h * 0.5), y: (n - 1) * 100000 + (vp.height - it.transform[5]), h });
    }
  }
  return groupLines(items);
}
function groupLines(items) {
  items.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const lines = [];
  for (const it of items) {
    const ln = lines[lines.length - 1];
    if (ln && Math.abs(it.y - ln.y) <= Math.max(2, Math.min(it.h, ln.h) * 0.45)) { ln.items.push(it); ln.h = Math.max(ln.h, it.h); }
    else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x0 - b.x0);
    // merge runs that belong together (small gaps) into cells
    const cells = [];
    for (const it of ln.items) {
      const c = cells[cells.length - 1];
      if (c && it.x0 - c.x1 < Math.max(3, ln.h * 0.55)) { c.text += (it.x0 - c.x1 > ln.h * 0.12 && !c.text.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '') + it.str; c.x1 = Math.max(c.x1, it.x1); }
      else cells.push({ text: it.str, x0: it.x0, x1: it.x1 });
    }
    cells.forEach(c => { c.text = c.text.replace(/\s+/g, ' ').trim(); });
    ln.cells = cells.filter(c => c.text);
    ln.text = ln.cells.map(c => c.text).join(' ');
  }
  return lines.filter(l => l.cells.length);
}

// ---------- 2. lines -> program
// Column headers are matched by meaning, not one fixed layout, so plans laid out differently
// (PDF or spreadsheet, any column order, extra columns) still map onto the right fields.
const PDF_FIELDS = [
  ['name', /^(exercises?|exercise\s*name|movements?|movement\s*name|name|drill|lift)$/i],
  ['setsreps', /^(sets?\s*(x|×|\/|&|and)\s*reps?|reps?\s*(x|×)\s*sets?|prescription|volume|sets?\s*(x|×)\s*reps?\s*\/\s*time|work(ing)?\s*sets?)$/i],
  ['sets', /^(sets?|rounds?|no\.?\s*(of\s*)?sets|#\s*(of\s*)?sets|total\s*sets)$/i],
  ['reps', /^(reps?|repetitions|rep\s*range|#\s*(of\s*)?reps|reps?\s*per\s*set|reps?\s*\/\s*time|time|distance|reps?\s*\/\s*distance|distance\s*\/\s*reps?|duration|reps?\s*\/\s*duration|reps?\s*\/\s*sec(onds)?|target)(\s*\(.*\))?$/i],
  ['tempo', /^tempo$/i],
  ['rest', /^(rest|rest\s*(time|period|interval|between\s*sets)|recovery|rest\s*\/\s*recovery)(\s*\(.*\))?$/i],
  ['load', /^(weight|load|kg|lbs?|intensity|%\s*(of\s*)?1\s*rm|%)(\s*\(.*\))?$/i],
  ['rpe', /^(rpe|rir|effort)$/i],
  ['notes', /^(notes?|cues?|comments?|coach(ing)?\s*notes?|coach\s*cues?|instructions?|description|technique|notes?\s*\/\s*cues?|details|warm.?up)$/i],
];
const FIELD_KEYS = PDF_FIELDS.map(f => f[0]);
const fieldOf = t => { for (const [f, re] of PDF_FIELDS) if (re.test(t.trim())) return f; return null; };
const DAY_RE = /^(?:week\s*\d+\s*[,:.\-–]?\s*)?(?:day|workout|session|training\s*day)\s*(\d+)\s*[:.\-–]?\s*(.*)$/i;
const WEEKDAY_RE = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b\s*[:.\-–]?\s*(.*)$/i;
// spreadsheet columns that carry nothing useful for a workout
const SKIP_COL = /^(#|no\.?|order|ex\.?\s*#|video|link|url|demo|done|✓|completed?)$/i;
const ROUNDS_RE = /\b(\d+\s*(?:to|-|–|or)\s*\d+|\d+)\s*rounds?\b/i;

function headerOf(ln) {
  if (ln.sheet) return sheetHeaderOf(ln);
  // split merged header cells like "Sets  Reps/Time" by known words, estimating each word's x
  const parts = [];
  for (const c of ln.cells) {
    const words = c.text.split(/\s{1,}/), per = (c.x1 - c.x0) / Math.max(1, c.text.length);
    let pos = 0, buf = [], start = 0;
    const flush = () => { if (buf.length) parts.push({ text: buf.join(' '), x0: c.x0 + start * per, x1: c.x0 + pos * per }); buf = []; };
    for (const w of words) {
      const idx = c.text.indexOf(w, pos);
      if (buf.length && fieldOf(buf.join(' ')) && (fieldOf(w) || /^(reps?|time|distance)/i.test(w))) { flush(); start = idx; }
      if (!buf.length) start = idx;
      buf.push(w); pos = idx + w.length;
    }
    flush();
  }
  const cols = parts.map(p => ({ field: fieldOf(p.text), x0: p.x0, x1: p.x1, cx: (p.x0 + p.x1) / 2 })).filter(p => p.field);
  if (!cols.some(c => c.field === 'name') || cols.length < 2) return null;
  // the whole header line must be mostly header words (avoid matching sentences that mention "exercise")
  const known = parts.filter(p => fieldOf(p.text)).reduce((a, p) => a + p.text.length, 0);
  if (known < ln.text.replace(/\s/g, '').length * 0.6) return null;
  const seen = new Set(); return cols.sort((a, b) => a.x0 - b.x0).filter(c => !seen.has(c.field) && seen.add(c.field));
}
// spreadsheet header: every cell is its own column; unknown columns are kept (as notes)
function sheetHeaderOf(ln) {
  const cols = ln.cells.map(c => ({ field: fieldOf(c.text), label: c.text, x0: c.x0, x1: c.x1, cx: (c.x0 + c.x1) / 2 }));
  const known = cols.filter(c => c.field);
  if (!known.some(c => c.field === 'name') || known.length < 2 || known.length < cols.length / 2) return null;
  const seen = new Set();
  const out = cols.map(c => {
    if (c.field && !seen.has(c.field)) { seen.add(c.field); return c; }
    return SKIP_COL.test(c.label) || c.label.length > 30 ? { ...c, field: 'skip' } : { ...c, field: 'extra' };
  });
  out.sheet = true; return out;
}
function columnFor(cell, cols) {
  if (cols.sheet) {
    const xs = cols.slice().sort((a, b) => a.x0 - b.x0);
    let c = xs.find(c => Math.abs(c.x0 - cell.x0) < 1);
    if (!c) { const i = xs.findIndex(c => c.x0 > cell.x0); if (i > 0) c = xs[i - 1]; }  // under a merged header cell
    return c ? (c.field === 'extra' ? 'extra:' + c.label : c.field) : 'skip';
  }
  const nameCol = cols.find(c => c.field === 'name');
  const after = cols.filter(c => c.x0 > nameCol.x0);
  const firstValue = after[0];
  if (!firstValue || cell.x0 < firstValue.x0 - Math.max(6, (firstValue.x1 - firstValue.x0) * 0.6)) return 'name';
  const cx = (cell.x0 + cell.x1) / 2;
  const notes = cols.find(c => c.field === 'notes');
  if (notes && cell.x0 >= notes.x0 - 4) return 'notes';
  let best = null, bd = Infinity;
  for (const c of cols) { if (c.field === 'name') continue; const d = Math.abs(c.cx - cx); if (d < bd) { bd = d; best = c; } }
  return best ? best.field : 'name';
}
const cleanVal = v => {
  v = String(v || '').replace(/[–—]/g, '-').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
  v = v.replace(/[’‘`´]/g, "'").replace(/[”“]|''/g, '"')
    .replace(/\b(\d+)\s*'\s*(\d{1,2})\s*"?(?![\w"])/g, (m, a, b) => `${a}:${b.padStart(2, '0')}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*'(?!\w)/g, '$1 min').replace(/\b(\d+)\s*"(?!\w)/g, '$1s')
    .replace(/^am[ar]?ap$/i, 'Max').replace(/^(\d+(?:-\d+)?)\s*e$/i, '$1 each');
  return /^-+$/.test(v) ? '' : v;
};
// "6 x 3": sets x reps or reps x sets? decided per program from the unambiguous rows ("amap x 3", "4 x 8-10")
const SR_RE = /^(.+?)\s*(?:x|×|sets?\s*of)\s*(.+?)$/i;
function srSide(sr) {
  const m = sr.match(SR_RE); if (!m) return null;
  const isN = t => /^\d+$/.test(t) && +t <= 12, L = m[1].trim(), R = m[2].replace(/\s*(each|e|per side|\/side)$/i, '').trim();
  if (isN(R) && !isN(L) && !/^\d+$/.test(L)) return 'R';
  if (isN(L) && !isN(R) && !/^\d+$/.test(R)) return 'L';
  return null;
}
function splitSR(sr, side) {
  const m = sr.match(SR_RE); if (!m) return { sets: '', reps: sr };
  let L = m[1].trim(), R = m[2].trim();
  const each = R.match(/^(\d+)\s*(each|e|per side|\/side)$/i); if (each) { R = each[1]; L = cleanVal(L + ' each'); }
  if (!/^\d+$/.test(L) && !/^\d+$/.test(R)) return { sets: '', reps: sr };
  if (!side) side = /^\d+$/.test(L) && /^\d+$/.test(R) ? (+R < +L ? 'R' : 'L') : (/^\d+$/.test(L) ? 'L' : 'R');
  return side === 'L' ? { sets: L, reps: cleanVal(R) } : { sets: R, reps: cleanVal(L) };
}
const VID_RE = /\s*\((?:vid|video|demo)\)\s*/gi;
const looksNumeric = v => /^(\d|max\b|amrap|\d+\s*(s|sec|min|m|km|cal)\b)/i.test(v);

function programFromPdfLines(lines, fileName) {
  const days = [];
  let day = null, cols = null, anchors = [], orphans = [], pendingTitle = null, pendingRounds = null, dayLabelSeen = false;
  const newDay = (label, title) => {
    finishTable();
    day = { id: '', name: label || '', title: title || '', kind: 'sets', rounds: '', note: '', exercises: [], _labelled: !!label };
    days.push(day); return day;
  };
  const ensureDay = () => day || newDay('', '');
  function finishTable() {
    if (!cols || !day) { cols = null; anchors = []; orphans = []; return; }
    // attach wrapped name / notes lines to the nearest row
    for (const o of orphans) {
      let best = null, bd = Infinity;
      for (const a of anchors) { const d = Math.abs(a.y - o.y); if (d < bd) { bd = d; best = a; } }
      if (best && bd <= o.h * 2.6) for (const [f, t] of Object.entries(o.parts)) (best.frag[f] = best.frag[f] || []).push({ y: o.y, t });
      else if (o.parts.notes || o.parts.name) { const t = [o.parts.name, o.parts.notes].filter(Boolean).join(' '); day.note = [day.note, t].filter(Boolean).join(' '); }
    }
    for (const a of anchors) {
      const pick = f => (a.frag[f] || []).sort((x, y) => x.y - y.y).map(x => x.t).join(' ').replace(/\s+/g, ' ').trim();
      let name = pick('name').replace(/^[•\-–\d.)\s]+(?=[A-Za-z])/, '');
      const video = /\((?:vid|video|demo)\)/i.test(name + ' ' + pick('notes'));
      name = name.replace(VID_RE, ' ').trim();
      if (!name) continue;
      if (/^rest$/i.test(name)) { const r = ['Rest', cleanVal(pick('reps') || pick('rest')), cleanVal(pick('notes')).toLowerCase()].filter(Boolean).join(' '); day.note = [day.note, r].filter(Boolean).join('. '); continue; }
      let sets = cleanVal(pick('sets')), reps = cleanVal(pick('reps'));
      // combined "Sets x Reps" column, e.g. "3 x 10" or "4x8-10"
      const sr = cleanVal(pick('setsreps')), srm = sr.match(/^(\d+)\s*(?:x|×|sets?\s*of)\s*(.+)$/i);
      let srRaw = '';
      if (sr && !sets && !reps) { if (a.sheet) { srRaw = sr; ({ sets, reps } = splitSR(sr)); } else if (srm) { sets = srm[1]; reps = srm[2].trim(); } else reps = sr; }
      // weight / RPE / any other spreadsheet columns are kept in the notes
      const extra = [pick('load') && `Load: ${cleanVal(pick('load'))}`, pick('rpe') && `RPE ${cleanVal(pick('rpe'))}`,
        ...Object.keys(a.frag).filter(k => k.startsWith('extra:')).map(k => `${k.slice(6)}: ${cleanVal(pick(k))}`)].filter(Boolean);
      const notes = [cleanVal(pick('notes').replace(VID_RE, ' ')), ...extra, video && 'Video demo'].filter(Boolean).join(' · ');
      day.exercises.push({ id: '', name, sets, reps, rest: cleanVal(pick('rest')), tempo: cleanVal(pick('tempo')), notes, ...(srRaw ? { _sr: srRaw } : {}) });
    }
    cols = null; anchors = []; orphans = [];
  }

  for (let ln of lines) {
    const text = ln.text.trim();
    const dm = text.match(DAY_RE);
    if (dm && text.length < 60) { newDay(`Day ${dm[1]}`, dm[2].replace(/[:.\s]+$/, '')); dayLabelSeen = true; continue; }
    const wm = text.match(WEEKDAY_RE);
    if (wm && text.length < 60 && ln.cells.length <= 2) { newDay(wm[1][0].toUpperCase() + wm[1].slice(1).toLowerCase(), wm[2].replace(/[:.\s]+$/, '')); dayLabelSeen = true; continue; }
    const rm = !cols || !anchors.length || ln.cells.length <= 2 ? text.match(ROUNDS_RE) : null;
    if (rm && text.length < 120 && !headerOf(ln)) {
      if (day && (day.exercises.length || anchors.length)) newDay('', '');
      const d = ensureDay(); finishTable();
      d.kind = 'circuit'; d.rounds = rm[1].replace(/\s+/g, ' ') + ' rounds';
      const rest = text.replace(ROUNDS_RE, '').replace(/^[\s:.\-–]*(of)?[\s:.\-–]*/i, '').trim();
      if (rest && rest.length < 40 && /finisher|\babs\b|core|warm.?up|cool.?down/i.test(rest)) {
        const t = rest.match(/^(\d+)\s*[\/.)\-]\s*(.+?)[\s–\-:]*$/);
        d._named = t ? `${t[2].trim()} ${t[1]}` : rest.replace(/[\s–\-:]+$/, '');
        if (/\babs\b|core/i.test(rest)) d.title = 'Core';
      } else if (rest) d.note = [d.note, rest].filter(Boolean).join(' ');
      continue;
    }
    const hdr = headerOf(ln);
    if (hdr) {
      if (day && (day.exercises.length || anchors.length) && day.kind !== 'circuit') newDay('', '');
      else if (day && (day.exercises.length || anchors.length)) newDay('', '');
      ensureDay(); finishTable(); cols = hdr;
      if (!cols.some(c => c.field === 'sets' || c.field === 'setsreps') && !day.kind.includes('circuit') && !day._labelled) day._finisher = true;
      continue;
    }
    if (cols && cols.sheet) {
      const extraHdr = ln.cells.filter(c => { const f = fieldOf(c.text); return f && f !== 'name' && !cols.some(k => k.field === f || Math.abs(k.x0 - c.x0) < 1); });
      if (extraHdr.length) {
        extraHdr.forEach(c => cols.push({ field: fieldOf(c.text), label: c.text, x0: c.x0, x1: c.x1, cx: (c.x0 + c.x1) / 2 }));
        ln = { ...ln, cells: ln.cells.filter(c => !extraHdr.includes(c)) };
        ln.text = ln.cells.map(c => c.text).join(' ');
        if (!ln.cells.length) continue;
      }
    }
    if (cols) {
      const parts = {};
      for (const c of ln.cells) { const f = columnFor(c, cols); parts[f] = parts[f] ? parts[f] + ' ' + c.text : c.text; }
      const VALUE = ['sets', 'reps', 'tempo', 'rest', 'setsreps', 'load', 'rpe'];
      const hasValue = VALUE.some(f => parts[f]);
      // "V-Ups 20" in a two-column list arrives as one cell: split a trailing amount off the name
      if (!hasValue && parts.name && !parts.notes) {
        const m = parts.name.match(/^(.*[A-Za-z)].*?)\s+(\d[\d\s/–\-]*(?:\s*(?:sec|s|min|m|reps?|cal|km)\b)?(?:\s*\/\s*(?:side|leg|arm|each))?)$/i);
        if (m && cols.some(c => c.field === 'reps')) { parts.name = m[1]; parts.reps = m[2]; }
        const x = ln.sheet && parts.name.match(/^(.*[A-Za-z)].*?)\s+(\S+\s*[x×]\s*\d+(?:\s*each)?)$/i);
        if (x && !parts.reps) { parts.name = x[1]; parts.setsreps = x[2]; }
      }
      // a lone sentence typed in any column (e.g. under "#") is a note for the day
      if (ln.sheet && !parts.name && !VALUE.some(f => parts[f])) { day.note = [day.note, ln.text].filter(Boolean).join('. '); continue; }
      delete parts.skip;
      // spreadsheet rows never wrap: a row with only a name is an exercise unless it reads like a note or a heading
      const sentence = t => t.length > 40 || /^(rest|note|warm.?up|cool.?down|superset|circuit|block|part)\b|[.:!]$/i.test(t)
        || (t.split(/\s+/).length >= 4 && /\b(between|each|take|repeat|after|before|until|then|minutes?|min|seconds?|secs?)\b/i.test(t));
      const sheetNote = ln.sheet && !VALUE.some(f => parts[f]) && parts.name && sentence(parts.name);
      if (VALUE.some(f => parts[f]) || (ln.sheet && parts.name && !sheetNote)) {
        const frag = {};
        for (const [f, t] of Object.entries(parts)) frag[f] = [{ y: ln.y, t }];
        anchors.push({ y: ln.y, frag, sheet: !!ln.sheet });
      } else if (ln.sheet) { const t = [parts.name, parts.notes].filter(Boolean).join(' '); if (t) day.note = [day.note, t].filter(Boolean).join('. '); }
      else orphans.push({ y: ln.y, h: ln.h, parts });
      continue;
    }
    // spreadsheet without a header row: Name | sets | reps | rest ... worked out from the values
    if (ln.sheet && ln.cells.length >= 2 && /[A-Za-z]/.test(ln.cells[0].text) && /^\d+$/.test(ln.cells[1].text) && looksNumeric(ln.cells[2] ? ln.cells[2].text : '')) {
      const [nm, st, rp, ...more] = ln.cells.map(c => c.text);
      const rest = more.length && /^\d+\s*(s|sec|secs|seconds|min|mins|m|')?$|^\d+:\d\d$/i.test(more[0]) ? more.shift() : '';
      ensureDay().exercises.push({ id: '', name: nm.replace(/^[•\-–\d.)\s]+(?=[A-Za-z])/, ''), sets: st, reps: cleanVal(rp), rest: cleanVal(rest), tempo: '', notes: cleanVal(more.join(' · ')) });
      continue;
    }
    // no table: simple "Name 3x10" style lines
    const sm = text.match(/^[•\-–\d.)\s]*([A-Za-z][^\d]*?)\s*[:\-–]?\s*(\d+)\s*(?:x|×|sets? of)\s*([\w/\-–]+(?:\s*(?:s|sec|min|reps?))?)\b(.*)$/i);
    if (sm) { ensureDay().exercises.push({ id: '', name: sm[1].trim(), sets: sm[2], reps: cleanVal(sm[3]), rest: '', tempo: '', notes: cleanVal(sm[4].replace(/^[\s,;:-]+/, '')) }); continue; }
    if (!day && text.length < 50 && !pendingTitle) pendingTitle = text;
  }
  finishTable();

  const votes = { L: 0, R: 0 };
  days.forEach(d => d.exercises.forEach(e => { const s = e._sr && srSide(e._sr); if (s) votes[s]++; }));
  const side = votes.L === votes.R ? null : votes.L > votes.R ? 'L' : 'R';
  days.forEach(d => d.exercises.forEach(e => { if (e._sr) { if (!srSide(e._sr)) Object.assign(e, splitSR(e._sr, side)); delete e._sr; } }));
  // name unlabelled blocks: Day N in order, finishers as "Finisher"
  let n = 0;
  const out = days.filter(d => d.exercises.length).map(d => {
    if (d._labelled) n = parseInt(d.name.replace(/\D/g, '')) || n + 1; else if (!d._finisher && !d._named) n++;
    const name = d._labelled ? d.name : d._named || (d._finisher ? 'Finisher' : `Day ${n}`);
    if (d._finisher && d.kind !== 'circuit') { d.kind = 'circuit'; d.title = d.title || 'Core'; }
    const { _labelled, _finisher, _named, ...rest } = d;
    return { ...rest, name, note: rest.note.trim() };
  });
  const base = String(fileName || 'Imported program').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { id: '', name: base, weeks: 5, rules: '', variants: [{ fromWeek: 1, label: '', days: out }] };
}

// ---------- 3. UI: pick PDF -> draft -> builder
async function importPdf(file) {
  toast('Reading PDF…');
  let prog;
  try {
    const lines = await extractPdfLines(new Uint8Array(await file.arrayBuffer()));
    prog = programFromPdfLines(lines, file.name);
  } catch (e) {
    tellUser('Could not read this PDF: ' + (e && e.message ? e.message : e)); return;
  }
  openImportedDraft(prog, file.name, 'PDF');
}
// shared by PDF and spreadsheet import: open the result in the builder for review
function openImportedDraft(prog, fileName, kind) {
  const days = prog.variants[0].days, exCount = days.reduce((a, d) => a + d.exercises.length, 0);
  if (!exCount) {
    tellUser(kind === 'PDF' ? 'No exercises were found in this PDF (it may be a scanned image). The builder will open so you can type the program in.' : 'No exercises were found in this spreadsheet. It needs a header row like Exercise | Sets | Reps. The builder will open so you can type the program in.');
    prog.variants[0].days = [blankDay(1)];
  }
  prog.variants[0].days.forEach(d => d.exercises.forEach(e => ['sets', 'reps', 'rest', 'tempo', 'notes'].forEach(f => { if (e[f] == null) e[f] = ''; })));
  prog.source = (kind === 'PDF' ? 'Imported PDF: ' : 'Imported spreadsheet: ') + fileName;
  const target = coachImportTarget();  // a trainer importing this for a client
  const key = target ? 'client-new' : 'new';
  draft = { key, isNew: true, single: false, vi: 0, p: prog, target,
    notice: exCount ? `Read ${days.length} workout${days.length === 1 ? '' : 's'} and ${exCount} exercises from ${fileName}. Check names, sets and reps against the ${kind}, then tap ${target ? 'Send' : 'Create program'}.` : '' };
  if (location.hash === '#/build/' + key) route(); else location.hash = '#/build/' + key;
}

if (typeof module !== 'undefined') module.exports = { groupLines, programFromPdfLines, extractPdfLines };
