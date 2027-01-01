/** Times are written with UTC and said in the reader's own time zone, and one that goes on by itself is said once. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clock, moment, waitMessage } from '../src/ratelimit';
import { inZone, isZone, rememberZone, companyZone } from '../src/zone';
import { asText, messageOf } from '../src/message';

test('times with UTC in a text, in another time zone; everything else stays as it is', () => {
  assert.equal(inZone('It can resume from 30 Dec 2026, 14:34 UTC, or by 31 Dec 2026, 02:20 UTC.', 'America/New_York'), 'It can resume from 30 Dec 2026, 9:34 AM EST, or by 30 Dec 2026, 9:20 PM EST.');
  assert.equal(inZone('2 Jul 2026, 23:30 UTC', 'Europe/Berlin'), '3 Jul 2026, 1:30 AM CEST');
  assert.equal(inZone('The next one can start at 14:34 UTC.', 'America/New_York', new Date('2026-12-30T12:00:00Z')), 'The next one can start at 9:34 AM EST.');
  assert.equal(inZone('rate limited until 2026-12-30T17:59:59.864Z', 'Asia/Kolkata'), 'rate limited until 30 Dec 2026, 11:29 PM IST', 'as SailPoint writes it');
  for (const t of ['UTC', '99:99 UTC', 'at 14:34', 'Kept since 2026-12-30']) assert.equal(inZone(t, 'America/New_York'), t);
  for (const z of [null, undefined, '', 'UTC', 'Nowhere/Town', '../x']) assert.equal(inZone(moment('2026-12-30T14:34:00Z'), z), '30 Dec 2026, 2:34 PM UTC');
  assert.equal(clock(new Date('2026-12-30T14:34:59Z')), '14:34 UTC');
  assert.deepEqual([isZone('Asia/Kolkata'), isZone('x y'), isZone(7)], [true, false, false]);
});

test('a browser\'s time zone is kept for the whole company: the one in Settings, otherwise the one most people have', () => {
  const d = mkdtempSync(join(tmpdir(), 'iscdm-zone-'));
  try {
    assert.equal(companyZone('', d), null);
    rememberZone(d, 'Ada', 'America/New_York'); rememberZone(d, 'ada', 'no zone'); rememberZone(d, '', 'Asia/Kolkata');
    assert.deepEqual([companyZone('', d), companyZone('Europe/Paris', d), companyZone('nowhere', d)], ['America/New_York', 'Europe/Paris', 'America/New_York']);
    const was = readFileSync(join(d, 'time-zones.json'), 'utf8');
    rememberZone(d, 'ada', 'America/New_York');
    assert.equal(readFileSync(join(d, 'time-zones.json'), 'utf8'), was, 'not written again');
    rememberZone(d, 'ben', 'Asia/Kolkata'); rememberZone(d, 'cam', 'Asia/Kolkata');
    assert.equal(companyZone('', d), 'Asia/Kolkata');
    rememberZone(join(d, 'gone'), 'ada', 'Asia/Kolkata'); assert.ok(!existsSync(join(d, 'gone')));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a message about a limit names what is limited in plain words, and its times are the reader\'s', () => {
  const why = waitMessage('call:POST /platform-connectors/v1/{id}/versions', 'acme', new Date('2026-12-30T14:34:00Z'));
  assert.match(why, /The next upload of a custom connector can start at 14:34 UTC\.$/);
  assert.doesNotMatch(why, /POST|\{id\}/);
  const m = asText(messageOf({ event: 'failed', runId: 'CC7', ticket: 'CC7', title: '', target: 'acme', actor: 'ada', summary: 's', todo: 'It continues at 30 Dec 2026, 14:34 UTC.', facts: [['Reason', why]] } as any, (t) => inZone(t, 'America/New_York')), []);
  assert.match(m, /It continues at 30 Dec 2026, 9:34 AM EST\./);
  assert.doesNotMatch(m, /UTC/);
});
