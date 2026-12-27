/** The table of values per application: finding the fields, Excel and back, and what a deploy makes of it. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { main } from '../src/cli';
import { validateExtras } from '../src/extras';
import { envFor, loadSecretBundles, namesFor, secretVarName } from '../src/secretvars';
import { item } from '../src/testing/fakeTenant';
import { applyTenantValues, parsePath } from '../src/tenantvalues';
import { ValueRow, differsByTenant, findRows, fromCsv, likelyFields, fromProperties, fromXlsx, placeholderName, rowsOf, templates, toCsv, toProperties, toXlsx, withProperties, withRows } from '../src/valuetable';
import { zip } from '../src/zip';
import { Env, setup } from './helpers';

const src = (name: string, a: object) => item('SOURCE', name, { name, connectorAttributes: a });
const hr = { url: 'https://hr-sandbox.acme.test/api', username: 'svc-sandbox', password: '********', pageSize: 100, encrypted: 'password', connectorClass: 'sailpoint.connector.Rest', port: '8443' };
const url = '$.connectorAttributes.url';

test('fields that usually differ between tenants, and those that do not', () => {
  for (const [k, v] of [['url', 'https://x.acme.test'], ['host', 'db1'], ['clientId', 'abc'], ['client_id', 'abc'], ['IQServiceHost', 'iq1'], ['userName', 'svc'], ['anything', 'ldap://dc1:389'], ['notify', 'ops@acme.test'], ['domainDN', 'DC=acme,DC=test']] as const) assert.equal(differsByTenant(k, v), true, k);
  for (const [k, v] of [['pageSize', 100], ['enabled', true], ['connectorClass', 'sailpoint.connector.Rest'], ['usernameAttribute', 'uid'], ['url', '/users'], ['url', '{{$.step.url}}'], ['description', 'hello'], ['host', '']] as const) assert.equal(differsByTenant(k, v), false, k);
  const w = item('WORKFLOW', 'Acme Flow', { definition: { steps: { 'HTTP Request': { attributes: { url: 'https://api-sandbox.acme.test', oAuthClientId: 'c1', headers: { 'x-api-key': 'abcdefgh123' } } } } } });
  assert.deepEqual(likelyFields(w).map((f) => f.path.join('/')), ['definition/steps/HTTP Request/attributes/url', 'definition/steps/HTTP Request/attributes/oAuthClientId']);
});

test('rows found: values of the tenants that have the object, new ones empty, equal ones left out, saved ones kept', () => {
  const rows = findRows([src('HR', hr), src('Same', { url: 'https://saas.acme.test' }), src('New', { host: 'sb1', password: '********' })],
    [{ name: 'qa', items: [src('HR', { ...hr, url: 'https://hr-qa.acme.test/api' }), src('Same', { url: 'https://saas.acme.test' })] }],
    [{ key: 'SOURCE::HR', field: '$.connectorAttributes.username', secret: false, values: { qa: 'svc-qa' } }]);
  const show = rows.map((r) => [r.key, r.field.split('.').pop(), r.secret, r.values.qa ?? '', r.newIn.join()]);
  assert.deepEqual(show, [
    ['SOURCE::HR', 'url', false, 'https://hr-qa.acme.test/api', ''], ['SOURCE::HR', 'username', false, 'svc-qa', ''], ['SOURCE::HR', 'password', true, '', ''],
    ['SOURCE::New', 'host', false, '', 'qa'], ['SOURCE::New', 'password', true, '', 'qa'],
  ]);
  assert.equal(rows[2].now.qa, 'set');
  assert.ok(!JSON.stringify(rows).includes('****'));
});

test('the table goes to Excel and back unchanged, and is kept as ordinary values and variable names', () => {
  const rows: ValueRow[] = [
    { key: 'SOURCE::Acme, "HR"', field: url, secret: false, values: { qa: '=cmd', prod: 'a;b' } },
    { key: 'SOURCE::Acme, "HR"', field: '$.connectorAttributes.password', secret: true, values: { prod: 'ISCDM_SECRET_PROD_HR' } },
    { key: 'WORKFLOW::Flow', field: "$.definition.steps['HTTP Request'].attributes.url", secret: false, values: { Sandbox: 'https://a', qa: '+1' } },
  ];
  const csv = toCsv(rows, ['qa', 'prod']);
  assert.ok(csv.includes("'=cmd") && csv.includes("'+1"), 'no cell starts a formula');
  assert.deepEqual(fromCsv(csv, ['qa', 'prod']), { rows, problems: [] });
  assert.deepEqual(fromCsv(`Object;Field;qa\nSOURCE::HR;connectorAttributes.url;https://q\n`, ['qa']).rows, [{ key: 'SOURCE::HR', field: url, secret: false, values: { qa: 'https://q' } }]);
  const x = withRows({ tenant_values: [{ name: 'HOST', types: [], path: '$..host', values: { qa: 'h' } }], secret_env: [] }, rows);
  assert.deepEqual(validateExtras(x).problems, []);
  assert.deepEqual(x.tenant_values.map((v) => v.name), ['HOST', 'ACME_HR_URL', 'FLOW_STEPS_HTTP_REQUEST_URL']);
  assert.deepEqual(rowsOf(validateExtras(x).extras), rows);
  // A field keeps its placeholder, since files in Git hold it.
  x.tenant_values[1].name = 'KEEP_ME';
  assert.equal(withRows(x, rows).tenant_values[1].name, 'KEEP_ME');
  assert.equal(placeholderName('SOURCE::HR', url, new Set(['HR_URL'])), 'HR_URL_2');
});

test('a file with mistakes: each is named, a password typed into it is neither shown nor kept', () => {
  const r = fromCsv(['Object,Field,Kind,qa,Moon', 'HR,url,value,x,', 'SOURCE::HR,$..url,value,x,', 'SOURCE::HR,connectorAttributes.password,secret,Hunter2!,', 'SOURCE::HR,connectorAttributes.url,value,a,', 'SOURCE::HR,connectorAttributes.url,value,b,'].join('\n'), ['qa']);
  assert.equal(r.problems.length, 5);
  assert.ok(!JSON.stringify(r).includes('Hunter2'));
  assert.deepEqual(r.rows.map((x) => x.values), [{ qa: 'b' }, {}]);
  assert.match(fromCsv('a,b\n1,2', ['qa']).problems[0], /first line needs/);
});

test('a place with a name that has spaces is replaced', () => {
  assert.deepEqual(parsePath("$.steps['HTTP Request'].url"), [{ key: 'steps' }, { key: 'HTTP Request' }, { key: 'url' }]);
  const b: any = { version: 1, objects: [item('WORKFLOW', 'Flow', { definition: { steps: { 'HTTP Request': { attributes: { url: 'https://a' } } } } })] };
  const r = applyTenantValues(b, [{ name: 'X', types: ['WORKFLOW::Flow'], path: "$.definition.steps['HTTP Request'].attributes.url", any: true, values: { prod: 'https://b' } }], ['prod']);
  assert.equal((r.bundle.objects[0].object as any).definition.steps['HTTP Request'].attributes.url, 'https://b');
});

test("a tenant's own variable comes first, and one variable can carry them all", () => {
  assert.equal(secretVarName('Acme HR', 'connectorAttributes.password', 'Prod-EU'), 'ISCDM_SECRET_PROD_EU_ACME_HR_PASSWORD');
  assert.deepEqual(namesFor('ISCDM_SECRET_HR', ['prod', 'acme']), ['ISCDM_SECRET_PROD_HR', 'ISCDM_SECRET_ACME_HR', 'ISCDM_SECRET_HR']);
  const env: any = { ISCDM_SECRET_HR: 'all', ISCDM_SECRET_PROD_HR: 'prod', ISC_DST_CLIENT_SECRET: 'x' };
  assert.equal(envFor(['prod', 'acme'], env).ISCDM_SECRET_HR, 'prod');
  assert.equal(envFor(['qa'], env).ISCDM_SECRET_HR, 'all');
  assert.equal(envFor(['qa'], env).ISCDM_SECRET_NONE, undefined);
  env.ISCDM_SECRETS_JSON = JSON.stringify({ ISCDM_SECRET_HR: 'no', ISCDM_SECRET_NEW: 'n', ISC_DST_CLIENT_SECRET: 'stolen', PATH: '/x', ISCDM_SECRETS_KEY: 'k', ISCDM_SECRETS_PROD: '{"ISCDM_SECRET_PROD_CRM":"c","PATH":"/y"}' });
  assert.equal(loadSecretBundles(env), 2);
  assert.deepEqual(env, { ISCDM_SECRET_HR: 'all', ISCDM_SECRET_PROD_HR: 'prod', ISC_DST_CLIENT_SECRET: 'x', ISCDM_SECRET_NEW: 'n', ISCDM_SECRET_PROD_CRM: 'c' });
  assert.throws(() => loadSecretBundles({ ISCDM_SECRETS_JSON: 'pw' } as any), (e: Error) => !e.message.includes('pw'));
});

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });
const cli = (...a: string[]) => main(a, () => undefined, () => undefined);
const put = (p: string, t: string) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, t); };

test('a pipeline: config/values.csv fills the tenant in, a secret comes by its own name, and what is left is said', async () => {
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true, source_route: true, tenant_values: true } } }));
  const file = (name: string, a: object) => JSON.stringify({ type: 'SOURCE', name, object: { name, connector: 'rest', connectorAttributes: a } });
  put('config/source/CRM.json', file('CRM', { url: 'https://crm-sandbox.acme.test', username: 'svc-sandbox', password: '${secret:CRM_PASSWORD}', encrypted: 'password' }));
  put('config/source/Other.json', file('Other', { url: 'https://other.acme.test' }));
  put('config/values.csv', 'Object,Field,Kind,Sandbox,acme\nSOURCE::CRM,connectorAttributes.url,value,,https://crm.acme.test\nSOURCE::Other,connectorAttributes.url,value,,https://other-prod.acme.test\n');
  put('before.csv', 'Object,Field,Kind,Sandbox,acme\nSOURCE::Other,connectorAttributes.url,value,,https://other-prod.acme.test\n');
  writeFileSync('changed.txt', 'config/values.csv');
  // Only the object whose value changed is planned.
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--values-before', 'before.csv', '--out', 'b.json'), 0);
  assert.deepEqual(JSON.parse(readFileSync('b.json', 'utf8')).objects.map((o: any) => o.self.name), ['CRM']);
  await cli('plan', '--bundle', 'b.json', '--run', 'runs/V1', '--ticket', 'V1', '--author', 'test-author');
  const p = JSON.parse(readFileSync('runs/V1/plan.json', 'utf8'));
  assert.deepEqual(p.substitutions.map((s: any) => [s.path, s.to]), [['connectorAttributes.url', 'https://crm.acme.test']]);
  const c = p.cautions.find((x: any) => x.id === 'same-values:SOURCE::CRM');
  assert.match(c.text, /username \(svc-sandbox\)/);
  assert.ok(!/crm\.acme/.test(c.text));
  assert.deepEqual(p.blockers, []);
  assert.equal(await cli('approve', '--run', 'runs/V1', '--approver', 'test-approver'), 0);
  assert.notEqual(await cli('apply', '--run', 'runs/V1', '--actor', 'test-deployer'), 0, 'the password is not there');
  assert.ok(!('SOURCE::CRM' in env.prd.objects));
  process.env.ISCDM_SECRET_CRM_PASSWORD = 'for everyone'; process.env.ISCDM_SECRET_ACME_CRM_PASSWORD = 'for acme';
  try { assert.equal(await cli('apply', '--run', 'runs/V1', '--actor', 'test-deployer'), 0); } finally { delete process.env.ISCDM_SECRET_CRM_PASSWORD; delete process.env.ISCDM_SECRET_ACME_CRM_PASSWORD; }
  const a = env.prd.objects['SOURCE::CRM'].object!.connectorAttributes;
  assert.deepEqual([a.url, a.password], ['https://crm.acme.test', 'for acme']);
  writeFileSync('config/values.csv', 'Object,Field,acme\nSOURCE::CRM,bad field,x\n');
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1235', '--out', 'b.json'), 1, 'a line that cannot be used stops it');
});

test('Excel: written and read back, a workbook as Excel itself saves it, and a file that is none', () => {
  const rows: ValueRow[] = [{ key: 'SOURCE::Acme <&> "HR"', field: url, secret: false, values: { Sandbox: ' a  b', qa: '=1+1', prod: '0012' } }];
  assert.deepEqual(fromXlsx(toXlsx(rows, ['qa', 'prod']), ['qa', 'prod']), { rows: [{ ...rows[0], values: { Sandbox: 'a  b', qa: '=1+1', prod: '0012' } }], problems: [] });
  const part = (name: string, t: string) => ({ name, data: Buffer.from(t) });
  const excel = zip([
    part('xl/workbook.xml', '<workbook><sheets><sheet name="Notes" sheetId="1" r:id="rId2"/><sheet name="values" sheetId="2" r:id="rId1"/></sheets></workbook>'),
    part('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Target="/xl/worksheets/sheet9.xml" Id="rId1"/><Relationship Id="rId2" Target="worksheets/sheet1.xml"/></Relationships>'),
    part('xl/sharedStrings.xml', '<sst><si><t>Object</t></si><si><t>Field</t></si><si><t>qa</t></si><si><r><t>SOURCE::</t></r><r><t>HR</t></r></si><si><t>connectorAttributes.port</t></si><si/></sst>'),
    part('xl/worksheets/sheet9.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row><row r="2"/><row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3" t="s"><v>4</v></c><c r="C3" s="1"/><c r="D3"><v>8443</v></c></row></sheetData></worksheet>'),
  ]);
  assert.deepEqual(fromXlsx(excel, ['qa']), { rows: [{ key: 'SOURCE::HR', field: '$.connectorAttributes.port', secret: false, values: { qa: '8443' } }], problems: [] });
  for (const bad of [Buffer.from('hello'), Buffer.alloc(0), excel.subarray(0, 200)]) assert.match(fromXlsx(bad, ['qa']).problems[0], /could not be read as an Excel workbook/);
});

test('every template can be read by the app that gives it, and its examples change nothing', () => {
  const all = Object.fromEntries(templates(['qa', 'prod']).map((t) => [t.name, t.data]));
  assert.deepEqual(Object.keys(all), ['values-template.xlsx', 'values-template.csv', 'prod.target.properties', 'secrets-template.json']);
  assert.deepEqual(fromXlsx(all['values-template.xlsx'], ['qa', 'prod']), { rows: [], problems: [] });
  assert.deepEqual(fromCsv(all['values-template.csv'].toString(), ['qa', 'prod']), { rows: [], problems: [] });
  const p = fromProperties(all['prod.target.properties'].toString());
  assert.deepEqual(p, { values: { HR_URL: 'https://hr.acme.example/api', HR_USER: 'ACME\\svc_iga', HR_PORT: '8443', HR_USE_TLS: 'true', SEARCH_BASES: '["OU=Staff,DC=acme,DC=example","OU=Partners,DC=acme,DC=example"]' }, problems: [] });
  const env: any = { ISCDM_SECRETS_JSON: all['secrets-template.json'].toString() };
  assert.equal(loadSecretBundles(env), 2);
});

test('target properties: read as Java reads them, written back the same, passwords left alone', () => {
  const r = fromProperties(['! note', 'HR_URL : https://a:8443/x=1', '%%two%%=a \\', '   b', '%%U%%=\\u00e9\\tz', '%%HR_PASSWORD%%=Hunter2', 'bad name=x', '%%E%%='].join('\r\n'));
  assert.deepEqual(r.values, { HR_URL: 'https://a:8443/x=1', TWO: 'a b', U: '\u00e9\tz', E: '' });
  assert.equal(r.problems.length, 2);
  assert.ok(!JSON.stringify(r).includes('Hunter2'));
  const v = withProperties([{ name: 'HR_URL', types: ['SOURCE::HR'], path: url, any: true, values: { qa: 'q' } }], 'prod', { HR_URL: ' C:\\x\ny', NEW: 'n' });
  assert.deepEqual(v.map((x) => [x.name, x.values]), [['HR_URL', { qa: 'q', prod: ' C:\\x\ny' }], ['NEW', { prod: 'n' }]]);
  assert.deepEqual(fromProperties(toProperties(v, 'prod')).values, { HR_URL: ' C:\\x\ny', NEW: 'n' });
  assert.match(toProperties(v, 'qa'), /^#%%NEW%%=$/m);
});

test('a stage that asks for values: blocked, then the same on purpose, or an exception with one more approver', async () => {
  const pol = (missing: object, values: object[] = []) => writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0 }, extras: { features: { git_deploy: true, source_route: true, tenant_values: true }, missing_values: missing, tenant_values: values } }));
  put('config/source/CRM.json', JSON.stringify({ type: 'SOURCE', name: 'CRM', object: { name: 'CRM', connector: 'rest', connectorAttributes: { url: 'https://crm.acme.test', password: '********', encrypted: 'password' } } }));
  pol({});
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0);
  const plan = async (run: string, ...more: string[]) => { const code = await cli('plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'test-author', ...more); return { code, p: JSON.parse(readFileSync(`runs/${run}/plan.json`, 'utf8')) }; };
  // One tenant alone only warns, unless Settings says otherwise.
  let r = await plan('M1'); assert.equal(r.code, 0); assert.ok(r.p.cautions.some((c: any) => c.id === 'same-values:SOURCE::CRM'));
  pol({ target: 'block' });
  r = await plan('M2'); assert.equal(r.code, 1); assert.match(r.p.blockers.join(), /has no value of its own there for url .*ask for an exception/);
  pol({ target: 'block' }, [{ name: 'CRM_URL', types: ['SOURCE::CRM'], path: url, any: true, values: { target: 'https://crm.acme.test' } }]);
  r = await plan('M3'); assert.equal(r.code, 0, 'the same value, given on purpose');
  assert.equal(await cli('approve', '--run', 'runs/M3', '--approver', 'a1'), 0);
  assert.notEqual(await cli('apply', '--run', 'runs/M3', '--actor', 'test-deployer'), 0, 'its password is missing');
  assert.ok(!('SOURCE::CRM' in env.prd.objects));
  pol({ target: 'block' });
  r = await plan('M4', '--exception', 'The vendor sends the account next week'); assert.equal(r.code, 0);
  assert.match(r.p.cautions.map((c: any) => c.text).join(), /Exception asked for by test-author.*vendor sends/);
  assert.deepEqual(r.p.approvalRequirements.map((x: any) => [x.name, x.count]), [['Independent approval', 1], ['Exception: missing values', 2]]);
  assert.equal(await cli('approve', '--run', 'runs/M4', '--approver', 'a1'), 0);
  assert.notEqual(await cli('apply', '--run', 'runs/M4', '--actor', 'test-deployer'), 0, 'one approval is not enough');
  assert.equal(await cli('approve', '--run', 'runs/M4', '--approver', 'a2'), 0);
  assert.equal(await cli('apply', '--run', 'runs/M4', '--actor', 'test-deployer'), 0);
  assert.ok('SOURCE::CRM' in env.prd.objects);
});
