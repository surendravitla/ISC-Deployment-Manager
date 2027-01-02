/** Every feature that deploys a kind of object: off it blocks the plan, on it is planned, deployed, verified and rolled back. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { setDeployInputs } from '../src/coverage';
import { FEATURES } from '../src/extras';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { main } from '../src/cli';
import { withTargetsOwn } from '../src/extratypes';
import { freePriorities, sayOnce, writtenBefore } from '../src/pipeline';
import { withOwnerOf } from '../src/objectapi';
import { IscError } from '../src/client';
import { whatWasDeployed } from '../src/lifecycle';
import { normalize, sourcesWithDetails, withoutHistory } from '../src/spconfig';
import { compareForDeploy } from '../src/drift';
import { Env, setup } from './helpers';

let said: string[] = [];
const cli = (...a: string[]) => { said = []; return main(a, (t) => said.push(t), (t) => said.push(t)); };

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const x = (t: FakeTenant) => (t as any).ext;

interface Case {
  feature: string; key: string; name: string;
  /** Puts it in the sandbox (and in the target, when it is changed rather than added). */
  prepare: () => void;
  /** What the target holds that this case is about. */
  read: () => unknown;
  inputs?: object;
  highRisk?: boolean;
  /** A setting the plan needs besides the switch. */
  more?: object;
  /** What a rollback leaves when it can't take an addition away. */
  stays?: boolean;
}
const single = (name: string, change: object) => ({ prepare: () => { Object.assign(x(env.sbx).singletons[name], change); }, read: () => x(env.prd).singletons[name] });
const pair = (type: string, name: string, sbx: any, prd: any) => ({
  prepare: () => { env.sbx.add(item(type, name, sbx, 'SBX-1')); if (prd) env.prd.add(item(type, name, prd, 'PRD-1')); },
  read: () => { const o = env.prd.objects[`${type}::${name}`]?.object; if (!o) return null; const c: any = { ...o }; delete c.id; return c; },
});
const detail = (where: 'attrSync' | 'ncd' | 'machineClassification', sbx: object, prd: object) => ({
  prepare: () => { x(env.sbx)[where]['SBX-HR'] = sbx; x(env.prd)[where]['PRD-HR'] = prd; },
  read: () => { const c: any = { ...x(env.prd)[where]['PRD-HR'] }; delete c.source; return c; },
});

