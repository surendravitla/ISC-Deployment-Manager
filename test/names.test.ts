// Objects with another name in the target: found, compared, deployed, checked, rolled back and known again after somebody renamed them.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { main } from '../src/cli';
import { getDeployment, getScan, startPlan, startScan } from '../src/engine';
import { validateExtras } from '../src/extras';
import { waitForJob } from '../src/jobs';
import { NamePair, Names, applyNames, byRule, pairsFor, rememberPairs, thereOf } from '../src/names';
import { points } from '../src/priority';
import { practiceCautions } from '../src/practices';
import { IscClient } from '../src/client';
import { Run } from '../src/run';
import { deployHeldBack } from '../src/pipeline';
import { technicalName } from '../src/technames';
import { ownAddress } from '../src/tenantaddress';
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
  const there = (name?: string) => thereOf({ objects: name ? [item('SOURCE', name, {}, hex(2))] : [] }, ['SOURCE']);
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
  // The same words can be a department: nobody but a person knows.
  assert.equal(of('WORKFLOW::Flow-Prod').definition.steps.Compare.choiceList[0].variableB, 'HR-NonProd');
  assert.equal(of('NOTIFICATION_TEMPLATE::x (EMAIL, en)').name, 'x-NonProd');
  assert.deepEqual(r.questions.map((x) => [x.kind, x.key, x.path, x.from, x.to]), [
    ['text', 'WORKFLOW::Flow-Prod', 'definition.steps.Compare.choiceList[0].variableB', 'HR-NonProd', 'HR-Prod'],
    ['text', 'WORKFLOW::Flow-Prod', 'definition.steps.Mail.attributes.body', 'HR-NonProd', 'HR-Prod'],
    ['code', 'CONNECTOR_RULE::Map-Prod', 'sourceCode.script', 'HR-NonProd', 'HR-Prod']]);
  assert.equal((text.match(/-NonProd/g) ?? []).length - (text.match(/"was":"[^"]*-NonProd/g) ?? []).length, 4, 'two texts, the code and the template');
  const yes = applyNames(doc, new Names([rule('*-NonProd', '*-Prod')], [], T), Object.fromEntries(r.questions.map((q) => [q.id, 'yes'])));
  const flow = yes.bundle.objects.find((x) => x.self!.type === 'WORKFLOW')!.object as any;
  assert.deepEqual([flow.definition.steps.Compare.choiceList[0].variableB, flow.definition.steps.Mail.attributes.body], ['HR-Prod', 'A new account on HR-Prod was made.']);
  assert.match(JSON.stringify(yes.bundle.objects.find((x) => x.self!.type === 'CONNECTOR_RULE')), /lookup\(.{0,2}HR-NonProd/, 'code is never changed');
});

test('settings: what can not work is refused, each with its reason', () => {
  const say = (list: object[]) => validateExtras({ object_names: list }).problems;
  assert.deepEqual(say([rule('*-NonProd', '*-Prod'), rule('HR', 'People', 'SOURCE')]), []);
  for (const [bad, why] of [[rule('*', '*-Prod'), /stands for every object/], [rule('*a*', '*'), /one \* at most/], [rule('*-NonProd', 'Prod'), /needs a \* too/], [rule('HR', '*-Prod'), /has none/], [rule('', 'x'), /enter the name/], [rule('x', 'y', 'ORG_CONFIG'), /no name of their own/], [rule('x', 'y', 'RULE'), /SailPoint has to review it again/]] as [object, RegExp][]) assert.match(say([bad]).join(), why);
  assert.match(say([rule('HR', 'a'), rule('hr', 'b')]).join(), /listed twice/);
});

// --------------------------------------------------------------------------------- between two tenants
let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { delete process.env.ISCDM_POLICY; await env.stop(); });
const policy = (names: object[], more: object = {}) => { if (!existsSync('name-pairs.json')) writeFileSync('name-pairs.json', '{}'); writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0, import_preview: false }, extras: { features: { object_names: true, applications: true, password_policies: true, source_details: true }, object_names: names, ...more } })); process.env.ISCDM_POLICY = 'policy.json'; };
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
  assert.match(p.blockers.join(), /ROLE::Other and ROLE::Viewer-NonProd would both be called ROLE::Viewer-Prod/);
  assert.doesNotMatch(p.blockers.join(), /share this name/, 'said once');
  policy(ALL);
  env.prd.add(item('CONNECTOR_RULE', 'Map-NonProd', { name: 'Map-NonProd', type: 'BuildMap', sourceCode: { version: '1.0', script: 'old' } }));
  (env.sbx.objects['CONNECTOR_RULE::Map-NonProd'].object as any).sourceCode.script = 'return lookup("HR-NonProd");';
  const q = await plan('C2', ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  const texts = q.cautions.map((x: any) => x.text).join('\n');
  assert.match(texts, /already has an object with the sandbox name, Map-NonProd\. .*uses CONNECTOR_RULE::Map-Prod\. .*there will be two/);
  assert.notEqual(q.rc, 0);
  assert.match(q.blockers.join(), /The code of CONNECTOR_RULE::Map-Prod uses the name "HR-NonProd" \(sourceCode\.script\)\. .*confirm/);
});

