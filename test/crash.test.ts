/** The computer running a deploy is switched off mid-write: trying again finishes the deploy, rollback still knows it all. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { cli as run, setup } from './helpers';

const CLI = join(__dirname, '..', 'src', 'cli.js');
const KEYS = ['ACCESS_PROFILE::ZZ Changed', 'ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role'];

async function world() {
  const env = await setup();
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'AD', {}, 'SBX-AD'));
  const prdAd = prd.objects['SOURCE::AD'].self!.id!;
  prd.entitlements.push({ id: 'PRD-E1', name: 'VPN', source: 'AD' });
  prd.addIdentity('own1', 'Acme Owner', 'Employees', { name: 'Acme Owner' });
  const owner = { type: 'IDENTITY', id: 'SBX-OWNER', name: 'Acme Owner' };
  const ap = sbx.add(item('ACCESS_PROFILE', 'ZZ VPN', {
    description: 'new', enabled: true, requestable: true, owner,
    source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'SBX-E1', name: 'VPN' }],
  }));
  sbx.add(item('ROLE', 'ZZ VPN Role', {
    description: 'role', enabled: true, requestable: false, owner,
    accessProfiles: [{ type: 'ACCESS_PROFILE', id: ap.self!.id, name: 'ZZ VPN' }], entitlements: [],
  }));
  const common = { enabled: false, requestable: false, owner, source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' }, entitlements: [] };
  sbx.add(item('ACCESS_PROFILE', 'ZZ Changed', { ...common, description: 'new text' }));
  prd.add(item('ACCESS_PROFILE', 'ZZ Changed', { ...common, owner: { type: 'IDENTITY', id: 'own1', name: 'Acme Owner' },
    source: { type: 'SOURCE', id: prdAd, name: 'AD' }, description: 'old text' }));
  writeFileSync('select.txt', KEYS.join('\n') + '\n');
  assert.equal(await run('export', '--out', 'C1.json', '--select', 'select.txt'), 0);
  assert.equal(await run('plan', '--bundle', 'C1.json', '--run', 'runs/C1', '--ticket', 'C1', '--author', 'test-author'), 0);
  assert.equal(await run('approve', '--run', 'runs/C1', '--approver', 'test-approver'), 0);
  return env;
}

/** Starts the deploy in its own process and kills it while SailPoint holds the role's create. */
async function deployAndPullThePlug(env: Awaited<ReturnType<typeof world>>): Promise<void> {
  const child = spawn(process.execPath, [CLI, 'apply', '--run', 'runs/C1', '--actor', 'test-deployer'], { cwd: env.dir, env: process.env, stdio: 'ignore' });
  for (let i = 0; i < 300 && env.prd.hung === 0; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(env.prd.hung, 1, 'the deploy reached the role');
  child.kill('SIGKILL');
  await new Promise((r) => child.once('exit', r));
  env.prd.hangWrites.clear();
}
const creates = (env: Awaited<ReturnType<typeof world>>, key: string) => env.prd.writes.filter((w) => w.op === 'create' && w.key === key).length;
const deployed = () => JSON.parse(readFileSync('runs/C1/deploy.json', 'utf8'));

for (const mode of ['lost', 'landed'] as const) {
  test(`switched off while the role's create was ${mode === 'lost' ? 'on its way' : 'done but unanswered'}: deploying again finishes once`, async () => {
    const env = await world();
    try {
      env.prd.hangWrites.set('ZZ VPN Role', mode);
      await deployAndPullThePlug(env);
      assert.equal(creates(env, 'ROLE::ZZ VPN Role'), mode === 'landed' ? 1 : 0);

      assert.equal(await run('apply', '--run', 'runs/C1', '--actor', 'test-deployer'), 0);
      assert.equal(deployed().deploy.status, 'COMPLETE');
      assert.equal(creates(env, 'ACCESS_PROFILE::ZZ VPN'), 1, 'access profile created once');
      assert.equal(creates(env, 'ROLE::ZZ VPN Role'), 1, 'role created once');
      const created = deployed().objects.filter((c: { action: string }) => c.action === 'created').map((c: { key: string }) => c.key).sort();
      assert.deepEqual(created, ['ACCESS_PROFILE::ZZ VPN', 'ROLE::ZZ VPN Role'], 'rollback knows what this deploy created');

      assert.equal(await run('rollback', '--run', 'runs/C1', '--actor', 'test-deployer', '--delete-added'), 0);
      assert.ok(!('ROLE::ZZ VPN Role' in env.prd.objects) && !('ACCESS_PROFILE::ZZ VPN' in env.prd.objects), 'rollback removed both');
      assert.equal(env.prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'old text', 'rollback restored the changed one');
    } finally {
      await env.stop();
    }
  });
}

test('switched off mid-deploy, then rolled back instead: everything it wrote is undone, the unanswered create too', async () => {
  const env = await world();
  try {
    env.prd.hangWrites.set('ZZ VPN Role', 'landed');
    await deployAndPullThePlug(env);
    const j = JSON.parse(readFileSync('runs/C1/deploy-journal.json', 'utf8'));
    assert.equal(j.writing?.key, 'ROLE::ZZ VPN Role', 'the journal shows what was being written');
    assert.equal(await run('rollback', '--run', 'runs/C1', '--actor', 'test-deployer', '--delete-added'), 0);
    assert.ok(!('ROLE::ZZ VPN Role' in env.prd.objects) && !('ACCESS_PROFILE::ZZ VPN' in env.prd.objects));
    assert.equal(env.prd.objects['ACCESS_PROFILE::ZZ Changed'].object!.description, 'old text');
  } finally {
    await env.stop();
  }
});
