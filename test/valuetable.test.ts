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
import { ValueRow, columnFor, differsByTenant, findRows, fromCsv, likelyFields, fromProperties, fromXlsx, placeholderName, rowsOf, templates, toCsv, toProperties, toXlsx, withProperties, withRows, wordOf } from '../src/valuetable';
import { zip } from '../src/zip';
import { Env, setup } from './helpers';

const src = (name: string, a: object) => item('SOURCE', name, { name, connectorAttributes: a });
const hr = { url: 'https://hr-sandbox.acme.test/api', username: 'svc-sandbox', password: '********', pageSize: 100, encrypted: 'password', connectorClass: 'sailpoint.connector.Rest', port: '8443' };
const url = '$.connectorAttributes.url';

test('fields that usually differ between tenants, and those that do not', () => {
  for (const [k, v] of [['url', 'https://x.acme.test'], ['host', 'db1'], ['clientId', 'abc'], ['client_id', 'abc'], ['IQServiceHost', 'iq1'], ['userName', 'svc'], ['anything', 'ldap://dc1:389'], ['notify', 'ops@acme.test'], ['domainDN', 'DC=acme,DC=test']] as const) assert.equal(differsByTenant(k, v), true, k);
  for (const [k, v] of [['client', '100'], ['filePath', '/mnt/hr/users.csv'], ['share', '\\\\files\\hr\\x'], ['roleName', 'arn:aws:iam::1:role/x'], ['bucketName', 'acme-hr']] as const) assert.equal(differsByTenant(k, v), true, k);
  for (const [k, v] of [['rootPath', '$'], ['resourcePath', '/api/users/x'], ['contextPath', '/api/users'], ['pageSize', 100], ['searchScope', 'SUBTREE'], ['sequenceNumberForEndpoint', '1'], ['contextUrl', 'users/list'], ['enabled', true], ['connectorClass', 'sailpoint.connector.Rest'], ['usernameAttribute', 'uid'], ['url', '/users'], ['url', '{{$.step.url}}'], ['description', 'hello'], ['host', '']] as const) assert.equal(differsByTenant(k, v), false, k);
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

test('an object whose name ends with a blank gets its value from a table, which has no blank there', () => {
  const back = fromXlsx(toXlsx([{ key: 'SOURCE::Acme HR ', field: '$.description', secret: false, values: { prod: 'yes' } }], ['prod']), ['prod']);
  assert.deepEqual(back.problems, []);
  const x = withRows({ tenant_values: [], secret_env: [] }, back.rows);
  const r = applyTenantValues({ objects: [{ self: { type: 'SOURCE', id: '1', name: 'Acme HR ' }, object: { name: 'Acme HR ', description: 'no' } }] } as any, x.tenant_values, ['prod']);
  assert.equal((r.bundle.objects[0].object as any).description, 'yes');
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
  put('before/values.csv', 'Object,Field,Kind,Sandbox,acme\nSOURCE::Other,connectorAttributes.url,value,,https://other-prod.acme.test\n');
  writeFileSync('changed.txt', 'config/values.csv');
  // Only the object whose value changed is planned.
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--before', 'before', '--out', 'b.json'), 0);
  assert.deepEqual(JSON.parse(readFileSync('b.json', 'utf8')).objects.map((o: any) => o.self.name), ['CRM']);
  await cli('plan', '--bundle', 'b.json', '--run', 'runs/V1', '--ticket', 'V1', '--author', 'test-author');
  const p = JSON.parse(readFileSync('runs/V1/plan.json', 'utf8'));
  assert.deepEqual(p.substitutions.map((s: any) => [s.path, s.to]), [['connectorAttributes.url', 'https://crm.acme.test']]);
  const c = p.cautions.find((x: any) => x.id === 'same-values:SOURCE::CRM');
  assert.match(c.text, /username \(svc-sandbox\).*in config\/values\.csv/);
  assert.doesNotMatch(readFileSync('runs/V1/plan.md', 'utf8'), /aren't deployed\. Enter them|enter credentials/);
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
  pol({ target: 'block' }, [{ name: 'CRM_URL', types: ['SOURCE::HR', 'SOURCE::CRM'], path: url, any: true, values: { target: 'https://crm.acme.test' } }]);
  r = await plan('M3B'); assert.equal(r.code, 0, 'one row for two sources counts for both');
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

test('which tenant a word means: names first, then answers, then the same kind, and never a guess', () => {
  const st = [{ name: 'QA', tenant: 'acme-qa' }, { name: 'Production', tenant: 'acme' }];
  const all = (words: string[], stages: { name: string; tenant?: string }[] = st, said = {}) => words.map((w) => columnFor(w, stages, said));
  assert.deepEqual(all(['qa', 'QA', 'prod', 'PRD', 'production', 'acme', 'acme-qa', 'live']), ['QA', 'QA', 'Production', 'Production', 'Production', 'Production', 'QA', 'Production']);
  assert.deepEqual(all(['sandbox', 'sbx']), ['Sandbox', 'Sandbox']);
  // uat and test are not QA unless somebody says so.
  assert.deepEqual(all(['uat', 'test', 'dev', 'staging', 'moon', '']), [null, null, null, null, null, null]);
  assert.deepEqual(all(['UAT', 'test', 'dev'], st, { uat: 'QA', test: 'gone', dev: '' }), ['QA', null, '']);
  assert.deepEqual(all(['prod'], [{ name: 'Prod EU' }, { name: 'Prod US' }]), [null], 'two of a kind');
  assert.deepEqual(all(['prod', 'uat'], [{ name: 'target', tenant: 'acme-uat' }, { name: 'last', tenant: 'acme-prod' }]), ['last', 'target'], 'by the name of the tenant');
  assert.deepEqual(all(['prod'], [{ name: 'Production' }, { name: 'last', tenant: 'other-prod' }]), ['Production'], 'the stage name counts more');
  assert.equal(columnFor('sandbox', [{ name: 'Sandbox 2' }]), 'Sandbox 2');
  assert.deepEqual(['prod.target.properties', 'C:\\x\\UAT.properties', 'a/test-target.PROPERTIES', 'acme.prod.target.properties'].map(wordOf), ['prod', 'UAT', 'test', 'acme.prod']);
});

test('Excel and CSV headings: usual words for a tenant, a question where they say too little, one column twice', () => {
  const find = (h: string) => columnFor(h, [{ name: 'QA' }, { name: 'Production' }], { Pre: '' });
  const read = (head: string, line: string) => fromCsv(`Object,Field,${head}\nSOURCE::HR,connectorAttributes.url,${line}\n`, find);
  assert.deepEqual(read('SBX,qa,Prod,Pre', 's,q,p,x').rows[0].values, { Sandbox: 's', QA: 'q', Production: 'p' });
  assert.deepEqual(read('QA,UAT,Moon', 'q,u,m'), { rows: [], problems: [], ask: ['UAT', 'Moon'] });
  assert.match(read('Prod,Production', 'a,b').problems[0], /Two columns are for Production: "Prod" and "Production"/);
});

/** Every way a value reaches a tenant, in one deployment each: what the plan says, what the tenant gets, what a rollback leaves. */
const WAYS: { name: string; policy?: object; files: Record<string, string>; object: object; want: object; env?: Record<string, string>; before?: Record<string, string> }[] = [
  { name: '%%NAME%% from Settings', policy: { tenant_values: [{ name: 'URL', types: [], path: '', values: { acme: 'https://a' } }] }, files: {}, object: { url: '%%URL%%' }, want: { url: 'https://a' } },
  { name: '%%NAME%% from prod.target.properties', policy: { tenant_names: { prod: 'target' } }, files: { 'prod.target.properties': '%%URL%%=https://p\n%%PORT%%=8443\n%%TLS%%=true\n%%BASES%%=["a","b"]\n%%USER%%=ACME\\\\svc', 'uat.target.properties': '%%URL%%=https://u' },
    object: { url: '%%URL%%', port: '%%PORT:number%%', tls: '%%TLS:boolean%%', bases: '%%BASES:json%%', user: '%%USER%%', inside: 'x-%%USER%%-y' }, want: { url: 'https://p', port: 8443, tls: true, bases: ['a', 'b'], user: 'ACME\\svc', inside: 'x-ACME\\svc-y' } },
  { name: 'a properties file named after the tenant', files: { 'acme.target.properties': 'URL=https://t', 'other.properties': 'URL=https://no' }, object: { url: '%%URL%%' }, want: { url: 'https://t' } },
  { name: 'a properties file named by ISCDM_PROPERTIES', files: { 'uat.target.properties': '%%URL%%=https://u', 'test.target.properties': '%%URL%%=https://no' }, env: { ISCDM_PROPERTIES: 'UAT.target.properties' }, object: { url: '%%URL%%' }, want: { url: 'https://u' } },
  { name: 'values.csv, the sandbox value in the file', files: { 'values.csv': 'Object,Field,acme\nSOURCE::App,connectorAttributes.url,https://c\n' }, object: { url: 'https://sandbox', page: 5 }, want: { url: 'https://c', page: 5 } },
  { name: 'values.csv over Settings, and properties over both', policy: { tenant_values: [{ name: 'APP_URL', types: ['SOURCE::App'], path: '$.connectorAttributes.url', any: true, values: { acme: 'https://settings' } }, { name: 'A', types: [], path: '', values: { target: 'settings' } }] },
    files: { 'values.csv': 'Object,Field,acme\nSOURCE::App,connectorAttributes.url,https://csv\n', 'acme.properties': 'A=properties' }, object: { url: 'https://sandbox', a: '%%A%%' }, want: { url: 'https://csv', a: 'properties' } },
  { name: 'a shared value beside one for this application', policy: { tenant_values: [{ name: 'HOST', types: [], path: '', inside: true, values: { Sandbox: 'sb.acme.test', acme: 'acme.test' } }, { name: 'APP_URL', types: ['SOURCE::App'], path: '$.connectorAttributes.url', any: true, values: { acme: 'https://own.sb.acme.test' } }] },
    files: {}, object: { url: 'https://x.sb.acme.test', other: 'https://y.sb.acme.test' }, want: { url: 'https://own.sb.acme.test', other: 'https://y.acme.test' } },
];
for (const w of WAYS) for (const there of [false, true]) {
  test(`replaced, ${there ? 'changed' : 'new'}: ${w.name}`, async () => {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { git_deploy: true, source_route: true, tenant_values: true }, ...w.policy } }));
    put('config/source/App.json', JSON.stringify({ type: 'SOURCE', name: 'App', object: { name: 'App', connector: 'rest', connectorAttributes: w.object } }));
    for (const [f, t] of Object.entries(w.files)) put(`config/${f}`, t);
    if (there) env.prd.add(item('SOURCE', 'App', { name: 'App', connector: 'rest', connectorAttributes: { url: 'https://old', kept: 'theirs' } }));
    const was = structuredClone(env.prd.objects['SOURCE::App']?.object?.connectorAttributes);
    Object.assign(process.env, w.env ?? {});
    const said: string[] = [];
    try {
      const run = (...a: string[]) => main(a, (s) => said.push(s), (s) => said.push(s));
      assert.equal(await run('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0, said.join('\n'));
      assert.equal(await run('plan', '--bundle', 'b.json', '--run', 'runs/W', '--ticket', 'W', '--author', 'test-author'), 0, said.join('\n'));
      assert.equal(await run('approve', '--run', 'runs/W', '--approver', 'test-approver'), 0);
      assert.equal(await run('apply', '--run', 'runs/W', '--actor', 'test-deployer'), 0, said.join('\n'));
      const got = env.prd.objects['SOURCE::App'].object!.connectorAttributes;
      for (const [k, v] of Object.entries(w.want)) assert.deepEqual(got[k], v, k);
      assert.ok(!JSON.stringify(env.prd.objects['SOURCE::App']).includes('%%'), 'no token is left');
      assert.equal(await run('verify', '--run', 'runs/W', '--actor', 'test-deployer'), 0, said.join('\n'));
      assert.equal(await run('rollback', '--run', 'runs/W', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0, said.join('\n'));
      if (there) assert.equal(env.prd.objects['SOURCE::App'].object!.connectorAttributes.url, was!.url); else assert.ok(!('SOURCE::App' in env.prd.objects));
    } finally { for (const k of Object.keys(w.env ?? {})) delete process.env[k]; }
  });
}

test('properties files in Git: only what uses a changed value is planned, and an unclear or broken file stops it', async () => {
  const pol = (x: object = {}) => writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, tenant_values: true }, ...x } }));
  pol();
  for (const [n, v] of [['A', '%%ONE%%'], ['B', '%%TWO%%'], ['C', 'x']]) put(`config/transform/${n}.json`, JSON.stringify({ type: 'TRANSFORM', name: n, object: { name: n, type: 'static', attributes: { value: v } } }));
  put('config/acme.target.properties', 'ONE=1\nTWO=new\n'); put('before/acme.target.properties', 'ONE=1\nTWO=old\n');
  writeFileSync('changed.txt', 'config/acme.target.properties');
  const bundle = () => cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--before', 'before', '--out', 'b.json');
  const plan = async (run: string) => { const out: string[] = []; const c = await main(['plan', '--bundle', 'b.json', '--run', `runs/${run}`, '--ticket', run, '--author', 'test-author'], (s) => out.push(s), (s) => out.push(s)); return { c, out: out.join('\n') }; };
  assert.equal(await bundle(), 0);
  assert.deepEqual(JSON.parse(readFileSync('b.json', 'utf8')).objects.map((o: any) => o.self.name), ['B']);
  put('config/uat.target.properties', 'ONE=1\n'); put('config/prod.target.properties', 'ONE=1\n');
  const { unlinkSync } = await import('node:fs'); unlinkSync('config/acme.target.properties'); writeFileSync('changed.txt', 'config/transform/A.json');
  assert.equal(await bundle(), 0);
  let r = await plan('Q1'); assert.equal(r.c, 1); assert.match(r.out, /None of the properties files \(prod.target.properties, uat.target.properties\) is for acme. Set ISCDM_PROPERTIES/);
  pol({ tenant_names: { uat: 'target' } }); r = await plan('Q2'); assert.equal(r.c, 0, r.out);
  put('config/uat.target.properties', 'ONE=1\nHR_PASSWORD=Hunter2\n');
  const out: string[] = []; assert.equal(await main(['bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'], (s) => out.push(s), (s) => out.push(s)), 1);
  assert.match(out.join(), /HR_PASSWORD looks like a password/); assert.ok(!out.join().includes('Hunter2'));
  put('config/uat.target.properties', 'TWO=1\n'); assert.equal(await bundle(), 0);
  r = await plan('Q3'); assert.equal(r.c, 1); assert.match(r.out, /ONE, which has no value for acme/);
});

