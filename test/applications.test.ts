// Applications of the Request Center: read with their access profiles, written in two calls, put back and taken away again.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { main } from '../src/cli';
import { inUse } from '../src/deletes';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const SBX_USER = 'a'.repeat(32);
const KEY = 'APPLICATION::Acme Expenses';
const ap = (name: string, source: string) => item('ACCESS_PROFILE', name, { name, description: name, enabled: true, requestable: true, entitlements: [], owner: { type: 'IDENTITY', id: source === 'PRD-HR' ? 'u1' : SBX_USER, name: 'Acme User 1' }, source: { type: 'SOURCE', id: source, name: 'HR' } });
const app = (o: object) => ({ name: 'Acme Expenses', description: 'Expenses', enabled: true, provisionRequestEnabled: true, appCenterEnabled: true, matchAllAccounts: false, ...o });
const now = () => env.prd.objects[KEY]?.object as any;
const names = (o: any) => (o.accessProfiles ?? []).map((v: any) => Object.values(env.prd.objects).find((x) => x.self!.id === (v.id ?? v))?.self?.name).sort();

beforeEach(async () => {
  env = await setup();
  for (const [t, hr] of [[env.sbx, 'SBX-HR'], [env.prd, 'PRD-HR']] as const) for (const n of ['Read', 'Write', 'Admin']) t.add(ap(n, hr));
  const id = (n: string) => ({ type: 'ACCESS_PROFILE', id: env.sbx.objects[`ACCESS_PROFILE::${n}`].self!.id, name: n });
  env.sbx.add(item('APPLICATION', 'Acme Expenses', app({ id: 'SBX-APP', owner: { type: 'IDENTITY', id: SBX_USER, name: 'Acme User 1' }, accountSource: { type: 'SOURCE', id: 'SBX-HR', name: 'HR' }, accessProfiles: [id('Read'), id('Write')] }), 'SBX-APP'));
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { applications: true, retire: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  writeFileSync('select.txt', `${KEY}\n`);
});
afterEach(async () => { delete process.env.ISCDM_POLICY; await env.stop(); });
const go = async (id: string): Promise<any> => {
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
  const planned = await cli('plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'a');
  const p = json(`runs/${id}/plan.json`);
  assert.equal(planned, 0, JSON.stringify(p.blockers));
  assert.equal(await cli('approve', '--run', `runs/${id}`, '--approver', 'b'), 0);
  return p;
};
const out = (id: string) => ['--run', `runs/${id}`, '--actor', 'test-deployer'];

test('a new application gets the owner, source and access profiles of the target; a rollback deletes it', async () => {
  const p = await go('A1');
  assert.deepEqual(p.adds, [KEY]);
  assert.match(p.analysis.reach.find((r: any) => r.key === KEY).what, /^People find it in the Request Center, with 2 access profiles to ask for\. Nobody gets or loses access by it\.$/);
  assert.equal(await cli('apply', ...out('A1')), 0);
  assert.equal(await cli('verify', ...out('A1')), 0);
  const a = now();
  assert.deepEqual([a.enabled, a.provisionRequestEnabled, a.appCenterEnabled, a.matchAllAccounts, a.accountSource.id, names(a)], [true, true, true, false, 'PRD-HR', ['Read', 'Write']]);
  assert.equal(a.owner.id, 'u1');
  assert.ok(!JSON.stringify(env.prd.writes.filter((w) => w.key === KEY)).includes('SBX-'), 'no id of the sandbox is sent');
  assert.equal(await cli('rollback', ...out('A1'), '--reason', 'test', '--delete-added'), 0);
  assert.equal(now(), undefined);
});

test('an access profile of the same deployment that SailPoint does not know everywhere yet: the change is sent again', async () => {
  delete env.prd.objects['ACCESS_PROFILE::Read'];
  const id = { type: 'ACCESS_PROFILE', id: env.sbx.objects['ACCESS_PROFILE::Read'].self!.id, name: 'Read' };
  (env.sbx.objects[KEY].object as any).accessProfiles = [id];
  (env.sbx.objects['ACCESS_PROFILE::Read'].object as any).enabled = false;
  writeFileSync('select.txt', `${KEY}\nACCESS_PROFILE::Read\n`);
  process.env.ISCDM_RETRY_BASE_SECONDS = '0';
  try {
    env.prd.ext.notKnownYet = 3;
    await go('N1');
    const said: string[] = [], say = (s: string) => void said.push(s);
    assert.equal(await main(['apply', ...out('N1')], say, say), 0, said.join('\n'));
    assert.deepEqual([names(now()), env.prd.ext.notKnownYet, env.prd.writes.filter((w) => w.key === KEY && w.op === 'create').length], [['Read'], 0, 1]);
  } finally { delete process.env.ISCDM_RETRY_BASE_SECONDS; }
});

test('a changed application: only what differs is sent, and a rollback puts it back', async () => {
  const id = (n: string) => ({ type: 'ACCESS_PROFILE', id: env.prd.objects[`ACCESS_PROFILE::${n}`].self!.id, name: n });
  env.prd.add(item('APPLICATION', 'Acme Expenses', app({ id: 'PRD-APP', description: 'Old', owner: { type: 'IDENTITY', id: 'u1', name: 'Acme User 1' }, accountSource: { type: 'SOURCE', id: 'PRD-HR', name: 'HR', useForPasswordManagement: true }, accessProfiles: [id('Write'), id('Admin')] }), 'PRD-APP'));
  const p = await go('A2');
  assert.deepEqual(p.adds, []);
  assert.match(p.analysis.reach.find((r: any) => r.key === KEY).what, /They can no longer ask there for Admin\./);
  const said: string[] = [], say = (s: string) => void said.push(s);
  assert.equal(await main(['apply', ...out('A2')], say, say), 0, said.join('\n'));
  assert.equal(await main(['verify', ...out('A2')], say, say), 0, said.join('\n'));
  assert.deepEqual([now().description, names(now())], ['Expenses', ['Read', 'Write']]);
  assert.deepEqual(env.prd.writes.filter((w) => w.key === KEY).map((w: any) => w.body.map((o: any) => o.path)), [['/description', '/accessProfiles']]);
  assert.equal(await cli('rollback', ...out('A2'), '--reason', 'test'), 0);
  assert.deepEqual([now().description, names(now())], ['Old', ['Admin', 'Write']]);
  // The same again: nothing to do.
  Object.assign(env.prd.objects[KEY].object as any, { description: 'Expenses', accessProfiles: [id('Write'), id('Read')] });
  await cli('plan', '--bundle', 'b.json', '--run', 'runs/A3', '--ticket', 'A3', '--author', 'a');
  assert.deepEqual([json('runs/A3/plan.json').adds, json('runs/A3/plan.json').modifies], [[], {}]);
});

test('an application that can not be completed is taken away again', async () => {
  await go('A4');
  env.prd.ext.refuseApplicationChange = true;
  assert.notEqual(await cli('apply', ...out('A4')), 0);
  assert.equal(now(), undefined);
});

test('an access profile of an application is in use', () => {
  const a = env.sbx.objects['ACCESS_PROFILE::Read'];
  assert.deepEqual(inUse('ACCESS_PROFILE::Read', a, Object.values(env.sbx.objects)).usedBy, [KEY]);
});
