/** An earlier version of one object, planned again; and two tenants compared without a deployment. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { getDeployment, lastTenantCompare, objectVersions, startDeploy, startPlan, startRollback, startTenantCompare, tenantsToCompare } from '../src/engine';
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
  writeFileSync(o().policyPath, JSON.stringify({ min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0, import_preview: false } }));
});
afterEach(async () => { await env.stop(); });
const done = async (j: { id: string; deploymentId?: string }) => { const r = await waitForJob(o().dataDir, j.id); assert.equal(r.status, 'succeeded', r.error); return j.deploymentId!; };
const plan = async (ticket: string, more: object = {}) => done(await startPlan(o(), who('avery'), { ticket, title: ticket, keys: [K], canaries: [], ...more } as any));
const deploy = async (id: string) => done(await startDeploy(o(), id, who('avery')));
const there = () => env.prd.objects[K].object!.description;

test('three versions of a role are listed with what changed, the oldest is planned, deployed and rolled back', async () => {
  env.prd.add(role('one', 'P-R')); env.sbx.add(role('two', 'S-R'));
  await deploy(await plan('CHG1'));
  env.sbx.add(role('three', 'S-R'));
  await deploy(await plan('CHG2'));
  assert.equal(there(), 'three');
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
  env.sbx.add(item('SOURCE', 'AD', { connectorAttributes: { password: 'aaa-secret', host: 'a' } })); env.prd.add(item('SOURCE', 'AD', { connectorAttributes: { password: 'bbb-secret', host: 'b' } }));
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
  assert.equal(env.prd.writes.length, before);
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
