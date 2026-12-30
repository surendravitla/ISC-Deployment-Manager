/** Sources with secrets, through the real CLI against two simulated tenants. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { forgetCalls, noteRefused, sharedDir } from '../src/ratelimit';
import { afterEach, beforeEach, test } from 'node:test';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });

/** SailPoint's allowances are free again. */
const forgetLimits = () => { const dir = sharedDir(); if (dir) rmSync(join(dir, 'rate-limits.json'), { force: true }); forgetCalls(); };
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

const ad = (desc: string, pw: string, domainPw: string, id: string) => item('SOURCE', 'Acme AD', {
  description: desc, connectorName: 'Active Directory - Direct', type: 'Active Directory - Direct',
  connectorAttributes: {
    encrypted: 'password,domainSettings.password',
    password: pw,
    pageSize: 100,
    domainSettings: [{ domainDN: 'DC=acme,DC=example', user: 'svc-acme', password: domainPw, servers: ['dc1.acme.example'] }],
  },
}, id);

async function plan(ticket: string, features: Record<string, boolean>, extra: object = {}): Promise<number> {
  writeFileSync('policy.json', JSON.stringify({ extras: { features }, ...extra }));
  process.env.ISCDM_POLICY = 'policy.json';
  writeFileSync('select.txt', 'SOURCE::Acme AD\n');
  if ((await cli('export', '--out', 'bundle.json', '--select', 'select.txt')) !== 0) throw new Error('export failed');
  return cli('plan', '--bundle', 'bundle.json', '--run', `runs/${ticket}`, '--ticket', ticket, '--title', 'Acme AD', '--author', 'test-author', '--canaries', 'canaries.txt');
}

const deploy = async (ticket: string) => {
  assert.equal(await cli('approve', '--run', `runs/${ticket}`, '--approver', 'test-approver'), 0);
  return cli('apply', '--run', `runs/${ticket}`, '--actor', 'test-deployer');
};

test('an AD source keeps its domain password through deploy and rollback', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Old text', 'prd-top', 'prd-domain', 'PRD-AD'));
  assert.equal(await plan('CHG10', { source_route: true }), 0);
  const p = json('runs/CHG10/plan.json');
  const src = p.coverage.sources.find((s: any) => s.key === 'SOURCE::Acme AD');
  assert.equal(src.route, 'object');
  assert.equal(await deploy('CHG10'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object!;
  assert.equal(o.description, 'New text');
  assert.equal(o.connectorAttributes.password, 'prd-top');
  assert.equal(o.connectorAttributes.domainSettings[0].password, 'prd-domain');
  assert.ok(!prd.writes.some((w) => JSON.stringify(w.body).includes('sbx-')), 'no sandbox secret is sent');
  assert.ok(!prd.writes.some((w) => JSON.stringify(w.body).includes('********')), 'no mask is sent');

  assert.equal(await cli('rollback', '--run', 'runs/CHG10', '--actor', 'test-deployer', '--reason', 'test'), 0);
  const r = prd.objects['SOURCE::Acme AD'].object!;
  assert.equal(r.description, 'Old text');
  assert.equal(r.connectorAttributes.domainSettings[0].password, 'prd-domain');
  assert.equal(r.connectorAttributes.password, 'prd-top');
});

test('with the feature off, a secret inside a list blocks the plan', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Old text', 'prd-top', 'prd-domain', 'PRD-AD'));
  await plan('CHG11', {});
  const p = json('runs/CHG11/plan.json');
  assert.ok(p.blockers.some((b: string) => /holds a secret/i.test(b)), p.blockers.join(' | '));
});

test('a write that loses a secret stops the deploy', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Old text', 'prd-top', 'prd-domain', 'PRD-AD'));
  prd.ext.dropSecretsOnPatch.add('PRD-AD');
  assert.equal(await plan('CHG12', { source_route: true }), 0);
  assert.notEqual(await deploy('CHG12'), 0);
  const audit = readFileSync('runs/CHG12/audit.jsonl', 'utf8');
  assert.match(audit, /secret/i);
});

test('a new source needs its secrets; supplied by environment variable they are sent and not saved', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  process.env.ACME_AD_PW = 'from-env-top';
  process.env.ACME_AD_DOMAIN_PW = 'from-env-domain';
  await plan('CHG13', { source_route: true }, { extras: { features: { source_route: true }, secret_env: [
    { key: 'SOURCE::Acme AD', field: 'connectorAttributes.password', tenant: 'acme', env: 'ACME_AD_PW' },
    { key: 'SOURCE::Acme AD', field: 'connectorAttributes.domainSettings[0].password', tenant: 'acme', env: 'ACME_AD_DOMAIN_PW' },
  ] } });
  const p = json('runs/CHG13/plan.json');
  const s = p.coverage.sources.find((x: any) => x.key === 'SOURCE::Acme AD');
  assert.ok(s, 'the new source is planned on the object route');
  assert.equal(await deploy('CHG13'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object!;
  assert.equal(o.connectorAttributes.password, 'from-env-top');
  assert.equal(o.connectorAttributes.domainSettings[0].password, 'from-env-domain');
  for (const f of ['plan.json', 'audit.jsonl']) assert.ok(!readFileSync(`runs/CHG13/${f}`, 'utf8').includes('from-env'), `${f} holds no secret`);
  delete process.env.ACME_AD_PW; delete process.env.ACME_AD_DOMAIN_PW;
});

test('a secret given under Settings for a field the file doesn\'t show is written; without its variable nothing is', async () => {
  const { sbx, prd } = env, it = ad('New text', 'x', 'y', 'SBX-AD'), rows = { extras: { features: { source_route: true }, secret_env: [{ key: 'SOURCE::Acme AD', field: 'connectorAttributes.password', tenant: 'acme', env: 'ACME_AD_PW' }] } };
  (it.object as any).connectorAttributes = { pageSize: 100 };
  sbx.add(it);
  await plan('CHG14', {}, rows);
  assert.deepEqual(json('runs/CHG14/plan.json').coverage.secrets.map((x: any) => [x.field, x.state]), [['connectorAttributes.password', 'supplied']]);
  assert.equal(await deploy('CHG14'), 1, 'the variable is not set');
  assert.equal(prd.objects['SOURCE::Acme AD'], undefined);
  process.env.ACME_AD_PW = 'from-env-top';
  try { assert.equal(await cli('apply', '--run', 'runs/CHG14', '--actor', 'test-deployer'), 0); } finally { delete process.env.ACME_AD_PW; }
  assert.equal((prd.objects as any)['SOURCE::Acme AD'].object.connectorAttributes.password, 'from-env-top');
});

test('a firewall page on import is explained and the source moves to the object route', async () => {
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'Acme DB', { connectorName: 'JDBC', type: 'JDBC', connectorAttributes: { getObjectSQL: 'SELECT * FROM users WHERE id = 1', password: 'x', encrypted: 'password' } }, 'SBX-DB'));
  prd.add(item('SOURCE', 'Acme DB', { connectorName: 'JDBC', type: 'JDBC', connectorAttributes: { getObjectSQL: 'SELECT 1', password: 'y', encrypted: 'password' } }, 'PRD-DB'));
  prd.ext.edgeRefusesSql = true;
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { source_route: true } } }));
  writeFileSync('select.txt', 'SOURCE::Acme DB\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG14', '--ticket', 'CHG14', '--title', 'db', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  const p = json('runs/CHG14/plan.json');
  assert.equal(p.coverage.sources[0].route, 'object');
  assert.equal(await deploy('CHG14'), 0);
  assert.equal(prd.objects['SOURCE::Acme DB'].object!.connectorAttributes.getObjectSQL, 'SELECT * FROM users WHERE id = 1');
  assert.equal(prd.objects['SOURCE::Acme DB'].object!.connectorAttributes.password, 'y');
});

