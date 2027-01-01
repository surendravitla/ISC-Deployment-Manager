// Three simulated tenants, SailPoint's sign-in pages for them, and the real server in front, for the screen checks.
const http = require('node:http');
const { spawn } = require('node:child_process');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { FakeTenant, item } = require('../../build-test/src/testing/fakeTenant.js');

const RILEY = '0'.repeat(31) + '1';
const root = join(__dirname, '..', '..');
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

/** Who can sign in on the simulated sign-in page, and with which SailPoint rights. */
const PEOPLE = { 'alex.morgan': ['ORG_ADMIN'], 'jordan.lee': [], 'sam.rivera': [], 'casey.jones': [], 'riley.stone': ['ORG_ADMIN'] };

async function tenants() {
  const profile = (kind) => ({ attributeTransforms: [{ identityAttributeName: 'displayName', transformDefinition: { type: kind, attributes: { attributeName: 'name', sourceName: 'Acme HR', sourceId: 'SBX-HR' } } },
    { identityAttributeName: 'department', transformDefinition: { type: 'none', attributes: { attributeName: 'department' } } }] });
  const sbx = new FakeTenant('acme-sandbox');
  const qa = new FakeTenant('acme-qa');
  const prd = new FakeTenant('acme-prod');
  for (const [t, size, kind, id] of [[sbx, 500, 'upper', 'SBX-HR'], [qa, 100, 'lower', 'QA-HR'], [prd, 100, 'lower', 'PRD-HR']]) {
    t.add(item('SOURCE', 'Acme HR', { connectorAttributes: { pageSize: size } }, id));
    t.add(item('TRANSFORM', 'Email Lower Case', { type: 'lower' }));
    t.add(item('IDENTITY_PROFILE', 'Employees', { identityAttributeConfig: profile(kind) }));
    t.tokenClaims = { authorities: ['ORG_ADMIN'] };
    t.addIdentity(RILEY, 'Riley Stone', 'Employees', { name: 'Riley Stone' });
  }
  sbx.add(item('TRANSFORM', 'Display Name', { type: 'upper' }));
  sbx.add(item('TRANSFORM', 'Department Code', { type: 'lower' }));
  for (let i = 1; i <= 30; i++) sbx.add(item('TRANSFORM', `Cost Center ${String(i).padStart(2, '0')}`, { type: 'static', attributes: { value: `CC-${i}` } }));
  // Access, so the plan has people who gain some: an access profile and the role that gives it to Finance.
  const ref = (type, name, id) => ({ type, name, id });
  const owner = ref('IDENTITY', 'Riley Stone', RILEY);
  const byRule = (value) => ({ type: 'STANDARD', criteria: { operation: 'EQUALS', key: { type: 'IDENTITY', property: 'attribute.department' }, stringValue: value } });
  for (const t of [sbx, qa, prd]) {
    t.entitlements.push({ id: `${t.name}-e1`, name: 'Ledger Read', source: 'Acme HR' });
    ['Kim Park', 'Noor Haddad', 'Lee Santos'].forEach((n, i) => t.addIdentity(`${i + 1}`.padStart(32, 'f'), n, 'Employees', { name: n, department: 'Finance' }));
    for (const n of Object.keys(PEOPLE)) t.addIdentity(`id-${n}`, n, 'Staff of the app', { name: n, displayName: n.replace(/(^|\.)([a-z])/g, (_, d, c) => `${d ? ' ' : ''}${c.toUpperCase()}`) });
    for (const x of [t.objects['SOURCE::Acme HR']]) x.object.connectorName = 'Delimited File';
    t.answers.set('GET /oauth-clients/v1/x', { status: 200, body: { scope: ['sp:scopes:all'] } });
  }
  const ap = sbx.add(item('ACCESS_PROFILE', 'Ledger Read', { description: 'Reads the ledger', enabled: true, requestable: true, owner, source: ref('SOURCE', 'Acme HR', 'SBX-HR'), entitlements: [ref('ENTITLEMENT', 'Ledger Read', 'acme-sandbox-e1')] }));
  sbx.add(item('ROLE', 'Finance Analyst', { description: 'Analyst access', enabled: true, requestable: false, owner, membership: byRule('Finance'), accessProfiles: [ref('ACCESS_PROFILE', 'Ledger Read', ap.self.id)], entitlements: [] }));
  qa.add(item('TRANSFORM', 'Old Email Format', { type: 'upper' }));
  await Promise.all([sbx.start(), qa.start(), prd.start()]);
  return { sbx, qa, prd };
}

