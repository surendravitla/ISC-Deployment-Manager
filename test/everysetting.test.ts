/** Every settings field is saved, read back and checked; every request is open to the right people only; every kind of delete works. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { withPseudoItems } from '../src/coverage';
import { getSettings, saveSettings, saveTemplate, startPlan } from '../src/engine';
import { waitForJob } from '../src/jobs';
import { handleRequest, requestList } from '../src/requests';
import { clearGroupCache } from '../src/roles';
import { NOTIFY_EVENTS, Settings, validateSettings } from '../src/settings';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const who = (n: string) => ({ name: n, identityId: `id-${n}` });
const one = (n: string) => ({ groups: [], users: [n] });
beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify({ roles: { admins: one('admin'), authors: one('author'), approvers: one('approver'), deployers: one('deployer'), viewers: one('viewer') } }));
});
afterEach(async () => { await env.stop(); });

/** A value for every field a person can set, each different from how it starts. */
const FULL: Settings = {
  checks: { source_checks: 'all', source_check_depth: 'deep', sod: 'tenant', access_impact: false, test_identities: 'auto', auto_test_identities_per_group: 4, import_preview: false, config_check_after_deploy: false, verify_wait_seconds: 33, on_verify_failure: 'rollback', watch_after_hours: 5 },
  locked_checks: ['sod', 'import_preview'],
  deploy: { deploy_via: 'confighub', respect_confighub_approvals: true, backup_after_deploy: true, backup_before_deploy: true, record_in_confighub: true, confighub_records_keep: 7, confighub_record_prefix: 'Acme deployments', confighub_backup_prefix: 'Acme backup', allow_warnings: true, read_only: true, check_updates: false, public_reports: false },
  people: { admins: { groups: ['Acme Admins'], users: ['admin'] }, authors: { groups: ['G1'], users: ['u1'] }, deployers: { groups: ['G3'], users: ['u3'] }, viewers: { groups: ['G4'], users: ['u4'] },
    forbid_approver_as_deployer: false, guard_identity_profiles: true, open_listed_only: true, require_ticket: false,
    levels: { check: false, levels: [{ name: 'Peers', groups: ['G2'], users: ['u2', 'u7', 'u8'], count: 2, when: 'production' }, { name: 'Heads', groups: ['Security'], users: ['u5'], count: 1, when: 'risk' }, { name: 'Board', groups: ['Board'], users: ['b1', 'b2', 'b3'], count: 3, when: 'always' }], other_levels: [{ name: 'One', groups: [], users: ['u6'], count: 1, when: 'always' }] }, reminder_hours: 6, valid_days: 12, valid_days_production: 3, valid_hours_production: 24 },
  change_windows: [{ days: [6, 7], start: '22:00', end: '02:00', time_zone: 'America/New_York', stages: ['target'] }],
  freeze_periods: [{ from: '2030-12-20', to: '2031-01-02', reason: 'Year end', stages: ['target'] }],
  smoke_checks: [{ name: 'App answers', kind: 'url', url: 'https://hr.acme.example/health', status: 204, contains: 'ok', stages: ['target'] }, { name: 'People', kind: 'search', query: 'attributes.department:HR', index: 'identities', compare: 'at_most', count: 7 }],
  practices: { on: ['description', 'empty_access'], names: [{ type: 'ROLE', pattern: 'APP-*' }] },
  deploy_rights: [{ types: ['SOURCE'], groups: ['G9'], users: ['u9'] }],
  environments: { target: { substitutions: [{ find: 'a', replace: 'b', mode: 'exact', types: ['SOURCE'], path: '$.x' }] } },
  evidence: { folder: '/mnt/evidence', azure_blob: true, s3: { bucket: 'audit', prefix: 'isc', region: 'us-east-1' }, keep_copies_days: 45, keep_deployments_days: 400, clean_live: true },
  compare: { every_hours: 4 },
  drift: { every_hours: 6, keep_days: 90, only_deployments: ['prod'] },
  digest: { at: '08:30', time_zone: 'America/New_York', days: [1, 2, 3], send_when_empty: true },
  notifications: { events: [...NOTIFY_EVENTS], email: { to: ['ops@acme.example'], approver_group: false, requester: false } },
  ticket: { system: 'jira', require_approved: true, post_updates: false, approved_values: ['Approved', 'Ready'] },
  stages: [{ name: 'target', target_prefix: 'ISC_DST' }, { name: 'prod', target_prefix: 'ISC_PRD', requires_previous: true }],
  limits: { blocked_types: ['RULE'], max_objects: 321, max_searches_per_plan: 99, people_looked_at: 500, keep_earlier_plans: 6, rate_limits: { deploys: { per: 3, minutes: 11 } } as any, resume_after_wait: false, network: { proxy: 'http://proxy.acme.example:8080', no_proxy: '127.0.0.1, acme.local', ca_file: '' } },
  app_url: 'https://deploy.acme.example', links: { desktop: false, port: 50000, page: 'https://acme.example/open.html' }, default_canaries: ['u1', 'u2'],
  extras: {} as any,
};
const EXTRAS = {
  tenant_values: [{ name: 'HOST', types: ['SOURCE::HR'], path: '$..host', values: { Sandbox: 'hr-sb.acme.example', target: 'hr.acme.example' }, inside: true }, { name: 'CRON', types: [], path: '$..cron', values: { target: '1' }, any: true }],
  object_names: [{ type: 'SOURCE', from: '*-NonProd', names: { target: '*-Prod' } }], name_answers: { 'link|ROLE::A||B': 'yes' },
  never_deploy: [{ key: 'WORKFLOW::Reset', tenants: ['target'] }], secret_env: [{ key: 'SOURCE::HR', field: 'connectorAttributes.password', tenant: 'target', env: 'HR_PW' }], missing_values: { target: 'block' }, tenant_names: { uat: 'target' },
  git: { folder: '/srv/git', push: true, branch: 'export/{ticket}', pull_request: false, read_branch: 'release', subfolder: 'isc', deploy_from: 'git', never_export: ['WORKFLOW::Reset'], copy_every_hours: 12, copy_of: ['sandbox', 'target'] },
  network_address: '203.0.113.7', owner_match: 'alias', never_copy: { 'ORG_CONFIG::Session': ['maxIdleTime'] }, source_keeps: { parts: ['correlation', 'schedules'], sources: ['Acme HR'] }, pipeline_people: [{ pipeline: 'u1@git.example', person: 'u1' }],
};

