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
  assert.match(lacking.blockers, /Needs TRANSFORM "Make Login" \(provisioningPolicies/);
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
  assert.match((await planOf('TRANSFORM::Dept', (e) => { e.sbx.add(reads('Gone')); })).blockers, /^TRANSFORM::Dept: Needs SOURCE "Gone", which is neither/m);
  assert.equal((await planOf('TRANSFORM::Dept', (e) => { e.sbx.add(reads('HR')); })).blockers, '');
  const rule = (name: string) => policy({ type: 'rule', attributes: { name } });
  const unseen = await planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source(rule('Make Login Rule'))); });
  assert.equal(unseen.blockers, '');
  assert.match(unseen.said, /Runs the rule "Make Login Rule"/);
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
  assert.match(await wrong('SOURCE::Acme CRM', fixed('Make Login'), source(policy(uses('make login')))), /Names TRANSFORM "make login".* is called "Make Login" in acme: the capitals differ/);
  assert.match(await wrong('SOURCE::Acme CRM', fixed('Make Login'), source(policy(uses('Make  Login')))), /the spaces differ/);
  assert.match(await wrong('SOURCE::Acme CRM', named('CONNECTOR_RULE', 'Build Map'), source({ connectorAttributes: { buildMapRule: 'Build map' } })), /Names RULE "Build map" \(connectorAttributes\.buildMapRule\).*"Build Map"/);
  const twin = await planOf('TRANSFORM::Make Login', (e) => { e.prd.add(fixed('make login')); e.sbx.add(fixed('Make Login')); });
  assert.equal(twin.blockers, '');
  assert.match(twin.said, /TRANSFORM::Make Login is created as a new object, but the target has "make login" already: the capitals differ/);
});

test('a rule named in the connection of a source has to be there, also in an operation of a web service', async () => {
  const of = (connectorAttributes: object) => planOf('SOURCE::Acme CRM', (e) => { e.sbx.add(source({ connectorAttributes })); });
  assert.match((await of({ buildMapRule: 'Nope' })).blockers, /Needs RULE "Nope" \(connectorAttributes\.buildMapRule\)/);
  assert.match((await of({ connectionParameters: [{ uniqueNameForEndPoint: 'Accounts', afterRule: 'After' }] })).blockers, /Needs RULE "After" \(connectorAttributes\.connectionParameters\[0\]\.afterRule\)/);
  const odd = await of({ somethingRule: 'strict' });
  assert.equal(odd.blockers, '');
  assert.match(odd.said, /"strict".* looks like the name of a rule/);
  assert.equal((await of({ buildMapRule: '', useRule: 'true', mergeMapsRule: null })).blockers, '');
});
