/** Whom each object of a deployment touches: a line for every kind, before it is deployed. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { inBrief } from '../src/approver';
import { fits } from '../src/impact';
import { points } from '../src/priority';
import { reachInShort, riskInShort } from '../src/reach';
import { FakeTenant, item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const ref = (type: string, name: string, id = `x-${name}`) => ({ type, id, name });
const rule = (v: string) => ({ operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: v });
const staff = (dept = 'dept') => ({ attributeTransforms: [
  { identityAttributeName: 'department', transformDefinition: { type: 'none', attributes: { attributeName: dept } } },
  { identityAttributeName: 'cloudLifecycleState', transformDefinition: { type: 'none', attributes: { attributeName: dept === 'dept' ? 'lcs' : 'lcs2' } } },
] });

test('every kind of object says whom it touches, and how', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd] as FakeTenant[]) {
    t.add(item('SOURCE', 'HR', { connectorAttributes: {}, description: t === sbx ? 'new words' : 'old words' }));
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: staff(t === sbx ? 'dept2' : 'dept') }));
    t.add(item('LIFECYCLE_STATE', 'leaver', { technicalName: 'leaver', enabled: true, accountActions: t === sbx ? [{ action: 'DISABLE', allSources: true }] : [] }));
    t.add(item('ACCESS_PROFILE', 'CRM Users', { source: ref('SOURCE', 'HR'), entitlements: [ref('ENTITLEMENT', 'crm-user')], description: t === sbx ? 'a' : 'b' }));
    t.add(item('ROLE', 'Sales', { enabled: true, membership: { type: 'STANDARD', criteria: rule('Sales') }, accessProfiles: [ref('ACCESS_PROFILE', 'CRM Users')] }));
    t.add(item('GOVERNANCE_GROUP', 'Approvers', { description: t === sbx ? 'a' : 'b', memberCount: 3 }));
    t.add(item('TRANSFORM', 'Lonely', { type: 'lower', attributes: t === sbx ? { x: 1 } : {} }));
    t.add(item('NOTIFICATION_TEMPLATE', 'Welcome', { key: 'welcome', subject: t === sbx ? 'Hello' : 'Hi', medium: 'EMAIL', locale: 'en' }));
    t.add(item('WORKFLOW', 'Cleanup', { enabled: true, executionCount: 12, description: t === sbx ? 'a' : 'b', trigger: { type: 'EVENT', attributes: { id: 'idn:identity-deleted' } }, definition: { start: 'end', steps: { end: { type: 'success' } } } }));
  }
  sbx.add(item('SOURCE', 'New App', { connectorAttributes: {} }));
  sbx.add(item('WORKFLOW', 'Asleep', { enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'end', steps: { end: { type: 'success' } } } }));
  prd.entitlements = [{ id: 'e1', name: 'crm-user', source: 'HR' }];
  prd.addIdentity('s1', 'Sue Sales', 'Staff', { dept: 'Sales', dept2: 'Finance', lcs: 'active', lcs2: 'leaver' }, [{ type: 'ACCESS_PROFILE', name: 'CRM Users' }]);
  prd.addIdentity('s2', 'Sam Sales', 'Staff', { dept: 'Sales', dept2: 'Sales', lcs: 'active', lcs2: 'active' });
  prd.accountsOn.set('s1', ['HR']);
  const keys = ['SOURCE::HR', 'SOURCE::New App', 'IDENTITY_PROFILE::Staff', 'LIFECYCLE_STATE::leaver', 'ACCESS_PROFILE::CRM Users', 'GOVERNANCE_GROUP::Approvers', 'TRANSFORM::Lonely', 'NOTIFICATION_TEMPLATE::Welcome', 'WORKFLOW::Cleanup', 'WORKFLOW::Asleep'];
  writeFileSync('select.txt', `${keys.join('\n')}\n`);
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R1', '--ticket', 'R1', '--author', 'a');
  const plan = JSON.parse(readFileSync('runs/R1/plan.json', 'utf8'));
  const by = new Map<string, any>(plan.analysis.reach.map((r: any) => [r.key, r]));
  const all = [...plan.adds, ...Object.keys(plan.modifies)];
  assert.deepEqual(all.filter((k: string) => !by.has(k)), [], 'a line for every object');
  assert.equal(all.length, keys.length, all.join());
  const says = (k: string, re: RegExp, people?: number | null) => { assert.match(by.get(k).what, re); if (people !== undefined) assert.equal(by.get(k).people, people, k); };
  says('IDENTITY_PROFILE::Staff', /2 people are in it\. 1 person gets a new lifecycle state: active to leaver: 1\. People in the state "leaver" then get this: disable accounts on all sources\. 1 person loses the role Sales, because/, 1);
  says('SOURCE::New App', /No one has an account on it until it is aggregated for the first time/, 0);
  // An account there is no person who changes: on a big source the number alone would frighten the approver.
  says('SOURCE::HR', /^No one changes when this is deployed\. The new settings apply when SailPoint next loads or changes an account\. 1 person has an account on it\.$/, 0);
  assert.equal(by.get('SOURCE::HR').later, true);
  says('LIFECYCLE_STATE::leaver', /This deployment moves 1 person into it\. The actions of that state then apply to them/, 1);
  says('ACCESS_PROFILE::CRM Users', /2 people have it today and keep the same access/, 0);
  says('GOVERNANCE_GROUP::Approvers', /Nothing in the target uses it, so it affects no one/);
  says('TRANSFORM::Lonely', /Nothing in the target uses it, so it affects no one/, 0);
  says('NOTIFICATION_TEMPLATE::Welcome', /everyone in the tenant \(4 people\)/, 4);
  says('WORKFLOW::Cleanup', /can't tell in advance which people it affects\. It has run 12 times so far/, null);
  says('WORKFLOW::Asleep', /This workflow is off after the deployment, so it affects no one/, 0);
  assert.match(readFileSync('runs/R1/plan.md', 'utf8'), /People affected by each object/);
  const short = reachInShort(plan.analysis.reach);
  assert.match(short, /Identity profile Staff: .*\d (person gets|people get) a new value for department\./);
  assert.ok(short.split('\n').every((l) => /[.:]$/.test(l)), short);
  assert.equal(reachInShort([{ key: 'ROLE::A', change: 'new', people: 0, what: 'x' }, { key: 'ROLE::B', change: 'new', people: 0, what: 'x' }]), 'No one is affected by this deployment. Both objects are new. No one uses them, or their access stays the same.');
  const none = (k: string, what: string) => ({ key: k, change: 'new' as const, people: 0, what });
  assert.equal(reachInShort([none('FORM_DEFINITION::F', 'Nothing in the target uses it yet.'), none('TRANSFORM::T', 'Nothing in the target uses it yet.'), none('TRANSFORM::U', 'Nothing in the target uses it yet.'), none('WORKFLOW::W', 'This workflow is off after the deployment, so it affects no one.')]),
    'No one is affected by this deployment. All 4 objects are new. Nothing in the target uses the 1 form and 2 transforms yet. The 1 workflow is off after the deployment.');
  assert.equal(riskInShort({ level: 'high', reasons: ['30 workflow changes', '1 point to review'] }), 'High. 30 workflow changes, 1 warning to read before you approve.');
  assert.equal(riskInShort({ level: 'low', reasons: ['x'] }), 'Low');
  assert.equal(reachInShort([{ key: 'ROLE::A', change: 'new', people: 3, what: '3 people get it.' }, { key: 'LIFECYCLE_STATE::x', change: 'new', people: 0, what: '' }, { key: 'LIFECYCLE_STATE::y', change: 'new', people: 0, what: '' }, { key: 'ACCESS_REQUEST_CONFIG::z', change: 'new', people: 0, what: '' }]),
    'Role A: 3 people get it.\nNo effect on people: 2 lifecycle states and 1 access request settings.');
});

test('a changed transform and what the target does not know: the rest of the people\'s values is still worked out', async () => {
  const { sbx, prd } = env;
  const by = (attribute: string, id?: string) => (id ? { type: 'reference', attributes: { id, input: { type: 'accountAttribute', attributes: { attributeName: attribute, sourceName: 'HR' } } } } : { type: 'accountAttribute', attributes: { attributeName: attribute, sourceName: 'HR' } });
  const cfg = { attributeTransforms: [
    { identityAttributeName: 'cloudLifecycleState', transformDefinition: by('badge', 'State') }, { identityAttributeName: 'department', transformDefinition: by('dept') },
    { identityAttributeName: 'costCenter', transformDefinition: by('dept') }, { identityAttributeName: 'phone', transformDefinition: { type: 'accountAttribute', attributes: { attributeName: 'phone', sourceName: 'Phones' } } },
  ] };
  for (const t of [sbx, prd]) {
    t.add(item('SOURCE', 'HR', { connectorAttributes: {} }));
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: cfg }));
    t.add(item('TRANSFORM', 'State', { name: 'State', type: 'lookup', attributes: { table: t === sbx ? { b2: 'leaver', default: 'active' } : { default: 'active' } } }));
  }
  for (const id of ['b1', 'b2', 'b3']) prd.addIdentity(id, `Person ${id}`, 'Staff', { badge: id, dept: 'Sales' });
  prd.unknownAttributes.add('costCenter');
  writeFileSync('select.txt', 'TRANSFORM::State\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R2', '--ticket', 'R2', '--author', 'a');
  const [r] = JSON.parse(readFileSync('runs/R2/plan.json', 'utf8')).analysis.reach;
  assert.equal(r.people, 1);
  assert.match(r.what, /1 person gets a new lifecycle state: active to leaver: 1/);
  assert.match(r.what, /We could not work out: phone \(the source Phones isn't in the target yet\), costCenter \(SailPoint can't preview this attribute\)/);
});

test('many people: from how many to how many, never "nobody" from a few, and the workflows it sets off', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd]) {
    t.add(item('SOURCE', 'HR', { connectorAttributes: {} }));
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: staff(t === sbx ? 'dept2' : 'dept') }));
    t.add(item('LIFECYCLE_STATE', 'leaver', { technicalName: 'leaver', enabled: true, accountActions: [], description: t === sbx ? 'a' : 'b' }));
  }
  const flow = (id: string, filter?: string) => ({ enabled: true, trigger: { type: 'EVENT', attributes: { id, ...(filter ? { 'filter.$': filter } : {}) } }, definition: { start: 'mail', steps: { mail: { actionId: 'sp:send-email', type: 'action', nextStep: 'end' }, end: { type: 'success' } } } });
  prd.add(item('WORKFLOW', 'Movers', flow('idn:identity-attributes-changed', '$.changes[?(@.attribute == "department")]')));
  prd.add(item('WORKFLOW', 'Off', { ...flow('idn:identity-attributes-changed'), enabled: false }));
  prd.add(item('WORKFLOW', 'Phones', flow('idn:identity-attributes-changed', '$.changes[?(@.attribute == "phone")]')));
  prd.add(item('WORKFLOW', 'Joiners', flow('idn:identity-created')));
  sbx.add(item('IDENTITY_PROFILE', 'New Staff', { authoritativeSource: ref('SOURCE', 'HR'), identityAttributeConfig: staff() }));
  prd.accountCounts[prd.objects['SOURCE::HR'].self!.id!] = 7000;
  // Of 80 people 2 leave and 20 move: with 40 looked at, the 2 are missed.
  for (let i = 0; i < 80; i++) prd.addIdentity(`p${String(i).padStart(4, '0')}`, `P ${i}`, 'Staff', { dept: 'Sales', dept2: i % 4 ? 'Sales' : 'Finance', lcs: 'active', lcs2: i >= 78 ? 'leaver' : 'active' });
  writeFileSync('policy.json', JSON.stringify({ people_looked_at: 40 }));
  writeFileSync('select.txt', 'IDENTITY_PROFILE::Staff\nIDENTITY_PROFILE::New Staff\nLIFECYCLE_STATE::leaver\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R3', '--ticket', 'R3', '--author', 'a');
  let a = JSON.parse(readFileSync('runs/R3/plan.json', 'utf8')).analysis;
  const what = (k: string): any => a.reach.find((r: any) => r.key === k);
  assert.match(what('IDENTITY_PROFILE::Staff').what, /We checked 40 people, and none of them gets a new lifecycle state\. The other 40 were not checked\./);
  assert.match(what('IDENTITY_PROFILE::New Staff').what, /7,000 accounts/);
  assert.match(JSON.stringify(a.findings), /checked 40 people picked at random/);
  const flows = a.findings.filter((f: any) => f.key.startsWith('WORKFLOW::')).map((f: any) => [f.key, /about ([\d,]+) times/.exec(f.message)?.[1]]);
  assert.deepEqual(flows, [['WORKFLOW::Joiners', '7,000'], ['WORKFLOW::Movers', '20']]);
  // Everybody looked at: the exact numbers.
  writeFileSync('policy.json', JSON.stringify({ people_looked_at: 5000 }));
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R4', '--ticket', 'R4', '--author', 'a');
  a = JSON.parse(readFileSync('runs/R4/plan.json', 'utf8')).analysis;
  assert.match(what('IDENTITY_PROFILE::Staff').what, /^80 people are in it\. 2 people get a new lifecycle state: active to leaver: 2\./);
  assert.match(what('LIFECYCLE_STATE::leaver').what, /This deployment moves 2 people into it/);
});

test('a new identity profile: roles that give themselves to the people it makes, though none is in the deployment', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd]) t.add(item('SOURCE', 'HR', { connectorAttributes: {} }));
  const acc = (attributeName: string) => ({ type: 'accountAttribute', attributes: { attributeName, sourceName: 'HR' } });
  sbx.add(item('TRANSFORM', 'Dept', { name: 'Dept', type: 'lookup', attributes: { table: { s: 'Sales', default: 'Other' } } }));
  sbx.add(item('IDENTITY_PROFILE', 'New Staff', { authoritativeSource: ref('SOURCE', 'HR'), identityAttributeConfig: { attributeTransforms: [
    { identityAttributeName: 'department', transformDefinition: { type: 'reference', attributes: { id: 'Dept', input: acc('d') } } }, { identityAttributeName: 'cloudLifecycleState', transformDefinition: { type: 'static', attributes: { value: 'active' } } },
    { identityAttributeName: 'manager', transformDefinition: { type: 'rule', attributes: { name: 'x' } } } ] } }));
  const id = prd.objects['SOURCE::HR'].self!.id!, on = (property: string, stringValue: string, type = 'IDENTITY', sourceId?: string) => ({ operation: 'EQUALS', key: { type, property: `attribute.${property}`, sourceId }, stringValue });
  const role = (name: string, criteria: any, more = {}) => prd.add(item('ROLE', name, { enabled: true, membership: { type: 'STANDARD', criteria }, accessProfiles: [], ...more }));
  role('Everybody', on('cloudLifecycleState', 'ACTIVE')); role('Sellers', on('department', 'Sales')); role('Boss', on('manager', 'yes')); role('Off', on('cloudLifecycleState', 'active'), { enabled: false });
  role('Not them', { operation: 'AND', children: [on('manager', 'yes'), on('department', 'Nobody')] }); role('By account', on('d', 's', 'ACCOUNT', id)); role('Elsewhere', on('d', 's', 'ACCOUNT', 'other'));
  prd.accountCounts[id] = 4000;
  prd.accountRows[id] = Array.from({ length: 250 }, (_, i) => ({ d: i % 4 ? 'o' : 's' }));
  writeFileSync('select.txt', 'IDENTITY_PROFILE::New Staff\nTRANSFORM::Dept\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R5', '--ticket', 'R5', '--author', 'a');
  const a = JSON.parse(readFileSync('runs/R5/plan.json', 'utf8')).analysis, said = a.findings.filter((f: any) => f.key === 'IDENTITY_PROFILE::New Staff');
  assert.match(said.find((f: any) => /membership rules/.test(f.message)).message, /membership rules: Everybody \(about 4,000\), By account \(about 1,000\), Sellers \(about 1,000\)\. They also get the access/);
  assert.match(said.find((f: any) => /Whether .* also get/.test(f.message)).message, /also get Boss is not known/);
  assert.match(a.reach.find((r: any) => r.key.endsWith('New Staff')).what, /4,000 people get the role Everybody/);
});

test('a role rule is worked out for one person the way the search does it', () => {
  const v = new Map([['department', 'Sales']]);
  assert.equal(fits(rule('sales'), v), true);
  assert.equal(fits({ operation: 'AND', children: [rule('Sales'), { ...rule('x'), operation: 'NOT_EQUALS' }] }, v), true);
  const account = { ...rule('x'), key: { type: 'ACCOUNT', property: 'x' } };
  assert.deepEqual([fits({ operation: 'OR', children: [rule('Sales'), account] }, v), fits({ operation: 'OR', children: [rule('Ops'), account] }, v), fits({ operation: 'AND', children: [rule('Ops'), account] }, v)], [true, null, false]);
});

test('a role whose rule looks at accounts: who gets and loses it, counted from the accounts themselves', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd]) { t.add(item('SOURCE', 'HR', { connectorAttributes: {} })); t.add(item('SOURCE', 'Badges', { connectorAttributes: {} })); }
  const id = (t: FakeTenant, name: string): string => t.objects[`SOURCE::${name}`].self!.id!;
  // As SailPoint keeps them: one value in older roles, a list in newer ones.
  const on = (t: FakeTenant, source: string, property: string, values: string[], type = 'ACCOUNT', operation = 'EQUALS') => ({ operation, key: { type, property: `attribute.${property}`, sourceId: id(t, source) }, stringValue: null, values, children: null });
  const who = (property: string, values: string[]) => ({ operation: 'EQUALS', key: { type: 'IDENTITY', property: `attribute.${property}`, sourceId: null }, stringValue: null, values, children: null });
  const role = (t: FakeTenant, name: string, criteria: any) => t.add(item('ROLE', name, { enabled: true, membership: { type: 'STANDARD', criteria }, accessProfiles: [] }));
  const both = (operation: string, ...children: any[]) => ({ operation, children, stringValue: null, values: null, key: null });
  role(sbx, 'Active staff', both('AND', who('lcs', ['active']), on(sbx, 'HR', 'status', ['Active', 'Leave'])));
  role(prd, 'Active staff', both('AND', who('lcs', ['active']), on(prd, 'HR', 'status', ['Active'])));
  // Switched off by the deployment: whoever has it loses it, not everybody its rule would take.
  for (const [n, c] of [['Shrinks', on(prd, 'Badges', 'zone', ['small'])], ['Plain', who('town', ['Bern'])]] as const) {
    role(prd, n, c); role(sbx, n, c); sbx.objects[`ROLE::${n}`].object!.enabled = false;
  }
  role(sbx, 'Lab', both('OR', who('dept', ['Lab']), on(sbx, 'Badges', 'zone', ['lab'])));
  role(sbx, 'Groups', on(sbx, 'HR', 'memberOf', ['cn=b'], 'ENTITLEMENT'));
  role(sbx, 'Odd', on(sbx, 'HR', 'status', ['x'], 'ACCOUNT', 'NOT_EQUALS'));
  role(sbx, 'Two towns', who('town', ['Oslo', 'Rome']));
  prd.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: { attributeTransforms: ['lcs', 'dept', 'town'].map((n) => ({ identityAttributeName: n, transformDefinition: { type: 'none', attributes: { attributeName: n } } })) } }));
  const rows: any[] = [];
  for (let i = 0; i < 600; i++) {
    const n = `h${String(i).padStart(3, '0')}`;
    prd.addIdentity(n, n, 'Staff', { lcs: i % 2 ? 'active' : 'gone', dept: i < 5 ? 'Lab' : 'x', town: i < 3 ? 'Oslo' : i < 7 ? 'Rome' : 'Lima' });
    prd.accountsOn.set(n, ['HR']);
    rows.push({ identity: n, Status: i % 10 === 1 ? 'leave' : i % 10 === 3 ? 'active' : 'off', memberOf: i % 100 ? ['cn=a'] : ['cn=a', 'CN=B'] });
  }
  prd.addIdentity('z1', 'Zoe', 'Staff', { lcs: 'active', dept: 'Lab' });
  prd.accountRows[id(prd, 'HR')] = rows;
  prd.accountCounts[id(prd, 'HR')] = 600;
  for (const n of ['b1', 'b2']) { prd.addIdentity(n, n, 'Staff', { town: 'Bern' }); prd.accountsOn.set(n, ['Badges']); }
  for (const n of ['Shrinks', 'Plain']) { prd.identities.b1.access.push({ type: 'ROLE', name: n }); prd.identities.b2.access = prd.identities.b2.access.filter((x) => x.name !== n); }
  prd.accountRows[id(prd, 'Badges')] = [{ identity: 'b1', zone: 'small' }, { identity: 'b2', zone: 'small' }, { identity: 'h001', zone: 'lab' }, { identity: 'h009', zone: 'LAB' }, { identity: 'h010', zone: 'hall' }, { zone: 'lab' }];
  prd.accountCounts[id(prd, 'Badges')] = 6;
  for (const n of ['h001', 'h009', 'h010']) prd.accountsOn.set(n, ['HR', 'Badges']);
  writeFileSync('select.txt', ['Active staff', 'Lab', 'Groups', 'Odd', 'Two towns', 'Shrinks', 'Plain'].map((n) => `ROLE::${n}\n`).join(''));
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  writeFileSync('canaries.txt', 'h001\n');
  // Two are switched off: on or off as in the sandbox.
  writeFileSync('bundle.json', JSON.stringify({ ...JSON.parse(readFileSync('bundle.json', 'utf8')), workflowState: 'follow' }));
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R6', '--ticket', 'R6', '--author', 'a', '--canaries', 'canaries.txt');
  const a = JSON.parse(readFileSync('runs/R6/plan.json', 'utf8')).analysis, of = (n: string) => a.access.find((x: any) => x.key === `ROLE::${n}`);
  assert.deepEqual([of('Active staff').gained, of('Active staff').lost], [60, 0], JSON.stringify(of('Active staff')));
  assert.deepEqual(of('Active staff').canaries.gained, ['h001']);
  // Five by department, h009 by the badge, Zoe without any account; h001 fits twice and counts once.
  // The rule took h003 and h013 today, but only one of them has the role yet.
  assert.deepEqual([of('Shrinks').gained, of('Shrinks').lost, of('Plain').gained ?? 0, of('Plain').lost], [0, 1, 0, 1], JSON.stringify([of('Shrinks'), of('Plain')]));
  assert.equal(of('Lab').gained, 7, JSON.stringify(of('Lab')));
  assert.equal(of('Groups').gained, 6);
  assert.equal(of('Two towns').gained, 7);
  assert.equal(of('Odd').predictable, false);
  assert.match(a.reach.find((r: any) => r.key === 'ROLE::Odd').what, /was not counted: its rule also takes people without an account/);
});

test('new objects that do affect people: a profile that takes some over, a source that is named already, a state people have already', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd]) t.add(item('SOURCE', 'HR', { connectorAttributes: {} }));
  const acc = (attributeName: string, sourceName: string) => ({ type: 'accountAttribute', attributes: { attributeName, sourceName } });
  const cfg = (source: string) => ({ attributeTransforms: [{ identityAttributeName: 'department', transformDefinition: acc('d', source) }] });
  // The lower number is the higher priority.
  prd.add(item('IDENTITY_PROFILE', 'First', { priority: 10, identityAttributeConfig: cfg('HR') }));
  prd.add(item('IDENTITY_PROFILE', 'Last', { priority: 90, identityAttributeConfig: cfg('Badges') }));
  sbx.add(item('SOURCE', 'Badges', { connectorAttributes: {} }));
  sbx.add(item('IDENTITY_PROFILE', 'Middle', { priority: 50, authoritativeSource: ref('SOURCE', 'HR'), identityAttributeConfig: cfg('HR') }));
  sbx.add(item('LIFECYCLE_STATE', 'Last / frozen', { name: 'frozen', technicalName: 'frozen', enabled: true, identityProfileRef: { type: 'IDENTITY_PROFILE', id: 'x', name: 'Last' }, accountActions: [{ action: 'DISABLE', allSources: true }] }));
  prd.add(item('ROLE', 'Everybody in sales', { enabled: true, membership: { type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: 'Sales' } }, accessProfiles: [] }));
  const id = prd.objects['SOURCE::HR'].self!.id!, rows: any[] = [];
  for (let i = 0; i < 10; i++) {
    const n = `n${i}`;
    // Four stay in First, three move from Last, three have no profile yet.
    if (i < 7) { prd.addIdentity(n, n, i < 4 ? 'First' : 'Last', { d: 'x' }); prd.accountsOn.set(n, ['HR']); }
    rows.push({ ...(i < 7 ? { identity: n } : {}), d: 'Sales' });
  }
  prd.identities.n4.attributes = { cloudLifecycleState: 'frozen' };
  prd.accountRows[id] = rows; prd.accountCounts[id] = 10;
  writeFileSync('select.txt', 'IDENTITY_PROFILE::Middle\nSOURCE::Badges\nLIFECYCLE_STATE::Last / frozen\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R7', '--ticket', 'R7', '--author', 'a');
  const a = JSON.parse(readFileSync('runs/R7/plan.json', 'utf8')).analysis, of = (k: string) => a.reach.find((r: any) => r.key === k);
  assert.match(of('IDENTITY_PROFILE::Middle').what, /has 10 accounts\. 4 people stay in the identity profile they are in today\. 3 people move into this profile from another one, because this one has a higher priority\. .* SailPoint creates about 3 new identities\. 6 people get the role Everybody in sales/);
  assert.equal(of('IDENTITY_PROFILE::Middle').people, 6);
  assert.match(JSON.stringify(a.findings), /3 people move from another identity profile into this new one/);
  assert.match(of('SOURCE::Badges').what, /^This source is new, but identity profile Last in the target already uses its name\. This can change the values of 3 people/);
  assert.match(of('LIFECYCLE_STATE::Last / frozen').what, /^This state is new\. 1 person already has this lifecycle state value, so its actions apply to them .*disable accounts on all sources/);
  assert.match(reachInShort(a.reach), /Middle: 3 people move into it from another identity profile\.\nSource Badges: 3 people could get new values when it is aggregated for the first time\./);
  const later = (key: string, what: string) => ({ key, change: 'changed' as const, people: 0, later: true, what: `No one changes when this is deployed. ${what}` });
  assert.equal(reachInShort([later('CONNECTOR_RULE::R', 'Used by source HR.'), later('SOURCE::HR', '100,000 people have an account on it.')]), 'No one changes when this is deployed.\nConnector rule R: Used by source HR.\nSource HR: 100,000 people have an account on it.');
  assert.equal(reachInShort([{ key: 'TRANSFORM::T', change: 'changed', people: 40, what: 'Long.', unseen: 2, who: [{ what: 'Lose the role Lab', total: 1, few: ['A'] }, { what: 'Get another firstname', total: 40, few: ['A'] }] }]),
    'Transform T: 1 person loses the role Lab, because they no longer match its membership rule. 40 people get another firstname. 2 more people could not be checked, because SailPoint has a processing error for them.');
});

test('a role whose rule changes together with the values of the people says both, and an attribute sync says what is written from now on', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd] as FakeTenant[]) {
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: staff(t === sbx ? 'dept2' : 'dept') }));
    t.add(item('ROLE', 'Sales', { enabled: true, membership: { type: 'STANDARD', criteria: rule(t === sbx ? 'Finance' : 'Sales') }, accessProfiles: [] }));
  }
  prd.addIdentity('s1', 'Sue Sales', 'Staff', { dept: 'Sales', dept2: 'Finance', lcs: 'active', lcs2: 'active' });
  const sync = (firstname: boolean, email: boolean) => ({ attributes: [{ name: 'firstname', displayName: 'First name', enabled: firstname, target: 'givenName' }, { name: 'email', displayName: 'Email', enabled: email, target: 'mail' }] });
  (sbx as any).ext.attrSync['SBX-HR'] = sync(true, false); (prd as any).ext.attrSync['PRD-HR'] = sync(false, true);
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { source_details: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    writeFileSync('select.txt', 'IDENTITY_PROFILE::Staff\nROLE::Sales\nSOURCE_ATTR_SYNC::HR\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    await cli('plan', '--bundle', 'b.json', '--run', 'runs/R9', '--ticket', 'R9', '--author', 'a');
  } finally { delete process.env.ISCDM_POLICY; }
  const what = (k: string) => JSON.parse(readFileSync('runs/R9/plan.json', 'utf8')).analysis.reach.find((r: any) => r.key === k)?.what;
  assert.match(what('ROLE::Sales'), /1 person loses this role\. .*Those numbers use the values people have today\. This deployment also changes values of people in the identity profile Staff\. After that, 1 person gets it\./);
  assert.match(what('SOURCE_ATTR_SYNC::HR'), /an account on the source HR\. From now on, SailPoint updates firstname \(givenName on the account\) whenever the value changes for that person\. SailPoint no longer updates email \(mail on the account\)\./);
});

test('a large profile: SailPoint is asked about 300 people, the app works out the others when it comes to the same answers, and not otherwise', async () => {
  const { sbx, prd } = env;
  const by = (attributeName: string) => ({ enabled: true, attributeTransforms: [{ identityAttributeName: 'department', transformDefinition: { type: 'accountAttribute', attributes: { sourceName: 'HR', attributeName } } }] });
  for (const t of [sbx, prd] as FakeTenant[]) {
    t.add(item('IDENTITY_PROFILE', 'Staff', { identityAttributeConfig: by(t === sbx ? 'next' : 'dept') }));
    t.add(item('ROLE', 'Lab', { enabled: true, membership: { type: 'STANDARD', criteria: rule('Lab') }, accessProfiles: [] }));
  }
  // Two of 900 are the rare case, and none of them is among the first 300.
  const rows = Array.from({ length: 900 }, (_, i) => ({ identity: `p${String(i).padStart(4, '0')}`, dept: 'Office', next: i === 700 || i === 899 ? 'Lab' : 'Office' }));
  for (const r of rows) prd.addIdentity(r.identity, `Acme ${r.identity}`, 'Staff', { dept: r.dept, next: r.next });
  const id = prd.objects['SOURCE::HR'].self!.id!;
  prd.accountRows[id] = rows; prd.accountCounts[id] = 900;
  const planned = async (run: string) => {
    const from = prd.calls.length;
    writeFileSync('select.txt', 'IDENTITY_PROFILE::Staff\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    await cli('plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'a');
    const plan = JSON.parse(readFileSync(`runs/${run}/plan.json`, 'utf8'));
    return { sample: Object.values(plan.impact.profiles as Record<string, any>).find((x) => x.sample?.people === 900)!.sample, points: points(plan).filter((x) => /role/.test(x.text)), what: plan.analysis.reach[0].what, people: inBrief(plan).lines.find((l) => l.label === 'People')!.text, asked: prd.calls.slice(from).filter((c) => /identity-preview/.test(c)).length };
  };
  prd.profileCounts[prd.objects['IDENTITY_PROFILE::Staff'].self!.id!] = 903;
  const own = await planned('R1');
  assert.match(own.what, /3 more people in this profile could not be checked/);
  assert.deepEqual([own.sample.looked, own.sample.own, own.sample.roles, own.asked], [900, 600, { Lab: { gain: 2, lose: 0 } }, 300]);
  assert.match(own.what, /2 people get the role Lab.*SailPoint confirmed 300 people\. The app worked out the others in the same way\./);
  assert.match(own.people, /^2 people get the role Lab, when SailPoint next processes them\./, 'the approver is not told that nobody gets access');
  // The role isn't in the deployment, and its people change all the same: the approver reads it at the top.
  assert.deepEqual(own.points.map((x) => [x.weight, x.text]), [['break', 'This deployment changes values of people in the identity profile "Staff", and some roles depend on those values. Lab: 2 people get this role. This happens when SailPoint next processes these people.']]);
  // The accounts say something else than SailPoint makes of them: only its answers count.
  prd.accountRows[id] = rows.map((r) => ({ ...r, next: 'Lab' }));
  const theirs = await planned('R2');
  assert.deepEqual([theirs.sample.looked, theirs.sample.own ?? 0, theirs.asked], [300, 0, 300]);
  assert.match(theirs.what, /This is an estimate from 300 people picked at random/);
  assert.match(theirs.what, /The rule of the role Lab \(department\) uses a value that changes\. None of the people we checked gets or loses it\. The others were not checked\./);
  assert.deepEqual(theirs.points.map((x) => x.weight), ['look']);
  assert.match(theirs.points[0].text, /^Values in the identity profile "Staff" change, and the role Lab depends on department\. The app checked 300 of 900 people, and none of them gets or loses it\./);
  // One person has two accounts on the source: SailPoint is asked.
  prd.accountRows[id] = [...rows, { ...rows[700], next: 'Office' }]; prd.accountCounts[id] = 901;
  const two = await planned('R3');
  assert.deepEqual([two.sample.looked, two.sample.own, two.asked, two.sample.roles], [900, 599, 301, { Lab: { gain: 2, lose: 0 } }]);
});

test('three new groups that start empty are said once, with the names, who is missing and the notes', () => {
  const group = (name: string, answer: string) => ({ id: `members:GOVERNANCE_GROUP::${name}`, key: `GOVERNANCE_GROUP::${name}`, text: `${name} starts empty in acme.`, fact: 'The group has 0 members.', proof: { kind: 'found', checked: '', answer } });
  const made = (names: [string, string][]) => inBrief({ author: 'avery', target: 'acme', bundleHash: 'h', blockers: [], adds: names.map(([x]) => `GOVERNANCE_GROUP::${x}`), modifies: {}, cautions: names.map(([x, a]) => group(x, a)), warnings: [] } as any).attention;
  const two: [string, string][] = [['Acme A', 'Kim Park (kim@acme.example): not found'], ['Acme B', 'Kim Park (kim@acme.example): not found\nNoor Haddad (noor@acme.example): found']];
  assert.equal(made(two).length, 2);
  const one = made([...two, ['Acme C', 'Lee Moss (lee@acme.example): not found']]);
  assert.equal(one.length, 1);
  assert.equal(one[0].text, "3 new governance groups start empty in acme, because SailPoint doesn't copy the members of a group: Acme A, Acme B, Acme C. 2 of their members are not in acme yet: Kim Park, Lee Moss. Until members are added, nobody can approve requests that go to these groups.");
  assert.equal(one[0].parts!.length, 3);
});
