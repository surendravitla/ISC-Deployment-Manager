// Objects with another name in the target: found, compared, deployed, checked, rolled back and known again after somebody renamed them.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { main } from '../src/cli';
import { getDeployment, getScan, startPlan, startScan } from '../src/engine';
import { validateExtras } from '../src/extras';
import { waitForJob } from '../src/jobs';
import { NamePair, Names, applyNames, byRule, pairsFor } from '../src/names';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

const T = ['production', 'acme-prod'];
const rule = (from: string, to: string, type = '') => ({ type, from, names: { production: to } });
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const hex = (n: number) => n.toString(16).padStart(32, '0');

test('a rule: the whole name, a pattern, a kind, and which one counts', () => {
  assert.equal(byRule(rule('*-NonProd', '*-Prod'), 'SOURCE', 'Workday-NonProd', T), 'Workday-Prod');
  assert.equal(byRule(rule('*-nonprod', '*-Prod'), 'SOURCE', 'Workday-NonProd', T), 'Workday-Prod', 'capitals do not matter');
  assert.equal(byRule(rule('DEV *', '*'), 'ROLE', 'DEV Finance', T), 'Finance');
  assert.equal(byRule(rule('*-NonProd', '*-Prod'), 'SOURCE', '-NonProd', T), null, 'something has to stand for the star');
  assert.equal(byRule(rule('*-NonProd', '*-Prod'), 'SOURCE', 'Workday-NonProd', ['qa']), null, 'no name for this tenant');
  assert.equal(byRule(rule('A $& b*', '$1 *'), 'ROLE', 'A $& bc', T), '$1 c', 'signs are signs');
  const n = new Names([rule('*-NonProd', '*-Prod'), rule('HR-NonProd', 'People', 'SOURCE'), rule('HR-NonProd', 'Staff')], [], T);
  assert.deepEqual([n.of('SOURCE', 'HR-NonProd')?.to, n.of('ROLE', 'HR-NonProd')?.to, n.of('ROLE', 'X-NonProd')?.to, n.of('ROLE', 'X'), n.of('IDENTITY', 'X-NonProd')], ['People', 'Staff', 'X-Prod', null, null]);
  assert.deepEqual([n.key('SOURCE_SCHEDULE::HR-NonProd / ACCOUNT_AGGREGATION'), n.key('SOURCE_ATTR_SYNC::HR-NonProd'), n.key('LIFECYCLE_STATE::X-NonProd / active'), n.key('ORG_CONFIG::X-NonProd')],
    ['SOURCE_SCHEDULE::People / ACCOUNT_AGGREGATION', 'SOURCE_ATTR_SYNC::People', 'LIFECYCLE_STATE::X-Prod / active', 'ORG_CONFIG::X-NonProd']);
});

test('a remembered pair: known by its id under any name, in either tenant; one that is gone is forgotten', () => {
  const pair: NamePair = { type: 'SOURCE', from: 'HR-NonProd', fromId: hex(1), to: 'HR-Prod', toId: hex(2), at: '' };
  const there = (name?: string) => new Map(name ? [[hex(2), name]] : []);
  const of = (name: string, id: string | undefined, now?: string) => new Names([rule('*-NonProd', '*-Live')], [pair], T, there(now)).of('SOURCE', name, id);
  assert.deepEqual(of('HR-NonProd', hex(1), 'HR-Prod'), { from: 'HR-NonProd', to: 'HR-Prod', why: 'pair' });
  assert.equal(of('Renamed here', hex(1), 'HR-Prod')?.to, 'HR-Prod');
  assert.equal(of('HR-NonProd', hex(1), 'Renamed there')?.to, 'Renamed there');
  assert.equal(of('HR-NonProd', undefined, 'HR-Prod')?.to, 'HR-Prod', 'a reference without an id');
  assert.equal(of('HR-NonProd', hex(9), 'HR-Prod')?.to, 'HR-Live', 'another object with the old name is another object');
  assert.equal(of('HR-NonProd', hex(1))?.to, 'HR-Live', 'deleted there: the rule says it');
});

