#!/usr/bin/env bash
# dotfiles 部署：幂等 symlink + 备份冲突文件。换机/重装后运行一次即可。
set -euo pipefail
DOTFILES="$(cd "$(dirname "$0")" && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"

link() { # link <repo内真源> <目标路径>
  local src="$1" dst="$2"
  mkdir -p "$(dirname "$dst")"
  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    mv "$dst" "$dst.bak.$TS"
    echo "📦 已备份 $dst -> $dst.bak.$TS"
  fi
  ln -sfn "$src" "$dst"
  echo "✅ $dst -> $src"
}

# ghostty / herdr 配置（文件级 symlink）
link "$DOTFILES/mac/ghostty/config"          "$HOME/.config/ghostty/config"
link "$DOTFILES/mac/herdr/config.toml"       "$HOME/.config/herdr/config.toml"

# 全局 agent 指令 / 规则（Pi 与 Antigravity CLI/IDE 全局生效）
link "$DOTFILES/mac/pi/agent/AGENTS.md"      "$HOME/.pi/agent/AGENTS.md"
link "$DOTFILES/mac/antigravity/AGENTS.md"   "$HOME/.gemini/AGENTS.md"
link "$DOTFILES/mac/antigravity/AGENTS.md"   "$HOME/.gemini/config/AGENTS.md"
link "$DOTFILES/mac/antigravity/agy-rename"  "$HOME/.local/bin/agy-rename"

# zsh + starship（2026-10-16 纳入，shell 侧配置也进仓库，换机可恢复）：
#   ~/.zshrc = 交互式 shell 全部配置（别名、eza 颜色 EZA_COLORS、starship init、herdr 标题钩子）
#   ~/.config/starship.toml = starship 官方 gruvbox-rainbow 预设
link "$DOTFILES/mac/zsh/zshrc"               "$HOME/.zshrc"
link "$DOTFILES/mac/starship/starship.toml"  "$HOME/.config/starship.toml"

# yazi 配置（2026-12-27 纳入）：真源 mac/yazi/，文件级 symlink 到 ~/.config/yazi/。
# plugins/、flavors/、package.toml 由 `ya pkg` 管理，仍留在 ~/.config/yazi/ 本机维护。
# leaf-open.sh 是 Yazi 的 Leaf opener 辅助脚本（Rex 浮动层 / 回退全屏）。
link "$DOTFILES/mac/yazi/yazi.toml"         "$HOME/.config/yazi/yazi.toml"
link "$DOTFILES/mac/yazi/keymap.toml"       "$HOME/.config/yazi/keymap.toml"
link "$DOTFILES/mac/yazi/init.lua"          "$HOME/.config/yazi/init.lua"
link "$DOTFILES/mac/yazi/theme.toml"        "$HOME/.config/yazi/theme.toml"
link "$DOTFILES/mac/yazi/leaf-open.sh"      "$HOME/.config/yazi/leaf-open.sh"
# Leaf 键位：Rex 浮层内 Esc 关闭 Leaf 返回 Yazi（~/.config/leaf/config.toml）。
mkdir -p "$HOME/.config/leaf"
link "$DOTFILES/mac/leaf/config.toml"       "$HOME/.config/leaf/config.toml"
# Unraid SMB 快速挂载：g u 挂载（KeePassXC→expect→mount_smbfs）/ g U 卸载确认。
# 插件目录单独 link，不影响 ya pkg 管理的其余 plugins/。
link "$DOTFILES/mac/yazi/unraid-mount.sh"   "$HOME/.config/yazi/unraid-mount.sh"
link "$DOTFILES/mac/yazi/plugins/unraid-mount.yazi" "$HOME/.config/yazi/plugins/unraid-mount.yazi"

