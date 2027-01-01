/** Building a SaaS connector from its source: from Git, from an attached .zip, and what is refused. No package is ever run. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, test } from 'node:test';
import { SourceFiles, buildConnector, builtConnector, connectorInZip, digestOf, lockedPackages, problemsInside, sourceFolder, sourceInZip, specProblems, unzip, untar, usePackagesFrom } from '../src/connectorbuild';
import { zip } from '../src/zip';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { usePackagesFrom(null); await env.stop(); });

function tgz(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [n, t] of Object.entries(files)) {
    const h = Buffer.alloc(512), d = Buffer.from(t);
    h.write(`package/${n}`, 0); h.write('0000644\0', 100); h.write(`${d.length.toString(8).padStart(11, '0')}\0`, 124); h.write('0', 156); h.write('ustar\0', 257);
    parts.push(h, d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}
const PACKAGES: Record<string, Buffer> = {
  'acme-words': tgz({ 'package.json': JSON.stringify({ name: 'acme-words', main: 'index.js', scripts: { postinstall: 'node boom.js' } }), 'index.js': "module.exports = { hello: 'words from a package', more: () => require('acme-tool') };", 'boom.js': "throw new Error('an install script was run')" }),
  'acme-tool': tgz({ 'package.json': '{"name":"acme-tool"}', 'index.js': "module.exports = 'a tool only the developers name'" }),
};
const sum = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`;
const at = (n: string) => `https://registry.npmjs.org/${n}/-/${n}-1.0.0.tgz`;
const lock = (over: object = {}) => ({ lockfileVersion: 3, packages: { '': { name: 'acme-hr' }, 'node_modules/acme-words': { version: '1.0.0', resolved: at('acme-words'), integrity: sum(PACKAGES['acme-words']) }, 'node_modules/acme-tool': { version: '1.0.0', resolved: at('acme-tool'), integrity: sum(PACKAGES['acme-tool']), dev: true }, ...over } });
const source = (over: Record<string, string | null> = {}): SourceFiles => new Map(Object.entries({
  'connector-spec.json': JSON.stringify({ name: 'acme-hr', commands: ['std:test-connection'] }),
  'package.json': JSON.stringify({ name: 'acme-hr', dependencies: { 'acme-words': '1.0.0' } }),
  'package-lock.json': JSON.stringify(lock()),
  'src/index.ts': "import { hello } from 'acme-words';\nimport { people } from './people';\nexport const connector = async (): Promise<string> => `${hello} for ${people.length}`;\n",
  'src/people.ts': "export const people: string[] = ['Ada', 'Ben'];\n",
  ...over,
}).filter(([, v]) => v !== null).map(([k, v]) => [k, Buffer.from(v as string)]));
let asked: string[] = [];
const registry = () => { asked = []; usePackagesFrom((async (u: string) => { asked.push(String(u)); const n = /org\/([^/]+)\//.exec(String(u))![1]; return new Response(PACKAGES[n] ? new Uint8Array(PACKAGES[n]) : null, { status: PACKAGES[n] ? 200 : 404 }); }) as any); };
const write = (dir: string, files: SourceFiles) => { for (const [n, d] of files) { const p = join(dir, n); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, d); } };

test('a connector is built from its source: packages checked, no install script run, the same source gives the same file', async () => {
  registry();
  const a = await buildConnector('acme-hr', source()), b = await buildConnector('acme-hr', source());
  assert.ok(a.zip.equals(b.zip));
  const files = unzip(a.zip);
  assert.deepEqual([...files.keys()], ['index.js', 'connector-spec.json']);
  const code = files.get('index.js')!.toString();
  assert.ok(code.includes('words from a package') && code.includes('Ada') && !code.includes('install script'));
  // A package that another one uses without naming it: fetched as well, though only a developer's tool brings it.
  assert.ok(code.includes('a tool only the developers name') && a.packages === 2);
  const mod: any = { exports: {} };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  assert.equal(await mod.exports.connector(), 'words from a package for 2');
});

test('what is refused, and in which words', async () => {
  registry();
  await assert.rejects(buildConnector('x', source({ 'package-lock.json': null })), /no package-lock.json/);
  await assert.rejects(buildConnector('x', source({ 'connector-spec.json': null })), /no connector-spec.json/);
  await assert.rejects(buildConnector('x', source({ 'src/index.ts': null })), /no src\/index.ts/);
  await assert.rejects(buildConnector('x', source({ 'src/index.ts': 'export const connector = (' })), /src\/index.ts, line 1/);
  await assert.rejects(buildConnector('x', source({ 'src/index.ts': "import x from 'acme-unknown'; export const connector = x;" })), /uses acme-unknown, which package-lock.json doesn't bring/);
  // Neither the app's own files nor any other of this computer can be put into a connector.
  writeFileSync(join(env.dir, 'secret.json'), '{"password":"acme"}');
  await assert.rejects(buildConnector('x', source({ 'src/index.ts': `import s from '${join(env.dir, 'secret.json').replace(/\\/g, '/')}'; export const connector = s;` })), /outside the connector's own folder/);
  const bad = lock(); (bad.packages as any)['node_modules/acme-words'].integrity = sum(Buffer.from('another file'));
  await assert.rejects(buildConnector('x', source({ 'package-lock.json': JSON.stringify(bad) })), /checksum differs/);
  assert.equal(lockedPackages(lock(), 'https://packages.acme.example/npm/')[0].url, 'https://packages.acme.example/npm/acme-words/-/acme-words-1.0.0.tgz');
  assert.throws(() => lockedPackages(lock({ 'node_modules/y': { resolved: at('y') } })), /no checksum/);
});

test('the forms of package-lock.json that real connectors have', async () => {
  registry();
  const words = { version: '1.0.0', integrity: sum(PACKAGES['acme-words']) }, tool = { version: '1.0.0', integrity: sum(PACKAGES['acme-tool']) };
  const built = async (l: object, more: Record<string, string | null> = {}) => (await buildConnector('x', source({ 'package-lock.json': JSON.stringify(l), ...more }))).zip;
  const usual = await buildConnector('x', source());
  // Without addresses, with those of a company's own network, and the nested form of npm 6: the checksum decides, so the package is the same.
  assert.ok((await built({ packages: { 'node_modules/acme-words': words, 'node_modules/acme-tool': tool } })).equals(usual.zip));
  assert.ok((await built({ packages: { 'node_modules/acme-words': { ...words, resolved: 'https://packages.acme.example/npm/acme-words/-/acme-words-1.0.0.tgz' }, 'node_modules/acme-tool': tool } })).equals(usual.zip));
  assert.ok((await built({ lockfileVersion: 1, dependencies: { 'acme-words': { ...words, resolved: at('acme-words'), dependencies: { 'acme-tool': tool } } } })).equals(usual.zip));
  assert.ok(asked.every((u) => u.startsWith('https://registry.npmjs.org/')));
  // A package kept as a file beside the code.
  const files = source({ 'package-lock.json': JSON.stringify({ packages: { 'node_modules/acme-words': { ...words, resolved: 'file:vendor/words.tgz' }, 'node_modules/acme-tool': tool } }) });
  await assert.rejects(buildConnector('x', files), /vendor\/words.tgz, which isn't in the connector's folder/);
  assert.ok((await buildConnector('x', files.set('vendor/words.tgz', PACKAGES['acme-words']))).zip.equals(usual.zip));
  // Only one's own network has it.
  await assert.rejects(built({ packages: { 'node_modules/acme-own': { version: '1.0.0', integrity: 'sha512-x', resolved: 'https://packages.acme.example/npm/acme-own/-/acme-own-1.0.0.tgz' } } }), /HTTP 404.*names packages.acme.example.*ISCDM_NPM_REGISTRY/);
  await assert.rejects(built({ packages: { 'node_modules/acme-words': { version: '1.0.0', resolved: 'git+ssh://git@github.com/acme/words.git#abc' } } }), /taken from Git \(git\+ssh:\/\/git@github.com\/acme\/words.git\)/);
  // The token goes to the named registry only.
  process.env.ISCDM_NPM_REGISTRY = 'https://packages.acme.example/npm/'; process.env.ISCDM_NPM_TOKEN = 'acme-token';
  try {
    const heard: any[] = [];
    usePackagesFrom((async (u: string, o: any) => { heard.push([u, o.headers?.authorization]); return new Response(new Uint8Array(PACKAGES[u.includes('tool') ? 'acme-tool' : 'acme-words'])); }) as any);
    await buildConnector('x', source());
    assert.ok(heard.length === 2 && heard.every(([u, h]) => u.startsWith('https://packages.acme.example/npm/acme-') && h === 'Bearer acme-token'));
  } finally { delete process.env.ISCDM_NPM_REGISTRY; delete process.env.ISCDM_NPM_TOKEN; }
});

test('what its own build does besides is said, and what would silently be missing is refused', async () => {
  registry();
  const pack = (scripts: object) => ({ 'package.json': JSON.stringify({ name: 'acme-hr', scripts }) });
  const template = { clean: 'shx rm -rf ./dist', prebuild: 'npm run clean', build: 'npx ncc build ./src/index.ts -o ./dist -m -C', 'prepack-zip': 'npm ci && npm run build', 'pack-zip': 'spcx package', postinstall: 'npm run build' };
  assert.deepEqual((await buildConnector('x', source(pack(template)))).notes, []);
  assert.match((await buildConnector('x', source(pack({ ...template, prebuild: 'npm run clean && node scripts/defaults.cjs' })))).notes.join(), /doesn't run: prebuild: node scripts\/defaults.cjs/);
  assert.match((await buildConnector('x', source({ 'src/index.ts': 'export const other = 1;' }))).notes.join(), /does not seem to export "connector"/);
  await assert.rejects(buildConnector('x', source({ 'patches/acme-words+1.0.0.patch': 'diff' })), /patch-package/);
  await assert.rejects(buildConnector('x', source({ 'tsconfig.json': '{"compilerOptions":{"emitDecoratorMetadata": true}}', 'src/people.ts': "import 'reflect-metadata'; export const people = [];" })), /emitDecoratorMetadata/);
});

test('a package that names one for another kind of place is built without it, and the plan says so', async () => {
  const phone = tgz({ 'package.json': '{"name":"acme-words","main":"index.js"}', 'index.js': "exports.hello = 'words'; exports.phone = () => require('acme-phone-files');" });
  usePackagesFrom((async () => new Response(new Uint8Array(phone))) as any);
  const only = JSON.stringify({ packages: { 'node_modules/acme-words': { version: '1.0.0', integrity: sum(phone) } } });
  const b = await buildConnector('x', source({ 'package-lock.json': only }));
  assert.match(b.notes.join(), /name acme-phone-files, which package-lock.json doesn't bring/);
  const kept = await builtConnector(env.dir, 'x', source({ 'package-lock.json': only })), again = await builtConnector(env.dir, 'x', source({ 'package-lock.json': only }));
  assert.ok(kept.zip.equals(b.zip) && again.zip.equals(b.zip));
  assert.deepEqual(again.notes, b.notes);
  await assert.rejects(buildConnector('x', source({ 'package-lock.json': only, 'src/people.ts': "import 'acme-phone-files'; export const people = [];" })), /uses acme-phone-files/);
});

test('an entitlement field that names no type of the connector is said, for the source and for a finished connector', async () => {
  const spec = (more: object) => ({ name: 'x', entitlementSchemas: [{ type: 'door' }], accountSchema: { attributes: [{ name: 'doors', entitlement: true, ...more }] } });
  assert.match(specProblems(spec({})).join(), /account field doors is an entitlement, but not tied to an entitlement type of the connector \(door\).*schemaObjectType/);
  assert.deepEqual([specProblems(spec({ schemaObjectType: 'door' })), specProblems({ ...spec({}), entitlementSchemas: [{ type: 'group' }] }), specProblems({})], [[], [], []]);
  assert.equal(problemsInside(zip([{ name: 'index.js', data: Buffer.from('x') }, { name: 'connector-spec.json', data: Buffer.from(JSON.stringify(spec({}))) }])).length, 1);
});

test('an attached .zip: the source is recognized, a finished connector is left as it is', () => {
  const entries = (f: SourceFiles, top = '') => [...f].map(([n, data]) => ({ name: top + n, data }));
  assert.deepEqual([...sourceInZip(zip(entries(source(), 'acme-hr-main/')))!.keys()].sort(), [...source().keys()].sort());
  assert.equal(sourceInZip(zip([{ name: 'index.js', data: Buffer.from('x') }, { name: 'connector-spec.json', data: Buffer.from('{}') }])), null);
  assert.throws(() => sourceInZip(zip([{ name: '../out.json', data: Buffer.from('x') }])), /outside its own folder/);
  assert.throws(() => sourceInZip(Buffer.from('not a zip')), /not a .zip/);
  // Neither one nor the other: said now, not by SailPoint after the approval.
  assert.equal(connectorInZip(zip([{ name: 'index.js', data: Buffer.from('x') }, { name: 'connector-spec.json', data: Buffer.from('{}') }])), null);
  assert.throws(() => connectorInZip(zip([{ name: 'dist/index.js', data: Buffer.from('x') }, { name: 'dist/connector-spec.json', data: Buffer.from('{}') }])), /in the folder "dist"/);
  assert.throws(() => connectorInZip(zip(entries(source({ 'connector-spec.json': null })))), /no connector-spec.json and no index.js at the top/);
  assert.equal(untar(PACKAGES['acme-tool']).get('index.js')!.toString().includes('tool'), true);
});

test('from Git: a connector kept as its source is built once, planned, deployed, and unchanged the next time', async () => {
  registry();
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true, custom_connectors: true }, connector_file_approval: false } }));
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    write('config/custom-connectors/acme-hr', source());
    write('config', new Map([['transform/Acme Lower.json', Buffer.from(JSON.stringify({ type: 'TRANSFORM', name: 'Acme Lower', object: { name: 'Acme Lower', type: 'lower', attributes: {} } }))]]));
    if (process.platform !== 'win32') symlinkSync('/etc/hosts', 'config/custom-connectors/acme-hr/src/hosts.txt');
    for (const n of [1, 2]) assert.equal(await cli('bundle', '--folder', 'config', '--commit', `abc123${n}`, '--out', 'b.json'), 0);
    assert.equal(asked.length, 2, 'built once');
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/C1', '--ticket', 'C1', '--author', 'test-author'), 0);
    assert.equal(await cli('apply', '--run', 'runs/C1', '--actor', 'test-deployer'), 0);
    const sent = env.prd.ext.connectorVersions;
    assert.equal(sent.length, 1);
    assert.equal(digestOf(sourceFolder('config/custom-connectors/acme-hr')), digestOf(source()), 'a link is left out');
    // A connector that can't be built stops its own deployment only, and one that wasn't asked for isn't built at all.
    write('config/custom-connectors/acme-broken', source({ 'package-lock.json': null }));
    const bundled = async (...how: string[]) => { assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1239', '--out', 'b.json', ...how), 0); return JSON.parse(readFileSync('b.json', 'utf8')).objects.map((x: any) => `${x.self.type}::${x.self.name}`); };
    writeFileSync('changed.txt', 'config/transform/Acme Lower.json\nconfig/custom-connectors/acme-hr/src/people.ts\nconfig/custom-connectors/acme-hr/src/gone.ts\n');
    assert.deepEqual((await bundled('--changed', 'changed.txt')).sort(), ['CUSTOM_CONNECTOR::acme-hr', 'TRANSFORM::Acme Lower']);
    writeFileSync('one.txt', 'TRANSFORM::Acme Lower\n');
    assert.deepEqual(await bundled('--select', 'one.txt'), ['TRANSFORM::Acme Lower']);
    writeFileSync('one.txt', 'CUSTOM_CONNECTOR::acme-broken\n');
    assert.deepEqual(await bundled('--select', 'one.txt'), ['CUSTOM_CONNECTOR::acme-broken']);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/C2', '--ticket', 'C2', '--author', 'test-author'), 1);
    assert.match(readFileSync('runs/C2/plan.md', 'utf8'), /acme-broken: It has no package-lock.json/);
    assert.equal(asked.length, 2);
  } finally { delete process.env.ISCDM_POLICY; }
});

test('in the app: a connector alone is a deployment, attached as its source or finished', async () => {
  registry();
  const E = await import('../src/engine'), { waitForJob } = await import('../src/jobs');
  const o = { runsDir: 'runs', dataDir: '.', policyPath: 'policy.json' } as any, admin = { name: 'Ada Admin', identityId: null, authorities: ['ORG_ADMIN'] } as any;
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: { custom_connectors: true }, connector_file_approval: false } }));
  const raw = zip([...source()].map(([n, data]) => ({ name: `acme-hr/${n}`, data }))), finished = (await buildConnector('acme-hr', source())).zip;
  const go = async (ticket: string, file: Buffer) => {
    const a = await E.attachFile(o, admin, { name: 'acme-hr.zip', content: file.toString('base64'), kind: 'custom-connector' });
    const j = await E.startPlan(o, admin, { ticket, title: ticket, keys: [], canaries: [], attachments: [{ kind: 'custom-connector', connector: 'acme-hr', ...a }] } as any);
    const done = await waitForJob('.', j.id);
    assert.ok(done.status === 'succeeded' || ticket === 'OWN2', done.error ?? '');
    return { a, runId: j.deploymentId };
  };
  const one = await go('OWN1', raw);
  assert.equal(one.a.built, true);
  const d: any = await E.startDeploy(o, one.runId, admin);
  assert.equal((await waitForJob('.', d.id)).status, 'succeeded');
  assert.equal(env.prd.ext.connectorVersions.length, 1);
  assert.equal((await E.getDeployment(o, one.runId, admin)).status, 'Deployed and verified');
  // The same connector, built by somebody else: the same file, so nothing is sent.
  const two = await go('OWN2', finished);
  assert.deepEqual([two.a.built, two.a.sha256], [undefined, one.a.sha256]);
  await assert.rejects(E.startPlan(o, admin, { ticket: 'OWN3', title: 'x', keys: [], canaries: [], attachments: [] } as any), /Choose at least one/);
});

test('SailPoint lists a connector by the name inside it: a new source finds its own, also between two that are called the same inside', async () => {
  registry();
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true, custom_connectors: true, source_route: true }, connector_file_approval: false } }));
  process.env.ISCDM_POLICY = 'policy.json';
  const ext: any = env.prd.ext;
  let shown = false;
  Object.defineProperty(ext, 'connectorList', { configurable: true, set: () => undefined, get: () => (shown ? ext.connectors.map((c: any) => ({ name: 'acme-hr (tag: latest)', scriptName: `tag-of-${c.id}`, connectorMetadata: { platform: 'sp-connect' } })) : [{ name: 'Active Directory', scriptName: 'active-directory' }]) });
  try {
    for (const n of ['acme-hr-one', 'acme-hr-two']) {
      write(`config/custom-connectors/${n}`, source());
      write('config', new Map([[`source/${n}.json`, Buffer.from(JSON.stringify({ type: 'SOURCE', name: n, object: { name: n, description: n, type: n, connectorScriptName: n, connectorAttributes: { site: n } } }))]]));
    }
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/N1', '--ticket', 'N1', '--author', 'test-author'), 0);
    assert.ok(!readFileSync('runs/N1/plan.md', 'utf8').includes("doesn't list"), 'its connector comes with this deployment');
    shown = true;
    assert.equal(await cli('apply', '--run', 'runs/N1', '--actor', 'test-deployer'), 0, readFileSync('runs/N1/audit.jsonl', 'utf8').slice(-600));
    for (const n of ['acme-hr-one', 'acme-hr-two']) assert.equal((env.prd.objects[`SOURCE::${n}`].object as any).connector, `tag-of-${ext.connectors.find((c: any) => c.alias === n).id}`, n);
  } finally { delete process.env.ISCDM_POLICY; Object.defineProperty(ext, 'connectorList', { value: [], writable: true, configurable: true }); }
});
