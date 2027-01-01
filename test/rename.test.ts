// One object of a tenant gets another name: every text that has the old one changes with it, and a rollback gives it back.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decide, getDeployment, startDeploy, startPlan, startRollback } from '../src/engine';
import { clearGroupCache } from '../src/roles';
import { waitForJob } from '../src/jobs';
import { Names, pairsFor, rememberPairs, renameInPairs } from '../src/names';
import { compare, compareForDeploy } from '../src/drift';
import { namesAsTheyAre, normalize } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (n: string) => ({ name: n, identityId: `id-${n}` }), one = (n: string) => ({ groups: [], users: [n] });
const policy = (on = true) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0, import_preview: false }, roles: { admins: one('admin'), authors: one('author'), approvers: { groups: [], users: ['approver', 'approver2'] }, deployers: one('deployer') }, extras: { features: { rename_objects: on, source_details: true, applications: true, password_policies: true } } }));
const owner = { type: 'IDENTITY', id: 'a'.repeat(32), name: 'Acme User 1' };
beforeEach(async () => {
  env = await setup(); clearGroupCache(); mkdirSync(join(env.dir, 'data'), { recursive: true }); policy();
  const p = env.prd, ref = (type: string, name: string) => ({ type, id: p.objects[`${type}::${name}`].self!.id, name });
  p.add(item('SOURCE', 'HR_Database', { name: 'HR_Database', owner, connectorAttributes: { cloudDisplayName: 'HR_Database', cloudIdentityProfileName: 'Employees' } }));
  p.add(item('TRANSFORM', 'Mail', { name: 'Mail', type: 'accountAttribute', attributes: { sourceName: 'HR_Database', attributeName: 'mail' } }));
  p.add(item('IDENTITY_PROFILE', 'Employees', { name: 'Employees', priority: 30, authoritativeSource: ref('SOURCE', 'HR_Database'), identityAttributeConfig: { enabled: true, attributeTransforms: [{ identityAttributeName: 'email', transformDefinition: { type: 'reference', attributes: { id: 'Mail' } } }] } }));
  p.add(item('ACCESS_PROFILE', 'Read', { name: 'Read', description: 'Read', enabled: false, requestable: false, entitlements: [], owner, source: ref('SOURCE', 'HR_Database') }));
  p.add(item('WORKFLOW', 'Hello', { name: 'Hello', owner, enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'End', steps: { Say: { type: 'action', attributes: { text: 'New in HR_Database' } }, End: { type: 'success' } } } }));
});
afterEach(async () => { await env.stop(); });
const ok = async (job: { id: string }) => { const d = await waitForJob(o().dataDir, job.id); assert.equal(d.status, 'succeeded', d.error); return d; };
const plan = async (key: string, to: string, more: object = {}) => { const j = await startPlan(o(), who('author'), { ticket: 'R1', title: 'R1', keys: [], canaries: [], rename: { key, to }, ...more } as any); const d = await waitForJob(o().dataDir, j.id); return { id: j.deploymentId, error: d.error, d: d.status === 'succeeded' ? await getDeployment(o(), j.deploymentId, who('author')) : null }; };
const obj = (k: string) => env.prd.objects[k]?.object as any;

