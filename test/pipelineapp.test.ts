/** Deployments of a pipeline in the app: sent with a key, approved in the app where that is chosen, never run from it. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { sentEmails } from '../src/integrations';
import { pairsFor } from '../src/names';
import { forgetPeople } from '../src/pipelinerecords';
import { handlePipeline, handleRequest, pipelineKey } from '../src/requests';
import { createApp } from '../server/app';
import { Env, setup } from './helpers';

const STEPS = resolve(__dirname, '../../ci/steps.sh');
const skip = process.platform === 'win32' ? 'the pipeline tools run it on Linux' : false;
let env: Env;
let server: Server;
let url = '';
const o = () => ({ runsDir: join(env.dir, 'app/runs'), dataDir: join(env.dir, 'app'), policyPath: join(env.dir, 'app/policy.json') });
const person = (name: string, authorities: string[] = []) => ({ name, identityId: `id-${name}`, authorities });
const admin = person('admin', ['ORG_ADMIN']);
const call = async (viewer: any, method: string, path: string, body: object = {}) => { const r = await handleRequest(o(), viewer, method, `/deployments${path}`, body, (e) => console.error(e)); return { status: r.status, body: r.body as any }; };
const settings = (more: object = {}, extras: object = {}) => writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, app_url: 'https://app.acme.example', extras: { features: { pipeline_records: true }, ...extras }, ...more }));
const git = (...a: string[]) => execFileSync('git', a, { cwd: env.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (who: string, value: string) => {
  mkdirSync('config/transform', { recursive: true });
  writeFileSync('config/transform/Acme Git.json', JSON.stringify({ type: 'TRANSFORM', name: 'Acme Git', object: { name: 'Acme Git', type: 'static', attributes: { value } } }));
  git('add', '.'); git('-c', `user.name=${who}`, '-c', `user.email=${who}@acme.example`, 'commit', '-qm', `value ${value}`);
};
let vars: Record<string, string> = {};
const step = (name: string, more: Record<string, string> = {}): Promise<{ code: number; out: string }> => started('sh', [STEPS, name], more);
const sendNow = (...more: string[]) => started(process.execPath, [join(dirname(STEPS), '..', 'dist', 'cli.js'), 'send', '--run', 'runs/GL-1', ...more], {});
const started = (what: string, args: string[], more: Record<string, string>): Promise<{ code: number; out: string }> => new Promise((done) => {
  const p = spawn(what, args, { cwd: env.dir, env: { ...process.env, GITHUB_ACTIONS: '', GITLAB_CI: 'true', CI_PIPELINE_URL: 'https://gitlab.example/acme/-/pipelines/7', TICKET: 'GL-1', TITLE: 'Acme change', AUTHOR: 'avery.git', ISCDM_SECRETS_KEY: Buffer.alloc(32, 7).toString('base64'),
    WAIT: '0', ISCDM_POLL_SECONDS: '0', ISCDM_APP_RETRY_MS: '1', ISCDM_APP_POLL_MS: '100', BASE: git('rev-parse', 'HEAD^'), HEAD: git('rev-parse', 'HEAD'), ...vars, ...more } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ code: code ?? -1, out }));
});

beforeEach(async () => {
  env = await setup(); forgetPeople(); vars = {};
  mkdirSync(join(env.dir, 'app/runs'), { recursive: true });
  settings();
  for (const n of ['avery', 'blake', 'casey']) env.prd.addIdentity(`id-${n}`, n, 'Employees', { name: n, email: `${n}@acme.example` });
  git('init', '--quiet', '-b', 'main');
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } }));
  writeFileSync('.gitignore', 'runs/\napp/\n');
  git('add', 'policy.json', '.gitignore'); git('-c', 'user.name=x', '-c', 'user.email=x@acme.example', 'commit', '-qm', 'start');
  commit('avery', 'one');
  server = createApp({ config: { websiteUrl: 'http://localhost:1', dataDir: o().dataDir, runsDir: o().runsDir, policyPath: o().policyPath, publicDir: env.dir, signIn: null } as any, engine: { handleRequest, pipelineKey, handlePipeline } as any, version: 'x', log: () => undefined });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.closeAllConnections(); server.close(); await env.stop(); });
const people = [{ pipeline: 'avery.git', person: 'avery' }, { pipeline: 'blake.git', person: 'blake' }, { pipeline: 'casey.git', person: 'casey' }];

test('approved in the app: not by who wrote it, not deployed before it or by the approver; the whole story is in the app', { skip }, async () => {
  assert.equal((await call(person('avery'), 'POST', '/pipeline-keys', { name: 'GitLab acme' })).status, 403);
  const made = await call(admin, 'POST', '/pipeline-keys', { name: 'GitLab acme', approve: true });
  assert.match(made.body.key, /^iscdm_/);
  for (const f of readdirSync(o().dataDir)) if (f.startsWith('pipeline-keys')) assert.ok(!readFileSync(join(o().dataDir, f), 'utf8').includes(made.body.key), f);
  vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: made.body.key, APPROVE_IN: 'app' };

  const planned = await step('plan');
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /In the app: https:\/\/app\.acme\.example\/#\/deployment\?id=GitLab-acme-GL-1/);
  const [row] = (await call(admin, 'GET', '')).body;
  assert.deepEqual([row.id, row.status, row.pipeline.tool, row.pipeline.approveIn, row.pipeline.url], ['GitLab-acme-GL-1', 'Waiting for approval', 'GitLab', 'app', 'https://gitlab.example/acme/-/pipelines/7']);

  // The author is known by another name in the pipeline: until an admin says who that is, nobody approves.
  const at = `/${row.id}`;
  assert.match((await call(person('blake'), 'POST', `${at}/decision`, { decision: 'approve' })).body.error, /Nobody in SailPoint was found for avery\.git/);
  settings({}, { pipeline_people: people }); forgetPeople();
  assert.match((await call(person('avery'), 'POST', `${at}/decision`, { decision: 'approve' })).body.error, /You wrote part of this change/);
  // The only one who could approve wrote it: said, or it waits for good.
  assert.equal((await call(admin, 'GET', at)).body.approval.tooFew, null);
  settings({ approval_levels: { check: false, levels: [{ name: 'Approval', groups: [], users: ['avery'], count: 1, when: 'always' }] } }, { pipeline_people: people });
  assert.match((await call(admin, 'GET', at)).body.approval.tooFew, /"Approval" needs 1 approval from avery, but nobody there is able to give one/);
  settings({}, { pipeline_people: people });

  const early = await step('deploy', { DEPLOYER: 'casey.git' });
  assert.deepEqual([early.code, /Not approved in the app yet: Approval 0 of 1/.test(early.out)], [1, true], early.out);
  assert.ok(!env.prd.objects['TRANSFORM::Acme Git']);
  assert.equal((await step('approve', { APPROVER: 'mallory' })).code, 0);
  assert.ok(!existsSync('runs/GL-1/approvals.json'), 'the pipeline records no approval of its own');

  // The pipeline waits while somebody reads it, and continues by itself.
  assert.equal((await step('wait', { DEPLOYER: 'casey.git', ISCDM_APP_WAIT: '0' })).code, 76);
  const waiting = step('wait', { DEPLOYER: 'casey.git', ISCDM_APP_WAIT: '1' });
  await new Promise((r) => setTimeout(r, 1500));
  // The app is updated in the meantime: gone for a moment, then back at the same address.
  const at0 = (server.address() as AddressInfo).port;
  server.closeAllConnections(); await new Promise((r) => server.close(r)); await new Promise((r) => setTimeout(r, 1200));
  await new Promise<void>((r) => { server.listen(at0, '127.0.0.1', r); });
  const yes = await call(person('blake'), 'POST', `${at}/decision`, { decision: 'approve', comment: 'Read it' });
  assert.equal(yes.body.status, 'Approved, not deployed', JSON.stringify(yes.body).slice(0, 300));
  const went = await waiting;
  assert.deepEqual([went.code, /Waiting for up to 1 minute\./.test(went.out), /Approved in the app by blake/.test(went.out)], [0, true, true], went.out);
  for (const [path, body] of [['deploy', {}], ['rollback', { reason: 'x' }], ['cleanup', {}], ['next-stage', {}], ['held-back', {}], ['rule-approvals', {}]] as const) {
    assert.match((await call(admin, 'POST', `${at}/${path}`, body)).body.error, /GitLab runs this deployment/, path);
  }
  assert.match((await call(admin, 'POST', '', { ticket: 'x', title: 'x', keys: ['TRANSFORM::Acme Git'], replace: row.id })).body.error, /GitLab runs this deployment/);

  const own = await step('deploy', { DEPLOYER: 'blake.git' });
  assert.deepEqual([own.code, /blake approved this change and so can't deploy it/.test(own.out)], [1, true], own.out);
  const who = await step('deploy', { DEPLOYER: 'stranger' });
  assert.deepEqual([who.code, /Nobody in SailPoint was found for stranger/.test(who.out)], [1, true], who.out);
  const done = await step('deploy', { DEPLOYER: 'casey.git' });
  assert.equal(done.code, 0, done.out);

  let d = (await call(admin, 'GET', at)).body;
  assert.deepEqual([d.status, d.deployedBy, d.approvedBy, d.activityProblem, d.actions.canDeploy, d.actions.canRollback, d.actions.canChange], ['Deployed and verified', 'casey.git', ['blake'], null, false, false, false]);
  assert.ok(d.events.some((e: any) => e.event === 'approve' && e.actor === 'blake') && d.events.some((e: any) => e.event === 'verified'));
  const back = await step('rollback', { DEPLOYER: 'casey.git', REASON: 'test', DELETE_ADDED: 'true' });
  assert.equal(back.code, 0, back.out);
  d = (await call(admin, 'GET', at)).body;
  assert.deepEqual([d.status, d.rolledBackBy], ['Rolled back', 'casey.git']);

  const z = await call(admin, 'POST', '/evidence-zip', { ids: [row.id] });
  const names = Buffer.from(z.body.base64, 'base64').toString('latin1');
  for (const n of ['deployments.csv', 'plan.json', 'approvals.json', 'pipeline-audit.jsonl', 'report.html', 'evidence-manifest.json']) assert.ok(names.includes(n), n);
  assert.equal((await call(person('avery'), 'POST', '/evidence-zip', { ids: [] })).status, 400);
});

test('approved in the pipeline: only shown here, and the pipeline goes on when the app is away', { skip }, async () => {
  const { key } = (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: false })).body;
  vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: key };
  assert.equal((await step('plan')).code, 0);
  assert.match((await call(person('blake'), 'POST', '/Git-GL-1/decision', { decision: 'approve' })).body.error, /Approved in GitLab, not here/);
  assert.equal((await step('approve', { APPROVER: 'blake.git' })).code, 0);
  assert.deepEqual((await call(admin, 'GET', '/Git-GL-1')).body.approvedBy, ['blake.git']);
  // It says when it starts, and its next message takes that away.
  const send = async (...more: string[]): Promise<string> => { await sendNow(...more); return (await call(admin, 'GET', '/Git-GL-1')).body.status; };
  assert.equal(await send('--doing', 'deploying'), 'Deploying');
  assert.equal(await send(), 'Approved, not deployed');
  const refused = await step('plan', { APPROVE_IN: 'app' });
  assert.deepEqual([refused.code, /that is off for the key "Git"/.test(refused.out)], [1, true], refused.out);
  const away = { ISCDM_APP_URL: 'http://127.0.0.1:9' };
  assert.equal((await step('plan', { ...away, APPROVE_IN: 'app' })).code, 1, 'without the app nobody could approve');
  assert.equal((await step('plan')).code, 0);
  assert.equal((await step('approve', { ...away, APPROVER: 'blake.git' })).code, 0);
  const d = await step('deploy', { ...away, DEPLOYER: 'casey.git' });
  assert.deepEqual([d.code, /missing in the app/.test(d.out)], [0, true], d.out);
  assert.equal((await step('deploy', { ...away, APPROVE_IN: 'app', DEPLOYER: 'casey.git' })).code, 1);
});

test('where neither the app nor policy.json asks for an approval, the pipeline goes on without one; where one of them does, it waits', { skip }, async () => {
  settings({ min_approvals: 0 }, { pipeline_people: people });
  vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: true })).body.key, APPROVE_IN: 'app' };
  assert.equal((await step('plan')).code, 0);
  assert.equal((await step('wait', { DEPLOYER: 'casey.git', ISCDM_APP_WAIT: '0' })).code, 76, 'policy.json asks for one');
  writeFileSync('policy.json', JSON.stringify({ approval_levels: { check: false }, min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } }));
  git('add', '.'); git('-c', 'user.name=avery', '-c', 'user.email=avery@acme.example', 'commit', '-qm', 'rules');
  commit('avery', 'two');
  assert.equal((await step('plan')).code, 0);
  const w = await step('wait', { DEPLOYER: 'avery.git', ISCDM_APP_WAIT: '0' });
  assert.deepEqual([w.code, /No approval is needed/.test(w.out)], [0, true], w.out);
  const d = await step('deploy', { DEPLOYER: 'avery.git' });
  assert.equal(d.code, 0, d.out);
  assert.equal((await call(admin, 'GET', '/Git-GL-1')).body.status, 'Deployed and verified');
});

test('a plan made again needs a new approval; rejected, withdrawn, another plan and a removed key stop the deploy', { skip }, async () => {
  settings({}, { pipeline_people: people });
  const made = (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: true })).body;
  vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: made.key, APPROVE_IN: 'app' };
  const decide = (decision: string) => call(person('blake'), 'POST', '/Git-GL-1/decision', { decision, comment: 'because' });
  const deploy = async (why: RegExp) => { const r = await step('deploy', { DEPLOYER: 'casey.git' }); assert.equal(r.code, 1); assert.match(r.out, why); };
  assert.equal((await step('plan')).code, 0); assert.equal((await decide('approve')).status, 200);
  commit('avery', 'two'); assert.equal((await step('plan')).code, 0);
  await deploy(/Not approved in the app yet/);
  assert.equal((await decide('reject')).status, 200); await deploy(/Rejected in the app by blake: because/);
  assert.equal((await step('plan')).code, 0);
  assert.equal((await call(admin, 'POST', '/Git-GL-1/withdraw', { reason: 'x' })).status, 200); await deploy(/Withdrawn in the app by admin/);
  assert.equal((await step('plan')).code, 0); assert.equal((await decide('approve')).status, 200);
  const plan = JSON.parse(readFileSync('runs/GL-1/plan.json', 'utf8'));
  writeFileSync('runs/GL-1/plan.json', JSON.stringify({ ...plan, bundleHash: 'f'.repeat(64) })); await deploy(/another one than the one to be deployed/);
  writeFileSync('runs/GL-1/plan.json', JSON.stringify(plan));
  assert.equal((await call(admin, 'POST', `/pipeline-keys/${made.keys[0].id}`, { remove: true })).body.length, 0);
  await deploy(/This key is not known here/);
  assert.ok(!env.prd.objects['TRANSFORM::Acme Git']);
});

test('what a pipeline sends is checked, and its key opens nothing else', { skip }, async () => {
  const { key } = (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: false })).body;
  const ask = (path: string, body?: unknown, k = key) => fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await ask('/api/pipeline/deployments', {}, `iscdm_${'a'.repeat(43)}`)).status, 401);
  for (const p of ['/api/deployments', '/api/deployments/settings']) assert.ok([401, 503].includes((await ask(p)).status), p);
  assert.equal((await ask('/api/pipeline/deployments/x')).status, 404);
  assert.equal((await step('plan')).code, 0);
  const plan = { ...JSON.parse(readFileSync('runs/GL-1/plan.json', 'utf8')), title: '<b>x</b>' };
  const half = { adds: ['TRANSFORM::A'], modifies: {}, warnings: [], target: 'acme', bundleHash: 'a'.repeat(64), created: new Date().toISOString() };
  const send = (more: object, files: object = {}) => ask('/api/pipeline/deployments', { ticket: 'T1', files: { 'plan.json': plan, ...files }, ...more });
  for (const bad of [{ ticket: '../x' }, { files: {} }, { files: { 'plan.json': { ...plan, adds: 'x' } } }, { files: { 'plan.json': half } }]) assert.equal((await send(bad)).status, 400);
  assert.ok(!existsSync(join(o().runsDir, 'Git-T1')), 'nothing is left of one that could not be shown');
  const ok = await send({ url: 'javascript:alert(1)' }, { '../../evil.json': {}, 'target-before.json': { a: 1 }, 'approvals.json': [] });
  assert.equal(ok.status, 200, await ok.text());
  const kept = readdirSync(join(o().runsDir, 'Git-T1'));
  assert.deepEqual(kept.filter((f) => /evil|target-before/.test(f)), []);
  assert.equal((await call(admin, 'GET', '')).body[0].pipeline.url, '');
  assert.equal((await send({}, { 'plan.json': { ...plan, created: '2020-01-01T00:00:00Z' } })).status, 409, 'an older plan never replaces a newer one');
  // What the pipeline deployed is known here, and after its rollback nobody is said to have deleted it by hand.
  const pair = (to: string, at: string) => ({ type: 'TRANSFORM', from: to, fromId: 'f' + to, to, toId: 't' + to, at }), known = () => pairsFor(o().dataDir, plan.target).map((x) => x.to).sort();
  const pairs = [pair('Acme One', '2026-01-01T00:00:00Z'), pair('Acme Two', '2026-01-01T00:00:00Z')];
  assert.equal((await send({ pairs })).status, 200);
  assert.deepEqual(known(), ['Acme One', 'Acme Two']);
  assert.equal((await send({ pairs }, { 'rollback.json': { at: '2026-01-02T00:00:00Z', actor: 'x', reason: 'y', restored: [], deleted: ['TRANSFORM::Acme One'], deleteFailed: [], manualCleanup: [], lines: [] } })).status, 200);
  assert.deepEqual(known(), ['Acme Two']);
  settings({ extras: { features: {} } });
  assert.equal((await send({})).status, 409);
});

test("a pipeline: a point without a note stops before anybody is asked, and the note is in the comment on the pull request and in the approver's email", { skip }, async () => {
  process.env.ISCDM_EMAIL_TRANSPORT = 'json'; sentEmails.length = 0;
  try {
    settings({ approval_levels: { check: true, levels: [{ name: 'Technical review', groups: [], users: ['blake'], count: 1, when: 'always' }, { name: 'Manager approval', groups: [], users: ['moe'], count: 1, when: 'risk' }], other_levels: null }, notifications: { events: ['planned'], email: { to: ['lead@acme.example'], approver_group: false } } }, { pipeline_people: people }); forgetPeople();
    const made = (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: true })).body;
    vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: made.key, APPROVE_IN: 'app' };
    env.prd.addIdentity('a'.repeat(32), 'Pat Owner', 'Employees', { name: 'Pat Owner' });
    const risky = (note = '', owner = 'Pat Owner') => { mkdirSync('config/governance-group', { recursive: true }); writeFileSync('config/governance-group/Acme Crew.json', JSON.stringify({ type: 'GOVERNANCE_GROUP', name: 'Acme Crew', object: { name: 'Acme Crew', description: `x${note.length}`, owner: { type: 'IDENTITY', id: (owner === 'Pat Owner' ? 'a' : 'b').repeat(32), name: owner } } })); commit('avery', `a group\n\n${note}`); };
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true } } })); commit('avery', 'the rules');
    // Somebody who isn't there has to be changed: no note helps, so none is asked for, and it is said once.
    risky('', 'Kim Gone');
    const gone = await step('plan', { TICKET: 'GL-G' });
    assert.match(gone.out, /BLOCKER: GOVERNANCE_GROUP::Acme Crew: Needs identity "Kim Gone" \(owner\), who doesn't exist in /);
    assert.doesNotMatch(gone.out, /BLOCKER: No note yet about this point that needs attention: The owner/);
    risky();
    const first = await step('plan', { TICKET: 'GL-N' });
    const md = readFileSync('runs/GL-N/plan.md', 'utf8'), ref = /No note yet\..*`Note ([0-9a-f]{8}): your note`/.exec(md)?.[1];
    assert.ok(ref, first.out + md);
    assert.deepEqual([first.code, sentEmails.length], [1, 0], 'nobody is asked before the note is there');
    assert.match(first.out, new RegExp(`No note yet about this point that needs attention: Acme Crew starts empty in acme[\\s\\S]*"Note ${ref}: your note"`));
    risky(`Note ${ref}: Members are added after <b>deploying</b>.`);
    assert.equal((await step('plan', { TICKET: 'GL-N' })).code, 0);
    assert.match(readFileSync('runs/GL-N/plan.md', 'utf8'), /starts empty in acme.*\n[\s\S]*?  - Note from avery.*: Members are added after \\<b\\>deploying/);
    const mail = sentEmails.at(-1).text;
    assert.match(mail, /^PRODUCTION/);
    assert.match(mail, /avery.*: "Members are added after <b>deploying<\/b>\."/);
    assert.match(mail, /When: +As soon as it is approved, by /);
    assert.ok(!/<b>deploying/.test(sentEmails.at(-1).html), 'text of a commit never becomes part of the page');
    const d = (await call(person('moe'), 'GET', '/Git-GL-N')).body;
    assert.deepEqual([d.production, d.plan.risk.level, d.approval.levels.map((l: any) => l.name).join()], [true, 'medium', 'Technical review,Manager approval']);
  } finally { delete process.env.ISCDM_EMAIL_TRANSPORT; }
});

test('two levels: the review of the pull request is the technical review, and only the manager is asked in the app', { skip }, async () => {
  const two = { check: true, levels: [{ name: 'Technical review', groups: [], users: ['blake', 'casey'], count: 1, when: 'always' }, { name: 'Manager approval', groups: [], users: ['moe', 'blake'], count: 1, when: 'always' }], other_levels: null };
  env.prd.addIdentity('id-moe', 'moe', 'Employees', { name: 'moe', email: 'moe@acme.example' });
  settings({ approval_levels: two }, { pipeline_people: people }); forgetPeople();
  const made = (await call(admin, 'POST', '/pipeline-keys', { name: 'Git', approve: true })).body;
  vars = { ISCDM_APP_URL: url, ISCDM_APP_KEY: made.key, APPROVE_IN: 'app' };
  const at = '/Git-GL-1', see = async (n: string) => (await call(person(n), 'GET', at)).body.approval;
  // Nobody reviewed it, or only somebody who wrote it: a colleague is asked here, and nothing skips the review.
  assert.equal((await step('plan', { REVIEWERS: 'avery@acme.example' })).code, 0);
  assert.deepEqual([(await see('blake')).level, /Technical review comes first/.test((await see('moe')).cannotDecideReason)], [1, true]);
  // Reviewed: the manager, and not the one who reviewed it.
  const p = await step('plan', { REVIEWERS: 'blake.git' });
  assert.equal(p.code, 0, p.out);
  assert.match((await see('blake')).cannotDecideReason, /You reviewed the pull request/);
  const moe = (await call(person('moe'), 'GET', at)).body;
  assert.deepEqual([moe.approval.level, moe.inBrief.lines.find((l: any) => l.label === 'Technical review')?.text], [2, 'Pull request approved by blake.git.']);
  assert.match((await step('deploy', { DEPLOYER: 'blake.git' })).out, /Manager approval 0 of 1/);
  assert.equal((await call(person('moe'), 'POST', `${at}/decision`, { decision: 'approve' })).body.status, 'Approved, not deployed');
  // Whoever reviewed and merged it may deploy it: only an approval given here keeps somebody from that.
  const done = await step('deploy', { DEPLOYER: 'blake.git' });
  assert.equal(done.code, 0, done.out);
  // A tool that can't name its reviewers: the box under Settings, Pipelines.
  commit('avery', 'two');
  assert.equal((await step('plan', { TICKET: 'GL-2' })).code, 0);
  const level = async () => (await call(person('moe'), 'GET', '/Git-GL-2')).body.approval.level;
  assert.equal(await level(), 0);
  await call(admin, 'POST', `/pipeline-keys/${made.keys[0].id}`, { reviewed: true });
  assert.equal(await level(), 2);
});
