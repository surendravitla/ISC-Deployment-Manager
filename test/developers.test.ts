/** Two or more people changing the same object: nobody loses the other's work without a word. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

const KEY = 'ROLE::Acme Clerk';
const role = (description: string, enabled: boolean) => ({ name: 'Acme Clerk', description, enabled, accessProfiles: [], entitlements: [] });

test('two people change the same role: the second is stopped, sees only their own change after planning again, and is told when they would undo the first', async () => {
  const env = await setup();
  try {
    const plan = async (id: string, object: Record<string, unknown>) => {
      env.sbx.add(item('ROLE', 'Acme Clerk', object, 'S-R'));
      writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 } }));
      process.env.ISCDM_POLICY = 'policy.json';
      writeFileSync('select.txt', `${KEY}\n`);
      assert.equal(await cli('export', '--out', `${id}.json`, '--select', 'select.txt'), 0);
      // B means it: on or off as in the sandbox, which the author chooses.
      writeFileSync(`${id}.json`, JSON.stringify({ ...JSON.parse(readFileSync(`${id}.json`, 'utf8')), workflowState: 'follow' }));
      assert.equal(await cli('plan', '--bundle', `${id}.json`, '--run', `runs/${id}`, '--ticket', id, '--author', `dev-${id}`), 0);
      return JSON.parse(readFileSync(`runs/${id}/plan.json`, 'utf8'));
    };
    const go = async (id: string) => { assert.equal(await cli('approve', '--run', `runs/${id}`, '--approver', 'approver'), 0); return cli('apply', '--run', `runs/${id}`, '--actor', 'deployer'); };
    env.prd.add(item('ROLE', 'Acme Clerk', role('as it was', false), 'P-R'));
    // Both start from the same copy: A changes the description, B switches it on.
    await plan('A', role('better words', false));
    await plan('B', role('as it was', true));
    assert.equal(await go('A'), 0);
    assert.equal(await cli('verify', '--run', 'runs/A', '--actor', 'deployer'), 0);
    assert.equal(await go('B'), 1, 'the role changed after B planned');
    assert.equal((env.prd.objects[KEY].object as any).enabled, false, 'nothing was written');
    // Planned again from the old copy, B would put the old description back: said, with whose it is.
    const old = await plan('B2', role('as it was', true));
    const said = old.cautions.map((c: any) => c.text).join('\n');
    assert.match(said, /ROLE::Acme Clerk: this takes back what A \(by dev-A\) deployed at \d{4}-\d\d-\d\d \d\d:\d\d UTC: Description\./);
    assert.doesNotMatch(said, /enabled/);
    // With A's change brought in, only B's own is left.
    const both = await plan('B3', role('better words', true));
    assert.deepEqual([both.modifies[KEY].map((c: any) => c.path), both.cautions.filter((c: any) => c.id.startsWith('takes-back'))], [['enabled'], []]);
    assert.equal(await go('B3'), 0);
    assert.deepEqual([(env.prd.objects[KEY].object as any).description, (env.prd.objects[KEY].object as any).enabled], ['better words', true]);
    // A can't roll back over B's newer change without being told.
    assert.notEqual(await cli('rollback', '--run', 'runs/A', '--actor', 'deployer', '--reason', 'x'), 0);
    assert.equal((env.prd.objects[KEY].object as any).enabled, true, 'nothing was undone');
    assert.match(readFileSync('runs/A/audit.jsonl', 'utf8'), /"rollback-asked".*changedSince/, 'the attempt stands in the record');
    assert.equal(await cli('rollback', '--run', 'runs/A', '--actor', 'deployer', '--reason', 'x', '--undo-later'), 0);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});
