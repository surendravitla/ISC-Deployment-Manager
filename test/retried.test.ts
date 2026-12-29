/** A write whose answer got lost is never sent a second time: that would make two of the object. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

test('SailPoint makes a role and the answer gets lost: one role, the deploy pauses, and going on finds it', async () => {
  const { sbx, prd } = env;
  const owner = { type: 'IDENTITY', id: 'u1', name: 'Acme User 1' };
  for (const n of ['Acme One', 'Acme Two']) sbx.add(item('GOVERNANCE_GROUP', n, { name: n, description: n, owner }, `S-${n}`));
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0 } }));
  writeFileSync('select.txt', 'GOVERNANCE_GROUP::*\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/R1', '--ticket', 'R1', '--title', 'R1', '--author', 'a', '--canaries', 'canaries.txt'), 0);
  const real = (prd as any).handle.bind(prd);
  let lost = 0, posts = 0;
  (prd as any).handle = async (req: any, res: any) => {
    if (req.method === 'POST' && /^\/workgroups\/v1$/.test(req.url)) {
      posts++;
      if (!lost++) {
        // Done in the tenant, and the connection breaks before the answer.
        const end = res.end.bind(res);
        res.writeHead = () => res; res.end = () => { req.socket.destroy(); void end; return res; };
      }
    }
    return real(req, res);
  };
  await cli('apply', '--run', 'runs/R1', '--actor', 'd');
  assert.equal(posts, 1, 'not sent again');
  assert.equal(await cli('apply', '--run', 'runs/R1', '--actor', 'd'), 0);
  const names = Object.values(prd.objects).map((x: any) => x.self?.name).filter((n: string) => /^Acme (One|Two)$/.test(n)).sort();
  assert.deepEqual(names, ['Acme One', 'Acme Two']);
  assert.equal(posts, 2, 'the one that was made is found in the tenant, not made again');
});
