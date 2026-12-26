import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diffPatch, isMasked, lostSecrets, looksLikeSql, looksSecret, matchEntries, maskedPaths, pathText, secretLists, secretPaths,
  suppliedSecretOps, withoutSecrets,
} from '../src/secrets';
import { ipAllowed, validateExtras } from '../src/extras';
import { isEdgeRefusal } from '../src/client';

const M = '********';
// An Active Directory-like source as the target shows it: secrets masked, one inside a list, not all declared.
const target = () => ({
  name: 'Acme AD', owner: { type: 'IDENTITY', id: 't-own', name: 'test-owner' },
  connectorAttributes: {
    encrypted: 'forestAdminPassword,IQServicePassword',
    forestAdminPassword: M, IQServicePassword: M, password: M, user: 'svc-acme',
    domainSettings: [{ domainDN: 'DC=acme,DC=example', password: M, user: 'svc-dom', port: '389' }],
    pageSize: 500,
  },
  healthy: true, status: 'SOURCE_STATE_HEALTHY',
});
const sandbox = () => ({
  name: 'Acme AD', owner: { type: 'IDENTITY', id: 's-own', name: 'test-owner' },
  connectorAttributes: {
    encrypted: 'forestAdminPassword,IQServicePassword', user: 'svc-acme',
    domainSettings: [{ domainDN: 'DC=acme,DC=example', user: 'svc-dom', port: '636' }],
    pageSize: 1000,
  },
  healthy: false, status: 'SOURCE_STATE_ERROR',
});

test('secrets are found by mask at any depth, and by declared name', () => {
  const t = target();
  assert.ok(isMasked(M) && !isMasked('*******'));
  assert.deepEqual(maskedPaths(t).map(pathText).sort(), ['connectorAttributes.IQServicePassword', 'connectorAttributes.domainSettings[0].password', 'connectorAttributes.forestAdminPassword', 'connectorAttributes.password']);
  assert.equal(secretPaths(t).length, 4);
  assert.deepEqual(secretLists(t).map(pathText), ['connectorAttributes.domainSettings']);
  const clean = withoutSecrets(t) as any;
  assert.equal(clean.connectorAttributes.password, undefined);
  assert.equal(clean.connectorAttributes.domainSettings[0].password, undefined);
  assert.equal(clean.connectorAttributes.user, 'svc-acme');
});

test('the partial update patches inside a secret-holding list by path, never replaces it, never sends a secret', () => {
  const plan = diffPatch(sandbox(), target(), { names: new Set() });
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.keptLists, ['connectorAttributes.domainSettings']);
  const paths = plan.ops.map((o) => o.path).sort();
  assert.deepEqual(paths, ['/connectorAttributes/domainSettings/0/port', '/connectorAttributes/pageSize']);
  assert.ok(!JSON.stringify(plan.ops).includes(M));
  assert.ok(!plan.ops.some((o) => /password/i.test(o.path)));
  // owner differs only by id: same name, nothing to change. Volatile fields ignored.
  assert.ok(!plan.ops.some((o) => o.path.includes('owner') || o.path.includes('healthy') || o.path.includes('status')));
});

test('list entries are matched by identifying field, not position; a new entry needs its secret', () => {
  const s = sandbox();
  s.connectorAttributes.domainSettings = [
    { domainDN: 'DC=new,DC=example', user: 'svc-new', port: '389', password: '' } as any,
    { domainDN: 'DC=acme,DC=example', user: 'svc-dom', port: '389' },
  ];
  const plan = diffPatch(s, target(), { names: new Set(['password']) });
  assert.deepEqual(plan.problems, []);
  const add = plan.ops.find((o) => o.op === 'add')!;
  assert.equal(add.path, '/connectorAttributes/domainSettings/-');
  assert.equal((add.value as any).password, undefined);
  assert.deepEqual(plan.newSecrets.map(pathText), ['connectorAttributes.domainSettings[1].password']);
  // The matched entry (now second in the sandbox) is compared with the target's first: port unchanged, no op.
  assert.ok(!plan.ops.some((o) => o.path === '/connectorAttributes/domainSettings/0/port'));
});

