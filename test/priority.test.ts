import test from 'node:test';
import assert from 'node:assert/strict';
import { points, said } from '../src/priority';
import { planMarkdown } from '../src/pipeline';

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
