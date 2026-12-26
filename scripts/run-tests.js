// Runs the compiled tests one file at a time. Lists the files itself so it works on Windows and on
// Node.js 20, where `node --test` doesn't expand wildcards.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = join(__dirname, '..', 'build-test', 'test');
const files = readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => join(dir, f));
// The tests never ask GitHub for the latest release; the one test of that check supplies its own answer.
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], { stdio: 'inherit', env: { ...process.env, ISCDM_UPDATE_CHECK: 'off' } });
process.exit(r.status ?? 1);
