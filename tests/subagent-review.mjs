// Run with PI_SDK pointing to Pi's installed @earendil-works/pi-coding-agent directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';

const sdk = process.env.PI_SDK ?? join(homedir(), '.local/lib/node_modules/@earendil-works/pi-coding-agent');
const { loadExtensions } = await import(join(sdk, 'dist/core/extensions/loader.js'));

test('a worker cannot finish before Neovim accepts or rejects its change', { timeout: 15000 }, async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'pi-review-'));
  const socket = join(tmp, 'nvim.sock');
  const path = join(tmp, 'example.txt');
  process.env.PI_SUBAGENT_ID = 'review-test';
  process.env.PI_IDE_LOCK_DIR = tmp;
  const editor = spawn('nvim', ['--headless', '--listen', socket, '-u', resolve('nvim/init.lua'),
    '+lua vim.schedule(function() io.stdout:write("ready\\n"); io.stdout:flush() end)'], {
    cwd: tmp, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env,
      PI_NVIM_PLUGIN: join(process.env.PI_NVIM_BASE ?? join(homedir(), '.local/share/pi-nvim'), 'plugin') },
  });
  t.after(() => { editor.kill(); rmSync(tmp, { recursive: true, force: true }); });
  await once(editor.stdout, 'data');
  const { extensions: [ext], errors } = await loadExtensions([resolve('subagent-review.ts')], tmp);
  assert.deepEqual(errors, []);
  const notices = [];
  const ctx = { cwd: tmp, ui: { notify: message => notices.push(message) }, sessionManager: { getBranch: () => [] } };
  const hook = (name, event = {}) => ext.handlers.get(name)[0](event, ctx);
  const run = (tool, args) => ext.tools.get(tool).definition.execute('test', args, undefined, undefined, ctx);
  const remote = expr => execFileSync('nvim', ['--server', socket, '--remote-expr', expr], {encoding:'utf8'}).trim();
  const command = cmd => remote(`execute(${JSON.stringify(cmd)})`);
  assert.ok((await hook('tool_call', { toolName: 'write' })).block);
  await hook('session_start');
  t.after(() => hook('session_shutdown'));
  assert.equal(await hook('tool_call', { toolName: 'write' }), undefined, notices.join('\n'));
  const result = await run('write', { path, content: 'draft\n' });
  assert.match(result.content[0].text, /pending IDE review/);
  assert.equal(existsSync(path), false);
  const second = join(tmp, 'second.txt');
  command('call setline(1, "edited draft")');
  command('normal! $');
  const state = 'json_encode([win_getid(),bufnr(),getpos("."),getline(1),&modified])';
  const before = remote(state);
  await run('write', { path: second, content: 'second draft\n' });
  assert.equal(remote(state), before, 'incoming review must not change the active draft or cursor');
  assert.equal(remote('tabpagenr("$")'), '3');
  command('normal! gt');
  assert.equal(remote('getline(1)'), 'second draft');
  command('write');
  const done = hook('tool_call', { toolName: 'subagent_done' });
  assert.match(notices.at(-1), /Waiting for Neovim/);
  if (remote('getline(1)') !== 'edited draft') command('normal! gT');
  assert.equal(remote('getline(1)'), 'edited draft');
  command('write');
  assert.equal(await done, undefined);
  assert.equal(readFileSync(second, 'utf8'), 'second draft\n');
  assert.equal(readFileSync(path, 'utf8'), 'edited draft\n');
  await hook('context', { messages: [{ role: 'user', timestamp: Date.now() }] });
  await run('edit', { path, edits: [{ oldText: 'draft', newText: 'discard me' }] });
  const rejected = hook('tool_call', { toolName: 'subagent_done' });
  command('quit');
  assert.match((await rejected).reason, /discarded/);
  assert.equal(readFileSync(path, 'utf8'), 'edited draft\n');
});
