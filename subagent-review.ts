// Explicit child extension: pi-interactive-subagents disables normal discovery.
import { createCodemodeExtension, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { resolve, sep } from 'node:path';
import { IdeClient } from './node_modules/@ldelossa/pi-ide/client.ts';
import { reviewWorkspace } from './review-workspace.ts';
import { Reviews, registerReviewTools } from './node_modules/@ldelossa/pi-ide/reviews.ts';

const reviewRule = 'Use edit or write for project file changes so Neovim can review them. Never bypass review with shell writes, scripts or patch commands. Use Bash for inspection and tests. Wait for review before reporting completion.';

function scriptWrites(source: string) {
  return /\b(?:write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|File\.write)\s*\(|\bopen\s*\([^,]+,\s*(?:mode\s*=\s*)?['"](?:[wax+]|r[b t]*\+)/.test(source);
}

// A heredoc body is interpreter input, not a sequence of shell commands.
// Inspect it before shell tokenization splits on newlines or embedded quotes.
function inspectScripts(command: string) {
  const lines = command.split(/\r?\n/);
  const shell: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i];
    shell.push(header);
    const doc = /(?:^|[\s;&|/(])(?:python[\d.]*|node|ruby)\b[^\n]*?<<(-?)\s*(['"]?)(\w+)\2(?=\s|[;&|<>]|$)/.exec(header);
    if (!doc) continue;
    const [, stripTabs, , delimiter] = doc;
    const start = i + 1;
    while (++i < lines.length && (stripTabs ? lines[i].replace(/^\t+/, '') : lines[i]) !== delimiter) {}
    if (scriptWrites(lines.slice(start, i).join('\n'))) return { blocked: true as const };
  }
  return { blocked: false as const, shell: shell.join('\n') };
}

// Catch common accidental bypasses, not arbitrary shell programs. Keep quoted
// search patterns intact, and inspect the whole batch before any command runs.
function directWrite(command: string, cwd: string) {
  const scratch = (path: string) => {
    if (path === '/dev/null' || path === '/dev/stderr' || path === '/dev/stdout') return true;
    if (!path.startsWith('/tmp/') || /[$`]/.test(path)) return false;
    const target = resolve(path);
    return target.startsWith('/tmp/') && !target.startsWith(resolve(cwd) + sep);
  };
  const scripts = inspectScripts(command);
  if (scripts.blocked) return true;
  const tokens = scripts.shell.replace(/\\\r?\n/g, '').match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\;&|<>])+|[^ \t\r]/g) ?? [];
  let words: string[] = [];
  const mutates = () => {
    const [exe, ...args] = words;
    const name = exe?.split('/').pop();
    if (name === 'apply_patch' || name === 'patch') return true;
    if (name === 'sed' || name === 'perl') return args.some(a => /^-[a-zA-Z]*i|^--in-place(?:=|$)/.test(a));
    if (name === 'tee') return args.some(a => !a.startsWith('-') && !scratch(a));
    if (name === 'cp' || name === 'mv' || name === 'rm' || name === 'touch') {
      const paths = args.filter(a => !a.startsWith('-'));
      return (name === 'cp' ? paths.slice(-1) : paths).some(a => !scratch(a));
    }
    if (/^(?:python[\d.]*|node|ruby)$/.test(name ?? '')) {
      return scriptWrites(args.join(' '));
    }
    return false;
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '>') {
      if (tokens[i + 1] === '>' || tokens[i + 1] === '|') i++;
      if (tokens[i + 1] === '&' && /^\d+$/.test(tokens[i + 2])) { i += 2; continue; }
      if (!scratch((tokens[++i] ?? '').replace(/^(['"])(.*)\1$/, '$2'))) return true;
    } else if (/^[;&|\n]$/.test(token)) {
      if (mutates()) return true;
      words = [];
    } else if (token.startsWith('#')) {
      while (i + 1 < tokens.length && tokens[i + 1] !== '\n') i++;
    } else {
      const word = token.replace(/^(['"])([\s\S]*)\1$/, '$2');
      if (!words.length && /^(?:\w+=|(?:env|command|sudo)$)/.test(word)) continue;
      words.push(word);
    }
  }
  return mutates();
}

export default function subagentReview(pi: ExtensionAPI) {
  if (!process.env.PI_SUBAGENT_ID) return;

  // The worker launcher uses --no-extensions and accepts only filesystem paths.
  // Restore Pi's built-in factory; respect defaultTools and child allowlists.
  createCodemodeExtension()(pi);
  pi.on('before_agent_start', event => {
    const rules = [];
    if (pi.getActiveTools().includes('codemode')) {
      rules.push('Prefer codemode to batch independent tool calls with Promise.allSettled, chain calls, or filter large results. Use tools.edit and tools.write for file changes, never shell scripts.');
    }
    if (process.env.PI_IDE_LOCK_DIR) rules.push(reviewRule);
    if (rules.length) return { systemPrompt: [event.systemPrompt, ...rules].join('\n\n') };
  });
  if (!process.env.PI_IDE_LOCK_DIR) return;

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
    if (event.toolName === 'bash' && typeof event.input?.command === 'string' && directWrite(event.input.command, ctx.cwd)) {
      return { block: true, reason: `Shell write blocked before execution. ${reviewRule}` };
    }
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