/** From the sandbox, no Git and no pipeline: every kind of object and value, by every way of deploying. */
for (const via of ['auto', 'spconfig', 'confighub']) for (const route of [true, false]) for (const there of [false, true]) {
  test(`from the sandbox by ${via}${route ? '' : ', without the partial updates'}, ${there ? 'changed' : 'new'}: a source, a workflow, a transform and a role get the tenant's values`, async () => {
    const v = (name: string, types: string[], path: string, value: string, more = {}) => ({ name, types, path, any: true, values: { acme: value }, ...more });
    writeFileSync('policy.json', JSON.stringify({ deploy_via: via, rate_limits: { confighub_deploys: { per: 500, minutes: 10 }, confighub_uploads: { per: 500, minutes: 10 } }, checks: { verify_wait_seconds: 0, config_check_after_deploy: true, source_checks: 'none' }, extras: {
      features: { tenant_values: true, source_route: route, workflow_route: route },
      tenant_values: [v('APP_URL', ['SOURCE::App'], url, 'https://prod'), v('APP_PORT', ['SOURCE::App'], '$.connectorAttributes.port', '8443'), v('APP_TLS', ['SOURCE::App'], '$.connectorAttributes.tls', 'true'), v('APP_BASES', ['SOURCE::App'], '$.connectorAttributes.bases', '["p1","p2"]'),
        v('FLOW_URL', ['WORKFLOW::Flow'], "$.definition.steps['HTTP Request'].attributes.url", 'https://desk'), v('T', ['TRANSFORM::Tee'], '$.attributes.value', 'prod text'),
        { name: 'MAIL', types: [], path: '', inside: true, values: { Sandbox: 'sb.acme.test', acme: 'acme.test' } }] } }));
    const app = (a: object) => ({ name: 'App', connector: 'rest', description: 'mail ops@sb.acme.test', connectorAttributes: a });
    const flow = (u: string) => ({ name: 'Flow', enabled: false, description: 'mail ops@sb.acme.test', trigger: { type: 'EVENT', attributes: { id: 'idn:identity-created' } }, definition: { start: 'HTTP Request', steps: { 'HTTP Request': { actionId: 'sp:operator', type: 'action', attributes: { url: u } }, End: { type: 'success' } } } });
    env.sbx.add(item('SOURCE', 'App', app({ url: 'https://sb', port: 80, tls: false, bases: ['s'], page: 5 })));
    env.sbx.add(item('WORKFLOW', 'Flow', flow('https://sb')));
    env.sbx.add(item('TRANSFORM', 'Tee', { name: 'Tee', type: 'static', attributes: { value: 'sandbox text' } }));
    if (there) {
      env.prd.add(item('SOURCE', 'App', app({ url: 'https://old', port: 1, tls: false, bases: ['o'], page: 1 })));
      env.prd.add(item('WORKFLOW', 'Flow', flow('https://old')));
      env.prd.add(item('TRANSFORM', 'Tee', { name: 'Tee', type: 'static', attributes: { value: 'old' } }));
    }
    // SailPoint's import can't take a workflow: with the import alone the plan refuses it, and the others go.
    const flowToo = via !== 'spconfig';
    writeFileSync('select.txt', `SOURCE::App\n${flowToo ? 'WORKFLOW::Flow\n' : ''}TRANSFORM::Tee\n`);
    const said: string[] = [];
    const run = (...a: string[]) => main(a, (s) => said.push(s), (s) => said.push(s));
    assert.equal(await run('export', '--out', 'bundle.json', '--select', 'select.txt'), 0, said.join('\n'));
    assert.equal(await run('plan', '--bundle', 'bundle.json', '--run', 'runs/S', '--ticket', 'S', '--author', 'test-author'), 0, said.join('\n').slice(-3000));
    const p = JSON.parse(readFileSync('runs/S/plan.json', 'utf8'));
    assert.deepEqual([...new Set(p.substitutions.map((x: any) => x.value))].sort(), ['APP_BASES', 'APP_PORT', 'APP_TLS', 'APP_URL', ...(flowToo ? ['FLOW_URL'] : []), 'MAIL', 'T']);
    assert.equal(await run('approve', '--run', 'runs/S', '--approver', 'test-approver'), 0);
    assert.equal(await run('apply', '--run', 'runs/S', '--actor', 'test-deployer'), 0, said.join('\n').slice(-3000));
    const o = (k: string) => env.prd.objects[k].object as any;
    const a = o('SOURCE::App').connectorAttributes;
    assert.deepEqual([a.url, a.port, a.tls, a.bases, a.page], ['https://prod', 8443, true, ['p1', 'p2'], 5]);
    assert.equal(o('SOURCE::App').description, 'mail ops@acme.test');
    if (flowToo) assert.deepEqual([o('WORKFLOW::Flow').definition.steps['HTTP Request'].attributes.url, o('WORKFLOW::Flow').description], ['https://desk', 'mail ops@acme.test']);
    assert.equal(o('TRANSFORM::Tee').attributes.value, 'prod text');
    assert.equal(await run('verify', '--run', 'runs/S', '--actor', 'test-deployer'), 0, said.join('\n').slice(-3000));
    if (there) {
      assert.equal(await run('rollback', '--run', 'runs/S', '--actor', 'test-deployer', '--reason', 'test'), 0, said.join('\n').slice(-2000));
      assert.deepEqual([o('SOURCE::App').connectorAttributes.url, o('WORKFLOW::Flow').definition.steps['HTTP Request'].attributes.url, o('TRANSFORM::Tee').attributes.value], ['https://old', 'https://old', 'old']);
    }
  });
}

