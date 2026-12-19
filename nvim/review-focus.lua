-- Pi IDE creates a new tab per review and focuses it. Keep its normal behavior
-- for the first review, but never steal focus from another review in progress.
local diff = require('pi-ide.diff')
if diff.pi_nvim_keep_focus then return end
local open = diff.open
function diff.open(params, ...)
  if not (vim.wo.diff and vim.b.pi_ide_file_path) then return open(params, ...) end
  local win = vim.api.nvim_get_current_win()
  local buf = vim.api.nvim_get_current_buf()
  local view = vim.fn.winsaveview()
  local ok, result = pcall(open, params, ...)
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
