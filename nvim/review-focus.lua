-- Pi IDE creates a new tab per review and focuses it. Keep its normal behavior
-- for the first review, but never steal focus from another review in progress.
local diff = require('pi-ide.diff')
if diff.pi_nvim_keep_focus then return end
-- Use the proposed path, not the editor cwd. New files can be several
-- directories below an existing worktree. Keep Git off the UI thread.
local function label_review(path)
  if not path or vim.b.pi_ide_file_path ~= path then return end
  local dir = vim.fs.dirname(path)
  while dir and not vim.uv.fs_stat(dir) do
    local parent = vim.fs.dirname(dir)
    if parent == dir then return end
    dir = parent
  end
  if not dir or vim.fn.executable('git') == 0 then return end
  local tab = vim.api.nvim_get_current_tabpage()
  vim.system({ 'git', '-C', dir, 'rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD' },
    { text = true, timeout = 2000 }, vim.schedule_wrap(function(result)
      if not vim.api.nvim_tabpage_is_valid(tab) then return end
      local root, branch = (result.stdout or ''):match('^([^\n]+)\n([^\n]+)\n')
      if not root then return end
      local label = vim.fs.basename(root) .. ' · ' .. (branch == 'HEAD' and 'detached' or branch)
      -- winbar interprets percent escapes. Paths and branch names are data.
      local bar = vim.fn.strtrans(label .. ' · ' .. vim.fs.basename(path)):gsub('%%', '%%%%')
      for _, win in ipairs(vim.api.nvim_tabpage_list_wins(tab)) do
        local buf = vim.api.nvim_win_get_buf(win)
        if vim.b[buf].pi_ide_file_path == path then vim.wo[win].winbar = bar end
      end
    end))
end

local open = diff.open
local function open_review(params, ...)
  local result = open(params, ...)
  -- Missing Git metadata must never invalidate an opened proposal.
  pcall(label_review, params.new_file_path)
  return result
end

function diff.open(params, ...)
  if not (vim.wo.diff and vim.b.pi_ide_file_path) then return open_review(params, ...) end
  local win = vim.api.nvim_get_current_win()
  local buf = vim.api.nvim_get_current_buf()
  local view = vim.fn.winsaveview()
  local ok, result = pcall(open_review, params, ...)
  if vim.api.nvim_win_is_valid(win) and vim.api.nvim_win_get_buf(win) == buf then
    vim.api.nvim_set_current_win(win)
    vim.fn.winrestview(view)
    if ok then
      local file = vim.fn.fnamemodify(params.new_file_path, ':t')
      vim.api.nvim_echo({ { 'New review: ' .. file .. ' · gt to switch', 'MoreMsg' } }, false, {})
    end
  end
  if not ok then error(result, 0) end
  return result
end
diff.pi_nvim_keep_focus = true
