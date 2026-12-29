/** Links in notifications: "Open in the app" and "Open in the browser", and what a link to the app may ask for. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linksFor, notify, openTarget, webAddress } from '../src/integrations';
import { loadPolicy } from '../src/policy';

const policy = (over: Record<string, unknown> = {}) => ({ ...loadPolicy(null), notifications: { events: ['planned' as const], email: { to: [], approver_group: false, requester: false } }, ...over });

test('a localhost address is not a web address other people can open', () => {
  for (const u of ['http://localhost:3000', 'http://127.0.0.1:4200/', 'http://[::1]:3000', 'http://app.localhost', 'ftp://acme.example', 'not a url', '']) {
    assert.equal(webAddress(policy({ app_url: u })), '', u);
  }
  assert.equal(webAddress(policy({ app_url: 'https://deployments.acme.example/' })), 'https://deployments.acme.example');
});

test('which buttons a message gets, by setup', () => {
  // Desktop only, as shipped: the open app's own address on this computer.
  assert.deepEqual(linksFor(policy({ app_url: 'http://localhost:3000' }), 'CHG1'), [{ label: 'Open in the app', url: 'http://127.0.0.1:47613/open?id=CHG1' }]);
  // With a link page: the id goes after #, so it isn't sent to the page's host.
  assert.deepEqual(linksFor(policy({ links: { desktop: true, port: 47700, page: 'https://acme.github.io/isc-deployment-manager/open.html' } }), 'CHG1'),
    [{ label: 'Open in the app', url: 'https://acme.github.io/isc-deployment-manager/open.html#id=CHG1&port=47700' }]);
  // Desktop and web: both.
  assert.deepEqual(linksFor(policy({ app_url: 'https://deployments.acme.example' }), 'CHG 2').map((l) => l.url),
    ['http://127.0.0.1:47613/open?id=CHG%202', 'https://deployments.acme.example/#/deployment?id=CHG%202']);
  // Web only.
  assert.deepEqual(linksFor(policy({ app_url: 'https://deployments.acme.example', links: { desktop: false, port: 47613, page: '' } }), 'CHG1').map((l) => l.label), ['Open in the browser']);
  // The Deployments page (drift and digest messages).
  assert.deepEqual(linksFor(policy({ app_url: 'https://deployments.acme.example' })).map((l) => l.url), ['http://127.0.0.1:47613/open?home=1', 'https://deployments.acme.example/#/deployments']);
  // Nothing usable: no buttons.
  assert.deepEqual(linksFor(policy({ app_url: 'http://localhost:3000', links: { desktop: false, port: 47613, page: '' } }), 'CHG1'), []);
});

test('a Teams card carries one button per link, and never an iscdm:// link', async () => {
  const sent: any[] = [];
  const real = globalThis.fetch;
  const proxies = Object.entries(process.env).filter(([k]) => /^(https?|all)_proxy$/i.test(k));
  for (const [k] of proxies) delete process.env[k];
  globalThis.fetch = (async (_u: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response('', { status: 202 }); }) as any;
  try {
    const r = await notify(policy({ app_url: 'https://deployments.acme.example' }), { event: 'planned', runId: 'CHG1', ticket: 'CHG1', title: 'Transform', target: 'acme-qa', actor: 'acme.author', summary: 'Planned.' }, null, { TEAMS_WEBHOOK_URL: 'https://teams.acme.example/hook' });
    assert.deepEqual(r, [{ channel: 'Microsoft Teams', ok: true }]);
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of proxies) process.env[k] = v;
  }
  const actions = sent[0].attachments[0].content.actions;
  assert.deepEqual(actions.map((a: any) => a.title), ['Open in the app', 'Open in the browser']);
  assert.ok(actions.every((a: any) => /^https?:\/\//.test(a.url)));
  assert.ok(!JSON.stringify(sent[0]).includes('iscdm:'));
});

test('a link to the app only ever names a deployment or the Deployments page', () => {
  assert.deepEqual(openTarget('iscdm://deployment?id=CHG0012345'), { id: 'CHG0012345' });
  assert.deepEqual(openTarget('iscdm://deployment/?id=TEST72'), { id: 'TEST72' });
  assert.deepEqual(openTarget('ISCDM://deployments'), { home: true });
  assert.deepEqual(openTarget('id=TEST72'), { id: 'TEST72' });
  assert.deepEqual(openTarget('?home=1'), { home: true });
  for (const bad of ['iscdm://deployment?id=../../x', 'iscdm://settings?x=1', 'iscdm://deployment', 'id=', 'id=a b', 'https://evil.example/?id=X',
    'javascript:alert(1)', `id=${'A'.repeat(81)}`, 'iscdm://deployment?id=%2e%2e']) {
    assert.equal(openTarget(bad), null, bad);
  }
});

test('the team server links to its own address and never to a desktop app', () => {
  const web = { ISCDM_WEB: '1', WEBSITE_URL: 'https://deployments.acme.example' } as NodeJS.ProcessEnv;
  // As installed: no setting needed, and no link to this computer's own address.
  assert.deepEqual(linksFor(policy(), 'CHG1', web), [{ label: 'Open in the browser', url: 'https://deployments.acme.example/#/deployment?id=CHG1' }]);
  // The setting wins when someone gives one.
  assert.deepEqual(linksFor(policy({ app_url: 'https://other.acme.example' }), 'CHG1', web).map((l) => l.url), ['https://other.acme.example/#/deployment?id=CHG1']);
  // The desktop app is unchanged by a WEBSITE_URL left in its environment.
  assert.deepEqual(linksFor(policy(), 'CHG1', { WEBSITE_URL: 'https://deployments.acme.example' } as NodeJS.ProcessEnv).map((l) => l.label), ['Open in the app']);
});

test('an email with nobody to send to is reported, not counted as sent', async () => {
  const r = await notify(policy(), { event: 'planned', runId: 'CHG1', ticket: 'CHG1', summary: 'Planned.' } as any, null, { ISCDM_EMAIL_TRANSPORT: 'json' } as NodeJS.ProcessEnv);
  assert.equal(r.length, 1);
  assert.equal(r[0].channel, 'Email');
  assert.equal(r[0].ok, false);
  assert.match(String(r[0].error), /nobody to send to/);
});
