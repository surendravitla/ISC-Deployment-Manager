/** The records of who did what on their way to a security log, and the good practice checks. */
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { PRACTICES, practiceCautions } from '../src/practices';
import { Run } from '../src/run';
import { SiemRecord, forwardAudit, sendTo, siemState, siemsSet, testRecord } from '../src/siem';
import { item } from '../src/testing/fakeTenant';

afterEach(() => { for (const k of Object.keys(process.env)) if (k.startsWith('SIEM_')) delete process.env[k]; });
const place = () => { const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-siem-')); mkdirSync(join(dataDir, 'runs')); return { dataDir, runsDir: join(dataDir, 'runs'), policyPath: join(dataDir, 'policy.json') }; };

test('every line is sent once and in order, from when the connection is set; a failure is made up for later', async () => {
  const o = place();
  process.env.SIEM_SYSLOG_HOST = 'logs.acme.example';
  new Run(join(o.runsDir, 'OLD')).audit('planned', 'avery');
  const got: SiemRecord[] = [];
  let works = true;
  const send = async (_k: any, r: SiemRecord[]) => { if (!works) throw new Error('no answer'); got.push(...r); };
  assert.deepEqual(await forwardAudit(o, send), { syslog: 0 }, 'what was there before is not sent');
  const run = new Run(join(o.runsDir, 'CHG1'));
  run.audit('planned', 'avery'); run.audit('approve', 'ada', { comment: 'ok' });
  writeFileSync(join(o.dataDir, 'settings-audit.jsonl'), `${JSON.stringify({ at: '2026-12-29T10:00:00Z', by: 'max', sections: ['people'] })}\n`);
  await forwardAudit(o, send);
  assert.deepEqual(got.map((r) => [r.number, r.deployment, r.event, r.actor]), [[1, 'CHG1', 'planned', 'avery'], [2, 'CHG1', 'approve', 'ada'], [3, '', 'settings-changed', 'max']]);
  assert.equal(got[1].details.comment, 'ok');
  works = false;
  run.audit('deployed', 'dee'); run.audit('verified', 'dee');
  await assert.rejects(forwardAudit(o, send), /could not be sent to the syslog server: no answer/);
  assert.equal(siemState(o.dataDir, 'syslog')!.error, 'no answer');
  works = true;
  await forwardAudit(o, send); await forwardAudit(o, send);
  assert.deepEqual(got.slice(3).map((r) => [r.number, r.event]), [[4, 'deployed'], [5, 'verified']]);
  assert.equal(siemState(o.dataDir, 'syslog')!.error, undefined);
  // Each one names the one before: a record that is missing on the other side shows.
  assert.equal(new Set(got.map((r) => r.before)).size, 5);
  // Half a line is still being written.
  appendFileSync(join(o.runsDir, 'CHG1', 'audit.jsonl'), '{"at":"x"');
  assert.deepEqual(await forwardAudit(o, send), { syslog: 0 });
});

test('Splunk, Microsoft Sentinel and syslog get what they expect', async () => {
  const seen: { path: string; auth: string; body: string }[] = [];
  let status = 200;
  const s = http(async (req, res) => { let b = ''; for await (const c of req) b += c; seen.push({ path: req.url!, auth: String(req.headers.authorization ?? ''), body: b }); res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(/oauth2/.test(req.url!) ? '{"access_token":"tok"}' : '{}'); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  Object.assign(process.env, { SIEM_SPLUNK_URL: `${base}/`, SIEM_SPLUNK_TOKEN: 'hec', SIEM_SPLUNK_INDEX: 'audit' });
  assert.deepEqual(siemsSet(), ['splunk']);
  await sendTo('splunk', [testRecord('mei'), testRecord('mei')]);
  assert.deepEqual([seen[0].path, seen[0].auth], ['/services/collector/event', 'Splunk hec']);
  const ev = seen[0].body.split('\n').map((l) => JSON.parse(l));
  assert.deepEqual([ev.length, ev[0].index, ev[0].event.actor, typeof ev[0].time], [2, 'audit', 'mei', 'number']);
  status = 403;
  await assert.rejects(sendTo('splunk', [testRecord('mei')]), /Splunk answered HTTP 403: it doesn't accept the token/);
  status = 200; seen.length = 0;
  Object.assign(process.env, { SIEM_SENTINEL_LOGIN: base, SIEM_SENTINEL_ENDPOINT: base, SIEM_SENTINEL_RULE: 'dcr-1', SIEM_SENTINEL_STREAM: 'Custom-Isc_CL', SIEM_SENTINEL_TENANT: 't', SIEM_SENTINEL_CLIENT_ID: 'c', SIEM_SENTINEL_CLIENT_SECRET: 'x' });
  await sendTo('sentinel', [testRecord('mei')]);
  assert.match(seen[1].path, /^\/dataCollectionRules\/dcr-1\/streams\/Custom-Isc_CL\?api-version=/);
  assert.deepEqual([seen[1].auth, JSON.parse(seen[1].body)[0].EventName], ['Bearer tok', 'connection-test']);
  s.close();

  let tcp = '';
  const t = createServer((c) => c.on('data', (d) => { tcp += d; }));
  await new Promise<void>((r) => t.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { SIEM_SYSLOG_HOST: `127.0.0.1:${(t.address() as AddressInfo).port}`, SIEM_SYSLOG_PROTOCOL: 'tcp' });
  await sendTo('syslog', [testRecord('mei'), testRecord('mei')]);
  await new Promise((r) => setTimeout(r, 50));
  assert.match(tcp, /^\d+ <110>1 \S+ \S+ isc-deployment-manager - connection-test - \ufeff\{.*\}\d+ <110>1 /);
  t.close();
  await assert.rejects(sendTo('syslog', [testRecord('mei')]), /syslog server 127\.0\.0\.1:\d+ could not be reached/);

  const u = createSocket('udp4');
  await new Promise<void>((r) => u.bind(0, '127.0.0.1', r));
  const one = new Promise<string>((r) => u.once('message', (m) => r(m.toString())));
  Object.assign(process.env, { SIEM_SYSLOG_HOST: `127.0.0.1:${u.address().port}`, SIEM_SYSLOG_PROTOCOL: 'udp' });
  await sendTo('syslog', [testRecord('mei')]);
  assert.match(await one, /^<110>1 /);
  u.close();
});

test('good practice: each check finds its case, leaves the good one alone, and says nothing while it is off', () => {
  const ok: Record<string, any> = {
    ROLE: { name: 'Acme R', description: 'For everybody', requestable: true, accessRequestConfig: { approvalSchemes: [{ approverType: 'MANAGER' }] }, accessProfiles: [{ name: 'a' }] },
    ACCESS_PROFILE: { name: 'Acme A', description: 'Reads', requestable: false, entitlements: [{ name: 'e' }] },
    WORKFLOW: { name: 'Acme W', definition: { steps: { Call: { actionId: 'sp:http', attributes: { url: 'x' }, catch: [{ next: 'End' }] } } } },
    TRANSFORM: { name: 'Acme T', type: 'lookup', attributes: { table: { a: 'b', default: 'c' } } }, SOURCE: { name: 'Acme S', deleteThreshold: 10 },
    CONNECTOR_RULE: { name: 'Acme C', sourceCode: { script: 'log.info("x");' } },
  };
  let deep: any = { type: 'static', attributes: { value: 'x' } };
  for (let i = 0; i < 6; i++) deep = { type: 'lower', attributes: { input: deep } };
  const bad: [string, any, string][] = [
    ['ROLE', { ...ok.ROLE, description: '' }, 'description'], ['ACCESS_PROFILE', { ...ok.ACCESS_PROFILE, description: 'acme a' }, 'description'],
    ['ROLE', { ...ok.ROLE, accessRequestConfig: { approvalSchemes: [] } }, 'request_approval'], ['ACCESS_PROFILE', { ...ok.ACCESS_PROFILE, entitlements: [] }, 'empty_access'], ['ROLE', { ...ok.ROLE, accessProfiles: [] }, 'empty_access'],
    ['WORKFLOW', { definition: { steps: { Call: { actionId: 'sp:http' } } } }, 'workflow_errors'], ['WORKFLOW', { definition: { steps: { Mail: { actionId: 'sp:send-email', attributes: { recipientEmailList: ['kim@acme.example'] } } } } }, 'workflow_people'],
    ['WORKFLOW', { definition: { steps: { Call: { actionId: 'sp:http', attributes: { url: 'https://acme.api.identitynow.com/v3/accounts' }, catch: [{ next: 'End' }] } } } }, 'old_api'],
    ['TRANSFORM', { type: 'lower', attributes: { input: deep } }, 'nested_transforms'], ['TRANSFORM', { type: 'lookup', attributes: { table: { a: 'b' } } }, 'default_value'],
    ['SOURCE', { deleteThreshold: 0 }, 'delete_threshold'], ['CONNECTOR_RULE', { sourceCode: { script: 'System.out.println(x);' } }, 'rule_logging'],
  ];
  const run = (type: string, o: any, practices: any) => practiceCautions({ practices } as any, { objects: [item(type, String(o.name ?? 'Acme X'), o)] } as any, new Set([`${type}::${o.name ?? 'Acme X'}`])).map((c) => c.id.split(':')[0]);
  const all = { on: PRACTICES.map((p) => p.id), names: [] };
  for (const [type, o] of Object.entries(ok)) assert.deepEqual(run(type, o, all), [], type);
  for (const [type, o, id] of bad) { assert.deepEqual(run(type, o, { on: [id], names: [] }), [`practice-${id}`], id); assert.deepEqual(run(type, o, { on: [], names: [] }), []); }
  assert.deepEqual([...new Set(bad.map((b) => b[2]))].sort(), PRACTICES.map((p) => p.id).sort(), 'every check has a case here');
  assert.deepEqual(run('ROLE', ok.ROLE, { on: [], names: [{ type: 'ROLE', pattern: 'APP-*' }] }), ['practice-name']);
  assert.deepEqual(run('ROLE', ok.ROLE, { on: [], names: [{ type: 'ROLE', pattern: 'APP-*' }, { type: 'ROLE', pattern: 'Acme *' }] }), []);
});
