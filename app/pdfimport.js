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
const PDF_FIELDS = [
  ['name', /^(exercise|exercises|movement|name)$/i],
  ['sets', /^(sets?|rounds?)$/i],
  ['reps', /^(reps?|reps?\s*\/\s*time|time|distance|reps?\s*\/\s*distance|distance\s*\/\s*reps?|duration|reps?\s*\/\s*duration)$/i],
  ['tempo', /^tempo$/i],
  ['rest', /^rest(\s*\(.*\))?$/i],
  ['notes', /^(notes?|cues?|comments?|coaching\s*notes?|instructions?)$/i],
];
const fieldOf = t => { for (const [f, re] of PDF_FIELDS) if (re.test(t.trim())) return f; return null; };
const DAY_RE = /^(?:day|workout|session)\s*(\d+)\s*[:.\-–]?\s*(.*)$/i;
const ROUNDS_RE = /\b(\d+\s*(?:to|-|–|or)\s*\d+|\d+)\s*rounds?\b/i;

function headerOf(ln) {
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
function columnFor(cell, cols) {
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
  return /^-+$/.test(v) ? '' : v;
};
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
      if (best && bd <= o.h * 2.6) for (const [f, t] of Object.entries(o.parts)) best.frag[f].push({ y: o.y, t });
      else if (o.parts.notes || o.parts.name) { const t = [o.parts.name, o.parts.notes].filter(Boolean).join(' '); day.note = [day.note, t].filter(Boolean).join(' '); }
    }
    for (const a of anchors) {
      const pick = f => a.frag[f].sort((x, y) => x.y - y.y).map(x => x.t).join(' ').replace(/\s+/g, ' ').trim();
      const name = pick('name').replace(/^[•\-–\d.)\s]+(?=[A-Za-z])/, '');
      if (!name) continue;
      if (/^rest$/i.test(name)) { const r = ['Rest', cleanVal(pick('reps') || pick('rest')), cleanVal(pick('notes')).toLowerCase()].filter(Boolean).join(' '); day.note = [day.note, r].filter(Boolean).join('. '); continue; }
      day.exercises.push({ id: '', name, sets: cleanVal(pick('sets')), reps: cleanVal(pick('reps')), rest: cleanVal(pick('rest')), tempo: cleanVal(pick('tempo')), notes: cleanVal(pick('notes')) });
    }
    cols = null; anchors = []; orphans = [];
  }

  for (const ln of lines) {
    const text = ln.text.trim();
    const dm = text.match(DAY_RE);
    if (dm && text.length < 60) { newDay(`Day ${dm[1]}`, dm[2].replace(/[:.\s]+$/, '')); dayLabelSeen = true; continue; }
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
      if (!cols.some(c => c.field === 'sets') && !day.kind.includes('circuit') && !day._labelled) day._finisher = true;
      continue;
    }
    if (cols) {
      const parts = {};
      for (const c of ln.cells) { const f = columnFor(c, cols); parts[f] = parts[f] ? parts[f] + ' ' + c.text : c.text; }
      const hasValue = ['sets', 'reps', 'tempo', 'rest'].some(f => parts[f]);
      // "V-Ups 20" in a two-column list arrives as one cell: split a trailing amount off the name
      if (!hasValue && parts.name && !parts.notes) {
        const m = parts.name.match(/^(.*[A-Za-z)].*?)\s+(\d[\d\s/–\-]*(?:\s*(?:sec|s|min|m|reps?|cal|km)\b)?(?:\s*\/\s*(?:side|leg|arm|each))?)$/i);
        if (m && cols.some(c => c.field === 'reps')) { parts.name = m[1]; parts.reps = m[2]; }
      }
      if (['sets', 'reps', 'tempo', 'rest'].some(f => parts[f])) {
        const frag = { name: [], sets: [], reps: [], tempo: [], rest: [], notes: [] };
        for (const [f, t] of Object.entries(parts)) frag[f].push({ y: ln.y, t });
        anchors.push({ y: ln.y, frag });
      } else orphans.push({ y: ln.y, h: ln.h, parts });
      continue;
    }
    // no table: simple "Name 3x10" style lines
    const sm = text.match(/^[•\-–\d.)\s]*([A-Za-z][^\d]*?)\s*[:\-–]?\s*(\d+)\s*(?:x|×|sets? of)\s*([\w/\-–]+(?:\s*(?:s|sec|min|reps?))?)\b(.*)$/i);
    if (sm) { ensureDay().exercises.push({ id: '', name: sm[1].trim(), sets: sm[2], reps: cleanVal(sm[3]), rest: '', tempo: '', notes: cleanVal(sm[4].replace(/^[\s,;:-]+/, '')) }); continue; }
    if (!day && text.length < 50 && !pendingTitle) pendingTitle = text;
  }
  finishTable();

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
    alert('Could not read this PDF: ' + (e && e.message ? e.message : e)); return;
  }
  const days = prog.variants[0].days, exCount = days.reduce((a, d) => a + d.exercises.length, 0);
  if (!exCount) {
    alert('No exercises were found in this PDF (it may be a scanned image). The builder will open so you can type the program in.');
    prog.variants[0].days = [blankDay(1)];
  }
  prog.variants[0].days.forEach(d => d.exercises.forEach(e => ['sets', 'reps', 'rest', 'tempo', 'notes'].forEach(f => { if (e[f] == null) e[f] = ''; })));
  prog.source = 'Imported PDF: ' + file.name;
  draft = { key: 'new', isNew: true, single: false, vi: 0, p: prog,
    notice: exCount ? `Read ${days.length} workout${days.length === 1 ? '' : 's'} and ${exCount} exercises from ${file.name}. Check names, sets and reps against the PDF, then tap Create program.` : '' };
  if (location.hash === '#/build/new') route(); else location.hash = '#/build/new';
}

if (typeof module !== 'undefined') module.exports = { groupLines, programFromPdfLines, extractPdfLines };
