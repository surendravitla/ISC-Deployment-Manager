/** What SailPoint has and the app doesn't move is named by the comparison, and refused with plain words from a file. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { capabilities, getDeployment, getScan, startDeploy, startPlan, startScan } from '../src/engine';
import { waitForJob } from '../src/jobs';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = { name: 'avery', identityId: 'id-avery' };
beforeEach(async () => { env = await setup(); mkdirSync(join(env.dir, 'data'), { recursive: true }); });
afterEach(async () => { await env.stop(); });
const scan = async (): Promise<any> => { const j = await startScan(o(), who); assert.equal((await waitForJob(o().dataDir, j.id)).status, 'succeeded'); return getScan(o()); };

test('the comparison names what only the sandbox has and the app does not move; a kind the tenant refuses is left out', async () => {
  env.sbx.byHand['/campaign-filters/v1'] = [{ name: 'Leavers' }, { name: 'Both' }];
  env.prd.byHand['/campaign-filters/v1'] = [{ name: 'both' }];
  env.sbx.byHand['/source-apps/v1/all'] = [{ name: 'Acme Expenses' }];
  env.prd.byHand['/source-apps/v1/all'] = [];
  // Password sync groups are answered with 404 here.
  assert.deepEqual((await scan()).notMoved, [
    { type: 'CAMPAIGN_FILTER', label: 'campaign filter', many: 'campaign filters', names: ['Leavers'] },
    { type: 'APPLICATION', label: 'application', many: 'applications', names: ['Acme Expenses'] },
  ]);
});

test('nothing to say when the target has them all', async () => {
  assert.equal((await scan()).notMoved, undefined);
});

test('the members of a governance group belong to each tenant: nobody has to be matched, none are copied, and the group is not changed for ever', async () => {
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0, import_preview: false }, extras: { features: { owner_alias: true } } }));
  const group = (members: string[], description = 'v1') => item('GOVERNANCE_GROUP', 'Acme Reviewers', { description, members: members.map((name) => ({ type: 'IDENTITY', id: `sbx-${name}`, name })) });
  env.sbx.add(group(['ada', 'ben']));
  const plan = async (ticket: string) => { const j = await startPlan(o(), who, { ticket, title: ticket, keys: ['GOVERNANCE_GROUP::Acme Reviewers'], canaries: [] } as any); await waitForJob(o().dataDir, j.id); return getDeployment(o(), j.deploymentId, who); };
  const a = await plan('G1');
  assert.deepEqual([a.plan.blockers, a.status], [[], 'No approval needed, not deployed']);
  const j = await startDeploy(o(), 'G1', who); assert.equal((await waitForJob(o().dataDir, j.id)).status, 'succeeded');
  assert.equal((await getDeployment(o(), 'G1', who)).status, 'Deployed and verified');
  assert.equal((await scan()).objects.find((x: any) => x.key === 'GOVERNANCE_GROUP::Acme Reviewers').status, 'same');
  env.sbx.add(group(['ada', 'ben', 'cy'], 'v2'));
  const b = await plan('G2');
  assert.deepEqual(b.plan.modifies['GOVERNANCE_GROUP::Acme Reviewers'].map((c: any) => c.path), ['description']);
  assert.ok(b.plan.kept?.some((x: string) => /keeps its own members/.test(x)), JSON.stringify(b.plan.kept));
});

test('the sandbox is also the first tenant of the path, where files of Git go: from the sandbox the next tenant is compared and planned for, never itself', async () => {
  const path = (requires_previous: boolean) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { import_preview: false }, stages: [{ name: 'first', target_prefix: 'ISC_SRC' }, { name: 'production', target_prefix: 'ISC_DST', requires_previous }] }));
  path(false);
  const s = await scan();
  assert.deepEqual([s.source, s.target], [env.sbx.name, env.prd.name]);
  assert.equal(s.objects.find((x: any) => x.key === 'TRANSFORM::New Transform').status, 'new');
  assert.deepEqual((await capabilities(o(), who)).startAt, { sandbox: 'production', git: 'first' });
  const j = await startPlan(o(), who, { ticket: 'P1', title: 'P1', keys: ['TRANSFORM::New Transform'], canaries: [] } as any);
  await waitForJob(o().dataDir, j.id);
  assert.equal((await getDeployment(o(), j.deploymentId, who)).plan.target, env.prd.name);
  // A stage that takes only what was verified before it is not entered from the side.
  path(true);
  assert.equal((await capabilities(o(), who)).startAt.sandbox, 'first');
});
