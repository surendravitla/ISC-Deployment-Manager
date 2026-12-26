/**
 * Nothing may go missing from the screens: every heading, button, label, banner and column that the pages have had is
 * in parts.json, page by page, and must still be somewhere in the screens' source. A part that is renamed on purpose is
 * renamed in parts.json in the same change.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const plain = (s: string) => s.replace(/['"]/g, '').replace(/\s+/g, ' ');

function sources(dir: string): string {
  return readdirSync(dir, { withFileTypes: true }).map((e) => e.isDirectory() ? sources(join(dir, e.name))
    : /\.(html|ts)$/.test(e.name) ? readFileSync(join(dir, e.name), 'utf8') : '').join('\n');
}

/** The words of a template: no tags, no icons, no control flow; a value filled in reads "~". */
function words(s: string): string {
  return s.replace(/<app-icon[^>]*>/g, '').replace(/&ngsp;/g, ' ').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\{\{[\s\S]*?\}\}/g, '~')
    .replace(/@(else if|if|for)\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|@else|@empty|[{}]/g, ' ');
}

const all = sources(join(root, 'ui', 'src', 'app'));
const here = `${plain(words(all))} ${plain(all)}`;
const parts = JSON.parse(readFileSync(join(root, 'test', 'parts.json'), 'utf8')) as Record<string, string[]>;

for (const [page, texts] of Object.entries(parts)) {
  test(`${page}: every part of the page is still there (${texts.length})`, () => {
    assert.deepEqual(texts.filter((t) => !here.includes(plain(t))), []);
  });
}

test('the screens load nothing from outside, and have no demo mode', () => {
  const web = readFileSync(join(root, 'ui', 'src', 'index.html'), 'utf8') + readFileSync(join(root, 'ui', 'src', 'styles.scss'), 'utf8');
  assert.doesNotMatch(web, /https?:\/\//);
  assert.doesNotMatch(all, /\bdemo\b/i);
});