test('the Secret safety check runs on the sandbox, deletes its copy, and lets that connector type use the import', async () => {
  const { sbx, prd } = env;
  const { runSafetyCheck, safetyStatus } = await import('../src/sourceroute');
  const { IscClient } = await import('../src/client');
  const { exportConfig } = await import('../src/spconfig');
  const { importConfig } = await import('../src/spimport');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  sbx.add(item('SOURCE', 'Acme LDAP', { connectorName: 'LDAP', type: 'LDAP', connectorAttributes: { encrypted: 'password', password: 'sbx-pw', host: 'ldap.acme.example' } }, 'SBX-LDAP'));
  const dataDir = mkdtempSync(join(tmpdir(), 'iscdm-safety-'));
  const c = IscClient.fromEnv('ISC_SRC');
  const before = Object.keys(sbx.objects).length;
  const r = await runSafetyCheck(c, 'Acme LDAP', dataDir,
    async (doc) => { const res = await importConfig(c, doc as any, { name: 'iscdm-safety' }); assert.equal(res.status, 'COMPLETE'); },
    async (name) => (await exportConfig(c, ['SOURCE'], 'check', 60, { SOURCE: { includedNames: [name] } })).objects.find((x) => x.self?.name === name) ?? null);
  assert.equal(r.status, 'checked', r.detail);
  assert.equal(Object.keys(sbx.objects).length, before, 'the copy is deleted');
  assert.equal(sbx.objects['SOURCE::Acme LDAP'].object!.connectorAttributes.password, 'sbx-pw', 'the original is untouched');
  assert.equal(safetyStatus(dataDir, prd.name, 'LDAP'), 'checked');
  assert.equal(safetyStatus(dataDir, prd.name, 'Active Directory - Direct'), 'not checked');
});

test('Configuration Hub: a source with a secret in a list is never sent through it', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Old text', 'prd-top', 'prd-domain', 'PRD-AD'));
  await plan('CHG15', {}, { deploy_via: 'confighub' });
  assert.ok(json('runs/CHG15/plan.json').blockers.some((b: string) => /Configuration Hub/.test(b)));
  assert.equal(await plan('CHG16', { source_route: true }, { deploy_via: 'confighub' }), 0);
  const p = json('runs/CHG16/plan.json');
  assert.equal(p.coverage.routes['SOURCE::Acme AD'], 'object');
});

test('service desk integrations: partial updates, the password is never sent', async () => {
  const { sbx, prd } = env;
  const sd = (desc: string, pw: string, id: string) => item('SERVICE_DESK_INTEGRATION', 'Acme Desk', {
    name: 'Acme Desk', type: 'ServiceNowSDIM', description: desc, ownerRef: null,
    attributes: { url: 'https://desk.acme.example', username: 'svc', password: pw, authType: 'Basic' },
  }, id);
  sbx.add(sd('new', 'sbx-pw', 'SBX-SD'));
  prd.add(sd('old', 'prd-pw', 'PRD-SD'));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { service_desk: true } } }));
  writeFileSync('select.txt', 'SERVICE_DESK_INTEGRATION::Acme Desk\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG17', '--ticket', 'CHG17', '--title', 'sd', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  assert.equal(await deploy('CHG17'), 0);
  const o = prd.objects['SERVICE_DESK_INTEGRATION::Acme Desk'].object!;
  assert.equal(o.description, 'new');
  assert.equal(o.attributes.password, 'prd-pw');
  const mine = prd.writes.filter((w) => w.key === 'SERVICE_DESK_INTEGRATION::Acme Desk');
  assert.ok(mine.length && mine.every((w) => w.op === 'patch') && !JSON.stringify(mine).includes('sbx-pw'));
});

test('a new ServiceNow service desk integration without a cluster is stopped in the plan', async () => {
  const { sbx } = env;
  sbx.add(item('SERVICE_DESK_INTEGRATION', 'Acme New Desk', { name: 'Acme New Desk', type: 'ServiceNowSDIM', attributes: { url: 'https://desk.acme.example' } }, 'SBX-ND'));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { service_desk: true } } }));
  writeFileSync('select.txt', 'SERVICE_DESK_INTEGRATION::Acme New Desk\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG17C', '--ticket', 'CHG17C', '--title', 'sd', '--author', 'test-author'), 1);
  const why = json('runs/CHG17C/plan.json').blockers.join('|');
  assert.match(why, /names none. Add its clusterRef/);
  assert.match(why, /no kind of service desk integration named "ServiceNowSDIM". It has ServiceNow SDIM/);
});

test('service desk update: source ids inside its settings and an unset field written two ways are not changes', async () => {
  const { sbx, prd } = env;
  sbx.add(item('SOURCE', 'Acme Desk Source', { connectorName: 'Delimited File', type: 'DelimitedFile' }, 'aaaa1111aaaa1111aaaa1111aaaa1111'));
  prd.add(item('SOURCE', 'Acme Desk Source', { connectorName: 'Delimited File', type: 'DelimitedFile' }, 'bbbb2222bbbb2222bbbb2222bbbb2222'));
  const sd = (desc: string, pw: string, id: string, src: string, script: unknown) => item('SERVICE_DESK_INTEGRATION', 'Acme Desk', {
    name: 'Acme Desk', type: 'ServiceNowSDIM', description: desc, ownerRef: null,
    managedSources: [{ type: 'SOURCE', id: src, name: 'Acme Desk Source' }],
    provisioningConfig: { planInitializerScript: script },
    attributes: { url: 'https://desk.acme.example', username: 'svc', password: pw, requesterSource: src, serviceRequest: { provision: { ...(id === 'SBX-SD' ? { requestRootElement: '' } : {}), catalogItem: { [src]: 'test' } } } },
  }, id);
  sbx.add(sd('new', 'sbx-pw', 'SBX-SD', 'aaaa1111aaaa1111aaaa1111aaaa1111', { source: null }));
  prd.add(sd('old', 'prd-pw', 'PRD-SD', 'bbbb2222bbbb2222bbbb2222bbbb2222', null));
  writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { service_desk: true } } }));
  writeFileSync('select.txt', 'SERVICE_DESK_INTEGRATION::Acme Desk\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG18', '--ticket', 'CHG18', '--title', 'sd', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  const changed = json('runs/CHG18/plan.json').modifies['SERVICE_DESK_INTEGRATION::Acme Desk'].map((c: { path: string }) => c.path);
  assert.deepEqual(changed, ['description']);
  assert.equal(await deploy('CHG18'), 0);
  const o = prd.objects['SERVICE_DESK_INTEGRATION::Acme Desk'].object!;
  assert.equal(o.description, 'new');
  assert.equal(o.attributes.password, 'prd-pw');
  assert.deepEqual(Object.keys(o.attributes.serviceRequest.provision.catalogItem), ['bbbb2222bbbb2222bbbb2222bbbb2222']);
  const sent = JSON.stringify(prd.writes.filter((w) => w.key === 'SERVICE_DESK_INTEGRATION::Acme Desk'));
  // The check after the deploy knows the source by the target's id too.
  await cli('verify', '--run', 'runs/CHG18', '--actor', 'test-deployer');
  assert.deepEqual(json('runs/CHG18/verify.json').configCheck?.mismatched ?? {}, {});
  assert.ok(!sent.includes('aaaa1111') && !sent.includes('planInitializerScript') && !sent.includes('sbx-pw'), sent);
});

