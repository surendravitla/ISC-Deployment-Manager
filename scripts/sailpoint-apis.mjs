/**
 * The list of SailPoint APIs the app calls, made from its own code: rules/sailpoint-apis.json.
 *
 *   node scripts/sailpoint-apis.mjs            writes the list again
 *   node scripts/sailpoint-apis.mjs --check    says what is out of date, and changes nothing
 *   node scripts/sailpoint-apis.mjs --against <folder of a sailpoint-api-client>
 *                                              compares the list with the APIs SailPoint publishes there (used once a week in GitHub)
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(HOME, 'rules', 'sailpoint-apis.json');
const same = (p) => p.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '');

/** Every operation of a sailpoint-api-client, by its name, with its method, path, summary and what SailPoint says about it. */
function published(sdk) {
  const out = new Map(), dist = join(sdk, 'dist');
  for (const d of readdirSync(dist, { withFileTypes: true }).filter((x) => x.isDirectory())) {
    const f = join(dist, d.name, 'api.js');
    if (!existsSync(f)) continue;
    const text = readFileSync(f, 'utf8');
    // Each API begins with the calls that only make the request: comment, name, path and method, in that order.
    const op = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(\w+): function \(([^)]*)\) \{(?:(?!\/\*\*)[\s\S])*?localVarPath = ("[^"]+")(?:(?!\/\*\*)[\s\S])*?method: '(\w+)'/g;
    for (const m of text.matchAll(op)) {
      if (out.has(m[2])) continue;
      out.set(m[2], { method: m[5], path: JSON.parse(m[4]), about: /@summary (.+)/.exec(m[1])?.[1].trim() ?? '', experimental: /xSailPointExperimental/.test(m[3]), deprecated: /@deprecated/.test(m[1]) });
    }
  }
  if (out.size < 300) throw new Error(`Only ${out.size} operations were found in ${sdk}. Its files look different from before: this script has to be adapted.`);
  return out;
}

/** What the code calls: operations of the client by name, paths by hand, and named paths of the rules file. */
function used(ops) {
  const rules = JSON.parse(readFileSync(join(HOME, 'rules', 'platform-rules.json'), 'utf8')), calls = new Map();
  const add = (method, paths, given = {}) => {
    const key = `${method} ${same(paths[0])}`, had = calls.get(key), known = [...ops.values()].find((o) => o.method === method && same(o.path) === same(paths[0]));
    calls.set(key, { method, path: paths[0], ...(paths.length > 1 || had?.older ? { older: [...new Set([...(had?.older ?? []), ...paths.slice(1)])] } : {}),
      about: known?.about ?? had?.about ?? given.about ?? '', ...((known ? known.experimental : given.experimental || had?.experimental) ? { experimental: true } : {}), ...(known?.deprecated ? { deprecated: true } : {}) });
  };
  const src = join(HOME, 'src');
  for (const f of readdirSync(src).filter((x) => x.endsWith('.ts'))) {
    const text = readFileSync(join(src, f), 'utf8');
    for (const m of text.matchAll(/\.(\w+V\d+)\(/g)) { const o = ops.get(m[1]); if (o) add(o.method, [o.path], o); }
    for (const m of text.matchAll(/'(GET|POST|PUT|PATCH|DELETE)', '(\/(?!deployments\b)[a-z][^'?]*)'/g)) add(m[1], [m[2]]);
    const named = (method, name) => { const p = rules.endpoints[name]; if (p) add(method, p, { about: name.replace(/_/g, ' '), experimental: !!rules.endpoint_headers[name]?.['X-SailPoint-Experimental'] }); };
    for (const m of text.matchAll(/(?:getNamed|listNamed)(?:<[^()]*>)?\([^,()]+, (?:'[^']*'|`[^`]*`|"[^"]*"), '(\w+)'/g)) named('GET', m[1]);
    for (const m of text.matchAll(/callNamed(?:<[^()]*>)?\([^,()]+, (?:'[^']*'|`[^`]*`|"[^"]*"), '(\w+)', '(\w+)'/g)) named(m[1], m[2]);
  }
  // Names the code puts together while it runs (settings of a tenant, details of a source): listed as read, which every one of them is.
  for (const [name, p] of Object.entries(rules.endpoints)) if (Array.isArray(p) && ![...calls.values()].some((c) => same(c.path) === same(p[0]))) {
    add('GET', p, { about: name.replace(/_/g, ' '), experimental: !!rules.endpoint_headers[name]?.['X-SailPoint-Experimental'] });
  }
  return [...calls.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

const at = process.argv.indexOf('--against');
if (at > 0) {
  const list = JSON.parse(readFileSync(FILE, 'utf8')).calls, now = [...published(process.argv[at + 1]).values()], said = [];
  for (const c of list) {
    const o = now.find((x) => x.method === c.method && same(x.path) === same(c.path)), name = `\`${c.method} ${c.path}\`${c.about ? ` (${c.about})` : ''}`;
    if (!o) { if (!c.unpublished) said.push(`${name} is no longer among the APIs SailPoint publishes.`); continue; }
    if (o.deprecated && !c.deprecated) said.push(`${name} is marked as deprecated now.`);
    if (!!o.experimental !== !!c.experimental) said.push(`${name} is ${o.experimental ? 'marked as experimental now' : 'no longer experimental'}.`);
  }
  console.log(said.length ? said.map((x) => `- ${x}`).join('\n') : 'Nothing changed.');
  process.exit(said.length ? 1 : 0);
}

const ops = published(join(HOME, 'node_modules', 'sailpoint-api-client'));
const calls = used(ops).map((c) => ([...ops.values()].some((o) => o.method === c.method && same(o.path) === same(c.path)) ? c : { ...c, unpublished: true }));
const text = `${JSON.stringify({ about: 'The SailPoint APIs the app calls, made by scripts/sailpoint-apis.mjs from its code. older: tried when a tenant does not have the first one yet. experimental: SailPoint may change it at any time. unpublished: not in the client SailPoint publishes.', calls }, null, 1)}\n`;
if (process.argv.includes('--check')) {
  const is = existsSync(FILE) ? readFileSync(FILE, 'utf8') : '';
  if (is === text) { console.log(`${calls.length} calls, up to date.`); process.exit(0); }
  console.error('rules/sailpoint-apis.json is out of date. Run: node scripts/sailpoint-apis.mjs');
  process.exit(1);
}
writeFileSync(FILE, text);
console.log(`${calls.length} calls, ${calls.filter((c) => c.experimental).length} of them experimental, ${calls.filter((c) => c.unpublished).length} not in the published client.`);
