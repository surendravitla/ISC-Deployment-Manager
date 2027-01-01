/** Replace a credential: found by what stands beside it, approved, replaced everywhere, and the value kept nowhere. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { httpSteps } from '../src/credentials';
import { waitForJob } from '../src/jobs';
import { handleRequest } from '../src/requests';
import { readSealed } from '../src/sealed';
import { item } from '../src/testing/fakeTenant';
import { Env, setup } from './helpers';

const NEW = 'brand-New-t0ken-value';
let env: Env;
const o = () => ({ runsDir: resolve('data/runs'), policyPath: resolve('policy.json'), dataDir: resolve('data') });
const who = (name: string) => ({ name, identityId: `id-${name}`, authorities: ['ORG_ADMIN'] });
const [author, approver, deployer] = ['avery', 'blake', 'casey'].map(who);
const call = async (viewer: any, method: string, path: string, body: object = {}) => {
  const r = await handleRequest(o(), viewer, method, `/deployments/credentials${path}`, body);
  const b = r.body as any;
  if (r.status === 202 && b?.id) return { status: r.status, body: await waitForJob(o().dataDir, b.id) as any };
  return { status: r.status, body: b };
};
const x = () => (env.prd as any).ext;
const step = (attributes: object, versionNumber = 2) => ({ actionId: 'sp:http', type: 'action', nextStep: 'End', versionNumber, attributes });
const wf = (name: string, steps: object, enabled = true) => env.prd.add(item('WORKFLOW', name, { id: `w-${name.replace(/ /g, "")}`, name, enabled, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'Send', steps: { ...steps, End: { type: 'success' } } } }, `w-${name.replace(/ /g, "")}`));
const url = 'https://acme.desk.example/api';
const header = (secret: unknown = '$.secrets.0001', more: object = {}) => step({ authenticationType: 'CustomAuthorization', headerAuthName: 'Authorization', headerAuthValue: secret, method: 'post', url, jsonRequestBody: { a: 1 }, ...more });
const oauth = (more: object = {}) => step({ authenticationType: 'OAuth', oAuthClientId: 'desk-client', oAuthClientSecret: '$.secrets.0002', oAuthCredentialLocation: 'oAuthInHeader', oAuthScope: 'read write', oAuthTokenUrl: 'https://acme.desk.example/token', method: 'get', url, ...more });

beforeEach(async () => {
  env = await setup();
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, extras: { features: { credential_replace: true } } }));
  x().parameters.push({ id: 'p1', name: 'Desk token', type: '1.3', publicFields: { headerName: 'Authorization' }, secret: { headerValue: 'old' } }, { id: 'p2', name: 'Other', type: '1.1', publicFields: { username: 'other' } });
  wf('Uses parameter', { Send: step({ method: 'get', url, param_authenticationRef: 'header', param_header: { paramID: 'p1', paramType: '1.3' } }, 3) });
  wf('Header one', { Send: header() });
  wf('Header two', { Send: header(), 'In a loop': { actionId: 'sp:loop:iterator', attributes: { steps: { Inner: header('$.secrets.0003') } } } }, false);
  wf('Client', { Send: oauth() });
  wf('Elsewhere', { Send: header('$.secrets.0009', { url: 'https://else.example' }) });
});
afterEach(async () => env.stop());

const find = async (query: string) => { const b = (await call(author, 'POST', '/find', { query })).body; assert.ok(b.result, JSON.stringify(b)); return b.result; };
const ask = async (query: string, places: any[], ticket = 'CHG1') => call(author, 'POST', '', { ticket, title: 'Desk token', query, places: places.map((p) => p.id) });
const everyFile = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? everyFile(p) : [p]; });
const attrs = (name: string, path = ['Send']) => path.reduce((v: any, k) => v[k], (env.prd.objects[`WORKFLOW::${name}`].object as any).definition.steps).attributes;

test('found by address, approved by somebody else, replaced everywhere, put back; the new value is in no file', async () => {
  const f = await find('acme.desk');
  assert.deepEqual(f.places.map((p: any) => [p.how, p.name, p.where]), [
    ['parameter', 'Desk token', 'headerValue'], ['step', 'Client', 'Send, oAuthClientSecret'], ['step', 'Header one', 'Send, headerAuthValue'], ['step', 'Header two', 'Inner, headerAuthValue'], ['step', 'Header two', 'Send, headerAuthValue']]);
  assert.deepEqual([f.places[0].usedBy, f.storage, f.readable], [['Uses parameter'], 'yes', 0]);
  const chosen = f.places.filter((p: any) => p.kind === 'header');
  const r = await ask('acme.desk', chosen);
  assert.deepEqual([r.status, r.body.status, r.body.places.length], [200, 'Waiting for approval', 4]);

  const early = await call(deployer, 'POST', '/CHG1/replace', { value: NEW });
  assert.match(JSON.stringify(early.body), /has to be approved first/);
  assert.equal((await call(author, 'POST', '/CHG1/decision', { decision: 'approve' })).status, 409, 'not by the one who asked');
  assert.equal((await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' })).body.status, 'Approved');
  assert.match(JSON.stringify((await call(approver, 'POST', '/CHG1/replace', { value: NEW })).body), /You approved this/);
  assert.equal((await call(deployer, 'POST', '/CHG1/replace', { value: ' ' })).status, 400);

  // One first, then the others.
  const one = await call(deployer, 'POST', '/CHG1/replace', { value: NEW, only: [chosen[1].id] });
  assert.deepEqual(one.body.result, { done: 1, failed: 0 }, JSON.stringify((await call(author, 'GET', '/CHG1')).body.results));
  assert.equal((await call(author, 'GET', '/CHG1')).body.status, 'Partly replaced');
  const rest = await call(deployer, 'POST', '/CHG1/replace', { value: NEW });
  assert.deepEqual(rest.body.result, { done: 3, failed: 0 }, JSON.stringify((await call(author, 'GET', '/CHG1')).body.results));
  const done = (await call(author, 'GET', '/CHG1')).body;
  assert.equal(done.status, 'Replaced');

  const made = x().parameters.filter((p: any) => !['p1', 'p2'].includes(p.id));
  assert.deepEqual(made.map((p: any) => [p.name, p.type, p.publicFields, p.secret]), [['Desk token (Authorization)', '1.3', { headerName: 'Authorization' }, { headerValue: NEW }]], 'one parameter for the three steps');
  assert.deepEqual(x().parameters[0].secret, { headerValue: NEW });
  const a = attrs('Header one');
  assert.deepEqual([a.param_authenticationRef, a.param_header.paramID, a.headerAuthValue, a.authenticationType, a.jsonRequestBody, a.url], ['header', made[0].id, undefined, undefined, { a: 1 }, url]);
  assert.equal((env.prd.objects['WORKFLOW::Header one'].object as any).enabled, true, 'on again');
  assert.equal((env.prd.objects['WORKFLOW::Header two'].object as any).enabled, false, 'off stays off');
  assert.equal(attrs('Client').oAuthClientSecret, '$.secrets.0002', 'what was not chosen is as it was');

  // The value is nowhere: not in the app's files, not in what it answers, not readable in what was sent.
  for (const p of everyFile('data')) assert.ok(!readFileSync(p).includes(NEW), p);
  // The record is sealed, so it is opened first: a search of the file alone would prove nothing.
  const kept = JSON.stringify(readSealed(resolve('data'), 'data/credentials/CHG1.json'));
  assert.ok(kept.includes('Header one') && !kept.includes(NEW), 'not in the sealed record either');
  assert.ok(!JSON.stringify(done).includes(NEW));
  assert.ok(!JSON.stringify(env.prd.writes).includes(NEW), 'sent sealed only');

  const back = await call(deployer, 'POST', '/CHG1/undo');
  assert.deepEqual(back.body.result, { done: 3, failed: 0 });
  assert.deepEqual([attrs('Header one').headerAuthValue, attrs('Header one').param_header], ['$.secrets.0001', undefined]);
  const after = (await call(author, 'GET', '/CHG1')).body;
  assert.equal(after.status, 'Put back');
  assert.match(after.events[after.events.length - 1].text, /"Desk token \(Authorization\)" stays in Parameter Storage and is used by nothing/);
});

test('OAuth: the client, its token address, where it is sent and the scopes move with it', async () => {
  const f = await find('desk-client');
  assert.equal(f.places.length, 1);
  await ask('desk-client', f.places); await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' });
  assert.deepEqual((await call(deployer, 'POST', '/CHG1/replace', { value: NEW })).body.result, { done: 1, failed: 0 });
  const [client, scopes] = x().parameters.slice(2);
  assert.deepEqual([client.type, client.publicFields, client.secret], ['1.4', { clientId: 'desk-client', tokenURL: 'https://acme.desk.example/token', credentialLocation: 'HEADER' }, { clientSecret: NEW }]);
  assert.deepEqual([scopes.type, scopes.publicFields, scopes.secret], ['3.1', { scopes: ['read', 'write'] }, {}]);
  const a = attrs('Client');
  assert.deepEqual([a.param_oauth.paramID, a.param_oauth_scopes.paramID, Object.keys(a).some((k) => k.startsWith('oAuth'))], [client.id, scopes.id, false]);
});

test('changed after the approval is left alone, one that fails does not stop the others, and it can be tried again', async () => {
  const f = await find('acme.desk');
  await ask('acme.desk', f.places.filter((p: any) => ['Header one', 'Header two', 'Client'].includes(p.name)));
  await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' });
  attrs('Header one').url = `${url}/other`;
  env.prd.failWrites.add('Client'); env.prd.failStatus = 400;
  assert.deepEqual((await call(deployer, 'POST', '/CHG1/replace', { value: NEW })).body.result, { done: 2, failed: 2 });
  const r = (await call(author, 'GET', '/CHG1')).body;
  const text = (n: string) => r.places.filter((p: any) => p.name === n).map((p: any) => r.results[p.id].text).join();
  assert.match(text('Header one'), /Somebody changed this step after the approval/);
  assert.match(text('Client'), /simulated failure/);
  assert.equal(r.status, 'Partly replaced');
  env.prd.failWrites.clear();
  assert.deepEqual((await call(deployer, 'POST', '/CHG1/replace', { value: NEW })).body.result, { done: 1, failed: 1 });
  assert.equal(x().parameters.filter((p: any) => p.type === '1.4').length, 1, 'no second parameter for it');
});

test('no Parameter Storage: every step is listed with the reason, changed by hand, and the check says what is left', async () => {
  x().noParameters = true;
  const f = await find('acme.desk');
  assert.equal(f.storage, 'no');
  assert.ok(f.places.length === 4 && f.places.every((p: any) => /no Parameter Storage/.test(p.byHand)), JSON.stringify(f.places));
  const r = await ask('acme.desk', f.places.slice(0, 2));
  await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' });
  assert.equal(r.body.canReplace, false);
  assert.match(JSON.stringify((await call(deployer, 'POST', '/CHG1/replace', { value: NEW })).body), /changed in SailPoint/);
  const names = f.places.slice(0, 2).map((p: any) => p.name);
  assert.deepEqual(names, ['Client', 'Header one']);
  attrs('Client').oAuthClientSecret = '$.secrets.new'; attrs('Header one').headerAuthValue = 'typed by a script';
  assert.deepEqual((await call(author, 'POST', '/CHG1/check')).body.result, { done: 1, left: 1 });
  const v = (await call(author, 'GET', '/CHG1')).body;
  assert.match(v.results[f.places[1].id].text, /readable text/);
});

test('without a text: only secrets anyone can read are listed, never the secret itself', async () => {
  assert.deepEqual((await find('')).places, []);
  wf('Script made it', { Send: header('Bearer abc123456') });
  wf('Typed header', { Send: step({ method: 'get', url, requestHeaders: { Accept: '*/*', Authorization: 'Bearer zzz98765' } }) });
  wf('Fine', { Send: header('{{$.trigger.token}}') });
  const f = await find('');
  assert.deepEqual(f.places.map((p: any) => [p.name, p.readable, !!p.byHand]), [['Script made it', true, false], ['Typed header', true, true]]);
  assert.ok(!/abc123456|zzz98765/.test(JSON.stringify(f)));
  const v = await find('acme.desk');
  assert.match(v.places.find((p: any) => p.name === 'Fine').byHand, /comes from a variable/);
});

