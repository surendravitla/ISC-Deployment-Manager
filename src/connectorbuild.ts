/**
 * Builds a custom SaaS connector from its source folder, the way SailPoint's own template does, without running anything of it:
 * the packages its package-lock.json names are fetched, checked against the checksums in that file and unpacked (no install
 * script is started), and the app's own bundler puts the code into one index.js. The result is the .zip SailPoint takes.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { IscError } from './client';
import { makeDir, writeAtomic } from './shared';
import { web } from './web';
import { zip } from './zip';

export const SPEC = 'connector-spec.json';
const NPM = 'registry.npmjs.org';
const LEFT_OUT = new Set(['node_modules', 'dist', '.git', 'coverage']);
/** Pictures, films and papers of its documentation: no part of the code, and often larger than all of it. */
const MEDIA = /\.(png|jpe?g|gif|webp|svg|ico|mp4|mov|webm|m4a|mp3|wav|pdf|pptx?|docx?|xlsx?|zip)$/i;
const MAX_SOURCE = 50 * 1024 * 1024, MAX_PACKAGES = 3000, MAX_UNPACKED = 500 * 1024 * 1024;

export type SourceFiles = Map<string, Buffer>;
/** notes: what its own build does and this one doesn't, for the plan. */
export interface Built { name: string; zip: Buffer; packages: number; notes: string[] }

/** Whether a folder holds the source of a connector and not its finished .zip. */
export const isConnectorSource = (dir: string): boolean => existsSync(join(dir, SPEC)) && existsSync(join(dir, 'package.json'));

export function sourceFolder(dir: string): SourceFiles {
  const out: SourceFiles = new Map();
  let bytes = 0;
  const walk = (at: string): void => {
    for (const n of readdirSync(at).sort()) {
      if (LEFT_OUT.has(n)) continue;
      const p = join(at, n), st = lstatSync(p), rel = relative(dir, p).split(sep).join('/');
      if (st.isDirectory()) { walk(p); continue; }
      // A link could point anywhere on this computer: it is left out, and the build says so when the code needs it.
      if (!st.isFile() || (MEDIA.test(n) && !rel.startsWith('src/'))) continue;
      bytes += st.size;
      if (bytes > MAX_SOURCE) throw new IscError('The source of the connector is over 50 MB. Leave out what it does not need.');
      out.set(rel, readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

/** The files of a .zip, by name. */
export function unzip(b: Buffer, limit = MAX_SOURCE): SourceFiles {
  const broken = () => new IscError('That is not a .zip file, or it is damaged.');
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  const out: SourceFiles = new Map();
  let at = b.readUInt32LE(end + 16), bytes = 0;
  try {
    for (let n = b.readUInt16LE(end + 10); n > 0; n--) {
      if (b.readUInt32LE(at) !== 0x02014b50) throw broken();
      const method = b.readUInt16LE(at + 10), packed = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24);
      const nameLength = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42);
      const name = b.subarray(at + 46, at + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
      at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
      if (name.endsWith('/') || name.split('/').some((x) => LEFT_OUT.has(x) && x !== 'dist')) continue;
      if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) throw new IscError(`The .zip holds a file outside its own folder: ${name}.`);
      bytes += size;
      if (bytes > limit) throw new IscError('The files in the .zip are too large together.');
      const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), raw = b.subarray(from, from + packed);
      if (method !== 0 && method !== 8) throw broken();
      out.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }));
    }
  } catch (e) { throw e instanceof IscError ? e : broken(); }
  return out;
}

/** The source of a connector inside an attached .zip, with the one folder around it taken off; null for a finished connector. */
export function sourceInZip(b: Buffer): SourceFiles | null {
  const files = unzip(b, 200 * 1024 * 1024);
  const spec = [...files.keys()].filter((n) => n === SPEC || n.endsWith(`/${SPEC}`)).sort((x, y) => x.length - y.length)[0];
  if (!spec) return null;
  const root = spec.slice(0, -SPEC.length);
  if (!files.has(`${root}package.json`) || files.has(`${root}index.js`) || files.has(`${root}dist/index.js`) && !files.has(`${root}package-lock.json`)) return null;
  return new Map([...files].filter(([n]) => n.startsWith(root) && !n.slice(root.length).startsWith('dist/')).map(([n, d]) => [n.slice(root.length), d]));
}

