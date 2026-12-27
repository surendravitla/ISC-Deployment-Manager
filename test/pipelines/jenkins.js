// Drives the Jenkins server of jenkins.sh as three people and checks what reaches the simulated target.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const J = 'http://127.0.0.1:8080';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const as = (who, path, method = 'GET', body) => fetch(J + path, { method, body, redirect: 'manual', headers: { authorization: `Basic ${Buffer.from(`${who}:${who}`).toString('base64')}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
const json = async (who, path) => { const r = await as(who, path); return r.ok ? r.json() : null; };
const target = async () => (await fetch('http://127.0.0.1:18090/objects')).json();
let n = 0;

async function start(who, params = {}) {
  const before = (await json(who, '/job/isc/api/json?tree=lastBuild[number]'))?.lastBuild?.number ?? 0;
  // The very first build has no parameters yet: Jenkins learns them from the file.
  const r = await as(who, before ? '/job/isc/buildWithParameters' : '/job/isc/build', 'POST', new URLSearchParams(params).toString() || undefined);
  assert.ok(r.status < 400, `start: HTTP ${r.status}`);
  n = before + 1;
  return n;
}
async function until(build, what) {
  for (let i = 0; i < 200; i += 1) {
    const b = await json('author', `/job/isc/${build}/api/json?tree=building,result`);
    if (b && !b.building) return { result: b.result };
    const p = b && await json('author', `/job/isc/${build}/wfapi/pendingInputActions`);
    if (p?.length && (!what || new RegExp(what).test(p[0].message))) return { input: p[0] };
    await wait(3000);
  }
  throw new Error(`build ${build} neither ended nor asked`);
}
const answer = async (who, build, input) => { const r = await as(who, `/job/isc/${build}/input/${input.id}/proceedEmpty`, 'POST'); await wait(4000); return r.status; };
const log = async (build) => (await as('author', `/job/isc/${build}/consoleText`)).text();
const ends = async (build, result) => { const r = await until(build, 'nothing asks this'); if (r.result !== result) console.log((await log(build)).slice(-6000)); assert.equal(r.result, result, `build ${build}`); };