test('entries that cannot be matched for certain are a problem, not a patch', () => {
  const s = sandbox();
  (s.connectorAttributes.domainSettings[0] as any).domainDN = undefined;
  s.connectorAttributes.domainSettings.push({ domainDN: undefined as any, user: 'svc-two', port: '389' });
  const plan = diffPatch(s, target(), { names: new Set(), identity: ['domainDN'] });
  assert.equal(plan.ops.filter((o) => o.path.includes('domainSettings')).length, 0);
  assert.match(plan.problems[0], /can't be matched for certain/);
});

test('a list without secrets is replaced whole; entries only in the target are kept with a note', () => {
  const t: any = { attrs: [{ name: 'a' }, { name: 'b' }] };
  const s: any = { attrs: [{ name: 'a' }] };
  assert.equal(diffPatch(s, t, { names: new Set() }).ops[0].op, 'replace');
  const ts: any = { list: [{ name: 'a', password: M }, { name: 'b', password: M }] };
  const ss: any = { list: [{ name: 'a' }] };
  const p = diffPatch(ss, ts, { names: new Set() });
  assert.equal(p.ops.length, 0);
  assert.match(p.notes[0], /entry b is only in the target and stays/);
});

test('references are compared by name and resolved through the hook', () => {
  const s: any = { owner: { type: 'IDENTITY', id: 's1', name: 'new-owner' } };
  const t: any = { owner: { type: 'IDENTITY', id: 't1', name: 'old-owner' } };
  const plan = diffPatch(s, t, { names: new Set(), ref: (v) => ({ type: v.type, id: 't9', name: v.name }) });
  assert.deepEqual(plan.ops, [{ op: 'replace', path: '/owner', value: { type: 'IDENTITY', id: 't9', name: 'new-owner' } }]);
  const missing = diffPatch(s, t, { names: new Set(), ref: () => null });
  assert.match(missing.problems[0], /new-owner/);
});

test('read-back finds a lost secret; supplied secrets come from typing or an environment variable only', () => {
  const before = secretPaths(target());
  const after: any = target();
  delete after.connectorAttributes.domainSettings[0].password;
  assert.deepEqual(lostSecrets(before, after), ['connectorAttributes.domainSettings[0].password']);
  const needed = [['connectorAttributes', 'password'], ['connectorAttributes', 'domainSettings', 0, 'password']];
  const r = suppliedSecretOps(needed, { 'connectorAttributes.password': 'typed-1' }, { 'connectorAttributes.domainSettings[0].password': 'ACME_DOM_PW' }, { ACME_DOM_PW: 'from-env' });
  assert.deepEqual(r.supplied.map((x) => x.how), ['typed', 'environment']);
  assert.deepEqual(r.missing, []);
  assert.equal(suppliedSecretOps(needed, {}, {}, {}).missing.length, 2);
});

test('matching needs a field that is present and unique on both sides', () => {
  assert.equal(matchEntries([{ name: 'a' }, { name: 'a' }], [{ name: 'a' }]), null);
  assert.deepEqual(matchEntries([{ name: 'B' }], [{ name: 'a' }, { name: 'b' }])!.pairs, [[0, 1]]);
});

test('secret-looking text and SQL are spotted', () => {
  assert.ok(looksSecret('clientSecret', 'abc'));
  assert.ok(!looksSecret('clientSecret', '$.secrets.123'));
  assert.ok(!looksSecret('host', 'hr.acme.example'));
  assert.ok(looksSecret('x', '-----BEGIN RSA PRIVATE KEY-----\nabc'));
  assert.deepEqual(looksLikeSql({ connectorAttributes: { url: 'jdbc:sqlserver://db', getObjectSQL: 'SELECT id FROM users', other: 'select a team' } }).sort(),
    ['connectorAttributes.getObjectSQL', 'connectorAttributes.url']);
});

test('a firewall page is told apart from a SailPoint 403', () => {
  assert.ok(isEdgeRefusal(403, { 'content-type': 'text/html; charset=UTF-8' }, '<!DOCTYPE html><html>'));
  assert.ok(!isEdgeRefusal(403, { 'content-type': 'application/json' }, '{"detailCode":"403 Forbidden"}'));
  assert.ok(!isEdgeRefusal(429, { 'content-type': 'text/html' }, '<html>'));
});

test('extras: features start off, names and addresses are checked', () => {
  const { extras, problems } = validateExtras({ tenant_values: [{ name: 'hr_host', path: '$.connectorAttributes.host', values: { QA: 'hr-qa' } }], secret_env: [{ key: 'SOURCE::A', field: 'connectorAttributes.password', tenant: 'QA', env: 'not ok!' }], network_address: '203.0.113.9' });
  assert.ok(Object.values(extras.features).every((v) => v === false));
  assert.equal(extras.tenant_values[0].name, 'HR_HOST');
  assert.equal(problems.length, 1);
  assert.ok(ipAllowed('203.0.113.9', ['198.51.100.0/24', '203.0.113.0/28']));
  assert.ok(!ipAllowed('203.0.113.99', ['203.0.113.0/28']));
  assert.ok(ipAllowed('10.0.0.5', ['10.0.0.1-10.0.0.9']));
});

test('a Web Services response mapping named password is data, not a secret', () => {
  const names = new Set(['password', 'clientSecret']);
  const src = { connectorAttributes: { password: '********', connectionParameters: [
    { operation: 'Account Aggregation', resMappingObj: { password: '$.pwd', email: '$.mail' } },
  ] } };
  const tgt = { connectorAttributes: { password: '********', connectionParameters: [
    { operation: 'Account Aggregation', resMappingObj: { password: '$.old', email: '$.mail' } },
  ] } };
  const paths = secretPaths(src, names).map(pathText);
  assert.deepEqual(paths, ['connectorAttributes.password']);
  const plan = diffPatch(src, tgt, { names });
  assert.ok(plan.ops.some((o) => o.op === 'replace' && JSON.stringify(o.value).includes('$.pwd')), JSON.stringify(plan.ops));
  assert.deepEqual(plan.newSecrets, []);
  assert.ok(!JSON.stringify(plan.ops).includes('********'));
});

test('a plain password directly in connectorAttributes or a declared list entry still counts', () => {
  const obj = { connectorAttributes: { encrypted: 'domainSettings.password', password: 'x', domainSettings: [{ domainDN: 'DC=acme', password: 'y', map: { password: 'z' } }] } };
  const paths = secretPaths(obj, new Set(['password'])).map(pathText).sort();
  assert.deepEqual(paths, ['connectorAttributes.domainSettings[0].password', 'connectorAttributes.password']);
});

test('a single Exchange entry on each side is paired even without a name field', () => {
  const s = { connectorAttributes: { exchangeSettings: [{ user: 'svc', password: M, ExchHost: ['ex2.acme.example'] }] } };
  const t = { connectorAttributes: { exchangeSettings: [{ user: 'svc', password: M, ExchHost: ['ex1.acme.example'] }] } };
  const plan = diffPatch(s, t, { names: new Set(['password']) });
  assert.deepEqual(plan.problems, []);
  assert.ok(plan.ops.some((o) => o.path === '/connectorAttributes/exchangeSettings/0/ExchHost'), JSON.stringify(plan.ops));
  assert.ok(!JSON.stringify(plan.ops).includes(M));
});
