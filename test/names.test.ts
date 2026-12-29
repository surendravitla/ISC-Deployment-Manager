/** Which name stands for an id in a comparison. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/drift';
import { normalize } from '../src/spconfig';
import { item } from '../src/testing/fakeTenant';

test('what starts a workflow has the workflow\'s id: read with it or without it, the workflow is the same', () => {
  const id = '1acbf0e8-a06e-4617-9974-546354bf6c0d';
  const flow = item('WORKFLOW', 'Acme Form', { id, name: 'Acme Form', enabled: true, trigger: { type: 'EVENT', attributes: { id: 'idn:interactive-process-launched', 'filter.$': `$[?(@.workflowId == '${id}')]` } }, definition: { start: 'a', steps: {} } }, id);
  const starts = item('TRIGGER_SUBSCRIPTION', 'Acme Form', { id, name: 'Acme Form', type: 'WORKFLOW' }, id);
  const was = { version: 1, objects: [flow, starts] } as any, now = { version: 1, objects: [flow] } as any;
  const known = [...was.objects, ...now.objects];
  const c = compare(normalize(was, known), normalize(now, known));
  assert.deepEqual([c.onlyLeft, c.onlyRight, c.changed], [[], [], {}]);
  assert.match(JSON.stringify(normalize(was)), /WORKFLOW::Acme Form'\)/);
});
