/**
 * The impact and safety checks, against two simulated tenants over HTTP: dependencies, role and
 * access-profile impact, SoD, workflows, lifecycle states, sources, coverage, Configuration Hub draft
 * issues, and rollback deleting what a deployment added.
 */
import { inBrief } from '../src/approver';
import { Run } from '../src/run';
import { relatedSources } from '../src/pipeline';
import assert from 'node:assert/strict';
import { nameThem, PeopleGroup } from '../src/named';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { criteriaToQuery, ruleInWords, namesOfIds } from '../src/analysis';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { compile } from '../src/testing/searchQuery';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const dept = (v: string) => ({ operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: v });
const ref = (type: string, name: string, id = `x-${name}`) => ({ type, id, name });
const staffCfg = {
  attributeTransforms: [
    { identityAttributeName: 'department', transformDefinition: { type: 'none', attributes: { attributeName: 'dept' } } },
    { identityAttributeName: 'cloudLifecycleState', transformDefinition: { type: 'none', attributes: { attributeName: 'lcs' } } },
  ],
};

/** Production today, and a sandbox where Finance is added to the Sales role and leavers get stricter. */
function scenario(sbx: FakeTenant, prd: FakeTenant): void {
  for (const t of [sbx, prd]) {
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: staffCfg }));
    t.add(item('ACCESS_PROFILE', 'CRM Users', { source: ref('SOURCE', 'HR'), entitlements: [ref('ENTITLEMENT', 'crm-user')] }));
  }
  prd.add(item('ROLE', 'Sales Access', { enabled: true, membership: { type: 'STANDARD', criteria: dept('Sales') }, accessProfiles: [ref('ACCESS_PROFILE', 'CRM Users')] }));
  prd.add(item('LIFECYCLE_STATE', 'leaver', { technicalName: 'leaver', enabled: true, accountActions: [] }));
  prd.add(item('SOD_POLICY', 'CRM admin vs GL posting', { conflictingAccessCriteria: {
    leftCriteria: { name: 'CRM admin', criteriaList: [ref('ENTITLEMENT', 'crm-admin')] },
    rightCriteria: { name: 'GL posting', criteriaList: [ref('ENTITLEMENT', 'gl-post')] },
  } }));
  prd.entitlements = [
    { id: 'e1', name: 'crm-user', source: 'HR' }, { id: 'e2', name: 'crm-admin', source: 'HR' }, { id: 'e3', name: 'gl-post', source: 'AD' },
    { id: 'e4', name: 'dup', source: 'HR' }, { id: 'e5', name: 'dup', source: 'AD' },
  ];
  prd.addIdentity('f1', 'Acme Finance Approver', 'Staff', { dept: 'Finance', lcs: 'active' }, [{ type: 'ENTITLEMENT', name: 'gl-post' }]);
  prd.addIdentity('f2', 'Fred Finance', 'Staff', { dept: 'Finance', lcs: 'active' });
  prd.addIdentity('s1', 'Acme Sales User', 'Staff', { dept: 'Sales', lcs: 'active' });
  prd.addIdentity('s2', 'Sue Sales', 'Staff', { dept: 'Sales', lcs: 'active' });
  prd.addIdentity('e1', 'Eve Eng', 'Staff', { dept: 'Engineering', lcs: 'active' });
  prd.addIdentity('l1', 'Leo Leaver', 'Staff', { dept: 'Sales', lcs: 'leaver' });

  sbx.add(item('ACCESS_PROFILE', 'CRM Admins', { source: ref('SOURCE', 'HR'), entitlements: [ref('ENTITLEMENT', 'crm-admin')] }));
  sbx.add(item('ROLE', 'Sales Access', {
    enabled: true, membership: { type: 'STANDARD', criteria: { operation: 'OR', children: [dept('Sales'), dept('Finance')] } },
    accessProfiles: [ref('ACCESS_PROFILE', 'CRM Users'), ref('ACCESS_PROFILE', 'CRM Admins')],
  }));
  sbx.add(item('LIFECYCLE_STATE', 'leaver', { technicalName: 'leaver', enabled: true, accountActions: [{ action: 'DELETE', allSources: true }], emailNotificationOption: { notifyManagers: true } }));
  sbx.add(item('WORKFLOW', 'Leaver Cleanup', {
    enabled: true,
    trigger: { type: 'EVENT', attributes: { id: 'idn:identity-attributes-changed', 'filter.$': '$.changes[?(@.attribute == "cloudLifecycleState")]' } },
    definition: { start: 'disable', steps: {
      disable: { actionId: 'sp:disable-account', displayName: 'Disable AD account', nextStep: 'mail' },
      mail: { actionId: 'sp:send-email', displayName: 'Email manager', nextStep: 'end' },
      end: { type: 'success' },
    } },
  }));
  writeFileSync('select.txt', 'ROLE::Sales Access\nACCESS_PROFILE::CRM Admins\nLIFECYCLE_STATE::leaver\nWORKFLOW::Leaver Cleanup\n');
  writeFileSync('canaries.txt', 'f1\ns1\ne1\n');
}