/** What an attached .zip holds: the source to build, or a finished connector. Anything else would only fail in SailPoint, after the approval. */
export function connectorInZip(b: Buffer): SourceFiles | null {
  const source = sourceInZip(b);
  if (source) return source;
  const names = [...unzip(b, 200 * 1024 * 1024).keys()], lacks = [SPEC, 'index.js'].filter((n) => !names.includes(n));
  if (!lacks.length) return null;
  const at = names.find((n) => n.endsWith(`/${SPEC}`))?.slice(0, -SPEC.length - 1);
  throw new IscError(`This .zip is neither a finished connector nor the source of one. ${at ? `Its ${SPEC} is in the folder "${at}": a finished connector has it and index.js at the top of the .zip, not inside a folder` : `It has no ${lacks.join(' and no ')} at the top`}. For a finished connector take the .zip that "npm run pack-zip" makes. For the source, zip the folder that holds ${SPEC}, package.json, package-lock.json and src.`);
}

/** The name in the connector-spec.json of a finished connector: SailPoint lists it under this one. */
export function nameInside(b: Buffer): string {
  try { return String(JSON.parse(unzip(b, 200 * 1024 * 1024).get(SPEC)!.toString('utf8').replace(/^\uFEFF/, '')).name ?? '').slice(0, 200); } catch { return ''; }
}

export const digestOf = (files: SourceFiles): string => {
  const h = createHash('sha256').update('1\n');
  for (const [n, d] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) h.update(`${n}\n${d.length}\n`).update(d);
  return h.digest('hex');
};

interface Locked { at: string; url: string; integrity: string; dev: boolean; file?: string; was?: string }

/** npm 6 and older wrote the packages inside each other; npm 7 and later write one list. */
function oldLock(deps: any, under = ''): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [n, p] of Object.entries<any>(deps ?? {})) {
    const at = `${under}node_modules/${n}`;
    out[at] = { version: p.version, resolved: p.resolved ?? (/^(https?|git|file|github)/.test(String(p.version)) ? p.version : undefined), integrity: p.integrity, dev: p.dev, optional: p.optional, inBundle: p.bundled };
    Object.assign(out, oldLock(p.dependencies, `${at}/`));
  }
  return out;
}

