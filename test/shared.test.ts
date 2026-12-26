/** Several computers using the same data folder (the desktop app's shared-folder mode). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getJob, isBusy, startJob, waitForJob } from '../src/jobs';
import { HOST, LockBusy, acquire, holdLease, syncedFolderProblem, withLock } from '../src/shared';

const dir = () => mkdtempSync(join(tmpdir(), 'iscdm-shared-'));
const otherPc = (at = new Date()) => JSON.stringify({ owner: 'OTHER-PC#4242', host: 'OTHER-PC', at: at.toISOString(), what: 'x' });
const putLock = (d: string, name: string, body: string) => {
  mkdirSync(join(d, 'locks'), { recursive: true });
  writeFileSync(join(d, 'locks', `${name}.lock`), body);
};

test('a lock held on another computer is refused with its name; a stale one is taken over', () => {
  const d = dir();
  putLock(d, 'settings', otherPc());
  assert.throws(() => acquire(d, 'settings', 'Settings'), (e: unknown) => e instanceof LockBusy && /Settings is in use on OTHER-PC/.test((e as Error).message));
  putLock(d, 'settings', otherPc(new Date(Date.now() - 10 * 60_000)));
  const l = acquire(d, 'settings', 'Settings');
  assert.match(readFileSync(join(d, 'locks', 'settings.lock'), 'utf8'), new RegExp(HOST));
  l.release();
});

test('a lock left by a program on this computer that has stopped is taken over at once', () => {
  const d = dir();
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).stdout.toString();
  putLock(d, 'settings', JSON.stringify({ owner: `${HOST}#${gone}`, host: HOST, at: new Date().toISOString() }));
  acquire(d, 'settings', 'Settings').release();
});

test('a real second process is refused while the first holds the lock', async () => {
  const d = dir();
  await withLock(d, 'decide-CHG1', 'Deployment CHG1', async () => {
    const code = `
      process.env.ISCDM_HOST_ID = 'LAPTOP-B';
      const { acquire } = require(${JSON.stringify(join(__dirname, '..', 'src', 'shared.js'))});
      try { acquire(${JSON.stringify(d)}, 'decide-CHG1', 'Deployment CHG1'); console.log('GOT IT'); }
      catch (e) { console.log('REFUSED: ' + e.message); }`;
    const r = spawnSync(process.execPath, ['-e', code], { env: { ...process.env, ISCDM_HOST_ID: 'LAPTOP-B' }, encoding: 'utf8' });
    assert.match(r.stdout + r.stderr, new RegExp(`REFUSED: Deployment CHG1 is in use on ${HOST}`));
  });
});

test('one step at a time per deployment across computers', async () => {
  const d = dir();
  putLock(d, 'job-CHG2', otherPc());
  assert.equal(isBusy('CHG2', d), true);
  assert.throws(() => startJob(d, 'deploy', 'CHG2', 'test-approver', async () => 1), /already running for this deployment on OTHER-PC/);
  putLock(d, 'job-CHG2', otherPc(new Date(Date.now() - 60 * 60_000)));
  assert.equal(isBusy('CHG2', d), false);
  const j = startJob(d, 'deploy', 'CHG2', 'test-approver', async () => 'ok');
  assert.equal((await waitForJob(d, j.id)).status, 'succeeded');
  assert.equal(isBusy('CHG2', d), false); // released when done
});

test('a step running on another computer stays running while it sends heartbeats, and is called stopped when it stops', () => {
  const d = dir();
  mkdirSync(join(d, 'jobs'), { recursive: true });
  const id = '11111111-2222-3333-4444-555555555555';
  const rec = (beat: Date) => JSON.stringify({ id, kind: 'deploy', runId: 'CHG3', actor: 'test-approver', status: 'running', step: 'Deploying',
    startedAt: new Date(Date.now() - 20 * 60_000).toISOString(), host: 'OTHER-PC', owner: 'OTHER-PC#4242', heartbeatAt: beat.toISOString() });
  writeFileSync(join(d, 'jobs', `${id}.json`), rec(new Date()));
  assert.equal(getJob(d, id)!.status, 'running');
  writeFileSync(join(d, 'jobs', `${id}.json`), rec(new Date(Date.now() - 10 * 60_000)));
  const j = getJob(d, id)!;
  assert.equal(j.status, 'failed');
  assert.match(j.error!, /OTHER-PC stopped working on this step\. Check the deployment before trying again/);
});

test('a step from an earlier run of the app on this computer is called stopped, with a warning to check first', () => {
  const d = dir();
  mkdirSync(join(d, 'jobs'), { recursive: true });
  const id = '21111111-2222-3333-4444-555555555555';
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).stdout.toString();
  writeFileSync(join(d, 'jobs', `${id}.json`), JSON.stringify({ id, kind: 'deploy', runId: 'CHG4', actor: 'test-approver', status: 'running', step: 'Deploying',
    startedAt: new Date().toISOString(), host: HOST, owner: `${HOST}#${gone}`, heartbeatAt: new Date().toISOString() }));
  const j = getJob(d, id)!;
  assert.equal(j.status, 'failed');
  assert.match(j.error!, /restarted while this step was running\. Check the deployment before trying again/);
});

test('scheduled checks run on one computer at a time', () => {
  const d = dir();
  putLock(d, 'scheduler', otherPc());
  assert.equal(holdLease(d, 'scheduler', 15 * 60_000), false);
  putLock(d, 'scheduler', otherPc(new Date(Date.now() - 20 * 60_000)));
  assert.equal(holdLease(d, 'scheduler', 15 * 60_000), true);
  assert.equal(holdLease(d, 'scheduler', 15 * 60_000), true); // renewed by its holder
});

test('folders kept in step by a sync service are recognised', () => {
  const env = { OneDriveCommercial: 'C:\\Users\\pat\\OneDrive - Acme' } as NodeJS.ProcessEnv;
  for (const p of ['/Users/pat/Library/CloudStorage/OneDrive - Acme/Deployments', '/home/pat/Dropbox/deployments', '/Users/pat/Google Drive/x', '/Users/pat/SharePoint/Team/Deployments']) {
    assert.match(syncedFolderProblem(p, env) ?? '', /sync service/, p);
  }
  for (const p of ['/mnt/share/deployments', '/srv/iscdm/data']) assert.equal(syncedFolderProblem(p, env), null, p);
});

test('two deployments are never written to the same tenant at once', async () => {
  const d = dir();
  let finish: () => void = () => undefined;
  const first = startJob(d, 'deploy', 'CHG7', 'test-deployer', () => new Promise<void>((r) => { finish = r; }), undefined, 'acme-prod');
  assert.throws(() => startJob(d, 'deploy', 'CHG8', 'test-deployer', async () => 1, undefined, 'ACME-prod'), /Another deployment is being written to ACME-prod right now/);
  assert.equal(isBusy('CHG8', d), false, 'the refused one holds nothing');
  // Another tenant is free, and so is this one once the first is done.
  const other = startJob(d, 'deploy', 'CHG9', 'test-deployer', async () => 1, undefined, 'acme-qa');
  assert.equal((await waitForJob(d, other.id)).status, 'succeeded');
  finish();
  assert.equal((await waitForJob(d, first.id)).status, 'succeeded');
  const again = startJob(d, 'rollback', 'CHG8', 'test-deployer', async () => 1, undefined, 'acme-prod');
  assert.equal((await waitForJob(d, again.id)).status, 'succeeded');
});

test('an activity line cut short by a stop is left out, and saved files leave no half-written copy', async () => {
  const { Run } = await import('../src/run');
  const { appendFileSync, readdirSync } = await import('node:fs');
  const r = new Run(join(dir(), 'runs', 'CHG10'));
  r.audit('planned', 'test-author', { ticket: 'CHG10' });
  appendFileSync(join(r.dir, 'audit.jsonl'), '{"at":"2026-01-01T00:00:00Z","event":"appr');
  assert.deepEqual(r.events().map((e) => e.event), ['planned']);
  r.save('notes.json', { a: 1 });
  r.save('notes.json', { a: 2 });
  assert.deepEqual(r.load('notes.json'), { a: 2 });
  assert.deepEqual(readdirSync(r.dir).filter((f) => f.endsWith('.tmp')), []);
});

test('closing the app during a step is recorded in the deployment with who closed it', async () => {
  const { mkdtempSync, mkdirSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { startJob, stepsRunningHere } = await import('../src/jobs');
  const { noteClosedWhileRunning } = await import('../src/engine');
  const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-close-'));
  const runsDir = join(dataDir, 'runs');
  mkdirSync(join(runsDir, 'ACME-9'), { recursive: true });
  let finish: () => void = () => undefined;
  startJob(dataDir, 'deploy', 'ACME-9', 'Avery Acme', (step) => { step('Importing part 2 of 5'); return new Promise<void>((r) => { finish = r; }); });
  try {
    const running = stepsRunningHere().filter((j) => j.runId === 'ACME-9');
    assert.equal(running.length, 1);
    assert.equal(running[0].step, 'Importing part 2 of 5');
    assert.deepEqual(noteClosedWhileRunning({ runsDir, dataDir }, 'Blake Acme'), ['ACME-9']);
    const last = JSON.parse(readFileSync(join(runsDir, 'ACME-9', 'audit.jsonl'), 'utf8').trim().split('\n').pop()!);
    assert.equal(last.event, 'app-closed-while-running');
    assert.equal(last.actor, 'Blake Acme');
    assert.equal(last.startedBy, 'Avery Acme');
    assert.equal(last.step, 'deploy');
    assert.equal(last.doing, 'Importing part 2 of 5');
    assert.match(last.at, /^\d{4}-\d\d-\d\dT/, 'the time of the entry is kept');
  } finally {
    finish();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(stepsRunningHere().filter((j) => j.runId === 'ACME-9').length, 0);
});

test('a damaged settings file stops the app with a plain message; a damaged deployment hides only itself', async () => {
  const { handleRequest } = await import('../src/requests');
  const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-damaged-'));
  const runsDir = join(dataDir, 'runs');
  mkdirSync(join(runsDir, 'ACME-7'), { recursive: true });
  const policyPath = join(dataDir, 'policy.json');
  const o = { runsDir, dataDir, policyPath };
  const admin = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };

  writeFileSync(policyPath, '{ "min_approvals": 1, ');
  const stopped = await handleRequest(o, admin, 'GET', '/deployments', {});
  assert.equal(stopped.status, 503);
  assert.match((stopped.body as { error: string }).error, /settings file can't be read.*policy\.previous\.json/);

  writeFileSync(policyPath, '{}');
  writeFileSync(join(runsDir, 'ACME-7', 'plan.json'), '{"runId":"ACME-7","tit');
  assert.deepEqual((await handleRequest(o, admin, 'GET', '/deployments', {})).body, []);
  const opened = await handleRequest(o, admin, 'GET', '/deployments/ACME-7', {});
  assert.equal(opened.status, 422);
  assert.match((opened.body as { error: string }).error, /ACME-7: its file plan\.json is damaged/);
});

test('activity entries are chained: a changed, removed or added line is reported; older records are left alone', async () => {
  const { Run } = await import('../src/run');
  const dir = join(mkdtempSync(join(tmpdir(), 'iscdm-chain-')), 'ACME-3');
  const run = new Run(dir);
  const file = join(dir, 'audit.jsonl');
  // A record from before the chain existed.
  writeFileSync(file, `${JSON.stringify({ at: '2026-01-01T00:00:00Z', event: 'planned', actor: 'Avery Acme' })}\n`);
  assert.equal(run.activityProblem(), null);
  run.audit('approve', 'Blake Acme');
  run.audit('deployed', 'Casey Acme');
  run.audit('verified', 'Casey Acme');
  assert.equal(run.activityProblem(), null);
  assert.equal(run.events().length, 4);
  const good = readFileSync(file, 'utf8');
  const lines = good.trim().split('\n');

  writeFileSync(file, good.replace('Blake Acme', 'Avery Acme'));
  assert.match(run.activityProblem()!, /doesn't join up at entry 3/);
  writeFileSync(file, [lines[0], lines[1], lines[3]].join('\n') + '\n');
  assert.match(run.activityProblem()!, /doesn't join up at entry 3/);
  writeFileSync(file, [lines[0], lines[1], JSON.stringify({ at: '2026-01-02T00:00:00Z', event: 'approve', actor: 'Someone' }), lines[2], lines[3]].join('\n') + '\n');
  assert.match(run.activityProblem()!, /entry 3 .* has no link/i);
  writeFileSync(file, [JSON.stringify({ at: '2026-01-01T00:00:00Z', event: 'planned', actor: 'Someone else' }), ...lines.slice(1)].join('\n') + '\n');
  assert.match(run.activityProblem()!, /doesn't join up at entry 2/, 'the line before the first chained entry is covered too');
  writeFileSync(file, good);
  assert.equal(run.activityProblem(), null);
});
