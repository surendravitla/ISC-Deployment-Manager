/** An export that SailPoint loses never ends. It only reads, so it is asked for again, and the first to end is used. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { IscClient, setPollSeconds } from '../src/client';
import { hearingWaits, waitText } from '../src/slowdown';
import { exportConfig, keyOf } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); process.env.ISCDM_EXPORT_AGAIN_MINUTES = '0.003'; setPollSeconds(0.05); });
afterEach(async () => { delete process.env.ISCDM_EXPORT_AGAIN_MINUTES; delete process.env.ISCDM_JOB_HARD_LIMIT_MINUTES; delete process.env.ISCDM_JOB_USUAL_SECONDS; setPollSeconds(0); await env.stop(); });
const asked = () => env.prd.calls.filter((c) => c === 'POST /sp-config/v1/export').length;
const read = (told: string[]) => hearingWaits((w) => told.push(waitText(w)), () => exportConfig(new IscClient({ name: 'acme-prd', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' }), ['TRANSFORM']));

test('two exports that never end: the third is used, and each new one is said', async () => {
  env.prd.add(item('TRANSFORM', 'Acme T', { type: 'lower', attributes: {} }));
  env.prd.loseExports = 2;
  const told: string[] = [];
  assert.ok((await read(told)).objects.map(keyOf).includes('TRANSFORM::Acme T'));
  assert.deepEqual([asked(), told.length], [3, 2]);
  assert.match(told[0], /has not finished reading out acme-prd yet.*It was asked again/);
});

test('one that ends in time is asked for once; when none ends, no more than four are asked for and the step says so', async () => {
  await read([]);
  assert.equal(asked(), 1);
  env.prd.loseExports = 99; process.env.ISCDM_JOB_HARD_LIMIT_MINUTES = '0.03'; process.env.ISCDM_JOB_USUAL_SECONDS = '1.8';
  await assert.rejects(read([]), /still running at SailPoint/);
  assert.equal(asked(), 5);
});
