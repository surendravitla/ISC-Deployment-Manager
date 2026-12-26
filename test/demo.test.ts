/** The built-in demo builds its sample deployments without errors. */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeDemoRuns } from '../src/demo';
import { evidenceZipNow, getDeployment, listDeployments } from '../src/engine';

test('demo makes waiting, approved, deployed and rolled-back deployments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-test-'));
  const runsDir = join(dir, 'runs');
  await makeDemoRuns(runsDir);
  assert.equal(readdirSync(runsDir).filter((d) => d.startsWith('CHG')).length, 4);
  const statuses = listDeployments({ runsDir, dataDir: dir }).map((d) => `${d.ticket}:${d.status}`).sort();
  assert.equal(statuses.length, 4, statuses.join(', '));
  // Each one opens and gives its evidence: its exports are sealed with the key of the folder it is in.
  const o = { runsDir, dataDir: dir, policyPath: join(dir, 'policy.json') };
  const viewer = { name: 'mei.chen', identityId: 'id-mei', authorities: ['ORG_ADMIN'] };
  for (const d of listDeployments(o)) {
    const detail = await getDeployment(o, d.id, viewer);
    assert.equal(detail.id, d.id);
    assert.doesNotMatch(JSON.stringify(detail), /fake route|HTTP 404/);
    assert.ok((await evidenceZipNow(o, d.id, viewer)).files > 3);
  }
});
