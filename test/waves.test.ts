/** A first deployment: blockers sorted by what unlocks them, and the objects that are ready now. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockerSummary } from '../src/waves';

test('blockers are grouped by what unlocks them and the ready objects are named', () => {
  const keys = ['TRANSFORM::Acme Date', 'SOURCE::Acme HR', 'SOURCE::Acme HR: archive', 'ACCESS_PROFILE::Acme Users', 'ROLE::Acme Staff', 'WORKFLOW::Acme Joiner', 'FORM_DEFINITION::Acme Form'];
  const s = blockerSummary(keys, [
    'ROLE::Acme Staff: Needs identity "acme.owner" (owner), who doesn\'t exist in acme-qa. Change the owner or create the identity first.',
    'Deploy check: ROLE::Acme Staff: membership.identities[0] needs identity "acme.member", which wasn\'t found in the target.',
    'ACCESS_PROFILE::Acme Users: Needs entitlement "Staff" from source "Acme HR", which this deployment creates. Entitlements only exist after the source\'s first aggregation: deploy the source first, aggregate, then deploy this.',
    'SOURCE::Acme HR: archive: the source needs 2 connector files that aren\'t in the target: acme-driver.jar, acme-tools.jar. Attach them when planning.',
    'WORKFLOW::Acme Joiner: Interactive workflow launchers is switched off. An admin can switch it on under Settings, Features.',
    'A change ticket is required (--ticket).',
  ]);
  assert.deepEqual(s.ready, ['TRANSFORM::Acme Date', 'SOURCE::Acme HR', 'FORM_DEFINITION::Acme Form']);
  assert.deepEqual(s.blocked, ['SOURCE::Acme HR: archive', 'ACCESS_PROFILE::Acme Users', 'ROLE::Acme Staff', 'WORKFLOW::Acme Joiner']);
  const by = Object.fromEntries(s.groups.map((g) => [g.kind, g]));
  assert.deepEqual([by.people.count, by.people.objects], [2, ['ROLE::Acme Staff']]);
  assert.deepEqual(by.entitlements.objects, ['ACCESS_PROFILE::Acme Users']);
  // The longest key wins: "SOURCE::Acme HR: archive", not "SOURCE::Acme HR".
  assert.deepEqual(by.files.objects, ['SOURCE::Acme HR: archive']);
  assert.deepEqual(by.features.objects, ['WORKFLOW::Acme Joiner']);
  assert.deepEqual([by.other.count, by.other.objects], [1, []]);
  assert.ok(s.groups.every((g) => g.next.length > 10));
});

test('what needs a blocked object waits with it, through others too', () => {
  const needs = new Map([['ROLE::A', ['ACCESS_PROFILE::a']], ['ACCESS_PROFILE::A', ['SOURCE::S']], ['WORKFLOW::W', ['ROLE::A']], ['TRANSFORM::T', ['RULE::R']]]);
  const s = blockerSummary(['SOURCE::S', 'ACCESS_PROFILE::A', 'ROLE::A', 'WORKFLOW::W', 'TRANSFORM::T'], ['ACCESS_PROFILE::A: Needs entitlement "x" from source "S".'], needs);
  assert.deepEqual(s.ready, ['SOURCE::S', 'TRANSFORM::T']);
  assert.deepEqual(s.groups.find((g) => g.kind === 'waits')!.objects, ['ROLE::A', 'WORKFLOW::W']);
});
