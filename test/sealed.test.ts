/** Raw tenant exports are sealed on disk; evidence gets them readable with credentials blanked. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportEvidence } from '../src/evidence';
import { planChecks } from '../src/planchecks';
import { Run } from '../src/run';
import { readSealed, sealExisting } from '../src/sealed';
import { looksSecret } from '../src/secrets';
import { item } from '../src/testing/fakeTenant';
import { cli, setup } from './helpers';

const TYPED = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const BASIC = 'Basic YWNtZS11c2VyOmFjbWUtcGFzc3dvcmQ=';

const workflow = (name: string) => item('WORKFLOW', name, {
  enabled: false,
  definition: {
    start: 'HTTP Request',
    steps: {
      'HTTP Request': {
        actionId: 'sp:http',
        attributes: {
          url: 'https://api.acme.example/token', method: 'post',
          formRequestBody: { client_id: 'acme-app', client_secret: TYPED },
          requestHeaders: { Authorization: BASIC, Accept: 'application/json' },
        },
      },
      'Use Token': {
        actionId: 'sp:http',
        attributes: { requestHeaders: { Authorization: 'Bearer {{$.hTTPRequest.body.access_token}}' } },
      },
    },
  },
});

test('credentials typed into a header are secrets; references to a step or a workflow secret are not', () => {
  assert.ok(looksSecret('Authorization', BASIC));
  assert.ok(looksSecret('Authorization', 'Bearer abcdefghijklmnop1234'));
  for (const words of ['Token validity in minutes', 'Token expiration', 'Basic information about you', 'Bearer certificate 2027']) assert.ok(!looksSecret('helpText', words), words);
  for (const real of ['Basic dXNlcjpwYXNzd29yZA==', 'Token abcd1234efgh', 'SSWS 00aBcDeFgHiJkLmNoP']) assert.ok(looksSecret('helpText', real), real);
  assert.ok(looksSecret('x-api-key', 'abcd1234efgh5678'));
  assert.ok(looksSecret('client_secret', TYPED));
  assert.ok(!looksSecret('Authorization', 'Bearer {{$.hTTPRequest.body.access_token}}'));
  assert.ok(!looksSecret('Authorization', '{{$.secrets.0f2b6c1e-0000-4000-8000-00000000a001}}'));
  assert.ok(!looksSecret('Accept', 'application/json'));
});

test('the bundle and the rollback point are sealed; the app reads them back; evidence gets them with credentials blanked', async () => {
  const env = await setup();
  try {
    env.sbx.add(workflow('ZZ Token Flow'));
    env.prd.add(workflow('ZZ Token Flow'));
    writeFileSync('select.txt', 'WORKFLOW::ZZ Token Flow\nTRANSFORM::New Transform\n');
    assert.equal(await cli('export', '--out', 'b.json', '--select', 'select.txt'), 0);
    assert.equal(await cli('plan', '--bundle', 'b.json', '--run', 'runs/S1', '--ticket', 'S1', '--author', 'test-author'), 0);
    const run = new Run(join(env.dir, 'runs', 'S1'));
    for (const f of ['bundle.json', 'target-before.json']) {
      const raw = readFileSync(join(run.dir, f), 'utf8');
      assert.ok(raw.startsWith('{"sealed":"aes-256-gcm"'), `${f} is sealed`);
      assert.ok(!raw.includes(TYPED) && !raw.includes(BASIC) && !raw.includes('ZZ Token Flow'), `${f} shows nothing readable`);
    }
    assert.ok(JSON.stringify(run.load('target-before.json')).includes(TYPED), 'the app still has the exact values for rollback');

    const plan = run.load('plan.json');
    const typed = (plan.cautions ?? []).find((c: { id: string }) => c.id === 'typed-credentials:WORKFLOW::ZZ Token Flow');
    assert.ok(typed, JSON.stringify(plan.cautions));
    assert.match(typed.text, /2 credentials typed into its steps/);

    const folder = join(env.dir, 'evidence-share');
    mkdirSync(folder, { recursive: true });
    const rec = await exportEvidence(run, { evidence: { folder } } as any, 'test-author', 'plan');
    assert.ok(rec?.results.every((r) => r.ok), JSON.stringify(rec));
    const copy = readFileSync(join(folder, 'S1', 'target-before.json'), 'utf8');
    assert.ok(copy.includes('ZZ Token Flow'), 'readable');
    assert.ok(!copy.includes(TYPED) && !copy.includes(BASIC), 'credentials blanked');
    assert.ok(copy.includes('{{$.hTTPRequest.body.access_token}}'), 'references stay');
    const manifest = JSON.parse(readFileSync(join(folder, 'S1', 'evidence-manifest.json'), 'utf8'));
    assert.ok(manifest.files.some((f: { name: string }) => f.name === 'target-before.json'));
  } finally {
    await env.stop();
  }
});

test('plain exports left by an older version are sealed at start, once', () => {
  const dir = join(process.cwd(), `old-data-${Date.now()}`);
  mkdirSync(join(dir, 'runs', 'OLD1', 'history', 'plan-1'), { recursive: true });
  mkdirSync(join(dir, 'drift', 'target'), { recursive: true });
  const doc = { objects: [{ self: { type: 'WORKFLOW', name: 'W' }, object: { secret: TYPED } }] };
  writeFileSync(join(dir, 'runs', 'OLD1', 'target-before.json'), JSON.stringify(doc));
  writeFileSync(join(dir, 'runs', 'OLD1', 'history', 'plan-1', 'target-before.json'), JSON.stringify(doc));
  writeFileSync(join(dir, 'drift', 'target', 'baseline.json'), JSON.stringify({ at: 'x', doc }));
  writeFileSync(join(dir, 'runs', 'OLD1', 'plan.json'), JSON.stringify({ ticket: 'OLD1' }));
  assert.equal(sealExisting(dir), 3);
  assert.equal(sealExisting(dir), 0, 'nothing left to seal');
  assert.ok(!readFileSync(join(dir, 'runs', 'OLD1', 'target-before.json'), 'utf8').includes(TYPED));
  assert.deepEqual(new Run(join(dir, 'runs', 'OLD1')).load('target-before.json'), doc);
  assert.deepEqual(readSealed(dir, join(dir, 'drift', 'target', 'baseline.json')).doc, doc);
  assert.ok(readFileSync(join(dir, 'runs', 'OLD1', 'plan.json'), 'utf8').includes('OLD1'), 'other files are left as they are');
});

test('a typed credential is a plan caution of its own; a missing secret keeps the usual caution', async () => {
  const env = await setup();
  try {
    const bundle = { objects: [workflow('ZZ Token Flow')] } as any;
    const r = await planChecks({ tenantName: 'acme' } as any, bundle);
    assert.ok(r.cautions.some((c) => c.id === 'typed-credentials:WORKFLOW::ZZ Token Flow'));
    assert.ok(!r.cautions.some((c) => c.id === 'secrets:WORKFLOW::ZZ Token Flow'), 'the reference header is not a missing secret');
  } finally {
    await env.stop();
  }
});

test('sealed files are packed; those of an older version are packed once, and one that cannot be read is left alone', async () => {
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const { packExisting, seal } = await import('../src/sealed');
  const { secretsKey } = await import('../src/connections');
  const data = join(process.cwd(), `pack-${Date.now()}`), run = join(data, 'runs', 'CHG1');
  mkdirSync(run, { recursive: true });
  const value = { objects: Array.from({ length: 2000 }, (_x, i) => ({ self: { type: 'ROLE', name: `Acme role ${i}` }, object: { description: 'the same words again and again' } })) };
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', secretsKey(data), iv);
  const inside = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  const old = `${JSON.stringify({ sealed: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: inside.toString('base64') })}\n`;
  writeFileSync(join(run, 'target-before.json'), old);
  writeFileSync(join(run, 'bundle.json'), old.replace(/"tag":"(.)/, (_all, ch) => `"tag":"${ch === 'A' ? 'B' : 'A'}`));
  const damaged = readFileSync(join(run, 'bundle.json'), 'utf8');
  assert.deepEqual(readSealed(data, join(run, 'target-before.json')), value, 'read as it is');
  const done = await packExisting(data);
  const now = readFileSync(join(run, 'target-before.json'), 'utf8');
  assert.equal(done.files, 1);
  assert.ok(now.length * 5 < old.length, `${old.length} to ${now.length}`);
  assert.deepEqual(readSealed(data, join(run, 'target-before.json')), value);
  assert.equal(readFileSync(join(run, 'bundle.json'), 'utf8'), damaged);
  assert.equal((await packExisting(data)).files, 0, 'once');
  assert.ok(seal(data, value).length * 5 < old.length);
});
