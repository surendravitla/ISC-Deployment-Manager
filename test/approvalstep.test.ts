/** What SailPoint writes into a workflow by itself is no change, and a person is the same whatever the capitals of the user name. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectRefs, describeTrigger, filterInWords } from '../src/analysis';
import { compareForDeploy } from '../src/drift';
import { fixesTogether } from '../src/priority';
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

test('when a workflow runs is said in words, without ids', () => {
  const when = (id: string, filter?: string) => describeTrigger({ type: 'EVENT', attributes: { id, ...(filter ? { 'filter.$': filter } : {}) } });
  assert.equal(when('idn:interactive-process-launched', "$[?(@.workflowId == '753fb4c9-1491-4ffc-9923-ff3079fb4f1b')]"), 'When a person starts it from the Launchpad');
  assert.equal(when('idn:form-submitted', "$[?(@.formDefinitionId == '753fb4c9-1491-4ffc-9923-ff3079fb4f1b')]"), 'When a person submits a form');
  assert.equal(when('idn:something-new'), 'When the event "something new" happens');
  assert.equal(when('iai:outlier-detected', '$[?(@.score >= 0.9)]'), 'When SailPoint detects an outlier, if score is at least 0.9');
  assert.equal(when('idn:account-created', '$[?($.source.name == "Acme Directory")]'), 'When an account is created, if source name is "Acme Directory"');
  assert.equal(when('idn:identity-created', '$[?($.attributes.department == "sales")]'), 'When a new identity is created (joiner), if department is "sales"');
  assert.equal(filterInWords('$.changes[?(@.attribute=="department" &&  @.oldValue!=@.newValue)]'), 'department changes');
  assert.equal(filterInWords('$.changes[?(@.attribute == "cloudLifecycleState"  && @.newValue=="inactive")]'), 'cloudLifecycleState changes to "inactive"');
  const long = '$.changes[?(@.attribute=="a" || @.attribute=="b")]';
  assert.equal(filterInWords(long), long);
});

test('what a workflow names by a variable is nothing that could be missing', () => {
  const refs: any[] = [];
  collectRefs('WORKFLOW::W', { steps: { Ask: { attributes: { requestedItems: [{ type: 'ENTITLEMENT', id: '{{$.loop.loopInput.id}}', name: '{{$.loop.loopInput.name}}' }, { type: 'ENTITLEMENT', id: 'e1', name: 'Real' }] } } } }, '', refs);
  assert.deepEqual(refs.map((r) => r.name), ['Real']);
});

test('one source that several objects need is said once, whatever field names it', () => {
  const l = ['A', 'B', 'C'].map((n, i) => `TRANSFORM::${n}: Needs the source "HR" (attributes.values[${i}]), which is not in acme and not in this deployment. Add it to the deployment, or create it in acme first.`);
  assert.deepEqual(fixesTogether(l), ['3 objects (TRANSFORM::A, TRANSFORM::B, TRANSFORM::C). Each of them needs the source "HR", which is not in acme and not in this deployment. Add it to the deployment, or create it in acme first.']);
});
