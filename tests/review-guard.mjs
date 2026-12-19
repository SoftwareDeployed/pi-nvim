import test from 'node:test';
import assert from 'node:assert/strict';
import reviewGuard from '../review-guard.ts';

test('only a repeated IDE lock on the same file stops automatic retries', () => {
  const hooks = {};
  reviewGuard({ on: (name, fn) => { hooks[name] = fn; } });
  const ctx = { cwd: '/example', ui: { notify() {} } };
  const call = { toolName: 'edit', input: { path: 'src/demo.ts' } };
  function failure(text) {
    hooks.tool_result({ ...call, isError: true, content: [{ type: 'text', text }] }, ctx);
  }
  failure('Text not found');
  assert.equal(hooks.tool_call(call, ctx), undefined);
  failure('The IDE accepted the review. Do not start another write for this file until the user follows up.');
  hooks.message_start({ message: { role: 'custom', customType: 'auto-goal-nudge' } });
  const retry = hooks.tool_call({ toolName: 'write', input: { path: '/example/src/demo.ts' } }, ctx);
  assert.ok(retry.block && retry.terminate);
  assert.equal(hooks.tool_call({ ...call, input: { path: 'other.ts' } }, ctx), undefined);
  assert.equal(hooks.tool_call({ ...call, toolName: 'read' }, ctx), undefined);
  hooks.message_start({ message: { role: 'user' } });
  assert.equal(hooks.tool_call(call, ctx), undefined);
});
