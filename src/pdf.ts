/** A small PDF writer: headings, paragraphs, lists and tables on Letter pages, with the fonts every reader has. No library, nothing downloaded. */
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722,
  778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const EXTRA: Record<number, number> = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x0160: 0x8a, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2122: 0x99, 0x0161: 0x9a, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
const PAGE = { w: 612, h: 792, side: 50, top: 54, bottom: 54 };
const WIDE = PAGE.w - 2 * PAGE.side;

export class Pdf {
  private pages: string[][] = [[]];
  private y = PAGE.h - PAGE.top;
  /** Letters these fonts don't have, shown as "?". */
  lost = 0;
  constructor(private readonly foot: string) {}

  private bytes(s: string): number[] {
    return [...s.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u2060-\u206f\ufeff]/g, '')].map((c) => {
      const n = c.codePointAt(0)!;
      if (n < 127 || (n >= 160 && n < 256)) return n;
      if (EXTRA[n]) return EXTRA[n];
      this.lost += 1;
      return 63;
    });
  }
  private wide(s: string, size: number, bold: boolean): number {
    return [...s].reduce((n, c) => { const k = c.codePointAt(0)!; return n + (k >= 32 && k < 127 ? WIDTHS[k - 32] : 600); }, 0) * size / 1000 * (bold ? 1.07 : 1);
  }
  private wrap(s: string, width: number, size: number, bold: boolean): string[] {
    const out: string[] = [];
    for (const part of String(s).split(/\n/)) {
      let line = '';
      for (let word of part.split(/\s+/)) {
        // A name or path longer than the line breaks where it has to.
        while (this.wide(word, size, bold) > width) {
          let n = Math.max(1, Math.floor(word.length * width / this.wide(word, size, bold)));
          while (n > 1 && this.wide(word.slice(0, n), size, bold) > width) n -= 1;
          if (line) { out.push(line); line = ''; }
          out.push(word.slice(0, n)); word = word.slice(n);
        }
        const next = line ? `${line} ${word}` : word;
        if (this.wide(next, size, bold) > width) { out.push(line); line = word; } else line = next;
      }
      out.push(line);
    }
    return out;
  }
  private write(s: string, x: number, y: number, size: number, bold: boolean, grey = 0): void {
    const hex = this.bytes(s).map((b) => b.toString(16).padStart(2, '0')).join('');
    this.pages.at(-1)!.push(`BT /F${bold ? 2 : 1} ${size} Tf ${grey} g ${x.toFixed(1)} ${y.toFixed(1)} Td <${hex}> Tj ET`);
  }
  private room(need: number): void { if (this.y - need < PAGE.bottom) { this.pages.push([]); this.y = PAGE.h - PAGE.top; } }

  title(s: string): void { for (const l of this.wrap(s, WIDE, 18, true)) { this.room(24); this.write(l, PAGE.side, this.y - 16, 18, true); this.y -= 24; } }
  heading(s: string): void { this.room(60); this.y -= 14; this.write(s, PAGE.side, this.y - 12, 12.5, true); this.y -= 18; this.pages.at(-1)!.push(`0.8 G 0.7 w ${PAGE.side} ${this.y.toFixed(1)} m ${PAGE.w - PAGE.side} ${this.y.toFixed(1)} l S`); this.y -= 6; }
  text(s: string, grey = 0): void { for (const l of this.wrap(s, WIDE, 10, false)) { this.room(14); this.write(l, PAGE.side, this.y - 10, 10, false, grey); this.y -= 14; } this.y -= 3; }
  list(items: string[]): void {
    for (const it of items) this.wrap(it, WIDE - 14, 10, false).forEach((l, i) => { this.room(14); if (!i) this.write('-', PAGE.side + 2, this.y - 10, 10, false); this.write(l, PAGE.side + 14, this.y - 10, 10, false); this.y -= 14; });
    this.y -= 3;
  }
  /** `share`: how wide each column is, in parts of the whole. */
  table(head: string[], rows: string[][], share: number[]): void {
    const sum = share.reduce((a, b) => a + b, 0), at = share.map((_, i) => PAGE.side + WIDE * share.slice(0, i).reduce((a, b) => a + b, 0) / sum), size = 9;
    const row = (cells: string[], bold: boolean): void => {
      const lines = cells.map((c, i) => this.wrap(c, WIDE * share[i] / sum - 8, size, bold).slice(0, 40)), high = Math.max(...lines.map((l) => l.length)) * 12 + 6;
      if (this.y - high < PAGE.bottom) { this.room(high); if (!bold && head.some(Boolean)) row(head, true); }
      if (bold) this.pages.at(-1)!.push(`0.93 g ${PAGE.side} ${(this.y - high).toFixed(1)} ${WIDE} ${high} re f`);
      lines.forEach((l, i) => l.forEach((t, n) => this.write(t, at[i] + 4, this.y - 11 - n * 12, size, bold)));
      this.y -= high;
      this.pages.at(-1)!.push(`0.85 G 0.5 w ${PAGE.side} ${this.y.toFixed(1)} m ${PAGE.w - PAGE.side} ${this.y.toFixed(1)} l S`);
    };
    this.room(40); if (head.some(Boolean)) row(head, true); for (const r of rows) row(r, false);
    this.y -= 8;
  }

  build(title: string): Buffer {
    const objs: Buffer[] = [], add = (s: string | Buffer): number => { objs.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1')); return objs.length; };
    const n = this.pages.length;
    // 1 catalog, 2 pages, 3 and 4 fonts, 5 information, then a page and its content for each.
    add('<< /Type /Catalog /Pages 2 0 R /Lang (en) >>');
    add(`<< /Type /Pages /Count ${n} /Kids [${this.pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`);
    for (const f of ['Helvetica', 'Helvetica-Bold']) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
    add(`<< /Title <${Buffer.from(`\ufeff${title}`, 'utf16le').swap16().toString('hex')}> /Producer (ISC Deployment Manager) >>`);
    this.pages.forEach((ops, i) => {
      this.pages.push([]);
      this.write(`${this.foot}   Page ${i + 1} of ${n}`, PAGE.side, 30, 8, false, 0.4);
      const body = [...ops, ...this.pages.pop()!].join('\n');
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
      add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    });
    const out: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')], at: number[] = [];
    let len = out[0].length;
    objs.forEach((o, i) => { at.push(len); const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]); out.push(b); len += b.length; });
    out.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${len}\n%%EOF\n`));
    return Buffer.concat(out);
  }
}
