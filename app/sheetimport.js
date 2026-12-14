// =====================================================================================
// Excel / CSV program import. Reads .xlsx (and .csv) on the device with a small built-in
// reader (no library download): unzips the workbook with the browser's DecompressionStream,
// pulls cell text from the sheet XML, then lays each row out as a "line" of cells so the
// same parser as the PDF import (pdfimport.js) turns it into a draft program.
// Old binary .xls files can't be read: the user is asked to save them as .xlsx first.
// =====================================================================================

// ---------- 1. tiny zip reader (central directory + deflate-raw)
async function unzip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not an .xlsx file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder(), files = {};
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true), name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    files[name] = { method, size, local };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return async name => {
    const f = files[name]; if (!f) return null;
    const start = f.local + 30 + dv.getUint16(f.local + 26, true) + dv.getUint16(f.local + 28, true);
    const raw = u8.subarray(start, start + f.size);
    if (f.method === 0) return dec.decode(raw);
    if (f.method !== 8) throw new Error('unsupported compression');
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return dec.decode(await new Response(stream).arrayBuffer());
  };
}

// ---------- 2. workbook XML -> sheets of rows (arrays of cell text)
const xmlText = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1] : null; };
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const asTime = d => { const t = Math.round((d % 1) * 86400), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`; };
const tidyNum = v => { const x = Number(v); return Number.isFinite(x) ? String(Math.round(x * 10000) / 10000) : v; };

async function readXlsx(buf) {
  const get = await unzip(buf);
  const shared = [];
  const sst = await get('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => xmlText(t[1])).join(''));
  // which cell styles are time formats (rest typed as 1:30 is stored as a fraction of a day)
  const timeStyle = [];
  const styles = await get('xl/styles.xml');
  if (styles) {
    const custom = {};
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom[attr(m[0], 'numFmtId')] = xmlText(attr(m[0], 'formatCode') || '');
    const xfs = (styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/) || [''])[0];
    for (const m of xfs.matchAll(/<xf\b[^>]*>/g)) {
      const id = attr(m[0], 'numFmtId') || '0', code = (custom[id] || '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
      timeStyle.push(['18', '19', '20', '21', '45', '46', '47'].includes(id) || (/[hs]/i.test(code) && !/[yd]/i.test(code)));
    }
  }
  // sheets in workbook order, with their names
  const wb = (await get('xl/workbook.xml')) || '', rels = (await get('xl/_rels/workbook.xml.rels')) || '';
  const targets = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) targets[attr(m[0], 'Id')] = attr(m[0], 'Target');
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    if (attr(m[0], 'state') === 'hidden' || attr(m[0], 'state') === 'veryHidden') continue;
    let t = targets[attr(m[0], 'r:id')] || ''; t = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
    const xml = await get(t); if (!xml) continue;
    const rows = [];
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r'); if (!ref || !c[2]) continue;
      const type = attr(c[1], 't'), v = (c[2].match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let text;
      if (type === 's') text = shared[+v] || '';
      else if (type === 'inlineStr') text = [...c[2].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => xmlText(t[1])).join('');
      else if (type === 'b' || v == null) continue;
      else if ((type === 'n' || !type) && timeStyle[+(attr(c[1], 's') || 0)]) text = asTime(+v);
      else text = type === 'n' || !type ? tidyNum(v) : xmlText(v);
      const r = parseInt(ref.replace(/^[A-Z]+/, '')) - 1;
      (rows[r] = rows[r] || [])[colIndex(ref)] = text;
    }
    sheets.push({ name: xmlText(attr(m[0], 'name') || ''), rows });
  }
  return sheets;
}

function readCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return [{ name: '', rows }];
}

// ---------- 3. rows -> positioned lines for programFromPdfLines
function linesFromSheets(sheets) {
  const lines = [], used = sheets.filter(s => s.rows.some(r => r && r.some(c => String(c || '').trim())));
  const DAY = /^(?:week\s*\d+\s*[,:.\-–]?\s*)?(?:day|workout|session|training\s*day)\s*\d+|^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
  let y = 0;
  used.forEach((s, si) => {
    const texts = s.rows.flatMap(r => (r || []).map(c => String(c || '').trim()));
    // one workout per sheet: start a day from the tab name unless the sheet labels its own days
    if (used.length > 1 && !texts.some(t => DAY.test(t))) {
      const nm = s.name.trim(), dm = nm.match(/^(?:day|workout|session)\s*(\d+)\s*[:.\-–]?\s*(.*)$/i), wd = DAY.test(nm) && !dm;
      const label = dm ? `Day ${dm[1]}${dm[2] ? ': ' + dm[2] : ''}` : wd ? nm : `Day ${si + 1}${nm && !/^sheet\s*\d+$/i.test(nm) ? ': ' + nm : ''}`;
      y += 20; lines.push({ y, h: 10, sheet: true, cells: [{ text: label, x0: 0, x1: 90 }], text: label });
    }
    for (const r of s.rows) {
      y += 20;
      const cells = [];
      (r || []).forEach((c, i) => { const t = String(c == null ? '' : c).replace(/\s+/g, ' ').trim(); if (t) cells.push({ text: t, x0: i * 100, x1: i * 100 + 90 }); });
      if (cells.length) lines.push({ y, h: 10, sheet: true, cells, text: cells.map(c => c.text).join(' ') });
    }
    y += 200;  // gap between sheets so wrapped notes never jump across
  });
  return lines;
}

// ---------- 4. UI
async function importSheet(file) {
  if (/\.xls$/i.test(file.name) || file.type === 'application/vnd.ms-excel' && !/\.(xlsx|csv)$/i.test(file.name)) {
    tellUser('This is an old Excel (.xls) file. Open it in Excel or Numbers and save it as .xlsx, then import that.'); return;
  }
  toast('Reading spreadsheet…');
  let prog;
  try {
    const sheets = /\.csv$/i.test(file.name) || /csv/.test(file.type) ? readCsv(await file.text()) : await readXlsx(await file.arrayBuffer());
    prog = programFromPdfLines(linesFromSheets(sheets), file.name.replace(/\.(xlsx|xlsm|csv)$/i, ''));
  } catch (e) {
    tellUser('Could not read this spreadsheet: ' + (e && e.message ? e.message : e)); return;
  }
  openImportedDraft(prog, file.name, 'spreadsheet');
}

if (typeof module !== 'undefined') module.exports = { unzip, readXlsx, readCsv, linesFromSheets };
