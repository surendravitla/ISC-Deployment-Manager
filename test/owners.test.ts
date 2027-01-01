/** Owners chosen in the target: applied to the bundle, remembered per tenant, and forgotten. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyOwners, cleanOwnerChoices, forget, mergeChoices, readRemembered, remember, searchPeople } from '../src/owners';
import { ExportDoc } from '../src/spconfig';

const doc = (): ExportDoc => ({
  version: 1, timestamp: '', tenant: 'acme-sb', description: '', options: {},
  objects: [
    { version: 1, self: { type: 'SOURCE', id: 's1', name: 'Acme HR' }, object: { name: 'Acme HR', owner: { type: 'IDENTITY', id: 'sb-1', name: 'pat.lee' } } },
    { version: 1, self: { type: 'ACCESS_PROFILE', id: 'a1', name: 'Acme Readers' }, object: { name: 'Acme Readers', owner: { type: 'IDENTITY', id: 'sb-2', name: 'sam.ray' } } },
  ],
} as unknown as ExportDoc);

const pick = { from: 'pat.lee', to: 'test-admin', id: '2c9180867d1a2b3c' };

test('a chosen owner replaces the sandbox owner with the target person, id included', () => {
  const r = applyOwners(doc(), [pick]);
  assert.deepEqual(r.bundle.objects[0].object!.owner, { type: 'IDENTITY', id: pick.id, name: 'test-admin' });
  assert.equal(r.bundle.objects[1].object!.owner.name, 'sam.ray');
  assert.equal(r.applied.length, 1);
  assert.equal(r.applied[0].key, 'SOURCE::Acme HR');
  assert.equal(r.applied[0].from, 'pat.lee');
  assert.deepEqual(r.used, [pick]);
});

test('two owners who are missing: each gets the person chosen, additional owners and the owner of a policy too, nobody twice', () => {
  const who = (name: string) => ({ type: 'IDENTITY', id: `sb-${name}`, name });
  const doc2 = { version: 1, objects: [
    { version: 1, self: { type: 'ROLE', id: 'r', name: 'Acme Role' }, object: { name: 'Acme Role', owner: who('pat.lee'), additionalOwners: [who('sam.ray'), who('kim.fox'), { type: 'GOVERNANCE_GROUP', id: 'g', name: 'Acme Owners' }] } },
    { version: 1, self: { type: 'ACCESS_PROFILE', id: 'a', name: 'Acme Access' }, object: { name: 'Acme Access', owner: who('sam.ray') } },
    { version: 1, self: { type: 'SOD_POLICY', id: 's', name: 'Acme Policy' }, object: { name: 'Acme Policy', ownerRef: who('pat.lee'), violationOwnerAssignmentConfig: { assignmentRule: 'STATIC', ownerRef: who('sam.ray') } } },
  ] } as any;
  const id = (n: number) => `2c9180867d1a000${n}`, sam = { from: 'sam.ray', to: 'riley.fox', id: id(2) };
  const [role, access, policy] = applyOwners(doc2, [pick, sam]).bundle.objects.map((o) => o.object as any);
  assert.equal(role.owner.name, 'test-admin');
  assert.deepEqual(role.additionalOwners.map((o: any) => o.name), ['riley.fox', 'kim.fox', 'Acme Owners']);
  assert.equal(access.owner.name, 'riley.fox');
  assert.deepEqual([policy.ownerRef.name, policy.violationOwnerAssignmentConfig.ownerRef.name], ['test-admin', 'riley.fox']);
  // One stand-in for all of them is the owner, and not an additional owner as well.
  const all = applyOwners(doc2, ['pat.lee', 'sam.ray', 'kim.fox'].map((from) => ({ ...pick, from, standIn: true })));
  assert.equal((all.bundle.objects[0].object as any).owner.name, 'test-admin');
  assert.deepEqual((all.bundle.objects[0].object as any).additionalOwners.map((o: any) => o.name), ['Acme Owners']);
  assert.deepEqual(all.applied.filter((x) => x.key === 'ROLE::Acme Role').map((x) => x.path), ['owner', 'additionalOwners[0]', 'additionalOwners[1]']);
  assert.equal((doc2.objects[0].object as any).additionalOwners.length, 3, 'the sandbox objects stay as they are');
});

test('a stand-in owner is marked as one', () => {
  const r = applyOwners(doc(), [{ ...pick, standIn: true }]);
  assert.equal(r.applied[0].value, 'Stand-in owner');
  assert.equal(r.used[0].standIn, true);
});

test('choices without a valid id or names are dropped', () => {
  assert.deepEqual(cleanOwnerChoices([{ from: 'a', to: 'b', id: 'x' }, { from: '', to: 'b', id: '2c9180867d1a2b3c' }, pick, 'junk']), [pick]);
  assert.deepEqual(cleanOwnerChoices(null), []);
});

test("this deployment's choice wins over a remembered one", () => {
  const old = { from: 'pat.lee', to: 'test-approver', id: '2c9180867d1a0000' };
  const other = { from: 'sam.ray', to: 'test-deployer', id: '2c9180867d1a1111' };
  assert.deepEqual(mergeChoices([old, other], [pick]), [other, pick]);
});

test('remembered choices are kept per tenant and can be forgotten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owners-'));
  remember(dir, 'acme-qa', [pick]);
  remember(dir, 'acme-qa', [{ ...pick, to: 'test-approver' }]);
  remember(dir, 'acme-prod', [pick]);
  const all = readRemembered(dir);
  assert.equal(all['acme-qa'].length, 1);
  assert.equal(all['acme-qa'][0].to, 'test-approver');
  forget(dir, 'acme-qa', 'pat.lee');
  assert.equal(readRemembered(dir)['acme-qa'], undefined);
  assert.equal(readRemembered(dir)['acme-prod'].length, 1);
});

test("with partial updates off, a new source's secrets are entered in SailPoint, not typed at deploy", async () => {
  const { planSource } = await import('../src/sourceroute');
  const dir = mkdtempSync(join(tmpdir(), 'src-'));
  const sbx = { name: 'acme-test-ad', connector: 'active-directory', connectorAttributes: { password: '********', IQServicePassword: '********' } };
  const off = planSource({ item: { version: 1, self: { type: 'SOURCE', id: 's', name: 'acme-test-ad' }, object: sbx } as any, sandboxFull: sbx, targetFull: null, tenant: 'acme-qa', dataDir: dir, routeOn: false, viaConfigHub: false, envNames: {} });
  assert.equal(off.route, 'import');
  assert.equal(off.needed.length, 0);
  assert.ok(off.secrets.length >= 1 && off.secrets.every((s) => s.state === 'enter'));
  assert.ok(off.notes.some((n) => n.includes('enter them in SailPoint') || n.includes('enter it in SailPoint')));
  // Several connector files that are missing make one line, a single one keeps its own.
  const files = (names: string) => planSource({ item: { version: 1, self: { type: 'SOURCE', id: 's', name: 'acme-test-ad' }, object: sbx } as any, sandboxFull: { ...sbx, connectorAttributes: { ...(sbx as any).connectorAttributes, connector_files: names } } as any, targetFull: null, tenant: 'acme-qa', dataDir: dir, routeOn: true, viaConfigHub: false, envNames: {} }).problems.filter((x) => /connector file/.test(x));
  assert.deepEqual(files('acme-a.jar,acme-b.jar').length, 1); assert.match(files('acme-a.jar,acme-b.jar')[0], /needs 2 connector files that aren't in the target: acme-a\.jar, acme-b\.jar\./);
  assert.match(files('acme-a.jar')[0], /needs the connector file acme-a\.jar, which/);
  const on = planSource({ item: { version: 1, self: { type: 'SOURCE', id: 's', name: 'acme-test-ad' }, object: sbx } as any, sandboxFull: sbx, targetFull: null, tenant: 'acme-qa', dataDir: dir, routeOn: true, viaConfigHub: false, envNames: {} });
  assert.ok(on.needed.length >= 1);
});

test('Git export: settings named after secrets stay, secrets go', async () => {
  const { looksSecret } = await import('../src/secrets');
  for (const k of ['oAuthTokenUrl', 'tokenUrl', 'auth_token_url', 'oAuthCredentialLocation', 'auth_credential_location', 'enforcePasswordPolicy', 'userDeltaToken'])
    assert.equal(looksSecret(k, 'https://login.acme.test/oauth/token'), false, k);
  for (const k of ['oAuthClientSecret', 'client_secret', 'basicAuthPassword', 'X-OpenIDM-Password', 'apiKey'])
    assert.equal(looksSecret(k, 'abc123'), true, k);
  assert.equal(looksSecret('tokenUrl', '********'), true);
});

test('Git export: two objects that would share a file name get two files', async () => {
  const { stageExport } = await import('../src/gitexport');
  const dir = mkdtempSync(join(tmpdir(), 'git-'));
  const mk = (id: string, name: string) => ({ version: 1, self: { type: 'TRANSFORM', id, name }, object: { name, type: 'static' } } as any);
  const r = stageExport([mk('aaaa1111', 'Acme Lower'), mk('bbbb2222', 'acme lower'), mk('cccc3333', 'acme:lower')], [], dir, dir);
  const paths = r.files.map((f) => f.path.toLowerCase());
  assert.equal(new Set(paths).size, 3);
});

test('a rule left out of exports but used in the target is not reported as missing', async () => {
  const { usedInTarget } = await import('../src/analysis');
  const target = { objects: [{ version: 1, self: { type: 'SOURCE', id: 'q1', name: 'Acme AD' }, object: { managerCorrelationRule: { type: 'RULE', id: 'r1', name: 'Acme Manager Rule' } } }] } as any;
  assert.equal(usedInTarget(target, 'RULE', 'Acme Manager Rule'), true);
  assert.equal(usedInTarget(target, 'RULE', 'Acme Other Rule'), false);
});

test('a rule left out of exports is resolved through the target objects that use it', async () => {
  const { Resolver } = await import('../src/objectapi');
  const target = { objects: [{ version: 1, self: { type: 'SOURCE', id: 'q1', name: 'Acme AD' }, object: { managerCorrelationRule: { type: 'RULE', id: 'rule-qa-1', name: 'Acme Manager Rule' } } }] } as any;
  const r = new Resolver({} as any, target);
  assert.equal(await r.resolve('RULE', 'Acme Manager Rule'), 'rule-qa-1');
  assert.equal(await r.resolve('RULE', 'Acme Other Rule'), null);
});

test('a bundle with an attached file hashes the same before and after it is saved', async () => {
  const { canonicalHash } = await import('../src/run');
  const { withPseudoItems } = await import('../src/coverage');
  const b = withPseudoItems({ version: 1, objects: [] } as any, [{ kind: 'connector-file', source: 'acme-test-source', connector: undefined, name: 'acme.jar', bytes: 3, sha256: 'a'.repeat(64), reupload: false } as any], []);
  assert.equal(canonicalHash(b), canonicalHash(JSON.parse(JSON.stringify(b))));
});

test('workflow secret fields leave out settings named after secrets', async () => {
  const { secretFields } = await import('../src/planchecks');
  const f = secretFields({ steps: { Call: { attributes: { oAuthTokenUrl: 'https://x', oAuthCredentialLocation: 'header', oAuthClientSecret: '', basicAuthPassword: '' } } } });
  assert.deepEqual(f.sort(), ['steps.Call.attributes.basicAuthPassword', 'steps.Call.attributes.oAuthClientSecret']);
});

test('the planned copy only lays real values over the full source copy', async () => {
  const { withPlanned } = await import('../src/coverage');
  const full = { owner: { type: 'IDENTITY', id: 'sb1', name: 'pat.lee' }, cluster: { type: 'CLUSTER', id: 'c1', name: 'Acme VA' },
    connectorAttributes: { indexColumns: ['id'], group: { indexColumns: ['id'] }, host: 'sb.acme.example', servers: ['a', 'b'] } };
  const planned = { owner: { type: 'IDENTITY', id: 'qa1', name: 'test-admin' },
    connectorAttributes: { indexColumns: null, group: { indexColumns: [] }, host: 'qa.acme.example', servers: ['a'] } };
  const out = withPlanned(full, planned);
  assert.deepEqual(out.owner, { type: 'IDENTITY', id: 'qa1', name: 'test-admin' });
  assert.equal(out.cluster.name, 'Acme VA', 'kept from the full copy');
  assert.deepEqual(out.connectorAttributes.indexColumns, ['id'], 'an empty export value is not a change');
  assert.deepEqual(out.connectorAttributes.group.indexColumns, ['id']);
  assert.equal(out.connectorAttributes.host, 'qa.acme.example');
  assert.deepEqual(out.connectorAttributes.servers, ['a', 'b'], 'a list of another length stays as in the full copy');
  const exp = withPlanned(full, { ...planned, provisioningPolicies: [{ name: 'Create Policy' }], provisionAsCsv: true, correlationConfigDetails: { id: null } });
  for (const k of ['provisioningPolicies', 'provisionAsCsv', 'correlationConfigDetails']) assert.ok(!(k in exp), `${k} is only in the export and is not added`);
});

test('what somebody changed in a source file in Git is written, also where the copy beside it has nothing', async () => {
  const { withEdits, withPlanned } = await import('../src/coverage');
  const api = { description: 'a', managerCorrelationMapping: null, connectorAttributes: { host: 'h', servers: ['a'], 'group.indexColumn': 'id' } };
  const object = { description: 'b', managerCorrelationMapping: { accountAttributeName: 'm' }, connectorAttributes: { host: 'h', servers: ['a', 'b'], 'group.indexColumn': 'key', port: 636, exportOnly: 'x' } };
  const changed = ['description', 'managerCorrelationMapping', 'connectorAttributes.servers', 'connectorAttributes.port', 'connectorAttributes.group.indexColumn'];
  const out = withEdits(withPlanned(api, object), object, changed);
  assert.deepEqual(out, { description: 'b', managerCorrelationMapping: { accountAttributeName: 'm' }, connectorAttributes: { host: 'h', servers: ['a', 'b'], 'group.indexColumn': 'key', port: 636 } });
  assert.deepEqual(withEdits(withPlanned(api, object), object, []).managerCorrelationMapping, null, 'nothing is written that the plan does not show');
  assert.equal(withEdits(withPlanned(api, object), object, null).connectorAttributes.port, 636, 'a new source has everything the file has');
  assert.deepEqual(withPlanned({ managementWorkgroup: null }, { managementWorkgroup: { name: 'g' } }, { listsWin: true, fillEmpty: true }), { managementWorkgroup: { name: 'g' } }, 'put back by a rollback');
});

test('a source update never adds an empty field the target lacks', async () => {
  const { diffPatch } = await import('../src/secrets');
  const plan = diffPatch({ connectorAttributes: { formPath: null, host: 'h2' } }, { connectorAttributes: { host: 'h1' } }, { names: new Set() });
  assert.deepEqual(plan.ops.map((o) => o.path), ['/connectorAttributes/host']);
});

test('an entitlement matched by value says which value it looked for when there is no match', async () => {
  const { matchReferences } = await import('../src/matchrefs');
  const target = { objects: [{ version: 1, self: { type: 'SOURCE', id: 'q1', name: 'Acme AD' }, object: { name: 'Acme AD' } }] } as any;
  const answer = (data: unknown) => ({ data, status: 200, headers: {} });
  const sandbox = { tenantName: 'acme-sb', request: async () => answer({ id: 'e1', source: { name: 'Acme AD' }, attribute: 'memberOf', value: 'CN=Readers,DC=sb,DC=acme' }) } as any;
  const qa = { tenantName: 'acme-qa', request: async () => answer([]) } as any;
  const it = { version: 1, self: { type: 'ACCESS_PROFILE', id: 'a1', name: 'acme-test-access' },
    object: { name: 'acme-test-access', source: { type: 'SOURCE', id: 's1', name: 'Acme AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'e1', name: 'Readers' }] } } as any;
  const { problems } = await matchReferences({ version: 1, objects: [it] } as any, sandbox, qa, target, { alias: false, value: true });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no entitlement on "Acme AD" in acme-qa with memberOf = "CN=Readers,DC=sb,DC=acme"/);
});

test('a new interactive workflow\'s trigger filter is pointed at the new workflow, not the sandbox one', async () => {
  const { withOwnId } = await import('../src/workflowroute');
  const attrs = { filter: { $: "$[?(@.workflowid == '1a2b3c4d-0000-4000-8000-00000000a001')]" }, formDefinitionId: 'f-1' };
  const out = withOwnId(attrs, '1a2b3c4d-0000-4000-8000-00000000a001', 'aaaabbbb-cccc-dddd-eeee-ffff00001111');
  assert.equal(out.filter.$, "$[?(@.workflowid == 'aaaabbbb-cccc-dddd-eeee-ffff00001111')]");
  assert.equal(out.formDefinitionId, 'f-1');
  assert.equal(withOwnId('https://x/wf/1a2b3c4d00004000800000000000a001', '1a2b3c4d-0000-4000-8000-00000000a001', 'aaaabbbb-cccc-dddd-eeee-ffff00001111'), 'https://x/wf/aaaabbbbccccddddeeeeffff00001111');
});

test('people are found by a name with a hyphen, by part of it, and by their email', async () => {
  const { setup } = await import('./helpers'), env = await setup();
  try {
    env.prd.addIdentity('h1', 'Mary-Ann Smith-Jones', 'Staff', { name: 'mary-ann.smith-jones', email: 'mary-ann.smith-jones@acme.example' });
    env.prd.addIdentity('h2', 'Mary Smithers', 'Staff', { name: 'mary.smithers', email: 'mary.smithers@acme.example' });
    const { IscClient } = await import('../src/client'), prod = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
    const who = async (text: string) => (await searchPeople(prod, text)).map((p) => p.id).sort();
    for (const text of ['Smith-Jones', 'mary-ann', 'Mary-Ann Smith-Jo', "smith-jones, mary"]) assert.deepEqual(await who(text), ['h1'], text);
    assert.deepEqual(await who('mary smith'), ['h1', 'h2']);
    env.prd.addIdentity('h3', 'J. D.', 'Staff', { name: 'jd' });
    env.prd.identities.h3.attributes.email = 'Jane.Doe@Acme.example';
    for (const text of ['jane.doe@acme.example', 'Jane.Doe@acme', 'jane.d']) assert.deepEqual(await who(text), ['h3'], text);
    assert.deepEqual(await who('--'), []);
  } finally { await env.stop(); }
});
