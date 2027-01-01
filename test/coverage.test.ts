/** Workflows, trigger subscriptions, deletes, values per tenant, network settings and Git export. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setDeployInputs, withPseudoItems } from '../src/coverage';
import { saveExport, stageExport } from '../src/gitexport';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

async function plan(ticket: string, select: string[], policy: object, edit?: (b: any) => any): Promise<number> {
  writeFileSync('policy.json', JSON.stringify(policy));
  writeFileSync('select.txt', select.join('\n') + '\n');
  if ((await cli('export', '--out', 'bundle.json', '--select', 'select.txt')) !== 0) throw new Error('export failed');
  if (edit) writeFileSync('bundle.json', JSON.stringify(edit(json('bundle.json'))));
  return cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--title', ticket, '--author', 'test-author', '--canaries', 'canaries.txt');
}
const approve = (t: string) => cli('approve', '--run', `runs/${t}`, '--approver', 'test-approver');
const apply = (t: string) => cli('apply', '--run', `runs/${t}`, '--actor', 'test-deployer');

const wf = (enabled: boolean, ref: string | null, text: string, id: string) => item('WORKFLOW', 'Acme Notify', {
  enabled, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
  definition: { start: 'Call', steps: {
    Call: { actionId: 'sp:http', attributes: { url: 'https://hooks.acme.example/in', basicAuthPassword: ref ?? undefined, body: text } },
    End: { type: 'success' },
  } },
}, id);

test('a workflow that is on is switched off, updated with its own secret reference, and switched back on', async () => {
  const { sbx, prd } = env;
  sbx.add(wf(true, '$.secrets.sbx-1111', 'new body', 'SBX-WF'));
  prd.add(wf(true, '$.secrets.prd-2222', 'old body', 'PRD-WF'));
  assert.equal(await plan('CHG20', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true } } }), 0);
  const p = json('runs/CHG20/plan.json');
  const w = p.coverage.workflows[0];
  assert.equal(w.switchOff, true);
  assert.deepEqual(w.kept, ['Call > attributes.basicAuthPassword']);
  assert.equal(await approve('CHG20'), 0);
  assert.equal(await apply('CHG20'), 0);
  const o = prd.objects['WORKFLOW::Acme Notify'].object!;
  assert.equal(o.definition.steps.Call.attributes.body, 'new body');
  assert.equal(o.definition.steps.Call.attributes.basicAuthPassword, '$.secrets.prd-2222');
  assert.equal(o.enabled, true);
  assert.ok(!JSON.stringify(prd.writes).includes('sbx-1111'), 'the sandbox reference is never sent');
  // How something is written is told, not acknowledged.
  assert.ok(!p.cautions.some((c: any) => /First use|not checked/.test(c.text)));
});

test('a workflow in the target stays on or off as it is there, unless the author asks otherwise', async () => {
  const { sbx, prd } = env;
  const how = () => ({ extras: { features: { workflow_route: true } } });
  for (const [ticket, here, there, state, after] of [['CHG20A', true, false, '', false], ['CHG20B', false, true, '', true], ['CHG20C', true, false, 'follow', true], ['CHG20D', true, true, 'off', false]] as [string, boolean, boolean, string, boolean][]) {
    sbx.add(wf(here, null, `body ${ticket}`, 'SBX-WF'));
    prd.add(wf(there, null, 'old body', 'PRD-WF'));
    assert.equal(await plan(ticket, ['WORKFLOW::Acme Notify'], how(), (b) => (state ? { ...b, workflowState: state } : b)), 0);
    const p = json(`runs/${ticket}/plan.json`);
    if (!state) assert.ok(p.cautions.some((c: any) => c.id === `workflow-state:${there ? 'on' : 'off'}` && /It stays/.test(c.text)), JSON.stringify(p.cautions));
    assert.equal(await approve(ticket), 0, ticket);
    assert.equal(await apply(ticket), 0, readFileSync(`runs/${ticket}/audit.jsonl`, 'utf8').slice(-700));
    const o = prd.objects['WORKFLOW::Acme Notify'].object!;
    assert.deepEqual([o.enabled, o.definition.steps.Call.attributes.body], [after, `body ${ticket}`], ticket);
  }
  // The difference alone is nothing to deploy.
  sbx.add(wf(true, null, 'same', 'SBX-WF'));
  prd.add(wf(false, null, 'same', 'PRD-WF'));
  await plan('CHG20E', ['WORKFLOW::Acme Notify'], how());
  assert.deepEqual(json('runs/CHG20E/plan.json').modifies, {});
  // A new one can be left off too.
  delete prd.objects['WORKFLOW::Acme Notify'];
  assert.equal(await plan('CHG20F', ['WORKFLOW::Acme Notify'], how(), (b) => ({ ...b, workflowState: 'off' })), 0);
  assert.equal(await approve('CHG20F'), 0);
  assert.equal(await apply('CHG20F'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Notify'].object!.enabled, false);
});

test('a workflow that a deployment switches on is off again after the rollback', async () => {
  const { sbx, prd } = env;
  sbx.add(wf(true, null, 'new body', 'SBX-WF'));
  prd.add(wf(false, null, 'old body', 'PRD-WF'));
  assert.equal(await plan('CHG20R', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true } } }, (b) => ({ ...b, workflowState: 'follow' })), 0);
  assert.equal(await approve('CHG20R'), 0);
  assert.equal(await apply('CHG20R'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Notify'].object!.enabled, true);
  assert.equal(await cli('rollback', '--run', 'runs/CHG20R', '--actor', 'test-deployer', '--reason', 'test'), 0);
  const o = prd.objects['WORKFLOW::Acme Notify'].object!;
  assert.deepEqual([o.enabled, o.definition.steps.Call.attributes.body], [false, 'old body']);
  assert.deepEqual(json('runs/CHG20R/rollback.json').notPutBack ?? [], []);
});

test('a new secret in a workflow that is on: high risk, stays off, and can be left out', async () => {
  const { sbx, prd } = env;
  sbx.add(wf(true, '$.secrets.sbx-1111', 'new body', 'SBX-WF'));
  prd.add(wf(true, null, 'old body', 'PRD-WF'));
  assert.equal(await plan('CHG21', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true } } }), 0);
  const p = json('runs/CHG21/plan.json');
  assert.equal(p.risk.level, 'high');
  assert.ok(p.coverage.mayLeaveOut.includes('WORKFLOW::Acme Notify'));
  assert.equal(await approve('CHG21'), 0);
  setDeployInputs('CHG21', { leaveOut: ['WORKFLOW::Acme Notify'] });
  assert.equal(await apply('CHG21'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Notify'].object!.definition.steps.Call.attributes.body, 'old body', 'left out');
  assert.equal(prd.objects['WORKFLOW::Acme Notify'].object!.enabled, true);

  // Deployed later, it is no change of somebody else for a rollback; what a person does to it afterwards is.
  const { deployHeldBack, changedSinceDeploy, configCheck } = await import('../src/pipeline');
  const { loadPolicy } = await import('../src/policy');
  const { Run } = await import('../src/run');
  const { IscClient } = await import('../src/client');
  const r = new Run('runs/CHG21'), target = IscClient.fromEnv('ISC_DST'), policy = loadPolicy('policy.json');
  await configCheck(r, target, policy);
  setDeployInputs('CHG21', {});
  assert.deepEqual((await deployHeldBack(r, target, null, 'test-deployer', undefined, policy)).deployed, ['WORKFLOW::Acme Notify']);
  assert.deepEqual((await configCheck(r, target, policy)).mismatched, {});
  assert.deepEqual(await changedSinceDeploy(r, target), []);
  prd.objects['WORKFLOW::Acme Notify'].object!.description = 'by somebody';
  assert.deepEqual((await changedSinceDeploy(r, target)).map((x) => x.key), ['WORKFLOW::Acme Notify']);
});

test('a new secret in a workflow that is on, deployed: the workflow stays off', async () => {
  const { sbx, prd } = env;
  sbx.add(wf(true, '$.secrets.sbx-1111', 'new body', 'SBX-WF'));
  prd.add(wf(true, null, 'old body', 'PRD-WF'));
  assert.equal(await plan('CHG22', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true } } }), 0);
  assert.equal(await approve('CHG22'), 0);
  assert.equal(await apply('CHG22'), 0);
  const o = prd.objects['WORKFLOW::Acme Notify'].object!;
  assert.equal(o.definition.steps.Call.attributes.body, 'new body');
  assert.equal(o.enabled, false);
  assert.ok(!JSON.stringify(o).includes('sbx-1111'));
  const { configCheck } = await import('../src/pipeline');
  const { Run } = await import('../src/run');
  const { IscClient } = await import('../src/client');
  const { loadPolicy } = await import('../src/policy');
  assert.deepEqual((await configCheck(new Run('runs/CHG22'), IscClient.fromEnv('ISC_DST'), loadPolicy('policy.json'))).mismatched, {}, 'the secret to enter by hand is no difference');
});

test('with the feature off, a workflow with a secret is blocked', async () => {
  const { sbx, prd } = env;
  sbx.add(wf(true, '$.secrets.sbx-1111', 'new body', 'SBX-WF'));
  prd.add(wf(true, '$.secrets.prd-2222', 'old body', 'PRD-WF'));
  await plan('CHG23', ['WORKFLOW::Acme Notify'], {});
  const p = json('runs/CHG23/plan.json');
  assert.ok(p.blockers.length, 'blocked');
});

test('a transform in use is not deleted; one not in use is deleted and comes back on rollback', async () => {
  const { prd } = env;
  prd.add(item('TRANSFORM', 'Acme Unused', { type: 'lower' }));
  const del = (keys: string[]) => (b: any) => withPseudoItems(b, [], keys);
  const pol = { extras: { features: { deletes: true } } };
  // Email Lower is used by nothing in the fake, Employees profile uses no transform by name; make one that is used.
  prd.add(item('TRANSFORM', 'Acme Used', { type: 'lower' }));
  prd.objects['IDENTITY_PROFILE::Employees'].object!.identityAttributeConfig.attributeTransforms.push({ identityAttributeName: 'email', transformDefinition: { type: 'reference', attributes: { id: 'Acme Used' } } });
  await plan('CHG24', ['TRANSFORM::Email Lower'], pol, del(['TRANSFORM::Acme Used']));
  assert.ok(json('runs/CHG24/plan.json').blockers.some((b: string) => /Acme Used/.test(b)));

  assert.equal(await plan('CHG25', ['TRANSFORM::Email Lower'], pol, del(['TRANSFORM::Acme Unused'])), 0);
  const p = json('runs/CHG25/plan.json');
  assert.deepEqual(p.coverage.deletes.map((d: any) => d.key), ['TRANSFORM::Acme Unused']);
  assert.equal(await cli('approve', '--run', 'runs/CHG25', '--approver', 'test-approver'), 0);
  assert.equal(await apply('CHG25'), 0);
  assert.ok(!('TRANSFORM::Acme Unused' in prd.objects));
  assert.equal(await cli('rollback', '--run', 'runs/CHG25', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.ok('TRANSFORM::Acme Unused' in prd.objects);
  const rb = json('runs/CHG25/rollback.json');
  assert.ok(!JSON.stringify(rb.manualCleanup ?? []).includes('DELETE::'), 'a restored delete is not listed for deleting by hand');
});

test('deletes of other types are refused with the reason', async () => {
  await plan('CHG26', ['TRANSFORM::Email Lower'], { extras: { features: { deletes: true } } }, (b) => withPseudoItems(b, [], ['SOURCE::AD']));
  const p = json('runs/CHG26/plan.json');
  assert.ok(p.blockers.some((b: string) => /SOURCE::AD/.test(b)), p.blockers.join(' | '));
});

test('values per tenant fill the target value; a missing value blocks', async () => {
  const { sbx, prd } = env;
  sbx.objects['SOURCE::HR'].object!.connectorAttributes.host = 'hr-sb.acme.example';
  const tv = (vals: Record<string, string>) => ({ extras: { features: { tenant_values: true }, tenant_values: [{ name: 'HR_HOST', types: ['SOURCE'], path: '$.connectorAttributes.host', values: vals }] } });
  assert.equal(await plan('CHG27', ['SOURCE::HR'], tv({ Sandbox: 'hr-sb.acme.example', acme: 'hr.acme.example' })), 0);
  assert.equal(await approve('CHG27'), 0);
  assert.equal(await apply('CHG27'), 0);
  assert.equal(prd.objects['SOURCE::HR'].object!.connectorAttributes.host, 'hr.acme.example');
  await plan('CHG28', ['SOURCE::HR'], tv({ Sandbox: 'hr-sb.acme.example' }));
  assert.ok(json('runs/CHG28/plan.json').blockers.some((b: string) => /HR_HOST/.test(b)));
});

test('event trigger subscriptions are updated with partial updates and never get a secret', async () => {
  const { sbx, prd } = env;
  const sub = (desc: string, pw: string, id: string) => item('TRIGGER_SUBSCRIPTION', 'Acme Hook', {
    name: 'Acme Hook', triggerId: 'idn:identity-created', type: 'HTTP', description: desc, enabled: true,
    httpConfig: { url: 'https://hooks.acme.example/x', httpAuthenticationType: 'BASIC_AUTH', basicAuthConfig: { userName: 'svc', password: pw } },
  }, id);
  sbx.add(sub('new', 'sbx-pw', 'SBX-T'));
  prd.add(sub('old', 'prd-pw', 'PRD-T'));
  assert.equal(await plan('CHG29', ['TRIGGER_SUBSCRIPTION::Acme Hook'], { extras: { features: { trigger_subscriptions: true } } }), 0);
  assert.equal(await approve('CHG29'), 0);
  assert.equal(await apply('CHG29'), 0);
  const o = prd.objects['TRIGGER_SUBSCRIPTION::Acme Hook'].object!;
  assert.equal(o.description, 'new');
  assert.equal(o.httpConfig.basicAuthConfig.password, 'prd-pw');
  const mine = prd.writes.filter((w) => w.key === 'TRIGGER_SUBSCRIPTION::Acme Hook');
  assert.ok(mine.length && mine.every((w) => w.op === 'patch'));
  assert.ok(!JSON.stringify(mine).includes('sbx-pw') && !JSON.stringify(mine).includes('****'));
});

test('a filter that a deployment gave a subscription is gone after the rollback', async () => {
  const { sbx, prd } = env;
  const sub = (filter: string | null, id: string) => item('TRIGGER_SUBSCRIPTION', 'Acme Hook', { name: 'Acme Hook', triggerId: 'idn:identity-created', type: 'HTTP', enabled: false, httpConfig: { url: 'https://hooks.acme.example/x', httpAuthenticationType: 'NO_AUTH' }, ...(filter ? { filter } : {}) }, id);
  sbx.add(sub('$[?($.identity.name == "x")]', 'SBX-T'));
  prd.add(sub(null, 'PRD-T'));
  assert.equal(await plan('CHG29F', ['TRIGGER_SUBSCRIPTION::Acme Hook'], { extras: { features: { trigger_subscriptions: true } } }), 0);
  assert.equal(await approve('CHG29F'), 0);
  assert.equal(await apply('CHG29F'), 0);
  assert.ok(prd.objects['TRIGGER_SUBSCRIPTION::Acme Hook'].object!.filter);
  assert.equal(await cli('rollback', '--run', 'runs/CHG29F', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.ok(!prd.objects['TRIGGER_SUBSCRIPTION::Acme Hook'].object!.filter);
});

test('network settings: refused when this address would be cut off, and need the address confirmed', async () => {
  const { sbx, prd } = env;
  sbx.ext.singletons['network-config'] = { range: ['10.0.0.0/8'], geolocation: [], whitelisted: true };
  const pol = (addr: string) => ({ extras: { features: { org_settings: true, org_network: true }, network_address: addr } });
  await plan('CHG30', ['ORG_CONFIG::Network'], pol('192.0.2.10'));
  assert.ok(json('runs/CHG30/plan.json').blockers.some((b: string) => /192\.0\.2\.10/.test(b)));
  assert.equal(await plan('CHG31', ['ORG_CONFIG::Network'], pol('10.1.2.3')), 0);
  const p = json('runs/CHG31/plan.json');
  assert.equal(p.coverage.network.address, '10.1.2.3');
  assert.equal(p.risk.level, 'high');
  assert.equal(await approve('CHG31'), 0);
  assert.notEqual(await apply('CHG31'), 0, 'refused without the confirmation');
  setDeployInputs('CHG31', { confirmAddress: true });
  assert.equal(await apply('CHG31'), 0);
  assert.deepEqual(prd.ext.singletons['network-config'].range, ['10.0.0.0/8']);

  // Without a list of its own the source would open the target to everybody.
  sbx.ext.singletons['network-config'] = { range: null, geolocation: [], whitelisted: true };
  await plan('CHG32', ['ORG_CONFIG::Network'], pol('10.1.2.3'));
  assert.ok(json('runs/CHG32/plan.json').blockers.some((b: string) => /open the tenant to every address/.test(b)));
});

test('Git export: secrets blanked, sandbox values refused, default branch refused, new branch pushed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'iscdm-git-'));
  const bare = join(root, 'remote.git');
  const work = join(root, 'work');
  const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(work);
  g(root, 'init', '--bare', '-b', 'main', bare);
  g(work, 'init', '-b', 'main');
  g(work, 'config', 'user.email', 'test-author@acme.example');
  g(work, 'config', 'user.name', 'test-author');
  writeFileSync(join(work, 'README.md'), 'config\n');
  g(work, 'add', '.'); g(work, 'commit', '-m', 'start'); g(work, 'remote', 'add', 'origin', bare); g(work, 'push', '-u', 'origin', 'main');
  const src = item('SOURCE', 'Acme LDAP', { connectorAttributes: { host: 'ldap-sb.acme.example', password: 'plain-secret', encrypted: 'password' }, modified: '2026-01-01' });
  const values = [{ name: 'LDAP_HOST', types: ['SOURCE'], path: '$.connectorAttributes.host', values: { Sandbox: 'ldap-sb.acme.example', acme: 'ldap.acme.example' } }];
  const pv = stageExport([src], values, join(root, 'staging'), work);
  const file = readFileSync(join(pv.staged, pv.files[0].path), 'utf8');
  assert.ok(file.includes('%%LDAP_HOST%%') && !file.includes('plain-secret') && !file.includes('"modified"'));
  await assert.rejects(saveExport(pv, { push: true, branch: 'main', pullRequest: false, confirmRemote: bare, message: 'x' }), /default branch/);
  await assert.rejects(saveExport(pv, { push: true, branch: 'export/acme', pullRequest: false, confirmRemote: 'https://elsewhere.example/x.git', message: 'x' }), /Confirm the remote/);
  const bad = stageExport([src], [], join(root, 'staging2'), work);
  const leftover = stageExport([item('SOURCE', 'Acme LDAP', { connectorAttributes: { host: 'ldap-sb.acme.example' } })], [{ ...values[0], path: '$.nowhere' }], join(root, 'staging3'), work);
  assert.ok(bad.findings.some((f) => f.kind === 'secret'));
  await assert.rejects(saveExport(leftover, { push: false, branch: '', pullRequest: false, confirmRemote: '', message: 'x' }), /still holds? a value of the tenant (it comes|they come) from:\n- [^\n]+\.json: \S+ \([A-Z_]+/);
  const r = await saveExport(pv, { push: true, branch: 'export/acme', pullRequest: false, confirmRemote: bare, message: 'Export' });
  assert.equal(r.pushed, true);
  assert.equal(g(bare, 'branch', '--list', 'export/acme').replace('*', '').trim(), 'export/acme');
  assert.equal(g(bare, 'log', '-1', '--format=%s', 'main'), 'start', 'main untouched');
  assert.ok(existsSync(join(work, pv.files[0].path)));
});

test('with the feature off, a subscription with a secret is blocked and one without goes through the import', async () => {
  const { sbx, prd } = env;
  const sub = (name: string, auth: string, id: string) => item('TRIGGER_SUBSCRIPTION', name, {
    name, triggerId: 'idn:identity-created', type: 'HTTP', description: id, enabled: true,
    httpConfig: { url: 'https://hooks.acme.example/x', httpAuthenticationType: auth, ...(auth === 'BASIC_AUTH' ? { basicAuthConfig: { userName: 'svc', password: 'pw' } } : {}) },
  }, id);
  sbx.add(sub('Acme Hook', 'BASIC_AUTH', 'SBX-T1'));
  prd.add(sub('Acme Hook', 'BASIC_AUTH', 'PRD-T1'));
  sbx.add(sub('Acme Plain', 'NO_AUTH', 'SBX-T2'));
  prd.add(sub('Acme Plain', 'NO_AUTH', 'PRD-T2'));
  await plan('CHG32', ['TRIGGER_SUBSCRIPTION::Acme Hook'], {});
  assert.ok(json('runs/CHG32/plan.json').blockers.some((b: string) => /Acme Hook/.test(b)));
  await plan('CHG33', ['TRIGGER_SUBSCRIPTION::Acme Plain'], {});
  const p = json('runs/CHG33/plan.json');
  assert.ok(!p.blockers.some((b: string) => /Acme Plain/.test(b)), p.blockers.join(' | '));
  assert.equal(p.coverage.routes['TRIGGER_SUBSCRIPTION::Acme Plain'], 'import');
});

test('a deployment that only deletes plans, approves and deletes', async () => {
  const { prd } = env;
  prd.add(item('TRANSFORM', 'Acme Only Delete', { type: 'lower' }));
  const pol = { extras: { features: { deletes: true } } };
  assert.equal(await plan('CHG27', ['TRANSFORM::Email Lower'], pol, (b: any) => withPseudoItems({ ...b, objects: [] }, [], ['TRANSFORM::Acme Only Delete'])), 0);
  const p = json('runs/CHG27/plan.json');
  assert.deepEqual(p.adds, ['DELETE::TRANSFORM::Acme Only Delete']);
  assert.equal((p.blockers ?? []).length, 0);
  // With no approval asked for, a delete still needs somebody who types the names.
  writeFileSync('none.json', JSON.stringify({ ...pol, min_approvals: 0 }));
  assert.notEqual(await cli('apply', '--run', 'runs/CHG27', '--actor', 'test-deployer', '--policy', 'none.json'), 0);
  assert.ok('TRANSFORM::Acme Only Delete' in prd.objects);
  assert.equal(await cli('approve', '--run', 'runs/CHG27', '--approver', 'test-approver'), 0);
  assert.equal(await apply('CHG27'), 0);
  assert.ok(!('TRANSFORM::Acme Only Delete' in prd.objects));
  assert.equal(await cli('verify', '--run', 'runs/CHG27', '--actor', 'test-deployer'), 0);
  assert.deepEqual(json('runs/CHG27/verify.json').configCheck.otherChanges, [], 'what it deleted is not somebody else\'s change');
});

test('password instructions are read page by page, deployed, and removed again on rollback', async () => {
  const { sbx, prd } = env;
  const name = 'change-password:enter-password (en)';
  sbx.add(item('PASSWORD_INSTRUCTION', name, { pageId: 'change-password:enter-password', locale: 'en', pageContent: 'Use 12 or more characters.' }, 'SBX-P'));
  const pol = { extras: { features: { password_instructions: true } } };
  assert.equal(await plan('CHG40', [`PASSWORD_INSTRUCTION::${name}`], pol), 0);
  assert.equal(await approve('CHG40'), 0);
  assert.equal(await apply('CHG40'), 0);
  assert.equal(prd.objects[`PASSWORD_INSTRUCTION::${name}`].object!.pageContent, 'Use 12 or more characters.');
  assert.equal(await cli('rollback', '--run', 'runs/CHG40', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.equal(prd.objects[`PASSWORD_INSTRUCTION::${name}`], undefined);
});

test('a rollback deletes an added service desk integration before the source it manages', async () => {
  const { DELETE_ORDER } = await import('../src/cleanup');
  assert.ok(DELETE_ORDER.indexOf('SERVICE_DESK_INTEGRATION') >= 0);
  assert.ok(DELETE_ORDER.indexOf('SERVICE_DESK_INTEGRATION') < DELETE_ORDER.indexOf('SOURCE'));
  // SailPoint refuses to delete an access profile that a lifecycle state or a role still has.
  for (const user of ['LIFECYCLE_STATE', 'ROLE']) assert.ok(DELETE_ORDER.indexOf(user) < DELETE_ORDER.indexOf('ACCESS_PROFILE'));
});

const SBX_WF = '1a2b3c4d-0000-4000-8000-00000000a001';
const interactive = () => item('WORKFLOW', 'Acme Contractors', {
  name: 'Acme Contractors', enabled: true,
  trigger: { type: 'EVENT', attributes: { id: 'idn:interactive-process-launched', 'filter.$': `$[?(@.workflowId == '${SBX_WF}')]` } },
  definition: { start: 'Show Form', steps: { 'Show Form': { actionId: 'sp:interactive-form', attributes: { formDefinitionId: 'SBX-FORM-1' } }, End: { type: 'success' } } },
}, SBX_WF);
const contractorForm = (id: string) => item('FORM_DEFINITION', 'Acme Contractor Form', { name: 'Acme Contractor Form', formElements: [] }, id);
const wfPolicy = { extras: { features: { workflow_route: true, workflow_launchers: true, deletes: false } } };

test('a workflow that shows a form the target lacks is blocked at plan time', async () => {
  env.sbx.add(interactive());
  env.sbx.add(contractorForm('SBX-FORM-1'));
  await plan('CHG60', ['WORKFLOW::Acme Contractors'], wfPolicy);
  const p = json('runs/CHG60/plan.json');
  assert.ok(p.blockers.some((b: string) => /shows the form "Acme Contractor Form", which isn't in/.test(b)), JSON.stringify(p.blockers));
});

test('a new interactive workflow with its form: ids mapped, launcher created, and all removed by rollback', async () => {
  const { sbx, prd } = env;
  sbx.add(interactive());
  sbx.add(contractorForm('SBX-FORM-1'));
  assert.equal(await plan('CHG61', ['FORM_DEFINITION::Acme Contractor Form', 'WORKFLOW::Acme Contractors'], wfPolicy), 0);
  assert.equal(await approve('CHG61'), 0);
  const applied = await apply('CHG61');
  assert.equal(applied, 0, readFileSync('runs/CHG61/audit.jsonl', 'utf8').slice(-1500));
  const formId = String(prd.objects['FORM_DEFINITION::Acme Contractor Form'].self!.id);
  const wf = prd.objects['WORKFLOW::Acme Contractors'];
  const wfId = String(wf.self!.id);
  assert.equal(wf.object!.definition.steps['Show Form'].attributes.formDefinitionId, formId);
  assert.equal(wf.object!.trigger.attributes['filter.$'], `$[?(@.workflowId == '${wfId}')]`);
  assert.equal(wf.object!.enabled, true);
  assert.equal(prd.ext.launchers.length, 1);
  assert.equal(prd.ext.launchers[0].disabled, true);
  assert.equal(await cli('rollback', '--run', 'runs/CHG61', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.equal(prd.ext.launchers.length, 0);
  assert.equal(prd.objects['WORKFLOW::Acme Contractors'], undefined);
  assert.equal(prd.objects['FORM_DEFINITION::Acme Contractor Form'], undefined);
  assert.ok(prd.deleted.indexOf('LAUNCHER::Acme Contractors') < prd.deleted.indexOf('WORKFLOW::Acme Contractors'));
});

test('a changed interactive workflow is put back by a pipeline that has no sandbox: its form is the target\'s own', async () => {
  const { sbx, prd } = env;
  sbx.add(contractorForm('SBX-FORM-1')); prd.add(contractorForm('PRD-FORM-1'));
  const w = interactive(); w.object!.description = 'new'; sbx.add(w);
  const theirs = interactive(); theirs.self!.id = 'PRD-WF-9'; theirs.object!.description = 'old';
  theirs.object!.trigger.attributes['filter.$'] = "$[?(@.workflowId == 'PRD-WF-9')]";
  theirs.object!.definition.steps['Show Form'].attributes.formDefinitionId = 'PRD-FORM-1'; prd.add(theirs);
  assert.equal(await plan('CHG63', ['WORKFLOW::Acme Contractors'], wfPolicy), 0);
  assert.equal(await approve('CHG63'), 0);
  assert.equal(await apply('CHG63'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Contractors'].object!.description, 'new');
  const had = process.env.ISC_SRC_TENANT; delete process.env.ISC_SRC_TENANT;
  try { assert.equal(await cli('rollback', '--run', 'runs/CHG63', '--actor', 'test-deployer', '--reason', 'test'), 0); } finally { process.env.ISC_SRC_TENANT = had; }
  const back = prd.objects['WORKFLOW::Acme Contractors'].object!;
  assert.deepEqual([back.description, back.definition.steps['Show Form'].attributes.formDefinitionId], ['old', 'PRD-FORM-1']);
});

test('a new workflow whose later step fails is deleted again with its launcher', async () => {
  const { sbx, prd } = env;
  sbx.add(interactive());
  sbx.add(contractorForm('SBX-FORM-1'));
  prd.add(contractorForm('PRD-FORM-1'));
  assert.equal(await plan('CHG62', ['WORKFLOW::Acme Contractors'], wfPolicy), 0);
  assert.equal(await approve('CHG62'), 0);
  // The form disappears from the target after planning: switching the workflow on is refused.
  delete prd.objects['FORM_DEFINITION::Acme Contractor Form'];
  prd.add(contractorForm('PRD-FORM-OTHER'));
  prd.objects['FORM_DEFINITION::Acme Contractor Form'].object!.name = 'Acme Contractor Form';
  // Simulate a refusal after the launcher exists: the target refuses switching on (a form id it doesn't know).
  prd.ext.refuseSwitchOn = true;
  assert.notEqual(await apply('CHG62'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Contractors'], undefined);
  assert.equal(prd.ext.launchers.length, 0);
  const audit = readFileSync('runs/CHG62/audit.jsonl', 'utf8');
  assert.match(audit, /deleted again, so nothing of it is left/);
});

test('a field SailPoint keeps though it is emptied: emptied in another way, else the rollback and the deploy say so', async () => {
  const { sbx, prd } = env;
  const role = (description: string | null, id: string) => item('ROLE', 'Acme Reader', { name: 'Acme Reader', description, accessProfiles: [] }, id);
  const pol = { checks: { verify_wait_seconds: 0, config_check_after_deploy: false } };
  const go = async (t: string) => { assert.equal(await plan(t, ['ROLE::Acme Reader'], pol), 0); assert.equal(await approve(t), 0); assert.equal(await apply(t), 0, readFileSync(`runs/${t}/audit.jsonl`, 'utf8').slice(-600)); };
  const back = (t: string) => cli('rollback', '--run', `runs/${t}`, '--actor', 'test-deployer', '--reason', 'test');
  sbx.add(role('new text', 'S-R')); prd.add(role(null, 'P-R'));
  await go('CHG66');
  prd.keepsFilled = 'null';
  assert.equal(await back('CHG66'), 0);
  assert.ok(!prd.objects['ROLE::Acme Reader'].object!.description, 'emptied with an empty text');

  prd.keepsFilled = false;
  await go('CHG67');
  prd.keepsFilled = 'always';
  await back('CHG67');
  const r = json('runs/CHG67/rollback.json');
  assert.deepEqual([r.restored, r.notPutBack.map((n: any) => [n.key, n.fields])], [[], [['ROLE::Acme Reader', ['description']]]]);

  // The other way round: a deployment that empties the field and can't is not verified.
  sbx.add(role(null, 'S-R'));
  await go('CHG68');
  await cli('verify', '--run', 'runs/CHG68', '--actor', 'test-deployer');
  const v = json('runs/CHG68/verify.json');
  assert.deepEqual([v.passed, v.configCheck.mismatched], [false, { 'ROLE::Acme Reader': ['description'] }]);
});

test('a change SailPoint refuses without a reason: the rest is written, and the refused field and its value are named', async () => {
  const { sbx, prd } = env;
  const role = (o: object, id: string) => item('ROLE', 'Acme Reader', { name: 'Acme Reader', accessProfiles: [], ...o }, id);
  sbx.add(role({ description: 'new text', requestable: true }, 'S-R')); prd.add(role({ description: 'old text', requestable: false }, 'P-R'));
  assert.equal(await plan('CHG69', ['ROLE::Acme Reader'], { checks: { verify_wait_seconds: 0 } }), 0);
  assert.equal(await approve('CHG69'), 0);
  prd.refusedFields.add('requestable');
  assert.notEqual(await apply('CHG69'), 0);
  assert.equal(json('runs/CHG69/deploy.json').deploy.status, 'PARTIAL', 'one object written in part is a deploy that stopped part-way');
  assert.match(readFileSync('runs/CHG69/audit.jsonl', 'utf8'), /SailPoint refused this field of Acme Reader: requestable = true\. The others were written/);
  assert.equal(prd.objects['ROLE::Acme Reader'].object!.description, 'new text');
  assert.equal(await cli('rollback', '--run', 'runs/CHG69', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.equal(prd.objects['ROLE::Acme Reader'].object!.description, 'old text');
});

test('a new workflow started from outside is created switched off, and says what a person does next', async () => {
  const { sbx, prd } = env;
  const ext = (extra: object, id: string) => item('WORKFLOW', 'Acme Inbound', { name: 'Acme Inbound', enabled: true, trigger: { type: 'EXTERNAL', attributes: { id: 'idn:external-http' } }, definition: { start: 'End', steps: { End: { type: 'success' } } }, ...extra }, id);
  const pol = { checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, ...wfPolicy };
  sbx.add(ext({}, 'SBX-EXT'));
  assert.equal(await plan('CHG64', ['WORKFLOW::Acme Inbound'], pol), 0);
  const p = json('runs/CHG64/plan.json');
  assert.ok(!JSON.stringify(p).includes('will be switched on by the deploy'), 'it stays off, so nothing says it goes on');
  assert.match(readFileSync('runs/CHG64/plan.md', 'utf8'), /Acme Inbound: new, created switched off and left off until/);
  assert.ok(p.cautions.some((c: any) => /creates it switched off\. After the deployment, open the workflow, create the credentials/.test(c.text)));
  assert.equal(await approve('CHG64'), 0);
  assert.equal(await apply('CHG64'), 0);
  assert.equal(prd.objects['WORKFLOW::Acme Inbound'].object!.enabled, false);
  assert.match(readFileSync('runs/CHG64/audit.jsonl', 'utf8'), /needs credentials, generated in SailPoint, first/);
  assert.equal(await cli('verify', '--run', 'runs/CHG64', '--actor', 'test-deployer'), 0, 'left off on purpose is no mismatch');

  // It is there without credentials and changes in the sandbox: updated, and still left off.
  sbx.add(ext({ description: 'new' }, 'SBX-EXT'));
  assert.equal(await plan('CHG65', ['WORKFLOW::Acme Inbound'], pol), 0);
  assert.equal(await approve('CHG65'), 0);
  assert.equal(await apply('CHG65'), 0);
  assert.deepEqual([prd.objects['WORKFLOW::Acme Inbound'].object!.description, prd.objects['WORKFLOW::Acme Inbound'].object!.enabled], ['new', false]);
  assert.equal(await cli('verify', '--run', 'runs/CHG65', '--actor', 'test-deployer'), 0);
});

test('a rollback deletes a source that its own create profile names, and then the group that manages it', async () => {
  const { deleteAdded, useSourceRetrySeconds } = await import('../src/cleanup');
  const { IscClient } = await import('../src/client');
  const { prd } = env, policies = () => (prd.objects['SOURCE::Acme Self']?.object as any)?.provisioningPolicies;
  prd.add(item('GOVERNANCE_GROUP', 'Acme Team', { name: 'Acme Team' }));
  const id = prd.objects['GOVERNANCE_GROUP::Acme Team'].self!.id, own = { name: 'Account', usageType: 'CREATE', fields: [{ name: 'login', transform: { type: 'accountAttribute', attributes: { sourceName: 'Acme Self', attributeName: 'login' } } }] };
  prd.add(item('SOURCE', 'Acme Self', { name: 'Acme Self', managementWorkgroup: { type: 'GOVERNANCE_GROUP', id, name: 'Acme Team' }, provisioningPolicies: [own, { name: 'Other', usageType: 'UPDATE', fields: [] }] }));
  prd.realUse = true; useSourceRetrySeconds(0);
  try {
    // Something else uses it too: refused, and its create profile is back.
    prd.sourceBusy = 0; const client = IscClient.fromEnv('ISC_DST'), call = client.call.bind(client); let n = 0;
    (client as any).call = (what: string, ...a: any[]) => { if (what === 'Delete SOURCE::Acme Self' && ++n === 2) return Promise.reject(new Error('in use by [identityProfiles]')); return (call as any)(what, ...a); };
    const no = await deleteAdded(client, ['SOURCE::Acme Self']);
    assert.deepEqual([no.deleted, no.failed.length, policies().map((p: any) => p.usageType).sort()], [[], 1, ['CREATE', 'UPDATE']]);
    const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['GOVERNANCE_GROUP::Acme Team', 'SOURCE::Acme Self']);
    assert.deepEqual([r.deleted, r.failed], [['SOURCE::Acme Self', 'GOVERNANCE_GROUP::Acme Team'], []]);
  } finally { useSourceRetrySeconds(10); prd.realUse = false; }
});

test('rollback deletes a lifecycle state named only by its profile, and waits out a busy identity profile and its source', async () => {
  const { deleteAdded, useSourceRetrySeconds } = await import('../src/cleanup');
  const { IscClient } = await import('../src/client');
  const { prd } = env;
  prd.add(item('SOURCE', 'Acme Held', { name: 'Acme Held' }, 'SRC-HELD'));
  prd.add(item('IDENTITY_PROFILE', 'Acme Held Profile', { name: 'Acme Held Profile', authoritativeSource: { type: 'SOURCE', id: 'SRC-HELD', name: 'Acme Held' } }, 'IP-HELD'));
  prd.add(item('LIFECYCLE_STATE', 'Acme Held State', { name: 'Acme Held State', technicalName: 'acmeheld', identityProfileRef: { type: 'IDENTITY_PROFILE', name: 'Acme Held Profile' } }, 'LS-HELD'));
  prd.sourceBusy = 2;
  prd.profileBusy = 2;
  useSourceRetrySeconds(0);
  const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['SOURCE::Acme Held', 'IDENTITY_PROFILE::Acme Held Profile', 'LIFECYCLE_STATE::Acme Held State']);
  useSourceRetrySeconds(10);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.deleted, ['LIFECYCLE_STATE::Acme Held State', 'IDENTITY_PROFILE::Acme Held Profile', 'SOURCE::Acme Held']);
  assert.equal(prd.objects['SOURCE::Acme Held'], undefined);
  // A source refused for another reason is not tried again.
  prd.add(item('SOURCE', 'Acme Busy', { name: 'Acme Busy' }, 'SRC-BUSY'));
  prd.sourceBusy = 1;
  const r2 = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['SOURCE::Acme Busy']);
  assert.equal(r2.failed.length, 1);
  prd.sourceBusy = 0;
  delete prd.objects['SOURCE::Acme Busy'];
});

test('deleting an added workflow first deletes launchers that start it, even ones nothing recorded', async () => {
  const { deleteAdded } = await import('../src/cleanup');
  const { IscClient } = await import('../src/client');
  const { prd } = env;
  prd.add(item('WORKFLOW', 'Acme Leftover', { name: 'Acme Leftover', enabled: false, definition: { start: 'End', steps: { End: { type: 'success' } } } }, 'WF-LEFT'));
  prd.ext.launchers.push({ id: 'L-1', name: 'Acme Leftover', type: 'INTERACTIVE_PROCESS', disabled: true, reference: { type: 'WORKFLOW', id: 'WF-LEFT' } });
  prd.ext.launchers.push({ id: 'L-2', name: 'Acme Other', type: 'INTERACTIVE_PROCESS', disabled: true, reference: { type: 'WORKFLOW', id: 'WF-OTHER' } });
  const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['WORKFLOW::Acme Leftover']);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.deleted, ['LAUNCHER::Acme Leftover', 'WORKFLOW::Acme Leftover']);
  assert.deepEqual(prd.ext.launchers.map((l: any) => l.id), ['L-2']);
  assert.equal(prd.objects['WORKFLOW::Acme Leftover'], undefined);
});

test('an attribute sync with no attributes is not listed as a change (SailPoint refuses to save one)', async () => {
  const { readExtras } = await import('../src/extratypes');
  const { IscClient } = await import('../src/client');
  const { sbx } = env;
  sbx.ext.attrSync['SRC-1'] = { attributes: [] };
  sbx.ext.attrSync['SRC-2'] = { attributes: [{ name: 'email', enabled: true }] };
  const read = await readExtras(IscClient.fromEnv('ISC_SRC'), ['SOURCE_ATTR_SYNC'], new Map([['Acme Empty', 'SRC-1'], ['Acme Mail', 'SRC-2']]));
  assert.deepEqual(read.map((o) => o.self!.name), ['Acme Mail']);
});

test('a source setting counts as deleted when its source is gone, and is left while the source stays', async () => {
  const { deleteAdded } = await import('../src/cleanup');
  const { IscClient } = await import('../src/client');
  assert.ok(env.prd.objects['SOURCE::HR']);
  const r = await deleteAdded(IscClient.fromEnv('ISC_DST'), ['SOURCE_ATTR_SYNC::Acme Gone', 'SOURCE_ATTR_SYNC::HR', 'SOURCE_NCD::HR']);
  assert.deepEqual(r.deleted, ['SOURCE_ATTR_SYNC::Acme Gone', 'SOURCE_NCD::HR']);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].reason, /no call that removes this setting/);
});

test('a very short sandbox value is only reported where a field of its own types equals it', async () => {
  const { leftoverValues } = await import('../src/tenantvalues');
  const v = [{ name: 'ACME_DELIM', types: ['SOURCE'], path: '$.connectorAttributes.delimiter', values: { Sandbox: ',', target: ';' } }] as any;
  assert.deepEqual(leftoverValues({ description: 'Read, then write' }, v, 'FORM_DEFINITION'), []);
  assert.deepEqual(leftoverValues({ description: 'Read, then write' }, v, 'SOURCE'), []);
  assert.deepEqual(leftoverValues({ connectorAttributes: { other: ',' } }, v, 'SOURCE').map((x) => x.path), ['connectorAttributes.other']);
  const host = [{ name: 'ACME_HOST', types: ['SOURCE'], path: '$.connectorAttributes.host', values: { Sandbox: 'sb.acme.example', target: 'qa.acme.example' } }] as any;
  assert.equal(leftoverValues({ description: 'calls sb.acme.example' }, host, 'WORKFLOW').length, 1);
});

test('aggregation bookmarks (delta tokens) are left out of Git files and of source updates', async () => {
  const { withoutVolatile } = await import('../src/gitfiles');
  const { diffPatch } = await import('../src/secrets');
  const src = { connectorAttributes: { userDeltaToken: 'sb-token', groupsDeltaToken: 'sb-g', directoryRolesDeltaToken: 'sb-r', pageSize: 100 } };
  assert.deepEqual(withoutVolatile(src), { connectorAttributes: { pageSize: 100 } });
  const tgt = { connectorAttributes: { userDeltaToken: 'qa-token', groupsDeltaToken: 'qa-g', directoryRolesDeltaToken: 'qa-r', pageSize: 50 } };
  const plan = diffPatch(src, tgt, { names: new Set() } as any);
  assert.deepEqual(plan.ops.map((op: any) => op.path), ['/connectorAttributes/pageSize']);
});