test('SailPoint\'s import alone: a type it cannot import blocks the plan, and is never called deployed', async () => {
  writeFileSync('policy.json', JSON.stringify({ deploy_via: 'spconfig', checks: { verify_wait_seconds: 0 } }));
  env.sbx.add(item('WORKFLOW', 'Flow', { name: 'Flow', enabled: false, definition: { start: 'E', steps: { E: { type: 'success' } } } }));
  writeFileSync('select.txt', 'WORKFLOW::Flow\nTRANSFORM::New Transform\n');
  await cli('export', '--out', 'b.json', '--select', 'select.txt');
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/X', '--ticket', 'X', '--author', 'a'), 1);
  assert.match(JSON.parse(readFileSync('runs/X/plan.json', 'utf8')).blockers.join(), /WORKFLOW::Flow: SailPoint's import API can't import workflow objects.*Choose "Automatic"/);
});

test('the table on the page: a file with empty cells keeps its rows, and properties fill a row that has no value yet', async () => {
  const { valueTable } = await import('../src/engine');
  mkdirSync('data', { recursive: true });
  writeFileSync('data/policy.json', JSON.stringify({ stages: [{ name: 'QA', target_prefix: 'ISC_DST' }] }));
  const o = { runsDir: 'data/runs', dataDir: 'data', policyPath: 'data/policy.json' };
  const who = { name: 'test-admin', identityId: 'id-test-admin', authorities: ['ORG_ADMIN'] } as any;
  const one = await valueTable(o as any, who, { tenant_values: [], secret_env: [], csv: 'Object,Field,Kind,Sandbox,QA\nSOURCE::HR,connectorAttributes.url,value,https://s,\nSOURCE::HR,connectorAttributes.username,value,s,q\n' });
  assert.deepEqual(one.rows.map((r) => [r.field, r.values.QA ?? '']), [['$.connectorAttributes.url', ''], ['$.connectorAttributes.username', 'q']]);
  assert.deepEqual(one.tenant_values.map((v) => v.name), ['HR_USERNAME'], 'only what has a value is kept in the settings');
  const two = await valueTable(o as any, who, { tenant_values: one.tenant_values, secret_env: [], rows: one.rows, properties: 'HR_URL=https://q\nHR_USERNAME=new\n', tenant: 'qa.target.properties' });
  assert.deepEqual(two.rows.map((r) => [r.field, r.values.QA]), [['$.connectorAttributes.url', 'https://q'], ['$.connectorAttributes.username', 'new']]);
  assert.deepEqual(two.tenant_values.map((v) => `${v.name} ${v.types}`).sort(), ['HR_URL SOURCE::HR', 'HR_USERNAME SOURCE::HR']);
  assert.deepEqual((await valueTable(o as any, who, { tenant_values: one.tenant_values, secret_env: [], rows: one.rows, properties: 'HR_URL=https://q', tenant: 'target.properties' })).ask, ['target'], 'no stage has that name here: it asks');
  writeFileSync('data/policy.json', JSON.stringify({ stages: [{ name: 'target', target_prefix: 'ISC_DST' }] }));
  assert.equal((await valueTable(o as any, who, { tenant_values: one.tenant_values, secret_env: [], rows: one.rows, properties: 'HR_URL=https://q', tenant: 'target.properties' })).tenant, 'target');
});

