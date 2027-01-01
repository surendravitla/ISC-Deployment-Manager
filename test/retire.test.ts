/** Retiring an application: its role, access profile and source deleted in one deployment, and what a rollback can bring back. */
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Env, cli, setup } from './helpers';
import { item } from '../src/testing/fakeTenant';
import { withPseudoItems } from '../src/coverage';
import { deletesInOrder } from '../src/deletes';

let env: Env;
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const ref = (type: string, name: string, id?: string) => ({ type, name, ...(id ? { id } : {}) });
const SRC = 'SOURCE::Acme Old App', AP = 'ACCESS_PROFILE::Acme Old Access', ROLE = 'ROLE::Acme Old Role';

beforeEach(async () => {
  env = await setup();
  const { prd } = env;
  prd.add(item('SOURCE', 'Acme Old App', { name: 'Acme Old App', connectorName: 'Delimited File', type: 'DelimitedFile', connector: 'delimited-file-angularsc', connectorAttributes: { delimiter: ',' } }, 'SRC-OLD'));
  prd.accountCounts['SRC-OLD'] = 1240;
  prd.entitlements.push({ id: 'ent-old', name: 'old-reader', source: 'Acme Old App' });
  prd.add(item('ACCESS_PROFILE', 'Acme Old Access', { name: 'Acme Old Access', enabled: true, source: ref('SOURCE', 'Acme Old App', 'SRC-OLD'), entitlements: [ref('ENTITLEMENT', 'old-reader', 'ent-old')] }, 'AP-OLD'));
  prd.add(item('ROLE', 'Acme Old Role', { name: 'Acme Old Role', enabled: true, accessProfiles: [ref('ACCESS_PROFILE', 'Acme Old Access', 'AP-OLD')], entitlements: [] }, 'ROLE-OLD'));
  process.env.ISCDM_POLICY = 'policy.json';
});
afterEach(async () => { delete process.env.ISCDM_POLICY; await env.stop(); });

async function plan(run: string, keys: string[], features: Record<string, boolean> = { retire: true }, select = 'TRANSFORM::Email Lower\n') {
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features } }));
  writeFileSync('select.txt', select);
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  writeFileSync('bundle.json', JSON.stringify(withPseudoItems(json('bundle.json'), [], keys)));
  const code = await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'author');
  return { code, p: json(`runs/${run}/plan.json`) };
}

test('retiring is off by default, and a source that an access profile uses is not deleted by itself', async () => {
  const off = await plan('T1', [SRC], { deletes: true });
  assert.equal(off.code, 1);
  assert.match(off.p.blockers.join('|'), /Retire sources, roles and profiles/);
  const used = await plan('T2', [SRC]);
  assert.equal(used.code, 1);
  assert.match(used.p.blockers.join('|'), /still used in acme by ACCESS_PROFILE::Acme Old Access. Delete that in the same deployment/);
});

test('an application of the Request Center that uses it is named, also where the app does not deploy applications', async () => {
  const { prd } = env;
  prd.add(item('APPLICATION', 'Acme Portal', { name: 'Acme Portal', description: 'x', enabled: true, accountSource: ref('SOURCE', 'Acme Old App', 'SRC-OLD'), accessProfiles: ['AP-OLD'] }, 'APP-OLD'));
  const { code, p } = await plan('T2B', [SRC, AP, ROLE]);
  assert.equal(code, 1);
  assert.match(p.blockers.join('|'), /SOURCE::Acme Old App: still used in acme by APPLICATION::Acme Portal/);
  assert.match(p.blockers.join('|'), /ACCESS_PROFILE::Acme Old Access: still used in acme by APPLICATION::Acme Portal/);
});

