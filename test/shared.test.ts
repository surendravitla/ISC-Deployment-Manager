/** Several computers using the same data folder (the desktop app's shared-folder mode). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getJob, isBusy, startJob, waitForJob } from '../src/jobs';
import { HOST, LockBusy, acquire, holdLease, mustBeThere, onlyServer, openData, syncedFolderProblem, withLock } from '../src/shared';

const dir = () => mkdtempSync(join(tmpdir(), 'iscdm-shared-'));
const otherPc = (at = new Date()) => JSON.stringify({ owner: 'OTHER-PC#4242', host: 'OTHER-PC', at: at.toISOString(), what: 'x' });
const putLock = (d: string, name: string, body: string) => {
  mkdirSync(join(d, 'locks'), { recursive: true });
  const p = join(d, 'locks', `${name}.lock`);
  writeFileSync(p, body);
  // As old as it says it is, by the clock of the folder.
  const at = new Date(JSON.parse(body).at);
  utimesSync(p, at, at);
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
  const old = new Date(Date.now() - 10 * 60_000);
  writeFileSync(join(d, 'jobs', `${id}.json`), rec(old));
  utimesSync(join(d, 'jobs', `${id}.json`), old, old);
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

test('the clocks of two laptops can differ: only the time of the folder says whether a lock was left behind', () => {
  const d = dir();
  // Renewed a moment ago by a laptop whose clock is ten minutes behind: still in use.
  putLock(d, 'job-CHG20', otherPc());
  writeFileSync(join(d, 'locks', 'job-CHG20.lock'), otherPc(new Date(Date.now() - 10 * 60_000)));
  assert.equal(isBusy('CHG20', d), true);
  assert.throws(() => acquire(d, 'job-CHG20', 'Deployment CHG20'), LockBusy);
  // Left behind ten minutes ago by one whose clock is ten minutes ahead: free.
  const old = new Date(Date.now() - 10 * 60_000), p = join(d, 'locks', 'job-CHG20.lock');
  writeFileSync(p, otherPc());
  utimesSync(p, old, old);
  assert.equal(isBusy('CHG20', d), false);
});

test('a laptop that slept through a take-over writes nothing more, to the tenant or to the records', async () => {
  const { Run } = await import('../src/run');
  const { stillMine } = await import('../src/slowdown');
  const d = dir(), run = new Run(join(d, 'runs', 'CHG21'));
  let wake: () => void = () => undefined;
  const wrote: string[] = [];
  const j = startJob(d, 'deploy', 'CHG21', 'test-deployer', async () => {
    run.audit('deploy-started', 'test-deployer');
    stillMine(); wrote.push('one');
    await new Promise<void>((r) => { wake = r; });
    try { stillMine(); wrote.push('two'); } finally { run.audit('deploy-failed', 'test-deployer'); }
  }, undefined, 'acme-prod');
  await new Promise((r) => setTimeout(r, 20));
  // The other laptop finds both locks left behind and takes them.
  for (const name of ['job-CHG21', 'writes-acme-prod']) { unlinkSync(join(d, 'locks', `${name}.lock`)); putLock(d, name, otherPc()); }
  wake();
  const done = await waitForJob(d, j.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error!, /Another computer took over this deployment/);
  assert.deepEqual(wrote, ['one']);
  assert.deepEqual(run.events().map((e) => e.event), ['deploy-started']);
  // What the other one holds is left alone.
  assert.match(readFileSync(join(d, 'locks', 'job-CHG21.lock'), 'utf8'), /OTHER-PC/);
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
  assert.throws(() => startJob(d, 'deploy', 'CHG8', 'test-deployer', async () => 1, undefined, 'ACME-prod'), /^Error: Deployment CHG7 \(test-deployer\) is being written to ACME-prod or checked there right now/);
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

test('data of a newer version is refused, and the first start of a newer version keeps a copy to go back to', async () => {
  const { existsSync, readdirSync } = await import('node:fs');
  const d = dir();
  assert.equal(openData(d, '1.2.0'), null, 'nothing to copy in a new folder');
  // As version 1.1 left it.
  const old = dir();
  writeFileSync(join(old, 'policy.json'), '{"a":1}');
  mkdirSync(join(old, 'runs', 'CHG1'), { recursive: true });
  assert.equal(openData(old, '1.2.0'), 'backup-before-1.2.0');
  assert.equal(readFileSync(join(old, 'backup-before-1.2.0', 'policy.json'), 'utf8'), '{"a":1}');
  assert.ok(!existsSync(join(old, 'backup-before-1.2.0', 'runs')), 'the deployments stay where they are');
  assert.equal(openData(old, '1.2.1'), null, 'once');
  // Later a newer version was here.
  writeFileSync(join(old, 'data-format.json'), JSON.stringify({ format: 99, version: '3.0.0', backup: 'backup-before-3.0.0' }));
  const before = readdirSync(old).sort();
  assert.throws(() => openData(old, '1.2.1'), /last used by version 3\.0\.0.*Nothing was changed.*backup-before-3\.0\.0/);
  assert.deepEqual(readdirSync(old).sort(), before);
});

test('a second server on the same data folder is refused; one that is replaced waits for the first to go', async () => {
  const { spawn } = await import('node:child_process');
  const { join: j } = await import('node:path');
  const d = dir();
  // The other server: another computer's name, and it goes on renewing its hold.
  const code = `const s=require(${JSON.stringify(j(__dirname, '..', 'src', 'shared.js'))});s.onlyServer(${JSON.stringify(d)},()=>{},{staleMs:900,everyMs:100}).then(()=>{console.log('up');setInterval(()=>{},1000)})`;
  const other = spawn(process.execPath, ['-e', code], { env: { ...process.env, ISCDM_HOST_ID: 'container-1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => other.stdout.once('data', r));
  await assert.rejects(onlyServer(d, () => undefined, { staleMs: 900, everyMs: 100 }), /another server of this app is already running on the data folder .* \(on container-1\)\. Two servers can't share one folder/);
  setTimeout(() => other.kill('SIGKILL'), 200);
  const said: string[] = [];
  const leave = await onlyServer(d, () => undefined, { staleMs: 900, everyMs: 100, say: (s) => said.push(s) });
  assert.match(said.join(), /Waiting for up to a minute/);
  leave();
});

test('a colleague starts a newer version while this one runs: nothing more is written from here', async () => {
  const d = dir();
  openData(d, '1.2.0');
  const hold = acquire(d, 'x');
  hold.mine();
  writeFileSync(join(d, 'data-format.json'), JSON.stringify({ format: 99, version: '3.0.0' }));
  await new Promise((r) => setTimeout(r, 2100));
  assert.throws(() => hold.mine(), /has started version 3\.0\.0 .*Nothing more is written from here/);
  assert.throws(() => mustBeThere(d), /install version 3\.0\.0/);
});

test('two laptops start the new version at the same moment: both start, and the copy from before is whole', async () => {
  const { spawnSync } = await import('node:child_process');
  const { spawn } = await import('node:child_process');
  const { join: j } = await import('node:path');
  void spawnSync;
  const d = dir();
  for (let i = 0; i < 40; i++) writeFileSync(join(d, `f${i}.json`), `{"i":${i}}`);
  const code = `const s=require(${JSON.stringify(j(__dirname, '..', 'src', 'shared.js'))});s.openData(${JSON.stringify(d)},'1.2.0')`;
  const ends = await Promise.all([1, 2, 3].map(() => new Promise<number>((r) => { spawn(process.execPath, ['-e', code], { stdio: 'inherit' }).on('exit', (c) => r(c ?? 1)); })));
  assert.deepEqual(ends, [0, 0, 0]);
  for (let i = 0; i < 40; i++) assert.equal(readFileSync(join(d, 'backup-before-1.2.0', `f${i}.json`), 'utf8'), `{"i":${i}}`);
  assert.deepEqual(readdirSync(d).filter((n) => n.endsWith('.tmp')), []);
});
