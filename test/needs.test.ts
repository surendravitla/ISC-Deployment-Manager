/** What a deployment needs and doesn't bring: refused, or told, before anybody approves. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

const source = (more: Record<string, unknown>) => item('SOURCE', 'Acme CRM', { name: 'Acme CRM', connector: 'jdbc', connectorName: 'JDBC', features: ['PROVISIONING'], connectorAttributes: {}, ...more }, 'S1');
const policy = (transform: object) => ({ provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'login', transform }] }] });

async function planOf(key: string, prepare: (e: Env) => void): Promise<{ blockers: string; said: string }> {
  const env = await setup();
  try {
    prepare(env);
    writeFileSync('policy.json', JSON.stringify({ extras: { features: { source_route: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    writeFileSync('select.txt', `${key}\n`);
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    await cli('plan', '--bundle', 'b.json', '--run', 'runs/D', '--ticket', 'D', '--author', 'a');
    const p = JSON.parse(readFileSync('runs/D/plan.json', 'utf8'));
    return { blockers: p.blockers.join('\n'), said: [...p.cautions.map((c: any) => c.text), ...p.analysis.findings.map((f: any) => f.message)].join('\n') };
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
}
const both = (e: Env, f: (t: FakeTenant) => void) => { f(e.sbx); f(e.prd); };

test('the create policy of a source: a transform it uses has to be there, and a new source without a policy is told', async () => {
  const uses = policy({ type: 'reference', attributes: { id: 'Make Login' } });
  const lacking = await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source(uses)); });
  assert.match(lacking.blockers, /Needs the transform "Make Login" \(provisioningPolicies/);
  const there = await planOf('SOURCE::Acme CRM', (e) => { both(e, (t) => t.add(item('TRANSFORM', 'Make Login', { type: 'static', attributes: { value: 'x' } }))); e.sbx.add(source(uses)); });
  assert.equal(there.blockers, '');
  assert.doesNotMatch(there.said, /create policy/);
  const none = await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source({})); });
  assert.equal(none.blockers, '');
  assert.match(none.said, /comes without a create policy/);
  const readOnly = await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source({ features: [] })); });
  assert.doesNotMatch(readOnly.said, /create policy/, 'it makes no accounts');
});

test('a transform names a source it reads from and a rule it runs: a missing source is refused, a rule nobody can see is told', async () => {
  const reads = (sourceName: string) => item('TRANSFORM', 'Dept', { type: 'accountAttribute', attributes: { sourceName, attributeName: 'dept' } });
  assert.match((await planOf('TRANSFORM::Dept', (e) => { e.sbx.add(reads('Gone')); })).blockers, /^TRANSFORM::Dept: Needs the source "Gone", which is not in acme and not in this deployment/m);
  assert.equal((await planOf('TRANSFORM::Dept', (e) => { e.sbx.add(reads('HR')); })).blockers, '');
  const rule = (name: string) => policy({ type: 'rule', attributes: { name } });
  const unseen = await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source(rule('Make Login Rule'))); });
  assert.equal(unseen.blockers, '');
  assert.match(unseen.said, /Uses the rule "Make Login Rule"/);
  assert.doesNotMatch((await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source(rule('Cloud Services Deployment Utility'))); })).said, /Runs the rule/);
});

const named = (type: string, name: string, object: object = {}, id?: string) => item(type, name, { name, ...object }, id);
const fixed = (name: string) => named('TRANSFORM', name, { type: 'static', attributes: { value: 'x' } });
const uses = (id: string) => ({ type: 'reference', attributes: { id } });
const ref = (type: string, name: string, id: string) => ({ type, name, id });
const FORM = '5d3f7a10-0000-4000-8000-0000000000f2', GROUP = '5d3f7a10-0000-4000-8000-0000000000a1';

test('what an object needs may come in the same deployment, in any order: nothing is blocked, all of it is deployed, verified and rolled back', async () => {
  const rule = named('CONNECTOR_RULE', 'Build', { type: 'BuildMap', sourceCode: { version: '1.0', script: 'return null;' } });
  const cases: [string, ReturnType<typeof item>[]][] = [
    ['a create policy, its transform and what that transform uses', [fixed('A2'), named('TRANSFORM', 'A1', { type: 'lower', attributes: { input: uses('A2') } }), source(policy(uses('A1')))]],
    ['a policy whose transform reads the same source', [source(policy(uses('Dept'))), named('TRANSFORM', 'Dept', { type: 'accountAttribute', attributes: { sourceName: 'Acme CRM', attributeName: 'd' } })]],
    ['a rule named in the connection, before the source and in the policy', [rule, source({ ...policy({ type: 'rule', attributes: { name: 'Build' } }), connectorAttributes: { buildMapRule: 'Build' }, beforeProvisioningRule: ref('RULE', 'Build', 'r1') })]],
    ['an identity profile, its source and its transform', [fixed('Mail'), source({ features: [] }), named('IDENTITY_PROFILE', 'P', { authoritativeSource: ref('SOURCE', 'Acme CRM', 'S1'), identityAttributeConfig: { enabled: true, attributeTransforms: [{ identityAttributeName: 'email', transformDefinition: uses('Mail') }] } })]],
    ['a role, its access profile, its source and its approvers', [source({ features: [] }), named('GOVERNANCE_GROUP', 'G', {}, GROUP), named('ACCESS_PROFILE', 'Ap', { enabled: false, source: ref('SOURCE', 'Acme CRM', 'S1'), entitlements: [] }, 'ap1'),
      named('ROLE', 'Ro', { enabled: false, requestable: true, accessProfiles: [ref('ACCESS_PROFILE', 'Ap', 'ap1')], entitlements: [], accessRequestConfig: { approvalSchemes: [{ approverType: 'GOVERNANCE_GROUP', approverId: GROUP }] } })]],
    ['a workflow and its form', [named('FORM_DEFINITION', 'Ask', {}, FORM), named('WORKFLOW', 'W', { enabled: false, trigger: { type: 'EVENT', attributes: { id: 'e' } }, definition: { start: 'S', steps: { S: { actionId: 'sp:forms', attributes: { formDefinitionId: FORM } } } } })]],
  ];
  for (const [what, items] of cases) for (const turned of [false, true]) {
    const env = await setup();
    try {
      for (const it of items) env.sbx.add(structuredClone(it));
      writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { source_route: true, workflow_route: true, connector_rules: true } } }));
      process.env.ISCDM_POLICY = 'policy.json';
      const keys = items.map((x) => `${x.self!.type}::${x.self!.name}`);
      writeFileSync('select.txt', `${keys.join('\n')}\n`);
      assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
      if (turned) { const b = JSON.parse(readFileSync('b.json', 'utf8')); b.objects.reverse(); writeFileSync('b.json', JSON.stringify(b)); }
      const before = Object.keys(env.prd.objects).sort();
      await cli('plan', '--bundle', 'b.json', '--run', 'runs/D', '--ticket', 'D', '--author', 'a');
      const p = JSON.parse(readFileSync('runs/D/plan.json', 'utf8'));
      assert.deepEqual(p.blockers, [], what);
      assert.equal(await cli('approve', '--run', 'runs/D', '--approver', 'b'), 0, what);
      assert.equal(await cli('apply', '--run', 'runs/D', '--actor', 'c'), 0, what);
      assert.equal(await cli('verify', '--run', 'runs/D', '--actor', 'c'), 0, `${what}: as planned afterwards`);
      for (const k of keys) assert.ok(env.prd.objects[k], `${what}: ${k}`);
      assert.equal(await cli('rollback', '--run', 'runs/D', '--actor', 'c', '--delete-added'), 0, what);
      assert.deepEqual(Object.keys(env.prd.objects).sort(), before, what);
    } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
  }
});

test('names have to match: other capitals or spaces are refused with the right spelling, and a near twin of an object is told', async () => {
  const both = (it: ReturnType<typeof item>) => (e: Env) => e.prd.add(structuredClone(it));
  const wrong = async (key: string, there: ReturnType<typeof item>, mine: ReturnType<typeof item>) => (await planOf(key, (e) => { both(there)(e); e.sbx.add(mine); })).blockers;
  assert.match(await wrong('SOURCE::Acme CRM', fixed('Make Login'), source(policy(uses('make login')))), /Names the transform "make login".* is called "Make Login" in acme: the capitals differ/);
  assert.match(await wrong('SOURCE::Acme CRM', fixed('Make Login'), source(policy(uses('Make  Login')))), /the spaces differ/);
  assert.match(await wrong('SOURCE::Acme CRM', named('CONNECTOR_RULE', 'Build Map'), source({ connectorAttributes: { buildMapRule: 'Build map' } })), /Names the rule "Build map" \(connectorAttributes\.buildMapRule\).*"Build Map"/);
  const twin = await planOf('TRANSFORM::Make Login', (e) => { e.prd.add(fixed('make login')); e.sbx.add(fixed('Make Login')); });
  assert.equal(twin.blockers, '');
  assert.match(twin.said, /TRANSFORM::Make Login is new in the target, but "make login" is there already \(the capitals differ\)/);
});

test('a rule named in the connection of a source has to be there, also in an operation of a web service', async () => {
  const of = (connectorAttributes: object) => planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source({ connectorAttributes })); });
  assert.match((await of({ buildMapRule: 'Nope' })).blockers, /Needs the rule "Nope" \(connectorAttributes\.buildMapRule\)/);
  assert.match((await of({ connectionParameters: [{ uniqueNameForEndPoint: 'Accounts', afterRule: 'After' }] })).blockers, /Needs the rule "After" \(connectorAttributes\.connectionParameters\[0\]\.afterRule\)/);
  const odd = await of({ somethingRule: 'strict' });
  assert.equal(odd.blockers, '');
  assert.match(odd.said, /"strict".* is no name of a rule there/);
  assert.match((await of({ nativeRules: ['Nope'] })).blockers, /Needs the rule "Nope" \(connectorAttributes\.nativeRules\[0\]\)/, 'the list Active Directory keeps its rules in');
  assert.equal((await of({ buildMapRule: '', useRule: 'true', mergeMapsRule: null })).blockers, '');
});

test('the owner of a source is found whatever the capitals, as the plan says; one that is missing or shared by several is told before the deploy', async () => {
  const owned = (name: string) => source({ features: [], owner: { type: 'IDENTITY', id: 'sbx-1', name } });
  const env = await setup();
  try {
    env.prd.addIdentity('7'.repeat(32), 'Riley.Stone', 'Employees', { name: 'Riley.Stone' });
    env.sbx.add(owned('riley.stone'));
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { source_route: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    writeFileSync('select.txt', 'SOURCE::Acme CRM\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/D', '--ticket', 'D', '--author', 'a'), 0);
    assert.equal(await cli('approve', '--run', 'runs/D', '--approver', 'b'), 0);
    assert.equal(await cli('apply', '--run', 'runs/D', '--actor', 'c'), 0);
    assert.equal((env.prd.objects['SOURCE::Acme CRM'].object as any).owner.id, '7'.repeat(32));
    assert.equal(await cli('verify', '--run', 'runs/D', '--actor', 'c'), 0);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
  const missing = (await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(owned('No Body')); })).blockers;
  assert.match(missing, /Needs identity "No Body" \(owner\)/);
  assert.equal(missing.split('\n').length, 1, 'said once');
  const twice = await planOf('SOURCE::Acme CRM', (e) => { for (const id of ['8', '9']) e.prd.addIdentity(id.repeat(32), 'Sam Hill', 'Employees', { name: 'Sam Hill' }); e.sbx.add(owned('Sam Hill')); });
  assert.match(twice.blockers, /owner needs identity "Sam Hill", and several people in the target have that name/);
});

test('two objects with other missing owners, one of them an additional owner: each is named, with where, and can be replaced', async () => {
  const p = await planOf('ROLE::A', (e) => {
    e.prd.addIdentity('6'.repeat(32), 'Riley Stone', 'Employees', { name: 'Riley Stone' });
    e.sbx.add(named('ROLE', 'A', { enabled: false, owner: ref('IDENTITY', 'Riley Stone', 'x1'), additionalOwners: [ref('IDENTITY', 'User One', 'x2'), ref('IDENTITY', 'User Two', 'x3')], accessProfiles: [], entitlements: [] }));
  });
  for (const n of ['User One', 'User Two']) {
    assert.match(p.blockers, new RegExp(`Needs identity "${n}" \\(additionalOwners.*Change the owner or create the identity first`));
    assert.match(p.said, new RegExp(`The owner "${n}" of ROLE::A isn't in`), 'the button to choose another owner stands beside this');
  }
});

test('an attribute that a schema leaves unset is no change to one with an empty text', async () => {
  const { normalize } = await import('../src/spconfig'), { compareForDeploy } = await import('../src/drift');
  const of = (v: unknown): any => ({ version: 1, objects: [source({ schemas: [{ name: 'account', nativeObjectType: 'user', identityAttribute: v, displayAttribute: 'name' }] })] });
  assert.deepEqual(compareForDeploy(normalize(of('')), normalize(of(null))).changed, {});
  assert.equal(Object.keys(compareForDeploy(normalize(of('id')), normalize(of(''))).changed).length, 1);
});

test("what SailPoint's import check can't resolve is said in plain words, and only when the plan hasn't said it", async () => {
  const { importSaid } = await import('../src/pipeline');
  const raw = 'SOURCE: Unable to resolve reference for object [type: SOURCE, id: b8e7-1, name: Acme Gone] ({"operationType":"SOURCE"})';
  assert.deepEqual(importSaid([raw], ['Needs SOURCE "Acme Gone" (source), which is neither']), []);
  assert.deepEqual(importSaid([raw, 'Another'], []), ['The source "Acme Gone" isn\'t in the target. Something in this deployment uses it. Add it to this deployment, or create it there first. SailPoint\'s import check found this.', 'SailPoint import check: Another']);
  const policyGone = 'SOURCE: Unable to resolve reference for object [type: PASSWORD_POLICY, id: 1, name: Acme Passwords] ({})';
  assert.deepEqual(importSaid([policyGone], [], [named('PASSWORD_POLICY', 'Acme Passwords', {})]), [], 'it comes with this deployment: nobody has to add it');
  assert.equal(importSaid([policyGone], [], []).length, 1);
  const p = await planOf('ROLE::A', (e) => { e.sbx.add(named('ROLE', 'A', { enabled: false, owner: ref('IDENTITY', 'No Body', 'x'), accessProfiles: [], entitlements: [] })); });
  assert.match(p.blockers, /Needs identity "No Body"/);
  assert.match(p.said, /The owner "No Body"/, 'the button to choose another owner stands beside this');
});

test('files that give one object different ids: the name decides, wherever the id stands', async () => {
  const { fromFile, sameIds } = await import('../src/gitfiles');
  const of = (f: object) => fromFile(JSON.stringify(f), 'x.json');
  const OLD = 'b03846cad41b45a1a2c57ed2b8736dd1', NOW = '1a72d61e83e546e48faf89f453dfa424', OTHER = 'c0'.repeat(16);
  const [src, profile, flow, form] = sameIds([
    of({ type: 'SOURCE', name: 'CRM', id: NOW, object: { name: 'CRM', connectorAttributes: {} } }),
    of({ type: 'IDENTITY_PROFILE', name: 'P', references: [{ id: OLD, type: 'SOURCE', name: 'CRM' }], object: { authoritativeSource: { type: 'SOURCE', name: 'CRM' },
      identityAttributeConfig: { attributeTransforms: [{ transformDefinition: { type: 'accountAttribute', attributes: { sourceName: 'CRM', sourceId: OLD } } }] } } }),
    of({ type: 'WORKFLOW', name: 'W', references: [{ id: FORM, type: 'FORM_DEFINITION', name: 'Ask' }], object: { definition: { steps: { S: { attributes: { formDefinitionId: FORM, other: `see ${OTHER}` } } } } } }),
    of({ type: 'FORM_DEFINITION', name: 'Ask', id: GROUP, object: { name: 'Ask' } }),
  ]) as any[];
  assert.equal(src.self.id, NOW);
  assert.equal(profile.object.authoritativeSource.id, NOW);
  assert.equal(profile.object.identityAttributeConfig.attributeTransforms[0].transformDefinition.attributes.sourceId, NOW);
  assert.equal(profile.references[0].id, NOW);
  assert.equal(form.self.id, GROUP);
  assert.deepEqual(flow.object.definition.steps.S.attributes, { formDefinitionId: GROUP, other: `see ${OTHER}` });
  // No id at all in the file of the source, as when it is written by hand.
  const [bare, uses] = sameIds([of({ type: 'SOURCE', name: 'CRM', object: { name: 'CRM' } }), of({ type: 'ACCESS_PROFILE', name: 'A', object: { source: { type: 'SOURCE', name: 'CRM', id: OLD } } })]) as any[];
  assert.equal(uses.object.source.id, bare.self.id);
});

test('names SailPoint refuses are told before, held back quickly, and what was written and needs them is no success', async () => {
  const env = await setup();
  try {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true } }));
    process.env.ISCDM_POLICY = 'policy.json';
    const names = ['Plain 1', 'Plain 2', 'Plain 3', 'Plain 4', "Bob's word", 'Zürich', 'x'.repeat(60)];
    for (const n of names) env.sbx.add(fixed(n));
    env.sbx.add(named('TRANSFORM', 'Uses Bob', { type: 'lower', attributes: { input: uses("Bob's word") } }));
    // SailPoint imports each type for itself: a source is in before it is known that its transform is refused.
    env.sbx.add(named('SOURCE', 'Bob App', { type: 'Delimited File', connectorAttributes: {}, provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'id', transform: uses("Bob's word") }] }] }));
    env.prd.refusedOnImport = new Set(["TRANSFORM::Bob's word", 'TRANSFORM::Zürich', `TRANSFORM::${'x'.repeat(60)}`]);
    writeFileSync('select.txt', [...names, 'Uses Bob'].map((n) => `TRANSFORM::${n}`).join('\n') + '\nSOURCE::Bob App\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/N', '--ticket', 'N', '--author', 'a'), 0);
    const p = JSON.parse(readFileSync('runs/N/plan.json', 'utf8'));
    assert.deepEqual(p.cautions.filter((c: any) => c.id.startsWith('odd-name:')).map((c: any) => c.key).sort(), ["TRANSFORM::Bob's word", 'TRANSFORM::Zürich', `TRANSFORM::${'x'.repeat(60)}`].sort());
    assert.equal(await cli('approve', '--run', 'runs/N', '--approver', 'b'), 0);
    const before = env.prd.importCount;
    assert.equal(await cli('apply', '--run', 'runs/N', '--actor', 'c'), 0);
    assert.ok(env.prd.importCount - before <= 4, `imports: ${env.prd.importCount - before}`);
    const d = JSON.parse(readFileSync('runs/N/deploy.json', 'utf8'));
    assert.deepEqual(d.heldBack.map((h: any) => h.key).sort(), ["TRANSFORM::Bob's word", 'TRANSFORM::Uses Bob', 'TRANSFORM::Zürich', `TRANSFORM::${'x'.repeat(60)}`].sort());
    assert.match(d.heldBack.find((h: any) => /Bob's/.test(h.key)).reason, /doesn't take transforms with these characters in the name: '$/);
    assert.match(d.heldBack.find((h: any) => /xxx/.test(h.key)).reason, /50 characters at most; this one has 60/);
    assert.equal(await cli('verify', '--run', 'runs/N', '--actor', 'c'), 3);
    const v = JSON.parse(readFileSync('runs/N/verify.json', 'utf8'));
    assert.deepEqual(v.configCheck.needed, { "TRANSFORM::Bob's word": ['SOURCE::Bob App'] });
    const { verifyFailure } = await import('../src/words');
    assert.match(verifyFailure(v), /missing in the tenant: Transform Bob's word \(held back, and Source Bob App needs it\)/);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('an identity profile with a transform written directly into it: said before the deploy, with what to do', async () => {
  const p = await planOf('IDENTITY_PROFILE::Staff', (e) => { e.sbx.add(named('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: { enabled: true, attributeTransforms: [{ identityAttributeName: 'displayName', transformDefinition: { type: 'static', attributes: { value: 'Acme' } } }] } })); });
  assert.match(p.said, /it has a transform written directly into it: displayName \(static\)\. If SailPoint refuses that, the profile is not deployed/);
});
