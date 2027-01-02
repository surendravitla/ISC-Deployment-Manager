/** What customers report about moving SailPoint configuration: settings only production has, refusals without a reason, two entitlements of one name. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { IscClient } from '../src/client';
import { DEPLOY_ORDER } from '../src/objectapi';
import { SOURCE_PARTS } from '../src/sourcekeeps';
import { saysNothing } from '../src/refusals';
import { item } from '../src/testing/fakeTenant';
import { fieldList } from '../src/words';
import { Env, cli, setup } from './helpers';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let env: Env;
beforeEach(async () => { env = await setup(); process.env.ISCDM_POLICY = 'policy.json'; });
afterEach(async () => { delete process.env.ISCDM_POLICY; await env.stop(); });

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const ALL = { source_route: true, source_details: true, workflow_route: true };
async function plan(ticket: string, select: string[], extras: object = {}, policy: object = {}): Promise<any> {
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, checks: { verify_wait_seconds: 0 }, extras: { features: ALL, ...extras }, ...policy }));
  writeFileSync('select.txt', `${select.join('\n')}\n`);
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--title', ticket, '--author', 'test-author', '--canaries', 'canaries.txt');
  return json(`runs/${ticket}/plan.json`);
}
const deploy = async (t: string) => { const c = await cli('apply', '--run', `runs/${t}`, '--actor', 'test-deployer'); assert.equal(c, 0, readFileSync(`runs/${t}/audit.jsonl`, 'utf8').slice(-900)); };
const back = async (t: string, ...more: string[]) => { const c = await cli('rollback', '--run', `runs/${t}`, ...more, '--actor', 'test-deployer', '--reason', 'test'); assert.equal(c, 0, readFileSync(`runs/${t}/audit.jsonl`, 'utf8').slice(-900)); };

const hr = (from: string, id: string) => item('SOURCE', 'Acme HR', {
  description: from, connectorName: 'Delimited File', type: 'DelimitedFile', connectorAttributes: { pageSize: from.length }, deleteThreshold: from.length,
  provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'login', transform: { type: 'static', attributes: { value: from } } }] }, { name: 'Off', usageType: 'DISABLE', fields: [{ name: from }] }],
  correlationConfigDetails: { id: `${id}-c`, name: 'c', attributeAssignments: [{ property: 'uid', value: from, operation: 'EQ', complex: false, ignoreCase: false }] },
}, id);

test('parts of a source that production looks after stay as they are, each by its own switch, and come along when it is off', async () => {
  const { sbx, prd } = env;
  const was = hr('prod', 'P-HR').object as any;
  sbx.add(hr('sandbox', 'S-HR')); prd.add(hr('prod', 'P-HR'));
  const off = await plan('F1', ['SOURCE::Acme HR']);
  assert.ok(['provisioningPolicies', 'correlationConfigDetails', 'deleteThreshold'].every((f) => off.modifies['SOURCE::Acme HR'].some((c: any) => c.path.startsWith(f))), 'all of it is planned');
  const some = await plan('F2', ['SOURCE::Acme HR'], { source_keeps: { parts: ['create_profile'], sources: [] } });
  const paths = JSON.stringify(some.modifies['SOURCE::Acme HR']);
  assert.ok(!paths.includes('login') && /DISABLE|provisioningPolicies/.test(paths) && paths.includes('correlationConfigDetails'), paths);
  const none = await plan('F3', ['SOURCE::Acme HR'], { source_keeps: { parts: SOURCE_PARTS.map((p) => p.id), sources: [] } });
  assert.deepEqual([...new Set(none.modifies['SOURCE::Acme HR'].map((c: any) => c.path))].sort(), ['connectorAttributes.pageSize', 'description']);
  assert.match(none.kept.join('\n'), /SOURCE::Acme HR: acme keeps its own create profile, other provisioning policies, correlation, delete threshold, as Settings say/);
  await deploy('F3');
  const now = prd.objects['SOURCE::Acme HR'].object as any;
  assert.deepEqual([now.provisioningPolicies, now.correlationConfigDetails.attributeAssignments, now.deleteThreshold, now.description], [was.provisioningPolicies, was.correlationConfigDetails.attributeAssignments, was.deleteThreshold, 'sandbox']);
  const other = await plan('F4', ['SOURCE::Acme HR'], { source_keeps: { parts: ['correlation'], sources: ['Acme CRM'] } });
  assert.ok(JSON.stringify(other.modifies).includes('correlationConfigDetails'), 'only the sources that are named');
});

test('a new source gets every part, because there is nothing to keep; its schedule in production is left alone afterwards', async () => {
  const { sbx, prd } = env;
  sbx.add(hr('sandbox', 'S-HR'));
  const keeps = { source_keeps: { parts: SOURCE_PARTS.map((p) => p.id), sources: [] } };
  await plan('F5', ['SOURCE::Acme HR'], keeps); await deploy('F5');
  assert.equal((prd.objects['SOURCE::Acme HR'].object as any).provisioningPolicies.length, 2);
  const { keepSourceParts } = await import('../src/sourcekeeps');
  const s = item('SOURCE_SCHEDULE', 'Acme HR / ACCOUNT_AGGREGATION', { cronExpression: '0 1 * * *', source: { type: 'SOURCE', name: 'Acme HR' } });
  const doc = (...objects: any[]) => ({ objects }) as any;
  assert.deepEqual(keepSourceParts(doc(s), doc(hr('prod', 'P')), { parts: ['schedules'], sources: [] }, 'acme').left, ['SOURCE_SCHEDULE::Acme HR / ACCOUNT_AGGREGATION']);
  assert.equal(keepSourceParts(doc(s), doc(), { parts: ['schedules'], sources: [] }, 'acme').bundle.objects.length, 1);
});

test('SailPoint refuses a source without a reason: the likely cause is named, never the bare code', async () => {
  const { sbx, prd } = env;
  assert.ok(saysNothing("An error occurred importing source: 'SalesForce'") && saysNothing('An error occurred importing source: \'X\' ({"exceptionMessage":null})') && saysNothing('SOURCE_IMPORT_FAILED'));
  assert.ok(!saysNothing("An error occurred importing source: 'AD' (Referenced by internal schema property \"x\".)"), 'a reason SailPoint gives is kept');
  const { withReasons, correlationGaps } = await import('../src/refusals');
  prd.answers.set('GET /identity-attributes/v1', { status: 200, body: [{ name: 'uid' }, { name: 'email' }] });
  assert.deepEqual(correlationGaps({ correlationConfigDetails: { attributeAssignments: [{ property: 'badge', value: 'nr' }, { property: 'uid', value: 'id' }] }, schemas: [{ name: 'account', attributes: [{ name: 'id' }] }] }, new Set(['uid'])),
    ['it matches accounts by the identity attribute "badge", which isn\'t there', 'it matches accounts by their attribute "nr", which isn\'t in its account schema']);
  const bad = hr('sandbox', 'S-HR'); (bad.object as any).correlationConfigDetails.attributeAssignments[0].property = 'badge';
  sbx.add(bad);
  const p = await plan('F6', ['SOURCE::Acme HR']);
  assert.match(p.cautions.map((c: any) => c.text).join('\n'), /SOURCE::Acme HR: it matches accounts by the identity attribute "badge", which isn't there/);
  const [e] = await withReasons(IscClient.fromEnv('ISC_DST'), [{ type: 'SOURCE', text: "An error occurred importing source: 'Acme HR'" }], [{ ...bad, object: { ...bad.object, owner: { type: 'IDENTITY', name: 'nobody' }, cluster: { type: 'CLUSTER', name: 'Gone VA' } } }]);
  assert.match(e.text, /Most likely: its owner "nobody" isn't in acme; its virtual appliance cluster "Gone VA" isn't in acme; it matches accounts by the identity attribute "badge"/);
});

test('two entitlements of one name on one source: the one with the same attribute and value is used, and without one the plan stops', async () => {
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'AD', {}, 'S-AD')); prd.add(item('SOURCE', 'AD', {}, 'P-AD'));
  sbx.entitlements.push({ id: 'S-E', name: 'Users', source: 'AD', attribute: 'memberOf', value: 'CN=Users,OU=Finance' });
  prd.entitlements.push({ id: 'P-1', name: 'Users', source: 'AD', attribute: 'memberOf', value: 'CN=Users,OU=HR' }, { id: 'P-2', name: 'Users', source: 'AD', attribute: 'memberOf', value: 'CN=Users,OU=Finance' });
  sbx.add(item('ACCESS_PROFILE', 'Finance Users', { description: 'a', enabled: true, source: { type: 'SOURCE', id: 'S-AD', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', id: 'S-E', name: 'Users' }] }));
  const p = await plan('F7', ['ACCESS_PROFILE::Finance Users']);
  assert.deepEqual(p.blockers, []);
  await deploy('F7');
  assert.deepEqual((prd.objects['ACCESS_PROFILE::Finance Users'].object as any).entitlements.map((e: any) => e.id), ['P-2']);
  // The access profile gives the other one of the two: the names are the same, and it is a change all the same.
  (prd.objects['ACCESS_PROFILE::Finance Users'].object as any).entitlements = [{ type: 'ENTITLEMENT', id: 'P-1', name: 'Users' }];
  const w = await plan('F7B', ['ACCESS_PROFILE::Finance Users']);
  assert.deepEqual(Object.keys(w.modifies), ['ACCESS_PROFILE::Finance Users']);
  await deploy('F7B');
  assert.deepEqual((prd.objects['ACCESS_PROFILE::Finance Users'].object as any).entitlements.map((e: any) => e.id), ['P-2']);
  assert.equal(await cli('verify', '--run', 'runs/F7B', '--actor', 'test-deployer'), 0);
  await back('F7B');
  assert.deepEqual((prd.objects['ACCESS_PROFILE::Finance Users'].object as any).entitlements.map((e: any) => e.id), ['P-1']);
  // By name alone, as a file in Git has it, nothing tells the two apart.
  const { preflightObjects } = await import('../src/objectapi');
  const named = item('ACCESS_PROFILE', 'Finance Users', { enabled: true, source: { type: 'SOURCE', name: 'AD' }, entitlements: [{ type: 'ENTITLEMENT', name: 'Users' }] });
  const why = await preflightObjects(new IscClient({ name: 'acme', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' }), [named], { objects: Object.values(prd.objects) } as any);
  assert.match(why.join(), /needs entitlement "Users", and the target has 2 with that name on AD\. Only the attribute and the value tell them apart/);
  delete prd.objects['ACCESS_PROFILE::Finance Users'];
  prd.entitlements[prd.entitlements.length - 1].value = 'CN=Users,OU=Sales';
  const q = await plan('F8', ['ACCESS_PROFILE::Finance Users']);
  assert.match(q.blockers.join(), /no entitlement on "AD" in acme with memberOf = "CN=Users,OU=Finance"/);
});

const KINDS: Record<string, any> = {
  'JDBC with merging': { type: 'JDBC', connectorName: 'JDBC', connectorAttributes: { url: 'jdbc:oracle:thin:@db.acme.example:1521/HR', user: 'svc', SQL: 'select * from people order by id', mergeRows: true, indexColumns: ['id'], mergeColumns: ['role', 'dept'], partitionStatements: [], 'group.SQL': 'select * from roles', 'group.mergeRows': false } },
  'delimited file': { type: 'DelimitedFile', connectorName: 'Delimited File', connectorAttributes: { file: 'people.csv', delimiter: ',', hasHeader: true, mergeRows: true, indexColumn: 'id', mergeColumns: ['groups'], filterEmptyRecords: true, columnNames: ['id', 'name', 'groups'] } },
  'Active Directory': { type: 'Active Directory - Direct', connectorName: 'Active Directory - Direct', connectorAttributes: { forestSettings: [{ forestName: 'acme.example', gcServer: 'gc.acme.example' }], domainSettings: [{ domainDN: 'DC=acme,DC=example', servers: ['dc1', 'dc2'] }], searchDNs: [{ searchDN: 'OU=People,DC=acme,DC=example', searchScope: 'SUBTREE', iterateSearchFilter: '(objectClass=user)' }], 'group.searchDNs': [{ searchDN: 'OU=Groups' }], pageSize: 100 } },
  'web services': { type: 'Web Services', connectorName: 'Web Services', connectorAttributes: { genericWebServiceBaseUrl: 'https://api.acme.example', authenticationMethod: 'No Auth', connectionParameters: [
    { uniqueNameForEndPoint: 'Get people', operationType: 'Account Aggregation', contextUrl: '/people', httpMethodType: 'GET', header: { Accept: 'application/json' }, resMappingObj: { id: 'id', name: 'name' }, rootPath: '$.people', sequenceNumberForEndpoint: '1', pagingInitialOffset: 0, body: { bodyFormat: 'raw' } },
    { uniqueNameForEndPoint: 'Get groups', operationType: 'Group Aggregation', contextUrl: '/groups', httpMethodType: 'GET', header: {}, resMappingObj: { id: 'gid' }, rootPath: '$', sequenceNumberForEndpoint: '2', body: { bodyFormat: 'raw' } }] } },
};
for (const [kind, body] of Object.entries(KINDS)) {
  test(`${kind}: only what changed is written to the source, planning again finds nothing, and a rollback leaves it as it was`, async () => {
    const { sbx, prd } = env;
    const make = (d: string, id: string) => item('SOURCE', 'Acme App', { description: d, features: ['ENABLE'], ...structuredClone(body), ...{ schemas: [{ id: `${id}-a`, name: 'account', nativeObjectType: 'account', identityAttribute: 'id', displayAttribute: 'name', attributes: [{ name: 'id', type: 'STRING', isMulti: false }, { name: 'groups', type: 'STRING', isMulti: true }] }] } }, id);
    prd.add(make('before', 'P-APP')); sbx.add(make('after', 'S-APP'));
    const was = structuredClone(prd.objects['SOURCE::Acme App'].object) as any;
    const p = await plan('F9', ['SOURCE::Acme App']);
    assert.deepEqual(p.modifies['SOURCE::Acme App'].map((c: any) => c.path), ['description']);
    await deploy('F9');
    assert.deepEqual({ ...prd.objects['SOURCE::Acme App'].object, description: 'before' }, was, 'nothing else moved');
    const again = await plan('F10', ['SOURCE::Acme App']);
    assert.deepEqual([again.adds, again.modifies], [[], {}]);
    await back('F9');
    assert.deepEqual(prd.objects['SOURCE::Acme App'].object, was);
  });
}

test('identity attributes go in before the identity profile that fills them, by a call of their own; rules and transforms before the sources', async () => {
  const { sbx, prd } = env;
  prd.answers.set('GET /identity-attributes/v1', { status: 200, body: [{ name: 'displayName' }] });
  sbx.add(item('SOURCE', 'HR', {}, 'S-1')); prd.add(item('SOURCE', 'HR', {}, 'P-1'));
  sbx.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [{ name: 'costCentre' }] }, 'S-I'));
  sbx.add(item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', authoritativeSource: { type: 'SOURCE', id: 'S-1', name: 'HR' }, identityAttributeConfig: { enabled: true, attributeTransforms: [
    { identityAttributeName: 'costCentre', transformDefinition: { type: 'accountAttribute', attributes: { attributeName: 'cc', sourceName: 'HR' } } }] } }, 'S-P'));
  sbx.add(item('TRANSFORM', 'Acme T', { type: 'upper', attributes: {} }));
  const seen: string[][] = [];
  prd.onImport = (doc: any, preview: boolean) => { if (!preview) seen.push(doc.objects.map((o: any) => o.self.type)); };
  const p = await plan('F11', ['IDENTITY_OBJECT_CONFIG::Identity', 'IDENTITY_PROFILE::Acme People', 'TRANSFORM::Acme T']);
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.coverage.order.map((s: any) => s.keys), [['TRANSFORM::Acme T'], ['IDENTITY_OBJECT_CONFIG::Identity'], ['IDENTITY_PROFILE::Acme People']]);
  await deploy('F11');
  assert.deepEqual(seen, [['TRANSFORM'], ['IDENTITY_PROFILE']], 'SailPoint refuses the list of attributes in an import: they have a call of their own');
  assert.ok(prd.writes.some((w) => w.key === 'IDENTITY_ATTRIBUTE::costCentre'));
  const all = DEPLOY_ORDER.flatMap((x) => x.types), at = (t: string) => all.indexOf(t);
  assert.ok(at('ORG_CONFIG') < at('RULE') && at('RULE') < at('TRANSFORM') && at('TRANSFORM') < at('SOURCE') && at('SOURCE') < at('IDENTITY_OBJECT_CONFIG') && at('IDENTITY_OBJECT_CONFIG') < at('IDENTITY_PROFILE') && at('IDENTITY_PROFILE') < at('LIFECYCLE_STATE'));
});

test('ids inside the filter and the steps of a workflow become the ones of the target; one of another product stays; one that is missing there blocks', async () => {
  const { sbx, prd } = env;
  const S = 'a'.repeat(32), P = 'b'.repeat(32), R = 'c'.repeat(32), Q = 'd'.repeat(32), other = '11111111-2222-4333-8444-555555555555';
  sbx.add(item('SOURCE', 'HR', {}, S)); prd.add(item('SOURCE', 'HR', {}, P));
  sbx.add(item('ROLE', 'Acme Staff', { name: 'Acme Staff' }, R)); prd.add(item('ROLE', 'Acme Staff', { name: 'Acme Staff' }, Q));
  sbx.add(item('WORKFLOW', 'Acme Joiner', { name: 'Acme Joiner', enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:account-created', 'filter.$': `$[?(@.source.id == "${S}")]` } },
    definition: { start: 'Give', steps: { Give: { actionId: 'sp:access:manage', attributes: { addIdentities: 'x', roleIds: [R], tenant: other } } } } }, 'S-W'));
  const p = await plan('F12', ['WORKFLOW::Acme Joiner']);
  assert.deepEqual(p.blockers, []);
  await deploy('F12');
  const made = prd.objects['WORKFLOW::Acme Joiner'].object as any;
  assert.equal(made.trigger.attributes['filter.$'], `$[?(@.source.id == "${P}")]`);
  assert.deepEqual([made.definition.steps.Give.attributes.roleIds, made.definition.steps.Give.attributes.tenant], [[Q], other]);
  const again = await plan('F13', ['WORKFLOW::Acme Joiner']);
  assert.deepEqual([again.adds, again.modifies], [[], {}], 'the same workflow is no change');
  delete prd.objects['ROLE::Acme Staff']; delete prd.objects['WORKFLOW::Acme Joiner'];
  const gone = await plan('F14', ['WORKFLOW::Acme Joiner']);
  assert.match(gone.blockers.join(), /uses role "Acme Staff", which wasn't found/);
  assert.ok(!existsSync('runs/F14/deploy.json'));
});

test('an identity profile brings the identity attributes the target lacks, added to the target\'s own, and a rollback takes them away', async () => {
  const { sbx, prd } = env;
  const attr = (name: string, x: object = {}) => ({ name, displayName: name, attributeSources: [{ type: 'rule', properties: '' }], ...x });
  sbx.add(item('SOURCE', 'HR', {}, 'S-1')); prd.add(item('SOURCE', 'HR', {}, 'P-1'));
  sbx.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [attr('displayName', { searchable: true }), attr('costCentre'), attr('onlySandbox')] }, 'S-I'));
  prd.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [attr('displayName'), attr('onlyProd')] }, 'P-I'));
  sbx.add(item('IDENTITY_PROFILE', 'Acme People', { name: 'Acme People', authoritativeSource: { type: 'SOURCE', id: 'S-1', name: 'HR' }, identityAttributeConfig: { enabled: true, attributeTransforms: ['costCentre', 'displayName'].map((n) => (
    { identityAttributeName: n, transformDefinition: { type: 'accountAttribute', attributes: { attributeName: n, sourceName: 'HR' } } })) } }, 'S-P'));
  assert.match((await plan('G1', ['IDENTITY_PROFILE::Acme People'])).blockers.join(), /costCentre/);
  const p = await plan('G2', ['IDENTITY_PROFILE::Acme People'], { features: { ...ALL, identity_attributes: true } });
  assert.deepEqual(p.blockers, []);
  assert.deepEqual([p.includedDependencies.map((d: any) => d.key), p.coverage.order.map((s: any) => s.keys)], [['IDENTITY_OBJECT_CONFIG::Identity'], [['IDENTITY_OBJECT_CONFIG::Identity'], ['IDENTITY_PROFILE::Acme People']]]);
  const was = structuredClone(prd.objects['IDENTITY_OBJECT_CONFIG::Identity'].object) as any;
  await deploy('G2');
  const now = (prd.objects['IDENTITY_OBJECT_CONFIG::Identity'].object as any).objectAttributeDetails;
  assert.deepEqual(now.map((d: any) => d.name), ['displayName', 'onlyProd', 'costCentre'], 'nothing else of the sandbox, nothing of the target lost');
  assert.deepEqual(now[0], was.objectAttributeDetails[0]);
  assert.equal(await cli('rollback', '--run', 'runs/G2', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.ok(json('runs/G2/rollback.json').deleted.includes('IDENTITY_OBJECT_CONFIG::costCentre'));
  assert.deepEqual((prd.objects['IDENTITY_OBJECT_CONFIG::Identity'].object as any).objectAttributeDetails.map((d: any) => d.name), ['displayName', 'onlyProd']);
});

test('what calls a workflow by its id calls the target\'s: another workflow, a form and an event trigger, all new and in any order', async () => {
  const { sbx, prd } = env;
  const id = (n: number) => `${String(n).repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
  const flow = (name: string, n: number, body: object) => item('WORKFLOW', name, { name, enabled: false, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'A', steps: { A: { actionId: 'sp:http', attributes: body } } } }, id(n));
  // The first by name calls the last, and those two call each other.
  sbx.add(flow('Acme A', 1, { workflowId: id(3) })); sbx.add(flow('Acme B', 2, { workflowId: id(1) })); sbx.add(flow('Acme C', 3, { workflowId: id(1) }));
  sbx.add(item('FORM_DEFINITION', 'Acme Form', { name: 'Acme Form', formInput: [], formConditions: [], formElements: [{ id: 'e1', elementType: 'TEXT', config: { note: `calls ${id(2)}` } }] }, id(4)));
  const p = await plan('G3', ['WORKFLOW::Acme A', 'WORKFLOW::Acme B', 'WORKFLOW::Acme C', 'FORM_DEFINITION::Acme Form']);
  assert.deepEqual(p.blockers, []);
  await deploy('G3');
  const there = (k: string) => prd.objects[k] as any, calls = (n: string) => there(`WORKFLOW::${n}`).object.definition.steps.A.attributes.workflowId;
  assert.deepEqual([calls('Acme A'), calls('Acme B'), calls('Acme C')], [there('WORKFLOW::Acme C').self.id, there('WORKFLOW::Acme A').self.id, there('WORKFLOW::Acme A').self.id]);
  assert.equal(there('FORM_DEFINITION::Acme Form').object.formElements[0].config.note, `calls ${there('WORKFLOW::Acme B').self.id}`);
  assert.ok(!JSON.stringify(Object.values(prd.objects).map((x: any) => x.object)).match(/aaaa-4aaa-8aaa-aaaaaaaaaaaa/), 'no id of the sandbox is left');
  assert.equal(await cli('verify', '--run', 'runs/G3', '--actor', 'test-deployer'), 0);
  const q = await plan('G4', ['WORKFLOW::Acme A', 'WORKFLOW::Acme B', 'WORKFLOW::Acme C', 'FORM_DEFINITION::Acme Form']);
  assert.deepEqual([q.adds, q.modifies], [[], {}]);
  await back('G3', '--delete-added');
  assert.deepEqual(Object.keys(prd.objects).filter((k) => /Acme/.test(k)), []);
});

test('a workflow that is on and calls one that stays off is said in the plan; the one that is called is made and switched on first', async () => {
  const { sbx, prd } = env;
  const id = (n: number) => `${String(n).repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
  const flow = (name: string, n: number, enabled: boolean, calls?: string, trigger: object = { type: 'EVENT', attributes: { id: 'idn:identity-created' } }) => item('WORKFLOW', name, { name, enabled, trigger, definition: { start: 'A', steps: { A: { actionId: 'sp:http', attributes: calls ? { url: `https://acme.example/${calls}` } : {} } } } }, id(n));
  const said = (p: any) => p.cautions.filter((c: any) => c.id.startsWith('wf-calls:')).map((c: any) => c.text);
  // Both new. The main one is on, the other off.
  sbx.add(flow('Acme Main', 1, true, id(2))); sbx.add(flow('Acme Sub', 2, false));
  const both = ['WORKFLOW::Acme Main', 'WORKFLOW::Acme Sub'];
  let p = await plan('W1', both);
  assert.equal(said(p).length, 1); assert.match(said(p)[0], /^WORKFLOW::Acme Main calls WORKFLOW::Acme Sub, but Acme Sub is off in .* after the deployment\. The call will fail\. Switch on Acme Sub/);
  // Started from outside: on in the sandbox, and off here until its trigger has credentials.
  sbx.add(flow('Acme Sub', 2, true, undefined, { type: 'EXTERNAL', attributes: {} }));
  p = await plan('W2', both);
  assert.match(said(p)[0], /is off in .* until its trigger has credentials there/);
  // Both on: nothing to say, and the called one is there and on before the main one is made.
  sbx.add(flow('Acme Sub', 2, true));
  p = await plan('W3', both);
  assert.deepEqual(said(p), []);
  await deploy('W3');
  assert.deepEqual(Object.keys(prd.objects).filter((k) => /Acme (Main|Sub)/.test(k)), ['WORKFLOW::Acme Sub', 'WORKFLOW::Acme Main'], 'in the order they were made');
  const there = (k: string) => (prd.objects[`WORKFLOW::${k}`] as any);
  assert.ok(there('Acme Main').object.enabled && there('Acme Sub').object.enabled);
  assert.ok(there('Acme Main').object.definition.steps.A.attributes.url.endsWith(there('Acme Sub').self.id));
  // Only the called one changes: the plan says who calls it while it is off for a moment.
  sbx.add({ ...flow('Acme Sub', 2, true), object: { ...(flow('Acme Sub', 2, true).object as any), description: 'other' } } as any);
  p = await plan('W4', ['WORKFLOW::Acme Sub']);
  assert.match(p.cautions.find((c: any) => c.id === 'wf-off:WORKFLOW::Acme Sub').text, /WORKFLOW::Acme Main calls it\.$/);
  // It was switched off in the target by hand and is changed: it stays off, and the main one, not in this deployment, is on.
  there('Acme Sub').object.enabled = false;
  p = await plan('W5', ['WORKFLOW::Acme Sub']);
  assert.match(said(p)[0], /^WORKFLOW::Acme Main calls WORKFLOW::Acme Sub, but Acme Sub is off/);
  // Neither is in the deployment: that is how the tenant was before.
  p = await plan('W6', ['WORKFLOW::Acme Sub'].slice(1).concat('TRANSFORM::Email Lower'));
  assert.deepEqual(said(p), []);
  await back('W3', '--delete-added');
  assert.deepEqual(Object.keys(prd.objects).filter((k) => /Acme (Main|Sub)/.test(k)), []);
});

test('two workflows from files that say nothing of each other but an id: the called one is made first, and an id nobody knows is said', async () => {
  const { readFolder } = await import('../src/gitfiles'), { mkdirSync } = await import('node:fs');
  const id = (n: number) => `${String(n).repeat(8)}-cccc-4ccc-8ccc-cccccccccccc`;
  mkdirSync('w/workflow', { recursive: true });
  const file = (name: string, n: number, calls?: string) => writeFileSync(`w/workflow/${name}.json`, JSON.stringify({ type: 'WORKFLOW', name, id: id(n), object: { name, enabled: true, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } },
    definition: { start: 'A', steps: { A: { actionId: 'sp:http', attributes: calls ? { url: `https://acme.example/workflows/execute/external/${calls}` } : {} } } } } }));
  file('Acme Main', 1, id(2)); file('Acme Sub', 2);
  const planned = async (run: string) => {
    writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: ALL } }));
    writeFileSync('g.json', JSON.stringify(readFolder('w')));
    await cli('plan', '--bundle', 'g.json', '--run', `runs/${run}`, '--ticket', run, '--title', run, '--author', 'test-author');
    return json(`runs/${run}/plan.json`);
  };
  assert.ok(!(await planned('G1')).cautions.some((c: any) => /^wf-(calls|unknown):/.test(c.id)));
  await deploy('G1');
  assert.deepEqual(Object.keys(env.prd.objects).filter((k) => /Acme (Main|Sub)/.test(k)), ['WORKFLOW::Acme Sub', 'WORKFLOW::Acme Main']);
  assert.ok((env.prd.objects['WORKFLOW::Acme Main'] as any).object.definition.steps.A.attributes.url.endsWith((env.prd.objects['WORKFLOW::Acme Sub'] as any).self.id));
  assert.equal(await cli('verify', '--run', 'runs/G1', '--actor', 'test-deployer'), 0);
  // Once there, the main one keeps the address it has in the target: planned again, nothing changes.
  const again = await planned('G2');
  assert.deepEqual([again.adds, again.modifies], [[], {}]);
  file('Acme Other', 3, id(7));
  assert.match((await planned('G3')).cautions.find((c: any) => c.id === 'wf-unknown:WORKFLOW::Acme Other').text, /calls another workflow by its id \(77777777-.*can't find that workflow/);
});

test('files that name others by an id alone: every kind gets the name, and two workflows that call each other end with the ids of the target', async () => {
  const { readFolder } = await import('../src/gitfiles'), { mkdirSync } = await import('node:fs');
  const id = (n: number) => `${String(n).repeat(8)}-dddd-4ddd-8ddd-dddddddddddd`, hex = (n: number) => String(n).repeat(32);
  const file = (dir: string, type: string, name: string, own: string, object: object) => { mkdirSync(`w/${dir}`, { recursive: true }); writeFileSync(`w/${dir}/${name}.json`, JSON.stringify({ type, name, id: own, object: { name, ...object } })); };
  const flow = (name: string, n: number, calls: string) => file('workflow', 'WORKFLOW', name, id(n), { enabled: true, trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'A', steps: { A: { actionId: 'sp:http', attributes: { url: `https://acme.example/workflows/execute/external/${calls}` } } } } });
  flow('Acme One', 1, id(2)); flow('Acme Two', 2, id(1));
  file('governance-group', 'GOVERNANCE_GROUP', 'Acme Approvers', id(3), {});
  file('access-profile', 'ACCESS_PROFILE', 'Acme Basic', hex(4), {});
  file('source', 'SOURCE', 'Acme HR', hex(5), {});
  file('role', 'ROLE', 'Acme Role', hex(6), { accessRequestConfig: { approvalSchemes: [{ approverType: 'GOVERNANCE_GROUP', approverId: id(3) }, { approverType: 'WORKFLOW', approverId: id(1) }] }, membership: { criteria: { key: { type: 'ACCOUNT', sourceId: hex(5) } } } });
  file('lifecycle-state', 'LIFECYCLE_STATE', 'Acme Staff - leaver', hex(7), { accessProfileIds: [hex(4)], accountActions: [{ action: 'DISABLE', sourceIds: [hex(5)] }] });
  const refs = Object.fromEntries(readFolder('w').objects.map((o: any) => [o.self.name, (o.references ?? []).map((r: any) => `${r.type}::${r.name}`).sort()]));
  assert.deepEqual(refs['Acme Role'], ['GOVERNANCE_GROUP::Acme Approvers', 'SOURCE::Acme HR', 'WORKFLOW::Acme One']);
  assert.deepEqual(refs['Acme Staff - leaver'], ['ACCESS_PROFILE::Acme Basic', 'SOURCE::Acme HR']);
  assert.deepEqual([refs['Acme One'], refs['Acme Two'], refs['Acme HR']], [['WORKFLOW::Acme Two'], ['WORKFLOW::Acme One'], []]);
  // The two that call each other: no order fits both, so the first is written again once the second is there.
  const both = readFolder('w'); writeFileSync('g.json', JSON.stringify({ ...both, objects: both.objects.filter((o) => o.self!.type === 'WORKFLOW') }));
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: ALL } }));
  await cli('plan', '--bundle', 'g.json', '--run', 'runs/G4', '--ticket', 'G4', '--title', 'G4', '--author', 'test-author');
  await deploy('G4');
  const there = (n: string) => env.prd.objects[`WORKFLOW::${n}`] as any;
  assert.ok(there('Acme One').object.definition.steps.A.attributes.url.endsWith(there('Acme Two').self.id), 'one calls two');
  assert.ok(there('Acme Two').object.definition.steps.A.attributes.url.endsWith(there('Acme One').self.id), 'two calls one');
  assert.equal(await cli('verify', '--run', 'runs/G4', '--actor', 'test-deployer'), 0);
});

test('values per tenant in lists: one entry, a part of an entry, several in the place of one, and the whole list', async () => {
  const { applyTenantValues, toPlaceholders } = await import('../src/tenantvalues');
  const { fillPlaceholders } = await import('../src/gitfiles');
  const one = (object: any) => ({ version: 1, objects: [{ version: 1, self: { type: 'SOURCE', id: 'a', name: 'HR' }, object }] }) as any;
  const val = (name: string, sb: string, prod: string, extra: object = {}) => ({ name, types: [], path: '', values: { Sandbox: sb, Production: prod }, ...extra }) as any;
  const values = [val('OU', 'OU=Test', 'OU=Staff'), val('HOST', 'sb.acme.example', 'acme.example', { inside: true }), val('DCS', '["dc-sb"]', '["dc1","dc2"]', { path: '$..servers' })];
  const object = { searchDNs: ['OU=Common', 'OU=Test'], urls: ['https://sb.acme.example/a', 'https://other.example'], servers: ['dc-sb'], nested: [{ servers: ['dc-sb'] }] };
  const want = { searchDNs: ['OU=Common', 'OU=Staff'], urls: ['https://acme.example/a', 'https://other.example'], servers: ['dc1', 'dc2'], nested: [{ servers: ['dc1', 'dc2'] }] };
  assert.deepEqual(applyTenantValues(one(object), values, ['Production']).bundle.objects[0].object, want);
  const held = toPlaceholders(one(object).objects[0], values).object as any;
  assert.deepEqual(held, { searchDNs: ['OU=Common', '%%OU%%'], urls: ['https://%%HOST%%/a', 'https://other.example'], servers: '%%DCS:json%%', nested: [{ servers: '%%DCS:json%%' }] });
  assert.deepEqual(fillPlaceholders(one(held), values, ['Production']).bundle.objects[0].object, want);
  // Written by hand: a list in the place of one entry puts its entries there.
  assert.deepEqual(fillPlaceholders(one({ servers: ['dc0', '%%DCS:json%%', 'dc9'] }), values, ['Production']).bundle.objects[0].object, { servers: ['dc0', 'dc1', 'dc2', 'dc9'] });
  assert.deepEqual(fillPlaceholders(one({ ports: ['%%P:json%%'] }), [val('P', '[1]', '[636]')], ['Production']).bundle.objects[0].object, { ports: [636] });
});

test('an id becomes the target id exactly as SailPoint writes it there, whichever way the sandbox writes its own', async () => {
  const { Resolver } = await import('../src/objectapi');
  const plain = 'ad2ff5b570b440358a759c078b0a27fb', uuid = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const with32 = '2c9180867f1a4b0d8c6e5f4a3b2c1d0e', with36 = '1a2b3c4d-5e6f-4000-8000-000000000009';
  const r = new Resolver(env.sbx as any, { version: 1, objects: [] } as any);
  r.map(with36, plain); r.map(with32, uuid);
  assert.equal(r.ids.get(with36), plain, 'no dashes that the target has not');
  assert.equal(r.ids.get(with32), uuid, 'nor without those it has');
  r.map('3c9180867f1a4b0d8c6e5f4a3b2c1d0e', plain);
  assert.equal(r.ids.get('3c918086-7f1a-4b0d-8c6e-5f4a3b2c1d0e'), 'ad2ff5b5-70b4-4035-8a75-9c078b0a27fb', 'an id written the other way inside a text stays written that way');
});

test('a workflow that names a source by its id reads the same, in whatever order SailPoint lists the source and its settings', async () => {
  const { normalize } = await import('../src/spconfig'), { compare } = await import('../src/drift');
  const id = '2c9180867f1a4b0d8c6e5f4a3b2c1d77';
  const source = item('SOURCE', 'Acme HR', { description: 's' }, id), kind = item('MACHINE_CLASSIFICATION', 'Acme HR', { sourceId: id }, id), plan1 = item('SOURCE_SCHEDULE', 'Acme HR / ACCOUNT_AGGREGATION', { cronExpression: 'x' }, id);
  const flow = item('WORKFLOW', 'Acme Flow', { definition: { start: 'A', steps: { A: { attributes: { q: `source.id:${id}` } } } } });
  const doc = (...objects: any[]) => ({ version: 1, objects }) as any;
  const one = normalize(doc(source, kind, plan1, flow)), two = normalize(doc(kind, plan1, flow, source));
  assert.deepEqual(compare(one, two).changed, {});
  assert.match(JSON.stringify(one['WORKFLOW::Acme Flow']), /source\.id:SOURCE::Acme HR/);
});

test('a source on a connector of the company\'s own has the connector\'s id as its type, another one in each tenant: no difference', async () => {
  const { compareForDeploy } = await import('../src/drift');
  const of = (type: string, more: object = {}) => ({ 'SOURCE::Acme Own': { name: 'Acme Own', type, ...more } }) as any;
  assert.deepEqual(compareForDeploy(of('acme-saas'), of('335d9a4e-6de9-4b99-810e-d4ffa73eb5d0')).changed, {});
  assert.deepEqual(compareForDeploy(of('61150497-4128-4f7b-9fcf-30644f4905ea'), of('335d9a4e-6de9-4b99-810e-d4ffa73eb5d0')).changed, {});
  assert.ok(compareForDeploy(of('DelimitedFile'), of('JDBC')).changed['SOURCE::Acme Own'], 'another type of connector is one');
});

test('a rollback does not ask about what SailPoint writes into a source when an identity profile starts or stops to use it', async () => {
  const { sbx, prd } = env, { changedSinceDeploy } = await import('../src/pipeline'), { Run } = await import('../src/run'), { IscClient } = await import('../src/client');
  const body = (d: string) => ({ description: d, connectorName: 'Delimited File', type: 'DelimitedFile', connectorAttributes: { delimiter: ';' } });
  sbx.add(item('SOURCE', 'Acme Feed', body('two'))); prd.add(item('SOURCE', 'Acme Feed', body('one')));
  await plan('F22', ['SOURCE::Acme Feed']); await deploy('F22');
  await cli('verify', '--run', 'runs/F22', '--actor', 'test-deployer', '--wait', '0');
  const target = new IscClient({ name: 'acme', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' }), o = prd.objects['SOURCE::Acme Feed'].object as any;
  o.connectorAttributes = { ...o.connectorAttributes, cloudIdentityProfileName: 'Acme Staff', cloudAuthoritativeSourcePrecedence: 140 };
  assert.deepEqual(await changedSinceDeploy(new Run('runs/F22'), target), []);
  o.description = 'three';
  assert.deepEqual(await changedSinceDeploy(new Run('runs/F22'), target), [{ key: 'SOURCE::Acme Feed', fields: ['description'] }]);
});

test('an identity profile SailPoint does not let go for a long time, and the source it uses, are tried again by themselves later', async () => {
  const { prd } = env, { deleteAdded, useSourceRetrySeconds } = await import('../src/cleanup'), { IscClient } = await import('../src/client');
  prd.add(item('SOURCE', 'Acme Feed', { description: 'x' }, 'P-F')); prd.add(item('IDENTITY_PROFILE', 'Acme People', { authoritativeSource: { type: 'SOURCE', id: 'P-F', name: 'Acme Feed' } }, 'P-P'));
  const target = new IscClient({ name: 'acme', baseUrl: prd.baseUrl, clientId: 'x', clientSecret: 'y' }), keys = ['SOURCE::Acme Feed', 'IDENTITY_PROFILE::Acme People'];
  useSourceRetrySeconds(0); prd.profileBusy = 50; prd.sourceBusy = 1;
  try {
    const first = await deleteAdded(target, keys);
    assert.deepEqual([first.deleted, first.failed.map((f) => f.key)], [[], ['IDENTITY_PROFILE::Acme People', 'SOURCE::Acme Feed']]);
    assert.ok(first.waitUntil && Date.parse(first.waitUntil) > Date.now());
    assert.match(first.failed[0].reason, /in progress/);
    prd.profileBusy = 0;
    const second = await deleteAdded(target, keys);
    assert.deepEqual([second.deleted.sort(), second.waitUntil], [['IDENTITY_PROFILE::Acme People', 'SOURCE::Acme Feed'], undefined]);
  } finally { useSourceRetrySeconds(10); prd.profileBusy = 0; prd.sourceBusy = 0; }
});

test('damaged files: a page says which one, and other deployments still open', async () => {
  const { Run } = await import('../src/run'), { select } = await import('../src/spconfig'), { loadPolicy } = await import('../src/policy'), { secretsKey } = await import('../src/connections');
  const fs = await import('node:fs'), dir = fs.mkdtempSync(join(tmpdir(), 'iscdm-damage-'));
  const run = new Run(`${dir}/runs/A`);
  for (const text of ['null', '[1]']) { fs.writeFileSync(`${dir}/runs/A/plan.json`, text); assert.throws(() => run.load('plan.json'), /its file plan\.json is damaged/); }
  fs.writeFileSync(`${dir}/runs/A/audit.jsonl`, '[1,"x"]\nnull\n{"at":"2026-01-01T00:00:00Z","event":"planned","actor":"a"}\n');
  assert.deepEqual(run.events().map((e) => e.event), ['planned']);
  fs.writeFileSync(`${dir}/policy.json`, 'null'); assert.throws(() => loadPolicy(`${dir}/policy.json`), /is damaged/);
  fs.writeFileSync(`${dir}/connections.key`, ''); const kept = process.env.ISCDM_SECRETS_KEY; delete process.env.ISCDM_SECRETS_KEY;
  try { assert.throws(() => secretsKey(dir), /key file .*connections\.key is damaged/); } finally { if (kept) process.env.ISCDM_SECRETS_KEY = kept; }
  const doc = { objects: [item('TRANSFORM', '*', {}, '1'), item('TRANSFORM', 'Other', {}, '2')] } as any;
  assert.deepEqual(select(doc, ['TRANSFORM::*']).objects.map((o) => o.self!.name), ['*']);
  assert.equal(select({ objects: doc.objects.slice(1) } as any, ['TRANSFORM::*']).objects.length, 1);
});

test('a file in Git with something else where SailPoint has a list is named, with the field', async () => {
  const { fromFile } = await import('../src/gitfiles');
  const file = (type: string, object: object) => JSON.stringify({ type, name: 'Acme', object: { name: 'Acme', ...object } });
  assert.throws(() => fromFile(file('ROLE', { segments: 12.5 }), 'role/acme.json'), /role\/acme\.json: "segments" has to be a list, in square brackets\./);
  assert.throws(() => fromFile(file('IDENTITY_PROFILE', { identityAttributeConfig: { attributeTransforms: {} } }), 'x.json'), /"identityAttributeConfig\.attributeTransforms" has to be a list/);
  for (const ok of [null, [], '%%SEGMENTS:json%%']) fromFile(file('ROLE', { segments: ok }), 'x.json');
  assert.throws(() => fromFile(file('WORKFLOW', { definition: { start: 'A', steps: { A: null } } }), 'x.json'), /the step "A" is empty/);
  fromFile(file('TRANSFORM', { attributes: { schemas: 'x' } }), 'x.json');
});

test('what the app says in its own words is shown, also when it is refused without a job', async () => {
  const { statusFor } = await import('../src/requests'), { IscError } = await import('../src/client');
  assert.deepEqual([new IscError('Not saved: ...'), new IscError('x', 500), new IscError('x', 401), new IscError('x', 409), new TypeError('x'), Object.assign(new Error('x'), { status: 404 })].map(statusFor), [422, 502, 502, 409, 500, 404]);
});

test('a source put back: a setting that was a text and became a list, was empty or had nothing; the order of its servers', async () => {
  const { withEdits, withPlanned } = await import('../src/coverage'), { normalize } = await import('../src/spconfig'), { compareForDeploy } = await import('../src/drift');
  const before = { connectorAttributes: { a: 'x', b: '', c: null, keep: 1 } }, now = { id: '1', connectorAttributes: { a: ['x', 'y'], b: 'set', c: { k: 1 }, keep: 1 } };
  const back = withEdits(withPlanned(now, before, { listsWin: true, fillEmpty: true }), before, ['connectorAttributes.a', 'connectorAttributes.b', 'connectorAttributes.c'], true);
  assert.deepEqual(back.connectorAttributes, before.connectorAttributes);
  const doc = (servers: string[]) => ({ version: 1, objects: [item('SOURCE', 'Acme AD', { connectorAttributes: { servers, others: servers } })] }) as any;
  const d = compareForDeploy(normalize(doc(['a', 'b'])), normalize(doc(['b', 'a'])));
  assert.deepEqual(Object.values(d.changed).flat().map((x: any) => x.path), ['connectorAttributes.servers[0]', 'connectorAttributes.servers[1]']);
});

test('an object renamed after the deployment is not taken for one the export left out', async () => {
  const { leftOut } = await import('../src/leftout'), { IscClient } = await import('../src/client');
  const target = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
  const one = item('GOVERNANCE_GROUP', 'Acme G', { id: 'G1', name: 'Acme G', description: 'x' }, 'G1'); env.prd.add(structuredClone(one));
  assert.equal((await leftOut(target, [one], [])).length, 1);
  const there = env.prd.objects['GOVERNANCE_GROUP::Acme G']; there.object!.name = 'Acme G2'; there.self!.name = 'Acme G2';
  assert.equal((await leftOut(target, [one], [])).length, 0);
});

test('a source deleted while the whole tenant is being exported is left out, and the export goes on', async () => {
  const { exportExtras, stageExport } = await import('../src/gitexport'), { IscClient } = await import('../src/client');
  const client = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' });
  env.prd.add(item('SOURCE', 'Acme Stays', { name: 'Acme Stays' }, 'P-S'));
  const items = [item('SOURCE', 'Acme Gone', { name: 'Acme Gone' }, 'P-GONE'), item('SOURCE', 'Acme Stays', { name: 'Acme Stays' }, 'P-S')] as any[];
  const x = await exportExtras(client, items, items, null);
  const { mkdtempSync } = await import('node:fs');
  assert.deepEqual(stageExport(items, [], mkdtempSync(join(tmpdir(), 'iscdm-git-')), '', x).files.map((f) => f.path), ['source/Acme Stays.json']);
});

test('the list of connectors is read once for many new sources, and again for one it does not have', async () => {
  const { connectorFor } = await import('../src/connectors'), { IscClient } = await import('../src/client');
  const x = (env.prd as any).ext; x.connectorList = [{ name: 'Active Directory', scriptName: 'active-directory' }];
  const target = new IscClient({ name: 'acme', baseUrl: env.prd.baseUrl, clientId: 'x', clientSecret: 'y' }), reads = () => env.prd.calls.filter((c) => /^GET \/connectors/.test(c)).length;
  for (let i = 0; i < 5; i++) assert.equal((await connectorFor(target, { connector: 'active-directory' }))?.name, 'Active Directory');
  assert.equal(reads(), 1);
  x.connectorList.push({ name: 'Acme CRM', scriptName: 'crm' });
  assert.equal((await connectorFor(target, { connector: 'crm' }))?.name, 'Acme CRM');
  assert.equal(reads(), 2);
});

test('a feature that is off: a pipeline is told where in policy.json, the app where in Settings', async () => {
  const { featureOffText, rulesAreAFile } = await import('../src/extras');
  assert.match(featureOffText('tenant_values'), /Settings, Features\.$/);
  rulesAreAFile(true);
  try { assert.match(featureOffText('tenant_values'), /in policy\.json, under "extras", "features": "tenant_values": true\.$/); } finally { rulesAreAFile(false); }
});

test('an identity profile that fills an attribute SailPoint has and leaves out of its list is not blocked, and the attribute not added', async () => {
  const { sbx, prd } = env;
  for (const f of [sbx, prd]) f.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [{ name: 'inactive', displayName: 'Inactive' }, { name: 'uid', displayName: 'User name' }] }, 'I'));
  sbx.add(item('IDENTITY_PROFILE', 'Staff', { priority: 10, identityAttributeConfig: { enabled: true, attributeTransforms: [{ identityAttributeName: 'inactive', transformDefinition: { type: 'static', attributes: { value: 'false' } } }] } }, 'S-P'));
  const p = await plan('IN', ['IDENTITY_PROFILE::Staff']);
  assert.deepEqual([p.blockers.filter((b: string) => /attribute/.test(b)), p.adds, Object.keys(p.modifies)], [[], ['IDENTITY_PROFILE::Staff'], []]);
});

test('a new identity profile whose priority somebody took since the plan gets the next free one, and the check knows it', async () => {
  const { sbx, prd } = env, people = (name: string, priority: number, id: string) => item('IDENTITY_PROFILE', name, { priority, identityAttributeConfig: { enabled: true, attributeTransforms: [] } }, id);
  sbx.add(people('Acme New', 20, 'S-P'));
  prd.add(people('Acme Staff', 10, 'P-1'));
  await plan('PRIO', ['IDENTITY_PROFILE::Acme New']);
  prd.add(people('Acme Meanwhile', 20, 'P-2'));
  const sent: number[] = [];
  prd.onImport = (doc: any, preview: boolean) => { if (!preview) sent.push(...doc.objects.map((o: any) => o.object.priority)); };
  await deploy('PRIO');
  assert.deepEqual(sent, [30]);
  await cli('verify', '--run', 'runs/PRIO', '--actor', 'test-deployer');
  assert.deepEqual(json('runs/PRIO/verify.json').configCheck.mismatched, {});
});

test('a source chosen with a deployment and the same in the target is not sent; one with two delete thresholds is told', async () => {
  const { sbx, prd } = env, src = (n: number) => ({ description: 'same', deleteThreshold: 10, connectorAttributes: { deleteThresholdPercentage: n } });
  sbx.add(item('SOURCE', 'HR', src(10), 'S-1')); prd.add(item('SOURCE', 'HR', src(10), 'P-1'));
  sbx.add(item('SOURCE', 'CRM', src(12), 'S-2'));
  sbx.add(item('TRANSFORM', 'Acme T', { type: 'static', attributes: { value: 'a' } }, 'S-T'));
  const seen: string[] = [];
  prd.onImport = (doc: any, preview: boolean) => { if (!preview) seen.push(...doc.objects.map((o: any) => `${o.self.type}::${o.self.name}`)); };
  const p = await plan('SAME', ['SOURCE::HR', 'SOURCE::CRM', 'TRANSFORM::Acme T']);
  assert.deepEqual([p.adds, Object.keys(p.modifies)], [['SOURCE::CRM', 'TRANSFORM::Acme T'], []]);
  assert.deepEqual(p.cautions.filter((c: any) => c.id.startsWith('threshold:')).map((c: any) => c.key), ['SOURCE::CRM']);
  await deploy('SAME');
  assert.ok(!seen.includes('SOURCE::HR') && !prd.writes.some((w: any) => w.key === 'SOURCE::HR'), seen.join());
});

test('the list of identity attributes itself: one is new, one is changed, what only the target has stays; the rollback puts all of it back', async () => {
  const { sbx, prd } = env, attr = (name: string, x: object = {}) => ({ name, displayName: name, attributeSources: [{ type: 'rule', properties: name }], ...x });
  sbx.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [attr('badge', { displayName: 'Badge number' }), attr('costCentre')] }, 'S-I'));
  prd.add(item('IDENTITY_OBJECT_CONFIG', 'Identity', { objectAttributeDetails: [attr('badge', { displayName: 'Badge', attributeSources: null }), attr('inactive'), attr('onlyProd')] }, 'P-I'));
  const list = () => (prd.objects['IDENTITY_OBJECT_CONFIG::Identity'].object as any).objectAttributeDetails.map((d: any) => [d.name, d.displayName]);
  const was = list(), p = await plan('IA', ['IDENTITY_OBJECT_CONFIG::Identity']);
  assert.deepEqual(p.modifies['IDENTITY_OBJECT_CONFIG::Identity'].map((c: any) => c.path).sort(), ['objectAttributeDetails[badge].displayName', 'objectAttributeDetails[costCentre]'], 'nothing is shown as taken away');
  await deploy('IA');
  assert.deepEqual(list(), [['badge', 'Badge number'], ['inactive', 'inactive'], ['onlyProd', 'onlyProd'], ['costCentre', 'costCentre']]);
  // A profile that came with it is written into the attributes by SailPoint: no difference the check may complain about.
  for (const d of (prd.objects['IDENTITY_OBJECT_CONFIG::Identity'].object as any).objectAttributeDetails) if (d.name !== 'inactive') d.attributeSources = [{ type: 'rule', properties: 'profile' }];
  assert.equal(await cli('verify', '--run', 'runs/IA', '--actor', 'test-deployer'), 0);
  assert.deepEqual(JSON.parse(readFileSync('runs/IA/verify.json', 'utf8')).configCheck.mismatched, {});
  assert.equal(fieldList(['objectAttributeDetails[badge].attributeSources']), 'Identity attribute badge / where its value comes from (objectAttributeDetails[badge].attributeSources)');
  const again = await plan('IA2', ['IDENTITY_OBJECT_CONFIG::Identity']);
  assert.deepEqual([again.adds, again.modifies], [[], {}]);
  await back('IA');
  assert.deepEqual(list(), was);
});