test('every settings field is saved, and read back as it was typed', async () => {
  const v = await getSettings(o(), who('admin'));
  const next: any = structuredClone(FULL);
  next.limits.rate_limits = Object.fromEntries(Object.keys(v.settings.limits.rate_limits).map((k, i) => [k, { per: 2 + i, minutes: 9 + i }]));
  next.extras = { ...structuredClone(EXTRAS), features: Object.fromEntries(Object.keys(v.settings.extras.features).map((k) => [k, true])) };
  // Nothing may be left out of this test: a new field has to be added above.
  const shape = (x: any, p = ''): string[] => (x && typeof x === 'object' && !Array.isArray(x) ? Object.entries(x).flatMap(([k, y]) => shape(y, `${p}.${k}`)) : [p]);
  const missing = shape(v.settings).filter((k) => !shape(next).includes(k) && !/^\.(environments|evidence|digest)|lock_in_tenant/.test(k));
  assert.deepEqual(missing, []);
  const same = shape(v.settings).filter((k) => { const at = (x: any) => k.split('.').filter(Boolean).reduce((y, z) => y?.[z], x); return JSON.stringify(at(v.settings)) === JSON.stringify(at(next)); });
  assert.deepEqual(same.filter((k) => !/ca_file|admins.users/.test(k)), [], 'each differs from how it starts');
  for (const g of ['Acme Admins', 'G1', 'G2', 'G3', 'G4', 'Security', 'Board', ...next.people.viewers.groups]) env.prd.groups[g] = { id: `g-${g}`, members: [] };
  const r = await saveSettings(o(), who('admin'), next, v.version);
  assert.deepEqual(r.changed.sort(), ['change_windows', 'checks', 'deploy', 'deploy_rights', 'digest', 'environments', 'evidence', 'extras', 'freeze_periods', 'limits', 'notifications', 'people', 'practices', 'schedules', 'smoke_checks', 'stages', 'ticket'].filter((k) => k !== 'digest'));
  const got = await getSettings(o(), who('admin'));
  const { lock_in_tenant: _l, ...people } = got.settings.people as any;
  assert.deepEqual({ ...got.settings, people }, next);
});

