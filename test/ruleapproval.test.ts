/** Connector rules that SailPoint holds for an approval of its own. */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { compareForDeploy } from '../src/drift';
import { forgetCalls, sharedDir } from '../src/ratelimit';
import { changedSinceDeploy, checkRequestsWaiting, configCheck, rollbackOf } from '../src/pipeline';
import { status } from '../src/report';
import { RuleState } from '../src/ruleapproval';
import { Run } from '../src/run';
import { IscClient } from '../src/client';
import { checkRunRules, ruleRefused, writeRule } from '../src/ruleapproval';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => {
  env = await setup();
  env.prd.ext.holdRules = true;
  mkdirSync('config/connector-rule', { recursive: true });
  writeFileSync('config/connector-rule/acme.json', JSON.stringify({ type: 'CONNECTOR_RULE', name: 'Acme Rule', object: { name: 'Acme Rule', type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } }));
  writeFileSync('changed.txt', 'config/connector-rule/acme.json');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true } }, checks: { verify_wait_seconds: 0 } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
});
afterEach(async () => { await env.stop(); });

/** The allowances are free again. */
const later = () => { const dir = sharedDir(); if (dir) rmSync(join(dir, 'rate-limits.json'), { force: true }); forgetCalls(); };
const ship = async (id: string) => {
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', `runs/${id}`, '--approver', 'test-approver'), 0);
  assert.equal(await cli('apply', '--run', `runs/${id}`, '--actor', 'test-deployer'), 0);
  assert.equal(await cli('verify', '--run', `runs/${id}`, '--actor', 'test-deployer'), 0);
  return new Run(`runs/${id}`);
};
const kept = (run: Run) => run.load<RuleState[]>('rule-approvals.json')[0];

test('a new rule waits for approval in SailPoint: not called deployed until it is live', async () => {
  const run = await ship('R1');
  assert.equal(kept(run).state, 'waiting');
  assert.deepEqual(status(run), ['Deployed, connector rule waits for approval in SailPoint', 'warn']);
  const target = IscClient.fromEnv('ISC_DST');
  const [id, draft] = [...env.prd.ext.ruleDrafts.entries()][0];
  env.prd.ext.ruleDrafts.clear();
  env.prd.add(item('CONNECTOR_RULE', 'Acme Rule', draft.body, id));
  await checkRunRules(run, target, 'test');
  assert.equal(kept(run).state, 'live');
  assert.equal(status(run)[0], 'Deployed and verified');
});

test('a rule whose request still waits is refused by SailPoint: the app says what is waiting and where', async () => {
  const target = IscClient.fromEnv('ISC_DST');
  env.prd.ext.ruleDrafts.set('r-1', { status: 'PENDING_APPROVAL', body: {} });
  await assert.rejects(writeRule(target, 'Acme Rule', 'r-1', { name: 'Acme Rule' }), /Acme Rule already has a change waiting for approval in .*Connector Rules/);
});

test('a rule whose earlier request is still open: the next plan says so before anybody approves it', async () => {
  await ship('R1b');
  later();
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/R1c', '--ticket', 'R1c', '--author', 'test-author'), 0);
  const waits = (id: string) => (new Run(`runs/${id}`).load<{ cautions?: { id: string; text: string }[] }>('plan.json').cautions ?? []).filter((c) => c.id.startsWith('rule-waiting:'));
  assert.equal(waits('R1b').length, 0);
  assert.match(waits('R1c')[0]?.text ?? '', /Acme Rule already has a change that waits for approval in .*Approve or reject that one first/);
});

test('a rule refused in SailPoint is said, with who and why', async () => {
  const run = await ship('R2');
  const d = [...env.prd.ext.ruleDrafts.values()][0];
  Object.assign(d, { status: 'APPROVAL_REJECTED', by: 'Acme Admin', comment: 'Not this one' });
  await checkRunRules(run, IscClient.fromEnv('ISC_DST'), 'test');
  assert.deepEqual([kept(run).state, kept(run).by, kept(run).comment], ['refused', 'Acme Admin', 'Not this one']);
  assert.deepEqual(status(run), ['Deployed, but a connector rule is not live', 'bad']);
});

