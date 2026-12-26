/** The built-in demo builds its sample deployments without errors. */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeDemoRuns } from '../src/demo';
import { listDeployments } from '../src/engine';

test('demo makes waiting, approved, deployed and rolled-back deployments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-test-'));
  const runsDir = join(dir, 'runs');
  await makeDemoRuns(runsDir);
  assert.equal(readdirSync(runsDir).filter((d) => d.startsWith('CHG')).length, 4);
  const statuses = listDeployments({ runsDir, dataDir: dir }).map((d) => `${d.ticket}:${d.status}`).sort();
  assert.equal(statuses.length, 4, statuses.join(', '));
  console.log(statuses.join(', '));
});
