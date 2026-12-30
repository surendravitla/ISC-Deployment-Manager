/** A rollback that is cut off, and a shared folder that goes away. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FolderAway, acquire, mustBeThere, rememberHome } from '../src/shared';
import { status } from '../src/report';
import { Run } from '../src/run';
import { changedSinceDeploy } from '../src/pipeline';
import { item } from '../src/testing/fakeTenant';
import { IscClient } from '../src/client';
import { cli, setup } from './helpers';

test('a folder that goes away is said, never replaced by an empty one, and known again when it is back', () => {
  const d = mkdtempSync(join(tmpdir(), 'iscdm-home-'));
  rememberHome(d);
  const mark = readFileSync(join(d, 'folder.id'), 'utf8');
  mustBeThere(d);
  renameSync(d, `${d}-away`);
  assert.throws(() => mustBeThere(d), (e: unknown) => e instanceof FolderAway && /can't be reached/.test((e as Error).message));
  assert.throws(() => acquire(d, 'x'), FolderAway);
  assert.ok(!existsSync(d), 'nothing is made in its place');
  renameSync(`${d}-away`, d);
  mustBeThere(d);
  acquire(d, 'x').release();
  // The next computer keeps the mark of the first.
  rememberHome(d);
  assert.equal(readFileSync(join(d, 'folder.id'), 'utf8'), mark);
  rmSync(d, { recursive: true });
});

test('a rollback refused before it wrote anything leaves the deployment as deployed; one cut off is shown and can be finished', async () => {
  const env = await setup();
  try {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true } }));
    process.env.ISCDM_POLICY = 'policy.json';
    for (const [t, v] of [[env.sbx, 'new'], [env.prd, 'old']] as const) t.add(item('TRANSFORM', 'Acme Word', { name: 'Acme Word', type: 'static', attributes: { value: v } }));
    writeFileSync('select.txt', 'TRANSFORM::Acme Word\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/C', '--ticket', 'C', '--author', 'a'), 0);
    assert.equal(await cli('approve', '--run', 'runs/C', '--approver', 'b'), 0);
    assert.equal(await cli('apply', '--run', 'runs/C', '--actor', 'c'), 0);
    assert.equal(await cli('verify', '--run', 'runs/C', '--actor', 'c'), 0);
    const run = new Run('runs/C');
    const before = status(run)[0];
    env.prd.answers.set('POST /sp-config/v1/import', { status: 403, body: { messages: [{ text: 'Not now.' }] } });
    assert.equal(await cli('rollback', '--run', 'runs/C', '--actor', 'c'), 1);
    assert.equal(status(run)[0], before);
    env.prd.answers.delete('POST /sp-config/v1/import');
    // As a computer that was switched off leaves it.
    run.save('rolling-back.json', { at: new Date().toISOString(), actor: 'c' });
    assert.equal(status(run)[0], 'Rollback stopped part-way');
    (env.prd.objects['TRANSFORM::Acme Word'].object as any).attributes.value = 'old';
    assert.deepEqual(await changedSinceDeploy(run, new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' })), [], 'what it changed itself is nobody else\'s change');
    assert.equal(await cli('rollback', '--run', 'runs/C', '--actor', 'c'), 0);
    assert.equal(status(run)[0], 'Rolled back');
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('a step that runs while the folder goes away waits for it and goes on by itself; nothing is asked of a tenant meanwhile', async () => {
  const d = mkdtempSync(join(tmpdir(), 'iscdm-home-'));
  rememberHome(d);
  const { startJob, waitForJob } = await import('../src/jobs'), { recordsThere } = await import('../src/slowdown');
  const run = new Run(join(d, 'runs', 'W1')), asked: string[] = [];
  let gone = false;
  const job = startJob(d, 'deploy', 'W1', 'test-deployer', async (step) => {
    step('Writing');
    await recordsThere(); asked.push('one'); run.save('one.json', {});
    renameSync(d, `${d}-away`); gone = true;
    setTimeout(() => { asked.push('back'); renameSync(`${d}-away`, d); }, 1_500);
    step('Updating the next one');
    await new Promise((r) => { setTimeout(r, 1_100); });
    await recordsThere(); asked.push('two'); run.save('two.json', {});
  });
  await new Promise((r) => { setTimeout(r, 1_400); });
  assert.ok(gone);
  assert.match(job.step, /^Waiting for the folder with the deployments/);
  const end = await waitForJob(d, job.id);
  assert.deepEqual([end.status, asked, run.has('two.json')], ['succeeded', ['one', 'back', 'two'], true]);
  assert.match(end.log!.map((l) => l.text).join('|'), /Waiting for the folder[^|]*\|The folder is back/);
  // A deployment looked for meanwhile isn't said to be missing.
  renameSync(d, `${d}-away`);
  assert.throws(() => run.load('plan.json'), FolderAway);
  renameSync(`${d}-away`, d);
  rmSync(d, { recursive: true, force: true });
});
