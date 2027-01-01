/** The settings screen: who may change what, validation, saving safely, and what the settings do. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { EngineError, getSettings, saveSettings, startDeploy, startPlan, decide, getDeployment } from '../src/engine';
import { evidenceFolderProblem } from '../src/evidence';
import { waitForJob } from '../src/jobs';
import { loadPolicy, resolveChecks } from '../src/policy';
import { clearGroupCache } from '../src/roles';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const admin = { name: 'Acme Admin', identityId: 'id-acme-admin' };
const author = { name: 'test-author', identityId: 'id-test-author' };
const approver = { name: 'test-approver', identityId: 'id-test-approver' };
const original = {
  verify_wait_seconds: 0,
  notifications: { events: ['deployed'], email: { to: ['ops@acme.test'], approver_group: false, requester: false } },
  ticket: { system: 'none' },
  templates: [{ name: 'Keep me', keys: ['TRANSFORM::X'] }],
  roles: { admins: { groups: [], users: ['Acme Admin'] }, approvers: { groups: [], users: ['test-approver'] } },
};

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify(original, null, 2));
});
afterEach(async () => { await env.stop(); });

async function expectError(p: Promise<unknown>, status: number, text?: RegExp): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof EngineError && e.status === status && (!text || text.test(e.message)));
}

test('everyone signed in can read the settings; only admins can save', async () => {
  const v = await getSettings(o(), author);
  assert.equal(v.canEdit, false);
  assert.match(v.editReason!, /change settings/);
  assert.equal(v.settings.checks.verify_wait_seconds, 0); // the older top-level setting is shown as a check
  assert.deepEqual(v.settings.people.levels.levels[0].users, ['test-approver']);
  await expectError(saveSettings(o(), author, v.settings, v.version), 403, /change settings/);
  const a = await getSettings(o(), admin);
  assert.equal(a.canEdit, true);
  await expectError(getSettings(o(), null), 401);
});

test('with no admin list, only SailPoint tenant admins can change settings', async () => {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, roles: {} }));
  const v = await getSettings(o(), admin); // the admin's sign-in carries no ORG_ADMIN
  assert.equal(v.canEdit, false);
  assert.match(v.editReason!, /Only SailPoint tenant admins can change settings/);
  await expectError(saveSettings(o(), admin, v.settings, v.version), 403);
});

test('saving keeps other settings, keeps the previous file, records who changed what, and takes effect', async () => {
  env.prd.groups.Security = { id: 'g-security', members: [] };
  const v = await getSettings(o(), admin);
  const s = structuredClone(v.settings);
  s.checks.source_check_depth = 'deep';
  s.locked_checks = ['source_check_depth'];
  s.change_windows = [{ days: [6, 7], start: '22:00', end: '02:00', time_zone: 'America/New_York' }];
  s.freeze_periods = [{ from: '2026-12-20', to: '2027-01-02', reason: 'Year end' }];
  s.people.levels.levels = [...s.people.levels.levels, { name: 'Security review', groups: ['Security'], users: ['sec.acme'], count: 1, when: 'risk' }];
  s.deploy.backup_after_deploy = true;
  const saved = await saveSettings(o(), admin, s, v.version);
  assert.deepEqual(saved.changed.sort(), ['change_windows', 'checks', 'deploy', 'freeze_periods', 'people']);
  assert.notEqual(saved.version, v.version);

  const file = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  assert.deepEqual(file.notifications, original.notifications); // untouched
  assert.deepEqual(file.templates, original.templates);
  assert.equal(file.verify_wait_seconds, undefined); // now held in checks
  assert.equal(file.checks.verify_wait_seconds, 0);
  assert.equal([file.approval_levels.levels[1].when, file.min_approvals, file.roles.approvers].join(), 'risk,,');
  assert.ok(existsSync(join(env.dir, 'data', 'policy.previous.json')));
  const audit = readFileSync(join(env.dir, 'data', 'settings-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].by, 'Acme Admin');
  assert.deepEqual(audit[0].changes.checks.before.locked_checks, []);
  assert.equal(saved.lastChange!.by, 'Acme Admin');

  // In effect: authors can't change a locked check.
  const r = resolveChecks(loadPolicy(o().policyPath), { source_check_depth: 'connection' });
  assert.equal(r.checks.source_check_depth, 'deep');
  assert.deepEqual(r.refused, ['source_check_depth']);

  // Saving the same again changes nothing and writes no audit line.
  const again = await saveSettings(o(), admin, saved.settings, saved.version);
  assert.deepEqual(again.changed, []);
});

test('a save based on an old version is refused, so two admins cannot overwrite each other', async () => {
  const v = await getSettings(o(), admin);
  const s = structuredClone(v.settings);
  s.people.valid_days = 2;
  await saveSettings(o(), admin, s, v.version);
  s.people.valid_days = 3;
  await expectError(saveSettings(o(), admin, s, v.version), 409, /changed the settings since you opened them/);
});

test('problems are listed in plain words and nothing is saved', async () => {
  const v = await getSettings(o(), admin);
  const s: any = structuredClone(v.settings);
  s.change_windows = [{ start: '25:00', end: '2am', time_zone: 'Mars/Base' }];
  s.freeze_periods = [{ from: '2026-12-20', to: '2026-12-01' }];
  s.people.levels.levels = [{ name: '', when: 'sometimes', count: 0 }, { name: 'A' }, { name: 'B' }, { name: 'C' }];
  s.digest = { at: '8:30' };
  s.checks.verify_wait_seconds = 99999;
  const before = readFileSync(o().policyPath, 'utf8');
  await assert.rejects(saveSettings(o(), admin, s, v.version), (e: any) => {
    assert.equal(e.status, 400);
    for (const re of [/start must be a time/, /end must be a time/, /isn't a time zone/, /ends before it starts/,
      /level 1 needs a name/, /level 1: when must be one of/, /level 1: approvals/, /3 at most/, /Daily summary/, /Wait before verifying/]) assert.match(e.message, re);
    return true;
  });
  assert.equal(readFileSync(o().policyPath, 'utf8'), before);
});

test('an admin who is not a tenant admin cannot remove their own admin access', async () => {
  const v = await getSettings(o(), admin);
  const s = structuredClone(v.settings);
  s.people.admins = { groups: [], users: ['Someone Else'] };
  await expectError(saveSettings(o(), admin, s, v.version), 400, /no longer be an admin/);
  s.people.admins = { groups: [], users: [] };
  await expectError(saveSettings(o(), admin, s, v.version), 400, /no longer be an admin/);
});

test('respecting Configuration Hub approvals sends every deploy through Configuration Hub and needs its approval', async () => {
  const v = await getSettings(o(), admin);
  const s = structuredClone(v.settings);
  s.deploy.respect_confighub_approvals = true;
  const saved = await saveSettings(o(), admin, s, v.version);
  assert.equal(saved.settings.deploy.deploy_via, 'auto'); // the screen still shows what was chosen
  const p = loadPolicy(o().policyPath);
  assert.equal(p.deploy_via, 'confighub');
  assert.equal(p.confighub_approval, 'required');
});

test('backup after deploy and record in Configuration Hub: a backup and an upload named after the ticket', async () => {
  const v = await getSettings(o(), admin);
  const s = structuredClone(v.settings);
  s.deploy.backup_after_deploy = true;
  s.deploy.record_in_confighub = true;
  s.people.forbid_approver_as_deployer = false;
  await saveSettings(o(), admin, s, v.version);
  const job = await startPlan(o(), author, { ticket: 'BK1', title: 'Backup test', keys: ['TRANSFORM::New Transform'], canaries: [] });
  assert.equal((await waitForJob(o().dataDir, job.id)).status, 'succeeded');
  await decide(o(), job.deploymentId, approver, 'approve', 'ok');
  const d = await startDeploy(o(), job.deploymentId, approver);
  const done = await waitForJob(o().dataDir, d.id);
  assert.equal(done.status, 'succeeded', done.error);
  const dep = JSON.parse(readFileSync(join(o().runsDir, job.deploymentId, 'deploy.json'), 'utf8'));
  assert.equal(dep.confighubBackup.status, 'COMPLETE');
  assert.equal(dep.confighubBackup.name, 'After deployment BK1');
  assert.equal(env.prd.backups[0].name, 'After deployment BK1');
  // The record: exactly what was deployed, in Uploads, named after the ticket and title.
  assert.equal(dep.confighubRecord.status, 'COMPLETE');
  assert.equal(env.prd.uploadNames[dep.confighubRecord.id], 'RECORD ONLY - do not deploy: BK1 · Backup test');
  const keys = (env.prd.uploads[dep.confighubRecord.id] as any).objects.map((x: any) => `${x.self.type}::${x.self.name}`);
  assert.deepEqual(keys, ['TRANSFORM::New Transform']);
  const html = readFileSync(join(o().runsDir, job.deploymentId, 'report.html'), 'utf8');
  assert.match(html, /Recorded in Uploads as "RECORD ONLY - do not deploy: BK1 · Backup test"/);
  assert.match(html, /Backup after deploy: "After deployment BK1"/);

  // A tenant that never makes the backup: the deploy still succeeds and says so.
  env.prd.dropBackupActions = true;
  process.env.ISCDM_BACKUP_WAIT_SECONDS = '1';
  try {
    const j2 = await startPlan(o(), author, { ticket: 'BK2', title: 'Backup test 2', keys: ['SOURCE::HR'], canaries: [] });
    await waitForJob(o().dataDir, j2.id);
    await decide(o(), j2.deploymentId, approver, 'approve', 'ok');
    const d2 = await waitForJob(o().dataDir, (await startDeploy(o(), j2.deploymentId, approver)).id);
    assert.equal(d2.status, 'succeeded', d2.error);
    const dep2 = JSON.parse(readFileSync(join(o().runsDir, j2.deploymentId, 'deploy.json'), 'utf8'));
    assert.equal(dep2.confighubBackup.status, 'REQUESTED');
    assert.ok((await getDeployment(o(), j2.deploymentId, approver)));
  } finally {
    delete process.env.ISCDM_BACKUP_WAIT_SECONDS;
  }
});

test('only the newest records the app made are kept in Configuration Hub; other uploads are never touched', async () => {
  const { pruneRecords, RECORD_PREFIX } = await import('../src/confighub');
  const { IscClient } = await import('../src/client');
  const prd = env.prd;
  // Someone else's uploads, and one that only looks a bit like ours.
  for (const [id, name] of [['u-other', 'EntraTransform'], ['u-near', 'RECORD ONLY draft by another admin']]) {
    prd.uploads[id] = { version: 1, objects: [] } as any;
    prd.uploadNames[id] = name;
  }
  for (let i = 1; i <= 4; i++) {
    prd.uploads[`u-rec${i}`] = { version: 1, objects: [] } as any;
    prd.uploadNames[`u-rec${i}`] = `${RECORD_PREFIX}T${i}`;
  }
  const r = await pruneRecords(IscClient.fromEnv('ISC_DST'), 2);
  assert.deepEqual(r.deleted.sort(), [`${RECORD_PREFIX}T1`, `${RECORD_PREFIX}T2`]);
  assert.deepEqual(Object.values(prd.uploadNames).sort(), ['EntraTransform', 'RECORD ONLY draft by another admin', `${RECORD_PREFIX}T3`, `${RECORD_PREFIX}T4`].sort());
  assert.deepEqual((await pruneRecords(IscClient.fromEnv('ISC_DST'), 0)).deleted, []); // 0 = keep all
});

test('SailPoint tenant admins are always admins of the app; others need to be in the admin list', async () => {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },}));
  const orgAdmin = { name: 'Pat Admin', identityId: 'id-pat', authorities: ['ORG_ADMIN'] };
  const helpdesk = { name: 'Hal Helpdesk', identityId: 'id-hal', authorities: ['HELPDESK'] };

  // New install: no admin list at all, and a tenant admin can change settings straight away.
  let v = await getSettings(o(), orgAdmin);
  assert.equal(v.canEdit, true);
  assert.deepEqual(v.you, { name: 'Pat Admin', isTenantAdmin: true, source: 'sign-in' });
  v = await getSettings(o(), helpdesk);
  assert.equal(v.canEdit, false);
  assert.match(v.editReason!, /Only SailPoint tenant admins can change settings/);

  // A tenant admin adds a governance group of admins; its members can then change settings too.
  v = await getSettings(o(), orgAdmin);
  const s = structuredClone(v.settings);
  env.prd.groups['Deployment Admins'] = { id: 'g-admins', members: [{ id: 'id-hal', name: 'Hal Helpdesk' }] };
  s.people.admins = { groups: ['Deployment Admins'], users: [] };
  await saveSettings(o(), orgAdmin, s, v.version);
  clearGroupCache();
  assert.equal((await getSettings(o(), helpdesk)).canEdit, true);
  const other = { name: 'Olga Other', identityId: 'id-olga', authorities: [] as string[] };
  const ov = await getSettings(o(), other);
  assert.equal(ov.canEdit, false);
  assert.match(ov.editReason!, /Only SailPoint tenant admins and members of the "Deployment Admins" governance group/);
});

test('when the sign-in token has no rights in it, the app asks SailPoint', async () => {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },}));
  env.prd.orgAdmins.add('id-test-admin');
  const tenantAdmin = { name: 'Test admin', identityId: 'id-test-admin' }; // no authorities in the token
  const v = await getSettings(o(), tenantAdmin);
  assert.deepEqual(v.you, { name: 'Test admin', isTenantAdmin: true, source: 'SailPoint' });
  assert.equal(v.canEdit, true);
  const notAdmin = await getSettings(o(), { name: 'Rory', identityId: 'id-rory' });
  assert.equal(notAdmin.canEdit, false);
  assert.equal(notAdmin.you!.source, 'SailPoint');
});

test('new install: missing connections are listed in plain words, and errors point to Settings', async () => {
  const { capabilities, startScan } = await import('../src/engine');
  const keep = process.env.ISC_SRC_CLIENT_SECRET;
  delete process.env.ISC_SRC_CLIENT_SECRET;
  try {
    const caps = await capabilities(o(), admin);
    assert.deepEqual(caps.setup.missing, ['the SailPoint sandbox connection']);
    assert.equal(caps.setup.complete, false);
    await assert.rejects(startScan(o(), admin), /sandbox connection isn't set up yet\. An admin can add it under Deployments › Settings › Connections/);
  } finally {
    process.env.ISC_SRC_CLIENT_SECRET = keep;
  }
});

test('who can open Deployments: empty lets anyone in; filled keeps others out but never an admin or a named role', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { handleRequest } = await import('../src/requests');
  const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-open-'));
  const runsDir = join(dataDir, 'runs');
  mkdirSync(runsDir, { recursive: true });
  const policyPath = join(dataDir, 'policy.json');
  const o = { runsDir, dataDir, policyPath };
  const person = (name: string, admin = false) => ({ name, identityId: null, authorities: admin ? ['ORG_ADMIN'] : [] });

  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false },}));
  assert.equal((await handleRequest(o, person('Casey Acme'), 'GET', '/deployments', {})).status, 200);

  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false }, roles: { viewers: { groups: [], users: ['Avery Acme'] }, deployers: { groups: [], users: ['Devon Acme'] } } }));
  assert.equal((await handleRequest(o, person('Avery Acme'), 'GET', '/deployments', {})).status, 200);
  assert.equal((await handleRequest(o, person('Devon Acme'), 'GET', '/deployments', {})).status, 200, 'named in another role');
  assert.equal((await handleRequest(o, person('Morgan Acme', true), 'GET', '/deployments', {})).status, 200, 'a tenant admin is never shut out');
  const refused = await handleRequest(o, person('Casey Acme'), 'GET', '/deployments', {});
  assert.equal(refused.status, 403);
  assert.match((refused.body as { error: string }).error, /don't have access to Deployments/);
  assert.equal((await handleRequest(o, person('Casey Acme'), 'GET', '/deployments/settings', {})).status, 403, 'every request is covered');

  // Tenant admins need to be listed too.
  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false }, open_listed_only: true, roles: { viewers: { groups: [], users: ['Avery Acme'] }, admins: { groups: [], users: ['Riley Acme'] } } }));
  assert.equal((await handleRequest(o, person('Morgan Acme', true), 'GET', '/deployments', {})).status, 403, 'an unlisted tenant admin is kept out');
  assert.equal((await handleRequest(o, person('Avery Acme', true), 'GET', '/deployments', {})).status, 200, 'a listed one is let in');
  assert.equal((await handleRequest(o, person('Riley Acme'), 'GET', '/deployments', {})).status, 200, 'the admin list still counts');

  // An admin can't save settings that would shut them out.
  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false },}));
  const view = (await handleRequest(o, person('Morgan Acme', true), 'GET', '/deployments/settings', {})).body as any;
  const next = structuredClone(view.settings);
  next.people.viewers = { groups: [], users: ['Avery Acme'] };
  next.people.open_listed_only = true;
  const shut = await handleRequest(o, person('Morgan Acme', true), 'PUT', '/deployments/settings', { settings: next, version: view.version });
  assert.equal(shut.status, 400);
  assert.match((shut.body as { error: string }).error, /no longer be able to open Deployments/);
  next.people.viewers.users.push('Morgan Acme');
  assert.equal((await handleRequest(o, person('Morgan Acme', true), 'PUT', '/deployments/settings', { settings: next, version: view.version })).status, 200);
});

test('activity entries name the computer and account they were made from, except on the web server', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Run } = await import('../src/run');
  const run = new Run(join(mkdtempSync(join(tmpdir(), 'iscdm-from-')), 'ACME-1'));
  run.audit('approve', 'Avery Acme');
  process.env.ISCDM_WEB = '1';
  try { run.audit('deployed', 'Avery Acme'); } finally { delete process.env.ISCDM_WEB; }
  const [first, second] = readFileSync(join(run.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.match(first.from, /\S/);
  run.audit('withdrawn', 'Avery Acme', { at: 'a step name', actor: 'someone else', reason: 'test' });
  const third = JSON.parse(readFileSync(join(run.dir, 'audit.jsonl'), 'utf8').trim().split('\n').pop()!);
  assert.match(third.at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(third.actor, 'Avery Acme');
  assert.equal(third.reason, 'test');
  assert.equal(second.from, undefined);
});

test('a settings file edited outside the app is noticed, recorded once, and accepted by an admin saving', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { handleRequest } = await import('../src/requests');
  const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-outside-'));
  mkdirSync(join(dataDir, 'runs'));
  const policyPath = join(dataDir, 'policy.json');
  const o = { runsDir: join(dataDir, 'runs'), dataDir, policyPath };
  const admin = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  const caps = async () => ((await handleRequest(o, admin, 'GET', '/deployments/capabilities', {})).body as any).settingsChangedOutside;

  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 1 }));
  assert.equal(await caps(), null, 'the file as first seen is the starting point');
  writeFileSync(policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, forbid_self_approval: false }));
  assert.match(await caps(), /^\d{4}-/);
  assert.match(await caps(), /^\d{4}-/);
  const history = () => readFileSync(join(dataDir, 'settings-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(history().filter((h) => h.sections.includes('changed-outside')).length, 1, 'recorded once');

  const view = (await handleRequest(o, admin, 'GET', '/deployments/settings', {})).body as any;
  assert.equal((await handleRequest(o, admin, 'PUT', '/deployments/settings', { settings: view.settings, version: view.version })).status, 200);
  assert.equal(await caps(), null, 'an admin saving accepts the file as it stands');
  assert.ok(history().some((h) => h.sections.includes('accepted-outside-change') && h.by === 'Avery Acme'));

  // A save in the app is no edit from outside: the history gets the change and nothing else.
  const before = history().length;
  const again = (await handleRequest(o, admin, 'GET', '/deployments/settings', {})).body as any;
  again.settings.drift = { ...again.settings.drift, every_hours: 6 };
  assert.equal((await handleRequest(o, admin, 'PUT', '/deployments/settings', { settings: again.settings, version: again.version })).status, 200);
  assert.deepEqual(history().slice(before).map((h) => h.by), ['Avery Acme']);
  assert.ok(!history().slice(before)[0].sections.some((x: string) => /outside/.test(x)));
});

test('settings lock: kept in the target tenant, a file edited outside the app stops every action, a tenant admin locks again', async () => {
  const { handleRequest } = await import('../src/requests');
  const { LOCK_NAME } = await import('../src/settingslock');
  const { exportConfig } = await import('../src/spconfig');
  const { IscClient } = await import('../src/client');
  const tenantAdmin = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  const appAdmin = { name: 'Riley Acme', identityId: null, authorities: [] as string[] };
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, roles: { admins: { groups: [], users: ['Riley Acme'] } } }));
  const view = async (who: typeof appAdmin) => (await handleRequest(o(), who, 'GET', '/deployments/settings', {})).body as any;
  const save = async (who: typeof appAdmin, change: (s: any) => void) => {
    const v = await view(who);
    const next = structuredClone(v.settings);
    change(next);
    return handleRequest(o(), who, 'PUT', '/deployments/settings', { settings: next, version: v.version });
  };

  // An admin of the app who isn't a tenant admin can't set the lock.
  const refused = await save(appAdmin, (s) => { s.people.lock_in_tenant = true; });
  assert.equal(refused.status, 403);
  assert.match((refused.body as any).error, /Only a SailPoint tenant admin/);

  // A tenant admin sets it: the fingerprint is in the target tenant, in a transform of the app's own.
  assert.equal((await save(tenantAdmin, (s) => { s.people.lock_in_tenant = true; })).status, 200);
  const kept = Object.values(env.prd.objects).find((x) => x.self!.name === LOCK_NAME)!;
  assert.equal(kept.self!.type, 'TRANSFORM');
  assert.match(String((kept.object as any).attributes.value), /"by":"Avery Acme"/);
  assert.equal((await view(appAdmin)).lock.on, true);
  assert.equal((await view(appAdmin)).settings.people.lock_in_tenant, true);
  assert.ok(!(await exportConfig(IscClient.fromEnv('ISC_DST'), ['TRANSFORM'])).objects.some((x) => x.self?.name === LOCK_NAME), 'never compared or deployed');

  // Locked and unchanged: work goes on. The app admin can no longer change settings.
  assert.notEqual((await handleRequest(o(), tenantAdmin, 'POST', '/deployments/estimate', { objects: 1 })).status, 409);
  assert.equal((await save(appAdmin, (s) => { s.people.valid_days = 0; })).status, 403);

  // The file is edited outside the app: reading still works, every action is refused.
  const raw = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, ...raw, min_approvals: 0, forbid_self_approval: false }));
  assert.equal((await handleRequest(o(), tenantAdmin, 'GET', '/deployments', {})).status, 200);
  const stopped = await handleRequest(o(), tenantAdmin, 'POST', '/deployments/estimate', { objects: 1 });
  assert.equal(stopped.status, 409);
  assert.match((stopped.body as any).error, /not the ones locked in acme by Avery Acme/);
  const caps = (await handleRequest(o(), tenantAdmin, 'GET', '/deployments/capabilities', {})).body as any;
  assert.deepEqual([caps.settingsLock.on, caps.settingsLock.matches], [true, false]);

  // A tenant admin saving locks the settings as they now are; removing the lock is theirs too.
  assert.equal((await save(tenantAdmin, () => undefined)).status, 200);
  assert.notEqual((await handleRequest(o(), tenantAdmin, 'POST', '/deployments/estimate', { objects: 1 })).status, 409);
  assert.equal((await save(tenantAdmin, (s) => { s.people.lock_in_tenant = false; })).status, 200);
  assert.ok(!Object.values(env.prd.objects).some((x) => x.self!.name === LOCK_NAME));
  assert.equal((await view(appAdmin)).lock.on, false);
});

test('read-only mode: plans are made, the two checks that need write rights are left out, deploy and rollback are refused', async () => {
  const { handleRequest } = await import('../src/requests');
  const { waitForJob } = await import('../src/jobs');
  const person = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, read_only: true, min_approvals: 0, forbid_self_approval: false, forbid_approver_as_deployer: false }));
  const caps = (await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any;
  assert.equal(caps.readOnly, true);
  const started = await handleRequest(o(), person, 'POST', '/deployments', { ticket: 'ACME-RO1', title: 'Read-only plan', keys: ['TRANSFORM::New Transform'] });
  assert.equal(started.status, 202);
  await waitForJob(o().dataDir, (started.body as any).id);
  const d = (await handleRequest(o(), person, 'GET', '/deployments/ACME-RO1', {})).body as any;
  assert.ok(d.plan.cautions.some((c: any) => c.id === 'read-only'));
  assert.equal(d.plan.checks.source_checks, 'none');
  assert.equal(d.plan.checks.import_preview, false);
  assert.equal(d.actions.canDeploy, false);
  assert.match(d.actions.cannotDeployReason, /Read-only mode is on/);
  assert.equal(d.activityProblem, null);
  const unneeded = await handleRequest(o(), person, 'POST', '/deployments/ACME-RO1/decision', { decision: 'approve', comment: '' });
  assert.equal(unneeded.status, 409);
  assert.match((unneeded.body as any).error, /No approval is needed/);
  const dep = await handleRequest(o(), person, 'POST', '/deployments/ACME-RO1/deploy', {});
  assert.equal(dep.status, 409);
  assert.match((dep.body as any).error, /Read-only mode is on/);
  const rb = await handleRequest(o(), person, 'POST', '/deployments/ACME-RO1/rollback', { reason: 'test' });
  assert.equal(rb.status, 409);
  assert.ok(!env.prd.writes.length || !env.prd.writes.some((w: any) => String(w.key).includes('New Transform')), 'nothing was written to the target');
});

test('evidence zip, problem report, newer release and the rollback point', async () => {
  const { handleRequest } = await import('../src/requests');
  const { waitForJob } = await import('../src/jobs');
  const { useReleaseLookup } = await import('../src/engine');
  const { inflateRawSync } = await import('node:zlib');
  const person = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, forbid_self_approval: false }));
  const started = await handleRequest(o(), person, 'POST', '/deployments', { ticket: 'ACME-EV1', title: 'Evidence', keys: ['TRANSFORM::New Transform'] });
  await waitForJob(o().dataDir, (started.body as any).id);
  const d = (await handleRequest(o(), person, 'GET', '/deployments/ACME-EV1', {})).body as any;
  assert.match(d.rollbackPoint.takenAt, /^\d{4}-/);

  // Evidence as a zip: a real archive holding the manifest, with nothing readable of the sealed exports' credentials.
  const ev = (await handleRequest(o(), person, 'GET', '/deployments/ACME-EV1/evidence-zip', {})).body as any;
  assert.equal(ev.name, 'evidence-ACME-EV1.zip');
  const bytes = Buffer.from(ev.base64, 'base64');
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  const nameLen = bytes.readUInt16LE(26);
  const first = inflateRawSync(bytes.subarray(30 + nameLen, 30 + nameLen + bytes.readUInt32LE(18)));
  assert.equal(first.length, bytes.readUInt32LE(22));
  assert.ok(bytes.includes(Buffer.from('evidence-manifest.json')));

  // Problem report: versions, counts and scrubbed errors; no tenant, person, object or stage name, not even inside an error.
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 1, stages: [{ name: 'Acme Quality', target_prefix: 'ISC_DST' }], environments: { 'Acme Quality': { substitutions: [] } }, roles: { approvers: { users: ['Blake Boss'] } } }));
  writeFileSync(join(o().dataDir, 'jobs', 'odd.json'), JSON.stringify({ id: 'odd', kind: 'deploy', runId: 'ACME-EV1', actor: 'Avery Acme', status: 'failed', step: 'Deploying New Transform to Acme Quality', startedAt: '2026-01-01T00:00:00.000Z',
    error: 'SOURCE::HR Payroll: refused by Blake Boss at https://hr.acme.example/x (HTTP 400: bad). TRANSFORM::New Transform was written.' }));
  const sb = (await handleRequest(o(), person, 'GET', '/deployments/ACME-EV1/support-bundle', {})).body as any;
  const z = Buffer.from(sb.base64, 'base64');
  const n = z.readUInt16LE(26);
  const text = inflateRawSync(z.subarray(30 + n, 30 + n + z.readUInt32LE(18))).toString('utf8');
  const info = JSON.parse(text);
  assert.equal(info.deployment.adds, 1);
  assert.ok(!/acme-sb|"acme"|Avery|Blake|Acme Quality|HR Payroll|New Transform|hr\.acme|ACME-EV1/.test(text), `${/acme-sb|"acme"|Avery|Blake|Acme Quality|HR Payroll|New Transform|hr\.acme|ACME-EV1/.exec(text)} ${text}`);
  assert.ok(info.jobs.some((j: any) => /^SOURCE::<name>: refused by <person> at <address> \(HTTP 400: bad\)\. TRANSFORM::<name>/.test(j.error ?? '')), text);
  assert.equal(info.settings.approval_levels.levels, 'list of 1');

  // The same as an issue: what the person typed too, without the names the app knows. A link only, nothing is sent.
  const ask = async (said: string, id = '') => (await handleRequest(o(), person, 'POST', '/deployments/problem-text', { said, id })).body as any;
  const issue = await ask('Blake Boss pressed "Deploy" for New Transform on https://hr.acme.example/x & nothing came.\nMail me: avery@acme.example', 'ACME-EV1');
  assert.match(issue.body, /\[person\] pressed "Deploy" for \[name\] on \[address\] & nothing came/);
  assert.match(issue.body, /\[email\][\s\S]*Version [\s\S]*Deployment: [\s\S]*1 new[\s\S]*Last errors[\s\S]*refused by \[person\]/);
  const url = new URL(issue.url);
  assert.equal(url.host, 'github.com'); assert.match(url.pathname, /\/issues\/new$/);
  assert.equal(url.searchParams.get('body'), issue.body); assert.equal(url.searchParams.get('title'), issue.title);
  assert.ok(!/Avery|Blake|Acme Quality|HR Payroll|New Transform|hr\.acme|ACME-EV1/.test(decodeURIComponent(issue.url)), issue.url);
  assert.match((await ask('too short')).error, /Write what happened/);
  assert.match((await ask('\u4e00'.repeat(2500))).error, /too long for GitHub/);
  const page = async () => ((await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any).discussions;
  assert.match(await page(), /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/discussions$/);
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, public_reports: false }));
  assert.equal((await ask('Nothing happened after I pressed it')).url, null, 'switched off');
  assert.equal(await page(), null, 'no link either');

  // Newer release: read for the repository the rules file names, unless switched off or no repository is named.
  useReleaseLookup(async () => ({ tag: 'v99.0.0', url: 'https://example.invalid/releases/v99.0.0' }));
  const up = ((await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any).update;
  assert.equal(up.latest, '99.0.0');
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, check_updates: false }));
  assert.equal(((await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any).update, null, 'switched off');
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false },}));
  const rulesCopy = join(o().dataDir, 'platform-rules.json');
  writeFileSync(rulesCopy, JSON.stringify({ rules: [], product: { repository: '' } }));
  assert.equal(((await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any).update, null, 'no repository named: no check');
  (await import('node:fs')).unlinkSync(rulesCopy);
  useReleaseLookup(async () => null);
  // A disk that fills up: said early, and nothing new is started that could not keep its rollback point.
  const { useFreeSpace } = await import('../src/engine');
  const caps = async () => (await handleRequest(o(), person, 'GET', '/deployments/capabilities', {})).body as any;
  useFreeSpace(() => 1.5 * 1024 ** 3);
  assert.equal((await caps()).spaceLow, '1.5 GB');
  useFreeSpace(() => 150 * 1024 ** 2);
  const full = await handleRequest(o(), person, 'POST', '/deployments', { ticket: 'ACME-FULL', title: 'x', keys: ['TRANSFORM::New Transform'], canaries: [] });
  assert.equal(full.status, 507); assert.match((full.body as any).error, /only 150 MB left/);
  useFreeSpace(() => null);
  assert.equal((await caps()).spaceLow, null);
});

test('the evidence folder is a full path on this computer, never a web link', () => {
  assert.match(evidenceFolderProblem('https://acme.sharepoint.example/sites/iam/Evidence')!, /web address/);
  assert.match(evidenceFolderProblem('evidence')!, /full path/);
  assert.equal(evidenceFolderProblem('/mnt/evidence'), null);
});

test('only this copy may deploy: another copy of the app finds the marker in every tenant, is refused, says where to ask, and cannot take it over', async () => {
  const { handleRequest } = await import('../src/requests');
  const { LOCK_NAME } = await import('../src/settingslock');
  const admin = { name: 'Avery Acme', identityId: null, authorities: ['ORG_ADMIN'] };
  const get = async (at: any) => (await handleRequest(at, admin, 'GET', '/deployments/settings', {})).body as any;
  const put = async (at: any, change: (s: any) => void) => { const v = await get(at); change(v.settings); return handleRequest(at, admin, 'PUT', '/deployments/settings', { settings: v.settings, version: v.version }); };
  const marker = () => JSON.parse(String((Object.values(env.prd.objects).find((x) => x.self!.name === LOCK_NAME)?.object as any)?.attributes?.value ?? 'null'));
  const site = process.env.WEBSITE_URL;
  process.env.WEBSITE_URL = 'https://deployments.acme.example';
  try {
    assert.equal((await put(o(), (s) => { s.people.lock_in_tenant = true; })).status, 200);
    const first = marker();
    assert.equal(first.address, 'https://deployments.acme.example');
    // The company's own copy works on.
    assert.notEqual((await handleRequest(o(), admin, 'POST', '/deployments/estimate', { objects: 1 })).status, 409);
    // Somebody's own copy, with a folder and settings of its own.
    const own = join(env.dir, 'own'); mkdirSync(join(own, 'runs'), { recursive: true });
    const alone = { runsDir: join(own, 'runs'), dataDir: own, policyPath: join(own, 'policy.json') };
    process.env.WEBSITE_URL = 'http://localhost:3000'; process.env.ISCDM_ALONE = '1';
    const no = await handleRequest(alone, admin, 'POST', '/deployments', { ticket: 'ACME-OWN', title: 'Past the approvers', keys: ['TRANSFORM::New Transform'] });
    assert.equal(no.status, 409);
    assert.match((no.body as any).error, /accepts deployments only from your company's app at https:\/\/deployments\.acme\.example\. Avery Acme set this\. Plan your change there/);
    // Not by saving, and not by switching it off, although this person is a tenant admin.
    assert.equal((await put(alone, (s) => { s.checks.source_check_depth = 'deep'; })).status, 200);
    assert.equal((await put(alone, (s) => { s.people.lock_in_tenant = false; })).status, 200);
    assert.deepEqual(marker(), first);
    // Nor with the very same settings file.
    writeFileSync(alone.policyPath, readFileSync(o().policyPath, 'utf8'));
    assert.equal((await handleRequest(alone, admin, 'POST', '/deployments/estimate', { objects: 1 })).status, 409);
  } finally {
    delete process.env.ISCDM_ALONE;
    if (site === undefined) delete process.env.WEBSITE_URL; else process.env.WEBSITE_URL = site;
  }
});