test('switched off: names stay, and nothing is looked up', async () => {
  build();
  policy(ALL);
  const p = json('policy.json'); p.extras.features.object_names = false; writeFileSync('policy.json', JSON.stringify(p));
  const q = await plan('O1', ['CONNECTOR_RULE::Map-NonProd']);
  assert.deepEqual([q.adds, q.renamed, q.nameQuestions, q.cautions.filter((c: any) => /^name-/.test(c.id))], [['CONNECTOR_RULE::Map-NonProd'], undefined, undefined, []]);
  // Used before, then switched off: the one that is there is named, and switched on again it is found.
  policy(ALL);
  await ship('O2', ['PASSWORD_POLICY::Strong-NonProd']);
  const off = json('policy.json'); off.extras.features.object_names = false; writeFileSync('policy.json', JSON.stringify(off));
  const r = await plan('O3', ['PASSWORD_POLICY::Strong-NonProd']);
  assert.match(r.cautions.map((c: any) => c.text).join('\n'), /PASSWORD_POLICY::Strong-NonProd is already in .* under the name Strong-Prod\. Names per tenant is switched off, so this deployment creates it a second time/);
  policy(ALL);
  assert.deepEqual((await plan('O4', ['PASSWORD_POLICY::Strong-NonProd'])).adds, []);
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
  // A pattern found an object that is there already: a person says that it is the same one.
  const first = await getDeployment(o, p.deploymentId, who), ask = first.plan.nameQuestions!;
  assert.match((first.plan.blockers ?? []).join(), /ROLE::Viewer-Prod already exists in .*, and this app did not create it\. Is it the same object as Viewer-NonProd in the sandbox\? If yes, choose "Link it"/);
  assert.deepEqual(ask.map((q) => [q.kind, q.from, q.to]), [['link', 'Viewer-NonProd', 'Viewer-Prod']]);
  const again = await startPlan(o, who, { ticket: 'A1', title: 'A1', keys: ['ROLE::Viewer-NonProd'], canaries: [], includeDependencies: 'required', replace: p.deploymentId, nameAnswers: { [ask[0].id]: 'yes' } } as any);
  assert.equal((await waitForJob(o.dataDir, again.id)).status, 'succeeded');
  const d = await getDeployment(o, p.deploymentId, who);
  assert.deepEqual([d.plan.blockers ?? [], d.plan.adds.filter((k: string) => /^(SOURCE|ACCESS_PROFILE)::/.test(k)).sort(), Object.keys(d.plan.modifies)], [[], ['ACCESS_PROFILE::Read-Prod', 'SOURCE::HR-Prod'], ['ROLE::Viewer-Prod']]);
  assert.ok(!existsSync(join(o.dataDir, 'name-pairs.json')) && !pairsFor(o.dataDir, env.prd.name).length, 'a plan alone remembers nothing');
});

test('an object that was paired and is gone is said before it is made again; one a rollback took away is not', async () => {
  build(); policy(ALL);
  await ship('G1', ['PASSWORD_POLICY::Strong-NonProd']);
  delete env.prd.objects['PASSWORD_POLICY::Strong-Prod'];
  const p = await plan('G2', ['PASSWORD_POLICY::Strong-NonProd']);
  assert.match(p.cautions.map((x: any) => x.text).join('\n'), /PASSWORD_POLICY::Strong-Prod was deployed to .* on \d{4}-\d\d-\d\d, but somebody has deleted it there since\. This deployment creates it again\./);
  await ship('G3', ['PASSWORD_POLICY::Strong-NonProd']);
  await ok('rollback', '--run', 'runs/G3', '--actor', 'd', '--reason', 'x', '--delete-added');
  assert.doesNotMatch((await plan('G4', ['PASSWORD_POLICY::Strong-NonProd'])).cautions.map((x: any) => x.text).join('\n'), /no longer exists/);
});