test('everything in an object that names another one follows; code and sentences are only said', () => {
  const doc = { objects: [
    item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', connectorName: 'Mine-NonProd (tag: v1)', connectorAttributes: { buildMapRule: 'Map-NonProd', nativeRules: ['After-NonProd', 'Plain'], url: 'https://hr.acme.example' }, accountCorrelationRule: { type: 'RULE', name: 'Map-NonProd' }, managementWorkgroup: { type: 'GOVERNANCE_GROUP', id: hex(5), name: 'Team-NonProd' } }, hex(1)),
    item('TRANSFORM', 'Mail-NonProd', { name: 'Mail-NonProd', type: 'accountAttribute', attributes: { sourceName: 'HR-NonProd', attributeName: 'mail', input: { type: 'reference', attributes: { id: 'Low-NonProd' } } } }, hex(2)),
    item('IDENTITY_PROFILE', 'Staff-NonProd', { name: 'Staff-NonProd', authoritativeSource: { type: 'SOURCE', id: hex(1), name: 'HR-NonProd' }, identityAttributeConfig: { attributeTransforms: [{ identityAttributeName: 'email', transformDefinition: { type: 'rule', attributes: { name: 'Map-NonProd' } } }] } }, hex(3)),
    item('LIFECYCLE_STATE', 'Staff-NonProd / active', { name: 'active', technicalName: 'active', identityProfileRef: { type: 'IDENTITY_PROFILE', name: 'Staff-NonProd' } }, hex(4)),
    item('SOD_POLICY', 'Two-NonProd', { name: 'Two-NonProd', policyQuery: '@access(source.name:"HR-NonProd") AND @access(name:"Other")' }, hex(6)),
    item('WORKFLOW', 'Flow-NonProd', { name: 'Flow-NonProd', definition: { steps: { Compare: { type: 'choice', choiceList: [{ comparator: 'StringEquals', variableA: '$.x', variableB: 'HR-NonProd' }] }, Mail: { attributes: { body: 'A new account on HR-NonProd was made.' } } } } }, hex(7)),
    item('CONNECTOR_RULE', 'Map-NonProd', { name: 'Map-NonProd', sourceCode: { script: 'return lookup("HR-NonProd");' } }, hex(8)),
    item('SOURCE_SCHEDULE', 'HR-NonProd / ACCOUNT_AGGREGATION', { name: 'HR-NonProd / ACCOUNT_AGGREGATION', source: { type: 'SOURCE', name: 'HR-NonProd' } }),
    item('NOTIFICATION_TEMPLATE', 'x (EMAIL, en)', { name: 'x-NonProd' }),
  ] } as any;
  const before = JSON.stringify(doc), r = applyNames(doc, new Names([rule('*-NonProd', '*-Prod')], [], T)), text = JSON.stringify(r.bundle), of = (k: string) => r.bundle.objects.find((x) => `${x.self!.type}::${x.self!.name}` === k)?.object as any;
  assert.equal(JSON.stringify(doc), before, 'the objects that came in stay as they were');
  assert.deepEqual(r.bundle.objects.map((x) => x.self!.name), ['HR-Prod', 'Mail-Prod', 'Staff-Prod', 'Staff-Prod / active', 'Two-Prod', 'Flow-Prod', 'Map-Prod', 'HR-Prod / ACCOUNT_AGGREGATION', 'x (EMAIL, en)']);
  const s = of('SOURCE::HR-Prod');
  assert.deepEqual([s.name, s.connectorName, s.connectorAttributes.buildMapRule, s.connectorAttributes.nativeRules, s.accountCorrelationRule.name, s.managementWorkgroup.name], ['HR-Prod', 'Mine-Prod (tag: v1)', 'Map-Prod', ['After-Prod', 'Plain'], 'Map-Prod', 'Team-Prod']);
  assert.deepEqual([of('TRANSFORM::Mail-Prod').attributes.sourceName, of('TRANSFORM::Mail-Prod').attributes.input.attributes.id], ['HR-Prod', 'Low-Prod']);
  assert.equal(of('IDENTITY_PROFILE::Staff-Prod').identityAttributeConfig.attributeTransforms[0].transformDefinition.attributes.name, 'Map-Prod');
  assert.deepEqual([of('LIFECYCLE_STATE::Staff-Prod / active').name, of('LIFECYCLE_STATE::Staff-Prod / active').identityProfileRef.name], ['active', 'Staff-Prod']);
  assert.equal(of('SOD_POLICY::Two-Prod').policyQuery, '@access(source.name:"HR-Prod") AND @access(name:"Other")');
  assert.equal(of('WORKFLOW::Flow-Prod').definition.steps.Compare.choiceList[0].variableB, 'HR-Prod');
  assert.equal(of('NOTIFICATION_TEMPLATE::x (EMAIL, en)').name, 'x-NonProd');
  assert.deepEqual(r.left.map((x) => [x.key, x.name]), [['WORKFLOW::Flow-Prod', 'HR-NonProd'], ['CONNECTOR_RULE::Map-Prod', 'HR-NonProd']]);
  assert.equal((text.match(/-NonProd/g) ?? []).length - (text.match(/"was":"[^"]*-NonProd/g) ?? []).length, 3, 'the sentence, the code and the template');
});

