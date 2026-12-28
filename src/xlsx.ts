/** Reads and writes simple Excel workbooks (.xlsx) of text cells, so the table of values needs no extra package. */
import { inflateRawSync } from 'node:zlib';
import { zip } from './zip';

export interface Sheet { name: string; rows: string[][]; widths?: number[]; /** The first row is a heading that stays in view. */ head?: boolean }

const esc = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : column(Math.floor(i / 26) - 1) + column(i % 26));
const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';

/** Every cell is text, so nothing in it is ever a formula. */
export function writeXlsx(sheets: Sheet[]): Buffer {
  const part = (name: string, text: string) => ({ name, data: Buffer.from(X + text, 'utf8') });
  const sheet = (s: Sheet) => `<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0">${s.head ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews>`
    + `${s.widths?.length ? `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" style="2" customWidth="1"/>`).join('')}</cols>` : ''}`
    + `<sheetData>${s.rows.map((r, n) => `<row r="${n + 1}">${r.map((c, i) => `<c r="${column(i)}${n + 1}" t="inlineStr" s="${s.head && n === 0 ? 1 : 2}"><is><t xml:space="preserve">${esc(c)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  return zip([
    part('[Content_Types].xml', `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    part('_rels/.rels', `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    part('xl/workbook.xml', `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    part('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PKG}/relationships">${sheets.map((_s, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`),
    // Style 1: a heading. Style 2: text, so Excel leaves a value such as 0012 or 8443 as it was typed.
    part('xl/styles.xml', `<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F1FB"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="49" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
    ...sheets.map((s, i) => part(`xl/worksheets/sheet${i + 1}.xml`, sheet(s))),
  ]);
}

const MOST = 30 * 1024 * 1024;

function entries(b: Buffer): Map<string, () => string> {
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip');
  const out = new Map<string, () => string>();
  let at = b.readUInt32LE(end + 16);
  for (let n = b.readUInt16LE(end + 10); n > 0; n -= 1) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged');
    const [method, size, nameLen, extra, comment, local] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 20), b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32), b.readUInt32LE(at + 42)];
    const name = b.toString('utf8', at + 46, at + 46 + nameLen);
    out.set(name.replace(/^\//, ''), () => {
      const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const data = b.subarray(from, from + size);
      return (method === 0 ? data : inflateRawSync(data, { maxOutputLength: MOST })).toString('utf8');
    });
    at += 46 + nameLen + extra + comment;
  }
  return out;
}

const plain = (s: string): string => s.replace(/&#x([0-9a-f]+);/gi, (_a, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_a, d) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** The text of a cell or a shared string: all its runs, without the reading aids Excel keeps for some languages. */
const texts = (xml: string): string => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => plain(m[1])).join('');

/** The rows of the sheet of that name, or of the first one. Throws when it isn't a workbook this can read. */
/** One sheet's cells: the one with this name, or the first one. `only`: nothing when no sheet has the name. */
export function readXlsx(file: Buffer, name: string, only = false): string[][] {
  const z = entries(file);
  const book = z.get('xl/workbook.xml')?.();
  const rels = z.get('xl/_rels/workbook.xml.rels')?.() ?? '';
  if (!book) throw new Error('no workbook');
  const attr = (tag: string, a: string) => plain(new RegExp(`\\b${a}="([^"]*)"`).exec(tag)?.[1] ?? '');
  const list = [...book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map((m) => ({ name: attr(m[0], 'name'), id: /\b\w+:id="([^"]*)"/.exec(m[0])?.[1] ?? '' }));
  const s = list.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? (only ? undefined : list[0]);
  if (!s && only) return [];
  const target = [...rels.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].find((m) => attr(m[0], 'Id') === s?.id);
  const path = target ? attr(target[0], 'Target').replace(/^\//, '').replace(/^(?!xl\/)/, 'xl/') : 'xl/worksheets/sheet1.xml';
  const xml = z.get(path)?.();
  if (!xml) throw new Error('no sheet');
  const shared = [...(z.get('xl/sharedStrings.xml')?.() ?? '').matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1]));
  const rows: string[][] = [];
  for (const r of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const row: string[] = [];
    for (const c of (r[1] ?? '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = /\br="([A-Z]+)\d*"/.exec(c[1])?.[1];
      const at = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const type = /\bt="([^"]*)"/.exec(c[1])?.[1];
      const v = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(c[2] ?? '')?.[1] ?? '';
      if (at > 500) continue;
      while (row.length < at) row.push('');
      row[at] = type === 'inlineStr' ? texts(c[2] ?? '') : type === 's' ? shared[Number(v)] ?? '' : type === 'b' ? (v === '1' ? 'true' : 'false') : plain(v);
    }
    rows.push(row);
  }
  return rows;
}
