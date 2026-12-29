/** SailPoint takes one import at a time on a tenant: pipelines and the app that deploy to it together wait for each other. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

const word = (name: string, value: string) => item('TRANSFORM', name, { name, type: 'static', attributes: { value } });
async function approved(env: Env): Promise<void> {
  env.sbx.add(word('Acme Word', 'new')); env.prd.add(word('Acme Word', 'old'));
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true } }));
  process.env.ISCDM_POLICY = 'policy.json';
  writeFileSync('select.txt', 'TRANSFORM::Acme Word\n');
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/I', '--ticket', 'I', '--author', 'a'), 0);
  assert.equal(await cli('approve', '--run', 'runs/I', '--approver', 'b'), 0);
}
const events = () => readFileSync('runs/I/audit.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a deploy waits while another import runs, and then goes on', async () => {
  const env = await setup();
  try {
    await approved(env);
    env.prd.otherImportFor = 3;
    assert.equal(await cli('apply', '--run', 'runs/I', '--actor', 'c'), 0);
    assert.equal((env.prd.objects['TRANSFORM::Acme Word'].object as any).attributes.value, 'new');
    assert.equal(await cli('verify', '--run', 'runs/I', '--actor', 'c'), 0);
    assert.ok(!events().some((x) => x.event === 'deploy-failed'));
    env.prd.otherImportFor = 2;
    assert.equal(await cli('rollback', '--run', 'runs/I', '--actor', 'c'), 0, 'a rollback waits as well');
    assert.equal((env.prd.objects['TRANSFORM::Acme Word'].object as any).attributes.value, 'old');
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('what the other import changed is seen: the deploy stops instead of writing over it, and the record says why', async () => {
  const env = await setup();
  try {
    await approved(env);
    env.prd.otherImportFor = 2;
    env.prd.otherImportDoes = () => { (env.prd.objects['TRANSFORM::Acme Word'].object as any).attributes.value = 'theirs'; };
    assert.equal(await cli('apply', '--run', 'runs/I', '--actor', 'c'), 1);
    assert.equal((env.prd.objects['TRANSFORM::Acme Word'].object as any).attributes.value, 'theirs');
    assert.match(JSON.stringify(events().find((x) => x.event === 'apply-blocked')), /Acme Word/);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('a deploy that SailPoint refuses outright leaves its reason in the record', async () => {
  const env = await setup();
  try {
    await approved(env);
    env.prd.answers.set('POST /sp-config/v1/import', { status: 403, body: { messages: [{ text: 'Not allowed for this sign-in.' }] } });
    assert.equal(await cli('apply', '--run', 'runs/I', '--actor', 'c'), 1);
    const failed = events().filter((x) => x.event === 'deploy-failed');
    assert.equal(failed.length, 1);
    assert.match(failed[0].error, /403/);
    const { listDeployments } = await import('../src/engine');
    const row = (await listDeployments({ runsDir: 'runs', policyPath: 'policy.json' } as any) as any[]).find((x) => x.id === 'I');
    assert.equal(row.status, 'Approved, not deployed');
    assert.match(row.why, /nothing was written/);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('Jenkins is named also where its own address is not set', async () => {
  const { whereRun } = await import('../src/applink');
  const keep = { ...process.env };
  try {
    for (const k of ['GITLAB_CI', 'GITHUB_ACTIONS', 'TF_BUILD', 'JENKINS_URL', 'JENKINS_HOME', 'BUILD_TAG']) delete process.env[k];
    assert.equal(whereRun().tool, 'Pipeline');
    process.env.BUILD_TAG = 'jenkins-isc-8';
    assert.equal(whereRun().tool, 'Jenkins');
  } finally { process.env = keep; }
});
