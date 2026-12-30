/** A rollback that is cut off, and a shared folder that goes away. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

test('a folder that goes away between a write to the tenant and its record: a moment is waited out on the spot, longer and the step starts again', { skip: process.platform === 'win32' }, async () => {
  const d = mkdtempSync(join(tmpdir(), 'iscdm-home-'));
  rememberHome(d);
  const { startJob, waitForJob } = await import('../src/jobs');
  // Taken away and brought back by another program, as a network does it, whatever this one is doing.
  const away = (seconds: number) => { renameSync(d, `${d}-away`); spawn('sh', ['-c', `sleep ${seconds}; mv "${d}-away" "${d}"`], { stdio: 'ignore' }).unref(); };
  const run = new Run(join(d, 'runs', 'W2'));
  let times = 0;
  const short = startJob(d, 'deploy', 'W2', 'test-deployer', async (step) => { step('Writing'); times++; away(1.5); run.save('one.json', {}); run.audit('written', 'x'); });
  assert.deepEqual([(await waitForJob(d, short.id)).status, times, run.has('one.json')], ['succeeded', 1, true]);
  times = 0;
  const long = startJob(d, 'verify', 'W2', 'test-deployer', async (step) => { step('Writing'); if (!times++) away(12); run.save('two.json', {}); });
  const end = await waitForJob(d, long.id);
  assert.deepEqual([end.status, times, run.has('two.json')], ['succeeded', 2, true]);
  assert.match(end.log!.map((l) => l.text).join('|'), /went away in the middle of this step/);
  assert.deepEqual(readdirSync(d).filter((f) => f.startsWith('.here-')), []);
  rmSync(d, { recursive: true, force: true });
});
