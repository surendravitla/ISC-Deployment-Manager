/** Two long texts: only what differs, so an approver sees the changed line and not two pages of code. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromDifference, textDiff } from '../src/textdiff';

const code = (sql: string) => `${Array.from({ length: 30 }, (_, i) => `import java.util.Part${i};`).join('\n')}\nString sql = "${sql}";\nreturn run(sql);\n`;

test('one changed line in a page of code is shown with the lines around it, not the first 500 letters of both', () => {
  const d = textDiff(code('select 1'), code('select 2'))!;
  assert.deepEqual(d.lines.filter((l) => l.op === '-' || l.op === '+').map((l) => l.op + l.text), ['-String sql = "select 1";', '+String sql = "select 2";']);
  assert.deepEqual(d.lines[0], { op: '~', text: '28 equal lines' });
  assert.ok(d.lines.some((l) => l.text === 'return run(sql);'));
});

test('code or HTML written in one line is broken up first', () => {
  const one = (x: string) => code(x).replace(/\n/g, ' ');
  assert.deepEqual(textDiff(one('a'), one('b'))!.lines.filter((l) => l.op !== ' ' && l.op !== '~').length, 2);
  const html = (x: string) => `<html><body>${'<p>Dear colleague, welcome</p>'.repeat(20)}<p>${x}</p></body></html>`;
  assert.deepEqual(textDiff(html('Bye'), html('Regards'))!.lines.filter((l) => l.op === '+').map((l) => l.text), ['<p>Regards</p>']);
  const json = (x: string) => JSON.stringify({ a: 'b'.repeat(200), c: { d: x } });
  assert.deepEqual(textDiff(json('1'), json('2'))!.lines.filter((l) => l.op === '-').map((l) => l.text.trim()), ['"d": "1"']);
});

test('only spaces and line breaks differ: said in a sentence', () => {
  const d = textDiff(code('x'), code('x').replace(/\n/g, ' \r\n  '))!;
  assert.deepEqual([d.lines, /Only spaces and line breaks/.test(d.note!)], [[], true]);
});

test('short values stay as they are, a text against nothing too, and a huge one ends somewhere', () => {
  assert.equal(textDiff('a', 'b'), null);
  assert.equal(textDiff('a'.repeat(900), ''), null);
  const big = (x: string) => Array.from({ length: 5000 }, (_, i) => `${x} ${i}`).join('\n');
  const d = textDiff(big('a'), big('b'))!;
  assert.equal(d.lines.length, 80); assert.equal(d.more, 9920);
});

test('in one cell each side starts shortly before the difference', () => {
  const [a, b] = fromDifference(code('one'), code('two'), 120);
  assert.ok(a.includes('one') && b.includes('two') && a.startsWith('(the start is the same)'), a);
  assert.deepEqual(fromDifference('a', null, 100), ['a', '']);
});

test('code from deep inside starts at the left, and keeps its own steps', () => {
  const deep = (x: string) => `start\n${'                    a();\n'.repeat(12)}\t\t\t\t\t\t\t\t\t\t  b(${x});\n${'                    c();\n'.repeat(12)}`;
  assert.deepEqual(textDiff(deep('1'), deep('2'))!.lines.filter((l) => l.op !== '~').map((l) => l.op + l.text), [' a();', ' a();', '-  b(1);', '+  b(2);', ' c();', ' c();']);
});
