// Explicit child extension: pi-interactive-subagents disables normal discovery.
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { IdeClient } from './node_modules/@ldelossa/pi-ide/client.ts';
import { reviewWorkspace } from './review-workspace.ts';
import { Reviews, registerReviewTools } from './node_modules/@ldelossa/pi-ide/reviews.ts';

export default function subagentReview(pi: ExtensionAPI) {
  if (!process.env.PI_SUBAGENT_ID || !process.env.PI_IDE_LOCK_DIR) return;

  let client: IdeClient | undefined;
  let problem: string | undefined;
  const waiting = new Set<() => void>();
  const reviews = new Reviews(() => {
    if (!reviews.size) for (const wake of waiting) wake();
  });

  let stopped = true;
  let connecting: Promise<void> | undefined;
  let unavailable = 'Neovim review is not connected';
  const blocked = () => `${unavailable}. Edit/write blocked. Do not bypass review with shell writes.`;

  // Pi IDE supports direct writes outside an IDE. Check again at execution:
  // the editor can disconnect after Pi preflights a batch of tools.
  registerReviewTools({
    ...pi,
    registerTool(tool) {
      if (tool.name !== 'edit' && tool.name !== 'write') return pi.registerTool(tool);
      pi.registerTool({
        ...tool,
        execute(...args) {
          if (!client?.isConnected()) throw new Error(blocked());
          return tool.execute(...args);
        },
      });
    },
  }, reviews, () => client ?? null);

  async function connect(ctx: ExtensionContext) {
    const ide = new IdeClient(await reviewWorkspace(ctx.cwd));
    ide.onNotification = (method, params) => {
      if (method !== 'review_resolved') return;
      if ((params as {status?: string})?.status === 'DIFF_REJECTED') {
        problem = 'The user discarded a proposal. Report it as unapplied; do not reopen it.';
      }
      reviews.onNotification(ide, params);
    };
    ide.onClose = () => {
      if (client === ide) {
        client = undefined;
        unavailable = 'Neovim disconnected';
      }
      if (reviews.size) problem = 'Editor disconnected during review. Verify the files before reporting success.';
      reviews.disconnect(ide);
    };
    try {
      await ide.connect();
      if (stopped) return ide.close();
      if (!ide.supportsReviews) throw new Error('Neovim does not support staged reviews');
      client = ide;
      ctx.ui.notify(`Neovim review: ${ctx.cwd} → ${ide.lockfile.workspaceFolders[0]}`, 'info');
    } catch (error) {
      ide.close();
      throw error;
    }
  }

  // Re-discover on demand after late startup or disconnect. Never resend
  // a proposal; the original Reviews instance retains all path locks.
  function ensureConnected(ctx: ExtensionContext) {
    if (stopped || client?.isConnected()) return;
    return connecting ??= connect(ctx).catch(error => {
      unavailable = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(blocked(), 'warning');
    }).finally(() => { connecting = undefined; });
  }
  pi.on('session_start', async (_, ctx) => {
    stopped = false;
    await ensureConnected(ctx);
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
      await ensureConnected(ctx);
      if (!client?.isConnected()) return { block: true, reason: blocked() };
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
    stopped = true;
    client?.close();
    client = undefined;
    reviews.resetConversation();
  });
}
