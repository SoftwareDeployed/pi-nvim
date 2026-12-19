import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { resolve } from 'node:path';

// Pi IDE deliberately locks a reviewed path until the next user message.
// Let the model see the first error, but don't let it retry the same lock forever.
export default function reviewGuard(pi: ExtensionAPI) {
  const locked = new Set<string>();
  const file = (tool: string, input: Record<string, unknown>, cwd: string) =>
    (tool === 'edit' || tool === 'write') && typeof input.path === 'string'
      ? resolve(cwd, input.path) : undefined;

  pi.on('session_start', () => { locked.clear(); });
  pi.on('message_start', event => {
    if (event.message.role === 'user') locked.clear();
  });
  pi.on('tool_result', (event, ctx) => {
    if (!event.isError) return;
    const path = file(event.toolName, event.input, ctx.cwd);
    if (!path) return;
    const reviewLock = event.content.some(part => part.type === 'text' && (
      part.text.includes('The IDE accepted the review. Do not start another write for this file until the user follows up') ||
      part.text.includes('The IDE review ended while this request was active. Do not reopen it or try another write until the user follows up')
    ));
    if (reviewLock) locked.add(path);
  });
  pi.on('tool_call', (event, ctx) => {
    const path = file(event.toolName, event.input, ctx.cwd);
    if (!path || !locked.has(path)) return;
    const reason = `Pi IDE already resolved the review for ${path}. Waiting for a new user message before editing it again.`;
    ctx.ui.notify(reason, 'warning');
    return { block: true, terminate: true, reason };
  });
}
