/**
 * A small evaluator for the ISC search syntax the engine generates, used by the simulated tenant:
 * field.exact:"value" (the whole value, capitals included), field:"value" (every value that holds the words), field:val*ue (wildcards: one word of the
 * value, or with .exact the whole value), field.exact:/pattern/, AND, OR, NOT, parentheses, @access(...) and @accounts(...) over an
 * identity's access items and accounts. Not a full Elasticsearch query-string parser.
 */
type Doc = Record<string, any>;
type Node = (d: Doc) => boolean;

function tokenize(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(' || c === ')') { out.push(c); i++; continue; }
    const nested = ['@access(', '@accounts('].find((x) => s.startsWith(x, i));
    if (nested) {
      let depth = 0;
      let j = i + nested.length - 1;
      for (; j < s.length; j++) {
        if (s[j] === '"') { j++; while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; j++; } continue; }
        if (s[j] === '(') depth++;
        else if (s[j] === ')' && --depth === 0) break;
      }
      out.push(s.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    let j = i;
    let tok = '';
    while (j < s.length && !/[\s()]/.test(s[j])) {
      if (s[j] === '/' && tok.endsWith(':')) {
        let k = j + 1;
        while (k < s.length && s[k] !== '/') { if (s[k] === '\\') k++; k++; }
        tok += s.slice(j, k + 1);
        j = k + 1;
        continue;
      }
      if (s[j] === '"') {
        let k = j + 1;
        while (k < s.length && s[k] !== '"') { if (s[k] === '\\') k++; k++; }
        tok += s.slice(j, k + 1);
        j = k + 1;
        continue;
      }
      if (s[j] === '[' && tok.endsWith(':')) { const k = s.indexOf(']', j); tok += s.slice(j, k + 1); j = k + 1; continue; }
      if (s[j] === '\\') { tok += s.slice(j, j + 2); j += 2; continue; }
      tok += s[j++];
    }
    out.push(tok);
    i = j;
  }
  return out;
}

function get(d: Doc, path: string): unknown {
  return path.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), d);
}

function term(tok: string): Node {
  if (tok.startsWith('@access(')) {
    const inner = compile(tok.slice(8, -1));
    return (d) => (d.access ?? []).some((a: Doc) => inner(a));
  }
  if (tok.startsWith('@accounts(')) {
    const inner = compile(tok.slice(10, -1));
    return (d) => (d.accounts ?? []).some((a: Doc) => inner(a));
  }
  const idx = tok.indexOf(':');
  if (idx < 0) throw new Error(`can't parse search term ${tok}`);
  const field = tok.slice(0, idx);
  let v = tok.slice(idx + 1);
  if (v.startsWith('"')) {
    const want = v.slice(1, -1).replace(/\\(.)/g, '$1');
    if (field.endsWith('.exact') || field === 'email') return (d) => String(get(d, field.replace(/\.exact$/, '')) ?? '\u0000') === want;
    const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    return (d) => { const has = get(d, field); return has !== undefined && has !== null && (field === 'id' ? String(has) === want : words(String(has)).includes(words(want))); };
  }
  const range = /^\[(\S+) TO (\S+)\]$/.exec(v);
  if (range) { const at = (x: string) => (x === 'now' || x === '*' ? Infinity : Date.parse(x)); return (d) => { const t = Date.parse(String(get(d, field) ?? '')); return t >= at(range[1]) && t <= at(range[2]); }; }
  const whole = field.endsWith('.exact'), path = whole ? field.slice(0, -6) : field;
  // The address of a person is kept whole only, with its capitals. attributes.email has its words.
  const exact = whole || field === 'email';
  // SailPoint keeps a value as its words, in small letters, and beside it whole.
  const parts = (d: Doc): string[] => { const has = String(get(d, path) ?? '\u0000'); return exact ? [has] : has.toLowerCase().split(/[^\p{L}\p{N}._]+/u).filter(Boolean); };
  if (v.startsWith('/')) { const by = new RegExp(`^(?:${v.slice(1, -1)})$`); return (d) => parts(d).some((x) => by.test(x)); }
  const re = new RegExp(`^${v.replace(/\\(.)/g, '\u0001$1').split('*').map((p) => p.replace(/\u0001(.)/g, '$1').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(".*")}$`, exact ? '' : 'i');
  return (d) => parts(d).some((x) => re.test(x));
}

export function compile(query: string): Node {
  const toks = tokenize(query);
  let pos = 0;
  const peek = () => toks[pos];
  const or = (): Node => {
    let left = and();
    while (peek() === 'OR') { pos++; const r = and(); const l = left; left = (d) => l(d) || r(d); }
    return left;
  };
  const and = (): Node => {
    let left = not();
    while (peek() === 'AND') { pos++; const r = not(); const l = left; left = (d) => l(d) && r(d); }
    return left;
  };
  const not = (): Node => {
    if (peek() === 'NOT') { pos++; const n = not(); return (d) => !n(d); }
    return atom();
  };
  const atom = (): Node => {
    const t = toks[pos++];
    if (t === '(') { const n = or(); pos++; return n; }
    if (t === undefined) throw new Error('unexpected end of query');
    return term(t);
  };
  const n = or();
  if (pos < toks.length) throw new Error(`unexpected ${toks[pos]} in query`);
  return n;
}