test('Excel for many places: the sandbox value is shown, one that repeats is filled in once, and the file reads back clean', async () => {
  const { valueTable } = await import('../src/engine');
  const { writeXlsx, readXlsx } = await import('../src/xlsx');
  mkdirSync('data', { recursive: true });
  writeFileSync('data/policy.json', JSON.stringify({ stages: [{ name: 'QA', target_prefix: 'ISC_DST' }, { name: 'Prod', target_prefix: 'ISC_PRD' }] }));
  const o = { runsDir: 'data/runs', dataDir: 'data', policyPath: 'data/policy.json' } as any;
  const who = { name: 'test-admin', identityId: 'id-test-admin', authorities: ['ORG_ADMIN'] } as any;
  const step = (n: number, id: string) => ({ definition: { steps: Object.fromEntries(Array.from({ length: n }, (_x, i) => [`Call ${i}`, { attributes: { oAuthClientId: id, url: `https://api.acme.test/${i}` } }])) } });
  const found = findRows([item('WORKFLOW', 'Acme One', step(30, 'client-sandbox')), item('WORKFLOW', 'Acme Two', step(3, 'client-sandbox')), item('WORKFLOW', 'Acme Two', step(3, 'client-sandbox')), item('WORKFLOW', 'Acme Other', step(1, 'another'))], [{ name: 'QA', items: [] }, { name: 'Prod', items: [] }], []);
  assert.equal(new Set(found.map((r) => `${r.key}|${r.field}`)).size, found.length, 'two objects of one name: one set of rows');
  const made = await valueTable(o, who, { tenant_values: [], secret_env: [], rows: found, make: 'table' });
  const file = Buffer.from(made.file!.base64, 'base64');
  const main = readXlsx(file, 'Values'), once = readXlsx(file, 'Same value once', true);
  assert.ok(main.slice(1).every((l) => l[3]), 'every line shows what the sandbox has');
  assert.deepEqual(once[1].slice(0, 3), ['client-sandbox', 'oAuthClientId', '33']);
  // Filled in once for QA; one place has a value of its own.
  once[1][3] = 'client-qa';
  const own = main.find((l) => l[0] === 'WORKFLOW::Acme Two' && /Call 1.*oAuthClientId/.test(l[1]))!; own[4] = 'its-own';
  const back = await valueTable(o, who, { tenant_values: [], secret_env: [], rows: found, xlsx: writeXlsx([{ name: 'Values', rows: main }, { name: 'Same value once', rows: once }] as any).toString('base64') });
  assert.deepEqual(back.problems, []);
  const ids = back.rows.filter((r) => /oAuthClientId/.test(r.field));
  assert.equal(ids.filter((r) => r.values.QA === 'client-qa').length, 32);
  assert.deepEqual(ids.filter((r) => r.values.QA !== 'client-qa').map((r) => [r.key, r.values.QA ?? '']), [['WORKFLOW::Acme Other', ''], ['WORKFLOW::Acme Two', 'its-own']]);
  assert.ok(back.rows.every((r) => !r.values.Prod));
});

test('a value of the source tenant left inside longer text is found after the values were put in', async () => {
  const { applyTenantValues, stillFromSource } = await import('../src/tenantvalues');
  const val = (name: string, sb: string, to: string, more: object = {}) => ({ name, types: [], path: '', values: { Sandbox: sb, target: to }, ...more }) as any;
  const values = [val('HOST', 'sb.acme.example', 'acme.example'), val('SHARED', 'acme-shared', 'acme-shared'), val('LONGER', 'cluster-a', 'cluster-a-prod')];
  const bundle = { version: 1, objects: [{ version: 1, self: { type: 'SOURCE', id: 'a', name: 'HR' }, object: { host: 'sb.acme.example', url: 'https://sb.acme.example/api', s: 'x acme-shared y', c: 'my cluster-a-prod' } }] } as any;
  const after = applyTenantValues(bundle, values, ['target']).bundle.objects[0];
  assert.deepEqual(stillFromSource(after, values, ['target']), [{ name: 'HOST', path: 'url' }]);
});