async function plan(run = 'runs/CHG2'): Promise<number> {
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  return cli('plan', '--bundle', 'bundle.json', '--run', run, '--ticket', 'CHG2', '--author', 'test-author', '--canaries', 'canaries.txt');
}

test('the rule of a role finds the same people as SailPoint: the whole value, any capitals, and beginnings with a hyphen, a space or signs in them', () => {
  const people = ['acme-test-1@acme.example', 'ACME-TEST-2@acme.example', 'acme office', 'Office', 'R&D (East)', 'a.b/c "d"'];
  const found = (operation: string, stringValue: string) => { const by = compile(criteriaToQuery({ operation, key: { type: 'IDENTITY', property: 'attribute.email' }, stringValue, children: [] })!); return people.filter((email) => by({ attributes: { email } })); };
  assert.deepEqual(found('STARTS_WITH', 'acme-test-'), people.slice(0, 2));
  assert.deepEqual(found('EQUALS', 'office'), ['Office']);
  assert.deepEqual(found('NOT_EQUALS', 'office').length, 5);
  assert.deepEqual(found('ENDS_WITH', '@acme.example'), people.slice(0, 2));
  assert.deepEqual(found('CONTAINS', 'e o'), ['acme office']);
  assert.deepEqual(found('EQUALS', 'r&d (east)'), ['R&D (East)']);
  assert.deepEqual(found('STARTS_WITH', 'A.B/c "'), ['a.b/c "d"']);
  assert.equal(ruleInWords({ operation: 'AND', children: [dept('Sales'), { operation: 'STARTS_WITH', key: { type: 'IDENTITY', property: 'attribute.email' }, stringValue: 'a-' }] }), 'department is Sales and email starts with a-');
});

test('role rules become identity searches; complex rules are refused', () => {
  assert.equal(criteriaToQuery({ operation: 'OR', children: [dept('Sales'), dept('Finance')] }),
    '(attributes.department.exact:/[sS][aA][lL][eE][sS]/ OR attributes.department.exact:/[fF][iI][nN][aA][nN][cC][eE]/)');
  assert.equal(criteriaToQuery({ operation: 'AND', children: [dept('Sales'), { operation: 'EQUALS', key: { type: 'ACCOUNT', property: 'x' }, stringValue: 'y' }] }), null);
  const q = compile('(attributes.department:"Sales" AND NOT attributes.department:"Finance") AND @access(type:ROLE AND name:"R 1")');
  assert.ok(q({ attributes: { department: 'Sales' }, access: [{ type: 'ROLE', name: 'R 1' }] }));
  assert.ok(!q({ attributes: { department: 'Sales' }, access: [] }));
});

