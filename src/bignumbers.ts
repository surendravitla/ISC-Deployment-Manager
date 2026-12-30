/**
 * Whole numbers above 2^53. JavaScript rounds them while reading JSON (1234567890123456789 becomes ...800), and the rounded one would be
 * deployed. They are kept as text behind an invisible mark from the moment JSON is read until it is written, and written as numbers again.
 */
const MARK = '\u2063';
const MAYBE = /(?:^|[:[,])\s*-?\d{16,}/;
const TOKENS = /"(?:[^"\\]|\\.)*"|(?<![\d.eE+-])-?\d{16,}(?![\d.eE])/g;

/** JSON text in which every whole number that JavaScript can't hold is a marked text. */
export function keepBig(text: string): string {
  if (!MAYBE.test(text)) return text;
  return text.replace(TOKENS, (t) => (t[0] === '"' || Number.isSafeInteger(Number(t)) ? t : `"${MARK}${t}"`));
}
export const parseBig = <T = any>(text: string): T => JSON.parse(keepBig(text)) as T;

/** The long whole numbers in something read with parseBig, as they are written. */
export function longNumbers(v: unknown): string[] {
  if (typeof v === 'string') return v.startsWith(MARK) ? [v.slice(1)] : [];
  return v && typeof v === 'object' ? [...new Set(Object.values(v).flatMap(longNumbers))] : [];
}

/** JSON text with the marked ones as numbers again. */
export const plainBig = (json: string): string => (json.includes(MARK) ? json.replace(/"\u2063(-?\d+)"/g, '$1').replace(/\u2063(?=-?\d{16})/g, '') : json);