test('a source: its password is replaced and its connection tested', async () => {
  env.prd.add(item('SOURCE', 'Desk', { id: 's-desk', name: 'Desk', connectorAttributes: { url, username: 'svc', password: 'old', encrypted: 'password' } }, 's-desk'));
  const f = (await find('acme.desk')).places.filter((p: any) => p.how === 'source');
  assert.deepEqual(f.map((p: any) => [p.where, p.account]), [['connectorAttributes.password', 'svc']]);
  await ask('acme.desk', f); await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' });
  const r = await call(deployer, 'POST', '/CHG1/replace', { value: NEW });
  const v = (await call(author, 'GET', '/CHG1')).body;
  assert.deepEqual(r.body.result, { done: 1, failed: 0 }, JSON.stringify(v.results));
  assert.equal((env.prd.objects['SOURCE::Desk'].object as any).connectorAttributes.password, NEW);
  for (const p of everyFile('data')) assert.ok(!readFileSync(p).includes(NEW), p);
  // A failed test says why, in words, whatever shape SailPoint's answer has.
  x().testFails.add('Desk');
  await ask('acme.desk', f, 'CHG2'); await call(approver, 'POST', '/CHG2/decision', { decision: 'approve' });
  await call(deployer, 'POST', '/CHG2/replace', { value: NEW });
  const w = (await call(author, 'GET', '/CHG2')).body;
  assert.equal(w.results[f[0].id].text, 'Replaced, but the connection test failed: Missing connection');
});

