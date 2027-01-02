import test from 'node:test';
import assert from 'node:assert/strict';
import { sayOnce } from '../src/pipeline';
import { fixesTogether, points, riskNow, said } from '../src/priority';
import { planMarkdown } from '../src/pipeline';
import { riskOf } from '../src/governance';

const plan = (over: object): any => ({ runId: 'R', target: 'acme-prod', ticket: 'CHG-1', author: 'alex', bundleHash: 'a'.repeat(64), adds: [], modifies: {}, notInBundle: 0, warnings: [], blockers: [], cautions: [], impact: { profiles: {} }, sourcesBefore: [], ...over });

test('what could break something in the target comes first, the smaller points last, and nothing is left out', () => {
  const p = plan({
    adds: ['DELETE::ROLE::Old Role'], blockers: ['ROLE::A: Needs source "HR".'], warnings: ['A warning.', 'ROLE::A: Needs source "HR".'],
    cautions: [
      { id: 'size:WORKFLOW::Big', key: 'WORKFLOW::Big', text: 'WORKFLOW::Big is 2.0 MB.' },
      { id: 'practice-description:ROLE::A', key: 'ROLE::A', text: 'ROLE::A has no description.' },
      { id: 'owner-missing:kim', key: 'ROLE::A', text: 'The owner "kim" is missing.' },
      { id: 'takes-back:ROLE::A:CHG-0', key: 'ROLE::A', text: 'ROLE::A takes back CHG-0.' },
    ],
    analysis: { sod: [], workflows: [], lifecycle: [], sources: [], coverage: [], sodPredictions: [], access: [{ key: 'ROLE::A', gained: 3, lost: 12, change: 'changed', sample: { gained: [], lost: [] }, accessAdded: [], accessRemoved: [] }], findings: [
      { level: 'high', key: 'WORKFLOW::W', message: 'Steps of this workflow that change production: Disable (sp:account).' },
      { level: 'high', key: 'LIFECYCLE_STATE::E / Left', message: 'Lifecycle state "left" will now disable accounts.' }, { level: 'info', key: 'X::Y', message: 'Only for information.' }] },
    sourcesBefore: [{ name: 'HR', ok: false, detail: 'timeout' }, { name: 'AD', ok: true, detail: '' }],
  });
  const all = points(p);
  assert.deepEqual(all.map((x) => x.weight), ['fix', 'break', 'break', 'break', 'break', 'break', 'break', 'look', 'look', 'look', 'look']);
  assert.deepEqual(all.filter((x) => x.weight === 'break').map((x) => said(x)), ['1 object is deleted from acme-prod.', '12 people lose a role or access profile.',
    'LIFECYCLE_STATE::E / Left: Lifecycle state "left" will now disable accounts.', 'ROLE::A takes back CHG-0.', 'The owner "kim" is missing.', 'WORKFLOW::Big is 2.0 MB.']);
  for (const c of p.cautions) assert.ok(all.some((x) => x.text === c.text), 'every caution an approver acknowledges is there');
  assert.equal(all.filter((x) => x.text.includes('Needs source')).length, 1, 'a blocker is not told a second time as a warning');
  const md = planMarkdown({ ...p, analysis: { ...p.analysis, access: [] } });
  assert.ok(md.indexOf('Has to be fixed first') < md.indexOf('Needs attention in acme-prod') && md.indexOf('Needs attention') < md.indexOf('## Good to know'));
});

test('an owner who is missing is said once, as something to fix, where another one can be chosen', () => {
  const needs = (k: string, who: string, at: string) => `${k}: Needs identity "${who}" (${at}), who doesn't exist in acme-prod. Change the owner or create the identity first.`;
  const p = plan({ blockers: [needs('ROLE::A', 'kim', 'owner'), needs('ROLE::B', 'kim', 'additionalOwners[0]'), needs('ROLE::B', 'lee', 'approvers[1]')],
    cautions: [{ id: 'owner-missing:kim', key: 'ROLE::A', text: 'The owner "kim" of 2 objects (ROLE::A, ROLE::B) isn\'t in acme-prod. SailPoint takes no object without an owner. Choose another one.' }] });
  assert.deepEqual(points(p).map((x) => [x.weight, x.id, x.text]), [['fix', undefined, needs('ROLE::B', 'lee', 'approvers[1]')],
    ['fix', 'owner-missing:kim', 'The owner "kim" of 2 objects (ROLE::A, ROLE::B) isn\'t in acme-prod. Choose another owner or create the identity first.']]);
});

test('a plan with nothing to say says so', () => {
  assert.deepEqual(points(plan({ analysis: { access: [{ key: 'ROLE::A', gained: 5, lost: 0 }], findings: [] } })), []);
  assert.match(planMarkdown(plan({})), /Nothing needs attention/);
});