test('a source gets another name with every text that names it, and the old one back', async () => {
  rememberPairs(o().dataDir, env.prd.name, [{ type: 'SOURCE', from: 'HR-Test', fromId: '1'.repeat(32), to: 'HR_Database', toId: env.prd.objects['SOURCE::HR_Database'].self!.id!, at: '' }]);
  const a = await plan('SOURCE::HR_Database', 'SIRH'), p = a.d!.plan;
  assert.deepEqual([p.adds, Object.keys(p.modifies).sort()], [[], ['SOURCE::SIRH', 'TRANSFORM::Mail']], a.error);
  assert.deepEqual(p.modifies['SOURCE::SIRH'][0], { path: 'name', target: 'HR_Database', bundle: 'SIRH' });
  assert.deepEqual([p.rename!.byId, p.rename!.feeds], [{ IDENTITY_PROFILE: 1, ACCESS_PROFILE: 1 }, [{ name: 'Employees' }]]);
  assert.match(p.cautions!.map((c) => c.text).join('\n'), /come from the source HR_Database, through the identity profile Employees[\s\S]*hidden name for this source/);
  assert.deepEqual(p.nameQuestions!.map((q) => [q.kind, q.key]), [['text', 'WORKFLOW::Hello']]);
  assert.match((p.blockers ?? []).join('|'), /^WORKFLOW::Hello has the name "HR_Database" in a text \(definition\.steps\.Say\.attributes\.text\)\. In .* the name is "SIRH"[^|]*$/);
  assert.match(JSON.stringify(p.approvalRequirements), /"name":"Approval","level":1,"count":1/);
  assert.match((await getDeployment(o(), a.id, who('approver'))).inBrief.lines[0].text, /No one gets or loses access\. (\d+ )?[Pp]eople come from this source\./);
  assert.ok(obj('SOURCE::HR_Database'), 'a plan changes nothing');
  const b = await plan('SOURCE::HR_Database', 'SIRH', { replace: a.id, nameAnswers: { [p.nameQuestions![0].id]: 'yes' } });
  assert.deepEqual(Object.keys(b.d!.plan.modifies).sort(), ['SOURCE::SIRH', 'TRANSFORM::Mail', 'WORKFLOW::Hello'], b.error);
  assert.deepEqual(b.d!.plan.blockers ?? [], []);
  await decide(o(), a.id, who('approver'), 'approve');
  await ok(await startDeploy(o(), a.id, who('deployer')));
  assert.deepEqual([!!obj('SOURCE::HR_Database'), obj('SOURCE::SIRH').name, obj('TRANSFORM::Mail').attributes.sourceName, obj('WORKFLOW::Hello').definition.steps.Say.attributes.text, obj('IDENTITY_PROFILE::Employees').authoritativeSource.name], [false, 'SIRH', 'SIRH', 'New in SIRH', 'SIRH']);
  assert.equal(pairsFor(o().dataDir, env.prd.name)[0].to, 'SIRH', 'still the same as the one in the sandbox');
  await ok(await startRollback(o(), a.id, who('deployer'), 'x'));
  assert.deepEqual([!!obj('SOURCE::SIRH'), obj('SOURCE::HR_Database').name, obj('TRANSFORM::Mail').attributes.sourceName, obj('WORKFLOW::Hello').definition.steps.Say.attributes.text], [false, 'HR_Database', 'HR_Database', 'New in HR_Database']);
});

test('a source with a schedule and change detection: they stay what they are, and nothing is made a second time', async () => {
  const s = JSON.parse(readFileSync(o().policyPath, 'utf8')); ((s.extras ??= {}).features ??= {}); s.extras.features.source_details = true; s.extras.features.source_route = true; writeFileSync(o().policyPath, JSON.stringify(s));
  const id = env.prd.objects['SOURCE::HR_Database'].self!.id!;
  (env.prd as any).ext.schedules[id] = [{ type: 'ACCOUNT_AGGREGATION', cronExpression: '0 0 5 1 1 ?' }]; (env.prd as any).ext.ncd[id] = { enabled: true, operations: ['ACCOUNT_UPDATED'] };
  const a = await plan('SOURCE::HR_Database', 'SIRH'), p = a.d!.plan;
  assert.deepEqual([p.adds, Object.keys(p.modifies).sort()], [[], ['SOURCE::SIRH', 'TRANSFORM::Mail']], a.error);
});

