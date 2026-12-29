#!/bin/sh
# Yazi opener：用 Leaf 打开单个文件。
# 在 Rex 中：创建浮动层，shell flavor 的 command 以 argv 数组传入路径，
#   路径不拼 shell 字符串，空格/引号/$ 等字符均安全。Leaf 按 q 或 Esc 退出后
#   浮动窗格按 Rex 默认 exit.on_completion 关闭，焦点返回 Yazi 窗格。
#   Esc 键位见 mac/leaf/config.toml（reader 清状态后退出、sheet/db 直接退出；
#   只影响 Leaf 进程内，不改 Yazi 自身 Esc）。
# 不在 Rex（无 REX_BLOCK 或 rex/jq 不可用/调用失败）：当前窗格全屏打开。
set -u

file="${1:-}"
if [ -z "$file" ]; then
  echo "leaf-open.sh: missing file argument" >&2
  exit 2
fi

leaf_bin="$(command -v leaf || true)"
if [ -z "$leaf_bin" ]; then
  leaf_bin="$HOME/.local/bin/leaf"
fi

if [ -n "${REX_BLOCK:-}" ] && command -v rex >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
  session_id="$(rex whoami --json 2>/dev/null | jq -r '.session_id // empty')"
  if [ -z "$session_id" ]; then
    session_id="$REX_BLOCK"
  fi
  # bounds: [x, y, w, h]，均为窗口宽高的比例；focus=true 让浮层接管焦点。
  if jq -n --arg leaf "$leaf_bin" --arg file "$file" '
    {
      bounds: [0.05, 0.05, 0.9, 0.9],
      focus: true,
      layout: {
        block: {
          flavor: "com.superlogical.terminal.shell",
          label: "Leaf",
          options: { shell: "none", command: [$leaf, "open", $file] }
        }
      }
    }' | rex api call -s "$session_id" session.new_layer - >/dev/null 2>&1; then
    exit 0
  fi
fi

exec "$leaf_bin" open "$file"
