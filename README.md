# pi-nvim terminal launcher

## Reproduce the launchers

Requires Linux, Bash, Node.js, Pi, tmux, Neovim 0.11+ and an initialized Paseo host. Run from a permanent checkout on the host:

```sh
node bin/setup-launchers.mjs
paseo reload
```

Open a new Bash shell. The setup script sources `.bashrc.example` from `~/.bashrc` and sets the `pi` terminal profile in `$PASEO_HOME/config.json` (default `~/.paseo/config.json`). It preserves other configured profiles and can be rerun. It uses the checkout directly, without replacing npm's `pi` or requiring a symlink. If you already have a separate `pi` Bash function, remove it to avoid duplicate definitions.

The launcher setup does not install the editor dependencies below.

## tmux setup

Install tmux on the machine running Pi (the Paseo host, not the browser device). Use one of these commands:

```bash
sudo apt install tmux    # Debian / Ubuntu
sudo dnf install tmux    # Fedora / RHEL
sudo pacman -S tmux      # Arch
```

Verify with `tmux -V`. Use a recent version such as 3.4 or newer. On the original host, `tmux -V` in a plain shell may not work: `bin/pi-nvim` also searches `~/.local/share/pi-helix/bin`, which contains a private build reporting `tmux next-3.4`. A system install is sufficient; you don't need Helix or a tmux plugin manager.

No changes to `~/.tmux.conf` are needed. `bin/pi-nvim` starts a separate server with `tmux -L <name> -f <repo>/tmux.conf`, then loads `nvim/tmux.conf` for the editor bindings. The `dev` session opens Neovim on the left and Pi on the right. Use a fresh server name to test changes to the base config.

| Keys | Action |
| --- | --- |
| Ctrl or Alt + h/j/k/l | Move left/down/up/right |
| Alt+w or Ctrl+Space then w | Cycle panes |
| Alt+a or Ctrl+Space then a | Swap a subagent into the main Pi position or swap back |
| Ctrl+Space then v / s | Split side by side / top and bottom |
| Ctrl+Space then H/J/K/L | Resize the active pane |
| Ctrl+Space then c | Create a shell window |
| Ctrl+Space then d | Detach without stopping the session |
| Ctrl+Space then z | Toggle pane zoom |
| Ctrl+Space twice | Send Ctrl+Space to the application |
| Ctrl+w twice | Send Ctrl+w to the application (Ctrl+w is an alternate prefix) |

After completing Neovim setup, run this Bash check from the checkout to verify both panes without touching your normal session:

```bash
(
  set -e
  export PATH="$HOME/.local/share/pi-helix/bin:$PATH"
  export PI_NVIM_SESSION="pi-nvim-check-$$"
  bin/pi-nvim --detached
  trap 'tmux -L "$PI_NVIM_SESSION" kill-server' EXIT
  tmux -L "$PI_NVIM_SESSION" list-panes -t dev -F '#{pane_index} active=#{pane_active} #{pane_start_command}'
  tmux -L "$PI_NVIM_SESSION" show-options -gv prefix
)
```

Expect pane 0 (`editor`), pane 1 (`pi`, active), and prefix `C-Space`. The check removes only its temporary server.

## Subagent panes

The first tmux subagent takes the lower 40% of the right-hand Pi column. Additional workers share that row side by side, leaving Neovim full-height on the left. This uses Bash, `flock` (util-linux) and tmux hooks in the private server, not a modified npm extension.

```text
┌─────────────────────────────┬─────────────────┐
│ NVIM                        │ MAIN PI         │
│                             │                 │
├──────────────┬──────────────┤                 │
│ SUBAGENT %2  │ SUBAGENT %3  │                 │
└──────────────┴──────────────┴─────────────────┘
```

Orange **SUBAGENT** headers show stable tmux pane IDs. The cyan **MAIN PI** and green **NVIM** headers follow their processes. Focus a worker with the mouse, Alt+w or Alt+hjkl, then press `Alt+a` to give it the large position. Repeat there to restore the main Pi, or use the same shortcut from another worker to promote that one instead. If a promoted worker exits, the main pane returns automatically. With no worker selected, `Alt+a` promotes the first worker or restores an existing swap. `Ctrl+Space z` toggles full-window zoom.