test('a rollback says when a rule still waits, since it would appear once approved', async () => {
  env.prd.ext.noCancel = true;
  const run = await ship('R3');
  assert.equal(await cli('rollback', '--run', 'runs/R3', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 1, 'something is left to do by hand');
  const r = rollbackOf(run)!;
  assert.deepEqual([r.deleted, r.deleteFailed, r.manualCleanup, r.requestsWaiting], [[], [], [], ['CONNECTOR_RULE::Acme Rule']]);
  // A record of an earlier version said it couldn't be deleted: read the same way.
  run.save('rollback.json', { ...r, requestsWaiting: undefined, manualCleanup: ['CONNECTOR_RULE::Acme Rule'], deleteFailed: [{ key: 'CONNECTOR_RULE::Acme Rule', reason: 'Its change still waits for approval in acme.' }] });
  assert.deepEqual([rollbackOf(run)!.requestsWaiting, rollbackOf(run)!.manualCleanup], [['CONNECTOR_RULE::Acme Rule'], []]);
  const target = IscClient.fromEnv('ISC_DST');
  assert.equal((await checkRequestsWaiting(run, target, 'test')).requestsWaiting!.length, 1, 'still waiting');
  const [id, draft] = [...env.prd.ext.ruleDrafts.entries()][0];
  Object.assign(draft, { status: 'APPROVAL_REJECTED' });
  assert.deepEqual((({ requestsWaiting, manualCleanup }) => [requestsWaiting, manualCleanup])(await checkRequestsWaiting(run, target, 'test')), [[], []], 'rejected: nothing is left');
  // Approved after all: it is in the tenant, so it is left to delete.
  run.save('rollback.json', { ...r });
  env.prd.ext.ruleDrafts.clear();
  env.prd.add(item('CONNECTOR_RULE', 'Acme Rule', draft.body, id));
  const after = await checkRequestsWaiting(run, target, 'test');
  assert.deepEqual([after.requestsWaiting, after.manualCleanup], [[], ['CONNECTOR_RULE::Acme Rule']]);
});

test('only the fields a file in Git holds count as a change to a password policy', () => {
  const r = compareForDeploy({ 'PASSWORD_POLICY::A': { name: 'A', minLength: 14 } }, { 'PASSWORD_POLICY::A': { name: 'A', minLength: 12, minUpper: 0, useDictionary: false } });
  assert.deepEqual(r.changed['PASSWORD_POLICY::A'].map((c) => c.path), ['minLength']);
  assert.deepEqual(r.stays['PASSWORD_POLICY::A'], ['minUpper', 'useDictionary']);
});

test('what a deployment leaves as the target has it is information: the plan can be approved', async () => {
  mkdirSync('config/password-policy', { recursive: true });
  writeFileSync('config/password-policy/acme.json', JSON.stringify({ type: 'PASSWORD_POLICY', name: 'Acme Policy', object: { name: 'Acme Policy', minLength: 14 } }));
  env.prd.add(item('PASSWORD_POLICY', 'Acme Policy', { name: 'Acme Policy', minLength: 12, minUpper: 0 }));
  writeFileSync('changed.txt', 'config/password-policy/acme.json');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, password_policies: true } }, checks: { verify_wait_seconds: 0 } }));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/K1', '--ticket', 'K1', '--author', 'test-author'), 0);
  const p = new Run('runs/K1').load<{ warnings: string[]; kept: string[] }>('plan.json');
  assert.deepEqual(p.warnings, []);
  assert.match(p.kept[0], /minUpper/);
  assert.equal(await cli('approve', '--run', 'runs/K1', '--approver', 'test-approver'), 0);
});

