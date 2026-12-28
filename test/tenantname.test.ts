/** One name for one tenant, however it was typed, and plans that change the same object found quickly. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tenantFromEnv } from '../src/client';
import { OpenPlan, overlapsOf, sharedWith } from '../src/overlaps';
import { apiAddress, sameTenant, tenantWord } from '../src/tenantname';

test('a tenant typed as its address is the same tenant', () => {
  for (const x of ['acme', ' acme ', 'acme.identitynow.com', 'https://acme.identitynow.com/ui', 'acme.api.identitynow.com', 'acme.identitynow-demo.com', 'https://acme.login.sailpoint.example']) {
    assert.equal(tenantWord(x), x.includes('example') ? x : 'acme', x);
  }
  assert.ok(sameTenant('ACME', 'acme.identitynow.com') && !sameTenant('acme', 'acme-qa'));
  assert.equal(apiAddress('acme'), 'https://acme.api.identitynow.com');
  assert.equal(apiAddress('acme.identitynow-demo.com'), 'https://acme.api.identitynow-demo.com');
  const env = (t: string, u = '') => tenantFromEnv('X', { X_TENANT: t, X_BASE_URL: u, X_CLIENT_ID: 'a', X_CLIENT_SECRET: 'b' } as NodeJS.ProcessEnv);
  assert.deepEqual([env('acme.identitynow-demo.com').name, env('acme.identitynow-demo.com').baseUrl], ['acme', 'https://acme.api.identitynow-demo.com']);
  assert.deepEqual([env('Acme QA', 'https://sso.acme.example').name, env('Acme QA', 'https://sso.acme.example').baseUrl], ['Acme QA', 'https://sso.acme.example']);
});

test('plans of one object in one tenant are found, under either name, and in a long list at once', () => {
  const plan = (id: string, target: string, keys: string[], at = 0): OpenPlan => ({ id, ticket: id, target, planned: new Date(1.7e12 + at).toISOString(), state: 'open', deployedAt: null, keys });
  const all = Array.from({ length: 3000 }, (_, i) => plan(`P${i}`, 'acme', Array.from({ length: 30 }, (_x, k) => `ROLE::r ${i} ${k}`), i));
  all.push(plan('A', 'acme', ['ROLE::Same'], 1), plan('B', 'acme.identitynow.com', ['DELETE::ROLE::same'], 2), plan('C', 'acme-qa', ['ROLE::Same'], 3));
  const from = Date.now(), near = sharedWith(all);
  const held = all.map((p) => overlapsOf(p, near(p)));
  assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
  assert.deepEqual(held.flat().map((x) => `${x.id} ${x.kind}`), ['B later', 'A first']);
});
