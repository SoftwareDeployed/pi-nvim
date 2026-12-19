local actions = {
  { 'e', 'Explain selection', 'Explain this code and its role in the project.' },
  { 'f', 'Fix issues', 'Find and fix issues in this selection. Explain the changes.' },
  { 'r', 'Refactor', 'Refactor this selection for clarity without changing its behavior.' },
  { 't', 'Generate tests', 'Write tests for this code using the project’s test conventions.' },
  { 'd', 'Generate documentation', 'Document this code following the project’s conventions.' },
  { 'w', 'Interactive walkthrough', 'Start an interactive IDE walkthrough of this code and the relevant call path.' },
  { 'o', 'Optimize performance', 'Identify performance bottlenecks in this code and suggest improvements.' },
  { 'c', 'Custom prompt' },
}

local function tmux(args, input)
  local result = vim.system(vim.list_extend({ 'tmux' }, args), { stdin = input }):wait(3000)
  if result.code ~= 0 then error(vim.trim(result.stderr or '') .. ' (tmux failed)', 0) end
  return result.stdout
end

local function stage(prompt)
  local source = vim.env.TMUX_PANE
  if not source then error('Open the pi-nvim tmux workspace first.', 0) end
  -- The main process keeps its ID even when a worker takes its position.
  local main = vim.trim(tmux({ 'show-options', '-wqv', '-t', source, '@pi_main' }))
  local panes = tmux({ 'list-panes', '-t', source, '-F', '#{pane_id} #{pane_current_command} #{pane_in_mode}' })
  local target
  for line in panes:gmatch('[^\n]+') do
    local id, mode = line:match('^(%%%d+) pi (%d+)$')
    if id and id ~= source and (main == '' or id == main) then
      if target then error('Multiple Pi panes in this window. Keep only one to send a selection.', 0) end
      if mode ~= '0' then error('Exit tmux copy mode in Pi first.', 0) end
      target = id
    end
  end
  if not target then error('No running Pi pane in this tmux window.', 0) end

  -- Keep code out of shell commands and the default paste buffer. Never press Enter.
  local name = 'pi-actions-' .. vim.fn.getpid()
  local text = prompt:gsub('[%z\1-\8\11-\31\127]', '?')
  tmux({ 'load-buffer', '-b', name, '-' }, text)
  local ok, err = pcall(tmux, { 'paste-buffer', '-dpr', '-b', name, '-t', target })
  if not ok then
    pcall(tmux, { 'delete-buffer', '-b', name })
    error(err, 0)
  end
  tmux({ 'select-pane', '-t', target })
end

local function menu()
  local anchor, cursor = vim.fn.getpos('v'), vim.fn.getpos('.')
  local lines = vim.fn.getregion(anchor, cursor, {
    type = vim.fn.mode(), exclusive = vim.o.selection == 'exclusive',
  })
  local path = vim.api.nvim_buf_get_name(0)
  local context = ('%s (lines %d–%d):\n%s'):format(path ~= '' and path or '[unsaved buffer]',
    math.min(anchor[2], cursor[2]), math.max(anchor[2], cursor[2]), table.concat(lines, '\n'))
  vim.cmd.normal({ args = { vim.keycode('<Esc>') }, bang = true })

  local buf = vim.api.nvim_create_buf(false, true)
  local labels = {}
  for i, action in ipairs(actions) do labels[i] = '  ' .. action[1] .. '   ' .. action[2] end
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, labels)
  vim.bo[buf].modifiable = false
  vim.bo[buf].bufhidden = 'wipe'
  local width, height = math.min(34, vim.o.columns - 4), math.min(#actions, vim.o.lines - 4)
  local win = vim.api.nvim_open_win(buf, true, {
    relative = 'editor', width = width, height = height, border = 'rounded',
    row = math.floor((vim.o.lines - height) / 2) - 1, col = math.floor((vim.o.columns - width) / 2) - 1,
    title = ' Pi Actions ', footer = ' Enter select · Esc cancel ', style = 'minimal',
  })
  vim.wo[win].cursorline = true
  vim.wo[win].wrap = false
  local function close()
    if vim.api.nvim_win_is_valid(win) then vim.api.nvim_win_close(win, true) end
  end
  vim.api.nvim_create_autocmd('WinLeave', { buffer = buf, once = true, callback = vim.schedule_wrap(close) })
  local function send(instruction)
    if not instruction or vim.trim(instruction) == '' then return end
    local ok, err = pcall(stage, instruction .. '\n\n' .. context)
    if not ok then vim.notify('Pi Actions: ' .. tostring(err), vim.log.levels.ERROR) end
  end
  local function choose(action)
    close()
    if action[3] then send(action[3]) else vim.ui.input({ prompt = 'Ask Pi: ' }, send) end
  end
  local function map(key, fn) vim.keymap.set('n', key, fn, { buffer = buf, nowait = true, silent = true }) end
  for _, action in ipairs(actions) do map(action[1], function() choose(action) end) end
  map('<CR>', function() choose(actions[vim.fn.line('.')]) end)
  map('<Esc>', close)
  map('q', close)
end

vim.keymap.set('x', '<leader>a', menu, { desc = 'Pi actions for selection' })
