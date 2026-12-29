-- Unraid SMB 快速挂载/卸载插件（Yazi 26.x functional plugin，默认 async 上下文）。
-- g u = 挂载，g U = 确认卸载（只做普通 umount，忙时失败并提示离开后重试，绝不强卸）。
-- 配置口径与同目录的 unraid-mount.sh 一致：都读 UNRAID_SMB_HOST /
-- UNRAID_SMB_USER / UNRAID_SMB_SHARE（缺省同为内置值），挂载点为
-- ~/Volumes/unraid-<share>；脚本路径读 UNRAID_MOUNT_SCRIPT，缺省为
-- <YAZI_CONFIG_HOME 或 ~/.config/yazi>/unraid-mount.sh。
-- “已挂载”须同时核对来源 //user@host/share 与类型 smbfs，只按挂载点匹配
-- 一律视为异源占用：不进入、不卸载。

local function env_or(name, fallback)
	local v = os.getenv(name)
	if v == nil or v == "" then
		return fallback
	end
	return v
end

local function config()
	local share = env_or("UNRAID_SMB_SHARE", "photodoc")
	local user = env_or("UNRAID_SMB_USER", "panyuz")
	local host = env_or("UNRAID_SMB_HOST", "192.168.50.124")
	local mp = (os.getenv("HOME") or "") .. "/Volumes/unraid-" .. share
	return { share = share, user = user, host = host, mp = mp, src = "//" .. user .. "@" .. host .. "/" .. share }
end

local function script_path()
	local override = os.getenv("UNRAID_MOUNT_SCRIPT")
	if override ~= nil and override ~= "" then
		return override
	end
	local base = env_or("YAZI_CONFIG_HOME", (os.getenv("HOME") or "") .. "/.config/yazi")
	return base .. "/unraid-mount.sh"
end

-- 返回 "ours"（来源+类型都对）/ "other"（挂载点被其他来源或类型占用）/ "none"
local function mount_state(cfg)
	local output = Command("mount"):output()
	local lines = (output and output.stdout) or ""
	if lines:find(cfg.src .. " on " .. cfg.mp .. " (smbfs", 1, true) ~= nil then
		return "ours"
	end
	if lines:find(" on " .. cfg.mp .. " (", 1, true) ~= nil then
		return "other"
	end
	return "none"
end

local function notify(level, content)
	ya.notify({ title = "Unraid SMB", content = content, timeout = 6, level = level })
end

local function trim(s)
	return (s or ""):gsub("^%s+", ""):gsub("%s+$", "")
end

local function first_line(s)
	for raw in (s or ""):gmatch("[^\n]+") do
		local line = trim(raw)
		if line ~= "" then
			return line
		end
	end
	return ""
end

local function status_code(output)
	if output and type(output.status) == "table" then
		return output.status.code
	end
	return nil
end

local function do_mounted(mp)
	notify("info", "已挂载，正在进入：" .. mp)
	ya.emit("cd", { mp })
end

return {
	entry = function(_, job)
		local mode = job.args[1] or "mount"
		local cfg = config()
		local mp = cfg.mp

		if mode == "unmount" then
			local state = mount_state(cfg)
			if state == "none" then
				notify("warn", "Unraid SMB 未挂载：" .. mp)
				return
			end
			if state == "other" then
				notify("error", "挂载点被其他来源占用，拒绝卸载（期望 " .. cfg.src .. "）：" .. mp)
				return
			end
			local answer = ya.confirm({
				pos = { "center", w = 46, h = 8 },
				title = "卸载 Unraid SMB",
				body = "卸载 " .. mp .. "？\n只执行普通卸载、不会强制卸载；若 Yazi 当前目录或打开的文件在挂载内会失败，请先离开该目录。",
			})
			if not answer then
				return
			end
			local output = Command("umount"):arg(mp):output()
			if mount_state(cfg) ~= "none" then
				local reason = first_line(output and output.stderr)
				if reason == "" then
					reason = first_line(output and output.stdout)
				end
				if reason == "" then
					local code = status_code(output)
					if code ~= nil then
						reason = "umount exit " .. tostring(code)
					end
				end
				notify(
					"error",
					"卸载失败，挂载仍在（不会强制卸载）；请先离开挂载内目录、关闭占用文件后重试 g U："
						.. mp
						.. (reason ~= "" and ("\n（" .. reason .. "）") or "")
				)
			else
				notify("info", "已卸载 Unraid SMB：" .. mp)
			end
			return
		end

		-- mount（默认）
		local state = mount_state(cfg)
		if state == "ours" then
			do_mounted(mp)
			return
		end
		if state == "other" then
			notify("error", "挂载点被其他来源占用，拒绝进入或卸载（期望 " .. cfg.src .. "）：" .. mp)
			return
		end

		notify("info", "正在挂载 Unraid SMB（" .. cfg.share .. "）…")
		local output, err = Command(script_path()):arg("mount"):output()
		if not output then
			notify("error", "启动挂载脚本失败：" .. tostring(err and err.message or err or "未知错误"))
			return
		end

		local after = mount_state(cfg)
		if after == "ours" then
			do_mounted(mp)
			return
		end
		if after == "other" then
			notify("error", "挂载点被其他来源占用，拒绝进入（期望 " .. cfg.src .. "）：" .. mp)
			return
		end

		local msg = trim(output.stdout)
		if msg == "" then
			msg = first_line(output.stderr)
		end
		if msg == "" then
			local code = status_code(output)
			msg = "挂载失败：请确认网络可达、KeePassXC 条目可用（exit " .. tostring(code or "未知") .. "）"
		end
		notify("error", msg)
	end,
}