test('12 rules from Git: the plan says it waits; 10 are written, the deploy pauses and carries on with the last 2', async () => {
  env.prd.ext.holdRules = false;
  later();
  const files = Array.from({ length: 12 }, (_, i) => `config/connector-rule/r${i}.json`);
  files.forEach((f, i) => writeFileSync(f, JSON.stringify({ type: 'CONNECTOR_RULE', name: `Acme R${i}`, object: { name: `Acme R${i}`, type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } })));
  writeFileSync('changed.txt', files.join('\n'));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/L12', '--ticket', 'L12', '--author', 'test-author'), 0);
  const run = new Run('runs/L12');
  assert.match(run.load<{ kept: string[] }>('plan.json').kept.join(' '), /allows only 10 of these calls in 20 minutes .* needs 12\. .* about 20 minutes/);
  assert.equal(await cli('approve', '--run', 'runs/L12', '--approver', 'test-approver'), 0);
  const mine = () => Object.keys(env.prd.objects).filter((k) => k.startsWith('CONNECTOR_RULE::Acme R')).length;
  assert.notEqual(await cli('apply', '--run', 'runs/L12', '--actor', 'test-deployer'), 0);
  assert.equal(mine(), 10);
  assert.equal(status(run)[0], 'Deploy paused part-way');
  // 20 minutes later.
  later();
  assert.equal(await cli('apply', '--run', 'runs/L12', '--actor', 'test-deployer'), 0);
  assert.equal(mine(), 12);
  assert.equal(env.prd.writes.filter((w) => w.op === 'create' && w.key.startsWith('CONNECTOR_RULE::Acme R')).length, 12, 'none written twice');
});

test('12 connector rules: 10 are sent, the deploy pauses, and carries on though none of them is live yet', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `Acme Rule ${String(i).padStart(2, '0')}`);
  names.forEach((name, i) => writeFileSync(`config/connector-rule/r${i}.json`, JSON.stringify({ type: 'CONNECTOR_RULE', name, object: { name, type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return null;' } } })));
  writeFileSync('changed.txt', names.map((_, i) => `config/connector-rule/r${i}.json`).join('\n'));
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/R12', '--ticket', 'R12', '--author', 'test-author'), 0);
  assert.equal(await cli('approve', '--run', 'runs/R12', '--approver', 'test-approver'), 0);
  const go = () => cli('apply', '--run', 'runs/R12', '--actor', 'test-deployer');
  later();
  assert.notEqual(await go(), 0);
  assert.equal(env.prd.ext.ruleDrafts.size, 10);
  later();
  assert.equal(await go(), 0);
  assert.deepEqual([...env.prd.ext.ruleDrafts.values()].map((d: any) => d.body.name).sort(), names, 'each one once');
  assert.equal(await cli('verify', '--run', 'runs/R12', '--actor', 'test-deployer'), 0);
  assert.equal(status(new Run('runs/R12'))[0], 'Deployed, connector rule waits for approval in SailPoint');
});

test('the configuration check after a deploy does not fail for a rule SailPoint still holds, nor roll it back', async () => {
  env.prd.ext.holdRules = true;
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true } }, checks: { verify_wait_seconds: 0, config_check_after_deploy: true, on_verify_failure: 'rollback_delete' } }));
  env.prd.add(item('CONNECTOR_RULE', 'Acme Other', { name: 'Acme Other', type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'x' } }));
  const run = await ship('R20');
  const v = run.load<any>('verify.json');
  assert.equal(v.passed, true);
  assert.deepEqual([v.configCheck.missing, v.configCheck.waiting], [[], ['CONNECTOR_RULE::Acme Rule']]);
  assert.equal(run.has('rollback.json'), false);
});

const changeRule = async (id: string) => {
  const old = item('CONNECTOR_RULE', 'Acme Rule', { name: 'Acme Rule', type: 'ConnectorAfterCreate', sourceCode: { version: '1.0', script: 'return 1;' } }, '2c9180867a7c4f3b017a7c4f3b0188aa');
  env.prd.add(old);
  return ship(id);
};
const script = () => (env.prd.objects['CONNECTOR_RULE::Acme Rule'].object as any).sourceCode.script;

test('a changed rule SailPoint still holds: the rollback leaves the live one alone and says the request is open', async () => {
  env.prd.ext.noCancel = true;
  const run = await changeRule('R21');
  assert.equal(await cli('rollback', '--run', 'runs/R21', '--actor', 'test-deployer', '--reason', 'test'), 1);
  const r = rollbackOf(run)!;
  assert.deepEqual([r.restored, r.requestsWaiting, r.restoreWaiting], [[], ['CONNECTOR_RULE::Acme Rule'], undefined], 'nothing is called put back');
  assert.equal(script(), 'return 1;');
  // Approved after the rollback all the same: the change is live, and that is said.
  const target = IscClient.fromEnv('ISC_DST');
  env.prd.ext.ruleDrafts.clear();
  (env.prd.objects['CONNECTOR_RULE::Acme Rule'].object as any).sourceCode.script = 'return null;';
  const after = await checkRequestsWaiting(run, target, 'test');
  assert.deepEqual([after.requestsWaiting, after.manualCleanup], [[], []]);
  assert.match(after.notPutBack![0].reason, /approved after the rollback, so the change is live/);
});

