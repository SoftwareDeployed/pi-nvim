import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { isPidAlive, listLockfiles, matchesCwd, type Lockfile } from './node_modules/@ldelossa/pi-ide/client.ts';

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  // Inspect the directory, not a repository inherited from a parent Git process.
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[name];
  const { stdout } = await run('git', args, { cwd, env, timeout: 3000 });
  return stdout;
}

async function directory(path: string) {
  if (typeof path !== 'string' || !isAbsolute(path)) return;
  return realpath(path).catch(() => undefined);
}

async function repository(cwd: string) {
  try {
    const lines = (await git(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir')).split('\n');
    if (lines.length !== 3) return;
    const [root, common] = await Promise.all(lines.slice(0, 2).map(directory));
    if (root && common) return { root, common };
  } catch {
    // Non-Git folders still support ordinary workspace matching.
  }
}

function unique(matches: Lockfile[], cwd: string) {
  if (matches.length > 1) throw new Error(`Ambiguous Neovim workspace: ${matches.length} editors match ${cwd} in this terminal`);
  return matches[0];
}

export async function reviewWorkspace(cwd: string): Promise<Lockfile> {
  // Never enumerate another Paseo terminal's lock directory.
  const live = (await listLockfiles()).filter(lock => lock.ideName === 'Neovim' && isPidAlive(lock.pid));
  if (!live.length) throw new Error('No live Neovim in this terminal. Check :PiStatus');
  const target = await realpath(cwd);
  const candidates = await Promise.all(live.map(async lock => ({
    ...lock,
    workspaceFolders: (await Promise.all(lock.workspaceFolders.map(directory))).filter(p => p !== undefined),
  })));
  const local = unique(candidates.filter(lock => lock.workspaceFolders.includes(target)), target)
    ?? unique(candidates.filter(lock => matchesCwd(lock, target)), target);
  if (local) return local;

  const worker = await repository(target);
  if (!worker) throw new Error(`No matching Neovim workspace or Git worktree for ${target}`);
  const listing = await git(worker.root, 'worktree', 'list', '--porcelain', '-z');
  const roots = new Set(await Promise.all(listing.split('\0\0').flatMap(record => {
    const [entry, ...flags] = record.split('\0');
    if (!entry.startsWith('worktree ') || flags.some(f => f === 'bare' || f.startsWith('prunable'))) return [];
    return [directory(entry.slice('worktree '.length))];
  })));
  if (!roots.has(worker.root)) throw new Error(`Not a registered Git worktree: ${worker.root}`);

  const siblings = [];
  for (const lock of candidates) {
    for (const folder of lock.workspaceFolders) {
      const editor = await repository(folder);
      if (editor?.common === worker.common && roots.has(editor.root)) {
        siblings.push(lock);
        break;
      }
    }
  }
  const match = unique(siblings, target);
  if (!match) throw new Error(`No Neovim for a registered worktree of ${worker.root} in this terminal`);
  return match;
}
