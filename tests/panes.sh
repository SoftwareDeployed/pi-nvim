#!/usr/bin/env bash
# Exercise the same detached split command as pi-terminal-mux. No model calls.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/pi-helix/bin:$PATH"
unset TMUX TMUX_PANE
socket="pi-layout-test-$$"
t() { tmux -L "$socket" "$@"; }
field() { t display-message -p -t "$1" "#{$2}"; }
worker() { t split-window -d -h -t %1 -P -F '#{pane_id}'; }
swap() { t run-shell 'bash #{q:@pi_layout} #{q:socket_path} #{window_id} swap #{pane_id}'; }
t -f "$PWD/tmux.conf" new-session -ds dev -x 180 -y 48
trap 't kill-server' EXIT
t split-window -dh -l 45%
t set-option -g @pi_layout "$PWD/bin/pi-panes"
t set-option -w @pi_editor %0
t set-option -w @pi_main %1
t set-option -p -t %0 @pi_role editor
t set-option -p -t %1 @pi_role main
t source-file "$PWD/nvim/tmux.conf"
[[ $(t show-options -gv prefix) == C-Space ]]
t list-keys -T root M-a | grep -q 'swap'
t list-keys -T root M-w | grep -q 'select-pane'
first=$(worker)
[[ $(field "$first" pane_left) == $(field %1 pane_left) && $(field "$first" pane_width) == 81 ]]
[[ $(field %0 pane_height) == 47 ]]
second=$(worker)
third=$(worker)
for pane in "$first" "$second" "$third"; do
  [[ $(field "$pane" @pi_role) == worker ]]
  [[ $(t display -p -t "$pane" "$(t show-options -gv pane-border-format)") == *"SUBAGENT $pane"* ]]
  (( $(field "$pane" pane_top) > $(field %1 pane_bottom) ))
  (( $(field "$pane" pane_left) >= $(field %1 pane_left) ))
  (( $(field "$pane" pane_width) >= 26 && $(field "$pane" pane_width) <= 27 ))
done
[[ $(field %0 pane_height) == 47 && $(field %0 pane_width) == 98 ]]
[[ $(field %1 pane_height) == 28 && $(field %1 pane_width) == 81 ]]
t select-pane -t "$second"
swap
[[ $(field "$second" pane_width) == 81 && $(field "$second" @pi_role) == worker ]]
[[ $(field %1 pane_width) == 26 && $(field %1 @pi_role) == main ]]
swap
[[ $(field %1 pane_width) == 81 && $(field "$second" pane_width) == 26 ]]
# Close a promoted worker; synchronously run the close handler as a barrier.
t select-pane -t "$second"
swap
t kill-pane -t "$second"
t run-shell 'bash #{q:@pi_layout} #{q:socket_path} #{window_id} close'
[[ $(field %0 pane_height) == 47 && $(field %1 pane_width) == 81 ]]
for pane in "$first" "$third"; do
  (( $(field "$pane" pane_top) > $(field %1 pane_bottom) ))
  [[ $(field "$pane" pane_width) == 40 ]]
done
t split-window -dh -t %1
[[ -z $(field %5 @pi_role) ]]
echo 'Subagent layout, labels, swaps and ordinary split checks passed.'
