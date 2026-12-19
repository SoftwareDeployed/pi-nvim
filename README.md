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
| F6 | Cycle panes |
| F12 then v / s | Split side by side / top and bottom |
| F12 then H/J/K/L | Resize the active pane |
| F12 then c | Create a shell window |
| F12 then d | Detach without stopping the session |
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

Expect pane 0 (`editor`), pane 1 (`pi`, active), and prefix `F12`. The check removes only its temporary server.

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
pi install npm:@ldelossa/pi-ide@0.6.3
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

The menu pastes the instruction, file path, line range and selected text (including unsaved edits) into the single Pi pane in this tmux window. It focuses Pi but **does not submit**. Review the prompt and press Enter in Pi to send. Existing input is not cleared; the paste goes at the current cursor. For walkthroughs, check `:PiStatus` and connect with `/ide` in Pi if needed.

## Manual setup and usage

For Bash alone, follow `.bashrc.example` and open a new shell. Bare `pi` opens the workspace. Use `command pi` for native Pi. Arguments, pipes and launches inside tmux bypass the workspace.

In Paseo → Host settings → Terminal profiles, edit **Pi**:

- Command: absolute path to `bin/pi-nvim` (or its symlink, e.g. `/home/alex/.local/bin/pi-nvim`)
- Arguments: `start` and `{{{prompt}}}` as separate entries

Paseo launches the command directly without a Bash function. An optional prompt is passed to Pi when creating a new session. Each Paseo terminal gets a separate tmux server to keep its directory and activity hooks isolated. Outside Paseo the default server is `pi-nvim`. Set `PI_NVIM_SESSION` to override the name.

New sessions focus Pi. Use Alt+h/l to switch panes and F12 then d to detach. Run `pi` again in the same Bash terminal to reattach.
