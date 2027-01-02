/** What SailPoint writes into a workflow by itself is no change, and a person is the same whatever the capitals of the user name. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareForDeploy } from '../src/drift';
import { normalize } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';

const doc = (attributes: Record<string, unknown>, who: { id: string; name: string }) => ({ version: 1, objects: [
  item('WORKFLOW', 'Acme Approval', { name: 'Acme Approval', definition: { start: 'Loop', steps: { Loop: { actionId: 'sp:loop:iterator', attributes: { steps: { Ask: { actionId: 'sp:access-request-approval', attributes, type: 'action' } } }, type: 'action' } } } }, 'w'),
  item('IDENTITY' as any, who.name, { name: who.name }, who.id)] }) as any;
const A = 'f935d4148a214eec872dcfba78612a2a', B = '0a35d4148a214eec872dcfba78612a2b';
const changes = (a: any, b: any) => compareForDeploy(normalize(a), normalize(b)).changed['WORKFLOW::Acme Approval'] ?? [];

test('the approval step of a workflow: what SailPoint fills in is no change, and what somebody chose is one', () => {
  const mine = { approvalTimeout: 3, reviewers: [{ approverNumber: 1, identityId: A }] };
  const there = { approvalTimeout: 3, reviewers: [{ approverNumber: 1, identityId: B }], 'requestedFor.$': '$.trigger.requestedFor', 'autoApprovalEnabled.$': '$.trigger.autoApprove', reminderFrequency_cronString: '0 23 * * *' };
  assert.deepEqual(changes(doc(mine, { id: A, name: 'Avery.Acme' }), doc(there, { id: B, name: 'avery.acme' })), []);
  assert.deepEqual(changes(doc({ ...mine, approvalTimeout: 5 }, { id: A, name: 'Avery.Acme' }), doc(there, { id: B, name: 'avery.acme' })).map((c) => c.path), ['definition.steps.Loop.attributes.steps.Ask.attributes.approvalTimeout']);
  assert.deepEqual(changes(doc(mine, { id: A, name: 'Avery.Acme' }), doc(there, { id: B, name: 'riley.acme' })).map((c) => c.path), ['definition.steps.Loop.attributes.steps.Ask.attributes.reviewers[0].identityId']);
  assert.equal(changes(doc({ ...mine, 'requestedFor.$': '$.hTTPRequest.body.id' }, { id: A, name: 'Avery.Acme' }), doc(there, { id: B, name: 'avery.acme' })).length, 1);
});
