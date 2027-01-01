/** An earlier version of one object, planned again; and two tenants compared without a deployment. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { comparedWhen, getDeployment, getScan, lastTenantCompare, objectVersions, objectsWithVersions, planningOf, runDueCompares, startDeploy, startPlan, startRollback, startScan, startTenantCompare, tenantsToCompare } from '../src/engine';
import { waitForJob } from '../src/jobs';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (name: string) => ({ name, identityId: `id-${name}` });
const K = 'ROLE::Acme Role';
const role = (d: string, id: string) => item('ROLE', 'Acme Role', { name: 'Acme Role', description: d, enabled: true, owner: { type: 'IDENTITY', id: 'u1', name: 'Acme User 1' } }, id);
beforeEach(async () => {
  env = await setup();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0, import_preview: false } }));
});
afterEach(async () => { await env.stop(); });
const done = async (j: { id: string; deploymentId?: string }) => { const r = await waitForJob(o().dataDir, j.id); assert.equal(r.status, 'succeeded', r.error); return j.deploymentId!; };
const plan = async (ticket: string, more: object = {}) => done(await startPlan(o(), who('avery'), { ticket, title: ticket, keys: [K], canaries: [], ...more } as any));
const deploy = async (id: string) => done(await startDeploy(o(), id, who('avery')));
const there = () => env.prd.objects[K].object!.description;

test('three versions of a role are listed with what changed, the oldest is planned, deployed and rolled back', async () => {
  env.prd.add(role('one', 'P-R')); env.sbx.add(role('two', 'S-R'));
  env.prd.add(item('ROLE', 'Acme Untouched', { name: 'Acme Untouched' }, 'P-U'));
  await deploy(await plan('CHG1'));
  env.sbx.add(role('three', 'S-R'));
  await deploy(await plan('CHG2'));
  assert.equal(there(), 'three');
  assert.deepEqual(objectsWithVersions(o(), who('viv')).filter((k) => k.startsWith('ROLE::')), [K, 'ROLE::Acme Untouched'], 'names to choose from: what deployments changed, and the rest of what the copy of the tenant holds');
  const v = await objectVersions(o(), who('viv'), K);
  assert.equal(v.cannot, null);
  assert.deepEqual(v.versions.map((x) => [x.run, x.side, x.fields]), [['CHG2', 'after', ['description']], ['CHG1', 'after', ['description']], ['CHG1', 'before', undefined]]);
  const id = await plan('CHG3', { restore: { run: 'CHG1', side: 'before' } });
  const d = await getDeployment(o(), id, who('avery'));
  assert.deepEqual(d.plan.blockers, []);
  assert.deepEqual(d.plan.modifies[K].map((c: any) => [c.path, c.target, c.bundle]), [['description', 'three', 'one']]);
  await deploy(id);
  assert.equal(there(), 'one');
  await done(await startRollback(o(), id, who('avery'), 'test', false));
  assert.equal(there(), 'three');
});

test('one that was not there, one of another kind, and one of another tenant are refused in plain words', async () => {
  env.sbx.add(role('new', 'S-R')); env.prd.add(item('ROLE', 'Acme Other', { name: 'Acme Other' }, 'P-O'));
  await deploy(await plan('CHG1'));
  await assert.rejects(plan('CHG2', { restore: { run: 'CHG1', side: 'before' } }), /wasn't in acme at that time/);
  await assert.rejects(plan('CHG2', { keys: ['SOURCE::HR'], restore: { run: 'CHG1', side: 'before' } }), /put back by rolling back/);
  await assert.rejects(plan('CHG2', { restore: { run: 'NOPE', side: 'before' } }), /not one of this tenant/);
  assert.match((await objectVersions(o(), who('viv'), 'SOURCE::HR')).cannot!, /lacks its passwords/);
});

test('two tenants compared: what only one has, what differs, and no secret among it', async () => {
  env.sbx.add(role('here', 'S-R')); env.prd.add(role('there', 'P-R')); env.prd.add(item('ROLE', 'Acme Only', { name: 'Acme Only' }));
  env.sbx.add(item('SOURCE', 'AD', { connectorAttributes: { password: 'aaa-secret', host: 'a', delta: 'true' } })); env.prd.add(item('SOURCE', 'AD', { connectorAttributes: { password: 'bbb-secret', host: 'b', delta: true } }));
  assert.deepEqual(tenantsToCompare(o(), who('avery')).map((t) => t.tenant), ['acme-sb', 'acme']);
  await assert.rejects(startTenantCompare(o(), who('avery'), 'ISC_SRC', 'ISC_SRC'), /two different tenants/);
  const before = env.prd.writes.length;
  await done(await startTenantCompare(o(), who('avery'), 'ISC_SRC', 'ISC_DST'));
  const r = lastTenantCompare(o(), who('avery'))!;
  assert.deepEqual([r.left, r.right], ['acme-sb', 'acme']);
  assert.ok(r.onlyRight.includes('ROLE::Acme Only') && !r.onlyLeft.includes(K));
  assert.deepEqual(r.changed[K], [{ path: 'description', left: 'here', right: 'there' }]);
  assert.doesNotMatch(JSON.stringify(r), /-secret/);
  assert.ok(r.changed['SOURCE::AD'].some((c) => c.left === 'a' && c.right === 'b'));
  assert.equal(r.changed['SOURCE::AD'].find((c) => /delta$/.test(c.path))?.diff?.note, 'Both say true. One tenant keeps it as text, the other as a yes or no value.');
  assert.equal(env.prd.writes.length, before);
});

test('two pages of code that differ in one line: that line is shown, and one tenant with two connections is listed once', async () => {
  const code = (x: string, secret: string) => `${Array.from({ length: 40 }, (_, i) => `import java.util.Part${i};`).join('\n')}\nString sql = "${x}";\nString password = "${secret}";\nreturn run(sql);`;
  const rule = (x: string, s: string, id: string) => item('CONNECTOR_RULE', 'Acme JDBC', { name: 'Acme JDBC', type: 'JDBCProvision', sourceCode: { version: '1.0', script: code(x, s) } }, id);
  env.sbx.add(rule('select 1', 'aaa-secret', 'S-C')); env.prd.add(rule('select 2', 'aaa-secret', 'P-C'));
  for (const k of ['URL', 'BASE_URL', 'CLIENT_ID', 'CLIENT_SECRET', 'NAME']) if (process.env[`ISC_SRC_${k}`]) process.env[`ISC_STAGE2_${k}`] = process.env[`ISC_SRC_${k}`];
  const p = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, ...p, stages: [{ name: 'first', target_prefix: 'ISC_STAGE2' }, { name: 'production', target_prefix: 'ISC_DST' }] }));
  try { assert.deepEqual(tenantsToCompare(o(), who('avery')).map((t) => t.tenant), ['acme-sb', 'acme']); } finally { for (const k of Object.keys(process.env)) if (k.startsWith('ISC_STAGE2_')) delete process.env[k]; }
  await done(await startTenantCompare(o(), who('avery'), 'ISC_SRC', 'ISC_DST'));
  const c = lastTenantCompare(o(), who('avery'))!.changed['CONNECTOR_RULE::Acme JDBC'];
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].diff!.lines.filter((l) => l.op === '-' || l.op === '+').map((l) => l.op + l.text), ['-String sql = "select 1";', '+String sql = "select 2";']);
  assert.ok(c[0].left.includes('select 1') && c[0].right.includes('select 2'), 'the file for Excel starts near the difference too');
});

test('the change request as a PDF: opens, says who, what and how it is undone, and long names stay on the page', async () => {
  const { spawnSync } = await import('node:child_process');
  const { changeRequest } = await import('../src/engine');
  env.prd.add(role('one', 'P-R')); env.sbx.add(role(`Zugänge für Kölner Büro 日本 ${'x'.repeat(300)}`, 'S-R'));
  const id = await plan('CHG9', { title: 'Access for the Cologne office' });
  const f = changeRequest(o(), id, who('viv'));
  assert.equal(f.name, 'change-request-CHG9.pdf');
  const path = join(env.dir, 'x.pdf'), pdf = Buffer.from(f.base64, 'base64');
  writeFileSync(path, pdf);
  assert.match(pdf.subarray(0, 8).toString(), /^%PDF-1\.4/);
  // Where the tool is installed, another program reads it too.
  const read = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', path, '-'], { encoding: 'utf8' });
  if (!read.error) {
    for (const t of ['Change request CHG9', 'Access for the Cologne office', 'avery', 'Zugänge für Kölner Büro', 'How it is undone', '2 letters of another script', 'Page 1 of']) assert.ok(read.stdout.includes(t), `${t} in\n${read.stdout}`);
  }
});

test('a deployment opened before its plan is ready: the page learns that it is being planned, and why a plan failed', async () => {
  env.sbx.add(role('one', 'S-R'));
  const j = await startPlan(o(), who('avery'), { ticket: 'CHG9', keys: [K], canaries: [] } as any);
  await assert.rejects(getDeployment(o(), j.deploymentId, who('avery')), /not in this app/);
  assert.deepEqual([planningOf(o(), who('avery'), j.deploymentId)?.id, planningOf(o(), who('avery'), 'NEVER')], [j.id, null]);
  await done(j);
  assert.equal(planningOf(o(), who('avery'), j.deploymentId), null, 'it has its page now');
  assert.equal((await getDeployment(o(), j.deploymentId, who('avery'))).plan.ticket, 'CHG9');
});

test('the last comparisons are made again by themselves, once they are older than the hours in Settings', async () => {
  const later = (h: number) => new Date(Date.now() + h * 3600_000);
  assert.deepEqual(await runDueCompares(o(), later(5)), [], 'nobody has compared anything yet');
  await done(await startScan(o(), who('avery')));
  await done(await startTenantCompare(o(), who('avery'), 'ISC_SRC', 'ISC_DST'));
  assert.deepEqual(await runDueCompares(o(), later(0.5)), [], 'not due');
  const was = getScan(o())!.at;
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await runDueCompares(o(), later(1.1)), ['sandbox', 'tenants']);
  assert.ok(getScan(o())!.at > was);
  assert.deepEqual([getScan(o())!.by, lastTenantCompare(o(), who('avery'))!.by], ['automatic', 'automatic']);
  assert.deepEqual(comparedWhen(o(), who('avery')), { sandbox: getScan(o())!.at, git: null, tenants: lastTenantCompare(o(), who('avery'))!.at });
  const p = JSON.parse(readFileSync(o().policyPath, 'utf8'));
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, ...p, compare: { every_hours: 0 } }));
  assert.deepEqual(await runDueCompares(o(), later(50)), [], 'switched off');
});