test('a cloud rule keeps its name, and so does everything that names it', async () => {
  build();
  env.sbx.add(item('RULE', 'Corr-NonProd', { name: 'Corr-NonProd', sourceCode: { version: '1.0', script: 'x' } }));
  env.prd.add(item('RULE', 'Corr-NonProd', { name: 'Corr-NonProd', sourceCode: { version: '1.0', script: 'x' } }));
  (env.sbx.objects['IDENTITY_PROFILE::Staff-NonProd'].object as any).identityAttributeConfig.attributeTransforms.push({ identityAttributeName: 'title', transformDefinition: { type: 'rule', attributes: { name: 'Corr-NonProd' } } });
  policy(ALL);
  const p = await plan('CR', ['RULE::Corr-NonProd', 'IDENTITY_PROFILE::Staff-NonProd', 'TRANSFORM::Mail-NonProd', 'SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  const b = new Run('runs/CR').load<any>('bundle.json');
  assert.ok(b.objects.some((x: any) => x.self.type === 'RULE' && x.self.name === 'Corr-NonProd'));
  assert.equal(b.objects.find((x: any) => x.self.type === 'IDENTITY_PROFILE').object.identityAttributeConfig.attributeTransforms[1].transformDefinition.attributes.name, 'Corr-NonProd');
  assert.match(p.cautions.map((x: any) => x.text).join('\n'), /RULE::Corr-NonProd keeps its name\. SailPoint .*would have to review it again/);
});

test('a value for one object is kept under its name in the sandbox and holds under the other one', async () => {
  build();
  (env.sbx.objects['SOURCE::HR-NonProd'].object as any).connectorAttributes.url = 'https://test.acme.example';
  const value = (key: string) => ({ tenant_values: [{ name: 'HR_URL', types: [key], path: '$.connectorAttributes.url', any: true, values: { target: 'https://live.acme.example' } }] });
  for (const [i, key] of ['SOURCE::HR-NonProd', 'SOURCE::HR-Prod'].entries()) {
    policy(ALL, value(key));
    const q = json('policy.json'); q.extras.features.tenant_values = true; writeFileSync('policy.json', JSON.stringify(q));
    await plan(`V${i}`, ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
    const url = new Run(`runs/V${i}`).load<any>('bundle.json').objects.find((x: any) => x.self.type === 'SOURCE').object.connectorAttributes.url;
    assert.equal(url, i ? 'https://test.acme.example' : 'https://live.acme.example', key);
    const said = json(`runs/V${i}/plan.json`);
    if (!i) assert.deepEqual([said.substitutions.filter((x: any) => x.value === 'HR_URL').map((x: any) => x.key), said.cautions.filter((c: any) => /still has the sandbox value for connectorAttributes.url/.test(c.text))], [['SOURCE::HR-Prod'], []], 'said of the object there, and not as missing');
  }
});

test('what is only in production: an object with another name is none of it', async () => {
  const keys = build(); policy(ALL);
  await ship('D1', keys);
  env.prd.add(item('ROLE', 'Nobody has this', { name: 'Nobody has this', description: 'x', enabled: true, owner: { ...owner, id: 'u1' }, accessProfiles: [], entitlements: [] }));
  const o = { runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') }, who = { name: 'avery', identityId: 'id-avery' };
  mkdirSync(o.dataDir, { recursive: true });
  writeFileSync(o.policyPath, readFileSync('policy.json')); delete process.env.ISCDM_POLICY;
  rememberPairs(o.dataDir, env.prd.name, pairsFor(env.dir, env.prd.name));
  const j = await startScan(o, who); await waitForJob(o.dataDir, j.id);
  assert.deepEqual(getScan(o)!.targetOnly!.map((x) => x.key).filter((k) => /-Prod|Nobody/.test(k)), ['ROLE::Nobody has this']);
  const p = await startPlan(o, who, { ticket: 'D2', title: 'D2', keys: ['ROLE::Viewer-NonProd'], canaries: [] } as any); await waitForJob(o.dataDir, p.id);
  assert.deepEqual((await getDeployment(o, p.deploymentId, who)).plan.coverage!.targetOnly.map((x) => x.key), ['ROLE::Nobody has this']);
});

test('a pipeline without a memory says so; with the file of the repository it knows the objects', async () => {
  build(); policy(ALL);
  await ship('P1', ['PASSWORD_POLICY::Strong-NonProd']);
  const pairs = readdirSync('.', { recursive: true }).map(String).find((f) => f.endsWith('name-pairs.json'))!, kept = readFileSync(pairs, 'utf8');
  rmSync(pairs);
  env.prd.objects['PASSWORD_POLICY::Called'] = { ...env.prd.objects['PASSWORD_POLICY::Strong-Prod'], self: { ...env.prd.objects['PASSWORD_POLICY::Strong-Prod'].self, name: 'Called' }, object: { ...env.prd.objects['PASSWORD_POLICY::Strong-Prod'].object, name: 'Called' } };
  delete env.prd.objects['PASSWORD_POLICY::Strong-Prod'];
  const a = await plan('P2', ['PASSWORD_POLICY::Strong-NonProd']);
  assert.deepEqual([a.rc !== 0, a.adds], [true, ['PASSWORD_POLICY::Strong-Prod']]);
  assert.match(a.blockers.join(), /This pipeline does not know what was deployed[\s\S]*add that file with \{\} in it/);
  writeFileSync('kept.json', kept); process.env.ISCDM_NAME_PAIRS = 'kept.json';
  try {
    const b = await plan('P3', ['PASSWORD_POLICY::Strong-NonProd']);
    assert.deepEqual([b.adds, b.cautions.filter((x: any) => x.id === 'name-pairs')], [[], []]);
  } finally { delete process.env.ISCDM_NAME_PAIRS; }
});

test('the sandbox\'s own address becomes the one of the target; in code it is only said', () => {
  const doc = { objects: [
    item('WORKFLOW', 'Call', { name: 'Call', definition: { steps: { A: { attributes: { url: 'https://Acme-sb.api.identitynow.com/v3/accounts', note: 'see acme-sb.identitynow.com/ui, acme-sb2.identitynow.com and my.acme-sb.identitynow.com.example' } } } } }),
    item('NOTIFICATION_TEMPLATE', 'x (EMAIL, en)', { body: '<a href="https://acme-sb.login.sailpoint.com/x">' }),
    item('CONNECTOR_RULE', 'R', { sourceCode: { script: 'get("https://acme-sb.api.identitynow.com")' } }),
  ] } as any;
  const r = ownAddress(doc, { name: 'acme-sb' }, { name: 'acme', baseUrl: 'https://acme.api.identitynow-demo.com' }), t = JSON.stringify(r.bundle);
  assert.match(t, /https:\/\/acme\.api\.identitynow-demo\.com\/v3\/accounts/);
  assert.match(t, /see acme\.identitynow-demo\.com\/ui, acme-sb2\.identitynow\.com and my\.acme-sb\.identitynow\.com\.example/);
  assert.match(t, /https:\/\/acme\.login\.sailpoint\.com\/x/);
  assert.match(t, /get\(.{0,2}https:\/\/acme-sb\.api/);
  assert.deepEqual([r.applied.length, r.other.map((x) => [x.key, x.tenant, x.code])], [3, [['WORKFLOW::Call', 'acme-sb2', false], ['CONNECTOR_RULE::R', 'acme-sb', true]]]);
  // A value from Settings at that place counts.
  assert.equal(ownAddress(doc, { name: 'acme-sb' }, { name: 'acme' }, [{ key: 'WORKFLOW::Call', path: 'definition.steps.A.attributes.url' }]).applied.length, 2);
});

test('the technical name of a source in code: the one of the target is looked up, and the plan waits for an answer', async () => {
  const made = 1798759537000;
  env.sbx.add(item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', owner, created: new Date(made).toISOString(), connectorAttributes: { cloudDisplayName: 'HR-NonProd' } }));
  env.sbx.add(item('CONNECTOR_RULE', 'Look', { name: 'Look', type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: 'return idn.get("HR-NonProd [source-1798759537125]");' } }));
  policy(ALL);
  const fresh = await plan('T1', ['CONNECTOR_RULE::Look']);
  assert.match(fresh.blockers.join(), /uses the source name "HR-NonProd \[source-1798759537125\]" in its code\..* HR-Prod is not in .* yet/);
  await ship('T2', ['SOURCE::HR-NonProd']);
  assert.equal(prd('SOURCE::HR-Prod').connectorAttributes.cloudDisplayName, 'HR-Prod', 'both names of the source');
  prd('SOURCE::HR-Prod').created = new Date(made + 86_400_000).toISOString();
  const silent = await plan('T3', ['CONNECTOR_RULE::Look']);
  assert.match(silent.blockers.join(), /could not find the one of HR-Prod: the activity log in .* doesn't show it/);
  const log = (name: string) => ({ created: '', action: 'SOURCE_CREATE', target: { name } });
  // An older source of that name was deleted: its name is still in the log.
  env.prd.events.push(log('HR-Prod [source-1700000000000]'), log(`HR-Prod [source-${made + 86_400_120}]`));
  const p = await plan('T4', ['CONNECTOR_RULE::Look']);
  assert.match(p.blockers.join(), new RegExp(`In .* it is "HR-Prod \\[source-${made + 86_400_120}\\]"\\. Change it, or confirm`));
  const q = p.nameQuestions.find((x: any) => x.kind === 'technical');
  policy(ALL, { name_answers: { [q.id]: 'yes' } });
  await ship('T5', ['CONNECTOR_RULE::Look']);
  assert.match(prd('CONNECTOR_RULE::Look').sourceCode.script, new RegExp(`HR-Prod \\[source-${made + 86_400_120}\\]`));
  // Asked once: what production has now is the answer.
  policy(ALL);
  const again = await plan('T6', ['CONNECTOR_RULE::Look']);
  assert.deepEqual([again.blockers ?? [], again.modifies], [[], {}]);
  // Renamed by hand since: the technical name keeps the first name, and is found by the time the source was made.
  assert.equal(await technicalName(IscClient.fromEnv('ISC_DST'), { id: '', name: 'People', created: new Date(made + 86_400_000).toISOString() }), `HR-Prod [source-${made + 86_400_120}]`);
});

test('two sources that would be shown under one name; a role criterion and a plain text that name a source', async () => {
  const src = env.sbx.objects['SOURCE::HR-NonProd'];
  assert.equal(src, undefined);
  build(); policy(ALL);
  env.prd.add(item('SOURCE', 'Old system', { name: 'Old system', owner, connectorAttributes: { cloudDisplayName: 'HR-Prod' } }));
  const p = await plan('S1', ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  assert.match(p.blockers.join(), /SOURCE::HR-Prod can't be created\. In .* the source Old system is already shown to people under that name/);
  delete env.prd.objects['SOURCE::Old system'];
  (env.sbx.objects['ROLE::Viewer-NonProd'].object as any).membership = { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'ACCOUNT', property: 'attribute.department', sourceId: env.sbx.objects['SOURCE::HR-NonProd'].self!.id }, stringValue: 'HR-NonProd' } };
  const q = await plan('S2', ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd', 'ROLE::Viewer-NonProd', 'ACCESS_PROFILE::Read-NonProd']);
  assert.deepEqual(q.nameQuestions.map((x: any) => [x.kind, x.key, x.path]), [['text', 'ROLE::Viewer-Prod', 'membership.criteria.stringValue']]);
  policy(ALL, { name_answers: { [q.nameQuestions[0].id]: 'no' } });
  await ship('S3', ['SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd', 'ROLE::Viewer-NonProd', 'ACCESS_PROFILE::Read-NonProd']);
  assert.equal(prd('ROLE::Viewer-Prod').membership.criteria.key.sourceId, env.prd.objects['SOURCE::HR-Prod'].self!.id, 'the criterion reads the source of production');
});

test('an object of production is never renamed to match a rule, and a role stays on or off as it is there', async () => {
  const keys = build().filter((k) => !k.startsWith('CONNECTOR_RULE::')); policy(ALL);
  delete (env.sbx.objects['SOURCE::HR-NonProd'].object as any).connectorAttributes.buildMapRule;
  await ship('K1', keys);
  const s = env.prd.objects['SOURCE::HR-Prod'];
  delete env.prd.objects['SOURCE::HR-Prod'];
  env.prd.objects['SOURCE::SIRH'] = { ...s, self: { ...s.self, name: 'SIRH' }, object: { ...s.object, name: 'SIRH', connectorAttributes: { ...(s.object as any).connectorAttributes, cloudDisplayName: 'SIRH' } } } as any;
  // SailPoint shows what an object refers to under its name of today; a transform holds the name as a text.
  const shown = (v: any): void => { if (v && typeof v === 'object') { if (v.type === 'SOURCE' && v.name === 'HR-Prod') v.name = 'SIRH'; Object.values(v).forEach(shown); } };
  Object.values(env.prd.objects).forEach((x) => shown(x.object));
  policy([{ type: '', from: '*-NonProd', names: { target: '*-Live' } }]);
  (env.sbx.objects['SOURCE::HR-NonProd'].object as any).description = 'Changed';
  (env.sbx.objects['ROLE::Viewer-NonProd'].object as any).enabled = false;
  (env.sbx.objects['ROLE::Viewer-NonProd'].object as any).description = 'Changed';
  const p = await ship('K2', keys);
  assert.deepEqual([p.adds, Object.keys(p.modifies).sort()], [[], ['ROLE::Viewer-Prod', 'SOURCE::SIRH', 'TRANSFORM::Mail-Prod']]);
  assert.match(p.cautions.map((x: any) => x.text).join('\n'), /ROLE::Viewer-Prod is switched on in .* It stays on/);
  assert.deepEqual([prd('SOURCE::SIRH').name, prd('SOURCE::SIRH').connectorAttributes.cloudDisplayName, prd('SOURCE::SIRH').description, prd('ROLE::Viewer-Prod').enabled], ['SIRH', 'SIRH', 'Changed', true]);
  assert.ok(!Object.keys(env.prd.objects).some((k) => /-Live$/.test(k)));
});

test('an answer about a name is part of what is approved, and asks for no approval of its own', async () => {
  build();
  env.prd.add(item('ROLE', 'Viewer-Prod', { name: 'Viewer-Prod', description: 'Old', enabled: true, requestable: false, owner: { ...owner, id: 'u1' }, accessProfiles: [], entitlements: [] }));
  const free = (x: object = {}) => { policy(ALL, x); const p = json('policy.json'); p.min_approvals = 0; p.forbid_self_approval = false; writeFileSync('policy.json', JSON.stringify(p)); };
  (env.sbx.objects['ROLE::Viewer-NonProd'].object as any).accessProfiles = [];
  free();
  const a = await plan('W1', ['ROLE::Viewer-NonProd']);
  assert.match(a.blockers.join(), /choose "Link it"/);
  free({ name_answers: { [a.nameQuestions[0].id]: 'yes' } });
  const b = await plan('W2', ['ROLE::Viewer-NonProd']);
  assert.deepEqual([b.blockers ?? [], b.nameQuestions[0].by], [[], 'policy.json']);
  assert.notEqual(a.bundleHash, b.bundleHash, 'the answer is part of what is approved');
  const apply = async () => { said.length = 0; return [await main(['apply', '--run', 'runs/W2', '--actor', 'd'], say, say), said.join('\n')]; };
  const [rc, text] = await apply();
  assert.equal(rc, 0, String(text));
  assert.match(readFileSync('runs/W2/plan.md', 'utf8'), /yes, by policy\.json/);
  // A full name in Settings is the answer, and the plan still says what it links to.
  policy([{ type: 'ROLE', from: 'Viewer-NonProd', names: { target: 'Guest' } }]);
  env.prd.add(item('ROLE', 'Guest', { name: 'Guest', description: 'Old', enabled: true, owner: { ...owner, id: 'u1' }, accessProfiles: [], entitlements: [] }));
  writeFileSync('name-pairs.json', '{}');
  const c = await plan('W3', ['ROLE::Viewer-NonProd']);
  assert.match(c.cautions.map((x: any) => x.text).join(), /Links to existing object ROLE::Guest in .*Settings says that it is the same object/);
});

test('a deployment that stopped: what it made is known already, and no longer once it is rolled back', async () => {
  const keys = build().filter((k) => !k.startsWith('CONNECTOR_RULE::')); policy(ALL);
  (env.sbx.objects['SOURCE::HR-NonProd'].object as any).connectorAttributes = {};
  env.prd.ext.refuseApplicationChange = true;
  const p = await plan('K1', keys);
  assert.equal(p.rc, 0, JSON.stringify(p.blockers));
  await ok('approve', '--run', 'runs/K1', '--approver', 'b');
  assert.notEqual(await main(['apply', '--run', 'runs/K1', '--actor', 'd'], say, say), 0);
  env.prd.ext.refuseApplicationChange = false;
  const known = () => pairsFor('.', env.prd.name).map((x) => `${x.type}::${x.to}`);
  assert.ok(['TRANSFORM::Mail-Prod', 'SOURCE::HR-Prod', 'ACCESS_PROFILE::Read-Prod'].every((k) => known().includes(k)), known().join());
  const q = await plan('K2', keys.filter((k) => !k.startsWith('APPLICATION::')));
  assert.deepEqual([(q.nameQuestions ?? []).filter((x: any) => x.kind === 'link'), q.cautions.filter((c: any) => c.id.startsWith('name-links'))], [[], []]);
  await ok('rollback', '--run', 'runs/K1', '--actor', 'd', '--reason', 'x', '--delete-added');
  assert.deepEqual(known(), []);
});

test('a text that names an object which is not part of the deployment is asked about too', async () => {
  const s = env.sbx;
  s.add(item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', owner, connectorAttributes: {} }));
  s.add(item('WORKFLOW', 'Alone', { name: 'Alone', description: 'x', owner, enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'End', steps: { Say: { actionId: 'sp:http', attributes: { url: 'https://acme.example/?q=name eq "HR-NonProd"' } }, End: { type: 'success' } } } }));
  policy(ALL);
  const p = await plan('W1', ['WORKFLOW::Alone']);
  assert.deepEqual(p.nameQuestions.map((q: any) => [q.kind, q.key, q.from, q.to, q.part]), [['text', 'WORKFLOW::Alone', 'HR-NonProd', 'HR-Prod', true]]);
  assert.match(p.blockers.join(), /WORKFLOW::Alone has the name "HR-NonProd" in a text/);
  // With a list of the sources only real ones count, also names with a blank.
  const names = new Names([rule('*-NonProd', '*-Prod')], [], T), doc = { objects: [item('WORKFLOW', 'W', { name: 'W', a: 'the HR System-NonProd and nothing-NonProd' })] } as any;
  names.all = { SOURCE: ['HR System-NonProd'] };
  assert.deepEqual(applyNames(doc, names).questions.map((q) => q.from), ['HR System-NonProd']);
});

test('what an approval confirms is said at the top of the plan, the worst first', () => {
  const q = (kind: string, key: string, path: string, answer: string, more = {}) => ({ id: path, kind, key, path, from: 'HR-NonProd', to: 'HR-Prod', answer, by: 'a', ...more });
  const p = { target: 'acme', adds: [], modifies: {}, cautions: [{ id: 'name-links:SOURCE::People', key: 'SOURCE::People', text: 'linked' }, { id: 'practice-old_api:x', key: 'x', text: 'old' }],
    nameQuestions: [q('text', 'WORKFLOW::W', 'a', 'yes'), q('text', 'SOURCE::S', 'b', 'no'), q('code', 'RULE::R', 'sourceCode.script', 'yes'), q('text', 'ROLE::V', 'membership.criteria.stringValue', 'yes'), q('link', 'ROLE::G', '', 'yes'), q('text', 'FORM_DEFINITION::F', 'c', 'yes', { by: 'target' })] } as any;
  const l = points(p).filter((x) => x.weight === 'break').map((x) => x.text);
  assert.deepEqual([l.length, points(p).filter((x) => x.weight === 'look').length], [6, 1]);
  assert.match(l.join('\n'), /^ROLE::G already exists in acme[\s\S]*rule that gives people ROLE::V changes: "HR-NonProd" becomes "HR-Prod"[\s\S]*decides who gets the role[\s\S]*code of RULE::R still uses[\s\S]*1 text changes to the name used in acme, in WORKFLOW::W[\s\S]*1 text keeps the sandbox name, in SOURCE::S[\s\S]*linked$/);
});

test('a role off or on, with each of the three choices; a workflow that calls an API that is ending', async () => {
  build(); policy(ALL);
  const p0 = json('policy.json'); p0.practices = { on: ['old_api'] }; writeFileSync('policy.json', JSON.stringify(p0));
  const role = (env.sbx.objects['ROLE::Viewer-NonProd'].object as any); role.accessProfiles = [];
  const at = async (id: string, state?: string) => {
    writeFileSync('select.txt', 'ROLE::Viewer-NonProd\n'); await ok('export', '--out', 'b.json', '--select', 'select.txt');
    if (state) writeFileSync('b.json', JSON.stringify({ ...json('b.json'), workflowState: state }));
    assert.equal(await main(['plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'a'], say, say), 0, said.join('\n').slice(-700));
    return { ...json(`runs/${id}/plan.json`), enabled: new Run(`runs/${id}`).load<any>('bundle.json').objects[0].object.enabled };
  };
  role.enabled = false;
  const text = (p: any) => p.cautions.map((x: any) => x.text).join('\n');
  const a = await at('E1'); assert.equal(a.enabled, false); assert.match(text(a), /created switched off, as where it comes from\. Nobody gets it until/);
  role.enabled = true;
  const b = await at('E2', 'off'); assert.equal(b.enabled, false); assert.match(text(b), /created switched off, as requested/);
  env.prd.add(item('ROLE', 'Viewer-Prod', { ...role, name: 'Viewer-Prod', description: 'Old', enabled: true, owner: { ...owner, id: 'u1' } }));
  policy(ALL, { name_answers: { 'link|ROLE::Viewer-Prod||Viewer-NonProd': 'yes' } });
  role.enabled = false;
  for (const [id, state, want] of [['E3', undefined, true], ['E4', 'follow', false], ['E5', 'off', true]] as const) assert.equal((await at(id, state)).enabled, want, id);
  const cautions = practiceCautions({ practices: { on: ['old_api'], names: [] } } as any, { objects: [item('WORKFLOW', 'W', { definition: { steps: { Ask: { actionId: 'sp:http', attributes: { url: 'https://acme.api.identitynow.com/v3/accounts' } }, New: { actionId: 'sp:http', attributes: { url: 'https://acme.api.identitynow.com/accounts/v1' } } } } })] } as any, new Set(['WORKFLOW::W']));
  assert.match(cautions.map((c) => c.text).join(), /WORKFLOW::W calls the Beta, V3 or a yearly API \(\/v3\/accounts\) in step "Ask"/);
});

test('a role that compares with the name of a source: by a field for it it follows, elsewhere it waits for an answer', async () => {
  build(); policy(ALL);
  const role = (env.sbx.objects['ROLE::Viewer-NonProd'].object as any); role.accessProfiles = [];
  role.membership = { type: 'STANDARD', criteria: { operation: 'OR', children: [{ operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.sourceName' }, stringValue: 'HR-NonProd' }, { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: 'HR-NonProd' }] } };
  env.sbx.add(item('TRANSFORM', 'Uses', { name: 'Uses', type: 'accountAttribute', attributes: { sourceName: 'HR-NonProd', attributeName: 'x' } }));
  const p = await plan('C1', ['ROLE::Viewer-NonProd', 'SOURCE::HR-NonProd', 'CONNECTOR_RULE::Map-NonProd']);
  assert.match(p.blockers.join(), /ROLE::Viewer-Prod is given to people by a rule that has the name "HR-NonProd" in it .*people can lose the role/);
  const c = new Run('runs/C1').load<any>('bundle.json').objects.find((x: any) => x.self.type === 'ROLE').object.membership.criteria.children;
  assert.deepEqual(c.map((x: any) => x.stringValue), ['HR-Prod', 'HR-NonProd']);
});
void cli;

test('the technical name of a source that was renamed since: in production, in the sandbox, and when another source took the name', async () => {
  const t0 = 1798759537000, at = (ms: number) => new Date(ms).toISOString(), log = (name: string) => ({ created: '', action: 'SOURCE_CREATE', target: { name } });
  const rule = (name: string, full: string) => env.sbx.add(item('CONNECTOR_RULE', name, { name, type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: `return idn.get("${full}");` } }));
  env.sbx.add(item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', owner, created: at(t0), connectorAttributes: {} }));
  policy(ALL);
  await ship('E1', ['SOURCE::HR-NonProd']);
  prd('SOURCE::HR-Prod').created = at(t0 + 86_400_000);
  const there = `HR-Prod [source-${t0 + 86_400_120}]`;
  env.prd.events.push(log(there));
  const call = (full: string) => ({ name: 'Look', type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: `return idn.get("${full}");` } });
  rule('Look', `HR-NonProd [source-${t0 + 125}]`);
  env.prd.add(item('CONNECTOR_RULE', 'Look', call(there)));
  // Renamed in production: the technical name keeps the first name. A new version of the code is not asked about again.
  const rename = (t: 'sbx' | 'prd', from: string, name: string) => { const x = env[t].objects[`SOURCE::${from}`]; delete env[t].objects[`SOURCE::${from}`]; env[t].objects[`SOURCE::${name}`] = { ...x, self: { ...x.self, name }, object: { ...x.object, name } } as any; };
  rename('prd', 'HR-Prod', 'People-Prod');
  const code = env.sbx.objects['CONNECTOR_RULE::Look']; (code.object as any).sourceCode.script = `// 2\nreturn idn.get("HR-NonProd [source-${t0 + 125}]");`;
  const p = await plan('E4', ['CONNECTOR_RULE::Look']);
  assert.deepEqual([p.blockers ?? [], (p.nameQuestions ?? []).length], [[], 0]);
  assert.ok(JSON.stringify(p.modifies).includes(there), 'the first name stays in the code');
  // Renamed in the sandbox, and a new source took the old name: the number says which one is meant.
  rename('sbx', 'HR-NonProd', 'Staff-NonProd');
  env.sbx.add(item('SOURCE', 'HR-NonProd', { name: 'HR-NonProd', owner, created: at(t0 + 7_200_000), connectorAttributes: {} }));
  env.sbx.events.push(log(`HR-NonProd [source-${t0 + 7_200_050}]`));
  const r = await plan('E5', ['CONNECTOR_RULE::Look']);
  assert.ok(JSON.stringify(r.modifies).includes(there) && !(r.blockers ?? []).length, 'still the renamed source');
  // The one of production written as it is, without quotes: right, also after the rename.
  env.sbx.add(item('TRANSFORM', 'Note', { name: 'Note', type: 'static', attributes: { value: `second version: ${there}` } }));
  assert.deepEqual((await plan('E7', ['TRANSFORM::Note'])).blockers ?? [], []);
  env.prd.add(item('TRANSFORM', 'Note', { name: 'Note', type: 'static', attributes: { value: there } }));
  // The source was deleted and made again: its technical name is another one, and what production has is wrong now.
  env.prd.objects['SOURCE::People-Prod'].object!.created = at(t0 + 172_800_000); env.prd.events.push(log(`People-Prod [source-${t0 + 172_800_050}]`));
  (env.sbx.objects['TRANSFORM::Note'].object as any).attributes.value = `third version: People-Prod [source-${t0 + 86_400_120}]`;
  (env.prd.objects['TRANSFORM::Note'].object as any).attributes.value = `People-Prod [source-${t0 + 86_400_120}]`;
  assert.match((await plan('E8', ['TRANSFORM::Note'])).blockers.join(), new RegExp(`uses the source name "People-Prod \\[source-${t0 + 86_400_120}\\]".* it is "People-Prod \\[source-${t0 + 172_800_050}\\]"`));
  // Made again by a deployment: what production still has under the earlier source's technical name is said, also when it isn't deployed.
  env.prd.add(item('CONNECTOR_RULE', 'Left', { name: 'Left', type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: `return idn.get("Payroll-Prod [source-${t0}]");` } }));
  env.sbx.add(item('SOURCE', 'Payroll-NonProd', { name: 'Payroll-NonProd', owner, created: at(t0), connectorAttributes: {} }));
  assert.match((await plan('E9', ['SOURCE::Payroll-NonProd'])).cautions.map((c: any) => c.text).join('\n'), /CONNECTOR_RULE::Left in .* uses the technical name of an earlier source called Payroll-Prod\. SailPoint gives the new source another one/);
  // Without a number nothing tells them apart: said, and never guessed.
  rule('Old', 'HR-NonProd [source]');
  assert.match((await plan('E6', ['CONNECTOR_RULE::Old'])).blockers.join(), /another source is called HR-NonProd now, so the app can't tell which source is meant/);
});

test('a name in production that begins with the name of the sandbox: nothing is asked about the new name, and it can be deleted', async () => {
  const more = (d: string, name: string, id: string) => item('WORKFLOW', name, { name, description: '', enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'Say', steps: { Say: { actionId: 'sp:send-email', attributes: { body: d } }, End: { type: 'success' } } } }, id);
  env.sbx.add(item('GOVERNANCE_GROUP', 'Money', { name: 'Money', description: 'x', owner }, 'S-G')); env.sbx.add(more('Ask the group Money', 'Ask Money', 'S-WF'));
  policy([{ type: 'GOVERNANCE_GROUP', from: 'Money', names: { target: 'Money PROD' } }]);
  const p = await plan('PRE-1', ['GOVERNANCE_GROUP::Money', 'WORKFLOW::Ask Money']);
  assert.deepEqual((p.nameQuestions ?? []).map((q: any) => [q.kind, q.from, q.to]), [['text', 'Money', 'Money PROD']]);
  const again = applyNames({ version: 1, objects: [more('Ask the group Money PROD', 'Ask Money', 'S-WF'), { version: 1, self: { type: 'DELETE' as any, name: 'GOVERNANCE_GROUP::Money PROD' }, object: { key: 'GOVERNANCE_GROUP::Money PROD' } }, item('GOVERNANCE_GROUP', 'Money', { name: 'Money' }, 'S-G')] } as any, new Names([{ type: 'GOVERNANCE_GROUP', from: 'Money', names: { target: 'Money PROD' } }], [], ['target']));
  assert.deepEqual(again.questions, []);
});

test('what was held back is deployed later under its production name: the sandbox is asked by the name it has there', async () => {
  build();
  env.sbx.add(item('TRANSFORM', 'Held-NonProd', { name: 'Held-NonProd', type: 'static', attributes: { value: 'x' } }, 'S-HELD'));
  env.sbx.add(item('TRANSFORM', 'Fine-NonProd', { name: 'Fine-NonProd', type: 'static', attributes: { value: 'x' } }, 'S-FINE'));
  policy([{ type: 'TRANSFORM', from: '*-NonProd', names: { target: '*-Prod' } }]);
  assert.equal((await plan('HELD-1', ['TRANSFORM::Held-NonProd', 'TRANSFORM::Fine-NonProd'])).rc, 0);
  env.prd.refusedOnImport.add('TRANSFORM::Held-Prod');
  await ok('approve', '--run', 'runs/HELD-1', '--approver', 'b'); await main(['apply', '--run', 'runs/HELD-1', '--actor', 'd'], say, say);
  assert.ok(env.prd.objects['TRANSFORM::Fine-Prod'] && !env.prd.objects['TRANSFORM::Held-Prod']);
  env.prd.refusedOnImport.clear();
  const out = await deployHeldBack(new Run('runs/HELD-1'), IscClient.fromEnv('ISC_DST'), IscClient.fromEnv('ISC_SRC'), 'dep');
  assert.deepEqual(out.deployed, ['TRANSFORM::Held-Prod']);
  assert.ok(env.prd.objects['TRANSFORM::Held-Prod']);
});