const subtype = (sourceId: string, displayName: string) => ({ id: `${sourceId}-bot`, sourceId, technicalName: 'bot', displayName, description: 'Acme bots', type: 'MACHINE', systemManaged: false });
const subtypes = () => (x(env.prd).machineSubtypes ?? []).map((s: any) => ({ sourceId: s.sourceId, technicalName: s.technicalName, displayName: s.displayName, description: s.description }));
const mapping = (sourceId: string, attributeName: string) => ({ target: { type: 'IDENTITY', attributeName: 'businessApplication', sourceId }, transformDefinition: { type: 'accountAttribute', attributes: { name: sourceId, sourceName: 'HR', attributeName } } });
const mappings = () => { const l = (x(env.prd).machineMappings['PRD-HR'] ?? []).filter((m: any) => m.target.attributeName !== 'nativeIdentity'); assert.ok(!JSON.stringify(l).includes('SBX-HR'), 'the source is the target\'s own'); return structuredClone(l); };
const template = (subject: string) => ({ key: 'access_request', medium: 'EMAIL', locale: 'en', name: 'Access request', subject, body: 'Hello' });
const CASES: Case[] = [
  { feature: 'org_settings', name: 'session settings', key: 'ORG_CONFIG::Session', ...single('session-config', { maxIdleTime: 30 }) },
  { feature: 'org_settings', name: 'lockout settings', key: 'ORG_CONFIG::Lockout', ...single('lockout-config', { maximumAttempts: 9 }) },
  { feature: 'org_settings', name: 'password settings', key: 'ORG_CONFIG::Password settings', ...single('password-org-config', { digitTokenLength: 8 }) },
  { feature: 'org_settings', name: 'public identities', key: 'ORG_CONFIG::Public identities', ...single('public-identities-config', { attributes: [{ key: 'department', name: 'Department' }] }) },
  { feature: 'org_sign_in', name: 'sign-in provider', key: 'ORG_CONFIG::Sign-in provider', ...single('service-provider-config', { enabled: true }), inputs: { signInAck: 'acme' }, highRisk: true },
  { feature: 'org_network', name: 'network allow list', key: 'ORG_CONFIG::Network', ...single('network-config', { range: ['203.0.113.0/24'], whitelisted: true }), inputs: { confirmAddress: true }, highRisk: true, more: { network_address: '203.0.113.7' } },
  { feature: 'access_request_settings', name: 'access request settings', key: 'ACCESS_REQUEST_CONFIG::Access request settings', ...single('access-request-config', { autoApprovalEnabled: true }) },
  { feature: 'branding', name: 'branding, changed', key: 'BRANDING_CONFIG::Acme', ...pair('BRANDING_CONFIG', 'Acme', { name: 'Acme', productName: 'Acme One', navigationColor: '011E64' }, { name: 'Acme', productName: 'Acme Access', navigationColor: '222222' }) },
  { feature: 'notification_templates', name: 'notification template, changed', key: 'NOTIFICATION_TEMPLATE::access_request (EMAIL, en)', ...pair('NOTIFICATION_TEMPLATE', 'access_request (EMAIL, en)', template('New'), template('Old')) },
  { feature: 'notification_templates', name: 'notification template, new', key: 'NOTIFICATION_TEMPLATE::access_request (EMAIL, en)', ...pair('NOTIFICATION_TEMPLATE', 'access_request (EMAIL, en)', template('New'), null) },
  { feature: 'password_policies', name: 'password policy, changed', key: 'PASSWORD_POLICY::Acme Policy', ...pair('PASSWORD_POLICY', 'Acme Policy', { name: 'Acme Policy', minLength: 14 }, { name: 'Acme Policy', minLength: 8 }) },
  { feature: 'password_policies', name: 'password policy, new', key: 'PASSWORD_POLICY::Acme Policy', ...pair('PASSWORD_POLICY', 'Acme Policy', { name: 'Acme Policy', minLength: 14 }, null) },
  { feature: 'source_details', name: 'attribute sync', key: 'SOURCE_ATTR_SYNC::HR', ...detail('attrSync', { attributes: [{ name: 'email', displayName: 'Email', enabled: true, target: 'mail' }] }, { attributes: [{ name: 'email', displayName: 'Email', enabled: false, target: 'mail' }] }) },
  { feature: 'source_details', name: 'native change detection', key: 'SOURCE_NCD::HR', ...detail('ncd', { enabled: true, operations: ['ACCOUNT_CREATED'] }, { enabled: false, operations: [] }) },
  { feature: 'source_details', name: 'schedule, changed', key: 'SOURCE_SCHEDULE::HR / ACCOUNT_AGGREGATION',
    prepare: () => { x(env.sbx).schedules['SBX-HR'] = [{ type: 'ACCOUNT_AGGREGATION', cronExpression: '0 0 2 * * ?' }]; x(env.prd).schedules['PRD-HR'] = [{ type: 'ACCOUNT_AGGREGATION', cronExpression: '0 0 5 * * ?' }]; },
    read: () => structuredClone(x(env.prd).schedules['PRD-HR']) },
  { feature: 'source_details', name: 'schedule, new', key: 'SOURCE_SCHEDULE::HR / ACCOUNT_AGGREGATION',
    prepare: () => { x(env.sbx).schedules['SBX-HR'] = [{ type: 'ACCOUNT_AGGREGATION', cronExpression: '0 0 2 * * ?' }]; },
    read: () => structuredClone(x(env.prd).schedules['PRD-HR'] ?? []) },
  { feature: 'machine_classification', name: 'machine classification, new', key: 'MACHINE_CLASSIFICATION::HR',
    prepare: () => { x(env.sbx).machineClassification['SBX-HR'] = { enabled: true, classificationMethod: 'SOURCE' }; }, read: () => x(env.prd).machineClassification['PRD-HR'] ?? null },
  { feature: 'source_details', name: 'native change detection, new', key: 'SOURCE_NCD::HR',
    prepare: () => { x(env.sbx).ncd['SBX-HR'] = { enabled: true, operations: ['ACCOUNT_CREATED'] }; }, read: () => x(env.prd).ncd['PRD-HR'] ?? null },
  { feature: 'machine_classification', name: 'machine classification', key: 'MACHINE_CLASSIFICATION::HR', ...detail('machineClassification', { enabled: true, classificationMethod: 'SOURCE' }, { enabled: false, classificationMethod: 'SOURCE' }) },
  { feature: 'machine_classification', name: 'machine account subtype, new', key: 'MACHINE_SUBTYPE::HR / bot',
    prepare: () => { x(env.sbx).machineSubtypes = [subtype('SBX-HR', 'Bot'), { ...subtype('SBX-HR', 'Service'), technicalName: 'service', systemManaged: true }]; }, read: () => subtypes() },
  { feature: 'machine_classification', name: 'machine account subtype, changed', key: 'MACHINE_SUBTYPE::HR / bot',
    prepare: () => { x(env.sbx).machineSubtypes = [subtype('SBX-HR', 'Bot')]; x(env.prd).machineSubtypes = [subtype('PRD-HR', 'Robot')]; }, read: () => subtypes() },
  { feature: 'machine_classification', name: 'machine account mappings, new', key: 'MACHINE_MAPPING::HR',
    prepare: () => { x(env.sbx).machineMappings['SBX-HR'] = [mapping('SBX-HR', 'owner')]; }, read: () => mappings() },
  { feature: 'machine_classification', name: 'machine account mappings, changed', key: 'MACHINE_MAPPING::HR',
    prepare: () => { x(env.sbx).machineMappings['SBX-HR'] = [mapping('SBX-HR', 'owner')]; x(env.prd).machineMappings['PRD-HR'] = [mapping('PRD-HR', 'manager')]; }, read: () => mappings() },
  { feature: 'machine_classification', name: 'machine account mappings without the published address, new', key: 'MACHINE_MAPPING::HR',
    prepare: () => { x(env.prd).mappingsPut = false; x(env.sbx).machineMappings['SBX-HR'] = [mapping('SBX-HR', 'owner')]; }, read: () => mappings() },
  { feature: 'machine_classification', name: 'machine account mappings without the published address, changed', key: 'MACHINE_MAPPING::HR',
    prepare: () => { x(env.prd).mappingsPut = false; x(env.sbx).machineMappings['SBX-HR'] = [mapping('SBX-HR', 'owner')]; x(env.prd).machineMappings['PRD-HR'] = [mapping('PRD-HR', 'manager')]; }, read: () => mappings() },
];

