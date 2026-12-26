/** Which failing sources count against a deploy at verification. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { failingSources } from '../src/pipeline';
import { Run } from '../src/run';

const check = (name: string, ok: boolean) => ({ name, id: name, connector: 'Active Directory', ok, detail: ok ? '' : 'Timeout waiting for response' });

function runWith(): Run {
  return new Run(join(mkdtempSync(join(tmpdir(), 'verify-')), 'runs', 'T1'));
}

test('a new source the deploy created counts as failing when its secrets were supplied', () => {
  const run = runWith();
  run.audit('secret-supplied', 'acme.deployer', { key: 'SOURCE::Acme AD', field: 'connectorAttributes.password', how: 'typed' });
  const plan: any = {
    adds: ['SOURCE::Acme AD', 'SOURCE::Acme LDAP'], modifies: { 'SOURCE::Acme HR': [] },
    sourcesBefore: [check('Acme HR', false), check('Acme Payroll', true), check('Acme CRM', false)],
    coverage: { secrets: [
      { key: 'SOURCE::Acme AD', field: 'connectorAttributes.password', state: 'enter' },
      { key: 'SOURCE::Acme LDAP', field: 'connectorAttributes.password', state: 'enter' },
    ] },
  };
  const out = failingSources(run, plan, [
    check('Acme AD', false), // new, secret typed: counts
    check('Acme LDAP', false), // new, secret left to enter: waits
    check('Acme HR', false), // changed, but already failing before
    check('Acme Payroll', false), // worked before: counts
    check('Acme CRM', false), // not in the deploy, already failing
    check('Acme Files', true),
  ]);
  assert.deepEqual(out.failing.map((s) => s.name).sort(), ['Acme AD', 'Acme Payroll']);
  assert.deepEqual(out.waitingForSecrets.map((s) => s.name), ['Acme LDAP']);
});

test('a new source with no secrets to enter counts as failing', () => {
  const run = runWith();
  const plan: any = { adds: ['SOURCE::Acme Files'], modifies: {}, sourcesBefore: [], coverage: { secrets: [] } };
  const out = failingSources(run, plan, [check('Acme Files', false)]);
  assert.deepEqual(out.failing.map((s) => s.name), ['Acme Files']);
  assert.equal(out.waitingForSecrets.length, 0);
});
