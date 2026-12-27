/** Configuration Hub: the tenant's ten upload places, and drafts made by hand. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { IscClient } from '../src/client';
import { uploadBundle } from '../src/confighub';
import { rollbackRun } from '../src/lifecycle';
import { loadPolicy } from '../src/policy';
import { forgetCalls } from '../src/ratelimit';
import { Run } from '../src/run';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); forgetCalls(); });
afterEach(async () => { await env.stop(); });

const names = async (c: IscClient): Promise<string[]> => ((await (await fetch(`${env.prd.baseUrl}/configuration-hub/v1/backups/uploads`, { headers: { authorization: `Bearer ${await (c as any).token?.() ?? 'x'}` } })).json()) as { name: string }[]).map((u) => u.name);

test('all ten places taken: the oldest upload of this app goes, nobody else\'s', async () => {
  const c = IscClient.fromEnv('ISC_DST');
  const doc = { objects: [] } as any;
  for (const n of ['Theirs 1', 'iscdm-OLD-1', 'Theirs 2', 'iscdm-OLD-2', 'iscdm notes by hand', 'Theirs 3', 'Theirs 4', 'Theirs 5', 'Theirs 6', 'Theirs 7']) { forgetCalls(); await uploadBundle(c, doc, n); }
  forgetCalls();
  await uploadBundle(c, doc, 'iscdm-NEW');
  const left = await names(c);
  assert.equal(left.length, 10);
  assert.ok(!left.includes('iscdm-OLD-1') && left.includes('iscdm-OLD-2') && left.includes('iscdm-NEW') && left.includes('iscdm notes by hand'), left.join(', '));
});

test('a rollback that waits for a draft made by hand says so to the person, not to the server log', async () => {
  await planCHG1({ deploy_via: 'confighub' });
  assert.equal(await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver'), 0);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  forgetCalls();
  env.prd.noScheduledActions = true;
  const said: string[] = [];
  const timer = setInterval(() => { if (said.some((s) => /Prepare Draft/.test(s))) { const ups = env.prd.uploadIds(); env.prd.prepareDraft(ups[ups.length - 1], 'by hand'); clearInterval(timer); } }, 30);
  try {
    const r = await rollbackRun(new Run('runs/CHG1'), IscClient.fromEnv('ISC_DST'), loadPolicy('policy.json'), 'test-deployer', 'test', undefined, false, (s) => said.push(s));
    assert.ok(r.restored.length);
  } finally { clearInterval(timer); }
  assert.match(said.join(' '), /isn't licensed for scheduled actions.*open Uploads, choose "iscdm-rollback-CHG1"/);
});