test('what several checks say about the same missing thing is said once', () => {
  const dup = (k: string, e: string, at: string) => `${k}: the entitlement "${e}" (${at}) wasn't matched: no entitlement on "Acme ERP" in acme-prod with groups = "${e}". Aggregate its source, or take the entitlement off.`;
  const uses = (k: string) => `Deploy check: ${k}: uses source "Acme HR", which wasn't found in the target.`;
  assert.deepEqual(sayOnce([dup('ACCESS_PROFILE::Pay', 'User', 'entitlements[0]'), dup('ACCESS_PROFILE::Pay', 'View', 'entitlements[1]'), 'Deploy check: ACCESS_PROFILE::Pay: entitlements[1] needs entitlement "View", which wasn\'t found in the target (aggregate its source first).', uses('ROLE::A'), uses('ROLE::B')]), [
    'ACCESS_PROFILE::Pay: Needs the entitlements "User", "View" from source "Acme ERP", which doesn\'t have them in acme-prod. Aggregate this source there, or take the entitlements off.',
    'The source "Acme HR" isn\'t in the target. ROLE::A, ROLE::B use it. Add it to this deployment, or create it there first.']);
  assert.deepEqual(sayOnce([dup('ACCESS_PROFILE::Pay', 'User', 'entitlements[0]'), uses('ROLE::A')]), [dup('ACCESS_PROFILE::Pay', 'User', 'entitlements[0]'), uses('ROLE::A')]);
});

test('an owner that fits several people is not said to be missing, and quiet sources share one line', () => {
  const p: any = { target: 'acme-prod', adds: [], modifies: {}, warnings: [], blockers: ['ROLE::A: the person "kim" (owner) wasn\'t matched: 28 people in acme-prod have the email address "kim@acme.example". Choose another owner, or create the person there first.'],
    cautions: [{ id: 'owner-missing:kim', key: 'ROLE::A', text: 'The owner "kim" of ROLE::A isn\'t in acme-prod. SailPoint takes no object without an owner. Choose another one.' }],
    sourcesBefore: ['Acme AD', 'Acme CRM'].map((name) => ({ name, ok: false, detail: 'java.lang.InterruptedException: Timeout waiting for response to message 7 from client x after 31 seconds' })) };
  assert.deepEqual(points(p).map((x) => x.text), ['The owner "kim" of ROLE::A can\'t be matched, because 28 people in acme-prod have the email address "kim@acme.example". Choose the right person.',
    "Acme AD and Acme CRM were already failing before this change: the virtual appliance didn't answer in time. They won't count against this deployment."]);
});

test('what has to be fixed and is the same for several objects is one line with their names', () => {
  const cluster = 'needs virtual appliance cluster "Acme VA" (cluster), which acme-prod does not have.', later = 'Entitlements exist only after the first aggregation of their source: deploy the source first, aggregate it, then deploy this.';
  const lines = ['SOURCE::A: ' + cluster, 'SOURCE::B: ' + cluster, 'ACCESS_PROFILE::P: Needs the entitlement "x" from source "AD", which this deployment creates. ' + later,
    'ACCESS_PROFILE::Q: Needs the entitlements "y", "z" from source "AD", which this deployment creates. ' + later, 'ROLE::R: something else.'];
  assert.deepEqual(fixesTogether(lines), ['2 objects (SOURCE::A, SOURCE::B). For each of them: ' + cluster,
    '2 objects (ACCESS_PROFILE::P, ACCESS_PROFILE::Q). Each of them needs entitlements from the source "AD", which this deployment creates. ' + later.replace('deploy this', 'deploy these'), 'ROLE::R: something else.']);
  assert.deepEqual(points(plan({ blockers: lines })).map((x) => x.weight), ['fix', 'fix', 'fix']);
  assert.equal(said({ weight: 'break', from: 'review', key: 'SOURCE::Acme (1)', text: 'Source "Acme (1)" already fails its connection test.' } as any), 'Source "Acme (1)" already fails its connection test.', 'the name once');
  assert.equal(said({ weight: 'break', from: 'review', key: 'ROLE::A', text: 'Loses people.' } as any), 'ROLE::A: Loses people.');
});

test('the line about the risk counts the points that the page lists', () => {
  const caution = (n: number) => ({ id: `takes-back:ROLE::R${n}:C`, key: `ROLE::R${n}`, text: `ROLE::R${n} takes back C.` });
  const risk = (level: string, reasons: string[]) => ({ score: 20, level, reasons });
  const p = plan({ cautions: [1, 2, 3].map(caution), risk: risk('high', ['11 SoD policy changes', '2 points that need attention']) });
  assert.deepEqual(riskNow(p), risk('high', ['11 SoD policy changes', '3 points that need attention']));
  assert.deepEqual(riskNow(plan({ cautions: [caution(1)], risk: risk('low', []) })), risk('medium', ['1 point that needs attention']));
  assert.deepEqual(riskNow(plan({ risk: risk('low', []) })), risk('low', []));
  assert.deepEqual(riskOf(['SOD_POLICY::A', 'WORKFLOW::B', 'WORKFLOW::C'], undefined).reasons, ['1 SoD policy change', '2 workflow changes']);
});

test('where something stands in each object goes with the point, and the sentence stays short', () => {
  const each = ['WORKFLOW::A: steps.X.y', 'WORKFLOW::B: steps.Z.y'];
  const [one] = points(plan({ cautions: [{ id: 'secrets:WORKFLOW::A:4', key: 'WORKFLOW::A', keys: ['WORKFLOW::A', 'WORKFLOW::B'], each, text: '2 objects (WORKFLOW::A, WORKFLOW::B). Each of them has fields that hold secrets.' }] }));
  assert.deepEqual(one.each, each);
});