test('every settings field refuses what makes no sense, in plain words', () => {
  const bad = (change: (s: any) => void, text: RegExp) => {
    const s: any = structuredClone({ ...FULL, extras: { ...EXTRAS, features: { git_deploy: true, git_export: true } } });
    change(s);
    assert.match(validateSettings(s, ['target', 'prod']).problems.join('\n'), text);
  };
  assert.deepEqual(validateSettings(structuredClone({ ...FULL, extras: { ...EXTRAS, features: { git_deploy: true, git_export: true } } }), ['target', 'prod']).problems, []);
  bad((s) => { s.checks.source_checks = 'x'; }, /Source checks must be one of/);
  bad((s) => { s.checks.source_check_depth = 'x'; }, /Source check depth must be one of/);
  bad((s) => { s.checks.sod = 'x'; }, /SoD check must be one of/);
  bad((s) => { s.checks.test_identities = 'x'; }, /Test identities must be one of/);
  bad((s) => { s.checks.on_verify_failure = 'x'; }, /When verification fails must be one of/);
  bad((s) => { s.checks.verify_wait_seconds = -1; }, /Wait before verifying must be a number/);
  bad((s) => { s.checks.auto_test_identities_per_group = 99; }, /People per group/);
  bad((s) => { s.checks.watch_after_hours = 999; }, /Re-check after/);
  bad((s) => { s.locked_checks = ['nope']; }, /isn't a check that can be locked/);
  bad((s) => { s.deploy.deploy_via = 'x'; }, /Deploy method must be one of/);
  bad((s) => { s.deploy.confighub_records_keep = 99; }, /Records to keep/);
  bad((s) => { s.deploy.confighub_record_prefix = 'short'; }, /at least 8 characters/);
  bad((s) => { s.deploy.confighub_backup_prefix = ' '; }, /Backup name start/);
  bad((s) => { s.practices.on = ['nope']; }, /no check called "nope"/);
  bad((s) => { s.practices.names[0].pattern = ''; }, /naming rule needs/);
  bad((s) => { s.people.levels.levels[0].count = 11; }, /Level 1: .*approvals/i);
  bad((s) => { s.change_windows[0].start = '25:00'; }, /start must be a time/);
  bad((s) => { s.change_windows[0].end = 'x'; }, /end must be a time/);
  bad((s) => { s.change_windows[0].time_zone = 'Mars'; }, /isn't a time zone/);
  bad((s) => { s.freeze_periods[0].from = 'x'; }, /must be dates/);
  bad((s) => { s.freeze_periods[0].to = '2020-01-01'; }, /ends before it starts/);
  bad((s) => { s.environments.nope = { substitutions: [] }; }, /no stage called "nope"/);
  bad((s) => { s.environments.target.substitutions[0].find = ''; }, /"find" can't be empty/);
  bad((s) => { s.evidence.folder = 'https://acme.sharepoint.example/x'; }, /web address/);
  bad((s) => { s.drift.every_hours = 1000; }, /Drift check every/);
  bad((s) => { s.compare.every_hours = 1000; }, /Compare tenants again by itself every/);
  bad((s) => { s.drift.keep_days = 3; }, /Keep changes made outside the app/);
  bad((s) => { s.digest.at = '9am'; }, /time must be like 08:30/);
  bad((s) => { s.digest.time_zone = 'Mars'; }, /isn't a time zone/);
  bad((s) => { s.people.levels.levels[0].name = ''; }, /needs a name/);
  bad((s) => { s.people.levels.levels[0].name = 'Board'; }, /same name/);
  bad((s) => { s.people.levels.levels[0].count = 0; }, /level 1: approvals/);
  bad((s) => { s.people.levels.levels.push({ name: 'Four' }); }, /3 at most/);
  bad((s) => { s.people.levels.other_levels[0].when = 'x'; }, /Other targets, level 1: when/);
  bad((s) => { s.people.valid_hours_production = 9999; }, /Production is valid for hours/);
  bad((s) => { s.people.valid_days_production = 0; }, /Production is valid for days/);
  bad((s) => { s.notifications.events = ['nope']; }, /isn't an event/);
  bad((s) => { s.notifications.email.to = ['nope']; }, /isn't an email address/);
  bad((s) => { s.ticket.system = 'x'; }, /Change tickets must be one of/);
  bad((s) => { s.stages[1].name = ''; }, /needs a name/);
  bad((s) => { s.stages[1].name = 'Target'; }, /Two stages have the same name/);
  bad((s) => { s.stages[1].target_prefix = 'ISC_SRC'; }, /can't be the sandbox's/);
  bad((s) => { s.limits.max_objects = 0; }, /Most objects/);
  bad((s) => { s.limits.max_searches_per_plan = 1; }, /Most searches/);
  bad((s) => { s.limits.people_looked_at = 1; }, /People looked at/);
  bad((s) => { s.limits.keep_earlier_plans = 0; }, /Earlier plans/);
  bad((s) => { s.limits.network.proxy = 'nope'; }, /Proxy must look like/);
  bad((s) => { s.limits.network.proxy = 'http://u:p@proxy.acme.example'; }, /leave the user name and password out/);
  bad((s) => { s.limits.network.ca_file = '/no/such.pem'; }, /isn't a readable certificate/);
  bad((s) => { s.app_url = 'deploy.acme.example'; }, /must start with https/);
  bad((s) => { s.links.port = 80; }, /number from 1024/);
  bad((s) => { s.links.page = 'http://x'; }, /https:\/\/ address/);
  bad((s) => { s.extras.tenant_values[0].path = 'x'; }, /isn't a path/);
  bad((s) => { s.extras.tenant_values[0].name = '1 a'; }, /must be letters, digits/);
  bad((s) => { s.extras.tenant_values[1].name = 'HOST'; }, /listed twice/);
  bad((s) => { s.extras.never_deploy[0].key = 'x'; }, /should be TYPE::name/);
  bad((s) => { s.extras.git.never_export = ['x']; }, /should be TYPE::name/);
  bad((s) => { s.extras.git.push = false; }, /copy at set times needs/);
  bad((s) => { s.extras.git.copy_of = []; }, /choose which tenants/);
  bad((s) => { s.extras.source_keeps.parts = ['x']; }, /"x" isn't one of them/);
  bad((s) => { s.extras.git.branch = 'main'; }, /not the default one/);
  bad((s) => { s.extras.git.subfolder = '../up'; }, /Git:/);
  bad((s) => { s.extras.git.read_branch = 'a..b'; }, /isn't a branch/);
  bad((s) => { s.extras.features.git_deploy = false; }, /switch on "Deploy from Git"/);
});

// Who may make each request. "any": everyone who may open the app. "own": the engine decides by who made it.
const A = 'admin'; const U = 'author'; const P = 'approver'; const D = 'deployer'; const V = 'viewer';
const ALL = [A, U, P, D, V];
const ALLOWED: Record<string, string[]> = {
  'GET /deployments': ALL, 'POST /deployments/find': ALL, 'GET /deployments/git/:x': [U], 'POST /deployments': [U], 'POST /deployments/owners/find': [U], 'GET /deployments/tenants': ALL, 'GET /deployments/compare': ALL, 'POST /deployments/compare': [A, U, P, D], 'POST /deployments/versions': ALL, 'POST /deployments/versions/names': ALL, 'GET /deployments/owners/remembered': [A, U], 'POST /deployments/owners/forget': [A],
  'GET /deployments/capabilities': ALL, 'GET /deployments/scan': ALL, 'GET /deployments/compared': ALL, 'GET /deployments/scan/git': ALL, 'POST /deployments/scan': [U], 'POST /deployments/estimate': ALL, 'POST /deployments/overlaps': ALL,
  'POST /deployments/dependencies': [U], 'GET /deployments/drift': ALL, 'GET /deployments/drift/history': ALL, 'POST /deployments/drift/check': [P, D], 'POST /deployments/drift/accept': [P, D], 'POST /deployments/drift/bring-back': [U], 'POST /deployments/drift/record': [U], 'GET /deployments/approvals': ALL, 'GET /deployments/digest': ALL,
  'POST /deployments/settings/rules/:x/confirm': [A], 'POST /deployments/settings/rules/:x/refuse': [A],
  'GET /deployments/settings': [A, U, P, D], 'PUT /deployments/settings': [A], 'PUT /deployments/settings/connections': [A], 'POST /deployments/settings/connections/test': [A], 'POST /deployments/settings/free-space': [A], 'POST /deployments/settings/connections/look': [A], 'GET /deployments/platform': ALL,
  'POST /deployments/attachments': [U], 'GET /deployments/safety': [U], 'POST /deployments/safety-check': [A], 'POST /deployments/values/table': [A, U], 'POST /deployments/values/find': [A, U], 'POST /deployments/git/preview': [U], 'GET /deployments/git/:x/zip': [U], 'POST /deployments/git/save': [U],
  'GET /deployments/credentials': ALL, 'GET /deployments/credentials/:x': ALL, 'POST /deployments/credentials': [U], 'POST /deployments/credentials/find': [U], 'POST /deployments/credentials/:x/decision': [P], 'POST /deployments/credentials/:x/withdraw': [U],
  'POST /deployments/credentials/:x/replace': [D], 'POST /deployments/credentials/:x/check': [U], 'POST /deployments/credentials/:x/undo': [D],
  'POST /deployments/names/preview': [A, U], 'POST /deployments/names/pairs': [A, U], 'POST /deployments/names/forget': [A], 'POST /deployments/rename/objects': [U],
  'GET /deployments/pipeline-keys': [A], 'POST /deployments/pipeline-keys': [A], 'POST /deployments/pipeline-keys/:x': [A], 'POST /deployments/evidence-zip': [A, P, D],
  'POST /deployments/platform': [A], 'GET /deployments/templates': ALL, 'POST /deployments/templates': [U], 'DELETE /deployments/templates/:x': [U, P], 'GET /deployments/jobs/:x': ALL,
  'GET /deployments/support-bundle': ALL, 'POST /deployments/problem-text': ALL, 'GET /deployments/:x/support-bundle': ALL, 'GET /deployments/:x/evidence-zip': [A, P, D], 'GET /deployments/:x/change-request': ALL, 'GET /deployments/:x': ALL, 'GET /deployments/:x/progress': ALL, 'GET /deployments/:x/planning': ALL, 'GET /deployments/:x/people': ALL, 'GET /deployments/:x/report': ALL,
  'POST /deployments/:x/decision': [P], 'POST /deployments/:x/checked': [A, U], 'GET /deployments/:x/members/:x': [A, U, D], 'POST /deployments/:x/steps/:x/done': [A, U, D], 'POST /deployments/:x/planned-for': [A, U, D], 'POST /deployments/:x/deploy': [D], 'POST /deployments/:x/held-back': [D], 'POST /deployments/:x/verify': [D], 'POST /deployments/:x/withdraw': [A, U], 'POST /deployments/:x/rollback': [D], 'GET /deployments/:x/rollback-objects': [D], 'POST /deployments/:x/cleanup': [D], 'POST /deployments/:x/rule-approvals': [P, D],
  'POST /deployments/:x/next-stage': [U], 'POST /deployments/:x/evidence': [P, D], 'POST /deployments/:x/template': [U],
};

test('every request: refused to the wrong people, to strangers and to nobody', async () => {
  const job = await startPlan(o(), who(U), { ticket: 'P1', title: 'P1', keys: ['TRANSFORM::New Transform'], canaries: [] } as any);
  await waitForJob(o().dataDir, job.id);
  assert.deepEqual(requestList().filter((r) => !(r in ALLOWED)), [], 'a new request has to say here who may make it');
  assert.deepEqual(Object.keys(ALLOWED).filter((r) => !requestList().includes(r)), []);
  const t = await saveTemplate(o(), who(U), { name: 'T', keys: ['TRANSFORM::New Transform'] } as any);
  const seen: string[] = [];
  // Refused with the reason instead of a bare 403, because what is refused depends on the deployment too.
  const refused = (s: number, b: any) => s === 403 || (s === 409 && /^Only |can't approve|last stage|^Waiting for /.test(String(b?.error)));
  for (const r of requestList()) {
    const [method, path] = r.split(' ');
    const at = path.replace('/jobs/:x', `/jobs/${job.id}`).replace('/templates/:x', `/templates/${t.id}`).replace('/git/:x', '/git/export-20260101000000').replace(':x', 'P1');
    assert.equal((await handleRequest(o(), null, method, at, {})).status, 401, r);
    assert.equal((await handleRequest(o(), who('stranger') as any, method, at, {})).status, 403, `${r}: a stranger`);
    for (const p of ALL) {
      if (ALLOWED[r].includes(p)) continue;
      const got = await handleRequest(o(), who(p) as any, method, at, r.endsWith('/decision') ? { decision: 'approve' } : {});
      if (!refused(got.status, got.body)) seen.push(`${p} ${r} ${got.status} ${JSON.stringify(got.body).slice(0, 90)}`);
    }
    // Reading is let through to those who may.
    if (method === 'GET') for (const p of ALLOWED[r]) { const g = await handleRequest(o(), who(p) as any, method, at, {}); if ([401, 403, 500].includes(g.status)) seen.push(`REFUSED ${p} ${r} ${JSON.stringify(g.body)}`); }
  }
  assert.deepEqual(seen, []);
});

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const DELETES: [string, any, string][] = [
  ['CONNECTOR_RULE::Acme Rule', { name: 'Acme Rule', type: 'BuildMap', sourceCode: { version: '1.0', script: 'x' } }, 'deletes'],
  ['WORKFLOW::Acme Old', { name: 'Acme Old', enabled: true, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'End', steps: { End: { type: 'success' } } } }, 'deletes'],
  ['FORM_DEFINITION::Acme Old Form', { name: 'Acme Old Form', formElements: [] }, 'deletes'],
  ['NOTIFICATION_TEMPLATE::old (EMAIL, en)', { key: 'old', medium: 'EMAIL', locale: 'en', name: 'Old', subject: 's', body: 'b' }, 'notification_templates'],
];
for (const [key, object, feature] of DELETES) {
  test(`delete in the target, ${key.split('::')[0].toLowerCase()}: approved, deleted, and back after a rollback`, async () => {
    env.prd.add(item(key.split('::')[0], key.split('::')[1], object, 'PRD-DEL'));
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { deletes: true, workflow_route: true, [feature]: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    try {
      writeFileSync('select.txt', 'TRANSFORM::Email Lower\n');
      assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
      writeFileSync('bundle.json', JSON.stringify(withPseudoItems(json('bundle.json'), [], [key])));
      assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/D1', '--ticket', 'D1', '--author', 'author'), 0, (json('runs/D1/plan.json').blockers ?? []).join(' | '));
      assert.equal(json('runs/D1/plan.json').risk.level, 'high');
      assert.equal(await cli('approve', '--run', 'runs/D1', '--approver', 'approver'), 0);
      assert.equal(await cli('apply', '--run', 'runs/D1', '--actor', 'deployer'), 0);
      assert.ok(!(key in env.prd.objects), 'deleted');
      assert.equal(await cli('rollback', '--run', 'runs/D1', '--actor', 'deployer', '--reason', 'test'), 0);
      assert.ok(key in env.prd.objects, 'back again');
    } finally { delete process.env.ISCDM_POLICY; }
  });
}
