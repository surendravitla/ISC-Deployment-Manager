/** The desktop app: where deployments are kept, and requests answered without the web server. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { desktopOptions, locationView, readLocation, setLocation } from '../src/desktop';
import { handleRequest } from '../src/requests';
import { waitForJob } from '../src/jobs';
import { clearGroupCache } from '../src/roles';
import { Env, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); clearGroupCache(); });
afterEach(async () => { await env.stop(); });
const userData = () => { const d = join(env.dir, 'appdata'); mkdirSync(d, { recursive: true }); return d; };

test('desktop: this computer by default; a shared folder is checked before it is used', () => {
  const ud = userData();
  assert.equal(readLocation(ud).mode, 'local');
  assert.match(desktopOptions(ud).policyPath!, /deployments-data[\\/]policy\.json$/);

  assert.throws(() => setLocation(ud, 'shared', join(env.dir, 'no-such-share')), /can't be reached from this computer/);
  const synced = join(env.dir, 'OneDrive - Acme', 'Deployments');
  mkdirSync(synced, { recursive: true });
  assert.throws(() => setLocation(ud, 'shared', synced), /sync service/);

  const share = mkdtempSync(join(tmpdir(), 'share-'));
  const v = setLocation(ud, 'shared', share);
  assert.equal(v.mode, 'shared');
  assert.equal(v.reachable, true);
  assert.equal(desktopOptions(ud).dataDir, share);
  assert.equal(locationView(ud).reachable, true);

  assert.equal(setLocation(ud, 'local').mode, 'local');
});

test('desktop: requests are answered like the web server, with the same checks and messages', async () => {
  const ud = userData();
  const o = desktopOptions(ud);
  writeFileSync(o.policyPath!, JSON.stringify({ forbid_approver_as_deployer: false }));
  const author = { name: 'test-author', identityId: 'id-test-author' };
  const approver = { name: 'test-approver', identityId: 'id-test-approver' };

  assert.deepEqual(await handleRequest(o, null, 'GET', '/deployments', undefined), { status: 401, body: { error: 'Sign in first.' } });
  assert.equal((await handleRequest(o, author, 'GET', '/api/deployments/nope/extra/path', undefined)).status, 404);

  const scan = await handleRequest(o, author, 'POST', 'deployments/scan', {});
  assert.equal(scan.status, 202);
  assert.equal((await waitForJob(o.dataDir!, (scan.body as any).id)).status, 'succeeded');
  const plan = await handleRequest(o, author, 'POST', '/deployments', { ticket: 'D1', title: 'Desktop', keys: ['TRANSFORM::New Transform'], canaries: [] });
  assert.equal(plan.status, 202, JSON.stringify(plan.body));
  const id = (plan.body as any).deploymentId;
  assert.equal((await waitForJob(o.dataDir!, (plan.body as any).id)).status, 'succeeded');

  // The engine's own rules, word for word: the author can't approve their own deployment.
  const self = await handleRequest(o, author, 'POST', `/deployments/${id}/decision`, { decision: 'approve', comment: '' });
  assert.equal(self.status, 409);
  assert.match((self.body as any).error, /You wrote this change, so you can't approve it/);
  assert.equal((await handleRequest(o, approver, 'POST', `/deployments/${id}/decision`, { decision: 'approve', comment: 'ok' })).status, 200);
  const dep = await handleRequest(o, approver, 'POST', `/deployments/${id}/deploy`, {});
  assert.equal(dep.status, 202, JSON.stringify(dep.body));
  assert.equal((await waitForJob(o.dataDir!, (dep.body as any).id)).status, 'succeeded');
  const report = await handleRequest(o, approver, 'GET', `/deployments/${encodeURIComponent(id)}/report`, undefined);
  assert.match(String(report.body), /<html/i);
  const detail = await handleRequest(o, approver, 'GET', `/deployments/${id}`, undefined);
  assert.equal((detail.body as any).id, id);
});
