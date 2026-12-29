/** Every call the app makes by name is one SailPoint's SDK makes with the same method: a wrong one is only refused on a real tenant. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare } from '../src/drift';
import { matcher } from '../src/extras';
import { cannotPutBack, planCounts } from '../src/pipeline';
import { Run } from '../src/run';
import { plainKeys } from '../src/words';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadRules } from '../src/platform';
import { normalize, withoutAddedLater } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';

const root = join(__dirname, '..', '..');
const plain = (p: string) => p.replace(/\{[^}]+\}/g, '{}').split('?')[0];
/** Calls SailPoint's command line and documentation use that its SDK doesn't have. */
const NOT_IN_SDK = new Set(['GET custom_connectors', 'POST custom_connectors', 'DELETE custom_connector', 'POST custom_connector_version', 'GET custom_connector_tags', 'PUT custom_connector_tag', 'GET connector_rule_draft']);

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
  // Seen on a tenant: a state without an identity state gets one when it is changed, and keeps it.
  const state = (identityState: string | null, description = 'x') => ({ 'LIFECYCLE_STATE::P / Active': { name: 'Active', identityState, description } });
  assert.deepEqual(compare(state(null), withoutAddedLater(state(null), state('ACTIVE'))).changed, {});
  const said = (a: any, b: any) => Object.values(compare(a, withoutAddedLater(a, b)).changed).flat().map((c) => c.path);
  assert.deepEqual([said(state(null), state('ACTIVE', 'y')), said(state('ACTIVE'), state('INACTIVE_LONG_TERM'))], [['description'], ['identityState']]);
  const old = normalize({ objects: [item('MACHINE_CLASSIFICATION', 'A', { sourceId: '1', enabled: true })] } as any);
  assert.deepEqual(old, normalize({ objects: [item('MACHINE_CLASSIFICATION', 'A', { enabled: true })] } as any));
});

test('a planned delete is never counted as something added', () => {
  assert.equal(planCounts({ adds: ['TRANSFORM::A', 'DELETE::TRANSFORM::B'], modifies: { 'SOURCE::C': [] } }), '1 to add, 1 to change, 1 to delete');
  assert.equal(planCounts({ adds: ['TRANSFORM::A'], modifies: {} }), '1 to add, 0 to change');
});

test('what a rollback cannot put back is named: a replaced secret, a logo, a version of a connector that was there', () => {
  const run = new Run(join(mkdtempSync(join(tmpdir(), 'iscdm-back-')), 'R'));
  run.save('deploy.json', { objects: [
    { key: 'SOURCE::A', action: 'updated' }, { key: 'BRANDING_LOGO::Old brand / default.png', action: 'updated' }, { key: 'BRANDING_LOGO::New brand / default.png', action: 'updated' },
    { key: 'BRANDING_LOGO::Same / default.png', action: 'unchanged' }, { key: 'CUSTOM_CONNECTOR::Was there', action: 'updated' }, { key: 'CUSTOM_CONNECTOR::Made here', action: 'created' }] });
  run.save('connectors-created.json', [{ id: '1', alias: 'Made here' }]);
  run.audit('secret-supplied', 'x', { key: 'SOURCE::A', field: 'connectorAttributes.password', how: 'typed' });
  run.audit('secret-supplied', 'x', { key: 'SOURCE::New', field: 'connectorAttributes.password', how: 'typed' });
  const plan = { adds: ['SOURCE::New', 'BRANDING_CONFIG::New brand', 'BRANDING_LOGO::New brand / default.png', 'BRANDING_LOGO::Old brand / default.png'], modifies: { 'SOURCE::A': [] } } as any;
  const got = cannotPutBack(run, plan);
  assert.deepEqual(got.map((x) => x.key), ['SOURCE::A', 'BRANDING_LOGO::Old brand / default.png', 'CUSTOM_CONNECTOR::Was there']);
  assert.match(got[0].reason, /connectorAttributes\.password/);
});

test('messages name objects in words; anything else that looks like a key stays', () => {
  assert.equal(plainKeys('TRANSFORM::Email Lower is used by SOURCE::Acme HR.'), 'Transform Email Lower is used by Source Acme HR.');
  assert.equal(plainKeys('DELETE::TRANSFORM::Old; std::string; NOT_A_TYPE::x'), 'Delete of Transform Old; std::string; NOT_A_TYPE::x');
});