(async () => {
  for (let i = 0; i < 100; i += 1) { if ((await as('author', '/job/isc/api/json').catch(() => null))?.ok) break; await wait(3000); }

  // The last merge: planned, not approved by its author, approved and deployed by two others.
  let b = await start('author');
  let r = await until(b, 'Approve');
  assert.ok(r.input, `no approval was asked: ${(await log(b)).slice(-6000)}`);
  await answer('author', b, r.input);
  await ends(b, 'FAILURE');
  assert.match(await log(b), /started this build, so somebody else has to approve it/);
  assert.deepEqual(await target(), []);

  b = await start('author', { ACTION: 'deploy' });
  r = await until(b, 'Approve'); assert.ok((await answer('deployer', b, r.input)) >= 400, 'who may not approve is refused by Jenkins');
  r = await until(b, 'Approve'); await answer('approver', b, r.input);
  r = await until(b, 'Deploy'); await answer('deployer', b, r.input);
  await ends(b, 'SUCCESS');
  assert.deepEqual(await target(), ['TRANSFORM::Acme Git']);
  assert.ok(!/client-secret|BwcHBwc/.test(await log(b)), 'no secret in the log');
  const deployed = b;

  b = await start('author', { ACTION: 'roll back', DEPLOYMENT: String(deployed), REASON: 'test', DELETE_ADDED: 'true' });
  r = await until(b, 'Roll back'); await answer('deployer', b, r.input);
  await ends(b, 'SUCCESS');
  assert.deepEqual(await target(), []);

  // Objects of the sandbox under a ticket; the approver doesn't deploy.
  b = await start('author', { ACTION: 'deploy', TICKET: 'CHG7', TITLE: "Acme's change" });
  r = await until(b, 'Approve'); await answer('approver', b, r.input);
  r = await until(b, 'Deploy'); await answer('approver', b, r.input);
  await ends(b, 'FAILURE');
  assert.deepEqual(await target(), []);
  b = await start('author', { ACTION: 'deploy', TICKET: 'CHG8', TITLE: "Acme's change" });
  r = await until(b, 'Approve'); await answer('approver', b, r.input);
  r = await until(b, 'Deploy'); await answer('deployer', b, r.input);
  await ends(b, 'SUCCESS');
  assert.deepEqual(await target(), ['TRANSFORM::Acme Sandbox']);

  // A policy that asks for two approvals: asked again until two people gave one; the same person twice is one.
  execFileSync('sh', ['-c', `sed -i 's/{"checks"/{"min_approvals":2,"checks"/' policy.json && git commit -qam 'Two approvals'`], { cwd: process.env.CONFIG });
  b = await start('author', { ACTION: 'deploy' }); await ends(b, 'SUCCESS');
  execFileSync('sh', ['-c', `sed -i 's/"one"/"two"/' 'config/transform/Acme Git.json' && git commit -qam 'Another value'`], { cwd: process.env.CONFIG });
  b = await start('author', { ACTION: 'deploy' });
  r = await until(b, 'Approve'); await answer('approver', b, r.input);
  r = await until(b, '1 more needed'); await answer('approver', b, r.input);
  r = await until(b, '1 more needed'); await answer('second', b, r.input);
  r = await until(b, 'Deploy'); await answer('deployer', b, r.input);
  await ends(b, 'SUCCESS');
  assert.match(await log(b), /approver approved already, so somebody else has to/);
  assert.deepEqual((await target()).sort(), ['TRANSFORM::Acme Git', 'TRANSFORM::Acme Sandbox']);

  // Test, then production, and two commits merged without a merge commit: both reach both tenants.
  const git = (cmd) => execFileSync('sh', ['-c', cmd], { cwd: process.env.CONFIG });
  git(`printf '%s' '{"checks":{"verify_wait_seconds":0},"stages":[{"name":"test","target_prefix":"ISC_DST"},{"name":"production","target_prefix":"ISC_PRD","requires_previous":true}],"extras":{"features":{"git_deploy":true}}}' > policy.json && sed -i "s/NEXT_STAGES = ''/NEXT_STAGES = 'production'/" Jenkinsfile && git commit -qam 'Two tenants'`);
  b = await start('author', { ACTION: 'deploy' }); await ends(b, 'SUCCESS');
  for (const x of ['First', 'Second']) git(`printf '%s' '{"type":"TRANSFORM","name":"Acme ${x}","object":{"name":"Acme ${x}","type":"upper"}}' > 'config/transform/Acme ${x}.json' && git add . && git commit -qm '${x}'`);
  const second = async () => (await fetch('http://127.0.0.1:18090/second')).json();
  b = await start('author', { ACTION: 'deploy' });
  r = await until(b, 'Approve'); await answer('approver', b, r.input);
  r = await until(b, 'Deploy'); await answer('deployer', b, r.input);
  r = await until(b, 'Approve .*production');
  assert.ok((await target()).includes('TRANSFORM::Acme First') && (await target()).includes('TRANSFORM::Acme Second'));
  assert.deepEqual(await second(), [], 'nothing before its own approval');
  await answer('approver', b, r.input);
  r = await until(b, 'Deploy .*production'); await answer('deployer', b, r.input);
  await ends(b, 'SUCCESS');
  assert.deepEqual(await second(), ['TRANSFORM::Acme First', 'TRANSFORM::Acme Second']);
  b = await start('author', { ACTION: 'roll back', DEPLOYMENT: String(b), REASON: 'test', DELETE_ADDED: 'true' });
  r = await until(b, 'Roll back'); await answer('deployer', b, r.input); await ends(b, 'SUCCESS');
  assert.deepEqual([await second(), (await target()).includes('TRANSFORM::Acme First')], [[], true], 'the last tenant only');
  console.log('Jenkins: plan, approval, deploy, rollback and the refusals work.');
})().catch(async (e) => { console.error((await log(n).catch(() => '')).slice(-5000)); console.error(e); process.exit(1); });
