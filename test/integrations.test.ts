/** Notifications (email, Slack, Teams, webhook) and change tickets (ServiceNow, Jira). */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { sentEmails } from '../src/integrations';
import { FakeServices } from './fakeServices';
import { Env, cli, planCHG1, setup } from './helpers';

let env: Env;
let svc: FakeServices;
const KEYS = ['SMTP_HOST', 'ISCDM_EMAIL_TRANSPORT', 'SLACK_WEBHOOK_URL', 'TEAMS_WEBHOOK_URL', 'WEBHOOK_URL', 'WEBHOOK_SECRET',
  'SN_INSTANCE', 'SN_USER', 'SN_PASSWORD', 'JIRA_BASE_URL', 'JIRA_USER', 'JIRA_TOKEN'];

beforeEach(async () => {
  env = await setup();
  svc = new FakeServices();
  await svc.start();
  sentEmails.length = 0;
});
afterEach(async () => {
  KEYS.forEach((k) => delete process.env[k]);
  await svc.stop();
  await env.stop();
});

test('notifications reach email, Slack, Teams and a signed webhook; a broken channel does not stop the deployment', async () => {
  Object.assign(process.env, {
    ISCDM_EMAIL_TRANSPORT: 'json', SLACK_WEBHOOK_URL: `${svc.baseUrl}/slack`, TEAMS_WEBHOOK_URL: `${svc.baseUrl}/broken`,
    WEBHOOK_URL: `${svc.baseUrl}/hook`, WEBHOOK_SECRET: 's3cret',
  });
  env.prd.groups['Deployment Approvers'] = { id: 'wg1', members: [{ id: 'id-test-approver', name: 'Test approver', email: 'test-approver@acme.test' }] };
  await planCHG1({ roles: { approvers: { groups: ['Deployment Approvers'] } }, notifications: { email: { to: ['iam-team@acme.test'] } }, app_url: 'https://promo.acme.test' });
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0].to.map((t: any) => t.address).sort(), ['iam-team@acme.test', 'test-approver@acme.test']);
  assert.match(sentEmails[0].subject, /^Approval needed: CHG1 in /);
  // A few plain sentences for somebody who decides: who wants what, by name, people, the risk, where and when. No field is named.
  assert.match(sentEmails[0].text, /^PRODUCTION\n\ntest-author wants to add the transform New Transform and change the identity profile Employees and the source HR in acme\.\n\nWhat to do: Open the plan and sign in\. There you approve it, send it back or reject it\. Nothing is deployed before that\./);
  for (const line of [/People: +No one gets or loses access/, /Changed: +The identity profile Employees and the source HR/, /Risk: +Medium, because .*it touches an identity profile and a source\. It can be undone/, /To: +acme \(Production\)/]) assert.match(sentEmails[0].text, line);
  assert.ok(!/To create|To change|Warnings|displayName/.test(sentEmails[0].text), sentEmails[0].text);
  assert.match(sentEmails[0].html, /<strong>What to do:<\/strong>/);
  assert.match(sentEmails[0].text, /https:\/\/promo\.acme\.test\/#\/deployment\?id=CHG1/);
  assert.match(svc.at('/slack')[0].body.text, /Approval needed: CHG1/);
  assert.match(JSON.stringify(svc.at('/slack')[0].body.blocks), /What to do/);
  const hook = svc.at('/hook')[0];
  assert.equal(hook.body.event, 'planned');
  const expected = createHmac('sha256', 's3cret').update(JSON.stringify(hook.body)).digest('hex');
  assert.equal(hook.headers['x-iscdm-signature'], `sha256=${expected}`);
  const audit = readAudit();
  const notified = audit.find((e) => e.event === 'notified');
  assert.ok(notified.results.some((r: any) => r.channel === 'Microsoft Teams' && !r.ok));
  assert.ok(notified.results.find((r: any) => r.channel === 'Email').to.length > 0);
  assert.equal(await cli('notify-test'), 1); // Teams endpoint is down, so the test command reports a failure
});

test('a plan that needs no approval asks nobody for one', async () => {
  Object.assign(process.env, { ISCDM_EMAIL_TRANSPORT: 'json', SLACK_WEBHOOK_URL: `${svc.baseUrl}/slack`, WEBHOOK_URL: `${svc.baseUrl}/hook` });
  const before = [sentEmails.length, svc.at('/slack').length];
  await planCHG1({ min_approvals: 0, notifications: { email: { to: ['iam-team@acme.test'] } } });
  assert.deepEqual([sentEmails.length, svc.at('/slack').length], before);
  assert.match(svc.at('/hook').at(-1)!.body.summary, /No approval is needed\.$/);
});

