/** Values SailPoint updates by itself are neither drift nor copied between tenants. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IscClient } from '../src/client';
import { compare } from '../src/drift';
import { importConfig } from '../src/spimport';
import { ExportDoc, normalize } from '../src/spconfig';
import { setup } from './helpers';

const source = (attrs: Record<string, unknown>) => ({ self: { type: 'SOURCE', id: 's1', name: 'Entra' }, object: { id: 's1', name: 'Entra', connectorAttributes: attrs } });
const profile = (count: number) => ({ self: { type: 'IDENTITY_PROFILE', id: 'p1', name: 'Consultants' }, object: { id: 'p1', name: 'Consultants', identityCount: count } });

test('aggregation bookmarks and identity counts are not changes', () => {
  const before: ExportDoc = { objects: [
    source({ pageSize: 100, cloudCacheUpdate: 1765700000000, userDeltaToken: 'a1', groupsDeltaToken: 'g1', directoryRolesDeltaToken: 'd1' }),
    profile(120),
  ] };
  const after: ExportDoc = { objects: [
    source({ pageSize: 100, cloudCacheUpdate: 1765800000000, userDeltaToken: 'a2', groupsDeltaToken: 'g2', directoryRolesDeltaToken: 'd2' }),
    profile(131),
  ] };
  const res = compare(normalize(before), normalize(after));
  assert.deepEqual(res.changed, {});
});

test('a real change next to them is still found', () => {
  const before: ExportDoc = { objects: [source({ pageSize: 100, cloudCacheUpdate: 1, userDeltaToken: 'a1' })] };
  const after: ExportDoc = { objects: [source({ pageSize: 250, cloudCacheUpdate: 2, userDeltaToken: 'a2' })] };
  const res = compare(normalize(before), normalize(after));
  assert.deepEqual(res.changed['SOURCE::Entra'].map((c) => c.path), ['connectorAttributes.pageSize']);
});

test('a deploy never copies them to the target', async () => {
  const env = await setup();
  try {
    const doc: ExportDoc = { objects: [{
      self: { type: 'SOURCE', id: 'SBX-HR', name: 'HR' },
      object: { id: 'SBX-HR', name: 'HR', connectorAttributes: { pageSize: 500, cloudCacheUpdate: 1765700000000, userDeltaToken: 'sandbox-token' } },
    }] };
    await importConfig(IscClient.fromEnv('ISC_DST'), doc, { name: 'run-state test' });
    const attrs = env.prd.objects['SOURCE::HR'].object!.connectorAttributes;
    assert.equal(attrs.pageSize, 500);
    assert.ok(!('userDeltaToken' in attrs), 'delta token was copied');
    assert.ok(!('cloudCacheUpdate' in attrs), 'cache bookmark was copied');
  } finally {
    await env.stop();
  }
});
