/** What SailPoint has and the app doesn't move is named by the comparison, and refused with plain words from a file. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { getScan, startScan } from '../src/engine';
import { waitForJob } from '../src/jobs';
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
    { type: 'APPLICATION', label: 'access request application', many: 'access request applications', names: ['Acme Expenses'] },
  ]);
});

test('nothing to say when the target has them all', async () => {
  assert.equal((await scan()).notMoved, undefined);
});