test('an earlier rule put back waits for approval itself: not called put back until SailPoint has it live', async () => {
  env.prd.ext.holdRules = false;
  const run = await changeRule('R22');
  assert.equal(script(), 'return null;');
  env.prd.ext.holdRules = true;
  assert.equal(await cli('rollback', '--run', 'runs/R22', '--actor', 'test-deployer', '--reason', 'test'), 1);
  const r = rollbackOf(run)!;
  assert.deepEqual([r.restored, r.restoreWaiting], [[], ['CONNECTOR_RULE::Acme Rule']]);
  env.prd.ext.ruleDrafts.clear();
  const after = await checkRequestsWaiting(run, IscClient.fromEnv('ISC_DST'), 'test');
  assert.deepEqual([after.restoreWaiting, after.notPutBack ?? []], [[], []]);
});

test('a rule that SailPoint\'s new checks refuse: said in words, with who can switch them off', () => {
  const type = 'Update connector rule Names -> HTTP 400: {"messages":[{"text":"Illegal value \\"BuildMap\\" for field \\"type\\"."}]}';
  assert.equal(ruleRefused(type, 'Names', 'prd', true), 'SailPoint does not accept rules of the type BuildMap in prd right now, so connector rule Names was not saved. The rule that is there now keeps working. If it worked before, ask SailPoint Support to switch off the new rule checks for this tenant, then deploy again.');
  const code = '{"text":"[{\\"line\\":2,\\"message\\":\\"Remove reference to PreparedStatement\\"},{\\"line\\":9,\\"message\\":\\"Remove reference to executeQuery\\"}]"}';
  assert.match(ruleRefused(code, 'Names', 'prd', false)!, /code that uses PreparedStatement, executeQuery in prd right now, so connector rule Names was not saved\. If it worked before/);
  assert.equal(ruleRefused('Illegal value "x" for field "name".', 'Names', 'prd', false), null);
});

