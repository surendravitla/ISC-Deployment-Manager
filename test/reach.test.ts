/** Whom each object of a deployment touches: a line for every kind, before it is deployed. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { fits } from '../src/impact';
import { reachInShort } from '../src/reach';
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
  prd.entitlements = [{ id: 'e1', name: 'crm-user', source: 'HR' }];
  prd.addIdentity('s1', 'Sue Sales', 'Staff', { dept: 'Sales', dept2: 'Finance', lcs: 'active', lcs2: 'leaver' }, [{ type: 'ACCESS_PROFILE', name: 'CRM Users' }]);
  prd.addIdentity('s2', 'Sam Sales', 'Staff', { dept: 'Sales', dept2: 'Sales', lcs: 'active', lcs2: 'active' });
  prd.accountsOn.set('s1', ['HR']);
  const keys = ['SOURCE::HR', 'SOURCE::New App', 'IDENTITY_PROFILE::Staff', 'LIFECYCLE_STATE::leaver', 'ACCESS_PROFILE::CRM Users', 'GOVERNANCE_GROUP::Approvers', 'TRANSFORM::Lonely', 'NOTIFICATION_TEMPLATE::Welcome', 'WORKFLOW::Cleanup'];
  writeFileSync('select.txt', `${keys.join('\n')}\n`);
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R1', '--ticket', 'R1', '--author', 'a');
  const plan = JSON.parse(readFileSync('runs/R1/plan.json', 'utf8'));
  const by = new Map<string, any>(plan.analysis.reach.map((r: any) => [r.key, r]));
  const all = [...plan.adds, ...Object.keys(plan.modifies)];
  assert.deepEqual(all.filter((k: string) => !by.has(k)), [], 'a line for every object');
  assert.equal(all.length, keys.length, all.join());
  const says = (k: string, re: RegExp, people?: number | null) => { assert.match(by.get(k).what, re); if (people !== undefined) assert.equal(by.get(k).people, people, k); };
  says('IDENTITY_PROFILE::Staff', /2 people are in it\. 1 person gets another lifecycle state \(active to leaver: 1\)\. The state "leaver" does this to them: disable accounts on all sources\. 1 person loses the role Sales, because/, 2);
  says('SOURCE::New App', /nobody has an account on it until its first aggregation/, 0);
  says('SOURCE::HR', /1 person has an account on it/, 1);
  says('LIFECYCLE_STATE::leaver', /in this state today\. What changes happens/);
  says('ACCESS_PROFILE::CRM Users', /2 people have it today and keep the same access/, 0);
  says('GOVERNANCE_GROUP::Approvers', /Nothing in the target uses it, so nobody is touched/);
  says('TRANSFORM::Lonely', /Nothing in the target uses it, so nobody is touched/, 0);
  says('NOTIFICATION_TEMPLATE::Welcome', /whole tenant: 4 people/, 4);
  says('WORKFLOW::Cleanup', /can't be counted before\. It has run 12 times so far/, null);
  assert.match(readFileSync('runs/R1/plan.md', 'utf8'), /Who each object touches/);
  assert.match(reachInShort(plan.analysis.reach), /^Identity profile Staff: 2 people|^Notification/);
  assert.equal(reachInShort([{ key: 'ROLE::A', change: 'new', people: 0, what: 'x' }, { key: 'ROLE::B', change: 'new', people: 0, what: 'x' }]), 'Nobody is touched by any of the 2 objects today.');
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
  assert.equal(r.people, 3);
  assert.match(r.what, /1 person gets another lifecycle state \(active to leaver: 1\)/);
  assert.match(r.what, /Not worked out: phone \(the source Phones isn't in the target yet\), costCenter \(Illegal value "costCenter" for field "attributeName"\)/);
});

test('a role rule is worked out for one person the way the search does it', () => {
  const v = new Map([['department', 'Sales']]);
  assert.equal(fits(rule('sales'), v), true);
  assert.equal(fits({ operation: 'AND', children: [rule('Sales'), { ...rule('x'), operation: 'NOT_EQUALS' }] }, v), true);
  assert.equal(fits({ operation: 'OR', children: [rule('Sales'), { ...rule('x'), key: { type: 'ACCOUNT', property: 'x' } }] }, v), null);
});
