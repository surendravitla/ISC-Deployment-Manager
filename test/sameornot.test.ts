/** Changes a comparison has to see, and differences between tenants it has to leave alone. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareForDeploy } from '../src/drift';
import { ExportDoc, normalize } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

const GUID = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const doc = (type: string, object: any, id = GUID(1)): ExportDoc => ({ objects: [{ version: 1, self: { type, name: 'Acme', id }, object: { name: 'Acme', ...object } }] });
const changes = (type: string, mine: any, theirs: any): string[] => Object.values(compareForDeploy(normalize(doc(type, mine)), normalize(doc(type, theirs, GUID(2)))).changed).flat().map((c) => c.path);

test('a transform: the one it refers to, and the order of its parts', () => {
  const ref = (id: string) => ({ type: 'reference', attributes: { id } });
  assert.deepEqual(changes('TRANSFORM', ref('A'), ref('B')), ['attributes.id']);
  const st = (v: string) => ({ type: 'static', attributes: { value: v } });
  const join = (...values: any[]) => ({ type: 'concat', attributes: { values } });
  assert.deepEqual(changes('TRANSFORM', join(st('a'), st('b')), join(st('b'), st('a'))), ['attributes.values[0].attributes.value', 'attributes.values[1].attributes.value']);
  assert.deepEqual(changes('TRANSFORM', join(ref('a'), st('b')), join(st('b'), ref('a'))), ['attributes.values (order)']);
  assert.deepEqual(changes('TRANSFORM', join('x', 'y'), join('y', 'x')).length, 2);
  // A source is the same source, whatever its id.
  const acc = (sourceId: string) => ({ type: 'accountAttribute', attributes: { sourceName: 'HR', sourceId, attributeName: 'dept' } });
  assert.deepEqual(changes('TRANSFORM', acc(GUID(8)), acc(GUID(9))), []);
});

test('an identity profile: a transform inside a mapping, but not the order of the mappings', () => {
  const map = (n: string, id: string) => ({ identityAttributeName: n, transformDefinition: { type: 'reference', attributes: { id, input: { type: 'accountAttribute', attributes: { sourceName: 'HR', sourceId: GUID(7) } } } } });
  const of = (...attributeTransforms: any[]) => ({ identityAttributeConfig: { enabled: true, attributeTransforms } });
  assert.deepEqual(changes('IDENTITY_PROFILE', of(map('a', 'One'), map('b', 'Two')), of(map('b', 'Two'), map('a', 'One'))), []);
  assert.deepEqual(changes('IDENTITY_PROFILE', of(map('a', 'One')), of(map('a', 'Other'))), ['identityAttributeConfig.attributeTransforms[a].transformDefinition.attributes.id']);
});

test('a workflow: the event that starts it, and what its steps say about an id or a status', () => {
  const wf = (event: string, step: any) => ({ trigger: { type: 'EVENT', attributes: { id: event } }, definition: { start: 'S', steps: { S: { actionId: 'sp:get-identity', attributes: step } } } });
  assert.deepEqual(changes('WORKFLOW', wf('idn:identity-created', {}), wf('idn:identity-deleted', {})), ['trigger.attributes.id']);
  assert.deepEqual(changes('WORKFLOW', wf('e', { id: '$.trigger.identity.id' }), wf('e', { id: '$.trigger.manager.id' })), ['definition.steps.S.attributes.id']);
  assert.deepEqual(changes('WORKFLOW', wf('e', { jsonRequestBody: { status: 'Open' } }), wf('e', { jsonRequestBody: { status: 'Closed' } })), ['definition.steps.S.attributes.jsonRequestBody.status']);
  assert.deepEqual(changes('WORKFLOW', wf('e', { who: { type: 'IDENTITY', id: GUID(3), name: 'Riley' } }), wf('e', { who: { type: 'IDENTITY', id: GUID(4), name: 'Riley' } })), []);
});

test('a form: which field a condition is about, and the order of its fields', () => {
  const el = (id: string) => ({ id, elementType: 'TEXT', key: id, config: { label: id } });
  assert.deepEqual(changes('FORM_DEFINITION', { formElements: [el('a'), el('b')] }, { formElements: [el('b'), el('a')] }), ['formElements (order)']);
  const cond = (e: string) => ({ formConditions: [{ ruleOperator: 'AND', rules: [], effects: [{ effectType: 'HIDE', config: { element: e } }] }] });
  assert.equal(changes('FORM_DEFINITION', cond('1'), cond('2')).length, 1);
});

test('access that needs approvals: another order of the approvers is a change, another order of entitlements is not', () => {
  const role = (schemes: string[], ents: string[]) => ({ accessRequestConfig: { approvalSchemes: schemes.map((approverType) => ({ approverType, approverId: null })) }, entitlements: ents.map((name) => ({ type: 'ENTITLEMENT', name })) });
  assert.deepEqual(changes('ROLE', role(['MANAGER', 'OWNER'], ['x', 'y']), role(['MANAGER', 'OWNER'], ['y', 'x'])), []);
  assert.equal(changes('ROLE', role(['MANAGER', 'OWNER'], ['x']), role(['OWNER', 'MANAGER'], ['x'])).length, 2);
});

test('a source: the transform a provisioning policy uses', () => {
  const src = (id: string) => ({ provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'login', transform: { type: 'reference', attributes: { id } } }] }] });
  assert.deepEqual(changes('SOURCE', src('A'), src('B')), ['provisioningPolicies[Account].fields[login].transform.attributes.id']);
});

test('what the plan calls unchanged is not written: only what was approved goes to the tenant', async () => {
  const env = await setup();
  try {
    writeFileSync('select.txt', 'TRANSFORM::*\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/S1', '--ticket', 'S1', '--author', 'author'), 0);
    const p = JSON.parse(readFileSync('runs/S1/plan.json', 'utf8'));
    assert.deepEqual([p.adds, Object.keys(p.modifies), p.objectCount], [['TRANSFORM::New Transform'], [], 2]);
    assert.equal(await cli('approve', '--run', 'runs/S1', '--approver', 'approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/S1', '--actor', 'deployer'), 0);
    const d = JSON.parse(readFileSync('runs/S1/deploy.json', 'utf8'));
    assert.deepEqual([...d.imported, ...d.objects.map((x: any) => x.key)], ['TRANSFORM::New Transform']);
    assert.equal(await cli('verify', '--run', 'runs/S1', '--actor', 'deployer'), 0);
  } finally { await env.stop(); }
});

test('a source: what its connector can do is written, and what SailPoint fixes when it is made is told, not planned', async () => {
  const env = await setup();
  try {
    const src = (features: string[], provisionAsCsv: boolean) => ({ name: 'Acme CRM', connectorName: 'JDBC', connector: 'jdbc', connectorClass: 'x.Jdbc', features, provisionAsCsv, connectorAttributes: {} });
    env.sbx.add(item('SOURCE', 'Acme CRM', src(['PROVISIONING', 'ENABLE'], true), 'S-CRM'));
    env.prd.add(item('SOURCE', 'Acme CRM', src(['PROVISIONING'], false), 'P-CRM'));
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { source_route: true } } }));
    process.env.ISCDM_POLICY = 'policy.json';
    writeFileSync('select.txt', 'SOURCE::Acme CRM\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/S2', '--ticket', 'S2', '--author', 'author'), 0);
    const p = JSON.parse(readFileSync('runs/S2/plan.json', 'utf8'));
    assert.ok(Object.values(p.modifies).flat().every((c: any) => c.path.startsWith('features')), JSON.stringify(p.modifies));
    assert.match(p.kept.join('\n'), /SOURCE::Acme CRM: .*provisionAsCsv.* different in acme\. SailPoint sets it when a source is made/);
    assert.equal(await cli('approve', '--run', 'runs/S2', '--approver', 'approver'), 0);
    assert.equal(await cli('apply', '--run', 'runs/S2', '--actor', 'deployer'), 0);
    assert.equal(await cli('verify', '--run', 'runs/S2', '--actor', 'deployer'), 0);
    assert.deepEqual((env.prd.objects['SOURCE::Acme CRM'].object as any).features, ['PROVISIONING', 'ENABLE']);
  } finally { delete process.env.ISCDM_POLICY; await env.stop(); }
});
