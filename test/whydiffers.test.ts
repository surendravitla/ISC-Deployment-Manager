/** What the check after a deployment says about an object that is not as planned. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explainDifference } from '../src/whydiffers';

const show = (path: string, v: unknown) => (/password/i.test(path) ? '(not shown)' : typeof v === 'string' ? v : JSON.stringify(v));
const o = { tenant: 'acme-prod', show, wroteAt: '2026-12-31T00:14:00Z' };

test('SailPoint added something, left something out, or keeps another value: each is said, with what to do', () => {
  const own = { target: { type: 'IDENTITY', attributeName: 'nativeIdentity' } }, mine = { target: { attributeName: 'businessApplication', type: 'IDENTITY' } };
  const added = explainDifference([{ path: 'mappings', left: [{ target: { type: 'IDENTITY', attributeName: 'businessApplication' } }], right: [mine, own] }], { ...o, modified: '2026-12-31T00:14:03Z' });
  assert.deepEqual(added.what, ['Mappings: the list in acme-prod has an entry the plan did not have: nativeIdentity.']);
  assert.match(added.why, /All planned values are there\. SailPoint added a value of its own\. No one changed the object after the deployment/);
  assert.match(added.todo, /Usually you do not have to do anything/);
  const lost = explainDifference([{ path: 'description', left: 'Finance', right: null }], o);
  assert.deepEqual(lost.what, ['Description: the plan had Finance, and acme-prod has nothing there.']);
  assert.match(lost.why, /did not save this value/);
  const other = explainDifference([{ path: 'a', left: 1, right: 2 }, { path: 'connectorAttributes.password', left: 'x', right: 'y' }], o);
  assert.ok(other.what[1].includes('(not shown)') && !other.what[1].includes(' x,'));
  assert.match(other.why, /cannot tell if SailPoint saved it differently or if someone changed it/);
  assert.deepEqual(explainDifference([{ path: 'groups', left: ['a', 'b'], right: ['b', 'a'] }], o).what, ['Groups: the same entries, in another order.']);
});

test('changed again after the deployment: when, and that somebody else did it', () => {
  const x = explainDifference([{ path: 'description', left: 'Finance', right: 'Money' }], { ...o, modified: '2026-12-31T00:20:00Z' });
  assert.match(x.why, /changed again on 31 Dec 2026, 00:20 UTC, after the deployment had written it \(31 Dec 2026, 00:14 UTC\)/);
  assert.match(x.todo, /plan and deploy this object again/);
});

test('a value SailPoint filled in by itself is told apart from one that was changed or lost', () => {
  const at = '2026-12-31T00:14:03Z', step = { path: 'definition.steps.Ask.attributes.x', left: undefined, right: '$.trigger.x' };
  assert.equal(explainDifference([step], { ...o, modified: at }).filledIn, true);
  assert.equal(explainDifference([step], o).filledIn, undefined, 'nobody can say when it was changed');
  assert.equal(explainDifference([step], { ...o, modified: '2026-12-31T00:20:00Z' }).filledIn, undefined, 'somebody changed it later');
  assert.equal(explainDifference([step, { path: 'name', left: 'a', right: 'b' }], { ...o, modified: at }).filledIn, undefined);
  assert.equal(explainDifference([{ path: 'enabled', left: undefined, right: true }], { ...o, modified: at }).filledIn, undefined, 'being on is never a detail');
});

test('an id that belongs to another tenant is said to be the app\'s mistake, not SailPoint\'s', () => {
  const x = explainDifference([{ path: 'definition.steps.Call.attributes.url', left: 'https://acme.example/external/WORKFLOW::Acme Sub', right: 'https://acme.example/external/11111111-2222-4333-8444-555555555555' }], { ...o, modified: '2026-12-31T00:14:03Z' });
  assert.match(x.what[0], /this should point to the workflow Acme Sub/);
  assert.match(x.why, /^The app sent the wrong id\. SailPoint saved what it was sent\./);
});