test('an object that was never deployed from here is still found after a rename, by the name it had', async () => {
  const id = env.prd.objects['SOURCE::HR_Database'].self!.id!, rules = [{ type: 'SOURCE', from: 'HR Sandbox', names: { production: 'HR_Database' } }, { type: '', from: '*-NonProd', names: { production: '*-Prod' } }], known = { rules, tenants: ['production', 'x'], at: '' };
  const pair = (type: string, toId: string, name: string, to: string) => { renameInPairs(o().dataDir, 'x', toId, to, { ...known, type, name }); return pairsFor(o().dataDir, 'x').find((p) => p.toId === toId)!; };
  assert.deepEqual(pair('SOURCE', id, 'HR_Database', 'SIRH'), { type: 'SOURCE', from: 'HR Sandbox', fromId: '', to: 'SIRH', toId: id, at: '' });
  assert.deepEqual([pair('ROLE', '2', 'Viewer-Prod', 'Reader').from, pair('ROLE', '2', 'Reader', 'Reader 2').to, pairsFor(o().dataDir, 'x').find((p) => p.toId === '2')!.guess], ['Viewer-NonProd', 'Reader 2', true]);
  assert.equal(pair('ROLE', '3', 'Plain', 'Other').from, 'Plain');
  const names = new Names(rules, pairsFor(o().dataDir, 'x'), ['production', 'x'], { ids: new Map([[id.replace(/-/g, ''), 'SIRH'], ['2', 'Reader 2'], ['3', 'Other']]), cloud: new Set(), types: new Set(['SOURCE', 'ROLE']) });
  assert.deepEqual([names.of('SOURCE', 'HR Sandbox', 'f'.repeat(32))?.to, names.of('ROLE', 'Viewer-NonProd', 'e'.repeat(32)), names.of('ROLE', 'Plain')?.to], ['SIRH', { from: 'Viewer-NonProd', to: 'Reader 2', why: 'pair', guess: true }, 'Other']);
});