# pi 用户级 extension（2026-10-11 起）：只 link 本仓库里的扩展，不做整目录循环。
# ⚠️ ~/.pi/agent/extensions/herdr-agent-state.ts 是 herdr 官方集成的副本
#    （herdr 自己安装并管理，重装/升级会覆盖）—— 不纳管，也不要被本循环覆盖。
# herdr-watch 保留为 *.retired 历史文件，不参与部署。
# Pi 子任务由 pi-subagents 管理，Herdr 命令用 herdr --skill 现取。
for ext_file in "$DOTFILES"/mac/pi/agent/extensions/*.ts; do
  [ -e "$ext_file" ] || continue
  link "$ext_file" "$HOME/.pi/agent/extensions/$(basename "$ext_file")"
done

link "$DOTFILES/mac/pi/agent/agents/recorder.md" "$HOME/.pi/agent/agents/recorder.md"
# Pi 的可写配置按需用 bun mac/pi/restore.mjs 初始化。Magpie 管理自己的扩展。

# 后端 loop 扩展：目录式扩展，各自单独 link（2026-12-16 由 pi-orchestrator-rex/herdr 改名）。
# 顶层派发使用 pi-subagents 的 forceTopLevelAsync。workflow 异步要求见全局 AGENTS.md。
#   pi-rex     仅在 Rex 环境注册 rex_loop
#   pi-herdr   仅在本机 hc 终端注册 herdr_loop
#   subagent-models  只读显示子代理实际命中模型（responseModel），无注册工具
# 只保留这三条，不把上面的 *.ts 循环扩成子目录递归，也不纳管其它目录。
for orch_ext in pi-rex pi-herdr subagent-models; do
  link "$DOTFILES/mac/pi/agent/extensions/$orch_ext" "$HOME/.pi/agent/extensions/$orch_ext"
done
# 旧名链接若仍在，清掉（改名后不留双注册入口）。
for old_ext in pi-orchestrator-rex pi-orchestrator-herdr; do
  if [ -L "$HOME/.pi/agent/extensions/$old_ext" ]; then
    rm "$HOME/.pi/agent/extensions/$old_ext"
  fi
done
# 旧通用门控链接若仍在，清掉（停用后不留加载入口）。
if [ -L "$HOME/.pi/agent/extensions/pi-orchestrator" ]; then
  rm "$HOME/.pi/agent/extensions/pi-orchestrator"
fi
# 仅清理本仓库部署的旧守卫链接，保留用户自有文件。
old_guard="$HOME/.pi/agent/extensions/subagent-launch-guard.ts"
if [ -L "$old_guard" ] && [ "$(readlink "$old_guard")" = "$DOTFILES/mac/pi/agent/extensions/subagent-launch-guard.ts" ]; then
  rm "$old_guard"
fi

# 全局 skill（mac/skills/ 共享真源）：目录级 symlink 自动循环，新增 skill 零配置
# 目标 1：pi 用户级 ~/.pi/agent/skills/（settings.json 未声明 skills，纯自动扫描）
# 目标 2：agy 用户级 ~/.gemini/antigravity-cli/skills/（Antigravity CLI 官方全局位，symlink 被跟随；
#         agy 2.0/IDE 的位不同 = ~/.gemini/config/skills/，只认绝对路径，需要时另加）
for skill_dir in "$DOTFILES"/mac/skills/*/; do
  [ -d "$skill_dir" ] || continue
  name="$(basename "$skill_dir")"
  # 2026-10-23：只停用部署，保留旧 skill 源码和未提交改动。
  case "$name" in
    herdr-dispatch|herdr-swarm) continue ;;
  esac
  # herdr-app-agy 专供 agy（Pi 侧在全局 AGENTS.md 约定现取，无需静态 skill）
  if [ "$name" != "herdr-app-agy" ]; then
    link "${skill_dir%/}" "$HOME/.pi/agent/skills/$name"
  fi
  # Pi 专属 Loop 技能跳过向 agy 部署
  case "$name" in
    rex-loop|herdr-loop) continue ;;
  esac
  if [ -d "$HOME/.gemini/antigravity-cli" ]; then
    link "${skill_dir%/}" "$HOME/.gemini/antigravity-cli/skills/$name"
  fi
done

# 2026-12-30：rex-loop-agy 已移除，清理旧部署链接
if [ -L "$HOME/.gemini/antigravity-cli/skills/rex-loop-agy" ]; then
  rm "$HOME/.gemini/antigravity-cli/skills/rex-loop-agy"
fi

# Rex 官方基础技能（由 rex skill setup 安装至 ~/.agents/skills/rex）：同步软链供 AGY 发现
if [ -d "$HOME/.agents/skills/rex" ] && [ -d "$HOME/.gemini/antigravity-cli" ]; then
  link "$HOME/.agents/skills/rex" "$HOME/.gemini/antigravity-cli/skills/rex"
fi

# herdr plugins.json：不纳管（插件管理器回写的状态文件，本机自维护）

echo "🎉 dotfiles 部署完成"
