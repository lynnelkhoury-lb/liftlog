// =====================================================================================
// Tiny PDF writer for the trainer reports: text, lines, filled boxes and wrapped tables.
// Uses the PDF built-in Helvetica fonts (nothing embedded), so files stay small. Text is
// measured with a canvas in Arial/Helvetica, which share the same character widths.
// iPhone home-screen apps can't print, so the report is built as a real file and shared.
// =====================================================================================
const PDFW = (() => {
  // Unicode -> WinAnsi (the encoding of the built-in fonts); anything else gets a plain stand-in
  const WIN = { 0x20ac: 0x80, 0x201a: 0x82, 0x2026: 0x85, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2122: 0x99 };
  const SUB = { '→': '->', '←': '<-', '✓': 'OK', '✔': 'OK', '−': '-', '≥': '>=', '≤': '<=', ' ': ' ', '﻿': '' };
  const clean = s => String(s == null ? '' : s).replace(/[→←✓✔−≥≤ ﻿]/g, c => SUB[c]);
  function bytesOf(s) {
    let out = '';
    for (const ch of clean(s)) {
      const c = ch.codePointAt(0);
      const b = c < 0x80 ? c : WIN[c] || (c >= 0xa0 && c <= 0xff ? c : 0x3f);
      out += b === 0x5c ? '\\\\' : b === 0x28 ? '\\(' : b === 0x29 ? '\\)' : b < 0x20 || b > 0x7e ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b);
    }
    return out;
  }
  let ctx = null;
  function width(s, size, bold) {
    s = clean(s);
    if (!ctx && typeof document !== 'undefined') ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return s.length * size * 0.52;
    ctx.font = `${bold ? 'bold ' : ''}100px Helvetica, Arial, sans-serif`;
    return ctx.measureText(s).width / 100 * size;
  }
  const rgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(v => +v.toFixed(3)).join(' '); };
  // split text into lines no wider than w (very long words are broken)
  function wrap(text, w, size, bold) {
    const out = [];
    for (const para of clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const t = line ? line + ' ' + word : word;
        if (width(t, size, bold) <= w) { line = t; continue; }
        if (line) { out.push(line); line = ''; }
        if (width(word, size, bold) <= w) { line = word; continue; }
        for (const ch of word) { if (line && width(line + ch, size, bold) > w) { out.push(line); line = ''; } line += ch; }
      }
      out.push(line);
    }
    return out.length ? out : [''];
  }

  class Doc {
    constructor({ landscape = false } = {}) {
      this.W = landscape ? 842 : 595; this.H = landscape ? 595 : 842; this.M = 40;
      this.pages = []; this.newPage();
    }
    newPage() { this.ops = []; this.pages.push(this.ops); this.y = this.M; this.onNewPage && this.onNewPage(); }
    get inner() { return this.W - this.M * 2; }
    // y grows downwards like the screen; converted when drawing
    text(x, y, s, { size = 10, bold = false, color = '#17181b' } = {}) {
      this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(color)} rg ${x.toFixed(2)} ${(this.H - y).toFixed(2)} Td (${bytesOf(s)}) Tj ET`);
    }
    rect(x, y, w, h, color) { this.ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${(this.H - y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`); }
    line(x1, y1, x2, y2, color = '#dcdcd8', lw = 0.6) { this.ops.push(`${rgb(color)} RG ${lw} w ${x1.toFixed(2)} ${(this.H - y1).toFixed(2)} m ${x2.toFixed(2)} ${(this.H - y2).toFixed(2)} l S`); }
    ensure(h) { if (this.y + h > this.H - this.M) { this.newPage(); return true; } return false; }
    gap(h) { this.y += h; }
    // a block of wrapped text at the cursor
    para(s, { size = 10, bold = false, color = '#17181b', x = this.M, w = this.inner, lh = 1.3 } = {}) {
      for (const ln of wrap(s, w, size, bold)) { this.ensure(size * lh); this.y += size * lh; this.text(x, this.y - size * 0.28, ln, { size, bold, color }); }
    }
    // cols: [{ title, w (fraction), align }]; rows: [{ cells: [str | {text, bold, color, badge}], band, muted }]
    table(cols, rows, { size = 8.5, head = 7.5 } = {}) {
      const tw = this.inner, xs = []; let x = this.M;
      cols.forEach(c => { xs.push(x); x += c.w * tw; });
      const pad = 4, lh = size * 1.25;
      const header = () => {
        this.ensure(head * 2.4 + lh * 2);
        const top = this.y;
        cols.forEach((c, i) => {
          const cw = c.w * tw, t = c.title;
          const tx = c.align === 'center' ? xs[i] + (cw - width(t, head, true)) / 2 : xs[i] + pad;
          this.text(tx, top + head + 3, t, { size: head, bold: true, color: '#6b6f76' });
        });
        this.y = top + head + 8; this.line(this.M, this.y, this.M + tw, this.y, '#c9c9c4', 0.8);
      };
      header();
      for (const r of rows) {
        if (r.band) {  // full-width label row (e.g. "DAY 1")
          const h = size + 9;
          if (this.ensure(h + lh)) header();
          this.rect(this.M, this.y, tw, h, '#f3f3ef');
          this.text(this.M + pad, this.y + h - 5, String(r.band).toUpperCase(), { size: size - 1, bold: true, color: '#6b6f76' });
          this.y += h; continue;
        }
        const cells = r.cells.map((c, i) => {
          const o = typeof c === 'object' && c ? c : { text: c };
          const cw = cols[i].w * tw - pad * 2 - (o.badge ? width(o.badge, size - 2, true) + 8 : 0);
          return { ...o, lines: wrap(o.text == null ? '' : String(o.text), Math.max(cw, 10), size, o.bold) };
        });
        const h = Math.max(...cells.map(c => c.lines.length)) * lh + 7;
        if (this.ensure(h)) header();
        cells.forEach((c, i) => {
          const cw = cols[i].w * tw;
          c.lines.forEach((ln, k) => {
            const lw = width(ln, size, c.bold) + (c.badge && k === 0 ? width(c.badge, size - 2, true) + 8 : 0);
            const tx = cols[i].align === 'center' ? xs[i] + (cw - lw) / 2 : xs[i] + pad;
            const ty = this.y + 4 + lh * (k + 1) - 3;
            this.text(tx, ty, ln, { size, bold: c.bold, color: c.color || (r.muted ? '#9a9ea5' : '#17181b') });
            if (c.badge && k === 0) {
              const bx = tx + width(ln, size, c.bold) + 4, bw = width(c.badge, size - 2, true) + 4;
              this.rect(bx, ty - size + 1.5, bw, size + 1, '#d4f25a');
              this.text(bx + 2, ty - 1, c.badge, { size: size - 2, bold: true, color: '#121500' });
            }
          });
        });
        this.y += h; this.line(this.M, this.y, this.M + tw, this.y, '#ececea', 0.5);
      }
    }
    // assemble the file (all ASCII, so string length = byte length)
    build(footer) {
      const objs = [], add = s => { objs.push(s); return objs.length; };
      const cat = add(''), pagesId = add('');
      const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
      const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
      const kids = [];
      this.pages.forEach((ops, i) => {
        if (footer) {
          const t = footer(i + 1, this.pages.length);
          // small lime brand square before the footer text
          ops.push(`${rgb('#d4f25a')} rg ${this.M} ${(this.M / 2 - 1).toFixed(2)} 7 7 re f`);
          ops.push(`BT /F1 7.5 Tf ${rgb('#9a9ea5')} rg ${this.M + 12} ${this.M / 2} Td (${bytesOf(t.left || '')}) Tj ET`);
          const r = t.right || ''; ops.push(`BT /F1 7.5 Tf ${rgb('#9a9ea5')} rg ${(this.W - this.M - width(r, 7.5)).toFixed(2)} ${this.M / 2} Td (${bytesOf(r)}) Tj ET`);
        }
        const body = ops.join('\n');
        const content = add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
        kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
      });
      objs[cat - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
      objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
      let out = '%PDF-1.4\n';  // the whole file is ASCII (non-ASCII text is written as octal escapes)
      const offs = [];
      objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
      out += `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${xref}\n%%EOF`;
      return out;
    }
  }
  return { Doc, wrap, width };
})();
if (typeof module !== 'undefined') module.exports = { PDFW };
