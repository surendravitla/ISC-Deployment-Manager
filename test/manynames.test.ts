/** Large tenants: hundreds of names that hold the one that is meant, and more than one page of everything. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { linesOnce, saidOnce } from '../src/planchecks';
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

test('the same caution about many objects is said once, with how many and some of the names', () => {
  const about = (k: string, t: string) => ({ id: `members:${k}`, key: k, text: `${k}${t}` });
  const keys = Array.from({ length: 300 }, (_, i) => `GOVERNANCE_GROUP::Acme ${i + 1}`);
  const out = saidOnce([...keys.map((k) => about(k, ' is new in acme and gets no members.')), about('ROLE::One', ' is new in acme and gets no members.'), about('ROLE::Two', ': something else.')]);
  assert.equal(out.length, 2);
  assert.equal(out[0].text, '301 objects (GOVERNANCE_GROUP::Acme 1, GOVERNANCE_GROUP::Acme 2, GOVERNANCE_GROUP::Acme 3, GOVERNANCE_GROUP::Acme 4, GOVERNANCE_GROUP::Acme 5 and 296 more). Each of them is new in acme and gets no members.');
  assert.equal(out[0].keys!.length, 301);
  const lines = linesOnce([...keys.slice(0, 5).map((k) => `${k}: only acme has x. It stays.`), 'a line of its own'], keys);
  assert.deepEqual([lines.length, lines[0].slice(0, 9), /For each of them: only acme has x/.test(lines[0]), lines[1]], [2, '5 objects', true, 'a line of its own']);
});

test('cautions of one kind that differ only in where it stands are one line, with the place for each object', () => {
  const end = 'SailPoint does not export secrets. Enter them again in acme after the deployment.';
  const wf = (n: number, steps: string) => ({ id: `secrets:WORKFLOW::W${n}`, key: `WORKFLOW::W${n}`, text: `WORKFLOW::W${n} has ${steps.includes(',') ? '2 fields that hold secrets' : 'a field that holds a secret'} (${steps}). ${end}` });
  const all = [wf(1, 'steps.A.x'), wf(2, 'steps.B.x, steps.C.x'), wf(3, 'steps.D.x'), wf(4, 'steps.E.x')];
  const [one, ...more] = saidOnce(all);
  assert.deepEqual([more.length, one.text, one.keys!.length, one.each!.slice(0, 2)], [0, `4 objects (WORKFLOW::W1, WORKFLOW::W2, WORKFLOW::W3, WORKFLOW::W4). Each of them has fields that hold secrets. ${end}`, 4, ['WORKFLOW::W1: steps.A.x', 'WORKFLOW::W2: steps.B.x, steps.C.x']]);
  assert.equal(saidOnce(all.slice(0, 3)).length, 3);
  const api = (n: number) => `WORKFLOW::W${n} calls the Beta, V3 or a yearly API (/v3/x${n}) in step "S${n}". SailPoint switches them off.`;
  assert.deepEqual(linesOnce([1, 2, 3, 4].map(api), [1, 2, 3, 4].map((n) => `WORKFLOW::W${n}`)), ['4 objects (WORKFLOW::W1, WORKFLOW::W2, WORKFLOW::W3, WORKFLOW::W4). Each of them calls the Beta, V3 or a yearly API. SailPoint switches them off.']);
  const own = (n: number) => ({ id: `same-values:WORKFLOW::W${n}`, key: `WORKFLOW::W${n}`, text: `WORKFLOW::W${n} is new in acme. It still has the sandbox value for definition.url (https://x${n}.acme.example/a). If acme needs a different value, enter it under Settings, Values per tenant, then plan again.` });
  const values = saidOnce([1, 2, 3, 4].map(own))[0];
  assert.match(values.text, /Each of them is new in acme and still has values of the sandbox\. If acme needs a different value, enter it under Settings, Values per tenant, then plan again\.$/);
  assert.equal(values.each![0], 'WORKFLOW::W1: definition.url (https://x1.acme.example/a)');
});