The placement hook recognizes the detached, pane-ID-returning split used by `pi-terminal-mux`. Normal interactive splits are not tagged. Reattach via `pi-nvim` to refresh tmux bindings in an existing workspace. New subagents use the layout; existing unmarked panes are left alone. Run `bash tests/panes.sh` to test on a temporary server without starting a model.

## Neovim setup

Install Pi, tmux, Git and Neovim on PATH. The launcher prefers `~/.local/share/pi-nvim/nvim-linux-x86_64/bin/nvim` if available. This setup was tested with Neovim 0.13.0. It loads `nvim/init.lua` with `NVIM_APPNAME=pi-nvim`, leaving your usual Neovim config alone.

For a fresh install, run these commands from the checkout. `pi-ide.nvim` is required at startup. The other two plugins add pane navigation and Reason syntax support. The revisions below match the tested installation.

```bash
base="$HOME/.local/share/pi-nvim"
mkdir -p "$base"
git clone https://github.com/ldelossa/pi-ide.nvim.git "$base/plugin"
git -C "$base/plugin" checkout --detach cf29e652b609ae561023478707e411ecf20ca265
git clone https://github.com/christoomey/vim-tmux-navigator.git "$base/navigator"
git -C "$base/navigator" checkout --detach fb217852efb294a50a10507fc8d53709696b6e23
git clone https://github.com/reasonml-editor/vim-reason-plus.git "$base/reason"
git -C "$base/reason" checkout --detach c11a2940f8f3e3915e472c366fe460b0fe008bac
```

Enable the matching Pi extension in your regular Pi configuration if not already installed. `npm ci` in this checkout alone does not register it with Pi.

```bash
npm ci
pi install "$PWD/node_modules/@ldelossa/pi-ide"
```

### Optional language servers

For TypeScript and Vue, use the directory expected by `nvim/init.lua`:

```bash
npm install --prefix "$HOME/.local/share/pi-nvim/lsp" \
  typescript@5.9.3 typescript-language-server@5.3.0 \
  @vue/language-server@3.4.3 @vue/typescript-plugin@3.4.3
```

For OCaml/Reason, put `ocamllsp` on PATH (e.g. `opam install ocaml-lsp-server` in your active switch). For PHP, install `intelephense` on PATH or under the same npm prefix. Check `:checkhealth vim.lsp` inside a project.

### Verify the editor

From the repository root, this should print `2 2` (both commands exist):

```bash
bin/pi-nvim editor --headless '+lua print(vim.fn.exists(":PiStatus"),vim.fn.exists(":TmuxNavigateLeft"))' +qa
```

Then run `bin/pi-nvim` in a terminal outside tmux, switch to Neovim with Alt+h and run `:PiStatus` to inspect the IDE connection.

## Reviewing changes

Each incoming proposal opens its own tab. If you are reviewing a diff, another proposal opens in the background without moving your cursor or replacing the draft. A message names the incoming file. The first proposal still opens in front when you're not already in a review.

| Normal mode | Action |
| --- | --- |
| `]c` / `[c` | Next / previous diff hunk in this file |
| `gt` / `gT` | Next / previous tab (including review tabs) |
| `:w` in the proposed pane | Accept the whole current draft, including your edits |
| `:q` in a review pane | Discard the proposal (use `:q!` only if intentionally dropping unsaved edits) |

### Testing a local Pi IDE fork

