/** Deprecation notes: workflow library, retired API paths in objects, and the app's own calls. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { retiredPathOf, scanObjects } from '../src/deprecations';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

async function plan(ticket: string, select: string[], policy: object): Promise<number> {
  writeFileSync('policy.json', JSON.stringify(policy));
  writeFileSync('select.txt', select.join('\n') + '\n');
  if ((await cli('export', '--out', 'bundle.json', '--select', 'select.txt')) !== 0) throw new Error('export failed');
  return cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--title', ticket, '--author', 'test-author', '--canaries', 'canaries.txt');
}

const wf = () => item('WORKFLOW', 'Acme Notify', {
  enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
  definition: { start: 'Find', steps: {
    Find: { actionId: 'sp:http', attributes: { url: 'https://acme.api.identitynow.com/v3/search', method: 'post' } },
    Old: { actionId: 'sp:http', attributes: { url: '{{$.secrets.base}}/cc/api/user/list' } },
    Fine: { actionId: 'sp:http', attributes: { url: 'https://acme.api.identitynow.com/identities/v1' } },
    Elsewhere: { actionId: 'sp:http', attributes: { url: 'https://hooks.acme.example/v3/in' } },
    Mail: { actionId: 'sp:send-email-old', attributes: {} },
    End: { type: 'success' },
  } },
}, 'SBX-WF');

test('the plan lists what SailPoint is retiring, as information that blocks nothing', async () => {
  const { sbx, prd } = env;
  sbx.add(wf());
  prd.answers.set('GET /workflow-library/v1/actions', { status: 200, body: [
    { id: 'sp:http', name: 'HTTP Request', deprecated: false },
    { id: 'sp:send-email-old', name: 'Send Email (old)', deprecated: true, deprecatedBy: '2027-06-30T00:00:00Z' },
  ] });
  prd.answers.set('GET /workflow-library/v1/triggers', { status: 200, body: [{ id: 'idn:identity-created', name: 'Identity Created', deprecated: false }] });
  assert.equal(await plan('CHG40', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true, deprecation_notes: true } } }), 0);
  const p = json('runs/CHG40/plan.json');
  const got = p.deprecations.items.map((d: { where: string; what: string; by?: string }) => `${d.where}: ${d.what.split(' (')[0]}${d.by ? ` by ${d.by}` : ''}`).sort();
  assert.deepEqual(got, [
    'step "Find": calls the Beta, V3 or a yearly API',
    'step "Mail": uses version 1 of the action "Send Email by 2027-06-30',
    'step "Old": calls a non-public API',
  ]);
  // Not a blocker, not a caution to acknowledge.
  assert.ok(!p.blockers.some((b: string) => /retir|deprecat/i.test(b)));
  assert.ok(!(p.cautions ?? []).some((c: { text?: string }) => /retir|deprecat/i.test(JSON.stringify(c))));
  assert.match(readFileSync('runs/CHG40/plan.md', 'utf8'), /## Deprecation notes \(information only\)[\s\S]*step "Old"/);
});

test('switched off, a plan has no deprecation notes and asks the workflow library nothing', async () => {
  const { sbx, prd } = env;
  sbx.add(wf());
  assert.equal(await plan('CHG41', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true } } }), 0);
  assert.equal(json('runs/CHG41/plan.json').deprecations, undefined);
  assert.ok(!prd.calls.some((c) => c.includes('workflow-library')));
});

test('a workflow library that cannot be read is said, and the plan still finishes', async () => {
  const { sbx, prd } = env;
  sbx.add(wf());
  prd.answers.set('GET /workflow-library/*', { status: 403, body: { messages: [{ text: 'Forbidden' }] } });
  assert.equal(await plan('CHG42', ['WORKFLOW::Acme Notify'], { extras: { features: { workflow_route: true, deprecation_notes: true } } }), 0);
  const d = json('runs/CHG42/plan.json').deprecations;
  assert.equal(d.notChecked.length, 1);
  assert.match(d.notChecked[0], /workflow library/);
  assert.equal(d.items.filter((x: { where: string }) => x.where === 'step "Old"').length, 1, 'the paths are still checked');
});

test('retired paths are found in scripts too, and only after a SailPoint API host or a value in braces', () => {
  const rule = item('CONNECTOR_RULE', 'Acme Rule', { sourceCode: { script: 'String u = base + "/x"; call("https://acme.api.identitynow.com/beta/accounts/" + id);' } });
  const text = item('TRANSFORM', 'Acme T', { attributes: { value: 'see /v3/notes in the handbook' } });
  const found = scanObjects([rule, text]);
  assert.equal(found.length, 1);
  assert.equal(found[0].key, 'CONNECTOR_RULE::Acme Rule');
  assert.equal(found[0].where, 'sourceCode.script');
  assert.equal(retiredPathOf('/beta/sources/{id}/schedules')?.name, 'the Beta, V3 or a yearly API');
  assert.equal(retiredPathOf('/sources/v1/{id}/schedules'), null);
});

test("the app's own calls: SailPoint's deprecated header and an older path used are both noted on later plans", async () => {
  const { sbx, prd } = env;
  sbx.add(wf());
  // The new path isn't there on this tenant, and the older one answers with SailPoint's header.
  prd.answers.set('GET /workflow-library/v1/actions', { status: 404, body: {} });
  prd.answers.set('GET /v3/workflow-library/actions', { status: 200, body: [], headers: { 'X-Deprecated': 'true' } });
  prd.answers.set('GET /workflow-library/v1/triggers', { status: 200, body: [], headers: { 'X-Deprecated': 'true' } });
  const policy = { extras: { features: { workflow_route: true, deprecation_notes: true } } };
  assert.equal(await plan('CHG43', ['WORKFLOW::Acme Notify'], policy), 0);
  assert.equal(await plan('CHG44', ['WORKFLOW::Acme Notify'], policy), 0);
  const own = json('runs/CHG44/plan.json').deprecations.items.filter((d: { key: string }) => !d.key).map((d: { what: string }) => d.what);
  assert.ok(own.some((w: string) => /marks GET \/workflow-library\/v1\/triggers as deprecated/.test(w)), own.join(' | '));
  assert.ok(!own.some((w: string) => /marks GET \/v3/.test(w)), 'the reserve is said once, as a reserve');
  assert.ok(own.some((w: string) => /doesn't answer \/workflow-library\/v1\/actions yet, so the app used \/v3\/workflow-library\/actions/.test(w)), own.join(' | '));
});

test('a local rules copy made before an update still gets the paths and sections the update added', async () => {
  const { loadRules } = await import('../src/platform');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const bundled = JSON.parse(readFileSync(join(__dirname, '..', '..', 'rules', 'platform-rules.json'), 'utf8'));
  const old = structuredClone(bundled);
  delete old.deprecations;
  delete old.endpoints.workflow_library_actions;
  old.endpoints.sources = ['/custom/sources'];
  old.features_tried.ids = ['git_export'];
  const dir = mkdtempSync(join(tmpdir(), 'rules-'));
  writeFileSync(join(dir, 'platform-rules.json'), JSON.stringify(old));
  const r = loadRules(dir) as any;
  assert.ok(r.deprecations.api_paths.length >= 2);
  assert.deepEqual(r.endpoints.workflow_library_actions, bundled.endpoints.workflow_library_actions);
  assert.deepEqual(r.endpoints.sources, ['/custom/sources'], 'what the local copy sets is kept');
  assert.deepEqual(r.features_tried.ids, ['git_export']);
});

test('only the version of an action a step uses counts, a far-off date is no date, and steps are listed together', async () => {
  const { sbx, prd } = env;
  sbx.add(item('WORKFLOW', 'Acme Versions', {
    enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
    definition: { start: 'A', steps: {
      A: { actionId: 'sp:http', attributes: { url: 'https://hooks.acme.example/a' } },
      B: { actionId: 'sp:http', versionNumber: 1, attributes: { url: 'https://acme.api.identitynow.com/v3/accounts/1' } },
      C: { actionId: 'sp:http', versionNumber: 2, attributes: { url: 'https://acme.api.identitynow.com/beta/accounts/2' } },
      End: { type: 'success' },
    } },
  }, 'SBX-WV'));
  prd.answers.set('GET /workflow-library/v1/actions', { status: 200, body: [
    { id: 'sp:http', name: 'HTTP Request', versionNumber: 1, deprecated: true, deprecatedBy: '2099-01-01T00:00:00Z' },
    { id: 'sp:http', name: 'HTTP Request', versionNumber: 2, deprecated: false },
  ] });
  prd.answers.set('GET /workflow-library/v1/triggers', { status: 200, body: [] });
  assert.equal(await plan('CHG45', ['WORKFLOW::Acme Versions'], { extras: { features: { workflow_route: true, deprecation_notes: true } } }), 0);
  const items = json('runs/CHG45/plan.json').deprecations.items.filter((d: { key: string }) => d.key);
  assert.deepEqual(items.map((d: { where: string; what: string; note: string; by?: string }) => [d.where, d.what, d.by ?? null]), [
    ['steps "A", "B"', 'uses version 1 of the action "HTTP Request" (sp:http)', null],
    ['steps "B", "C"', 'calls the Beta, V3 or a yearly API (/v3/accounts, /beta/accounts)', null],
  ]);
  assert.match(items[0].note, /deprecated\. The workflow library has version 2\./);
});