test('a rollback cancels the request of a rule that still waits, so nobody can approve it later', async () => {
  const run = await ship('R40');
  assert.match(kept(run).assignedTo!.join(), /Acme Admin/);
  assert.equal(await cli('rollback', '--run', 'runs/R40', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  const r = rollbackOf(run)!;
  assert.deepEqual([r.requestsCancelled, r.requestsWaiting ?? [], r.manualCleanup], [['CONNECTOR_RULE::Acme Rule'], [], []]);
  assert.equal([...env.prd.ext.ruleDrafts.values()][0].status, 'APPROVAL_CANCELLED');
});

test('a changed rule that still waits: the rollback cancels the change and the live one stays', async () => {
  const run = await changeRule('R41');
  assert.equal(await cli('rollback', '--run', 'runs/R41', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.deepEqual([rollbackOf(run)!.requestsCancelled, rollbackOf(run)!.restored, script()], [['CONNECTOR_RULE::Acme Rule'], [], 'return 1;']);
});

test('a request somebody else made since is left alone', async () => {
  const run = await ship('R42');
  Object.assign([...env.prd.ext.ruleDrafts.values()][0], { created: new Date(Date.now() + 60_000).toISOString() });
  await cli('rollback', '--run', 'runs/R42', '--actor', 'test-deployer', '--reason', 'test', '--delete-added');
  assert.deepEqual([rollbackOf(run)!.requestsCancelled, rollbackOf(run)!.requestsWaiting], [undefined, ['CONNECTOR_RULE::Acme Rule']]);
});

test('requests an earlier version left open: "Check again" cancels them', async () => {
  const run = await ship('R43');
  env.prd.ext.noCancel = true;
  await cli('rollback', '--run', 'runs/R43', '--actor', 'test-deployer', '--reason', 'test', '--delete-added');
  assert.equal(rollbackOf(run)!.requestsWaiting!.length, 1);
  env.prd.ext.noCancel = false;
  const after = await checkRequestsWaiting(run, IscClient.fromEnv('ISC_DST'), 'test');
  assert.deepEqual([after.requestsWaiting, after.requestsCancelled], [[], ['CONNECTOR_RULE::Acme Rule']]);
});

test('a changed rule: only the code counts as changed, and the plan says which sources have it', async () => {
  env.prd.ext.holdRules = false;
  env.prd.add(item('CONNECTOR_RULE', 'Acme Rule', { name: 'Acme Rule', type: 'ConnectorAfterCreate', attributes: { sourceVersion: '1.0' }, signature: { input: [], output: null }, sourceCode: { version: '1.0', script: 'return 1;' } }));
  env.prd.add(item('SOURCE', 'Acme HR', { connectorAttributes: { customizationRule: 'Acme Rule' } }));
  env.prd.add(item('SOURCE', 'Acme Directory', { connectorAttributes: { nativeRules: ['Other', 'Acme Rule'] } }));
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/R50', '--ticket', 'R50', '--author', 'test-author'), 0);
  const p = new Run('runs/R50').load<{ modifies: Record<string, { path: string }[]>; cautions: { id: string; text: string }[] }>('plan.json');
  assert.deepEqual(Object.values(p.modifies)[0].map((c) => c.path), ['sourceCode.script']);
  assert.match(p.cautions.find((c) => c.id.startsWith('rule-runs:'))?.text ?? '', /^2 sources have this rule in their settings: Acme Directory, Acme HR\. It runs only for an account that SailPoint creates\. The rule's code runs in SailPoint; the app can't test what it does\. Test it in another tenant first\.$/);
  const reach = (p as any).analysis?.reach?.find((r: any) => r.key === 'CONNECTOR_RULE::Acme Rule');
  if (reach) assert.deepEqual([reach.people, /affected/.test(reach.what)], [0, false], 'an account on the source is no person who changes');
  // Acme HR runs it elsewhere than in IQService only by mistake, so both are named; with TLS on neither is.
  assert.match(p.cautions.find((c) => c.id.startsWith('rule-tls:'))?.text ?? '', /will not run on Acme Directory, Acme HR: TLS for IQService is off there/);
  for (const n of ['Acme Directory', 'Acme HR']) (env.prd.objects[`SOURCE::${n}`].object as any).connectorAttributes.useTLSForIQService = true;
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/R51', '--ticket', 'R51', '--author', 'test-author'), 0);
  assert.ok(!new Run('runs/R51').load<{ cautions: { id: string }[] }>('plan.json').cautions.some((c) => c.id.startsWith('rule-tls:')));
});

test('a changed rule approved after the checks is this deployment going live, not a change by somebody else', async () => {
  const run = await changeRule('R60'), target = IscClient.fromEnv('ISC_DST');
  const [id, draft] = [...env.prd.ext.ruleDrafts.entries()].pop()!;
  assert.ok(id);
  (env.prd.objects['CONNECTOR_RULE::Acme Rule'].object as any).sourceCode.script = draft.body.sourceCode.script;
  env.prd.ext.ruleDrafts.clear();
  assert.deepEqual(await changedSinceDeploy(run, target), []);
  (env.prd.objects['CONNECTOR_RULE::Acme Rule'].object as any).sourceCode.script = 'return 99;';
  assert.equal((await changedSinceDeploy(run, target)).length, 1, 'other code is still said');
});

test('a changed rule approved while the checks run: its new code is read once more, and nothing is called different', async () => {
  const run = await changeRule('R61');
  const real = (env.prd as any).handle.bind(env.prd); let approved = false;
  // The reviewer is quicker than the check: after the configuration was read, and before the app asks about the approval.
  (env.prd as any).handle = (req: any, res: any) => {
    if (!approved && /\/connector-rules?\/|\/generic-approvals|\/approvals/.test(req.url)) {
      approved = true;
      const [, draft] = [...env.prd.ext.ruleDrafts.entries()].pop()!;
      (env.prd.objects['CONNECTOR_RULE::Acme Rule'].object as any).sourceCode.script = draft.body.sourceCode.script;
      env.prd.ext.ruleDrafts.clear();
    }
    return real(req, res);
  };
  const c = await configCheck(run, IscClient.fromEnv('ISC_DST'));
  assert.ok(approved);
  assert.deepEqual([c.mismatched, c.missing], [{}, []]);
  assert.deepEqual(await changedSinceDeploy(run, IscClient.fromEnv('ISC_DST')), []);
});
