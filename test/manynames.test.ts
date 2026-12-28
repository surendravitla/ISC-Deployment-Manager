/** Large tenants: hundreds of names that hold the one that is meant, and more than one page of everything. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

test('an entitlement and an owner are found among hundreds of longer names that hold theirs, and nobody else is counted', async () => {
  const env = await setup();
  const { sbx, prd } = env;
  const own = (id: string) => ({ type: 'IDENTITY', id, name: 'Acme Admin' });
  const src = (id: string) => ({ type: 'SOURCE', id, name: 'AD' });
  try {
    sbx.add(item('SOURCE', 'AD', {}, 'SBX-AD'));
    for (let i = 1; i <= 600; i++) {
      prd.addIdentity(`a${String(i).padStart(4, '0')}`, `Acme Admin ${i}`, 'Employees', { name: `Acme Admin ${i}` });
      prd.entitlements.push({ id: `e${String(i).padStart(4, '0')}`, name: `Acme Reader ${i}`, source: 'AD' });
    }
    prd.addIdentity('zz-owner', 'Acme Admin', 'Employees', { name: 'Acme Admin' });
    prd.entitlements.push({ id: 'zz-ent', name: 'Acme Reader', source: 'AD' });
    const ap = (id: string, owner: string, source: string, ent: string) => item('ACCESS_PROFILE', 'Acme Read', { name: 'Acme Read', enabled: true, owner: own(owner), source: src(source), entitlements: [{ type: 'ENTITLEMENT', id: ent, name: 'Acme Reader' }] }, id);
    sbx.add(ap('AP-S', 'SBX-O', 'SBX-AD', 'SBX-E'));
    writeFileSync('select.txt', 'ACCESS_PROFILE::Acme Read\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/N1', '--ticket', 'N1', '--author', 'author'), 0);
    const p = JSON.parse(readFileSync('runs/N1/plan.json', 'utf8'));
    assert.doesNotMatch(JSON.stringify([p.cautions, p.analysis]), /isn't in acme|doesn't exist|entitlements named|More than one identity/);
    assert.equal(await cli('approve', '--run', 'runs/N1', '--approver', 'approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/N1', '--actor', 'deployer'), 0);
    const made = prd.objects['ACCESS_PROFILE::Acme Read'].object as any;
    assert.deepEqual([made.owner.id, made.entitlements[0].id], ['zz-owner', 'zz-ent']);
    // One that is not there is still said, however many longer names hold it.
    prd.entitlements.pop();
    delete prd.objects['ACCESS_PROFILE::Acme Read'];
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/N2', '--ticket', 'N2', '--author', 'author'), 1);
    assert.match(JSON.parse(readFileSync('runs/N2/plan.json', 'utf8')).blockers.join('|'), /Needs entitlement "Acme Reader"/);
  } finally {
    await env.stop();
  }
});