test('connector files: uploaded when new, with their checksum checked; not again when unchanged', async () => {
  const { sbx, prd } = env;
  const { saveAttachment, withPseudoItems } = await import('../src/coverage');
  sbx.add(item('SOURCE', 'Acme DB', { connectorName: 'JDBC', type: 'JDBC', description: 'v2', connectorAttributes: { url: 'jdbc:acme' } }, 'SBX-DB'));
  prd.add(item('SOURCE', 'Acme DB', { connectorName: 'JDBC', type: 'JDBC', description: 'v1', connectorAttributes: { url: 'jdbc:acme' } }, 'PRD-DB'));
  const dataDir = process.cwd();
  process.env.ISCDM_DATA_DIR = dataDir;
  const a = saveAttachment(dataDir, 'acme-driver.jar', Buffer.from('driver bytes v1'));
  const go = async (t: string, code = 0) => {
    writeFileSync('policy.json', JSON.stringify({ checks: { verify_wait_seconds: 0, config_check_after_deploy: true }, extras: { features: { source_route: true, connector_files: true }, connector_file_approval: false } }));
    writeFileSync('select.txt', 'SOURCE::Acme DB\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    const b = withPseudoItems(json('bundle.json'), [{ kind: 'connector-file', source: 'Acme DB', name: a.name, bytes: a.bytes, sha256: a.sha256 }], []);
    writeFileSync('bundle.json', JSON.stringify(b));
    assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${t}`, '--ticket', t, '--title', 'db', '--author', 'test-author', '--canaries', 'canaries.txt'), code);
    return json(`runs/${t}/plan.json`);
  };
  const p1 = await go('CHG18');
  assert.equal(p1.coverage.files[0].files[0].upload, true);
  assert.equal(await deploy('CHG18'), 0);
  assert.equal(prd.ext.uploads['PRD-DB']?.length, 1);
  const journal = json('runs/CHG18/deploy-journal.json');
  assert.equal(journal.written.find((x: any) => x.key.startsWith('CONNECTOR_FILE::'))?.action, 'created', 'the uploaded file is reported as uploaded');
  // The export holds no files and, on some tenants, no cluster: the full check calls neither a difference.
  prd.exportDropsCluster = true;
  await cli('verify', '--run', 'runs/CHG18', '--actor', 'test-deployer');
  const cc = json('runs/CHG18/verify.json').configCheck;
  assert.deepEqual([cc.missing, cc.mismatched, cc.otherChanges], [[], {}, []]);
  prd.exportDropsCluster = false;
  const p2 = await go('CHG19', 1);
  assert.equal(p2.coverage.files[0].files[0].upload, false);
  // A new version of the file for a source that is otherwise unchanged is still uploaded.
  const b2 = saveAttachment(dataDir, 'acme-driver.jar', Buffer.from('driver bytes v2'));
  Object.assign(a, b2);
  const p3 = await go('CHG19b');
  assert.equal(p3.coverage.files[0].files[0].upload, true);
  assert.equal(await deploy('CHG19b'), 0);
  assert.equal(prd.ext.uploads['PRD-DB']?.length, 2);
  delete process.env.ISCDM_DATA_DIR;
});

test('a new source whose cluster the target lacks is blocked at plan; a value per tenant for the cluster lets it deploy', async () => {
  const { sbx, prd } = env;
  const src = ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD');
  src.object!.cluster = { type: 'CLUSTER', id: 'sb-va', name: 'Acme Sandbox VA' };
  sbx.add(src);
  sbx.exportDropsCluster = true;
  prd.clusters = ['Acme QA VA'];
  await plan('CHG30', { source_route: true });
  const p = json('runs/CHG30/plan.json');
  assert.ok(p.blockers.some((b: string) => /cluster "Acme Sandbox VA"/.test(b) && /Acme QA VA/.test(b)), p.blockers.join(' | '));

  const values = { extras: { features: { source_route: true, tenant_values: true }, tenant_values: [
    { name: 'VA_CLUSTER', types: ['SOURCE'], path: '$.cluster.name', values: { Sandbox: 'Acme Sandbox VA', acme: 'Acme QA VA' } },
    { name: 'AD_HOST', types: ['SOURCE'], path: '$..servers[*]', values: { Sandbox: 'dc1.acme.example', acme: 'dc1-qa.acme.example' } },
  ] } };
  assert.equal(await plan('CHG31', { source_route: true }, values), 0);
  const q = json('runs/CHG31/plan.json');
  assert.ok(!q.blockers.some((b: string) => /cluster/.test(b)), q.blockers.join(' | '));
  assert.deepEqual(q.substitutions.filter((s: any) => /cluster|servers/.test(s.path)).map((s: any) => [s.path, s.to]).sort(), [['cluster.name', 'Acme QA VA'], ['connectorAttributes.domainSettings[0].servers[0]', 'dc1-qa.acme.example']],
    'the plan shows a value put into a field that only the source itself holds, and each once');
  const none = structuredClone(values); delete (none.extras.tenant_values[0].values as any).acme;
  await plan('CHG32', { source_route: true }, none);
  assert.equal(json('runs/CHG32/plan.json').blockers.filter((b: string) => /^VA_CLUSTER is used in SOURCE::Acme AD \(cluster\.name\) but has no value/.test(b)).length, 1);
  assert.equal(await plan('CHG31', { source_route: true }, values), 0);
  assert.equal(await deploy('CHG31'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object!;
  assert.equal(o.cluster.name, 'Acme QA VA');
  assert.equal(o.connectorAttributes.domainSettings[0].servers[0], 'dc1-qa.acme.example', 'values per tenant reach a source written through its own API');

  // The target's export leaves the cluster out too: read from the source itself, it is no change.
  prd.exportDropsCluster = true;
  await plan('CHG33', { source_route: true }, values);
  const again = json('runs/CHG33/plan.json').modifies['SOURCE::Acme AD'] ?? [];
  assert.ok(!again.some((c: any) => c.path === 'cluster'), JSON.stringify(again));
});

test('a custom connector the target lacks is created, its .zip uploaded as the CLI sends it, and deleted by a rollback that deletes what was added', async () => {
  const { prd } = env;
  const { saveAttachment, withPseudoItems } = await import('../src/coverage');
  const dataDir = process.cwd();
  process.env.ISCDM_DATA_DIR = dataDir;
  let z = saveAttachment(dataDir, 'acme-test-connector-0.1.0.zip', Buffer.from('PK connector v1'));
  const go = async (t: string) => {
    writeFileSync('policy.json', JSON.stringify({ extras: { features: { custom_connectors: true }, connector_file_approval: false } }));
    writeFileSync('select.txt', 'TRANSFORM::*\n');
    assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
    writeFileSync('bundle.json', JSON.stringify(withPseudoItems(json('bundle.json'), [{ kind: 'custom-connector', connector: 'acme-test-connector', name: z.name, bytes: z.bytes, sha256: z.sha256 }], [])));
    await cli('plan', '--bundle', 'bundle.json', '--run', `runs/${t}`, '--ticket', t, '--title', 'connector', '--author', 'test-author', '--canaries', 'canaries.txt');
    return json(`runs/${t}/plan.json`);
  };

  const p = await go('CHG40');
  assert.equal(p.coverage.connectors[0].inTarget, false);
  assert.ok(p.cautions.some((c: any) => /is created there/.test(c.text)), JSON.stringify(p.cautions));
  assert.equal(await deploy('CHG40'), 0);
  assert.equal(prd.ext.connectors.length, 1);
  assert.equal(prd.ext.connectors[0].alias, 'acme-test-connector');
  assert.equal(prd.ext.connectorVersions.length, 1);
  assert.equal(prd.ext.connectorVersions[0].contentType, 'application/zip');

  // A second deployment finds it and only adds a version, with a caution that a version can't be rolled back.
  z = saveAttachment(dataDir, 'acme-test-connector-0.2.0.zip', Buffer.from('PK connector v2'));
  const q = await go('CHG41');
  assert.equal(q.coverage.connectors[0].inTarget, true);
  assert.ok(q.cautions.some((c: any) => /makes the version before it the one in use again/.test(c.text ?? c)), JSON.stringify(q.cautions));
  assert.equal(await deploy('CHG41'), 0);
  assert.equal((prd.ext.connectors[0] as any).latest, 2, 'the new version is the one in use');
  assert.equal(await cli('rollback', '--run', 'runs/CHG41', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.equal((prd.ext.connectors[0] as any).latest, 1, 'the earlier version is in use again');
  assert.deepEqual(json('runs/CHG41/rollback.json').notPutBack ?? [], []);

  assert.equal(await cli('rollback', '--run', 'runs/CHG40', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.equal(prd.ext.connectors.length, 0, 'the connector the deployment created is deleted');
  // One of the same name made anew knows nothing of the versions of the one before.
  await go('CHG42'); assert.equal(await deploy('CHG42'), 0);
  assert.equal(prd.ext.connectors.length, 1);
  assert.equal(await cli('rollback', '--run', 'runs/CHG42', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.ok(json('runs/CHG40/rollback.json').deleted.includes('CUSTOM_CONNECTOR::acme-test-connector'));
  delete process.env.ISCDM_DATA_DIR;
});

test('a custom connector whose file SailPoint refuses leaves no empty connector behind', async () => {
  const { prd } = env;
  const { saveAttachment, withPseudoItems } = await import('../src/coverage');
  const dataDir = process.cwd();
  process.env.ISCDM_DATA_DIR = dataDir;
  const z = saveAttachment(dataDir, 'acme-bad-0.1.0.zip', Buffer.from('PK no specification'));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { custom_connectors: true }, connector_file_approval: false } }));
  writeFileSync('select.txt', 'TRANSFORM::*\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  writeFileSync('bundle.json', JSON.stringify(withPseudoItems(json('bundle.json'), [{ kind: 'custom-connector', connector: 'acme-bad', name: z.name, bytes: z.bytes, sha256: z.sha256 }], [])));
  await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG42', '--ticket', 'CHG42', '--title', 'connector', '--author', 'test-author', '--canaries', 'canaries.txt');
  assert.notEqual(await deploy('CHG42'), 0);
  assert.equal(prd.ext.connectors.length, 0, 'the empty connector is gone again');
  assert.deepEqual(json('runs/CHG42/connectors-created.json'), []);
  delete process.env.ISCDM_DATA_DIR;
});

test('a source on a custom SaaS connector is made with the connector of that name in the target', async () => {
  const { sbx, prd } = env;
  const own = (desc: string, script: string, id: string) => item('SOURCE', 'Acme AD', { description: desc, connector: script, connectorName: 'acme-saas', type: `${script.slice(0, 35)}9`, cluster: { type: 'CLUSTER', id: 'c1', name: 'sp_connect_proxy_cluster' },
    connectorAttributes: { address: 'https://saas.acme.example', spConnectorSpecId: `${script.slice(0, 35)}9`, spConnectorInstanceId: `instance-${script.slice(0, 4)}` } }, id);
  sbx.add(own('one', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1', 'SBX-AD'));
  // It isn't there: said in the plan.
  prd.ext.connectorList = [{ name: 'Delimited File', scriptName: 'delimited-file' }];
  await plan('CHG43', { source_route: true });
  assert.match(json('runs/CHG43/plan.json').blockers.join(' '), /runs on the SaaS connector "acme-saas", which .* doesn't have/);
  // One of SailPoint's own kind that it doesn't list: said as well, because the refusal gives no reason.
  sbx.add(item('SOURCE', 'Acme AD', { description: 'x', connector: 'acme-nothing', type: 'Acme nothing', connectorAttributes: {} }, 'SBX-AD'));
  await plan('CHG45', { source_route: true });
  assert.match(JSON.stringify(json('runs/CHG45/plan.json').cautions), /uses the connector \\?"Acme nothing\\?", which SailPoint doesn't list/);
  sbx.add(own('one', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1', 'SBX-AD'));
  // There and not licensed: a caution.
  prd.ext.connectorList = [{ name: 'acme-saas', scriptName: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbb1', connectorMetadata: { licenseEnabled: 'false', platform: 'sp-connect' } }];
  await plan('CHG44', { source_route: true });
  assert.deepEqual(json('runs/CHG44/plan.json').blockers, []);
  assert.match(JSON.stringify(json('runs/CHG44/plan.json').cautions), /not licensed/);
  assert.equal(await deploy('CHG44'), 0, readFileSync('runs/CHG44/audit.jsonl', 'utf8').slice(-900));
  const made = prd.writes.find((w) => w.key === 'SOURCE::Acme AD')!.body as any;
  assert.equal(made.connector, 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbb1');
  assert.ok(!JSON.stringify(made).includes('aaaaaaaa') && !JSON.stringify(made).includes('proxy') && !made.connectorAttributes, JSON.stringify(made));
  // Later the ids that differ are no change.
  prd.add(own('one', 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbb1', 'PRD-AD'));
  sbx.add(own('two', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1', 'SBX-AD'));
  assert.equal(await plan('CHG45', { source_route: true }), 0);
  const seen = json('runs/CHG45/plan.json').coverage.sources[0].changes;
  assert.ok(seen.length === 1 && JSON.stringify(seen).includes('description'), JSON.stringify(seen));
});

test('a new source of a cloud connector is linked to it, and one SailPoint leaves unlinked is not called fine', async () => {
  const { sbx, prd } = env;
  const list = [{ name: 'acme-saas', scriptName: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbb1', connectorMetadata: { platform: 'sp-connect' } }];
  prd.ext.connectorList = list;
  sbx.add(item('SOURCE', 'Acme AD', { description: 'one', connector: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1', connectorName: 'acme-saas', connectorAttributes: { address: 'https://saas.acme.example' } }, 'SBX-AD'));
  assert.equal(await plan('CHG46', { source_route: true }), 0);
  assert.equal(await deploy('CHG46'), 0, readFileSync('runs/CHG46/audit.jsonl', 'utf8').slice(-900));
  const linked = prd.objects['SOURCE::Acme AD'].object as any;
  assert.equal(linked.cluster?.name, 'sp_connect_proxy_cluster');
  assert.ok(linked.connectorAttributes.spConnectorInstanceId && linked.connectorAttributes.address === 'https://saas.acme.example', JSON.stringify(linked));
  delete prd.objects['SOURCE::Acme AD'];
  // SailPoint doesn't do it: the deployment says so instead of passing.
  prd.ext.links = false;
  assert.equal(await plan('CHG47', { source_route: true }), 0);
  assert.equal(await deploy('CHG47'), 0);
  assert.notEqual(await cli('verify', '--run', 'runs/CHG47', '--actor', 'test-deployer', '--wait', '0'), 0);
  assert.match(readFileSync('runs/CHG47/audit.jsonl', 'utf8') + readFileSync('runs/CHG47/verify.json', 'utf8'), /has not linked this source to its connector/);
});

test('a source update and its rollback never send fields that only the export has', async () => {
  const { sbx, prd } = env;
  const exportOnly = { provisionAsCsv: true, crossTenantConnectorAttributes: {}, correlationConfigDetails: { id: null }, provisioningPolicies: [{ name: 'Create Policy' }] };
  sbx.add(ad('New text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Old text', 'prd-top', 'prd-domain', 'PRD-AD'));
  sbx.exportOnlySourceFields = exportOnly;
  prd.exportOnlySourceFields = exportOnly;
  assert.equal(await plan('CHG32', { source_route: true }), 0);
  assert.equal(await deploy('CHG32'), 0);
  assert.equal(prd.objects['SOURCE::Acme AD'].object!.description, 'New text');
  assert.equal(await cli('rollback', '--run', 'runs/CHG32', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.equal(prd.objects['SOURCE::Acme AD'].object!.description, 'Old text', 'the rollback restored the field');
  const sent = JSON.stringify(prd.writes.filter((w) => w.key === 'SOURCE::Acme AD'));
  for (const k of Object.keys(exportOnly)) assert.ok(!sent.includes(k), `${k} was never sent`);
});

const parts = (attrs: string[], policy: string, id: string) => ({
  schemas: [
    { id: `${id}-acc`, name: 'account', nativeObjectType: 'User', identityAttribute: 'dn', attributes: [...attrs.map((name) => ({ name, type: 'STRING', isMulti: false })),
      { name: 'memberOf', type: 'STRING', isMulti: true, isEntitlement: true, schema: { type: 'CONNECTOR_SCHEMA', id: `${id}-grp`, name: 'group' } }] },
    { id: `${id}-grp`, name: 'group', nativeObjectType: 'Group', identityAttribute: 'dn', attributes: [{ name: 'dn', type: 'STRING' }] },
  ],
  provisioningPolicies: [{ name: 'Account', usageType: 'CREATE', fields: [{ name: 'cn', transform: { type: 'static', attributes: { value: policy } } }] }],
  correlationConfigDetails: { id: `${id}-cor`, name: 'c', attributeAssignments: [{ property: 'uid', value: 'sAMAccountName', operation: 'EQ', complex: false, ignoreCase: false }] },
});

test('a source written through its own API brings its schemas, provisioning policies and correlation, and they are rolled back', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('Text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  prd.add(ad('Text', 'prd-top', 'prd-domain', 'PRD-AD'));
  Object.assign(sbx.objects['SOURCE::Acme AD'].object!, parts(['dn', 'costCenter'], 'new', 'S'));
  Object.assign(prd.objects['SOURCE::Acme AD'].object!, parts(['dn'], 'old', 'P'), { correlationConfigDetails: { id: null, name: null, attributeAssignments: null } });
  (prd.objects['SOURCE::Acme AD'].object as any).schemas.pop();
  (prd.objects['SOURCE::Acme AD'].object as any).schemas[0].attributes.pop();
  const before = structuredClone(prd.objects['SOURCE::Acme AD'].object) as any;
  assert.equal(await plan('CHG40', { source_route: true }), 0);
  assert.equal(await deploy('CHG40'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object as any;
  const account = o.schemas.find((s: any) => s.name === 'account');
  const group = o.schemas.find((s: any) => s.name === 'group');
  assert.equal(account.id, 'P-acc', 'the target keeps its own schema');
  assert.deepEqual(account.attributes.map((a: any) => a.name), ['dn', 'costCenter', 'memberOf']);
  assert.equal(account.attributes[2].schema.id, group.id, 'and points at its own group schema');
  assert.equal(o.provisioningPolicies[0].fields[0].transform.attributes.value, 'new');
  assert.equal(o.correlationConfigDetails.attributeAssignments[0].value, 'sAMAccountName');
  assert.equal(o.connectorAttributes.password, 'prd-top');
  assert.equal(await cli('rollback', '--run', 'runs/CHG40', '--actor', 'test-deployer', '--reason', 'test'), 0);
  const r = prd.objects['SOURCE::Acme AD'].object as any;
  assert.deepEqual(r.schemas.map((s: any) => [s.name, s.attributes.map((a: any) => a.name)]), before.schemas.map((s: any) => [s.name, s.attributes.map((a: any) => a.name)]));
  assert.equal(r.provisioningPolicies[0].fields[0].transform.attributes.value, 'old');
  assert.deepEqual(r.correlationConfigDetails.attributeAssignments, []);
});

test('a new source is created with its parts, without what SailPoint sets when an identity profile uses it', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('Text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  const s = sbx.objects['SOURCE::Acme AD'].object as any;
  Object.assign(s, parts(['dn', 'costCenter'], 'new', 'S'), { authoritative: true });
  Object.assign(s.connectorAttributes, { cloudAuthoritativeSourcePrecedence: 140, cloudIdentityProfileName: 'Acme Staff' });
  assert.equal(await plan('CHG41', { source_route: true }), 0);
  assert.equal(await deploy('CHG41'), 0);
  const made = prd.writes.find((w) => w.op === 'create' && w.key === 'SOURCE::Acme AD')!.body as any;
  assert.ok(!('authoritative' in made) && !('cloudIdentityProfileName' in made.connectorAttributes) && !('cloudAuthoritativeSourcePrecedence' in made.connectorAttributes));
  assert.deepEqual((prd.objects['SOURCE::Acme AD'].object as any).schemas.map((x: any) => x.name).sort(), ['account', 'group']);
  assert.equal((prd.objects['SOURCE::Acme AD'].object as any).provisioningPolicies.length, 1);
});

test('a create policy SailPoint adds to a new source goes again; one an older source has stays and is no change', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('Text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  Object.assign(sbx.objects['SOURCE::Acme AD'].object!, { provisioningPolicies: [] });
  prd.ext.defaultPolicy = { name: 'Create Policy', usageType: 'CREATE', fields: [{ name: 'id' }] };
  assert.equal(await plan('CHG43', { source_route: true }), 0);
  assert.equal(await deploy('CHG43'), 0);
  assert.deepEqual((prd.objects['SOURCE::Acme AD'].object as any).provisioningPolicies, []);
  (prd.objects['SOURCE::Acme AD'].object as any).provisioningPolicies = [{ name: 'By hand', usageType: 'UPDATE', fields: [] }];
  (sbx.objects['SOURCE::Acme AD'].object as any).description = 'New words';
  await plan('CHG44', { source_route: true });
  assert.deepEqual(json('runs/CHG44/plan.json').blockers, []);
  assert.deepEqual(JSON.parse(readFileSync('runs/CHG44/plan.json', 'utf8')).modifies['SOURCE::Acme AD'].map((c: any) => c.path), ['description']);
  assert.equal(await deploy('CHG44'), 0, readFileSync('runs/CHG44/audit.jsonl', 'utf8').slice(-900));
  assert.equal((prd.objects['SOURCE::Acme AD'].object as any).provisioningPolicies.length, 1);
});

test('a new source SailPoint refuses in one piece is made first and set up after; a refused setting is named and nothing is left', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('Text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  Object.assign(sbx.objects['SOURCE::Acme AD'].object!, parts(['dn'], 'new', 'S'), { connector: 'active-directory' });
  prd.ext.refuseOnCreate.add('connectorAttributes');
  // SailPoint keeps an empty source without a name when it refuses one; another was there before and is not this deployment's.
  prd.ext.keepRefused = true;
  prd.objects['SOURCE::theirs'] = { version: 1, self: { type: 'SOURCE', id: '2c9180867a7c4f3b017a7c4f3b0199aa' }, object: { id: '2c9180867a7c4f3b017a7c4f3b0199aa', name: null, owner: null, connector: 'active-directory' } } as any;
  const unnamed = () => Object.values(prd.objects).filter((x: any) => x.self.type === 'SOURCE' && !x.object.name).map((x: any) => x.self.id);
  assert.equal(await plan('CHG42', { source_route: true }), 0);
  prd.ext.refuseOnPatch.add('/connectorAttributes/pageSize');
  prd.ext.refuseOnPatch.add('/connectorAttributes');
  assert.notEqual(await deploy('CHG42'), 0);
  assert.ok(!('SOURCE::Acme AD' in prd.objects), 'the unfinished source is removed');
  assert.match(readFileSync('runs/CHG42/audit.jsonl', 'utf8'), /refused this setting: connectorAttributes/);
  assert.deepEqual(unnamed(), ['2c9180867a7c4f3b017a7c4f3b0199aa'], 'what SailPoint kept is removed, and nothing of anybody else');
  prd.ext.refuseOnPatch.clear();
  assert.equal(await cli('apply', '--run', 'runs/CHG42', '--actor', 'test-deployer'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object as any;
  assert.equal(o.connectorAttributes.pageSize, 100);
  assert.equal(o.schemas.length, 2);
  assert.deepEqual(unnamed(), ['2c9180867a7c4f3b017a7c4f3b0199aa']);
});

test('a deploy that stopped part-way: the rollback deletes what was written, and leaves alone what it never got to', async () => {
  const { sbx, prd } = env;
  for (const n of ['Acme A', 'Acme B', 'Acme C']) sbx.add(item('GOVERNANCE_GROUP', n, { name: n, description: 'x' }));
  writeFileSync('policy.json', JSON.stringify({}));
  writeFileSync('select.txt', ['Acme A', 'Acme B', 'Acme C'].map((n) => `GOVERNANCE_GROUP::${n}`).join('\n'));
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG43', '--ticket', 'CHG43', '--title', 'Groups', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  prd.failWrites.add('Acme B');
  prd.failStatus = 400;
  assert.notEqual(await deploy('CHG43'), 0);
  // Someone else makes the one the deploy never got to.
  prd.add(item('GOVERNANCE_GROUP', 'Acme C', { name: 'Acme C', description: 'made by hand' }));
  assert.equal(await cli('rollback', '--run', 'runs/CHG43', '--actor', 'test-deployer', '--reason', 'test', '--delete-added', '--delete-names', 'Acme A', 'Acme B', 'Acme C'), 0);
  assert.ok(!('GOVERNANCE_GROUP::Acme A' in prd.objects));
  assert.ok('GOVERNANCE_GROUP::Acme C' in prd.objects);
});

test('a deploy that imported and then stopped: the message and the rollback count what was imported', async () => {
  const { sbx, prd } = env;
  sbx.add(item('TRANSFORM', 'Acme T', { name: 'Acme T', type: 'static', attributes: { value: 'x' } }));
  sbx.add(item('WORKFLOW', 'Acme W', { name: 'Acme W', enabled: false, definition: { start: 'End', steps: { End: { type: 'success' } } } }));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { workflow_route: true } } }));
  writeFileSync('select.txt', 'TRANSFORM::Acme T\nWORKFLOW::Acme W');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/CHG44', '--ticket', 'CHG44', '--title', 'Both', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  prd.failWrites.add('Acme W'); prd.failStatus = 400;
  assert.notEqual(await deploy('CHG44'), 0);
  assert.ok('TRANSFORM::Acme T' in prd.objects, 'the import went in');
  assert.match(readFileSync('runs/CHG44/audit.jsonl', 'utf8'), /imported TRANSFORM::Acme T/);
  assert.equal(await cli('rollback', '--run', 'runs/CHG44', '--actor', 'test-deployer', '--reason', 'test'), 0);
  assert.ok(json('runs/CHG44/rollback.json').manualCleanup.includes('TRANSFORM::Acme T'), 'left in the tenant, and said');
  assert.equal(await cli('rollback', '--run', 'runs/CHG44', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.ok(!('TRANSFORM::Acme T' in prd.objects));
});

test('a new source with 22 files pauses before the identity profile of the same deployment, and goes on although SailPoint gave the source details of its own', async () => {
  const { prd } = env;
  Object.assign(prd.ext, { idStart: '2c9180867a7c4f3b017a7c4f3b01', nextId: 1000 });
  forgetLimits();
  for (const d of ['config/connector-files/Acme New', 'config/source', 'config/source-ncd', 'config/identity-profile']) mkdirSync(d, { recursive: true });
  writeFileSync('config/source/new.json', JSON.stringify({ type: 'SOURCE', name: 'Acme New', object: { name: 'Acme New', connectorName: 'JDBC', connectorAttributes: { url: 'x' } } }));
  writeFileSync('config/source-ncd/new.json', JSON.stringify({ type: 'SOURCE_NCD', name: 'Acme New', object: { name: 'Acme New', enabled: true, operations: ['ACCOUNT_CREATED'], source: { type: 'SOURCE', name: 'Acme New' } } }));
  writeFileSync('config/identity-profile/new.json', JSON.stringify({ type: 'IDENTITY_PROFILE', name: 'Acme New People', object: { name: 'Acme New People', authoritativeSource: { type: 'SOURCE', name: 'Acme New' } } }));
  const files = Array.from({ length: 22 }, (_, i) => `n${String(i).padStart(2, '0')}.jar`);
  for (const f of files) writeFileSync(`config/connector-files/Acme New/${f}`, `PK\u0003\u0004 ${f}`);
  writeFileSync('changed.txt', ['config/source/new.json', 'config/source-ncd/new.json', 'config/identity-profile/new.json', ...files.map((f) => `config/connector-files/Acme New/${f}`)].join('\n'));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, connector_files: true, source_details: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/N22', '--ticket', 'N22', '--author', 'test-author', '--canaries', 'canaries.txt'), 0, JSON.stringify(json('runs/N22/plan.json').blockers));
  assert.notEqual(await deploy('N22'), 0);
  assert.equal(json('runs/N22/deploy.json').deploy.status, 'PAUSED');
  assert.ok(json('runs/N22/never-reached.json').includes('IDENTITY_PROFILE::Acme New People'), 'a rollback now would leave a profile of that name alone');
  const id = String((prd.objects['SOURCE::Acme New'] as any).self?.id ?? (prd.objects['SOURCE::Acme New'].object as any).id);
  prd.ext.ncd[id] = { enabled: false, operations: [] };
  forgetLimits();
  assert.equal(await cli('apply', '--run', 'runs/N22', '--actor', 'test-deployer'), 0);
  assert.equal(json('runs/N22/deploy.json').deploy.status, 'COMPLETE');
  assert.ok(prd.objects['IDENTITY_PROFILE::Acme New People']);
  assert.equal(prd.ext.ncd[id].enabled, true);
});

test('a rollback in a pipeline that has to wait for deletes says "try again later", and the same command deletes the rest', async () => {
  const { sbx, prd } = env;
  forgetLimits();
  for (const n of ['Acme One', 'Acme Two']) sbx.add(item('ROLE', n, { name: n, description: 'x' }));
  writeFileSync('select.txt', 'ROLE::Acme One\nROLE::Acme Two\n');
  assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/W1', '--ticket', 'W1', '--author', 'test-author'), 0);
  assert.equal(await deploy('W1'), 0);
  const keys = ['ROLE::Acme One', 'ROLE::Acme Two'];
  keys.forEach((k, i) => { prd.objects[k].self!.id = `2c9180867a7c4f3b017a7c4f3b01${2000 + i}`; });
  await noteRefused('acme', 'call:DELETE /roles/v1/{id}' as any, new Date(Date.now() + 600_000), false);
  const back = () => cli('rollback', '--run', 'runs/W1', '--actor', 'test-deployer', '--reason', 'test', '--delete-added');
  assert.equal(await back(), 75);
  assert.equal(json('runs/W1/rollback.json').manualCleanup.length, 2);
  forgetLimits();
  assert.equal(await back(), 0);
  assert.ok(!keys.some((k) => k in prd.objects));
  assert.deepEqual(json('runs/W1/rollback.json').manualCleanup, []);
});

test('22 connector files: 20 go up, the deploy pauses, and carries on with the last 2, none sent twice', async () => {
  const { sbx, prd } = env;
  forgetLimits();
  sbx.add(item('SOURCE', 'Acme Ledger', { name: 'Acme Ledger', connectorName: 'JDBC', connectorAttributes: { url: 'x' } }, '2c9180867a7c4f3b017a7c4f3b0166aa'));
  prd.add(item('SOURCE', 'Acme Ledger', { name: 'Acme Ledger', connectorName: 'JDBC', connectorAttributes: { url: 'x' } }, '2c9180867a7c4f3b017a7c4f3b0177aa'));
  mkdirSync('config/connector-files/Acme Ledger', { recursive: true });
  mkdirSync('config/source', { recursive: true });
  writeFileSync('config/source/ledger.json', JSON.stringify({ type: 'SOURCE', name: 'Acme Ledger', object: { name: 'Acme Ledger', connectorName: 'JDBC', connectorAttributes: { url: 'x' } } }));
  const files = Array.from({ length: 22 }, (_, i) => `f${String(i).padStart(2, '0')}.jar`);
  for (const f of files) writeFileSync(`config/connector-files/Acme Ledger/${f}`, `PK\u0003\u0004 ${f}`);
  writeFileSync('changed.txt', ['config/source/ledger.json', ...files.map((f) => `config/connector-files/Acme Ledger/${f}`)].join('\n'));
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, connector_files: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--changed', 'changed.txt', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F22', '--ticket', 'F22', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  assert.notEqual(await deploy('F22'), 0);
  const up = () => (prd.ext.uploads['2c9180867a7c4f3b017a7c4f3b0177aa'] ?? []).map((u: any) => u.fileName);
  assert.equal(up().length, 20);
  const paused = json('runs/F22/deploy.json');
  assert.equal(paused.deploy.status, 'PAUSED');
  assert.equal(paused.objects.filter((x: any) => x.key.startsWith('CONNECTOR_FILE::')).length, 20, 'each file that went is on record');
  forgetLimits();
  assert.equal(await cli('apply', '--run', 'runs/F22', '--actor', 'test-deployer'), 0);
  assert.deepEqual([...up()].sort(), files, 'the last 2 follow, none twice');
  // Rolled back: the source no longer uses them, and the next plan would send them again.
  const listed = () => String((prd.objects['SOURCE::Acme Ledger'].object as any).connectorAttributes.connector_files ?? '').split(',').filter(Boolean);
  assert.equal(listed().length, 22);
  forgetLimits();
  assert.equal(await cli('rollback', '--run', 'runs/F22', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.deepEqual(listed(), []);
  assert.equal(json('runs/F22/rollback.json').deleted.length, 22);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F23', '--ticket', 'F23', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  assert.equal(json('runs/F23/plan.json').coverage.sources[0].files.filter((f: any) => f.upload).length, 22);
  // A file that replaces one of the same name can't be put back: said, and never called put back or deleted.
  for (const f of files.slice(1)) rmSync(`config/connector-files/Acme Ledger/${f}`);
  writeFileSync('changed.txt', 'config/source/ledger.json\nconfig/connector-files/Acme Ledger/f00.jar');
  const ship = async (id: string, text: string) => {
    writeFileSync('config/connector-files/Acme Ledger/f00.jar', text);
    forgetLimits();
    assert.equal(await cli('bundle', '--folder', 'config', '--commit', id, '--changed', 'changed.txt', '--out', `${id}.json`), 0);
    assert.equal(await cli('plan', '--bundle', `${id}.json`, '--run', `runs/${id}`, '--ticket', id, '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
    assert.equal(await deploy(id), 0);
  };
  await ship('abc1235', 'PK\u0003\u0004 first');
  await ship('abc1236', 'PK\u0003\u0004 second');
  assert.equal(await cli('rollback', '--run', 'runs/abc1236', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 1);
  const back = json('runs/abc1236/rollback.json');
  assert.deepEqual([back.deleted, back.deleteFailed, back.manualCleanup, back.notPutBack.map((f: any) => f.key)], [[], [], [], ['CONNECTOR_FILE::Acme Ledger / f00.jar']]);
  assert.deepEqual(listed(), ['f00.jar']);
});

test('a rollback empties the fields of a source that had nothing before the deployment', async () => {
  const { sbx, prd } = env;
  for (const t of [sbx, prd]) t.add(item('GOVERNANCE_GROUP', 'Acme HR admins', {}, t === sbx ? 'SG' : 'PG'));
  const next = ad('v2', 'sbx-top', 'sbx-domain', 'SBX-AD');
  Object.assign(next.object!, { managementWorkgroup: { type: 'GOVERNANCE_GROUP', id: 'SG', name: 'Acme HR admins' }, managerCorrelationMapping: { accountAttributeName: 'manager', identityAttributeName: 'uid' } });
  sbx.add(next);
  const was = ad('v1', 'prd-top', 'prd-domain', 'PRD-AD');
  Object.assign(was.object!, { managementWorkgroup: null, managerCorrelationMapping: null });
  prd.add(was);
  assert.equal(await plan('CHG50', { source_route: true }), 0);
  assert.equal(await deploy('CHG50'), 0);
  assert.equal((prd.objects['SOURCE::Acme AD'].object as any).managementWorkgroup?.name, 'Acme HR admins');
  assert.equal(await cli('rollback', '--run', 'runs/CHG50', '--actor', 'test-deployer', '--reason', 'test'), 0);
  const o = prd.objects['SOURCE::Acme AD'].object as any;
  assert.deepEqual([o.description, o.managementWorkgroup ?? null, o.managerCorrelationMapping ?? null], ['v1', null, null]);
  assert.deepEqual(json('runs/CHG50/rollback.json').notPutBack ?? [], []);
});

test('a schema SailPoint refuses, because its own create policy uses more attributes, is written after the policy; attributes something else uses stay', async () => {
  const { sbx, prd } = env;
  sbx.add(ad('Text', 'sbx-top', 'sbx-domain', 'SBX-AD'));
  Object.assign(sbx.objects['SOURCE::Acme AD'].object as any, parts(['dn', 'costCenter'], 'new', 'S'));
  Object.assign(prd.ext, {
    defaultPolicy: { name: 'Account', usageType: 'CREATE', fields: [{ name: 'mobile' }, { name: 'sn' }] }, heldAttributes: ['pager'],
    defaultSchemas: [{ id: 'P-new', name: 'account', nativeObjectType: 'User', identityAttribute: 'dn', attributes: ['dn', 'mobile', 'sn', 'pager'].map((name) => ({ name, type: 'STRING', isMulti: false })) }],
  });
  assert.equal(await plan('CHG42S', { source_route: true }), 0);
  assert.equal(await deploy('CHG42S'), 0);
  const account = (prd.objects['SOURCE::Acme AD'].object as any).schemas.find((s: any) => s.name === 'account');
  assert.deepEqual(account.attributes.map((a: any) => a.name).sort(), ['costCenter', 'dn', 'memberOf', 'pager']);
  await cli('verify', '--run', 'runs/CHG42S', '--actor', 'test-deployer', '--wait', '0');
  assert.ok(!JSON.stringify(JSON.parse(readFileSync('runs/CHG42S/verify.json', 'utf8')).configCheck?.mismatched ?? {}).includes('schemas'), 'what SailPoint keeps is no failure of the deployment');
  assert.match(readFileSync('runs/CHG42S/audit.jsonl', 'utf8'), /schema-attributes-kept[^\n]*pager/);
  sbx.objects['SOURCE::Acme AD'].object!.description = 'Changed since';
  await plan('CHG42T', { source_route: true });
  const again = JSON.parse(readFileSync('runs/CHG42T/plan.json', 'utf8'));
  assert.deepEqual(again.blockers, []);
  assert.ok(!JSON.stringify(again.modifies).includes('schemas'), 'and the next plan does not offer the same removal again');
  assert.match(again.kept.join('\n'), /pager stays in schema account, because SailPoint refused/);
});

// The last one: after such a refusal the app keeps to a lower number for a day.
test('SailPoint refuses a connector file before the published number is reached: the deploy knows until when, and says so in words', async () => {
  const { sbx, prd } = env;
  forgetLimits();
  for (const t of [sbx, prd]) t.add(item('SOURCE', 'Acme Ledger', { name: 'Acme Ledger', connectorName: 'JDBC', connectorAttributes: { url: 'x' } }, t === sbx ? '2c9180867a7c4f3b017a7c4f3b0166aa' : '2c9180867a7c4f3b017a7c4f3b0177aa'));
  mkdirSync('config/connector-files/Acme Ledger', { recursive: true }); mkdirSync('config/source', { recursive: true });
  writeFileSync('config/source/ledger.json', JSON.stringify({ type: 'SOURCE', name: 'Acme Ledger', object: { name: 'Acme Ledger', connectorName: 'JDBC', connectorAttributes: { url: 'x' } } }));
  writeFileSync('config/connector-files/Acme Ledger/f.jar', 'PK');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, connector_files: true } } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0);
  assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/F9', '--ticket', 'F9', '--author', 'test-author', '--canaries', 'canaries.txt'), 0);
  prd.rateLimit.set('POST /sources/v1/2c9180867a7c4f3b017a7c4f3b0177aa/upload-connector-file', { retryAfter: '600', times: 1 });
  const at = Date.now();
  assert.notEqual(await deploy('F9'), 0);
  const { pause } = json('runs/F9/deploy-journal.json');
  assert.equal(pause.reason, 'rate');
  assert.ok(Math.abs(Date.parse(pause.until) - at - 600_000) < 90_000, `goes on by itself at the time SailPoint gave: ${pause.until}`);
  assert.match(pause.message, /^SailPoint refused this connector file because the tenant's allowance is used up\. SailPoint allows 20 connector files per 10 minutes on acme\. The next one can start at|next connector file can start at \d\d:\d\d UTC\..*shares this allowance/);
  forgetLimits();
  assert.equal(await cli('apply', '--run', 'runs/F9', '--actor', 'test-deployer'), 0);
});

test('a new source whose file is refused is there: stopped part-way, said so, and the rollback takes the source out again', async () => {
  const { prd } = env;
  forgetLimits();
  mkdirSync('config/connector-files/Acme New', { recursive: true }); mkdirSync('config/source', { recursive: true });
  writeFileSync('config/source/new.json', JSON.stringify({ type: 'SOURCE', name: 'Acme New', object: { name: 'Acme New', connectorName: 'JDBC', connector: 'jdbc', connectorAttributes: { url: 'x' } } }));
  writeFileSync('config/connector-files/Acme New/f.jar', 'PK');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, connector_files: true }, connector_file_approval: false } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0);
  await cli('plan', '--bundle', 'b.json', '--run', 'runs/FW', '--ticket', 'FW', '--author', 'test-author', '--canaries', 'canaries.txt');
  assert.deepEqual(json('runs/FW/plan.json').blockers, []);
  prd.answers.set('POST /sources/v1/*', { status: 400, body: { messages: [{ text: 'must not contain connector framework classes' }] } });
  assert.notEqual(await deploy('FW'), 0);
  assert.ok('SOURCE::Acme New' in prd.objects, 'SailPoint has made it');
  assert.equal(json('runs/FW/deploy.json').deploy.status, 'PARTIAL');
  prd.answers.clear();
  assert.equal(await cli('rollback', '--run', 'runs/FW', '--actor', 'test-deployer', '--reason', 'test', '--delete-added'), 0);
  assert.ok(!('SOURCE::Acme New' in prd.objects));
});

test('the firewall refuses a driver at one address: the other one is tried; refused at both, the file is held back and the source is there', async () => {
  const { prd } = env;
  forgetLimits();
  mkdirSync('config/connector-files/Acme Fw', { recursive: true }); mkdirSync('config/source', { recursive: true });
  writeFileSync('config/source/fw.json', JSON.stringify({ type: 'SOURCE', name: 'Acme Fw', object: { name: 'Acme Fw', connectorName: 'JDBC', connector: 'jdbc', connectorAttributes: { url: 'x' } } }));
  writeFileSync('config/connector-files/Acme Fw/f.jar', 'PK');
  writeFileSync('policy.json', JSON.stringify({ extras: { features: { git_deploy: true, source_route: true, connector_files: true }, connector_file_approval: false } }));
  process.env.ISCDM_POLICY = 'policy.json';
  assert.equal(await cli('bundle', '--folder', 'config', '--commit', 'abc1234', '--out', 'b.json'), 0);
  await cli('plan', '--bundle', 'b.json', '--run', 'runs/FX', '--ticket', 'FX', '--author', 'test-author', '--canaries', 'canaries.txt');
  const no = { status: 403, body: '<html>Request blocked</html>', headers: { 'Content-Type': 'text/html' } };
  prd.answers.set('POST /sources/v1/*', no); prd.answers.set('POST /v3/sources/*', no);
  await deploy('FX');
  const d = json('runs/FX/deploy.json');
  assert.deepEqual([d.deploy.status, d.heldBack.map((h: any) => h.key)], ['COMPLETE', ['CONNECTOR_FILE::Acme Fw / f.jar']]);
  assert.match(d.heldBack[0].reason, /firewall in front of SailPoint refused the file f\.jar\. Add it by hand/);
  assert.ok('SOURCE::Acme Fw' in prd.objects);
});