test('settings: what can not work is refused, each with its reason', () => {
  const say = (list: object[]) => validateExtras({ object_names: list }).problems;
  assert.deepEqual(say([rule('*-NonProd', '*-Prod'), rule('HR', 'People', 'SOURCE')]), []);
  for (const [bad, why] of [[rule('*', '*-Prod'), /stands for every object/], [rule('*a*', '*'), /one \* at most/], [rule('*-NonProd', 'Prod'), /needs a \* too/], [rule('HR', '*-Prod'), /has none/], [rule('', 'x'), /enter the name/], [rule('x', 'y', 'ORG_CONFIG'), /no name of their own/]] as [object, RegExp][]) assert.match(say([bad]).join(), why);
  assert.match(say([rule('HR', 'a'), rule('hr', 'b')]).join(), /listed twice/);
});

// --------------------------------------------------------------------------------- between two tenants
let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { delete process.env.ISCDM_POLICY; await env.stop(); });
const policy = (names: object[], more: object = {}) => { writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, import_preview: false }, extras: { features: { object_names: true, applications: true, password_policies: true, source_details: true }, object_names: names, ...more } })); process.env.ISCDM_POLICY = 'policy.json'; };
const ALL = [{ type: '', from: '*-NonProd', names: { target: '*-Prod' } }];
const said: string[] = [], say = (s: string) => void said.push(s);
const ok = async (...argv: string[]) => { said.length = 0; assert.equal(await main(argv, say, say), 0, said.join('\n').slice(-3000)); };
const plan = async (id: string, keys: string[]) => {
  writeFileSync('select.txt', `${keys.join('\n')}\n`);
  await ok('export', '--out', 'b.json', '--select', 'select.txt');
  said.length = 0;
  const rc = await main(['plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'a'], say, say);
  return { rc, ...json(`runs/${id}/plan.json`) };
};
const ship = async (id: string, keys: string[]) => {
  const p = await plan(id, keys);
  assert.equal(p.rc, 0, JSON.stringify(p.blockers) + said.join('\n').slice(-2000));
  await ok('approve', '--run', `runs/${id}`, '--approver', 'b');
  await ok('apply', '--run', `runs/${id}`, '--actor', 'd');
  await ok('verify', '--run', `runs/${id}`, '--actor', 'd');
  return p;
};
const prd = (k: string) => env.prd.objects[k]?.object as any;
const owner = { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Acme User 1' };

/** One of every kind that has a name, each naming the others. */
function build(): string[] {
  const s = env.sbx, ref = (type: string, name: string) => ({ type, id: s.objects[`${type}::${name}`].self!.id, name });
  s.add(item('CONNECTOR_RULE', 'Map-NonProd', { name: 'Map-NonProd', type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: 'return 1;' } }));
  s.add(item('GOVERNANCE_GROUP', 'Team-NonProd', { name: 'Team-NonProd', description: 'Team', owner }));
  s.add(item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', owner, connectorAttributes: { buildMapRule: 'Map-NonProd' } }));
  s.add(item('TRANSFORM', 'Mail-NonProd', { name: 'Mail-NonProd', type: 'accountAttribute', attributes: { sourceName: 'HR-NonProd', attributeName: 'mail' } }));
  s.add(item('IDENTITY_PROFILE', 'Staff-NonProd', { name: 'Staff-NonProd', priority: 20, authoritativeSource: ref('SOURCE', 'HR-NonProd'), identityAttributeConfig: { enabled: true, attributeTransforms: [{ identityAttributeName: 'email', transformDefinition: { type: 'reference', attributes: { id: 'Mail-NonProd' } } }] } }));
  s.add(item('ACCESS_PROFILE', 'Read-NonProd', { name: 'Read-NonProd', description: 'Read', enabled: false, requestable: true, entitlements: [], owner, source: ref('SOURCE', 'HR-NonProd') }));
  s.add(item('ROLE', 'Viewer-NonProd', { name: 'Viewer-NonProd', description: 'Viewer', enabled: true, requestable: false, owner, accessProfiles: [ref('ACCESS_PROFILE', 'Read-NonProd')], entitlements: [] }));
  s.add(item('APPLICATION', 'Shop-NonProd', { name: 'Shop-NonProd', description: 'Shop', enabled: true, provisionRequestEnabled: true, appCenterEnabled: true, matchAllAccounts: false, owner, accountSource: ref('SOURCE', 'HR-NonProd'), accessProfiles: [ref('ACCESS_PROFILE', 'Read-NonProd')] }));
  s.add(item('FORM_DEFINITION', 'Ask-NonProd', { name: 'Ask-NonProd', description: 'Ask', owner, formElements: [], formInput: [], formConditions: [] }));
  s.add(item('WORKFLOW', 'Flow-NonProd', { name: 'Flow-NonProd', description: 'Flow', owner, enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'Form', steps: { Form: { actionId: 'sp:forms', type: 'action', attributes: { formDefinitionId: s.objects['FORM_DEFINITION::Ask-NonProd'].self!.id }, nextStep: 'End' }, End: { type: 'success' } } } }));
  s.add(item('PASSWORD_POLICY', 'Strong-NonProd', { name: 'Strong-NonProd', minLength: 14 }));
  return ['CONNECTOR_RULE::Map-NonProd', 'GOVERNANCE_GROUP::Team-NonProd', 'SOURCE::HR-NonProd', 'TRANSFORM::Mail-NonProd', 'IDENTITY_PROFILE::Staff-NonProd', 'ACCESS_PROFILE::Read-NonProd', 'ROLE::Viewer-NonProd', 'APPLICATION::Shop-NonProd', 'FORM_DEFINITION::Ask-NonProd', 'WORKFLOW::Flow-NonProd', 'PASSWORD_POLICY::Strong-NonProd'];
}
const live = (k: string) => k.replace('-NonProd', '-Prod');

test('one of every kind is created under its name in production, each link to the right object; the same again has nothing to do; a rollback takes them away', async () => {
  const keys = build();
  policy(ALL);
  const p = await ship('N1', keys);
  assert.deepEqual([...p.adds].sort(), keys.map(live).sort());
  assert.deepEqual(p.renamed.map((x: any) => x.why).filter((x: string) => x !== 'rule'), []);
  assert.deepEqual(Object.keys(env.prd.objects).filter((k) => /NonProd/.test(k)), []);
  const id = (k: string) => env.prd.objects[k].self!.id;
  assert.equal(prd('SOURCE::HR-Prod').connectorAttributes.buildMapRule, 'Map-Prod');
  assert.equal(prd('ACCESS_PROFILE::Read-Prod').source.id, id('SOURCE::HR-Prod'));
  assert.equal(prd('ROLE::Viewer-Prod').accessProfiles[0].id, id('ACCESS_PROFILE::Read-Prod'));
  assert.equal(prd('APPLICATION::Shop-Prod').accountSource.id, id('SOURCE::HR-Prod'));
  assert.equal(prd('WORKFLOW::Flow-Prod').definition.steps.Form.attributes.formDefinitionId, id('FORM_DEFINITION::Ask-Prod'));
  assert.equal(prd('TRANSFORM::Mail-Prod').attributes.sourceName, 'HR-Prod');
  // Known by id from now on.
  const again = await plan('N2', keys);
  assert.deepEqual([again.adds, again.modifies], [[], {}]);
  assert.deepEqual([...new Set(again.renamed.map((x: any) => x.why))], ['pair']);
  await ok('rollback', '--run', 'runs/N1', '--actor', 'd', '--reason', 'test', '--delete-added');
  assert.deepEqual(Object.keys(env.prd.objects).filter((k) => /-Prod$/.test(k)), []);
});

test('changed, then renamed in the sandbox, in production and in both: still one object', async () => {
  const keys = build();
  policy(ALL);
  await ship('R1', keys);
  const before = Object.keys(env.prd.objects).length;
  const rename = (t: 'sbx' | 'prd', from: string, to: string) => { const o = env[t].objects[from]; delete env[t].objects[from]; const name = to.split('::')[1]; env[t].objects[to] = { ...o, self: { ...o.self, name }, object: { ...o.object, name } }; };
  const roleId = env.prd.objects['ROLE::Viewer-Prod'].self!.id;
  (env.sbx.objects['ROLE::Viewer-NonProd'].object as any).description = 'Second';
  const a = await ship('R2', ['ROLE::Viewer-NonProd']);
  assert.deepEqual([a.adds, Object.keys(a.modifies), prd('ROLE::Viewer-Prod').description], [[], ['ROLE::Viewer-Prod'], 'Second']);
  rename('sbx', 'ROLE::Viewer-NonProd', 'ROLE::Reader');
  (env.sbx.objects['ROLE::Reader'].object as any).description = 'Third';
  const b = await ship('R3', ['ROLE::Reader']);
  assert.deepEqual([b.adds, Object.keys(b.modifies), prd('ROLE::Viewer-Prod').description], [[], ['ROLE::Viewer-Prod'], 'Third']);
  rename('prd', 'ROLE::Viewer-Prod', 'ROLE::Finance viewers');
  (env.sbx.objects['ROLE::Reader'].object as any).description = 'Fourth';
  const c = await ship('R4', ['ROLE::Reader']);
  assert.deepEqual([c.adds, Object.keys(c.modifies), prd('ROLE::Finance viewers').description, env.prd.objects['ROLE::Finance viewers'].self!.id], [[], ['ROLE::Finance viewers'], 'Fourth', roleId]);
  assert.equal(Object.keys(env.prd.objects).length, before, 'nothing twice');
  await ok('rollback', '--run', 'runs/R4', '--actor', 'd', '--reason', 'test');
  assert.equal(prd('ROLE::Finance viewers').description, 'Third');
});

test('two that would get one name stop the plan; a name that is there from before is said; code that holds a name is said', async () => {
  build();
  env.sbx.add(item('ROLE', 'Other', { name: 'Other', description: 'x', enabled: true, owner, accessProfiles: [], entitlements: [] }));
  policy([...ALL, { type: 'ROLE', from: 'Other', names: { target: 'Viewer-Prod' } }]);
  const p = await plan('C1', ['ROLE::Other', 'ROLE::Viewer-NonProd', 'ACCESS_PROFILE::Read-NonProd', 'SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  assert.notEqual(p.rc, 0);
  assert.match(p.blockers.join(), /ROLE::Other and ROLE::Viewer-NonProd would both become ROLE::Viewer-Prod/);
  policy(ALL);
  env.prd.add(item('CONNECTOR_RULE', 'Map-NonProd', { name: 'Map-NonProd', type: 'BuildMap', sourceCode: { version: '1.0', script: 'old' } }));
  (env.sbx.objects['CONNECTOR_RULE::Map-NonProd'].object as any).sourceCode.script = 'return lookup("HR-NonProd");';
  const q = await plan('C2', ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  const texts = q.cautions.map((x: any) => x.text).join('\n');
  assert.match(texts, /CONNECTOR_RULE::Map-NonProd is deployed as CONNECTOR_RULE::Map-Prod, and .* also has an object with the name Map-NonProd\. .*there will be two/);
  assert.match(texts, /CONNECTOR_RULE::Map-Prod contains the name "HR-NonProd" in its text or code \(sourceCode\.script\)/);
});

test('switched off: names stay, and nothing is looked up', async () => {
  build();
  policy(ALL);
  const p = json('policy.json'); p.extras.features.object_names = false; writeFileSync('policy.json', JSON.stringify(p));
  const q = await plan('O1', ['CONNECTOR_RULE::Map-NonProd']);
  assert.deepEqual([q.adds, q.renamed], [['CONNECTOR_RULE::Map-NonProd'], undefined]);
});

test('in the app: the comparison shows both names, what is needed comes along, and the pair is kept', async () => {
  build();
  const o = { runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') }, who = { name: 'avery', identityId: 'id-avery' };
  mkdirSync(o.dataDir, { recursive: true });
  policy(ALL);
  writeFileSync(o.policyPath, readFileSync('policy.json')); delete process.env.ISCDM_POLICY;
  env.prd.add(item('ROLE', 'Viewer-Prod', { name: 'Viewer-Prod', description: 'Old', enabled: true, requestable: false, owner: { ...owner, id: 'u1' }, accessProfiles: [], entitlements: [] }));
  const j = await startScan(o, who); assert.equal((await waitForJob(o.dataDir, j.id)).status, 'succeeded');
  const of = (k: string) => getScan(o)!.objects.find((x) => x.key === k)!;
  assert.deepEqual([of('ROLE::Viewer-NonProd').status, of('ROLE::Viewer-NonProd').as, of('SOURCE::HR-NonProd').status, of('SOURCE::HR-NonProd').as], ['changed', 'Viewer-Prod', 'new', 'HR-Prod']);
  assert.ok(!getScan(o)!.targetOnly!.some((x) => x.key === 'ROLE::Viewer-Prod'), 'not said to be only in production');
  const p = await startPlan(o, who, { ticket: 'A1', title: 'A1', keys: ['ROLE::Viewer-NonProd'], canaries: [], includeDependencies: 'required' } as any);
  assert.equal((await waitForJob(o.dataDir, p.id)).status, 'succeeded');
  const d = await getDeployment(o, p.deploymentId, who);
  assert.deepEqual([d.plan.blockers ?? [], d.plan.adds.filter((k: string) => /^(SOURCE|ACCESS_PROFILE)::/.test(k)).sort(), Object.keys(d.plan.modifies)], [[], ['ACCESS_PROFILE::Read-Prod', 'SOURCE::HR-Prod'], ['ROLE::Viewer-Prod']]);
  assert.ok(!existsSync(join(o.dataDir, 'name-pairs.json')) && !pairsFor(o.dataDir, env.prd.name).length, 'a plan alone remembers nothing');
});
void cli;
