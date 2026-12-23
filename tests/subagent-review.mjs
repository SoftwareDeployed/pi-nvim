// Run with PI_SDK pointing to Pi's installed @earendil-works/pi-coding-agent directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';

const sdk = process.env.PI_SDK ?? join(homedir(), '.local/lib/node_modules/@earendil-works/pi-coding-agent');
const { loadExtensions } = await import(join(sdk, 'dist/core/extensions/loader.js'));

function workspace(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'pi-review-'));
  const env = { ...process.env };
  process.env.PI_SUBAGENT_ID = 'review-test';
  process.env.PI_IDE_LOCK_DIR = tmp;
  t.after(() => {
    for (const key of ['PI_IDE_LOCK_DIR', 'PI_SUBAGENT_ID']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    rmSync(tmp, { recursive: true, force: true });
  });
  return tmp;
}

async function startEditor(t, cwd, name = 'nvim') {
  const socket = join(process.env.PI_IDE_LOCK_DIR, name + '.sock');
  const editor = spawn('nvim', ['--headless', '--listen', socket, '-u', resolve('nvim/init.lua'),
    '+lua vim.schedule(function() io.stdout:write("ready\\n"); io.stdout:flush() end)'], {
    cwd, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env,
      PI_NVIM_PLUGIN: join(process.env.PI_NVIM_BASE ?? join(homedir(), '.local/share/pi-nvim'), 'plugin') },
  });
  t.after(() => { editor.kill(); });
  await once(editor.stdout, 'data');
  const remote = expr => execFileSync('nvim', ['--server', socket, '--remote-expr', expr], {encoding:'utf8'}).trim();
  const command = cmd => remote(`execute(${JSON.stringify(cmd)})`);
  return { remote, command };
}

async function worker(t, cwd) {
  const { extensions: [ext], errors, runtime } = await loadExtensions([resolve('subagent-review.ts')], cwd);
  assert.deepEqual(errors, []);
  runtime.getActiveTools = () => ['codemode', 'read', 'edit', 'write'];
  runtime.getAllTools = () => [];
  runtime.getPendingNamespaces = () => [];
  runtime.getSettings = () => ({});
  const notices = [];
  const ctx = { cwd, ui: { notify: message => notices.push(message) }, sessionManager: { getBranch: () => [] } };
  const hook = (name, event = {}) => ext.handlers.get(name)[0](event, ctx);
  const run = (tool, args) => ext.tools.get(tool).definition.execute('test', args, undefined, undefined, ctx);
  assert.ok((await hook('tool_call', { toolName: 'write' })).block);
  await hook('session_start');
  t.after(() => hook('session_shutdown'));
  return { hook, run, notices, ext, runtime };
}