const policyOf = (c: Case, on: boolean) => ({ checks: { verify_wait_seconds: 0 }, extras: { features: { [c.feature]: on }, ...(c.more ?? {}) } });
async function plan(c: Case, ticket: string, on: boolean): Promise<number> {
  writeFileSync('policy.json', JSON.stringify(policyOf(c, on)));
  process.env.ISCDM_POLICY = 'policy.json';
  return cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--author', 'test-author', '--canaries', 'canaries.txt');
}

for (const c of CASES) {
  test(`${c.feature}, ${c.name}: off, on, deploy, verify, roll back`, async () => {
    try {
      c.prepare();
      writeFileSync('policy.json', JSON.stringify(policyOf(c, true)));
      process.env.ISCDM_POLICY = 'policy.json';
      writeFileSync('select.txt', `${c.key}\n`);
      assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
      assert.equal(json('bundle.json').objects.length, 1);
      const before = structuredClone(c.read());

      assert.equal(await plan(c, 'OFF', false), 1);
      const off = json('runs/OFF/plan.json');
      const label = FEATURES.find((f) => f.id === c.feature)!.label;
      assert.ok(off.blockers.some((b: string) => b.includes(c.key) && b.includes(label)), off.blockers.join(' | '));
      assert.equal(await cli('approve', '--run', 'runs/OFF', '--approver', 'test-approver').then((n) => n || cli('apply', '--run', 'runs/OFF', '--actor', 'test-deployer')), 1);
      assert.deepEqual(c.read(), before, 'nothing is written while it is off');

      assert.equal(await plan(c, 'ON', true), 0, json('runs/ON/plan.json').blockers.join(' | '));
      const p = json('runs/ON/plan.json');
      assert.deepEqual([...p.adds, ...Object.keys(p.modifies)], [c.key]);
      if (c.highRisk) assert.equal(p.risk.level, 'high');
      assert.equal(await cli('approve', '--run', 'runs/ON', '--approver', 'test-approver'), 0);
      if (c.inputs) {
        assert.equal(await cli('apply', '--run', 'runs/ON', '--actor', 'test-deployer'), 1, 'needs the confirmation');
        assert.deepEqual(c.read(), before);
        setDeployInputs('ON', c.inputs as any);
      }
      assert.equal(await cli('apply', '--run', 'runs/ON', '--actor', 'test-deployer'), 0, said.join(' | '));
      assert.notDeepEqual(c.read(), before, 'it is written');
      assert.equal(await cli('verify', '--run', 'runs/ON', '--actor', 'test-deployer'), 0, said.join(' | '));
      // Planned again, there is nothing left to do.
      await plan(c, 'AGAIN', true);
      const again = json('runs/AGAIN/plan.json');
      assert.deepEqual([...again.adds, ...Object.keys(again.modifies)], [], 'nothing left to deploy');

      if (c.inputs) setDeployInputs('ON', c.inputs as any);
      assert.equal(await cli('rollback', '--run', 'runs/ON', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0, said.join(' | '));
      if (!c.stays) assert.deepEqual(c.read(), before, 'the rollback puts it back');
      // On a tenant with hundreds of sources, only the deployment's own source is asked for its details.
      assert.deepEqual(env.prd.calls.filter((x) => /sources\/.*PRD-AD\/(schedules|attribute-sync|native-change|classification)/.test(x)), []);
    } finally { delete process.env.ISCDM_POLICY; }
  });
}

test('fields that belong to a tenant stay the target\'s own, also deep inside a setting, and are no change on a plan', async () => {
  const details = (who: string, bind: string) => [{ role: 'SAASIDPCONNECTOR', entityId: `https://${who}.acme.example`, cert: `${who}-cert`, loginUrlPost: `https://${who}.acme.example/sso`, certificateName: `${who} certificate`, nameId: bind }, { role: 'SAASLOGIN', entityId: `sp-${who}`, alias: bind }];
  Object.assign(x(env.sbx).singletons['service-provider-config'], { bypassIdp: true, federationProtocolDetails: details('sandbox', 'new') });
  Object.assign(x(env.prd).singletons['service-provider-config'], { federationProtocolDetails: details('target', 'old').reverse() });
  Object.assign(x(env.sbx).singletons['access-request-config'], { approvalReminderAndEscalationConfig: { daysUntilEscalation: 5, fallbackApproverRef: { type: 'IDENTITY', id: 'SBX-U', name: 'Sandbox Person' } } });
  Object.assign(x(env.prd).singletons['access-request-config'], { approvalReminderAndEscalationConfig: { daysUntilEscalation: 9, fallbackApproverRef: { type: 'IDENTITY', id: 'PRD-U', name: 'Target Person' } } });
  const pol = JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { org_sign_in: true, access_request_settings: true } } });
  writeFileSync('policy.json', pol);
  process.env.ISCDM_POLICY = 'policy.json';
  const run = async (t: string) => cli('plan', '--bundle', 'bundle.json', '--run', `runs/${t}`, '--ticket', t, '--author', 'test-author', '--canaries', 'canaries.txt');
  try {
    writeFileSync('select.txt', 'ORG_CONFIG::Sign-in provider\nACCESS_REQUEST_CONFIG::Access request settings\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await run('N1'), 0, json('runs/N1/plan.json').blockers.join(' | '));
    const shown = JSON.stringify(json('runs/N1/plan.json').modifies);
    assert.ok(!shown.includes('sandbox') && !shown.includes('Sandbox Person'), shown);
    assert.equal(await cli('approve', '--run', 'runs/N1', '--approver', 'test-approver'), 0);
    setDeployInputs('N1', { signInAck: 'acme' } as any);
    assert.equal(await cli('apply', '--run', 'runs/N1', '--actor', 'test-deployer'), 0, said.join(' | '));
    const got = x(env.prd).singletons['service-provider-config'].federationProtocolDetails;
    assert.deepEqual(got, details('target', 'old').reverse(), 'everything about the identity provider stays the target\'s own');
    assert.equal(x(env.prd).singletons['service-provider-config'].bypassIdp, true);
    const esc = x(env.prd).singletons['access-request-config'].approvalReminderAndEscalationConfig;
    assert.deepEqual([esc.daysUntilEscalation, esc.fallbackApproverRef.name], [5, 'Target Person']);
    assert.equal(await cli('verify', '--run', 'runs/N1', '--actor', 'test-deployer'), 0, said.join(' | '));
    await run('N2');
    assert.deepEqual(json('runs/N2/plan.json').modifies, {});
  } finally { delete process.env.ISCDM_POLICY; }
});

