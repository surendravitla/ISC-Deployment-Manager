/** Every call the app makes by name is one SailPoint's SDK makes with the same method: a wrong one is only refused on a real tenant. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare } from '../src/drift';
import { matcher } from '../src/extras';
import { loadRules } from '../src/platform';
import { normalize, withoutAddedLater } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';

const root = join(__dirname, '..', '..');
const plain = (p: string) => p.replace(/\{[^}]+\}/g, '{}').split('?')[0];
/** Calls SailPoint's command line and documentation use that its SDK doesn't have. */
const NOT_IN_SDK = new Set(['GET custom_connectors', 'POST custom_connectors', 'DELETE custom_connector', 'POST custom_connector_version', 'GET connector_rule_draft']);

test("methods and addresses match SailPoint's SDK", () => {
  const dist = join(root, 'node_modules', 'sailpoint-api-client', 'dist');
  const sdk = new Set<string>();
  for (const d of readdirSync(dist)) {
    const f = join(dist, d, 'api.js');
    if (!existsSync(f)) continue;
    for (const m of readFileSync(f, 'utf8').matchAll(/localVarPath = "([^"]+)"[\s\S]*?method: '(\w+)'/g)) sdk.add(`${m[2]} ${plain(m[1])}`);
  }
  assert.ok(sdk.size > 500);
  const endpoints = (loadRules() as unknown as { endpoints: Record<string, string[]> }).endpoints;
  const used = new Set<string>();
  for (const f of readdirSync(join(root, 'src')).filter((x) => x.endsWith('.ts'))) {
    const t = readFileSync(join(root, 'src', f), 'utf8');
    for (const m of t.matchAll(/callNamed(?:<[^(]*>)?\([^,]+,\s*(?:`[^`]*`|'[^']*'|[^,]+),\s*'(\w+)',\s*'(\w+)'/g)) used.add(`${m[1]} ${m[2]}`);
    for (const m of t.matchAll(/(?:getNamed|listNamed)(?:<[^(]*>)?\([^,]+,\s*(?:`[^`]*`|'(?:\\'|[^'])*'|[^,]+),\s*'(\w+)'/g)) used.add(`GET ${m[1]}`);
  }
  assert.ok(used.size > 50);
  const wrong = [...used].filter((u) => !NOT_IN_SDK.has(u)).filter((u) => {
    const [method, name] = u.split(' ');
    return !(endpoints[name] ?? []).some((p) => sdk.has(`${method} ${plain(p)}`));
  });
  assert.deepEqual(wrong, []);
});

test('objects named under Never export and Never deploy: any case, * for any text, everything else as typed', () => {
  const m = matcher(['TRANSFORM::Test*', 'WORKFLOW::Old (1)']);
  assert.deepEqual(['TRANSFORM::test A', 'TRANSFORM::My Test', 'WORKFLOW::old (1)', 'WORKFLOW::Old 1', 'RULE::Test A'].map(m), [true, false, true, false, false]);
  assert.equal(matcher([])('TRANSFORM::A'), false);
});

test('what SailPoint adds to a source by itself later is no change; the same setting changed by someone is', () => {
  const src = (more: object) => ({ 'SOURCE::A': { name: 'A', connectorAttributes: { url: 'x', ...more } } });
  const added = compare(src({}), withoutAddedLater(src({}), src({ healthCheckTimeout: 30 })));
  assert.deepEqual(added.changed, {});
  const changed = compare(src({ healthCheckTimeout: 30 }), withoutAddedLater(src({ healthCheckTimeout: 30 }), src({ healthCheckTimeout: 60 })));
  assert.deepEqual(changed.changed['SOURCE::A'].map((c) => c.path), ['connectorAttributes.healthCheckTimeout']);
  const old = normalize({ objects: [item('MACHINE_CLASSIFICATION', 'A', { sourceId: '1', enabled: true })] } as any);
  assert.deepEqual(old, normalize({ objects: [item('MACHINE_CLASSIFICATION', 'A', { enabled: true })] } as any));
});