test('off, too short a text, a second ticket, a reject without a reason, read-only', async () => {
  assert.equal((await call(author, 'POST', '/find', { query: 'abc' })).status, 400);
  const f = await find('acme.desk');
  assert.equal((await ask('acme.desk', f.places.slice(0, 1), '../x')).status, 400);
  await ask('acme.desk', f.places.slice(0, 1));
  assert.equal((await ask('acme.desk', f.places.slice(0, 1))).status, 409);
  assert.equal((await call(approver, 'POST', '/CHG1/decision', { decision: 'reject' })).status, 400);
  await call(approver, 'POST', '/CHG1/decision', { decision: 'approve' });
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, read_only: true, extras: { features: { credential_replace: true } } }));
  assert.match(JSON.stringify((await call(deployer, 'POST', '/CHG1/replace', { value: NEW })).body), /Read-only mode/);
  writeFileSync('policy.json', '{}');
  assert.equal((await call(author, 'POST', '/find', { query: 'acme.desk' })).status, 409);
  assert.deepEqual([(await call(author, 'GET', '')).body.on, existsSync('data/credentials/CHG1.json')], [false, true]);
  assert.equal(httpSteps(null).length, 0);
});

test('a credential is replaced in any connected tenant, the sandbox too, and a request finds its own tenant after the path changed', async () => {
  const seen = (await call(author, 'GET', '')).body.tenants;
  assert.deepEqual(seen.map((t: any) => [t.name, t.tenant]), [['target', 'acme'], ['sandbox', 'acme-sb']]);
  env.sbx.add(item('WORKFLOW', 'Sandbox call', { id: 'w-sb', name: 'Sandbox call', enabled: true, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'Send', steps: { Send: header(), End: { actionId: 'sp:operator-success', type: 'success' } } } }));
  const f = (await call(author, 'POST', '/find', { stage: 'sandbox', query: 'acme.desk' })).body.result;
  assert.equal(f.tenant, 'acme-sb');
  assert.deepEqual(f.places.map((p: any) => p.name), ['Sandbox call']);
  const r = (await call(author, 'POST', '', { stage: 'sandbox', ticket: 'CHG7', title: 'Desk token', query: 'acme.desk', places: f.places.map((p: any) => p.id) })).body;
  assert.equal(r.tenant, 'acme-sb');
  assert.match(r.link, /acme-sb|127\.0\.0\.1/);
  // The path gets another name for the target: a request made for "target" still goes to acme.
  const g = await find('acme.desk');
  await ask('acme.desk', g.places.slice(0, 1), 'CHG8');
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, stages: [{ name: 'production', target_prefix: 'ISC_DST' }], extras: { features: { credential_replace: true } } }));
  await call(approver, 'POST', '/CHG8/decision', { decision: 'approve' });
  const done = await call(deployer, 'POST', '/CHG8/replace', { value: NEW });
  assert.equal(done.body.status, 'succeeded', JSON.stringify(done.body));
  assert.ok((await call(author, 'GET', '/CHG8')).body.results[g.places[0].id].ok);
});

test('two approvers press at once: one is recorded, the other is told who', async () => {
  const f = await find('desk-client'); await ask('desk-client', f.places);
  const two = [approver, { name: 'zoe', identityId: 'id-zoe' }];
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, ...JSON.parse(readFileSync(o().policyPath, 'utf8')), roles: { approvers: { users: two.map((x) => x.name) } } }));
  const said = await Promise.all(two.map((x) => call(x, 'POST', '/CHG1/decision', { decision: 'approve' })));
  assert.deepEqual(said.map((x) => x.status).sort(), [200, 409]);
  const r = (await call(author, 'GET', '/CHG1')).body;
  assert.equal(r.approvals.length, 1);
  assert.equal(said.find((x) => x.status === 409)!.body.error, `Already approved by ${r.approvals[0].by}. No further approval is needed.`);
});