test('plan shows who gains access, SoD, workflow, lifecycle and coverage; verify accepts predicted access', async () => {
  const { sbx, prd } = env;
  scenario(sbx, prd);
  (prd.identities.f2 as any).processingState = 'ERROR';
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 1, deploy_via: 'confighub' })); // roles and access profiles: SailPoint's import API can't import them
  assert.equal(await plan(), 0);
  const p = json('runs/CHG2/plan.json');
  const a = p.analysis;
  assert.deepEqual(p.blockers, []);
  // Only sources the deployment touches or refers to get a connection test.
  assert.deepEqual(p.sourceCheckScope, ['HR']);
  assert.ok(p.sourcesBefore.every((x: any) => x.name === 'HR'));

  // Roles: Finance newly matches; Sales holders get the new access profile.
  const role = a.access.find((r: any) => r.key === 'ROLE::Sales Access');
  assert.equal(role.gained, 2);
  assert.equal(role.lost, 0);
  assert.equal(role.inError, 1);
  assert.match(a.reach.find((r: any) => r.key === 'ROLE::Sales Access').what, /1 of them has a processing error in SailPoint\. This person may not get the change until someone fixes that error/);
  // By name: in the plan the first few, in their own file everybody, with the search that finds them.
  const who = a.reach.find((r: any) => r.key === 'ROLE::Sales Access').who;
  assert.deepEqual(who.map((w: any) => [w.what, w.total, w.few]).slice(0, 2), [['Get it', 2, ['Acme Finance Approver', 'Fred Finance']], ['Have a processing error in SailPoint', 1, ['Fred Finance']]]);
  const names = new Run('runs/CHG2').load<PeopleGroup[]>('people.json').filter((g) => g.key === 'ROLE::Sales Access');
  assert.deepEqual(names.map((g) => [g.what, g.people.map((x) => x.id)]), [['Get it', ['f1', 'f2']], ['Have a processing error in SailPoint', ['f2']], ['Have it and get its new contents', ['l1', 's1', 's2']]]);
  assert.match(names[0].query!, /department/);
  assert.match(readFileSync('runs/CHG2/plan.md', 'utf8'), /Get it: Acme Finance Approver, Fred Finance\./);
  assert.match(readFileSync('runs/CHG2/report.html', 'utf8'), /Get it: Acme Finance Approver, Fred Finance\./);
  assert.ok(!readFileSync('runs/CHG2/people.json', 'utf8').includes('Fred'), 'kept encrypted on the disk');
  assert.equal(role.holders, 3); // s1, s2, l1 hold it today
  assert.deepEqual(role.canaries.gained, ['Acme Finance Approver']);
  assert.ok(role.canaries.holders.includes('Acme Sales User'));
  assert.deepEqual(role.accessAdded, ['ACCESS_PROFILE:CRM Admins', 'ENTITLEMENT:crm-admin']);
  const ap = a.access.find((r: any) => r.key === 'ACCESS_PROFILE::CRM Admins');
  assert.ok(ap.note.includes('nobody has it'));
  // A new access profile is counted as nobody, not left blank, and each entitlement names its source.
  assert.deepEqual([ap.gained, ap.lost, ap.holders], [0, 0, 0]);
  assert.deepEqual(ap.sources, { 'ENTITLEMENT:crm-admin': 'HR' });
  assert.deepEqual(role.sources, { 'ENTITLEMENT:crm-admin': 'HR' });

  // SoD: The finance user already posts to the GL and would get CRM admin.
  assert.deepEqual(a.sod.map((s: any) => [s.policy, s.canaries]), [['CRM admin vs GL posting', ['Acme Finance Approver']]]);
  assert.ok(a.findings.some((f: any) => f.level === 'high' && /break(s)? (this|these)/.test(f.message)));

  // Workflow: described, switched on, risky step flagged.
  const wf = a.workflows[0];
  assert.match(wf.trigger, /attributes change/);
  assert.deepEqual(wf.steps.filter((s: any) => s.risky).map((s: any) => s.name), ['Disable AD account']);
  assert.ok(a.findings.some((f: any) => /is on after the deployment\. It runs when/.test(f.message)));

  // Lifecycle: what it now does and who is in it.
  assert.equal(a.lifecycle[0].peopleInState, 1);
  assert.ok(a.lifecycle[0].changes.includes('Now: Delete accounts on all sources'));
  assert.ok(a.findings.some((f: any) => /will now delete accounts/.test(f.message)));

  // Coverage: every deployed object listed with what was and wasn't checked.
  assert.deepEqual(a.coverage.map((c: any) => c.key).sort(), ['ACCESS_PROFILE::CRM Admins', 'LIFECYCLE_STATE::leaver', 'ROLE::Sales Access', 'WORKFLOW::Leaver Cleanup']);
  assert.ok(a.coverage.find((c: any) => c.key === 'WORKFLOW::Leaver Cleanup').gaps.includes('ISC has no workflow dry run'));
  assert.match(readFileSync('runs/CHG2/plan.md', 'utf8'), /Who gains or loses access/);

  // Deploy and verify: the predicted access changes on the finance and sales users don't count as surprises.
  assert.equal(await cli('approve', '--run', 'runs/CHG2', '--approver', 'test-approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/CHG2', '--actor', 'test-deployer'), 0);
  assert.equal(await cli('verify', '--run', 'runs/CHG2', '--actor', 'test-deployer', '--wait', '0'), 0);
  const v = json('runs/CHG2/verify.json');
  assert.ok(v.passed, JSON.stringify(v.unexpectedChanges));
  assert.ok(Object.keys(v.expectedChanges).some((k) => k.startsWith('f1')));

  // Full rollback: changed objects restored, added ones deleted.
  assert.equal(await cli('rollback', '--run', 'runs/CHG2', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  const r = json('runs/CHG2/rollback.json');
  assert.deepEqual(r.deleted.sort(), ['ACCESS_PROFILE::CRM Admins', 'WORKFLOW::Leaver Cleanup']);
  assert.deepEqual(r.manualCleanup, []);
  assert.deepEqual(prd.deleted, ['WORKFLOW::Leaver Cleanup', 'ACCESS_PROFILE::CRM Admins']); // users before what they use
  assert.equal(prd.objects['ROLE::Sales Access'].object!.accessProfiles.length, 1);
  assert.ok(!('ACCESS_PROFILE::CRM Admins' in prd.objects));
});

