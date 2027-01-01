/** Diff, report and regression logic, without any tenant. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli';
import { compare, toMarkdown } from '../src/drift';
import { compareSnapshots } from '../src/sanity';
import { ExportDoc, normalize } from '../src/spconfig';

const SANDBOX: ExportDoc = { objects: [
  { self: { type: 'TRANSFORM', id: 't1', name: 'Email Lower' }, object: { id: 't1', name: 'Email Lower', type: 'lower', attributes: { input: 'email' } } },
  { self: { type: 'SOURCE', id: 's1', name: 'HR' }, object: { id: 's1', name: 'HR', owner: { type: 'IDENTITY', id: 'abc', name: 'acme.owner' }, modified: '2026-12-01', connectorAttributes: { pageSize: 500 } } },
  { self: { type: 'SOURCE', id: 's9', name: 'Contractors' }, object: { id: 's9', name: 'Contractors', type: 'Non-Employee' } },
] };
const PROD: ExportDoc = { objects: [
  { self: { type: 'TRANSFORM', id: 'T-OTHER', name: 'Email Lower' }, object: { id: 'T-OTHER', name: 'Email Lower', type: 'lower', attributes: { input: 'email' } } },
  { self: { type: 'SOURCE', id: 's2', name: 'HR' }, object: { id: 's2', name: 'HR', owner: { type: 'IDENTITY', id: 'zzz', name: 'acme.owner' }, modified: '2025-01-01', connectorAttributes: { pageSize: 100 } } },
  { self: { type: 'ROLE', id: 'r1', name: 'Legacy Admin' }, object: { id: 'r1', name: 'Legacy Admin' } },
] };

test('ids and timestamps do not count as drift', () => {
  const res = compare(normalize(SANDBOX), normalize(PROD));
  assert.ok(!('TRANSFORM::Email Lower' in res.changed));
  assert.deepEqual(res.changed['SOURCE::HR'].map((c) => c.path), ['connectorAttributes.pageSize']);
  assert.deepEqual(res.onlyLeft, ['SOURCE::Contractors']);
  assert.deepEqual(res.onlyRight, ['ROLE::Legacy Admin']);
  assert.ok(res.warnings.some((w) => w.includes('Non-Employee')));
});

test('markdown report says deploys do not delete', () => {
  const md = toMarkdown(compare(normalize(SANDBOX), normalize(PROD)), 'sandbox', 'production');
  assert.match(md, /will NOT delete/);
  assert.match(md, /pageSize/);
});

test('regression diff of canary identities', () => {
  const rep = compareSnapshots(
    { 1: { name: 'Acme User', attributes: { email: 'a@x.com', dept: 'IT' }, lifecycleState: 'active', access: ['ROLE:Base'] } },
    { 1: { name: 'Acme User', attributes: { email: 'A@X.COM', dept: 'IT' }, lifecycleState: 'active', access: ['ROLE:Base', 'ROLE:Admin'] } });
  const diffs = rep['1 (Acme User)'];
  assert.ok(diffs.some((d) => d.startsWith('attr email')));
  assert.ok(diffs.includes('access gained: ROLE:Admin'));
});

test('after a deployment: a planned new state and the access that follows are as planned; what SailPoint has not applied yet is named', async () => {
  const { classify, notYet } = await import('../src/sanity');
  const was = { name: 'Leo', attributes: { cloudLifecycleState: 'active', department: 'Lab' }, lifecycleState: 'Active', access: ['ROLE:Base', 'ROLE:Lab'] };
  const plan = { 1: { cloudLifecycleState: 'leaver', __follows: ['gained', 'lost'] } };
  const left = { ...was, attributes: { ...was.attributes, cloudLifecycleState: 'leaver' }, lifecycleState: 'Leaver', access: [] };
  assert.deepEqual(classify({ 1: was }, { 1: left }, plan).unexpected, {});
  assert.deepEqual(notYet({ 1: was }, { 1: left }, plan), []);
  assert.deepEqual(notYet({ 1: was }, { 1: was }, plan), ['Leo']);
  // Without a plan for it the same is no small thing.
  assert.equal(classify({ 1: was }, { 1: left }, {}).unexpected['1 (Leo)'].length, 4);
  assert.deepEqual(classify({ 1: was }, { 1: { ...was, access: ['ROLE:Base'] } }, { 1: { department: 'Office', __follows: ['lost'] } }).unexpected, {});
  assert.equal(Object.keys(classify({ 1: was }, { 1: { ...was, access: [...was.access, 'ROLE:Admin'] } }, { 1: { department: 'Office', __follows: ['lost'] } }).unexpected).length, 1);
});

test('drift command exit codes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iscdm-off-'));
  const l = join(dir, 'l.json');
  const r = join(dir, 'r.json');
  writeFileSync(l, JSON.stringify(normalize(SANDBOX)));
  writeFileSync(r, JSON.stringify(normalize(PROD)));
  const quiet = () => undefined;
  assert.equal(await main(['drift', l, r, '--report', join(dir, 'd.md')], quiet, quiet), 2);
  assert.equal(await main(['drift', l, l, '--report', join(dir, 's.md')], quiet, quiet), 0);
});

test('list items are matched by name, so the real field shows', () => {
  const left = { 'P::x': { identityAttributeConfig: { attributeTransforms: [
    { identityAttributeName: 'email', transformDefinition: { type: 'lower' } },
    { identityAttributeName: 'displayName', transformDefinition: { type: 'upper' } }] } } };
  const right = { 'P::x': { identityAttributeConfig: { attributeTransforms: [
    { identityAttributeName: 'displayName', transformDefinition: { type: 'lower' } },
    { identityAttributeName: 'email', transformDefinition: { type: 'lower' } }] } } };
  assert.deepEqual(compare(left, right).changed['P::x'].map((c) => [c.path, c.left, c.right]),
    [['identityAttributeConfig.attributeTransforms[displayName].transformDefinition.type', 'upper', 'lower']]);
});

test('files saved with a byte order mark (Windows Notepad, PowerShell 5) still load', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { loadPolicy } = await import('../src/policy');
  const dir = mkdtempSync(join(tmpdir(), 'bom-'));
  const f = join(dir, 'policy.json');
  writeFileSync(f, '﻿{ "min_approvals": 2 }');
  assert.equal(loadPolicy(f).approval_levels.levels[0].count, 2);
});

test('a field left out on one side and empty on the other is not a difference', () => {
  const left = { 'GOVERNANCE_GROUP::Acme Group': { name: 'Acme Group', owner: { name: 'acme.owner' } } } as any;
  const right = { 'GOVERNANCE_GROUP::Acme Group': { name: 'Acme Group', owner: { name: 'acme.owner', displayName: null, emailAddress: null } } } as any;
  assert.deepEqual(compare(left, right).changed, {});
  assert.deepEqual(compare(right, left).changed, {});
  // A field that holds something on one side still is.
  right['GOVERNANCE_GROUP::Acme Group'].owner.emailAddress = 'owner@acme.test';
  assert.deepEqual(compare(left, right).changed['GOVERNANCE_GROUP::Acme Group'].map((c) => c.path), ['owner.emailAddress']);
});

test('the id of a source named beside it is no difference between tenants; another source is', () => {
  const map = (sourceId: string, sourceName: string) => ({ version: 1, objects: [{ self: { type: 'IDENTITY_PROFILE', name: 'P' }, object: { name: 'P', at: { attributes: { attributeName: 'uid', sourceId, sourceName } } } }] }) as any;
  assert.deepEqual(compare(normalize(map('1', 'HR')), normalize(map('2', 'HR'))).changed, {});
  assert.notDeepEqual(normalize(map('1', 'HR')), normalize(map('1', 'Other')));
  assert.notDeepEqual(normalize(map('1', '')), normalize(map('2', '')));
});

test('settings SailPoint adds to a new source, and its other spelling of the type, are no change to deploy; they are drift', async () => {
  const { compareForDeploy } = await import('../src/drift');
  const src = (type: string, connectorAttributes: object) => ({ 'SOURCE::HR': { type, connectorAttributes } }) as any;
  const sandbox = src('Delimited File', { delimiter: ',', rules: [{ name: 'a' }] });
  const target = src('DelimitedFile', { delimiter: ',', rules: [{ name: 'a' }], indexColumns: ['id'], group: { mergeColumns: ['groups'] } });
  const r = compareForDeploy(sandbox, target);
  assert.deepEqual(r.changed, {});
  assert.deepEqual(r.stays, { 'SOURCE::HR': ['connectorAttributes.group', 'connectorAttributes.indexColumns'] });
  target['SOURCE::HR'].connectorAttributes.delimiter = ';';
  target['SOURCE::HR'].connectorAttributes.rules.push({ name: 'b' });
  assert.deepEqual(compareForDeploy(sandbox, target).changed['SOURCE::HR'].map((c) => c.path), ['connectorAttributes.delimiter', 'connectorAttributes.rules[b]']);
  // What a file in Git doesn't mention isn't written, so it is no change; a removed schema attribute is.
  const git = { 'SOURCE::W': { name: 'W', schemas: [{ name: 'account', attributes: [{ name: 'id' }] }] } };
  const there = { 'SOURCE::W': { name: 'W', provisionAsCsv: false, schemas: [{ name: 'account', attributes: [{ name: 'id', isManaged: false }, { name: 'old' }] }, { name: 'group', attributes: [] }] } };
  const w = compareForDeploy(git as any, there as any);
  assert.deepEqual([w.changed['SOURCE::W'].map((c) => c.path), w.stays['SOURCE::W'].length], [['schemas[account].attributes[old]'], 3]);
  assert.equal(compareForDeploy(sandbox, src('Active Directory', { delimiter: ',', rules: [{ name: 'a' }] })).changed['SOURCE::HR'][0].path, 'type');
});

test('what SailPoint fills in by itself, and ids that differ in every tenant, are no difference', async () => {
  const { compareForDeploy } = await import('../src/drift');
  const { normalize } = await import('../src/spconfig');
  const doc = (form: string, wf: string, x: { usedBy: any[]; corr: any; attrs: any; refs?: boolean }) => ({ objects: [
    { version: 1, self: { type: 'FORM_DEFINITION', id: form, name: 'F' }, object: { name: 'F', usedBy: x.usedBy } },
    { version: 1, self: { type: 'WORKFLOW', id: wf, name: 'W' }, object: { name: 'W', trigger: { attributes: { 'filter.$': `$[?(@.workflowId == '${wf}')]` } }, definition: { steps: { S: { attributes: { formDefinitionId: form } } } } } },
    { version: 1, self: { type: 'WORKFLOW', id: `${wf.slice(0, -1)}9`, name: 'E' }, object: { name: 'E', trigger: { type: 'EXTERNAL', attributes: x.attrs } } },
    { version: 1, self: { type: 'SOURCE', id: 's', name: 'S' }, object: { name: 'S', correlationConfigDetails: x.corr } },
  ] }) as any;
  const rule = { property: 'email', value: 'mail' };
  const mine = doc('5d3f7a10-0000-4000-8000-0000000000f2', '5d3f7a10-0000-4000-8000-0000000000e2', { usedBy: [], attrs: {}, corr: { name: 'S correlation', attributeAssignments: [rule, { ...rule, property: 'uid' }] } });
  const there = doc('8bdc02cf-cadd-4d98-8aa8-ce587bd63b85', '84294b6a-cd20-4fee-994d-ec9222859d3a', { usedBy: [{ type: 'WORKFLOW', name: 'W' }], attrs: null, corr: { name: '8ed2 Account Correlation Config', attributeAssignments: [{ ...rule, property: 'uid', sequence: 2 }, { ...rule, sequence: 1 }] } });
  assert.deepEqual(compareForDeploy(normalize(mine), normalize(there)).changed, {});
  // Another form is a difference, and it is shown by its name.
  there.objects[1].object.definition.steps.S.attributes.formDefinitionId = '11111111-2222-4333-8444-555555555555';
  there.objects.push({ version: 1, self: { type: 'FORM_DEFINITION', id: '11111111-2222-4333-8444-555555555555', name: 'Other' }, object: { name: 'Other' } });
  assert.deepEqual(compareForDeploy(normalize(mine), normalize(there)).changed['WORKFLOW::W'].map((c) => [c.left, c.right]), [['FORM_DEFINITION::F', 'FORM_DEFINITION::Other']]);
});
