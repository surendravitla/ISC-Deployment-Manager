/**
 * Two long texts side by side as the lines that differ, with a little of what stands around them. Rules, workflows, forms and mail
 * templates are pages of text: cut off at the start they look the same, and shown whole nobody finds the one word that changed.
 */
export interface DiffLine {
  /** '-' only in the first text, '+' only in the second, ' ' in both, '~' says how many equal lines are left out. */
  op: '-' | '+' | ' ' | '~';
  text: string;
}
export interface TextDiff { lines: DiffLine[]; note?: string; more?: number }

const LONG = 160;
const text = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/** Lines as a person reads them: JSON laid out, code and HTML in one line broken where a statement or an element ends. */
export function readableLines(v: unknown): string[] {
  let t = text(v).replace(/\r\n?/g, '\n');
  if (typeof v === 'string' && /^\s*[[{]/.test(t) && !t.trim().includes('\n')) { try { t = JSON.stringify(JSON.parse(t), null, 2); } catch { /* no JSON after all */ } }
  return t.split('\n').flatMap((l) => (l.length <= LONG ? [l] : l.replace(/([;{}])\s*(?=\S)/g, '$1\n').replace(/(>)\s*(?=<)/g, '$1\n').split('\n')))
    // A sentence of thousands of letters still has to be found one's way in.
    .flatMap((l) => (l.length <= 4 * LONG ? [l] : l.match(new RegExp(`.{1,${LONG}}(?:\\s|$)|.{1,${LONG}}`, 'g')) ?? [l])).map((l) => l.replace(/\s+$/, ''));
}

/** Null: short enough to be read as it is. */
export function textDiff(a: unknown, b: unknown, around = 2, most = 80): TextDiff | null {
  const x = text(a), y = text(b);
  if (x === y || !x || !y || (x.length <= LONG && y.length <= LONG && !x.includes('\n') && !y.includes('\n'))) return null;
  let l = readableLines(a), r = readableLines(b);
  const bare = (s: string): string => s.replace(/\s+/g, '');
  if (bare(x) === bare(y)) return { lines: [], note: 'Only spaces and line breaks are different. The text itself is the same.' };
  // Indentation alone is no difference worth a line.
  const same = (p: string, q: string): boolean => p.trim() === q.trim();
  let head = 0, tail = 0;
  while (head < l.length && head < r.length && same(l[head], r[head])) head++;
  while (tail < l.length - head && tail < r.length - head && same(l[l.length - 1 - tail], r[r.length - 1 - tail])) tail++;
  const before = l.slice(0, head), after = l.slice(l.length - tail);
  l = l.slice(head, l.length - tail); r = r.slice(head, r.length - tail);
  const mid: DiffLine[] = [];
  if (l.length * r.length <= 4_000_000) {
    // The longest run of lines both have, in order.
    const w = r.length + 1, t = new Uint32Array((l.length + 1) * w);
    for (let i = l.length - 1; i >= 0; i--) for (let j = r.length - 1; j >= 0; j--) t[i * w + j] = same(l[i], r[j]) ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < l.length || j < r.length) {
      if (i < l.length && j < r.length && same(l[i], r[j])) { mid.push({ op: ' ', text: l[i] }); i++; j++; }
      else if (j >= r.length || (i < l.length && t[(i + 1) * w + j] >= t[i * w + j + 1])) mid.push({ op: '-', text: l[i++] });
      else mid.push({ op: '+', text: r[j++] });
    }
  } else mid.push(...l.map((s) => ({ op: '-' as const, text: s })), ...r.map((s) => ({ op: '+' as const, text: s })));
  const all: DiffLine[] = [...before.map((s) => ({ op: ' ' as const, text: s })), ...mid, ...after.map((s) => ({ op: ' ' as const, text: s }))];
  const near = all.map(() => false);
  all.forEach((d, i) => { if (d.op !== ' ') for (let k = Math.max(0, i - around); k <= Math.min(all.length - 1, i + around); k++) near[k] = true; });
  const lines: DiffLine[] = [];
  for (let i = 0; i < all.length; i++) {
    if (near[i]) { lines.push(all[i]); continue; }
    let n = 0;
    while (i < all.length && !near[i]) { n++; i++; }
    i--;
    lines.push({ op: '~', text: `${n.toLocaleString('en-US')} equal ${n === 1 ? 'line' : 'lines'}` });
  }
  // Code from deep inside a class starts at the left here: the space in front that every line has says nothing.
  const said = lines.filter((d) => d.op !== '~').map((d) => ({ d, t: d.text.replace(/\t/g, '  ') })), deep = Math.min(...said.filter((x) => x.t.trim()).map((x) => x.t.search(/\S/)));
  for (const { d, t } of said) d.text = t.slice(Number.isFinite(deep) ? deep : 0);
  return lines.length > most ? { lines: lines.slice(0, most), more: lines.length - most } : { lines };
}

/** The same for a cell of a table or a PDF: each side from shortly before the first difference on. */
export function fromDifference(a: unknown, b: unknown, most: number): [string, string] {
  const x = typeof a === 'string' ? a : text(a).replace(/\n\s*/g, ' '), y = typeof b === 'string' ? b : text(b).replace(/\n\s*/g, ' ');
  if (x.length <= most && y.length <= most) return [x, y];
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  const from = i > most / 3 ? i - Math.floor(most / 4) : 0;
  const cut = (s: string): string => `${from ? '(the start is the same) ...' : ''}${s.slice(from, from + most)}${s.length > from + most ? '...' : ''}`;
  return [cut(x), cut(y)];
}