test('a worker cannot finish before Neovim accepts or rejects its change', { timeout: 15000 }, async t => {
  const tmp = workspace(t);
  const path = join(tmp, 'example.txt');
  const { remote, command } = await startEditor(t, tmp);
  const { hook, run, notices } = await worker(t, tmp);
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

test('workers register codemode and recommend it only when active', async t => {
  const { ext, runtime } = await worker(t, workspace(t));
  assert.ok(ext.tools.has('codemode'));
  const prompt = async () => {
    const event = { systemPrompt: 'original', systemPromptOptions: { sections: {} } };
    for (const handler of ext.handlers.get('before_agent_start')) {
      const result = await handler(event, {});
      if (result?.systemPrompt) event.systemPrompt = result.systemPrompt;
    }
    return event.systemPrompt;
  };
  assert.match(await prompt(), /^original\s+Prefer codemode.*\s+Use edit or write/);
  runtime.getActiveTools = () => ['read'];
  assert.match(await prompt(), /^original\s+Use edit or write/);
});

test('workers reject direct shell edits but allow inspection and tests', async t => {
  const cwd = workspace(t);
  const { hook } = await worker(t, cwd);

  const bash = command => hook('tool_call', { toolName: 'bash', input: { command } });
  for (const command of [
    "cat > tests/Feature.php <<'E'\ncontent\nE", "git status && sed -i 's/a/b/' app.php",
    'echo x >> "a file"', 'echo x | tee -a app.php', 'true\napply_patch < patch.diff',
    'cp /tmp/new app.php', 'rm app.php', `echo x > ${cwd}/source`,
    `python3 - <<'E'
p='tests/Feature.php'; s=open(p).read()
new='''public function test_case() {
    $this->assertTrue(true);
}'''
open(p,'w').write(s + new)
E`,
    `cd src && python3 <<PY\nPath('app.php').write_text(data)\nPY`,
    `python - <<-"END"\n\twith open(p, mode="r+") as f: f.write(data)\n\tEND`,
    `python3 <<PY\nprint(1)\nPY\nsed -i 's/x/y/' app.php`,
    `python3 -c 'Path("app.php").write_text("x")'`, `node -e 'fs.writeFileSync("app.php", "x")'`,
  ]) {
    const result = await bash(command);
    assert.equal(result?.block, true, command);
    assert.match(result.reason, /edit or write/);
  }
  for (const command of [
    `python3 - <<'E'\ns=open('app.php').read()\nprint(len(s) > 0)\nE\ngit status`,
    'git diff --stat && npm test 2>&1 | tail', 'rg "x > y" src', "sed -n '1,5p' app.php",
    'node --test >/dev/null 2>&1', 'echo ok > /tmp/pi-review-test.log', 'git status',
  ]) assert.equal(await bash(command), undefined, command);
});

function checkouts(t) {
  const tmp = workspace(t);
  const root = join(tmp, 'project');
  const a = join(tmp, 'a sibling');
  const b = join(tmp, 'b');
  const git = (...args) => execFileSync('git', args, { cwd: tmp, stdio: 'pipe' });
  git('init', '-b', 'main', root);
  git('-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base');
  git('-C', root, 'worktree', 'add', '-b', 'feature/first', a);
  git('-C', root, 'worktree', 'add', '-b', 'second', b);
  return { tmp, root, a, b, git };
}

test('simultaneous workers stage the same relative path in different worktrees', { timeout: 15000 }, async t => {
  const { tmp, root, a, b } = checkouts(t);
  const { remote, command } = await startEditor(t, root);
  const dir = join(a, 'nested');
  mkdirSync(dir);
  const alias = join(tmp, 'alias');
  symlinkSync(dir, alias);
  const [one, two] = await Promise.all([worker(t, alias), worker(t, b)]);
  const path = 'new/result.txt';
  for (const [w, content] of [[one, 'first'], [two, 'second']]) {
    assert.equal(await w.hook('tool_call', { toolName: 'write' }), undefined, w.notices.join('\n'));
    const result = await w.run('write', { path, content: content + '\n' });
    assert.match(result.content[0].text, /pending IDE review/);
  }
  assert.equal(existsSync(join(dir, path)), false);
  assert.equal(existsSync(join(b, path)), false);
  const first = one.hook('tool_call', { toolName: 'subagent_done' });
  const second = two.hook('tool_call', { toolName: 'subagent_done' });
  assert.equal(remote('getline(1)'), 'first');
  assert.equal(remote('wait(2000, {-> &l:winbar =~# "feature/first"})'), '0');
  assert.match(remote('&l:winbar'), /a sibling · feature\/first · result.txt/);
  command('write');
  assert.equal(await first, undefined);
  if (remote('getline(1)') !== 'second') command('normal! gt');
  assert.equal(remote('getline(1)'), 'second');
  command('quit');
  assert.match((await second).reason, /discarded/);
  assert.equal(readFileSync(join(dir, path), 'utf8'), 'first\n');
  assert.equal(existsSync(join(b, path)), false);
  assert.equal(existsSync(join(root, path)), false);
});

test('prefers the local editor and refuses ambiguous or unrelated repositories', { timeout: 15000 }, async t => {
  const { tmp, root, a, b, git } = checkouts(t);
  const clone = join(tmp, 'clone');
  git('clone', root, clone);
  await startEditor(t, root);
  await startEditor(t, a, 'sibling');
  const local = await worker(t, a);
  assert.equal(await local.hook('tool_call', { toolName: 'write' }), undefined);
  assert.ok(local.notices.some(message => message.endsWith('→ ' + a)));
  const ambiguous = await worker(t, b);
  assert.match((await ambiguous.hook('tool_call', { toolName: 'write' })).reason, /Ambiguous/);
  const w = await worker(t, clone);
  assert.match((await w.hook('tool_call', { toolName: 'edit' })).reason, /No Neovim/);
  await assert.rejects(async () => w.run('write', { path: 'raw.txt', content: 'no' }), /blocked/);
  assert.equal(existsSync(join(clone, 'raw.txt')), false);
});

test('workers connect after late startup and reconnect without resending lost drafts', { timeout: 15000 }, async t => {
  const { root, a } = checkouts(t);
  const w = await worker(t, a);
  const preflight = () => w.hook('tool_call', { toolName: 'write' });
  assert.match((await preflight()).reason, /No live Neovim/);
  const { command, remote } = await startEditor(t, root);
  assert.deepEqual(await Promise.all([preflight(), preflight()]), [undefined, undefined]);
  assert.equal(w.notices.filter(s => s.startsWith('Neovim review:')).length, 1);
  await w.run('write', { path: 'lost.txt', content: 'unsaved' });
  const done = w.hook('tool_call', { toolName: 'subagent_done' });
  command('PiStop');
  assert.match((await done).reason, /disconnected|discarded/);
  await assert.rejects(async () => w.run('write', { path: 'raw.txt', content: 'no' }), /blocked/);
  command('PiStart');
  assert.equal(await preflight(), undefined, w.notices.join('\n'));
  await w.run('write', { path: 'later.txt', content: 'new\n' });
  assert.equal(remote('getline(1)'), 'new');
  const finish = w.hook('tool_call', { toolName: 'subagent_done' });
  command('write');
  assert.equal(await finish, undefined);
  assert.equal(readFileSync(join(a, 'later.txt'), 'utf8'), 'new\n');
  for (const name of ['lost.txt', 'raw.txt']) assert.equal(existsSync(join(a, name)), false);
});