test('an entitlement whose name several sources use is no question when the source of the object says which', async () => {
  const { sbx, prd } = env;
  scenario(sbx, prd);
  sbx.add(item('ACCESS_PROFILE', 'Clear AP', { source: ref('SOURCE', 'HR'), entitlements: [ref('ENTITLEMENT', 'dup')] }));
  sbx.add(item('ACCESS_PROFILE', 'Wrong AP', { source: ref('SOURCE', 'HR'), entitlements: [ref('ENTITLEMENT', 'gl-post')] }));
  writeFileSync('policy.json', JSON.stringify({ deploy_via: 'confighub' }));
  writeFileSync('select.txt', 'ACCESS_PROFILE::Clear AP\n');
  await plan('runs/CHG3A');
  assert.deepEqual(json('runs/CHG3A/plan.json').analysis.findings.filter((f: any) => /dup/.test(f.message)), []);
  writeFileSync('select.txt', 'ACCESS_PROFILE::Wrong AP\n');
  assert.equal(await plan('runs/CHG3B'), 1);
  assert.match(json('runs/CHG3B/plan.json').blockers.join('|'), /which the source "HR" in acme doesn't have/);
});

test('missing, id-only and ambiguous dependencies', async () => {
  const { sbx, prd } = env;
  scenario(sbx, prd);
  prd.entitlements.push({ id: 'e6', name: 'dup', source: 'HR' });
  sbx.add(item('ACCESS_PROFILE', 'Broken AP', { source: ref('SOURCE', 'HR'), owner: { type: 'IDENTITY', id: 'only-an-id' }, entitlements: [ref('ENTITLEMENT', 'missing-ent'), ref('ENTITLEMENT', 'dup')] }));
  sbx.add(item('ROLE', 'Dangling', { owner: ref('IDENTITY', 'Nobody Here'), accessProfiles: [ref('ACCESS_PROFILE', 'Ghost AP')] }));
  sbx.add(item('SOURCE', 'LDAP', { cluster: ref('CLUSTER', 'Missing VA'), connectorAttributes: { encrypted: 'password', password: 'x' } }));
  writeFileSync('policy.json', JSON.stringify({ deploy_via: 'confighub' }));
  writeFileSync('select.txt', 'ACCESS_PROFILE::Broken AP\nROLE::Dangling\nSOURCE::LDAP\n');
  assert.equal(await plan('runs/CHG3'), 1); // blocked
  const p = json('runs/CHG3/plan.json');
  const text = p.blockers.join('\n');
  assert.match(text, /entitlement "missing-ent"/);
  assert.match(text, /the access profile "Ghost AP"/);
  assert.match(text, /identity "Nobody Here"/);
  assert.match(text, /cluster "Missing VA"/);
  assert.equal(p.blockers.length, 4);
  const high = p.analysis.findings.filter((f: any) => f.level === 'high').map((f: any) => f.message).join('\n');
  assert.match(high, /only by its id/);
  assert.match(high, /Source "HR" in acme has 2 entitlements named "dup"/);
  const src = p.analysis.sources[0];
  assert.equal(src.connectionBefore, 'not yet created');
  assert.ok(src.notes.some((n: string) => /secrets aren't deployed/.test(n)));
  // A plan that needs fixing can't be approved, so it can't be deployed either.
  assert.equal(await cli('approve', '--run', 'runs/CHG3', '--approver', 'test-approver'), 1);
  assert.equal(await cli('apply', '--run', 'runs/CHG3', '--actor', 'test-deployer'), 1);
});

test("Configuration Hub's own draft issues stop the deploy", async () => {
  const { sbx, prd } = env;
  scenario(sbx, prd);
  writeFileSync('policy.json', JSON.stringify({ deploy_via: 'confighub' }));
  assert.equal(await plan(), 0);
  assert.equal(await cli('approve', '--run', 'runs/CHG2', '--approver', 'test-approver'), 0);
  prd.draftIssues = ['ROLE Sales Access: owner not found'];
  assert.equal(await cli('apply', '--run', 'runs/CHG2', '--actor', 'test-deployer'), 1);
  const audit = readFileSync('runs/CHG2/audit.jsonl', 'utf8');
  assert.match(audit, /owner not found/);
  assert.ok(!('ACCESS_PROFILE::CRM Admins' in prd.objects)); // nothing deployed
});

test('optional checks: auto-picked test identities, tenant-wide SoD, SailPoint SoD prediction, access counts off', async () => {
  const { sbx, prd } = env;
  scenario(sbx, prd);
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 1, locked_checks: ['import_preview'], deploy_via: 'confighub' }));
  writeFileSync('canaries.txt', 'e1\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG3', '--ticket', 'CHG3', '--author', 'test-author', '--canaries', 'canaries.txt',
    '--checks', 'sod=tenant,test_identities=auto,auto_test_identities_per_group=1,import_preview=false'), 0);
  const p = json('runs/CHG3/plan.json');
  // Who chose what is recorded; a locked check can't be changed.
  assert.equal(p.checks.sod, 'tenant');
  assert.equal(p.checksChosen.sod, 'author');
  assert.equal(p.checksChosen.verify_wait_seconds, 'default');
  assert.equal(p.checksChosen.import_preview, 'locked');
  assert.equal(p.checks.import_preview, true);
  assert.deepEqual(p.checksRefused, ['import_preview']);
  // One person from each affected group, besides the author's own test identity.
  const reasons = p.autoTestIdentities.map((x: any) => `${x.name}: ${x.reason}`);
  assert.ok(reasons.includes('Acme Finance Approver: would get role Sales Access'), reasons.join('; '));
  assert.ok(reasons.some((r: string) => /has role Sales Access/.test(r)));
  assert.ok(reasons.includes('Leo Leaver: in lifecycle state leaver'));
  assert.ok(Object.keys(json('runs/CHG3/canaries-before.json')).includes('f1'));
  // Tenant-wide: the finance user gains CRM admin and already posts to the GL.
  const sod = p.analysis.sod.find((s: any) => s.policy === 'CRM admin vs GL posting');
  assert.equal(sod.newlyViolating, 1);
  // SailPoint's own prediction agrees for the picked test identity.
  const pr = p.analysis.sodPredictions.find((x: any) => x.identity === 'Acme Finance Approver');
  assert.deepEqual(pr.policies, ['CRM admin vs GL posting']);
  assert.match(readFileSync('runs/CHG3/plan.md', 'utf8'), /Checks chosen[\s\S]*sod \| tenant \| author \(test-author\)/);
  assert.ok(p.risk.level === 'medium' || p.risk.level === 'high');

  // With counting off, the access table keeps test identities but makes no tenant-wide searches.
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG4', '--ticket', 'CHG4', '--author', 'test-author', '--canaries', 'canaries.txt',
    '--checks', 'access_impact=false'), 0);
  const role = json('runs/CHG4/plan.json').analysis.access.find((r: any) => r.key === 'ROLE::Sales Access');
  assert.equal(role.gained, undefined);
  assert.match(role.note, /switched off/);
});

