/** One object SailPoint's import refuses no longer fails the rest: it is found, held back, and can be deployed again. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { IscClient } from '../src/client';
import { deployHeldBack } from '../src/pipeline';
import { loadPolicy } from '../src/policy';
import { status } from '../src/report';
import { Run } from '../src/run';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

async function planned(names: string[], refused: string[]) {
  const env = await setup();
  for (const n of names) env.sbx.add(item('TRANSFORM', n, { type: 'upper' }));
  for (const n of refused) env.prd.refusedOnImport.add(`TRANSFORM::${n}`);
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 } }));
  writeFileSync('select.txt', names.map((n) => `TRANSFORM::${n}`).join('\n') + '\n');
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/P1', '--ticket', 'P1', '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', 'runs/P1', '--approver', 'test-approver'), 0);
  return env;
}

test('SailPoint refuses one of eight: seven are imported, the one is held back with the reason, then deployed again', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `Acme T${i + 1}`);
  const env = await planned(names, ['Acme T6']);
  try {
    const before = env.prd.importCount;
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    for (const n of names) assert.equal(`TRANSFORM::${n}` in env.prd.objects, n !== 'Acme T6', n);
    const run = new Run('runs/P1');
    const d = run.load('deploy.json');
    assert.equal(d.deploy.status, 'COMPLETE');
    assert.deepEqual(d.heldBack.map((h: { key: string; via: string }) => [h.key, h.via]), [['TRANSFORM::Acme T6', 'import']]);
    assert.match(d.heldBack[0].reason, /SailPoint's import refused it: Exception communicating with target service/);
    assert.equal(d.imported.length, 7);
    assert.ok(env.prd.importCount - before <= 8, `import jobs: ${env.prd.importCount - before}`);
    assert.ok(run.events().some((e) => e.event === 'import-in-parts'));
    assert.match(status(run)[0], /1 held back/);
    // Verification leaves the held-back object out.
    assert.equal(await cli('verify', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    // Still refused: it stays held back. Once SailPoint takes it, "Deploy held-back objects" imports it.
    const target = IscClient.fromEnv('ISC_DST');
    let out = await deployHeldBack(run, target, null, 'test-deployer');
    assert.deepEqual(out.deployed, []);
    assert.ok(out.stillHeld[0].triedAgainAt, 'the page can say it was tried again');
    assert.ok(run.events().some((e) => e.event === 'held-back-still-refused'));
    assert.ok(!run.events().some((e) => e.event === 'held-back-deployed'));
    env.prd.refusedOnImport.clear();
    out = await deployHeldBack(run, target, null, 'test-deployer');
    assert.deepEqual(out.deployed, ['TRANSFORM::Acme T6']);
    assert.ok('TRANSFORM::Acme T6' in env.prd.objects);
    assert.equal(out.stillHeld.length, 0);
  } finally {
    await env.stop();
  }
});

test('the only object is refused: the deploy fails, nothing was imported and there is nothing to roll back', async () => {
  const env = await planned(['Acme Only'], ['Acme Only']);
  try {
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 1);
    const run = new Run('runs/P1');
    assert.ok(!run.has('deploy.json'));
    assert.ok(!('TRANSFORM::Acme Only' in env.prd.objects));
    const failed = run.events().find((e) => e.event === 'deploy-failed') as any;
    assert.deepEqual(failed.imported, []);
  } finally {
    await env.stop();
  }
});

test('a rollback with delete counts only what was written, not the objects still held back', async () => {
  const names = ['Acme R1', 'Acme R2', 'Acme R3'];
  const env = await planned(names, ['Acme R2']);
  try {
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    assert.equal(await cli('rollback', '--run', 'runs/P1', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
    const rec = new Run('runs/P1').load('rollback.json');
    assert.deepEqual([...rec.deleted].sort(), ['TRANSFORM::Acme R1', 'TRANSFORM::Acme R3']);
    assert.deepEqual(rec.manualCleanup, []);
    for (const n of names) assert.ok(!(`TRANSFORM::${n}` in env.prd.objects), n);
  } finally {
    await env.stop();
  }
});

test('stopped while finding the refused object: it shows as stopped part-way, and Deploy carries on from what landed', async () => {
  const names = Array.from({ length: 6 }, (_, i) => `Acme S${i + 1}`);
  const env = await planned(names, ['Acme S5']);
  try {
    // The first import fails as a whole; two part imports go in; then the tenant stops answering.
    env.prd.importsBeforeOutage = env.prd.importCount + 3;
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 1);
    const run = new Run('runs/P1');
    assert.ok(!run.has('deploy.json'));
    assert.ok(names.some((n) => `TRANSFORM::${n}` in env.prd.objects), 'something of the deploy is in the target');
    assert.equal(status(run)[0], 'Deploy stopped part-way');
    assert.ok(run.load('deploy-journal.json').importing.keys.length === 6);
    // Back again: the same deploy finishes, taking what is already there as its own.
    env.prd.importsBeforeOutage = null;
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    for (const n of names) assert.equal(`TRANSFORM::${n}` in env.prd.objects, n !== 'Acme S5', n);
    const d = run.load('deploy.json');
    assert.deepEqual(d.heldBack.map((h: { key: string }) => h.key), ['TRANSFORM::Acme S5']);
    assert.equal(run.load('deploy-journal.json').importing, undefined);
    assert.match(status(run)[0], /1 held back/);
    assert.equal(await cli('rollback', '--run', 'runs/P1', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
    for (const n of names) assert.ok(!(`TRANSFORM::${n}` in env.prd.objects), n);
  } finally {
    await env.stop();
  }
});

async function withProfile() {
  const env = await setup();
  const ref = { type: 'IDENTITY_PROFILE', name: 'Acme Vendors' };
  env.sbx.add(item('IDENTITY_PROFILE', 'Acme Vendors', { authoritativeSource: { type: 'SOURCE', name: 'HR' }, identityAttributeConfig: { enabled: true, attributeTransforms: [] } }));
  env.sbx.add(item('LIFECYCLE_STATE', 'Vendor Leaver', { technicalName: 'vendorleaver', enabled: true, identityProfileRef: ref }));
  env.sbx.add(item('GOVERNANCE_GROUP', 'Acme Vendor Owners', { description: 'x' }));
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 } }));
  writeFileSync('select.txt', 'IDENTITY_PROFILE::Acme Vendors\nLIFECYCLE_STATE::Vendor Leaver\nGOVERNANCE_GROUP::Acme Vendor Owners\n');
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/P1', '--ticket', 'P1', '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', 'runs/P1', '--approver', 'test-approver'), 0);
  return env;
}

test('SailPoint takes no identity profile while identity tasks run: the import waits and is sent again', async () => {
  const env = await withProfile();
  try {
    env.prd.identityTasksFor = 3;
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    assert.ok('IDENTITY_PROFILE::Acme Vendors' in env.prd.objects && 'LIFECYCLE_STATE::Vendor Leaver' in env.prd.objects);
    const d = new Run('runs/P1').load('deploy.json');
    assert.equal(d.deploy.status, 'COMPLETE');
    assert.equal((d.heldBack ?? []).length, 0);
  } finally { await env.stop(); }
});

test('an identity profile that is refused for good is held back with SailPoint\'s reason, and so is its lifecycle state', async () => {
  const env = await withProfile();
  try {
    env.prd.refusedOnImport.add('IDENTITY_PROFILE::Acme Vendors');
    assert.equal(await cli('apply', '--run', 'runs/P1', '--actor', 'test-deployer'), 0);
    const run = new Run('runs/P1');
    const d = run.load('deploy.json');
    assert.equal(d.deploy.status, 'COMPLETE');
    assert.deepEqual(d.heldBack.map((h: { key: string; because?: string }) => [h.key, h.because]), [['IDENTITY_PROFILE::Acme Vendors', undefined], ['LIFECYCLE_STATE::Acme Vendors / Vendor Leaver', 'IDENTITY_PROFILE::Acme Vendors']]);
    assert.ok('GOVERNANCE_GROUP::Acme Vendor Owners' in env.prd.objects, 'what does not need it is written');
    // Both go in together once SailPoint takes the profile.
    env.prd.refusedOnImport.clear();
    const out = await deployHeldBack(run, IscClient.fromEnv('ISC_DST'), null, 'test-deployer');
    assert.deepEqual(out.deployed.sort(), ['IDENTITY_PROFILE::Acme Vendors', 'LIFECYCLE_STATE::Acme Vendors / Vendor Leaver']);
  } finally { await env.stop(); }
});

test('two identity profiles each have an "Active" state: only the right one is changed, and rolled back', async () => {
  const env = await setup();
  const state = (profile: string, t: { objects: any }, enabled: boolean, id: string) => {
    const it = item('LIFECYCLE_STATE', 'Active', { technicalName: 'active', enabled, description: profile, identityProfileRef: { type: 'IDENTITY_PROFILE', name: profile } }, id);
    t.objects[`LIFECYCLE_STATE::${id}`] = it;
  };
  try {
    for (const p of ['Acme Staff', 'Acme Vendors']) for (const t of [env.sbx, env.prd]) t.add(item('IDENTITY_PROFILE', p, { identityAttributeConfig: { enabled: true, attributeTransforms: [] } }));
    state('Acme Staff', env.sbx, true, 'S-STAFF'); state('Acme Vendors', env.sbx, false, 'S-VENDORS');
    state('Acme Vendors', env.prd, true, 'P-VENDORS'); state('Acme Staff', env.prd, true, 'P-STAFF');
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 } }));
    writeFileSync('select.txt', 'LIFECYCLE_STATE::Acme Vendors / Active\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/L1', '--ticket', 'L1', '--author', 'test-author'), 0);
    const plan = new Run('runs/L1').load('plan.json');
    assert.deepEqual([plan.adds, Object.keys(plan.modifies)], [[], ['LIFECYCLE_STATE::Acme Vendors / Active']]);
    assert.equal(await cli('approve', '--run', 'runs/L1', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/L1', '--actor', 'test-deployer'), 0);
    const on = () => [env.prd.objects['LIFECYCLE_STATE::P-VENDORS'].object!.enabled, env.prd.objects['LIFECYCLE_STATE::P-STAFF'].object!.enabled];
    assert.deepEqual(on(), [false, true]);
    assert.equal(await cli('rollback', '--run', 'runs/L1', '--actor', 'test-deployer', '--reason', 'test'), 0);
    assert.deepEqual(on(), [true, true]);
  } finally { await env.stop(); }
});

test('what needs a held-back transform by name is held back with it, and both go in later in the right order', async () => {
  const odd = 'Acme < odd';
  const env = await setup();
  for (const x of [
    item('TRANSFORM', 'Acme Good', { name: 'Acme Good', type: 'static', attributes: { value: 'x' } }),
    item('TRANSFORM', odd, { name: odd, type: 'static', attributes: { value: 'x' } }),
    item('TRANSFORM', 'Acme Uses', { name: 'Acme Uses', type: 'upper', attributes: { input: { type: 'reference', attributes: { id: odd } } } }),
    item('SOURCE', 'Acme App', { name: 'Acme App', type: 'Delimited File', connectorAttributes: {},
      provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'id', transform: { type: 'reference', attributes: { id: 'Acme Uses' } } }] }] }),
  ]) env.sbx.add(x);
  env.prd.refusedOnImport.add(`TRANSFORM::${odd}`);
  try {
    const keys = ['TRANSFORM::Acme Good', `TRANSFORM::${odd}`, 'TRANSFORM::Acme Uses', 'SOURCE::Acme App'];
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { source_route: true } } }));
    writeFileSync('select.txt', keys.join('\n') + '\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/P9', '--ticket', 'P9', '--author', 'test-author'), 0);
    assert.equal(await cli('approve', '--run', 'runs/P9', '--approver', 'test-approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/P9', '--actor', 'test-deployer'), 0);
    const run = new Run('runs/P9'), d = run.load('deploy.json');
    assert.ok('TRANSFORM::Acme Good' in env.prd.objects);
    assert.deepEqual(d.heldBack.map((h: any) => [h.key, h.because]), [[`TRANSFORM::${odd}`, undefined], ['TRANSFORM::Acme Uses', `TRANSFORM::${odd}`], ['SOURCE::Acme App', 'TRANSFORM::Acme Uses']]);
    assert.ok(!('SOURCE::Acme App' in env.prd.objects) && !('TRANSFORM::Acme Uses' in env.prd.objects));
    const target = IscClient.fromEnv('ISC_DST'), policy = loadPolicy('policy.json');
    assert.equal((await deployHeldBack(run, target, null, 'test-deployer', undefined, policy)).stillHeld.length, 3, 'still refused, so nothing that needs it goes in');
    env.prd.refusedOnImport.clear();
    assert.deepEqual((await deployHeldBack(run, target, null, 'test-deployer', undefined, policy)).deployed, keys.slice(1));
  } finally {
    await env.stop();
  }
});
