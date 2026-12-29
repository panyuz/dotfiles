#!/bin/sh
# Yazi 入口（g u）：用 macOS 原生 mount_smbfs 把 Unraid SMB share 挂到
# ~/Volumes/unraid-<share>，无需 Finder、无需 macFUSE。
# 配置与 plugins/unraid-mount.yazi/main.lua 同口径：都读 UNRAID_SMB_HOST /
# UNRAID_SMB_USER / UNRAID_SMB_SHARE（缺省同为内置值），挂载点同为
# ~/Volumes/unraid-<share>。
# 密码：只从 KeePassXC 读（与 comtools unraid-smb 相同的 kdbx/key/条目），经 expect
# 的 pty 喂给 mount_smbfs 的 Password 提示。密码不进 argv、不写文件、不进日志：
# 只以环境变量临时交给 expect 进程本身，expect 在 spawn 前即从 env 删除该变量，
# 故 mount_smbfs 子进程不继承密码；挂载结束后立即 unset。
# 已挂载时直接报告成功（exit 0）；“已挂载”须核对来源 //user@host/share 与类型 smbfs，
# 挂载点被其他来源占用则拒绝操作（exit 4）。网络/认证失败只输出不含密码的简短原因。
set -u

mode="${1:-mount}"
if [ "$mode" != "mount" ]; then
  echo "用法: unraid-mount.sh [mount]" >&2
  exit 2
fi

HOST="${UNRAID_SMB_HOST:-192.168.50.124}"
SMB_USER="${UNRAID_SMB_USER:-panyuz}"
SHARE="${UNRAID_SMB_SHARE:-photodoc}"
ENTRY="${UNRAID_SMB_ENTRY:-unraid smb}"
PA="$HOME/Library/CloudStorage/OneDrive-个人/100Archive/100dataapp/pass/apienv"
KDBX="${UNRAID_SMB_KDBX:-$PA/envapi.kdbx}"
KDBX_KEY="${UNRAID_SMB_KDBX_KEY:-$PA/envapi.key}"
KEEPASSXC_CLI="${UNRAID_SMB_KEEPASSXC_CLI:-/Applications/KeePassXC.app/Contents/MacOS/keepassxc-cli}"
MP="$HOME/Volumes/unraid-$SHARE"
SRC="//${SMB_USER}@${HOST}/${SHARE}"

# 只认「来源 //user@host/share + 同一挂载点 + smbfs 类型」三者齐备的挂载；
# 挂载点被其他来源/类型占用时 occupied_other 为真，拒绝误进/误卸。
already() {
  mount 2>/dev/null | grep -Fq "$SRC on $MP (smbfs"
}
occupied_other() {
  mount 2>/dev/null | grep -Fq " on $MP (" && ! already
}

if already; then
  echo "Unraid SMB 已挂载：$MP"
  exit 0
fi
if occupied_other; then
  echo "挂载点已被其他来源占用，拒绝操作：$MP（期望来源 ${SRC}）"
  exit 4
fi

if ! mkdir -p "$MP"; then
  echo "创建挂载点失败：$MP"
  exit 5
fi
if [ ! -x "$KEEPASSXC_CLI" ]; then
  echo "找不到 keepassxc-cli：$KEEPASSXC_CLI"
  exit 3
fi
if [ ! -f "$KDBX" ] || [ ! -f "$KDBX_KEY" ]; then
  echo "KeePassXC 库或密钥文件不存在"
  exit 3
fi
if ! command -v expect >/dev/null 2>&1; then
  echo "找不到 expect（/usr/bin/expect），无法安全喂入密码"
  exit 3
fi

PW="$("$KEEPASSXC_CLI" show --no-password --key-file "$KDBX_KEY" -q -a Password "$KDBX" "$ENTRY" 2>/dev/null)"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "读取 KeePassXC 条目失败（exit ${rc}）：条目「${ENTRY}」"
  exit 3
fi
if [ -z "$PW" ]; then
  echo "KeePassXC 条目「${ENTRY}」的 Password 为空"
  exit 3
fi

# URL 只含用户名/主机/share，不含密码；密码只经 env 临时交给 expect 一个进程
# （命令前缀赋值，不 export 到本脚本其余子进程），且 expect 会在 spawn 前
# unset env(UNRAID_MOUNT_PW)，mount_smbfs 不继承密码。超时杀被 spawn 的进程
# （exp_pid，不是 expect 自身的 pid），避免挂载子进程成孤儿继续占用 pty。
OUT="$(UNRAID_SMB_URL="$SRC" UNRAID_SMB_MP="$MP" UNRAID_MOUNT_PW="$PW" expect -c '
  log_user 0
  set pw $env(UNRAID_MOUNT_PW)
  unset env(UNRAID_MOUNT_PW)
  set timeout 30
  spawn mount_smbfs $env(UNRAID_SMB_URL) $env(UNRAID_SMB_MP)
  expect {
    -re {[Pp]assword} { send -- "$pw\r"; exp_continue }
    eof { }
    timeout { puts "MOUNT_TIMEOUT"; catch {exec kill -9 $exp_pid} }
  }
  set pw ""
' 2>&1)"
erc=$?

# 脱敏检查必须在 unset 之前做：若输出意外含密码正文，失败时整段不回显。
leaked=0
case "$OUT" in
  *"$PW"*) leaked=1 ;;
esac

unset PW

if already; then
  echo "Unraid SMB 已挂载：$MP"
  exit 0
fi
if occupied_other; then
  echo "挂载点已被其他来源占用，拒绝操作：$MP（期望来源 ${SRC}）"
  exit 4
fi

# 失败：只回显简短原因；输出含密码正文（leaked=1）时只报通用原因。
case "$OUT" in
  *MOUNT_TIMEOUT*)
    echo "挂载超时（30s）：网络不可达或服务器无响应（${HOST}）"
    ;;
  *)
    first=""
    if [ "$leaked" -eq 0 ]; then
      first="$(printf '%s' "$OUT" | tr -d '\r' | sed '/^$/d' | head -n 1)"
    fi
    if [ -n "$first" ]; then
      echo "挂载失败：$first"
    else
      echo "挂载失败（exit ${erc}）：请确认网络可达、Share 存在、KeePassXC 条目密码正确"
    fi
    ;;
esac
exit 6
