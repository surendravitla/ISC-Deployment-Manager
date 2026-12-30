/** A new key for the data folder: everything encrypted with the old one is written again, and nothing else changes. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { decrypt, encrypt, secretsKey } from '../src/connections';
import { changeKey } from '../src/newkey';
import { blankObservations, readObservations, updateObservations } from '../src/platform';
import { open, seal } from '../src/sealed';
import { readSignInClient, saveSignInClient } from '../src/signinstore';

let d: string;
const kept = { ...process.env };
const key = () => randomBytes(32).toString('base64');
const text = (...p: string[]) => readFileSync(join(d, ...p), 'utf8');
const connection = () => decrypt(secretsKey(d), JSON.parse(text('connections.enc.json')).ISC_DST_CLIENT_SECRET);
async function fill(): Promise<void> {
  writeFileSync(join(d, 'connections.enc.json'), JSON.stringify({ ISC_DST_CLIENT_SECRET: { ...encrypt(secretsKey(d), 'acme-secret'), at: 'x', by: 'ada' } }));
  mkdirSync(join(d, 'runs', 'CHG1'), { recursive: true });
  writeFileSync(join(d, 'runs', 'CHG1', 'target-before.json'), seal(d, { objects: ['äöü'] }));
  writeFileSync(join(d, 'runs', 'CHG1', 'plan.json'), '{"ticket":"CHG1"}');
  saveSignInClient(d, { tenantUrl: 'https://acme.example', clientId: 'id', clientSecret: 'sign-in-secret' });
  await updateObservations(d, 'acme', (o) => { o.notices.x = { id: 'x', kind: 'moved', plain: 'p', next: 'n', firstSeen: 'a', lastSeen: 'a', count: 1 } as any; });
}
const allThere = () => {
  assert.equal(connection(), 'acme-secret');
  assert.deepEqual(open(d, text('runs', 'CHG1', 'target-before.json')), { objects: ['äöü'] });
  assert.equal(readSignInClient(d)!.clientSecret, 'sign-in-secret');
  assert.deepEqual([Object.keys(readObservations(d, 'acme').notices), readObservations(d, 'acme').editedOutside], [['x'], undefined]);
  assert.equal(text('runs', 'CHG1', 'plan.json'), '{"ticket":"CHG1"}');
};
beforeEach(() => { d = mkdtempSync(join(tmpdir(), 'iscdm-key-')); delete process.env.ISCDM_SECRETS_KEY; delete process.env.ISCDM_SECRETS_KEY_OLD; });
afterEach(() => { rmSync(d, { recursive: true, force: true }); process.env = { ...kept }; });

test('from the file in the data folder to a key of its own, and from that one to the next', async () => {
  await fill();
  assert.equal(changeKey(d), null, 'nothing asked');
  process.env.ISCDM_SECRETS_KEY = key();
  assert.deepEqual(changeKey(d), { files: 5, left: [] });
  allThere();
  assert.deepEqual([existsSync(join(d, 'connections.key')), existsSync(join(d, 'connections.key.replaced'))], [false, true]);
  assert.equal(changeKey(d), null);
  process.env.ISCDM_SECRETS_KEY_OLD = process.env.ISCDM_SECRETS_KEY; process.env.ISCDM_SECRETS_KEY = key();
  assert.equal(changeKey(d)!.files, 5);
  allThere();
  assert.equal(changeKey(d)!.files, 0, 'started again with both still set');
});

test('cut off half-way, it goes on at the next start; a file of another key is named and left', async () => {
  process.env.ISCDM_SECRETS_KEY = key();
  await fill();
  const old = process.env.ISCDM_SECRETS_KEY, next = key();
  // One file is done already, one belongs to neither key.
  process.env.ISCDM_SECRETS_KEY = next;
  writeFileSync(join(d, 'runs', 'CHG1', 'target-before.json'), seal(d, { objects: ['äöü'] }));
  process.env.ISCDM_SECRETS_KEY = key();
  mkdirSync(join(d, 'runs', 'CHG2')); writeFileSync(join(d, 'runs', 'CHG2', 'bundle.json'), seal(d, {}));
  const foreign = text('runs', 'CHG2', 'bundle.json');
  process.env.ISCDM_SECRETS_KEY = next; process.env.ISCDM_SECRETS_KEY_OLD = old;
  assert.deepEqual(changeKey(d), { files: 4, left: [join(d, 'runs', 'CHG2', 'bundle.json')] });
  allThere();
  assert.equal(text('runs', 'CHG2', 'bundle.json'), foreign);
});

test('a key that can\'t be one is refused before anything is written', async () => {
  await fill();
  const before = text('connections.enc.json');
  process.env.ISCDM_SECRETS_KEY_OLD = key();
  assert.throws(() => changeKey(d), /without a new key/);
  process.env.ISCDM_SECRETS_KEY = key(); process.env.ISCDM_SECRETS_KEY_OLD = 'short';
  assert.throws(() => changeKey(d), /32 bytes, base64/);
  assert.equal(text('connections.enc.json'), before);
  assert.ok(blankObservations('acme'));
});