/** SailPoint's own pages: the company sign-in, and the user name and password page in front of it. */
async function signInPages() {
  const codes = new Map();
  const server = http.createServer((q, r) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const u = new URL(q.url, base);
    const page = (body) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><title>Acme tenant</title>${body}`); };
    const json = (body, status = 200) => { r.statusCode = status; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(body)); };
    if (u.pathname === '/oauth/info') return json({ authorizeEndpoint: `${base}/oauth/authorize` });
    if (u.pathname === '/login/login') return page(`<h1>User name and password</h1><a id="on" href="${u.searchParams.get('goto').replace(/&/g, '&amp;')}">Continue</a>`);
    if (u.pathname === '/oauth/authorize') {
      const links = Object.entries(PEOPLE).map(([name, authorities]) => {
        const code = Math.random().toString(36).slice(2);
        codes.set(code, { user_name: name, identity_id: `id-${name}`, authorities });
        const back = new URL(u.searchParams.get('redirect_uri'));
        back.searchParams.set('code', code);
        back.searchParams.set('state', u.searchParams.get('state'));
        return `<a id="${name.replace('.', '-')}" href="${back.href.replace(/&/g, '&amp;')}">${name}</a>`;
      });
      return page(`<h1>Company sign-in</h1>${links.join(' ')}`);
    }
    if (u.pathname === '/oauth/token') {
      let t = '';
      q.on('data', (d) => { t += d; });
      return q.on('end', () => { const c = codes.get(new URLSearchParams(t).get('code')); json(c ? { access_token: jwt(c), refresh_token: 'x', expires_in: 3600 } : { error: 'invalid_grant' }, c ? 200 : 400); });
    }
    return json({}, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

async function world() {
  const t = await tenants();
  const pages = await signInPages();
  const data = mkdtempSync(join(tmpdir(), 'iscdm-screens-'));
  // The Git repository in Settings: a folder on this computer in place of a host.
  const repo = `${data}-repo.git`;
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@acme.example', ...a], { cwd, encoding: 'utf8' }).trim();
  git(tmpdir(), 'init', '--quiet', '--bare', '-b', 'main', repo);
  git(repo, 'update-ref', 'refs/heads/main', git(repo, 'commit-tree', '-m', 'start', git(repo, 'hash-object', '-t', 'tree', '-w', '/dev/null')));
  mkdirSync(join(data, 'runs'));
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const pair = (prefix, tenant) => ({ [`${prefix}_TENANT`]: tenant.name, [`${prefix}_BASE_URL`]: tenant.baseUrl, [`${prefix}_CLIENT_ID`]: 'x', [`${prefix}_CLIENT_SECRET`]: 'y' });
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AWS|ISC|ISCDM|SMTP|SLACK|TEAMS|WEBHOOK|SN|JIRA|EVIDENCE)_/.test(k))), ISCDM_GIT_LOCAL: 'yes', ISCDM_GIT_URL: repo, HOST: '127.0.0.1', PORT: String(port), WEBSITE_URL: `http://localhost:${port}`,
    ISCDM_DATA: data, ISCDM_RUNS: join(data, 'runs'), ISCDM_POLICY: join(data, 'policy.json'), ISCDM_PUBLIC: join(root, 'ui', 'dist'),
    TENANT_URL: `http://127.0.0.1:${pages.address().port}`, CLIENT_ID: 'c', CLIENT_SECRET: 's',
    ...pair('ISC_SRC', t.sbx), ...pair('ISC_DST', t.qa), ...pair('ISC_PRD', t.prd),
    ISCDM_POLL_SECONDS: '0', ISCDM_VISIBILITY_RECOUNT_SECONDS: '0', ISCDM_UPDATE_CHECK: 'off',
  };
  let child;
  const url = `http://localhost:${port}`;
  const start = async () => {
    child = spawn(process.execPath, [join(root, 'dist', 'server', 'main.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${url}/api/config`).then((r) => r.ok, () => false)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('The server did not start.');
  };
  const stop = () => new Promise((r) => { child.once('exit', r); child.kill('SIGKILL'); });
  await start();
  return {
    url, signIn: `http://127.0.0.1:${pages.address().port}`, ...t, data, repo, git, start, stop,
    async close() { await stop(); pages.close(); await Promise.all([t.sbx.stop(), t.qa.stop(), t.prd.stop()]); rmSync(data, { recursive: true, force: true }); },
  };
}

module.exports = { world, RILEY };
