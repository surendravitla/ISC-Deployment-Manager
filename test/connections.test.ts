/** Connections and secrets entered on the Settings screen: admins only, encrypted, never shown back. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { EngineError, getSettings, saveConnectionSettings, saveSettings, testConnection } from '../src/engine';
import { loadPolicy } from '../src/policy';
import { clearGroupCache } from '../src/roles';
import { Env, setup } from './helpers';

let env: Env;
const o = () => ({ runsDir: join(env.dir, 'data', 'runs'), dataDir: join(env.dir, 'data'), policyPath: join(env.dir, 'data', 'policy.json') });
const admin = { name: 'Acme Admin', identityId: 'id-acme-admin' };
const author = { name: 'test-author', identityId: 'id-test-author' };
const PASSWORD = 'pa55-Very-Secret-Value';

beforeEach(async () => {
  env = await setup();
  clearGroupCache();
  mkdirSync(join(env.dir, 'data'), { recursive: true });
  writeFileSync(o().policyPath, JSON.stringify({ approval_levels: { check: false }, roles: { admins: { groups: [], users: ['Acme Admin'] } } }));
});
afterEach(async () => {
  for (const k of ['SMTP_HOST', 'SMTP_PASSWORD', 'TEAMS_WEBHOOK_URL', 'ISCDM_SECRETS_KEY']) delete process.env[k];
  await env.stop();
});

async function expectError(p: Promise<unknown>, status: number, text?: RegExp): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof EngineError && e.status === status && (!text || text.test(e.message)));
}

test('admins enter connections on the screen; secrets are stored encrypted and never shown back', async () => {
  await expectError(saveConnectionSettings(o(), author, [{ key: 'SMTP_HOST', value: 'smtp.acme.test' }]), 403, /change settings/);

  const v = await saveConnectionSettings(o(), admin, [
    { key: 'SMTP_HOST', value: 'smtp.acme.test' },
    { key: 'SMTP_PASSWORD', value: PASSWORD },
  ]);
  assert.deepEqual(v.changed, ['connections']);
  const st = v.connections!.states;
  assert.equal(st.SMTP_HOST.value, 'smtp.acme.test'); // not a secret: shown
  assert.equal(st.SMTP_PASSWORD.set, true);
  assert.equal(st.SMTP_PASSWORD.source, 'screen');
  assert.equal(st.SMTP_PASSWORD.setBy, 'Acme Admin');
  assert.equal(st.SMTP_PASSWORD.value, undefined); // a secret: never shown

  // Nowhere a person or a file reader could see it: not in what the screen gets, the store, the audit or the policy.
  assert.ok(!JSON.stringify(await getSettings(o(), author)).includes(PASSWORD));
  assert.ok(!JSON.stringify(await getSettings(o(), admin)).includes(PASSWORD));
  for (const f of ['connections.enc.json', 'settings-audit.jsonl', 'policy.json']) {
    assert.ok(!readFileSync(join(env.dir, 'data', f), 'utf8').includes(PASSWORD), f);
  }
  const audit = readFileSync(join(env.dir, 'data', 'settings-audit.jsonl'), 'utf8');
  assert.match(audit, /"SMTP_PASSWORD","change":"set","secret":true/);

  // In use by the app straight away (it reads these where it needs them).
  assert.equal(process.env.SMTP_PASSWORD, PASSWORD);
});

test('a value from the screen wins over the server file; removing it goes back to the server value', async () => {
  process.env.TEAMS_WEBHOOK_URL = 'https://server.example/hook';
  let v = await getSettings(o(), admin);
  assert.equal(v.connections!.states.TEAMS_WEBHOOK_URL.source, 'server');
  v = await saveConnectionSettings(o(), admin, [{ key: 'TEAMS_WEBHOOK_URL', value: 'https://screen.example/hook' }]);
  assert.equal(v.connections!.states.TEAMS_WEBHOOK_URL.source, 'screen');
  assert.equal(process.env.TEAMS_WEBHOOK_URL, 'https://screen.example/hook');
  v = await saveConnectionSettings(o(), admin, [{ key: 'TEAMS_WEBHOOK_URL', value: null }]);
  assert.equal(v.connections!.states.TEAMS_WEBHOOK_URL.source, 'server');
  assert.equal(process.env.TEAMS_WEBHOOK_URL, 'https://server.example/hook');
});

test('the SailPoint target connection can be entered on the screen and tested', async () => {
  const keep = process.env.ISC_DST_CLIENT_SECRET;
  delete process.env.ISC_DST_CLIENT_SECRET;
  try {
    let t = await testConnection(o(), admin, 'ISC_DST');
    assert.equal(t.ok, false);
    assert.match(t.message, /ISC_DST_CLIENT_SECRET/);
    await saveConnectionSettings(o(), admin, [{ key: 'ISC_DST_CLIENT_SECRET', value: 'from-the-screen' }]);
    t = await testConnection(o(), admin, 'ISC_DST');
    assert.equal(t.ok, true, t.message);
    await expectError(testConnection(o(), author, 'ISC_DST'), 403);
    await expectError(testConnection(o(), admin, 'ISC_NOPE'), 400);
  } finally {
    await saveConnectionSettings(o(), admin, [{ key: 'ISC_DST_CLIENT_SECRET', value: null }]);
    if (keep !== undefined) process.env.ISC_DST_CLIENT_SECRET = keep;
  }
});

test('bad connection values are refused in plain words, and nothing is stored', async () => {
  await assert.rejects(saveConnectionSettings(o(), admin, [
    { key: 'SLACK_WEBHOOK_URL', value: 'http://not-secure' },
    { key: 'SMTP_PORT', value: 'abc' },
    { key: 'NOT_A_SETTING', value: 'x' },
  ]), (e: any) => {
    assert.equal(e.status, 400);
    for (const re of [/must start with https:\/\//, /Port must be a number/, /isn't a connection setting/]) assert.match(e.message, re);
    return true;
  });
  const v = await getSettings(o(), admin);
  assert.equal(v.connections!.states.SLACK_WEBHOOK_URL.set, false);
});

test('notifications, tickets, stages, limits and Configuration Hub names are settings too', async () => {
  const v = await getSettings(o(), admin);
  assert.deepEqual(v.fileOnly, []);
  const s = structuredClone(v.settings);
  s.notifications = { events: ['deployed', 'verify_failed'], email: { to: ['ops@acme.test'], approver_group: false, requester: false } };
  s.ticket = { system: 'servicenow', require_approved: true, post_updates: true, approved_values: ['Scheduled'] };
  s.stages = [{ name: 'QA', target_prefix: 'ISC_DST' }, { name: 'Production', target_prefix: 'isc_prd', requires_previous: true }];
  s.limits = { ...s.limits, blocked_types: ['source'], max_objects: 200 };
  s.app_url = 'https://deployments.acme.test';
  s.default_canaries = ['u1'];
  s.deploy.confighub_record_prefix = 'ACME RECORD - ';
  s.deploy.confighub_backup_prefix = 'ACME after ';
  const saved = await saveSettings(o(), admin, s, v.version);
  assert.deepEqual(saved.changed.sort(), ['deploy', 'limits', 'notifications', 'stages', 'ticket']);
  const p = loadPolicy(o().policyPath);
  assert.deepEqual(p.notifications.events, ['deployed', 'verify_failed']);
  assert.equal(p.ticket.system, 'servicenow');
  assert.equal(p.stages[1].target_prefix, 'ISC_PRD');
  // Switched off, a stage takes a change that no earlier one has seen. It stays off when something else is saved.
  assert.equal(p.stages[1].requires_previous, true);
  const off = await getSettings(o(), admin);
  off.settings.stages[1].requires_previous = false;
  await saveSettings(o(), admin, off.settings, off.version);
  assert.equal(loadPolicy(o().policyPath).stages[1].requires_previous, false);
  const back = await getSettings(o(), admin);
  back.settings.stages[1].requires_previous = true;
  await saveSettings(o(), admin, back.settings, back.version);
  assert.deepEqual(p.blocked_types, ['SOURCE']);
  assert.equal(p.max_objects, 200);
  assert.equal(p.confighub_record_prefix, 'ACME RECORD - ');
  // The production stage now has its own SailPoint connection on the screen.
  assert.ok(saved.connections!.groups.some((g) => g.label === 'SailPoint stage: Production' && g.fields.some((f) => f.key === 'ISC_PRD_CLIENT_SECRET' && f.secret)));

  const bad = structuredClone(saved.settings);
  bad.deploy.confighub_record_prefix = 'REC';
  bad.notifications.email.to = ['not-an-address'];
  bad.stages = [{ name: 'Sandbox', target_prefix: 'ISC_SRC' }];
  await assert.rejects(saveSettings(o(), admin, bad, saved.version), (e: any) => {
    for (const re of [/at least 8 characters/, /isn't an email address/, /can't be the sandbox's/]) assert.match(e.message, re);
    return true;
  });
});

test('a store made with another key is not read, and nothing breaks', async () => {
  await saveConnectionSettings(o(), admin, [{ key: 'SMTP_PASSWORD', value: PASSWORD }]);
  writeFileSync(join(env.dir, 'data', 'connections.key'), Buffer.alloc(32, 7).toString('base64'));
  const { applyConnections } = await import('../src/connections');
  delete process.env.SMTP_PASSWORD;
  applyConnections(join(env.dir, 'data'), true);
  assert.equal(process.env.SMTP_PASSWORD, undefined);
});

test('an API address typed without https:// is taken as one', async () => {
  const { tenantFromEnv } = await import('../src/client');
  const at = (url: string) => tenantFromEnv('X', { X_TENANT: 'acme', X_BASE_URL: url, X_CLIENT_ID: 'a', X_CLIENT_SECRET: 'b' } as NodeJS.ProcessEnv).baseUrl;
  assert.deepEqual(['acme.api.identitynow-demo.com/', ' https://acme.api.identitynow.com', 'http://127.0.0.1:1'].map(at), ['https://acme.api.identitynow-demo.com', 'https://acme.api.identitynow.com', 'http://127.0.0.1:1']);
});

test('the security log starts when it is connected: what is done before the next round is sent as well', async () => {
  const { siemState } = await import('../src/siem');
  await saveConnectionSettings(o(), admin, [{ key: 'SIEM_SYSLOG_HOST', value: '127.0.0.1:9' }, { key: 'SIEM_SYSLOG_PROTOCOL', value: 'udp' }]);
  assert.ok(siemState(o().dataDir, 'syslog')?.from);
});
