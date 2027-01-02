import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CANT, FOUND, needsAttention } from '../src/proof';

const root = join(__dirname, '..', '..'), FILES = ['planchecks', 'analysis', 'coverage', 'ownvalues', 'objectapi', 'rename', 'technames', 'names', 'pipeline', 'owners'];
const read = (f: string) => readFileSync(join(root, 'src', `${f}.ts`), 'utf8');
/** What is only good to know: it asks for nothing and raises no risk. A new point has to be put on this list or into proof.ts. */
const GOOD = ['allowance:', 'same-number:', 'connector-build:', 'connector-version:', 'hub:', 'level-unchecked:', 'line', 'name-cloud:', 'priority:', 'read-only', 'removed-from-git', 'rename-rule', 'rename-technical', 'source-route:', 'trigger:', 'wf-off:', 'workflow-state:', 's-rule-name', 's-sample', 's-wf-steps'];

test('each point of a plan is either found, can not be checked, or only good to know', () => {
  const ids = new Set<string>();
  for (const f of FILES) for (const m of read(f).matchAll(/\bid: *(?:`([a-z][^`$]*)|'([a-z][^']*)')/g)) ids.add(m[1] ?? m[2]);
  assert.ok(ids.size > 60);
  assert.deepEqual([...ids].filter((x) => !needsAttention(x) && !GOOD.some((g) => x.startsWith(g))), []);
  assert.deepEqual(Object.keys(FOUND).filter((x) => x in CANT), []);
});

test('no point is a guess: none says might, could, probably or looks like', () => {
  const bad: string[] = [];
  for (const f of [...FILES, 'proof', 'priority', 'governance', 'approver']) for (const [i, line] of read(f).split('\n').entries()) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line) || !/\bid: *[`']|message: *[`']|text: *[`']/.test(line)) continue;
    for (const t of line.match(/`[^`]*`|'[^']*'|"[^"]*"/g) ?? []) if (/\b(might|probably|likely|looks like|could (?!not)|may (?!be held|have \$))/i.test(t)) bad.push(`${f}.ts:${i + 1} ${t.slice(0, 160)}`);
  }
  assert.deepEqual(bad, []);
});

test('every step in the activity of a deployment has words of its own, on the page and in the report', () => {
  const events = new Set(['engine', 'lifecycle', 'pipeline', 'cli'].flatMap((f) => [...read(f).matchAll(/\.audit\('([a-z-]+)'/g)].map((m) => m[1])));
  for (const f of [read('report'), readFileSync(join(root, 'ui', 'src', 'app', 'deployments', 'deployments.utils.ts'), 'utf8')])
    assert.deepEqual([...events].filter((e) => !f.includes(`'${e}':`) && !new RegExp(`[ {]${e}:`).test(f)), []);
});