const features = (f: object, more: object = {}) => { writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: f, ...more } })); process.env.ISCDM_POLICY = 'policy.json'; };
async function planned(ticket: string, keys: string[]): Promise<{ code: number; p: any }> {
  writeFileSync('select.txt', keys.join('\n') + '\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  const code = await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--author', 'test-author');
  return { code, p: json(`runs/${ticket}/plan.json`) };
}

test('owner_alias and entitlement_values: people and entitlements with another name in the target', async () => {
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'AD', {}, 'SBX-AD'));
  sbx.addIdentity('SBX-P', 'Pat Lee (test)', 'Employees', {}); sbx.aliases['SBX-P'] = 'plee';
  prd.addIdentity('PRD-P', 'Patricia Lee', 'Employees', {}); prd.aliases['PRD-P'] = 'plee';
  sbx.entitlements.push({ id: 'SBX-E', name: 'Readers', source: 'AD', attribute: 'memberOf', value: 'CN=Readers' });
  prd.entitlements.push({ id: 'PRD-E', name: 'Reader group', source: 'AD', attribute: 'memberOf', value: 'CN=Readers' }, { id: 'PRD-X', name: 'Readers', source: 'AD', attribute: 'memberOf', value: 'CN=Other' });
  sbx.add(item('ACCESS_PROFILE', 'Acme Read', { description: 'a', enabled: true, requestable: true, owner: { type: 'IDENTITY', id: 'SBX-P', name: 'Pat Lee (test)' },
    source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E', name: 'Readers' }] }));
  try {
    features({});
    const off = await planned('A1', ['ACCESS_PROFILE::Acme Read']);
    assert.equal(off.code, 1);
    assert.match(off.p.blockers.join(' '), /Pat Lee \(test\)/);

    features({ owner_alias: true, entitlement_values: true });
    const on = await planned('A2', ['ACCESS_PROFILE::Acme Read']);
    assert.equal(on.code, 0, on.p.blockers.join(' | '));
    assert.deepEqual(on.p.substitutions.map((s: any) => [s.path, s.from, s.to, s.value]).sort(), [
      ['entitlements[0]', 'Readers', 'Reader group', 'Matched by source, attribute and value'], ['owner', 'Pat Lee (test)', 'Patricia Lee', 'Matched by alias']]);
    assert.equal(await cli('approve', '--run', 'runs/A2', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/A2', '--actor', 'test-deployer'), 0, said.join(' | '));
    const made = prd.objects['ACCESS_PROFILE::Acme Read'].object!;
    assert.deepEqual([made.owner.id, made.entitlements[0].id], ['PRD-P', 'PRD-E']);
    const again = await planned('A3', ['ACCESS_PROFILE::Acme Read']);
    assert.deepEqual([...again.p.adds, ...Object.keys(again.p.modifies)], []);

    // Another user name in production, and the same address there.
    sbx.addIdentity('SBX-Q', 'Kim Doe (test)', 'Employees', { mail: 'kim@acme.example' }); sbx.aliases['SBX-Q'] = 'kdoe.test';
    prd.addIdentity('PRD-Q', 'Kim Doe', 'Employees', { mail: 'kim@acme.example' }); prd.aliases['PRD-Q'] = 'kdoe';
    sbx.add(item('ROLE', 'Acme Role Q', { name: 'Acme Role Q', owner: { type: 'IDENTITY', id: 'SBX-Q', name: 'Kim Doe (test)' } }));
    const mail = await planned('A5', ['ROLE::Acme Role Q']);
    assert.deepEqual(mail.p.substitutions.map((s: any) => [s.path, s.to, s.value]), [['owner', 'Kim Doe', 'Matched by email address']]);

    // Two people with the same alias: never guessed.
    prd.addIdentity('PRD-P2', 'P. Lee', 'Employees', {}); prd.aliases['PRD-P2'] = 'plee';
    delete prd.objects['ACCESS_PROFILE::Acme Read'];
    const two = await planned('A4', ['ACCESS_PROFILE::Acme Read']);
    assert.equal(two.code, 1);
    assert.match(two.p.blockers.join(' '), /2 people in acme have the alias "plee"/);
  } finally { delete process.env.ISCDM_POLICY; }
});

test('workflow_parameters: found by name in the target, and one that is missing blocks', async () => {
  const wf = (id: string, body: string) => ({ name: 'Acme Call', enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
    definition: { start: 'Call', steps: { Call: { actionId: 'sp:http', attributes: { url: 'https://hooks.acme.example', body, auth: { paramID: id }, notChosen: { paramID: '' } } }, End: { type: 'success' } } } });
  env.sbx.add(item('WORKFLOW', 'Acme Call', wf('sbx-param', 'new'), 'SBX-W')); env.prd.add(item('WORKFLOW', 'Acme Call', wf('prd-param', 'old'), 'PRD-W'));
  x(env.sbx).parameters.push({ id: 'sbx-param', name: 'Hook key', type: 'SECRET' });
  try {
    features({ workflow_route: true, workflow_parameters: true });
    const none = await planned('W1', ['WORKFLOW::Acme Call']);
    assert.match(none.p.blockers.join(' '), /workflow parameter "Hook key", which isn't in acme/);
    assert.doesNotMatch(none.p.blockers.join(' '), /workflow parameter ""/, 'a field where nothing is chosen needs nothing');
    x(env.prd).parameters.push({ id: 'prd-param', name: 'Hook key', type: 'SECRET' });
    const { code, p } = await planned('W2', ['WORKFLOW::Acme Call']);
    assert.equal(code, 0, p.blockers.join(' | '));
    assert.equal(await cli('approve', '--run', 'runs/W2', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/W2', '--actor', 'test-deployer'), 0, said.join(' | '));
    const got = env.prd.objects['WORKFLOW::Acme Call'].object!.definition.steps.Call.attributes;
    assert.deepEqual([got.auth.paramID, got.body], ['prd-param', 'new']);
  } finally { delete process.env.ISCDM_POLICY; }
});

test('a field kept inside a list goes by the entry it belongs to, not by its place', () => {
  const got = withTargetsOwn({ l: [{ role: 'A', url: 'mine-a', mode: 1 }, { role: 'B', url: 'mine-b' }] }, { l: [{ role: 'B', url: 'theirs-b' }, { role: 'A', url: 'theirs-a', mode: 0 }] }, ['l[*].url']);
  assert.deepEqual(got, { l: [{ role: 'A', url: 'theirs-a', mode: 1 }, { role: 'B', url: 'theirs-b' }] });
});

test('who made a workflow is no reference, and a missing person is said once, with the reason', () => {
  const who = { type: 'IDENTITY', name: 'Left Long Ago' };
  const wf: any = { version: 1, self: { type: 'WORKFLOW', id: 'w', name: 'W' }, object: { name: 'W', creator: who, modifiedBy: who, owner: { type: 'IDENTITY', name: 'Acme Owner' } } };
  assert.deepEqual(Object.keys(withoutHistory(wf).object as object), ['name', 'owner']);
  const why = 'WORKFLOW::W: the person "Acme Owner" (owner) wasn\'t matched: nobody in acme has the alias "acme.owner".';
  assert.deepEqual(sayOnce([
    'WORKFLOW::W: Needs identity "Acme Owner" (owner), who doesn\'t exist in acme. Change the owner or create the identity first.',
    why,
    'Deploy check: WORKFLOW::W: owner needs identity "Acme Owner", which wasn\'t found in the target.',
    'Something else',
  ]), [why, 'Something else']);
  // Three checks see the same thing: one line for each object, with everything it needs from the source.
  const ent = (e: string) => `ACCESS_PROFILE::Pay: the entitlement "${e}" (entitlements[0]) wasn't matched: source "Acme AD" isn't in acme yet. Aggregate its source, or take the entitlement off.`;
  assert.deepEqual(sayOnce(['ACCESS_PROFILE::Pay: Needs entitlement "A" from source "Acme AD", which this deployment creates. Entitlements only exist after the source\'s first aggregation: deploy the source first, aggregate, then deploy this.', ent('A'), ent('B'), 'ACCESS_PROFILE::Pay: Needs the source "Acme AD" (source), which is not in acme and not in this deployment.', 'ACCESS_PROFILE::Pay: Needs entitlement "B" (entitlements[1]), which doesn\'t exist in acme.', 'Deploy check: ACCESS_PROFILE::Pay: source needs source "Acme AD", which wasn\'t found in the target.', 'Something else'], new Set(['SOURCE::Acme AD'])),
    ['ACCESS_PROFILE::Pay: Needs the entitlements "A", "B" from source "Acme AD", which this deployment creates. Entitlements exist only after the first aggregation of their source: deploy the source first, aggregate it, then deploy this.', 'Something else']);
  const at = 'SOURCE::S (cluster.name) holds the placeholder VA_CLUSTER, which has no value for acme.';
  assert.deepEqual(sayOnce(['SOURCE::S: Needs virtual appliance cluster "%%VA_CLUSTER%%", which acme doesn\'t have.', 'SOURCE::S: needs virtual appliance cluster "%%VA_CLUSTER%%" (cluster), which acme doesn\'t have.', at]), [at]);
  const there = 'SOURCE::S: needs virtual appliance cluster "Old" (cluster), which acme doesn\'t have. Clusters there: New.';
  assert.deepEqual(sayOnce(['SOURCE::S: Needs virtual appliance cluster "Old", which acme doesn\'t have.', there]), [there]);
});

test('details are read for the sources of a deployment only; what was imported counts as written before a pause', () => {
  assert.deepEqual([...sourcesWithDetails(['SOURCE::HR', 'SOURCE_SCHEDULE::Acme / East / ACCOUNT_AGGREGATION', 'SOURCE_NCD::AD', 'DELETE::SOURCE_SCHEDULE::Old / GROUP_AGGREGATION', 'ROLE::Staff'])].filter((n) => ['hr', 'acme / east', 'ad', 'old', 'staff'].includes(n)).sort(), ['acme / east', 'ad', 'hr', 'old']);
  assert.deepEqual(writtenBefore({ importDone: { imported: ['TRANSFORM::A'] }, written: [{ key: 'ROLE::B', action: 'created', id: '1' }, { key: 'ROLE::C', action: 'unchanged', id: '2' }] } as any), ['imported TRANSFORM::A', 'created ROLE::B']);
});

test('the message after a deploy counts the objects, not the ways they went', () => {
  const objects = [{ key: 'ROLE::B', action: 'created', id: '1' }, { key: 'ROLE::C', action: 'updated', id: '2' }, { key: 'ROLE::D', action: 'unchanged', id: '3' }];
  assert.equal(whatWasDeployed({ adds: ['TRANSFORM::A', 'ROLE::B'] }, { imported: ['TRANSFORM::A'], objects, heldBack: [{ key: 'WORKFLOW::E', reason: 'off' }] } as any), '2 objects were created and 1 was changed. 1 object was held back and not deployed.');
  assert.equal(whatWasDeployed({ adds: Array.from({ length: 1000 }, (_, i) => `TRANSFORM::${i}`) }, { imported: Array.from({ length: 1000 }, (_, i) => `TRANSFORM::${i}`) } as any), '1,000 objects were created.');
});

test('a person written with other capitals, counts of SailPoint and a mode it fills in are no change', () => {
  const doc = (objects: any[]) => ({ version: 1, objects }) as any;
  const it = (type: string, object: any) => ({ version: 1, self: { type, name: object.name }, object });
  const file = doc([
    it('ROLE', { name: 'Acme Staff', owner: { type: 'IDENTITY', name: 'avery.acme' }, additionalOwners: [{ type: 'IDENTITY', name: 'blake.boss' }, { type: 'IDENTITY', name: 'casey.cook' }] }),
    it('GOVERNANCE_GROUP', { name: 'Acme Reviewers', owner: { type: 'IDENTITY', name: 'avery.acme' } }),
    it('WORKFLOW', { name: 'Acme Joiner', trigger: { type: 'EVENT', attributes: { id: 'x' } } }),
  ]);
  const there = doc([
    it('ROLE', { name: 'Acme Staff', owner: { type: 'IDENTITY', name: 'Avery.Acme' }, additionalOwners: [{ type: 'IDENTITY', name: 'Casey.Cook' }, { type: 'IDENTITY', name: 'Blake.Boss' }] }),
    it('GOVERNANCE_GROUP', { name: 'Acme Reviewers', owner: { type: 'IDENTITY', name: 'Avery.Acme' }, memberCount: 0, connectionCount: 4 }),
    it('WORKFLOW', { name: 'Acme Joiner', trigger: { type: 'EVENT', attributes: { id: 'x' }, mode: 'advanced' } }),
  ]);
  assert.deepEqual(compareForDeploy(normalize(file), normalize(there)).changed, {});
  there.objects[0].object.owner.name = 'Blake.Boss';
  assert.deepEqual(Object.keys(compareForDeploy(normalize(file), normalize(there)).changed), ['ROLE::Acme Staff'], 'another person is still a change');
});

test('identity profiles: a priority that is taken in the target becomes a free one, or stays the target\'s own', () => {
  const p = (name: string, priority: number) => ({ version: 1, self: { type: 'IDENTITY_PROFILE', name }, object: { name, priority } });
  const there = { objects: [p('Acme Staff', 10), p('Acme Partners', 20), p('Acme Vendors', 30)] } as any;
  const r = freePriorities({ objects: [p('Acme New', 10), p('Acme Vendors', 20), p('Acme Other', 40)] } as any, there, 'acme');
  assert.deepEqual(r.bundle.objects.map((o: any) => o.object.priority), [50, 30, 40]);
  assert.deepEqual(r.applied.map((a) => [a.key, a.from, a.to, a.value]), [['IDENTITY_PROFILE::Acme New', '10', '50', 'Taken by "Acme Staff"'], ['IDENTITY_PROFILE::Acme Vendors', '20', '30', 'Taken by "Acme Partners"']]);
  assert.equal(r.cautions.length, 1);
  assert.match(r.cautions[0].text, /gets priority 50 in acme: "Acme Staff" has 10 there/);
  assert.deepEqual(freePriorities({ objects: [p('Acme Staff', 10)] } as any, there, 'acme').applied, [], 'its own is no conflict');
});

test('a workflow owner refused for the name is sent by id alone', async () => {
  const sent: any[] = [];
  const send = async (b: any) => { sent.push(b.owner); if (b.owner.name) throw new IscError('Create workflow -> HTTP 400: {"message":"owner.name does not match the name of owner.id"}', 400); return 'made'; };
  assert.equal(await withOwnerOf({ name: 'Acme', owner: { type: 'IDENTITY', id: 'i1', name: 'Avery' } }, send), 'made');
  assert.deepEqual(sent, [{ type: 'IDENTITY', id: 'i1', name: 'Avery' }, { type: 'IDENTITY', id: 'i1' }]);
  await assert.rejects(withOwnerOf({ owner: { type: 'IDENTITY', id: 'i1' } }, async () => { throw new IscError('other', 400); }), /other/);
});

test('a notification template of another language is refused: SailPoint would save it over the English one', async () => {
  const english = template('Ours');
  env.prd.add(item('NOTIFICATION_TEMPLATE', 'access_request (EMAIL, en)', english, 'PRD-T'));
  env.sbx.add(item('NOTIFICATION_TEMPLATE', 'access_request (EMAIL, fr)', { ...template('Demande'), locale: 'fr' }, 'SBX-T'));
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { notification_templates: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    writeFileSync('select.txt', 'NOTIFICATION_TEMPLATE::access_request (EMAIL, fr)\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0, said.join(' | '));
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/FR', '--ticket', 'FR', '--author', 'test-author', '--canaries', 'canaries.txt'), 1);
    assert.match(json('runs/FR/plan.json').blockers.join(), /keeps notification templates in English only.*language "fr".*Take it out/);
    assert.equal((env.prd.objects['NOTIFICATION_TEMPLATE::access_request (EMAIL, en)'].object as any).subject, 'Ours');
  } finally { delete process.env.ISCDM_POLICY; }
});

test('machine accounts in a tenant without the license: the plan says so', async () => {
  try {
    x(env.sbx).machineSubtypes = [subtype('SBX-HR', 'Bot')]; x(env.prd).machineSubtypes = null;
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { machine_classification: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    writeFileSync('select.txt', 'MACHINE_SUBTYPE::HR / bot\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/NOLIC', '--ticket', 'NOLIC', '--author', 'test-author', '--canaries', 'canaries.txt'), 1);
    assert.match(json('runs/NOLIC/plan.json').blockers.join(' '), /doesn't offer machine accounts/);
  } finally { delete process.env.ISCDM_POLICY; }
});