For a local [SoftwareDeployed/pi-ide](https://github.com/SoftwareDeployed/pi-ide) checkout alongside this repo, install its dependencies and link it instead of the pinned fork archive:

```bash
(cd ../pi-ide && npm ci)
npm install --no-save --package-lock=false --install-links=false --legacy-peer-deps ../pi-ide
realpath node_modules/@ldelossa/pi-ide/index.ts
```

Use the absolute `node_modules/@ldelossa/pi-ide/index.ts` path from this checkout in Pi's `extensions` list instead of a second globally installed Pi IDE. The worker extension imports that same package. Finish pending reviews, then `/reload` in Pi. Running `npm ci` in pi-nvim restores the pinned fork build; repeat the link command to use the fork again. This does not modify Helix.

### Repeated review locks

To stop Pi from repeatedly trying to edit an already accepted or closed review, add the absolute path of `review-guard.ts` alongside Pi IDE in your main Pi `settings.json` → `extensions`. Run `/reload` when all reviews are resolved. The first IDE lock error is visible to Pi; another `edit` or `write` to the same path is blocked with a termination request. A new user message clears the guard; automatic nudges do not. Other files and reads remain available. Run `node --test tests/review-guard.mjs` with Node 24 to verify.

### Subagent reviews

Interactive subagents skip normal extension discovery. Run `npm ci` in this checkout, then use `/config:subagent extensions` to add the **absolute path** of `subagent-review.ts` to the child extension list. Keep any other selected extensions, but do not load a second copy of Pi IDE in the worker. The setting affects newly launched workers. Alternatively add the path to `subagentExtensions` in `~/.pi/agent/extensions/pi-interactive-subagents/config.json`.

In a pi-nvim workspace the worker stages `edit` and `write` through the pinned Pi IDE package. Finish or discard its reviews before the worker exits: Neovim closes abandoned proposals when a client disconnects. The completion tools wait for outstanding decisions. Outside a workspace with `PI_IDE_LOCK_DIR`, the extension is inactive. Shell commands and external tools are not converted to proposals. This cannot recover changes already written by older workers.

#### Paseo worktrees

Workers use the Neovim lock directory inherited from their **own terminal**. An exact workspace wins, then an enclosing workspace. Otherwise the worker and editor must be registered Git worktrees with the same canonical Git common directory. The worktrees need not be adjacent. A second clone, a similar directory name or another terminal's editor does not count. Ambiguous matches block editing instead of picking an arbitrary window.

Start the worker in its own checkout; relative paths resolve there. The diff winbar shows the destination worktree, branch and file, including for new files. Reopen the editor profile to pick up winbar changes; newly launched workers load the discovery code immediately.

If discovery fails, check `:PiStatus` in the originating terminal and compare `git rev-parse --path-format=absolute --git-common-dir` and `git worktree list` in both checkouts. A new edit triggers discovery again after late startup or a disconnect. Interrupted drafts are not resent or saved automatically. Check the affected files before proceeding.

Run `node --test tests/subagent-review.mjs` with Neovim on PATH. Set `PI_SDK` to Pi's installed `@earendil-works/pi-coding-agent` package directory if it isn't under `~/.local/lib/node_modules`.

## Pi Actions in Neovim

Start with an empty Pi input. In Neovim select code with `v`, `V` or `Ctrl+v`, then press `Space a`. Choose a shortcut or use `j`/`k` and Enter. Press `q` or Esc to cancel.

| Key | Action |
| --- | --- |
| `e` | Explain selection |
| `f` | Fix issues |
| `r` | Refactor |
| `t` | Generate tests |
| `d` | Generate documentation |
| `w` | Request an interactive IDE walkthrough |
| `o` | Suggest performance improvements |
| `c` | Type a custom prompt |

The menu pastes the instruction, file path, line range and selected text (including unsaved edits) into the original main Pi pane even when a subagent has taken its position. It focuses Pi but **does not submit**. Review the prompt and press Enter in Pi to send. Existing input is not cleared; the paste goes at the current cursor. For walkthroughs, check `:PiStatus` and connect with `/ide` in Pi if needed.

## Manual setup and usage

For Bash alone, follow `.bashrc.example` and open a new shell. Bare `pi` opens the workspace. Use `command pi` for native Pi. Arguments, pipes and launches inside tmux bypass the workspace.

In Paseo → Host settings → Terminal profiles, edit **Pi**:

- Command: absolute path to `bin/pi-nvim` (or its symlink, e.g. `/home/alex/.local/bin/pi-nvim`)
- Arguments: `start` and `{{{prompt}}}` as separate entries

Paseo launches the command directly without a Bash function. An optional prompt is passed to Pi when creating a new session. Each Paseo terminal gets a separate tmux server to keep its directory and activity hooks isolated. Outside Paseo the default server is `pi-nvim`. Set `PI_NVIM_SESSION` to override the name.

New sessions focus Pi. Use Alt+h/l to switch panes and Ctrl+Space then d to detach. Run `pi` again in the same Bash terminal to reattach.