test('objects that share a name are never planned as each other', async () => {
  const { sharedNames } = await import('../src/planchecks');
  const { blockerSummary } = await import('../src/waves');
  const state = (profile: string, name = 'Active') => item('LIFECYCLE_STATE', name, { technicalName: name.toLowerCase(), identityProfileRef: { type: 'IDENTITY_PROFILE', name: profile } }, `${profile}-${name}`);
  const doc = (...objects: ReturnType<typeof state>[]) => ({ objects }) as any;
  // Two in the change, two in the target, and one in the target that belongs to another profile.
  assert.match(sharedNames(doc(state('Staff'), state('Vendors')), doc(), 'acme')[0], /^LIFECYCLE_STATE::Active: 2 objects .* can't tell them apart/);
  assert.match(sharedNames(doc(state('Staff')), doc(state('Staff'), state('Vendors')), 'acme')[0], /2 objects of this type share this name in acme/);
  const other = sharedNames(doc(state('Staff')), doc(state('Vendors')), 'acme');
  assert.match(other[0], /belongs to "Vendors" in acme, not to "Staff"/);
  assert.equal(blockerSummary(['LIFECYCLE_STATE::Active'], other).groups[0].kind, 'names');
  // The same profile, a new name, and other types are fine.
  assert.deepEqual(sharedNames(doc(state('Staff'), state('Staff', 'Leaver')), doc(state('Staff')), 'acme'), []);
});

test('a lifecycle state from Git names the sources and access profiles its ids mean, though they are not in this deployment', () => {
  const id = 'aaaabbbbccccddddeeeeffff00001111', dashed = 'aaaabbbb-cccc-dddd-eeee-ffff00001111';
  const state = { version: 1, self: { type: 'LIFECYCLE_STATE', id: 'x', name: 'Leaver' }, object: {}, references: [{ id: dashed, type: 'SOURCE', name: 'Acme HR' }, { id: 'ap-1', type: 'ACCESS_PROFILE', name: 'Acme Basic' }] };
  const inp = { bundle: { version: 1, objects: [state] }, target: { version: 1, objects: [item('SOURCE', 'Acme CRM', {}, 'crm-1')] } } as any;
  assert.deepEqual(namesOfIds('SOURCE', [id, 'crm-1', 'nobody'], inp), ['Acme HR', 'Acme CRM', 'nobody']);
  assert.deepEqual(namesOfIds('ACCESS_PROFILE', ['ap-1'], inp), ['Acme Basic']);
});

test('new lifecycle states that do the same and hold nobody are one line, not one each', async () => {
  const { sbx, prd } = env;
  for (const n of ['A', 'B', 'C']) for (const st of ['archived', 'left']) sbx.add(item('LIFECYCLE_STATE', `${n} / ${st}`, { name: st, technicalName: st, enabled: true, identityProfileRef: { type: 'IDENTITY_PROFILE', id: n, name: n }, accountActions: [{ action: st === 'left' ? 'DISABLE' : 'DELETE', allSources: true }] }));
  prd.addIdentity('q1', 'Q', 'C', {}); prd.identities.q1.attributes = { cloudLifecycleState: 'left' };
  writeFileSync('select.txt', ['A', 'B', 'C'].flatMap((n) => [`LIFECYCLE_STATE::${n} / archived\n`, `LIFECYCLE_STATE::${n} / left\n`]).join(''));
  await plan('runs/LCS');
  const said = JSON.parse(readFileSync('runs/LCS/plan.json', 'utf8')).analysis.findings.filter((f: any) => /^LIFECYCLE/.test(f.key) && f.level === 'high').map((f: any) => f.message);
  assert.equal(said.length, 3, said.join('\n'));
  assert.ok(said.some((m: string) => m === '3 new lifecycle states will delete accounts on all sources for everyone who moves into them. No one is in them today: A / archived, B / archived, C / archived.'), said.join('\n'));
  assert.ok(said.some((m: string) => /^2 new lifecycle states will disable/.test(m)) && said.some((m: string) => /1 person is in it today/.test(m)), said.join('\n'));
});

test('names of people: page by page up to the most, moves first, and a search that fails leaves the numbers alone', async () => {
  const everybody = Array.from({ length: 1200 }, (_, i) => ({ id: `p${String(i).padStart(4, '0')}`, name: `u${i}`, displayName: `Person ${i}` }));
  let calls = 0, fail = false;
  const client: any = { api: () => ({ searchPostV1: (x: any) => { calls++; if (fail) throw new Error('HTTP 500'); const after = x.search.searchAfter?.[0] ?? ''; return everybody.filter((p) => p.id > after).slice(0, x.limit); } }), call: async (_: string, f: () => unknown) => f() };
  const group = (what: string, total: number): PeopleGroup => ({ key: 'ROLE::A', what, total, query: 'x', people: [] });
  const of = async (most: number, left = 1000) => { calls = 0; let n = left; const g = await nameThem(client, [group('Are in it', 1200), group('Lose it', 1200), group('Get it', 3)], () => n, () => { n--; }, most); return g.map((x) => [x.what, x.people.length]); };
  assert.deepEqual(await of(1000), [['Are in it', 250], ['Lose it', 1000], ['Get it', 3]]);
  assert.equal(calls, 6);
  assert.deepEqual(await of(1000, 2), [['Are in it', 0], ['Lose it', 250], ['Get it', 3]], 'few searches left: who gains and loses comes first');
  assert.deepEqual(await of(0), [], 'switched off');
  fail = true;
  assert.deepEqual(await of(1000), [['Are in it', 0], ['Lose it', 0], ['Get it', 0]]);
});

test('a new SoD policy that is a search: how many people break it is counted with that search, and nobody is said to lose access', async () => {
  const { sbx, prd } = env;
  prd.addIdentity('f1', 'Acme Finance Approver', 'Staff', { dept: 'Finance', lcs: 'active' });
  prd.addIdentity('f2', 'Fred Finance', 'Staff', { dept: 'Finance', lcs: 'active' });
  const query = (name: string, policyQuery: string) => sbx.add(item('SOD_POLICY', name, { type: 'GENERAL', policyQuery, state: 'ENFORCED' }));
  writeFileSync('select.txt', 'SOD_POLICY::Acme Fred\nSOD_POLICY::Acme By id\n');
  query('Acme Fred', 'name:"Fred Finance"'); query('Acme By id', `id:${'a'.repeat(32)}`);
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/SODQ', '--ticket', 'SODQ', '--author', 'avery');
  const p = json('runs/SODQ/plan.json'), of = (n: string) => p.analysis.sod.find((x: any) => x.policy === n)?.newlyViolating;
  assert.deepEqual([of('Acme Fred'), of('Acme By id')], [1, undefined]);
  const people = inBrief(p).lines.find((l) => l.label === 'People')!.text;
  assert.match(people, /^No one gets or loses access\. The app could not count how many people violate the SoD policies\./);
});

test('a password policy that names many sources does not make the plan test the connection of each', () => {
  const doc = { version: 1, objects: [item('PASSWORD_POLICY', 'Acme Policy', { name: 'Acme Policy', sources: [{ type: 'SOURCE', name: 'One' }, { type: 'SOURCE', name: 'Two' }] }), item('IDENTITY_OBJECT_CONFIG' as any, 'Identity', { objectAttributeDetails: [{ name: 'dept', sources: [{ type: 'rule', properties: { sourceName: 'Three' } }] }] }), item('ROLE', 'Acme Role', { accessProfiles: [], entitlements: [{ type: 'ENTITLEMENT', sourceName: 'HR' }] })] } as any;
  assert.deepEqual(relatedSources(doc, ['PASSWORD_POLICY::Acme Policy', 'IDENTITY_OBJECT_CONFIG::Identity', 'ROLE::Acme Role']), ['HR']);
});
