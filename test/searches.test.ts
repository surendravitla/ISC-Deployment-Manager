/** A plan of many access objects stays within its searches: owners and entitlements are looked up together. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { Run } from '../src/run';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

test('40 changed access profiles: owners and entitlements in a few searches, impact counted up to the limit, the rest listed', async () => {
  const env = await setup();
  const { sbx, prd } = env;
  try {
    sbx.add(item('SOURCE', 'AD', {}, 'SBX-AD'));
    const prdAd = prd.objects['SOURCE::AD'].self!.id!;
    const keys: string[] = [];
    for (let i = 0; i < 40; i++) {
      const n = String(i).padStart(2, '0');
      prd.entitlements.push({ id: `PRD-E${n}`, name: `Group ${n}`, source: 'AD' }, { id: `PRD-F${n}`, name: `Extra ${n}`, source: 'AD' });
      prd.addIdentity(`own${n}`, `Acme Owner ${n}`, 'Employees', { name: `Acme Owner ${n}` });
      const owner = { type: 'IDENTITY', id: `SBX-O${n}`, name: `Acme Owner ${n}` };
      const base = { description: 'x', enabled: true, requestable: true, owner };
      sbx.add(item('ACCESS_PROFILE', `ZZ AP ${n}`, { ...base, source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' },
        entitlements: [{ type: 'ENTITLEMENT', id: `SBX-E${n}`, name: `Group ${n}` }, { type: 'ENTITLEMENT', id: `SBX-F${n}`, name: `Extra ${n}` }] }));
      prd.add(item('ACCESS_PROFILE', `ZZ AP ${n}`, { ...base, owner: { ...owner, id: `own${n}` }, source: { type: 'SOURCE', id: prdAd, name: 'AD' },
        entitlements: [{ type: 'ENTITLEMENT', id: `PRD-E${n}`, name: `Group ${n}` }] }));
      keys.push(`ACCESS_PROFILE::ZZ AP ${n}`);
    }
    // Ten more whose owner and entitlement are missing in the target: found missing once, not searched again one by one.
    for (let i = 40; i < 50; i++) {
      const owner = { type: 'IDENTITY', id: `SBX-O${i}`, name: `Acme Gone ${i}` };
      sbx.add(item('ACCESS_PROFILE', `ZZ AP ${i}`, { description: 'x', enabled: true, requestable: true, owner, source: { type: 'SOURCE', id: 'SBX-AD', name: 'AD' },
        entitlements: [{ type: 'ENTITLEMENT', id: `SBX-M${i}`, name: `Missing ${i}` }] }));
      keys.push(`ACCESS_PROFILE::ZZ AP ${i}`);
    }
    writeFileSync('policy.json', JSON.stringify({ max_searches_per_plan: 30 }));
    writeFileSync('select.txt', keys.join('\n') + '\n');
    assert.equal(await cli('export', '--out', 'big.json', '--select', 'select.txt'), 0);
    const before = prd.calls.filter((c) => c.startsWith('POST /search/v1')).length;
    await cli('plan', '--bundle', 'big.json', '--run', 'runs/BIG', '--ticket', 'BIG', '--author', 'test-author');
    const searches = prd.calls.filter((c) => c.startsWith('POST /search/v1')).length - before;
    const kinds = prd.searches.reduce((m: Record<string, number>, q) => { const k = q.replace(/"[^"]*"/g, '""').slice(0, 70); m[k] = (m[k] ?? 0) + 1; return m; }, {});
    const single = prd.searches.filter((q) => /^(identities|entitlements): /.test(q) && !q.includes(' OR ') && !q.includes('@access')).length;
    assert.ok(single <= 2, `one-by-one lookups: ${single} ${JSON.stringify(kinds)}`);
    // The checks before the budget, and one search for every 40 entitlements to see which names are there twice.
    assert.ok(searches <= 30 + 13, `searches in the target: ${searches} ${JSON.stringify(kinds)}`);

    const plan = new Run('runs/BIG').load('plan.json');
    const findings = plan.analysis?.findings ?? [];
    const missing = findings.filter((f: { level: string; message: string }) => f.level === 'blocker' && /Acme Gone|Missing \d/.test(f.message)).length;
    assert.equal(missing, 20, 'the 10 missing owners and 10 missing entitlements are blockers');
    assert.ok(!findings.some((f: { level: string; message: string }) => f.level === 'blocker' && /Acme Owner|Group \d|Extra \d/.test(f.message)),
      'every owner and entitlement that exists is found');
    assert.ok(findings.some((f: { message: string }) => /reached its limit of 30 searches/.test(f.message)), JSON.stringify(findings.map((f: { message: string }) => f.message)));
    const rows = plan.analysis?.access ?? [];
    const counted = rows.filter((r: { holders?: number }) => typeof r.holders === 'number').length;
    const listed = rows.filter((r: { note?: string }) => /^Not counted: this plan reached its limit/.test(r.note ?? '')).length;
    assert.ok(counted > 0 && listed > 0 && counted + listed >= 40, `counted ${counted}, listed ${listed}`);
  } finally {
    await env.stop();
  }
});
