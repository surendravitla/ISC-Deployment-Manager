/** Whole numbers JavaScript can't hold, and line ends: neither may change on the way, nor look like a change. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { keepBig, parseBig, plainBig } from '../src/bignumbers';
import { fromFile } from '../src/gitfiles';
import { normalize } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';
import { Env, cli, setup } from './helpers';

let env: Env;
beforeEach(async () => { env = await setup(); });
afterEach(async () => { await env.stop(); });
const BIG = '1234567890123456789';

test('read and written again, a number of 19 digits is the same; everything else is untouched', () => {
  const text = `{"a":${BIG},"b":[${BIG}, -${BIG}],"c":"x: ${BIG}","d":9007199254740991,"e":1.2345678901234567890,"f":"q\\"[${BIG}","g":12345678901234567890e2}`;
  const once = plainBig(JSON.stringify(parseBig(text)));
  for (const s of [`"a":${BIG}`, `[${BIG},-${BIG}]`, `"c":"x: ${BIG}"`, '"d":9007199254740991', `"f":"q\\"[${BIG}"`]) assert.ok(once.includes(s), `${s} in ${once}`);
  assert.equal(keepBig('{"a":1}'), '{"a":1}');
  assert.equal(plainBig(keepBig(BIG)), BIG);
});

test('a number of 19 digits goes from the sandbox through files, plan and deploy into the target unchanged, and comparing again finds nothing', async () => {
  const { sbx, prd } = env;
  // The simulated tenants answer and store what they are sent, as text.
  const raw = (t: Env['sbx']) => {
    const send = (t as any).send.bind(t), body = (t as any).body.bind(t);
    (t as any).send = (res: any, status: number, v: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(plainBig(JSON.stringify(v))); return undefined; void send; };
    (t as any).body = async (req: any) => { const b: Buffer = await body(req); const s = b.toString('utf8'); return s.includes(BIG) ? Buffer.from(s.replace(new RegExp(`([:\\[,]\\s*)(${BIG})`, 'g'), '$1"\u2063$2"'), 'utf8') : b; };
  };
  raw(sbx); raw(prd);
  sbx.add(item('TRANSFORM', 'Acme Big', { name: 'Acme Big', type: 'static', attributes: { value: 'x', most: `\u2063${BIG}` } }, 'S-B'));
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, forbid_self_approval: false, checks: { verify_wait_seconds: 0 } }));
  writeFileSync('select.txt', 'TRANSFORM::Acme Big\n');
  assert.equal(await cli('export', '--out', 'bundle.json', '--select', 'select.txt'), 0);
  assert.match(readFileSync('bundle.json', 'utf8'), new RegExp(`"most": ${BIG}`));
  const plan = (run: string) => cli('plan', '--bundle', 'bundle.json', '--run', `runs/${run}`, '--ticket', run, '--title', run, '--author', 'a', '--canaries', 'canaries.txt');
  assert.equal(await plan('B1'), 0);
  assert.equal(await cli('apply', '--run', 'runs/B1', '--actor', 'd'), 0);
  assert.equal(await cli('verify', '--run', 'runs/B1', '--actor', 'd'), 0);
  const there = Object.values(prd.objects).find((x) => x.self?.name === 'Acme Big')!;
  assert.match(plainBig(JSON.stringify(there.object)), new RegExp(`"most":${BIG}[,}]`));
  await plan('B2');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync('runs/B2/plan.json', 'utf8')).modifies), []);
});

test('Windows line ends in a script are not a change, and a file in Git keeps its big numbers', () => {
  const rule = (script: string) => ({ objects: [item('CONNECTOR_RULE', 'Acme Rule', { name: 'Acme Rule', sourceCode: { version: '1.0', script } }, 'R1'),
    item('WORKFLOW', 'Acme Flow', { name: 'Acme Flow', definition: { steps: { a: { attributes: { text: script } } } } }, 'W1')] }) as any;
  assert.deepEqual(normalize(rule('a;\r\nb;\r\n')), normalize(rule('a;\nb;\n')));
  assert.notDeepEqual(normalize(rule('a;\nc;\n')), normalize(rule('a;\nb;\n')));
  assert.match(plainBig(JSON.stringify(fromFile(`{"type":"TRANSFORM","name":"T","object":{"n":${BIG}}}`, 't.json').object)), new RegExp(BIG));
});

test('a long number in a workflow: the plan says that SailPoint rounds it, and what it becomes', async () => {
  const { sbx } = env;
  sbx.add(item('WORKFLOW', 'Acme Long', { enabled: false, trigger: { type: 'EVENT' }, definition: { start: 'A', steps: { A: { attributes: { id: `\u2063${BIG}`, text: BIG } } } } }));
  writeFileSync('policy.json', JSON.stringify({ min_approvals: 0, extras: { features: { workflow_route: true } } }));
  writeFileSync('select.txt', 'WORKFLOW::Acme Long\n');
  process.env.ISCDM_POLICY = 'policy.json';
  try {
    await cli('export', '--out', 'bundle.json', '--select', 'select.txt');
    const b = readFileSync('bundle.json', 'utf8').replace(/"\u2063(\d+)"/, '$1'); writeFileSync('bundle.json', b);
    await cli('plan', '--bundle', 'bundle.json', '--run', 'runs/L1', '--ticket', 'L1', '--title', 'L1', '--author', 'a', '--canaries', 'canaries.txt');
  } finally { delete process.env.ISCDM_POLICY; }
  const c = JSON.parse(readFileSync('runs/L1/plan.json', 'utf8')).cautions.map((x: any) => x.text).join('\n');
  assert.match(c, new RegExp(`${BIG} becomes 1234567890123456800\\. Write it as text, in quotes`));
});

test('a workflow somebody starts by hand names itself in its trigger: without an id in its file, that one is its id', () => {
  const own = '11111111-1111-4111-8111-000000000009';
  const file = (filter: string, id?: string) => JSON.stringify({ type: 'WORKFLOW', name: 'Acme Ask', ...(id ? { id } : {}), object: { name: 'Acme Ask', definition: { start: 'End', steps: { End: { type: 'success' } } },
    trigger: { type: 'EVENT', attributes: { id: 'idn:interactive-process-launched', 'filter.$': filter } } } });
  assert.equal(fromFile(file(`$[?(@.workflowId == '${own}')]`), 'x.json').self!.id, own);
  assert.equal(fromFile(file(`$[?(@.workflowId == \"${own}\")]`), 'x.json').self!.id, own);
  assert.equal(fromFile(file(`$[?(@.workflowId == '${own}')]`, 'mine'), 'x.json').self!.id, 'mine');
  assert.notEqual(fromFile(file("$[?(@.name == 'x')]"), 'x.json').self!.id, own);
});