/** What package-lock.json names. dev: only its developers use it, as far as the file knows. */
export function lockedPackages(lock: any, registry = process.env.ISCDM_NPM_REGISTRY ?? ''): Locked[] {
  const list: Record<string, any> | null = lock?.packages ?? (lock?.dependencies ? oldLock(lock.dependencies) : null);
  if (!list) throw new IscError('It has no package-lock.json, or an empty one. The file says which packages belong to the connector, so every build gets the same ones. Run "npm install" in the connector\'s folder and keep the file with it. Files of yarn and pnpm aren\'t read.');
  const own = registry ? new URL(registry) : null, out: Locked[] = [], folder = own?.pathname.replace(/\/+$/, '') ?? '';
  for (const [at, p] of Object.entries<any>(list)) {
    // A package made for one kind of computer holds a program, which a connector can't carry. A bundled one comes inside another.
    if (!at || p.link || p.os || p.cpu || p.inBundle || !at.startsWith('node_modules/') || at.split('/').includes('..')) continue;
    const name = String(p.name ?? at.replace(/^.*node_modules\//, '')), from = String(p.resolved ?? ''), sum = String(p.integrity ?? '');
    if (/^(git|github|ssh)|^https:\/\/(codeload\.)?github\.com\//.test(from)) { if (p.dev || p.optional) continue; throw new IscError(`${name} is taken from Git (${from.split('#')[0].slice(0, 120)}). Git gives no checksum for it. Name a version of it from npm in package.json, run "npm install" again and keep the new package-lock.json.`); }
    if (!from && !p.version) continue;
    if (!/^sha(512|384|256)-/.test(sum)) { if (p.optional || p.peer || p.dev) continue; throw new IscError(`package-lock.json gives no checksum, or only an old one, for ${name}. Delete it, run "npm install" again and keep the new file.`); }
    if (from.startsWith('file:')) { out.push({ at, url: '', file: from.slice(5).replace(/^\.\//, ''), integrity: sum, dev: !!p.dev }); continue; }
    // The checksum says whether it is the right package, so its public address is as good as the one of the network it was installed in.
    const usual = `/${name}/-/${name.split('/').pop()}-${p.version}.tgz`, url = from ? new URL(from) : new URL(`https://${NPM}${usual}`);
    if (url.hostname !== NPM && url.hostname !== own?.hostname) { url.protocol = 'https:'; url.host = NPM; url.pathname = usual; url.search = ''; }
    if (own && url.hostname === NPM) { url.protocol = own.protocol; url.host = own.host; url.pathname = folder + url.pathname; }
    out.push({ at, url: url.toString(), integrity: sum, dev: !!p.dev, ...(from && !from.includes(NPM) && new URL(from).hostname !== own?.hostname ? { was: new URL(from).hostname } : {}) });
  }
  const used = out.filter((x) => !x.dev).length;
  if (used > MAX_PACKAGES) throw new IscError(`The connector needs ${used} packages. More than ${MAX_PACKAGES} are refused.`);
  return out;
}

const checked = (b: Buffer, integrity: string): boolean => integrity.trim().split(/\s+/).some((x) => { const [kind, ...sum] = x.split('-'); return createHash(kind).update(b).digest('base64') === sum.join('-').split('?')[0]; });

/** The ordinary files of a package's .tgz, without its top folder. Links and devices are left out. */
export function untar(tgz: Buffer): SourceFiles {
  const b = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED }), out: SourceFiles = new Map();
  const text = (from: number, n: number) => { const s = b.subarray(from, from + n), z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString('utf8'); };
  let long = '';
  for (let at = 0; at + 512 <= b.length && b[at];) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8), kind = String.fromCharCode(b[at + 156] || 48), data = b.subarray(at + 512, at + 512 + size);
    const prefix = text(at + 257, 5) === 'ustar' ? text(at + 345, 155) : '', name = long || (prefix ? `${prefix}/` : '') + text(at, 100);
    at += 512 + Math.ceil(size / 512) * 512;
    if (kind === 'x') { long = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? ''; continue; }
    if (kind === 'L') { long = data.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (kind === 'g') continue;
    long = '';
    const rel = name.split('/').slice(1).join('/');
    if (kind === '0' && rel && !rel.split('/').includes('..')) out.set(rel, Buffer.from(data));
  }
  return out;
}

let download: typeof web = web;
/** Tests bring their own packages. */
export const usePackagesFrom = (f: typeof web | null): void => { download = f ?? web; };

async function fetchPackage(p: Locked, files: SourceFiles): Promise<SourceFiles> {
  if (p.file !== undefined) {
    const kept = files.get(p.file);
    if (!kept) throw new IscError(`The package ${p.at.replace(/^.*node_modules\//, '')} is the file ${p.file}, which isn't in the connector's folder.`);
    if (!checked(kept, p.integrity)) throw new IscError(`The file ${p.file} is not the one package-lock.json was written for: its checksum differs.`);
    return untar(kept);
  }
  // Sent to the registry this server's admin named, and to no other address.
  const token = process.env.ISCDM_NPM_TOKEN && process.env.ISCDM_NPM_REGISTRY && new URL(p.url).origin === new URL(process.env.ISCDM_NPM_REGISTRY).origin ? process.env.ISCDM_NPM_TOKEN : '';
  for (let n = 1; ; n++) {
    try {
      const r = await download(p.url, { redirect: 'follow', ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) });
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { final: r.status >= 400 && r.status < 500 && r.status !== 429 });
      const b = Buffer.from(await r.arrayBuffer());
      if (!checked(b, p.integrity)) throw Object.assign(new Error('the file is not the one package-lock.json was written for: its checksum differs'), { final: true });
      return untar(b);
    } catch (e) {
      if ((e as any).final || n >= 3) throw new IscError(`The package ${p.at.replace(/^.*node_modules\//, '')} can't be used: ${(e as Error).message}. Address: ${new URL(p.url).hostname}.${p.was ? ` package-lock.json names ${p.was}, which only your own network may reach: an admin of the server can name it in ISCDM_NPM_REGISTRY.` : ''}`);
      await new Promise((r) => setTimeout(r, 1000 * n));
    }
  }
}

const put = (dir: string, files: SourceFiles): void => { for (const [n, d] of files) { const at = join(dir, ...n.split('/')); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, d); } };
const json = (files: SourceFiles, name: string): any => { const b = files.get(name); if (!b) return null; try { return JSON.parse(b.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new IscError(`${name} can't be read: ${(e as Error).message}`); } };

function entryOf(files: SourceFiles): string {
  const main = String(json(files, 'package.json')?.source ?? '').replace(/^\.\//, '');
  const found = [main, 'src/index.ts', 'src/index.js', 'src/index.mjs', 'index.ts'].find((n) => n && files.has(n));
  if (!found) throw new IscError('The connector has no src/index.ts, where its code begins in SailPoint\'s template. Put it there, or name the file as "source" in package.json.');
  return found;
}

/** Steps of SailPoint's template, which this build does itself. */
const USUAL = /^((npx )?ncc build\b.*|spcx package|npm (ci|i|install)|npm run (clean|build|prebuild|pack-zip|prepack-zip)|(npx )?(rm|shx rm|rimraf|del-cli|mkdir|cp|cpy|zip|cd|tsc|eslint|prettier|jest)\b.*|)$/;

/** What the connector's own build does besides: nothing of it is run here, so the plan says it. */
function ownSteps(files: SourceFiles): string[] {
  const scripts: Record<string, unknown> = json(files, 'package.json')?.scripts ?? {}, out: string[] = [];
  const steps = ['preinstall', 'install', 'postinstall', 'prepare', 'prebuild', 'build', 'postbuild', 'prepack-zip', 'pack-zip'].flatMap((n) => String(scripts[n] ?? '').split(/&&|;|\|\|/).map((x) => [n, x.replace(/[()]/g, '').trim()]));
  const other = steps.filter(([, x]) => !USUAL.test(x) && !/patch-package/.test(x));
  if (other.length) out.push(`Its package.json has build steps of its own, which the app doesn't run: ${other.map(([n, x]) => `${n}: ${x}`).join('; ').slice(0, 400)}. If one of them writes a file of the connector, keep the written file in the source too, or attach the finished .zip instead.`);
  return out;
}

/** Entitlement fields of the accounts that name no entitlement type the connector has: SailPoint then keeps two unrelated sets, and refuses access profiles made of them. */
export function specProblems(spec: any): string[] {
  const types = (Array.isArray(spec?.entitlementSchemas) ? spec.entitlementSchemas : []).map((x: any) => String(x?.type ?? '')).filter(Boolean);
  const loose = (spec?.accountSchema?.attributes ?? []).filter((a: any) => a?.entitlement === true && !types.includes(String(a.schemaObjectType ?? 'group'))).map((a: any) => String(a.name));
  return types.length && loose.length ? [`In its ${SPEC}, the account field${loose.length === 1 ? '' : 's'} ${loose.join(', ')} ${loose.length === 1 ? 'is an entitlement' : 'are entitlements'}, but not tied to an entitlement type of the connector (${types.join(', ')}). SailPoint then keeps the entitlements of the accounts apart from those it reads on their own, and refuses access profiles that use them. Add "schemaObjectType" with the type's name to the field.`] : [];
}

/** The same for a finished connector. */
export function problemsInside(b: Buffer): string[] {
  try { return specProblems(JSON.parse(unzip(b, 200 * 1024 * 1024).get(SPEC)!.toString('utf8').replace(/^\uFEFF/, ''))); } catch { return []; }
}

const leftOut = (names: string[]): string[] => (names.length ? [`Some of its packages name ${names.join(', ')}, which package-lock.json doesn't bring. The code that uses ${names.length === 1 ? 'it' : 'them'} fails if the connector ever gets there.`] : []);

let last: Promise<unknown> = Promise.resolve();
/** The finished connector for these source files. One at a time: the bundler takes a few hundred MB, and is closed afterwards. */
export function buildConnector(name: string, files: SourceFiles, say?: (s: string) => void): Promise<Built> {
  const mine = last.then(() => build(name, files, say)).finally(async () => (await import('esbuild-wasm')).stop());
  last = mine.catch(() => undefined);
  return mine;
}

async function build(name: string, files: SourceFiles, say?: (s: string) => void): Promise<Built> {
  const spec = json(files, SPEC);
  if (!spec) throw new IscError(`There is no ${SPEC} beside its package.json.`);
  // Changes to packages that are put in after the install: without them the connector would work differently, and nobody would see it.
  if ([...files.keys()].some((n) => /^patches\/.+\.patch$/.test(n)) || /patch-package/.test(JSON.stringify(json(files, 'package.json')?.scripts ?? {}))) throw new IscError(`Connector ${name} changes its packages after installing them (patch-package), which this app can't do. Build it on a computer and attach the finished .zip.`);
  if (/"emitDecoratorMetadata"\s*:\s*true/.test(files.get('tsconfig.json')?.toString('utf8') ?? '') && [...files].some(([n, d]) => /\.ts$/.test(n) && d.includes('reflect-metadata'))) throw new IscError(`Connector ${name} needs type information at run time (emitDecoratorMetadata), which this app's build doesn't write. Build it on a computer and attach the finished .zip.`);
  const entry = entryOf(files), packages = lockedPackages(json(files, 'package-lock.json'));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'iscdm-connector-')));
  try {
    put(root, files);
    const needed = packages.filter((p) => !p.dev), spare = packages.filter((p) => p.dev);
    say?.(`Fetching the ${needed.length} packages of connector ${name}`);
    let bytes = 0;
    const fetchAll = async (list: Locked[]): Promise<void> => {
      let next = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let p = list[next++]; p; p = list[next++]) {
          const got = await fetchPackage(p, files);
          for (const d of got.values()) bytes += d.length;
          if (bytes > MAX_UNPACKED) throw new IscError('The packages of the connector are over 500 MB together.');
          put(join(root, ...p.at.split('/')), got);
        }
      }));
    };
    await fetchAll(needed);
    say?.(`Building connector ${name}`);
    let code: Buffer | string[] = [], fetched = needed.length;
    const without: string[] = [];
    // Some packages use one they don't name themselves, and it is there only because a developer's tool brings it along.
    for (let n = 0; n < 12; n++) {
      code = await bundle(root, entry, name, without);
      if (Buffer.isBuffer(code)) break;
      const missing = code, more = spare.filter((p) => missing.some((x) => p.at.endsWith(`node_modules/${x}`)) && !existsSync(join(root, ...p.at.split('/'))));
      if (!more.length) {
        // A package may name one for another kind of place, such as a phone, and never reach it. SailPoint's template leaves it out as well.
        const own = [...files].filter(([n]) => /^(?!.*node_modules).*\.[cm]?[jt]sx?$/.test(n)).map(([, d]) => d.toString('utf8')).join('\n');
        const theirs = missing.filter((x) => !without.includes(x) && !new RegExp(`['"]${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/[^'"]*)?['"]`).test(own));
        if (theirs.length < missing.length) break;
        without.push(...theirs);
        continue;
      }
      await fetchAll(more);
      fetched += more.length;
    }
    if (!Buffer.isBuffer(code)) throw new IscError(`Connector ${name} can't be built. Its code uses ${code.join(', ')}, which package-lock.json doesn't bring. Run "npm install" for ${code.length === 1 ? 'it' : 'them'} in the connector's folder and keep the new package-lock.json.`);
    // The same source always gives the same file, so an unchanged connector is recognized as unchanged.
    return { name, packages: fetched, notes: [...specProblems(spec), ...ownSteps(files), ...leftOut(without), ...(/\bconnector:\(\)=>|\.connector=/.test(code.toString('utf8')) ? [] : ['It does not seem to export "connector", which SailPoint starts. Compare its src/index.ts with SailPoint\'s template.'])], zip: zip([{ name: 'index.js', data: code }, { name: SPEC, data: Buffer.from(JSON.stringify(spec, null, 2)) }], new Date(2020, 0, 1)) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** The code as one file, or the packages that it uses and that aren't there. */
async function bundle(root: string, entry: string, name: string, without: string[]): Promise<Buffer | string[]> {
  // Loaded only here: nothing else of the app needs it.
  const esbuild = await import('esbuild-wasm');
  // It starts "node" by that name, and the Windows edition brings its own, which is on no path.
  const own = dirname(process.execPath);
  if (!(process.env.PATH ?? '').split(delimiter).includes(own)) process.env.PATH = [process.env.PATH, own].filter(Boolean).join(delimiter);
  const inside = (p: string): boolean => { const r = realpathSync(p); return r === root || r.startsWith(root + sep); };
  try {
    const r = await esbuild.build({
      absWorkingDir: root, entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', target: 'node18', minify: true, keepNames: true, write: false, logLevel: 'silent', legalComments: 'none', nodePaths: [], external: without,
      // The code can name any file to be put into the connector. Only its own files and packages are.
      plugins: [{ name: 'own-files-only', setup: (b: any) => { b.onLoad({ filter: /.*/ }, (a: { path: string }) => (inside(a.path) ? undefined : { errors: [{ text: `${a.path} is outside the connector's own folder` }] })); } }],
    } as any);
    return Buffer.from(r.outputFiles![0].contents);
  } catch (e) {
    const errors: any[] = (e as any).errors ?? [];
    const missing = errors.map((x) => /^Could not resolve "((?:@[^/"]+\/)?[^/"]+)/.exec(x.text)?.[1] ?? /[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)[\\/].* is outside the connector's own folder$/.exec(x.text)?.[1]?.replace('\\', '/'));
    if (errors.length && missing.every((x) => x && !x.startsWith('.'))) return [...new Set(missing as string[])];
    const said = errors.slice(0, 5).map((x) => `${x.location ? `${x.location.file}, line ${x.location.line}: ` : ''}${x.text}`).join('; ') || (e as Error).message;
    throw new IscError(`Connector ${name} can't be built. ${said}`);
  }
}

/** The same, kept in the app's data folder: built once for the same source. */
export async function builtConnector(dataDir: string, name: string, files: SourceFiles, say?: (s: string) => void): Promise<{ zip: Buffer; notes: string[] }> {
  const dir = join(dataDir, 'connector-builds'), at = join(dir, `${digestOf(files)}.zip`), said = at.replace(/zip$/, 'json');
  if (!existsSync(at) || !existsSync(said)) {
    const b = await buildConnector(name, files, say);
    makeDir(dir);
    writeAtomic(at, b.zip as any);
    writeAtomic(said, JSON.stringify(b.notes));
  }
  return { zip: readFileSync(at), notes: JSON.parse(readFileSync(said, 'utf8')) };
}