test('role, access profile and source of an application are deleted together in the right order, and come back as far as they can', async () => {
  const { prd } = env;
  assert.deepEqual(deletesInOrder([SRC, AP, ROLE]), [ROLE, AP, SRC]);
  const { code, p } = await plan('T3', [SRC, AP, ROLE]);
  assert.equal(code, 0, p.blockers.join(' | '));
  assert.equal(p.risk.level, 'high');
  const said = p.cautions.map((c: any) => c.text).join('\n');
  assert.match(said, /SOURCE::Acme Old App is deleted from acme\. 1,240 accounts \(.*\) and .* go with it\..*can't bring back its accounts, entitlements, passwords/);
  assert.match(said, /ROLE::Acme Old Role.* deleted from acme.*(lose|No one has)/);
  assert.equal(await cli('approve', '--run', 'runs/T3', '--approver', 'approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/T3', '--actor', 'deployer'), 0);
  for (const k of [SRC, AP, ROLE]) assert.ok(!(k in prd.objects), `${k} is gone`);
  await cli('verify', '--run', 'runs/T3', '--actor', 'deployer');
  assert.equal(json('runs/T3/verify.json').configCheck.notDeleted, undefined);
  prd.entitlements = prd.entitlements.filter((e) => e.source !== 'Acme Old App');
  // Not everything can come back, so a pipeline is told.
  assert.equal(await cli('rollback', '--run', 'runs/T3', '--actor', 'deployer', '--reason', 'test'), 1);
  for (const k of [SRC, AP, ROLE]) assert.ok(k in prd.objects, `${k} is back`);
  assert.deepEqual([(prd.objects[AP].object as any).enabled, (prd.objects[AP].object as any).entitlements], [false, []]);
  const r = json('runs/T3/rollback.json');
  assert.deepEqual([...r.restored].filter((k: string) => k.includes('Old')).sort(), [AP, ROLE, SRC]);
  assert.match(r.notPutBack.map((n: any) => `${n.key}: ${n.reason}`).join('\n'), /Acme Old Access: Created again switched off and without its entitlements/);
});

test('an object that was to be deleted and is still there fails the verification', async () => {
  const { prd } = env;
  assert.equal((await plan('T4', [ROLE])).code, 0);
  assert.equal(await cli('approve', '--run', 'runs/T4', '--approver', 'approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/T4', '--actor', 'deployer'), 0);
  prd.add(item('ROLE', 'Acme Old Role', { name: 'Acme Old Role', enabled: true, accessProfiles: [] }, 'ROLE-AGAIN'));
  assert.notEqual(await cli('verify', '--run', 'runs/T4', '--actor', 'deployer'), 0);
  assert.deepEqual(json('runs/T4/verify.json').configCheck.notDeleted, [ROLE]);
});

test('what counts is the target as the deployment leaves it: a use it adds stops the delete, a use it takes away does not', async () => {
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'Acme Old App', { name: 'Acme Old App' }, 'SBX-OLD'));
  sbx.add(item('ACCESS_PROFILE', 'Acme New Access', { name: 'Acme New Access', enabled: false, source: ref('SOURCE', 'Acme Old App', 'SBX-OLD'), entitlements: [] }, 'AP-NEW'));
  sbx.add(item('ROLE', 'Acme Old Role', { name: 'Acme Old Role', enabled: true, accessProfiles: [], entitlements: [] }, 'ROLE-SB'));
  const adds = await plan('T5', [SRC, AP, ROLE], { retire: true }, 'ACCESS_PROFILE::Acme New Access\n');
  assert.equal(adds.code, 1);
  assert.match(adds.p.blockers.join('|'), /still used in acme by ACCESS_PROFILE::Acme New Access/);
  const both = await plan('T6', [ROLE], { retire: true }, `${ROLE}\n`);
  assert.match(both.p.blockers.join('|'), /writes it and deletes it/);
  const drops = await plan('T7', [AP], { retire: true }, `${ROLE}\n`);
  assert.equal(drops.code, 0, drops.p.blockers.join(' | '));
  assert.equal(await cli('approve', '--run', 'runs/T7', '--approver', 'approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/T7', '--actor', 'deployer'), 0);
  assert.deepEqual([(prd.objects[ROLE].object as any).accessProfiles, AP in prd.objects], [[], false]);
  await cli('rollback', '--run', 'runs/T7', '--actor', 'deployer', '--reason', 'test');
  const back = prd.objects[AP];
  assert.ok(back, 'the access profile is back');
  assert.equal((prd.objects[ROLE].object as any).accessProfiles[0].id, back.self!.id, 'the role has the new one');
});

test('many roles and access profiles are deleted 50 at a time after one look at the tenant, and all come back', async () => {
  const { prd } = env;
  const keys: string[] = [];
  for (let n = 1; n <= 120; n++) {
    prd.add(item('ACCESS_PROFILE', `Acme A${n}`, { name: `Acme A${n}`, enabled: true, source: ref('SOURCE', 'Acme Old App', 'SRC-OLD'), entitlements: [ref('ENTITLEMENT', 'old-reader', 'ent-old')] }, `AP-${n}`));
    prd.add(item('ROLE', `Acme R${n}`, { name: `Acme R${n}`, enabled: true, accessProfiles: [ref('ACCESS_PROFILE', `Acme A${n}`, `AP-${n}`)], entitlements: [] }, `ROLE-${n}`));
    keys.push(`ACCESS_PROFILE::Acme A${n}`, `ROLE::Acme R${n}`);
  }
  const { code, p } = await plan('T8', keys);
  assert.equal(code, 0, p.blockers.join(' | '));
  const about = p.cautions.filter((x: any) => /^(retire|named):/.test(x.id));
  assert.equal(about.length, 1, 'one caution for what nobody has');
  assert.match(about[0].text, /and 230 more are deleted from acme\. No one has any of them/);
  assert.equal(await cli('approve', '--run', 'runs/T8', '--approver', 'approver'), 0);
  const before = prd.callTimes.length;
  assert.equal(await cli('apply', '--run', 'runs/T8', '--actor', 'deployer'), 0);
  // The checks run once more first, which reads each of them as the plan did. The deletes are a few calls.
  assert.ok(prd.callTimes.length - before < 300, `${prd.callTimes.length - before} calls for 240 deletes`);
  assert.ok(keys.every((k) => !(k in prd.objects)));
  await cli('rollback', '--run', 'runs/T8', '--actor', 'deployer', '--reason', 'test');
  assert.ok(keys.every((k) => k in prd.objects));
  assert.equal((prd.objects['ROLE::Acme R7'].object as any).accessProfiles[0].id, prd.objects['ACCESS_PROFILE::Acme A7'].self!.id);
});
