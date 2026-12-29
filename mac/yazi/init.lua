-- ── 插件 ──────────────────────────────────
-- 给管理器加完整边框，视觉更清晰
require("full-border"):setup()

-- ── 自定义 linemode: 同时显示大小和修改时间 ────
function Linemode:size_and_mtime()
	local time = math.floor(self._file.cha.mtime or 0)
	if time == 0 then
		time = ""
	elseif os.date("%Y", time) == os.date("%Y") then
		time = os.date("%b %d %H:%M", time)
	else
		time = os.date("%b %d  %Y", time)
	end

	local size = self._file:size()
	return string.format("%s %s", size and ya.readable_size(size) or "-", time)
end