test('Teams gets an Adaptive Card with a link', async () => {
  Object.assign(process.env, { TEAMS_WEBHOOK_URL: `${svc.baseUrl}/teams` });
  await planCHG1({ app_url: 'https://promo.acme.test' });
  const card = svc.at('/teams')[0].body;
  assert.equal(card.type, 'message');
  assert.equal(card.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  const actions = card.attachments[0].content.actions;
  assert.equal(actions.find((a: any) => a.title === 'Open in the browser').url, 'https://promo.acme.test/#/deployment?id=CHG1');
  assert.equal(actions.find((a: any) => a.title === 'Open in the app').url, 'http://127.0.0.1:47613/open?id=CHG1');
});

test('ServiceNow: deploy waits for an approved change, and updates are posted as work notes', async () => {
  Object.assign(process.env, { SN_INSTANCE: svc.baseUrl, SN_USER: 'svc', SN_PASSWORD: 'pw' });
  await planCHG1({ ticket: { system: 'servicenow', require_approved: true } });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('ticket-check', '--ticket', 'CHG1'), 1);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1); // change still "requested"
  assert.ok(!('TRANSFORM::New Transform' in env.prd.objects));
  svc.snApproval = 'approved';
  assert.equal(await cli('ticket-check', '--ticket', 'CHG1'), 0);
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  const notes = svc.at('/api/now/table/change_request/abc123').map((r) => r.body.work_notes);
  assert.ok(notes.some((n) => /Planned/.test(n)));
  assert.ok(notes.some((n) => /Approved by test-approver/.test(n)));
  assert.ok(notes.some((n) => /(Deployed to \S+ \d+ objects? w|Deployed with SP-Config import|Deployed through Configuration Hub)/.test(n)));
  assert.match(String(svc.at('/api/now/table/change_request')[0].headers.authorization), /^Basic /);
});

test('Jira: status gate and comments', async () => {
  Object.assign(process.env, { JIRA_BASE_URL: svc.baseUrl, JIRA_USER: 'me@acme.test', JIRA_TOKEN: 'tok' });
  await planCHG1({ ticket: { system: 'jira', require_approved: true, approved_values: ['Approved', 'Ready to deploy'] } });
  await cli('approve', '--run', 'runs/CHG1', '--approver', 'test-approver');
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 1);
  const refused = readAudit().filter((e) => e.event === 'ticket-refused');
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason, /not approved yet/);
  svc.jiraStatus = 'Ready to deploy';
  assert.equal(await cli('apply', '--run', 'runs/CHG1', '--actor', 'test-deployer'), 0);
  const comments = svc.at('/rest/api/2/issue/CHG1/comment').map((r) => r.body.body);
  assert.ok(comments.some((c) => /Deployed to /.test(c)));
  assert.ok(readAudit().some((e) => e.event === 'ticket-updated' && e.notice === 'deployed'));
});

function readAudit(): any[] {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  return readFileSync('runs/CHG1/audit.jsonl', 'utf8').split('\n').filter(Boolean).map((l: string) => JSON.parse(l));
}
void writeFileSync;

test('what a plan does, in names: many of a type are cut short, and a new version of a connector that is there is a change', async () => {
  const { whatChanges } = await import('../src/lifecycle');
  const p = { adds: ['CUSTOM_CONNECTOR::acme-hr', 'SOURCE::Acme HR', ...Array.from({ length: 9 }, (_, n) => `TRANSFORM::T${n}`), 'DELETE::ROLE::Acme Old'], modifies: { 'ROLE::Acme Sales': [{ path: 'description' }, { path: 'owner.name' }] }, coverage: { connectors: [{ name: 'acme-hr', inTarget: true }] } } as any;
  assert.deepEqual(whatChanges(p), [['Changes', '10 objects to create, 2 to change and 1 to delete'],
    ['To create', 'Source: Acme HR\nTransforms (9): T0, T1, T2, T3, T4 and 4 more'], ['To change', 'Role: Acme Sales (Description, Owner / name)\nCustom connector: acme-hr (new version)'], ['To delete', 'Role: Acme Old']]);
});
