// Explicit child extension: pi-interactive-subagents disables normal discovery.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { IdeClient, isPidAlive, listLockfiles, matchesCwd } from './node_modules/@ldelossa/pi-ide/client.ts';
import { Reviews, registerReviewTools } from './node_modules/@ldelossa/pi-ide/reviews.ts';

export default function subagentReview(pi: ExtensionAPI) {
  if (!process.env.PI_SUBAGENT_ID || !process.env.PI_IDE_LOCK_DIR) return;

  let client: IdeClient | undefined;
  let problem: string | undefined;
  const waiting = new Set<() => void>();
  const reviews = new Reviews(() => {
    if (!reviews.size) for (const wake of waiting) wake();
  });

  // Reuse Pi IDE's edit/write implementation, including its stale-base check.
  // Outside an IDE the standard tools write directly, so gate worker mutations.
  registerReviewTools(pi, reviews, () => client);
  pi.on('session_start', async (_, ctx) => {
    const candidates = (await listLockfiles()).filter(lock => isPidAlive(lock.pid) && matchesCwd(lock, ctx.cwd));
    if (candidates.length !== 1) {
      ctx.ui.notify('No unique Neovim workspace for subagent review. Edit/write are blocked.', 'warning');
      return;
    }
    const ide = new IdeClient(candidates[0]);
    ide.onNotification = (method, params) => {
      if (method !== 'review_resolved') return;
      if ((params as {status?: string})?.status === 'DIFF_REJECTED') {
        problem = 'The user discarded a proposal. Report it as unapplied; do not reopen it.';
      }
      reviews.onNotification(ide, params);
    };
    ide.onClose = () => {
      if (reviews.size) problem = 'Editor disconnected during review. Verify the files before reporting success.';
      reviews.disconnect(ide);
    };
    try {
      await ide.connect();
      if (!ide.supportsReviews) throw new Error('Neovim does not support staged reviews');
      client = ide;
      ctx.ui.notify('Subagent review connected to Neovim', 'info');
    } catch (error) {
      ide.close();
      ctx.ui.notify(`Subagent review unavailable: ${error}. Edit/write are blocked.`, 'error');
    }
  });

  pi.on('context', async event => {
    const user = event.messages.findLast(message => message.role === 'user');
    const content = await reviews.context(user?.timestamp);
    if (content) return { messages: [...event.messages, {
      role: 'custom' as const, customType: 'pi-ide.editor-context', content, display: false, timestamp: Date.now(),
    }] };
  });

  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName === 'edit' || event.toolName === 'write') {
      if (!client?.isConnected()) return { block: true, reason: 'Neovim review unavailable. Do not bypass review with shell writes.' };
      return;
    }
    if (event.toolName !== 'subagent_done' && event.toolName !== 'caller_ping') return;
    // Pi preflights parallel tools before running any of them.
    const last = ctx.sessionManager.getBranch().findLast(entry => entry.type === 'message' && entry.message.role === 'assistant');
    if (last?.type === 'message' && last.message.role === 'assistant' && last.message.content.some(part =>
      part.type === 'toolCall' && (part.name === 'edit' || part.name === 'write'))) {
      return { block: true, reason: 'Finish edits before reporting completion in a separate turn.' };
    }
    if (reviews.size) {
      ctx.ui.notify('Waiting for Neovim review: :w accepts the draft, :q discards it.', 'info');
      await new Promise<void>(resolve => {
        const wake = () => {
          waiting.delete(wake);
          ctx.signal?.removeEventListener('abort', wake);
          resolve();
        };
        waiting.add(wake);
        ctx.signal?.addEventListener('abort', wake, { once: true });
        if (ctx.signal?.aborted) wake();
      });
      if (reviews.size) return { block: true, reason: 'Review is still pending.' };
    }
    if (problem) {
      const reason = problem;
      problem = undefined;
      return { block: true, reason };
    }
  });
  pi.on('session_shutdown', () => {
    client?.close();
    client = undefined;
    reviews.resetConversation();
  });
}