test('what can not be renamed says why; a name that is taken; a name changed since the plan', async () => {
  assert.match((await plan('SOURCE::HR_Database', 'HR_Database')).error!, /called HR_Database already/);
  env.prd.add(item('SOURCE', 'Other', { name: 'Other', connectorAttributes: { cloudDisplayName: 'SIRH' } }));
  assert.match((await plan('SOURCE::HR_Database', 'sirh')).error!, /already has SOURCE::Other, which is shown as sirh/);
  assert.match((await plan('SOURCE::None', 'X')).error!, /SOURCE::None isn't in/);
  await assert.rejects(plan('TRANSFORM::Mail', 'X'), /SailPoint doesn't let the name of a transform be changed/);
  await assert.rejects(plan('RULE::X', 'Y'), /review again/);
  policy(false);
  await assert.rejects(plan('SOURCE::HR_Database', 'X'), /Rename an object in a tenant/);
  policy();
  const a = await plan('ACCESS_PROFILE::Read', 'Reader');
  assert.deepEqual(Object.keys(a.d!.plan.modifies), ['ACCESS_PROFILE::Reader'], a.error);
  await decide(o(), a.id, who('approver'), 'approve');
  const it = env.prd.objects['ACCESS_PROFILE::Read']; delete env.prd.objects['ACCESS_PROFILE::Read']; it.self!.name = 'By hand'; (it.object as any).name = 'By hand'; env.prd.add(it);
  const j = await startDeploy(o(), a.id, who('deployer')), d = await waitForJob(o().dataDir, j.id);
  assert.match(d.error ?? '', /is called By hand in .* since the plan/);
});

test('the old name of an owner that SailPoint goes on showing is no difference: its id counts', () => {
  const group = item('GOVERNANCE_GROUP', 'Team live', { name: 'Team live' }, '11111111-2222-4333-8444-555555555555'), policy = item('SOD_POLICY', 'Two', { name: 'Two', ownerRef: { type: 'GOVERNANCE_GROUP', id: '11111111222243338444555555555555', name: 'Team' } });
  const out = namesAsTheyAre([group, policy]);
  assert.deepEqual([(out[1].object as any).ownerRef.name, (policy.object as any).ownerRef.name, out[0] === group], ['Team live', 'Team', true]);
});

test('no false alarm for any kind: an owner, a source, a role or a person shown under the name it had; a different one is still a difference', () => {
  const id = (n: number) => `${String(n).repeat(8)}-2222-4333-8444-555555555555`, G = id(1), S = id(2), A = id(3), R = id(4), P = id(5), C = id(6), W = id(7), X = id(8);
  // The tenant before and after: everything got another name, and only the objects themselves say so.
  const build = (v: 'old' | 'new' | 'mixed', sandbox = false) => {
    const own = v === 'old' ? 'old' : 'new', ref = v === 'new' ? 'new' : 'old', of = (type: string, n: string, i: string) => ({ type, id: sandbox ? i.replace(/^./, '9') : i, name: `${n} ${ref}` });
    const team = of('GOVERNANCE_GROUP', 'Team', G), hr = of('SOURCE', 'HR', S), read = of('ACCESS_PROFILE', 'Read', A), pat = of('IDENTITY', 'Pat', P), map = of('RULE', 'Map', C);
    return [
      item('GOVERNANCE_GROUP', `Team ${own}`, { owner: pat }, G), item('ROLE', `Viewer ${own}`, { owner: pat, accessProfiles: [read] }, R), item('CONNECTOR_RULE', `Map ${own}`, { sourceCode: { script: 'x' } }, C),
      item('SOURCE', `HR ${own}`, { owner: pat, managementWorkgroup: team, managerCorrelationRule: map, beforeProvisioningRule: null }, S), item('ACCESS_PROFILE', `Read ${own}`, { owner: pat, source: hr, accessRequestConfig: { approvalSchemes: [{ approverType: 'GOVERNANCE_GROUP', approverId: G }] } }, A),
      item('SOD_POLICY', 'Two', { ownerRef: team, violationOwnerAssignmentConfig: { ownerRef: team } }, id(9)), item('IDENTITY_PROFILE', 'Staff', { owner: pat, authoritativeSource: hr, identityAttributeConfig: { attributeTransforms: [{ identityAttributeName: 'mail', transformDefinition: { type: 'accountAttribute', attributes: { sourceId: S, sourceName: `HR ${ref}`, attributeName: 'mail' } } }] } }, X),
      item('WORKFLOW', 'Flow', { owner: pat, definition: { start: 'a', steps: { a: { actionId: 'sp:x', attributes: { owner: pat } } } } }, W), item('APPLICATION', 'Shop', { owner: pat, accountSource: hr, accessProfiles: [read] }, id(0)), item('TRIGGER_SUBSCRIPTION', 'Hook', { name: 'Hook', owner: pat }, '0a000000-2222-4333-8444-555555555555'),
      item('PASSWORD_POLICY', 'Strong', { sourceIds: [S] }, '0b000000-2222-4333-8444-555555555555'), item('LIFECYCLE_STATE', 'Staff / away', { name: 'away', identityProfileRef: { type: 'IDENTITY_PROFILE', id: X, name: 'Staff' }, accessProfileIds: [A] }, '0c000000-2222-4333-8444-555555555555'),
    ] as any[];
  };
  const before = build('old'), stale = build('mixed'), now = build('new'), tenant = [...now, ...before];
  // A person is in no export: the tenant was asked who it is.
  const pat = { self: { type: 'IDENTITY', id: P, name: 'Pat new' }, object: {} } as any;
  const check = (left: any[], right: any[]) => compareForDeploy(normalize({ objects: left } as any, [...left, ...right], [pat, ...right, ...before]), normalize({ objects: right } as any, right, [pat, ...right, ...before]));
  // Written with the new names, and shown with the old ones; planned with the sandbox's ids as well; and the other way round.
  for (const [what, l, r] of [['stale', now, stale], ['ids of the sandbox', build('new', true), stale], ['planned before the rename', stale, now]] as const) assert.deepEqual(check(l, r).changed, {}, what);
  const both = compare(normalize({ objects: stale } as any, tenant), normalize({ objects: now } as any, tenant));
  assert.deepEqual(both.changed, {}, 'drift, and changed since the deployment');
  // Another owner, another source: seen, also when its name is one that something else had.
  const other = structuredClone(stale), by = (t: string) => other.find((x: any) => x.self.type === t).object;
  other.push(item('GOVERNANCE_GROUP', 'Team old', { owner: null }, 'aa000000-2222-4333-8444-555555555555'));
  by('SOD_POLICY').ownerRef = { type: 'GOVERNANCE_GROUP', id: 'aa000000-2222-4333-8444-555555555555', name: 'Team old' };
  by('ACCESS_PROFILE').source = { type: 'SOURCE', id: 'bb000000-2222-4333-8444-555555555555', name: 'Payroll' };
  by('WORKFLOW').owner = { type: 'IDENTITY', id: 'cc000000-2222-4333-8444-555555555555', name: 'Kim' };
  const seen = check(now, other).changed;
  assert.deepEqual(Object.fromEntries(Object.entries(seen).map(([k, c]) => [k, c.map((x: any) => x.path)])), { 'ACCESS_PROFILE::Read new': ['source.name'], 'SOD_POLICY::Two': ['ownerRef.name'], 'WORKFLOW::Flow': ['owner.name'] });
});

test('what belongs to a renamed object is not taken for a change of somebody else', async () => {
  const p = env.prd, id = p.objects['IDENTITY_PROFILE::Employees'].self!.id!;
  p.add(item('LIFECYCLE_STATE', 'Active', { name: 'Active', technicalName: 'active', identityProfileRef: { type: 'IDENTITY_PROFILE', id, name: 'Employees' } }, 'LS-1'));
  const a = await plan('IDENTITY_PROFILE::Employees', 'Staff');
  assert.deepEqual(a.d!.plan.blockers ?? [], [], a.error);
  await decide(o(), a.id, who('approver'), 'approve');
  await ok(await startDeploy(o(), a.id, who('deployer')));
  const v = (await getDeployment(o(), a.id, who('author'))).verify as any;
  assert.deepEqual([v.passed, v.configCheck.otherChanges], [true, []]);
});

test('a rename is checked again the way it was planned: a person who is only in this tenant is no new point', async () => {
  const s = JSON.parse(readFileSync(o().policyPath, 'utf8')); ((s.extras ??= {}).features ??= {}).owner_alias = true; writeFileSync(o().policyPath, JSON.stringify(s));
  const p = env.prd, who1 = 'b1'.repeat(16);
  p.addIdentity(who1, 'only.here', 'Employees', { name: 'only.here' });
  p.add(item('GOVERNANCE_GROUP', 'A team', { name: 'A team', description: 'x', owner: { type: 'IDENTITY', id: who1, name: 'only.here' } }));
  const a = await plan('GOVERNANCE_GROUP::A team', 'The team');
  await decide(o(), a.id, who('approver'), 'approve');
  await ok(await startDeploy(o(), a.id, who('deployer')));
  const d = await getDeployment(o(), a.id, who('author'));
  assert.deepEqual([d.recheck?.added ?? [], !!obj('GOVERNANCE_GROUP::The team')], [[], true]);
});

test('every kind SailPoint lets be renamed', async () => {
  const p = env.prd;
  p.add(item('ROLE', 'A role', { name: 'A role', description: 'x', enabled: true, owner, accessProfiles: [], entitlements: [] }));
  p.add(item('GOVERNANCE_GROUP', 'A group', { name: 'A group', description: 'x', owner }));
  p.add(item('FORM_DEFINITION', 'A form', { name: 'A form', description: 'x', owner, formElements: [] }));
  p.add(item('PASSWORD_POLICY', 'A policy', { name: 'A policy', minLength: 9 }));
  p.add(item('CONNECTOR_RULE', 'A rule', { name: 'A rule', type: 'BuildMap', signature: { input: [], output: null }, sourceCode: { version: '1.0', script: 'return 1;' } }));
  for (const key of ['ROLE::A role', 'GOVERNANCE_GROUP::A group', 'FORM_DEFINITION::A form', 'PASSWORD_POLICY::A policy', 'CONNECTOR_RULE::A rule', 'WORKFLOW::Hello', 'IDENTITY_PROFILE::Employees']) {
    const to = `New ${key.split('::')[1]}`, type = key.split('::')[0], a = await plan(key, to);
    assert.deepEqual([a.error ?? '', a.d?.plan.blockers ?? [], Object.keys(a.d!.plan.modifies)], ['', [], [`${type}::${to}`]], key);
    await decide(o(), a.id, who('approver'), 'approve');
    await ok(await startDeploy(o(), a.id, who('deployer')));
    assert.ok(obj(`${type}::${to}`) && !obj(key), key);
    await ok(await startRollback(o(), a.id, who('deployer'), 'x'));
    assert.ok(!obj(`${type}::${to}`) && obj(key), key);
  }
});
