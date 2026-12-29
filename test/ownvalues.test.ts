/** What belongs to the sandbox stays there: addresses, accounts, passwords and the address of its tenant. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { SpItem } from '../src/spconfig';
import { leftFromSandbox, ownFields } from '../src/ownvalues';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

const crm = (host: string, user: string, description: string) => ({ name: 'Acme CRM', connector: 'jdbc', connectorName: 'JDBC', features: [], description, connectorAttributes: { url: `jdbc:oracle:thin:@${host}:1521/x`, user, password: 'x', fetchSize: description === 'new' ? 500 : 100 } });

test('production keeps its own address and account when something else of the source is deployed; asked for, they are replaced and high risk', async () => {
  const env = await setup();
  try {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { source_route: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    env.sbx.add(item('SOURCE', 'Acme CRM', crm('crm-dev.acme.com', 'svc_dev', 'new'), 'S1'));
    env.prd.add(item('SOURCE', 'Acme CRM', crm('crm.acme.com', 'svc_prod', 'old'), 'P1'));
    writeFileSync('select.txt', 'SOURCE::Acme CRM\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    const plan = async (id: string, ...more: string[]) => { assert.equal(await cli('plan', '--bundle', 'b.json', '--run', `runs/${id}`, '--ticket', id, '--author', 'a', ...more), 0); return JSON.parse(readFileSync(`runs/${id}/plan.json`, 'utf8')); };
    const p = await plan('O1');
    assert.deepEqual(p.modifies['SOURCE::Acme CRM'].map((c: any) => c.path), ['connectorAttributes.fetchSize', 'description']);
    assert.equal(p.keptOwn, 2);
    assert.match(p.kept.join('\n'), /SOURCE::Acme CRM: acme keeps its own url \(jdbc:oracle:thin:@crm\.acme\.com:1521\/x; the sandbox has .*crm-dev.*\), user \(svc_prod; the sandbox has svc_dev\)/);
    assert.equal(await cli('approve', '--run', 'runs/O1', '--approver', 'b'), 0);
    assert.equal(await cli('apply', '--run', 'runs/O1', '--actor', 'c'), 0);
    assert.equal(await cli('verify', '--run', 'runs/O1', '--actor', 'c'), 0);
    const now = env.prd.objects['SOURCE::Acme CRM'].object as any;
    assert.deepEqual([now.connectorAttributes.user, now.connectorAttributes.url, now.connectorAttributes.fetchSize, now.description], ['svc_prod', 'jdbc:oracle:thin:@crm.acme.com:1521/x', 500, 'new']);
    const q = await plan('O2', '--replace-own');
    assert.deepEqual(q.modifies['SOURCE::Acme CRM'].map((c: any) => c.path), ['connectorAttributes.url', 'connectorAttributes.user']);
    assert.equal(q.risk.level, 'high');
    assert.match(q.cautions.map((c: any) => c.text).join('\n'), /this replaces acme's own url \(.*crm\.acme\.com.* becomes .*crm-dev.*\)/);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});

test('inside lists the same entry is meant, whatever its place, and only what differs by tenant is kept', () => {
  const ad = (domains: object[]): SpItem => ({ version: 1, self: { type: 'SOURCE', name: 'AD' }, object: { connectorAttributes: { pageSize: 10, domainSettings: domains } } });
  const dev = ad([{ domainDN: 'DC=a', servers: ['dc1.dev.acme.com'], user: 'a-dev', disablePooling: true }, { domainDN: 'DC=b', servers: ['dc2.dev.acme.com'], user: 'b' }]);
  const prod = ad([{ domainDN: 'DC=b', servers: ['dc2.acme.com'], user: 'b' }, { domainDN: 'DC=a', servers: ['dc1.acme.com'], user: 'a-prod', disablePooling: false }]);
  assert.deepEqual(ownFields(dev, prod, new Set()).map((f) => [f.path.join('.'), f.to]), [
    ['connectorAttributes.domainSettings.0.servers', 'dc1.acme.com'], ['connectorAttributes.domainSettings.0.user', 'a-prod'], ['connectorAttributes.domainSettings.1.servers', 'dc2.acme.com']]);
  // One entry on each side is the same one, also when the address is all it has.
  const hook = (url: string): SpItem => ({ version: 1, self: { type: 'SOURCE', name: 'H' }, object: { connectorAttributes: { list: [{ url }] } } });
  assert.equal(ownFields(hook('https://dev.acme.com'), hook('https://acme.com'), new Set()).length, 1);
  assert.equal(ownFields(dev, prod, new Set(['$.connectorAttributes.domainSettings[0].user'])).length, 2, 'a value given for this tenant is left to that value');
});

test('the address of the sandbox tenant and a password in code are found anywhere in an object', () => {
  const of = (type: string, object: object): SpItem => ({ version: 1, self: { type, name: 'X' }, object: object as any });
  const say = (it: SpItem) => leftFromSandbox([it], ['acme-sb', 'acme'], 'acme').map((x) => x.id.split(':')[0]);
  assert.deepEqual(say(of('TRANSFORM', { attributes: { value: 'https://acme-sb.identitynow.com/ui' } })), ['sandbox-address']);
  assert.deepEqual(say(of('FORM_DEFINITION', { formElements: [{ config: { description: 'See https://acme-sb.api.identitynow.com/x' } }] })), ['sandbox-address']);
  assert.deepEqual(say(of('TRANSFORM', { attributes: { value: 'https://acme.identitynow.com and my-acme-sb.identitynow.com.example, acme-sb' } })), [], 'its own address, another name that ends the same, and the bare word');
  assert.deepEqual(say(of('CONNECTOR_RULE', { sourceCode: { script: 'String password = "Summer2026!";' } })), ['code-password']);
  assert.deepEqual(say(of('CONNECTOR_RULE', { sourceCode: { script: 'String password = ""; String token = config.get("token");' } })), []);
});

test('addresses inside code, bodies and texts: told when the ones of the target would go, or when a test system comes along', async () => {
  const { addressesInside } = await import('../src/ownvalues');
  const rule = (script: string): SpItem => ({ version: 1, self: { type: 'CONNECTOR_RULE', name: 'R' }, object: { sourceCode: { version: '1.0', script } } });
  const say = (mine: SpItem, theirs: SpItem[], tenant = 'acme', stage = 'production') => addressesInside([mine], { objects: theirs } as any, tenant, stage, new Set()).map((x) => x.text).join('\n');
  assert.match(say(rule('get("https://hr2.acme.test/x"); // new'), [rule('get("https://hr.acme.com/x");')]), /other ones in acme: hr\.acme\.com there now, hr2\.acme\.test after this/);
  assert.equal(say(rule('get("https://hr.acme.com/x"); // new'), [rule('get("https://hr.acme.com/x");')]), '');
  assert.match(say(rule('get("https://hr-dev.acme.com/x");'), []), /address of a test system to acme.*hr-dev\.acme\.com/);
  assert.match(say(rule('mail("ops-uat@acme.com");'), []), /ops-uat@acme\.com/);
  assert.equal(say(rule('get("https://hr-dev.acme.com/x");'), [], 'acme-dev', 'Test'), '', 'going to a test tenant');
  assert.equal(say(rule('see https://developer.acme.com/help and https://latest.acme.com'), []), '', 'words that only begin the same');
});
