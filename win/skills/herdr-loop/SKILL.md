---
name: herdr-loop
description: 手动按 hc 进程安排 Herdr App 同屏，检查、显示、收起或调整已有终端。
disable-model-invocation: true
---

# Herdr 同屏（Windows）

保留全局后台委派策略。先确定工作进程，再决定是否显示。加载技能、列出进程或查看状态不会启动任务。

<!-- pi-orchestrator:herdr-routing:begin -->
- 日常任务用后台 pi-subagents。用户明确要求同屏或现场接管时才操作 Herdr App。时长、联网和跨机本身不触发分屏。
- herdr_loop 先 context 核对本机终端，再按需 rename、status、dispatch、followup。命名与共享 tab 规则见全局 AGENTS。
- 只跟进本次已确认的 peer。peer 只执行和回报，不再派发。blocked 或结果未知就停止并报告，不用 --force。
- 同屏按需查 /skill:herdr-loop。窗口由 herdr-app 管，终端由 hc 管。只对明确的目标操作。
<!-- pi-orchestrator:herdr-routing:end -->

## 1. 确认进程

先看 `hc --skill` 和 `herdr-app --skill`。用 `hc get` 核对主终端 `$env:HC_TERMINAL_ID`。用 `hc ls --json` 查看进程关系。脚本只列出当前主终端在本机的直接子进程。完整标识为 `地址@创建毫秒@PID`，从 list 复制。进程重启后重新核对名称、任务和新标识。

```powershell
bun "$HOME\.pi\agent\skills\herdr-loop\scripts\herdr-layout.mjs" --help
bun "$HOME\.pi\agent\skills\herdr-loop\scripts\herdr-layout.mjs" list
```

- 普通 `pi-subagents` 任务用原生通知与 run ID。没有 hc 终端的任务不能直接 keep。不要为了显示而重新派发。
- 独立 Pi 主会话可继续委派。受管子代理和带 peer 标记的执行进程只执行与回报。一个工作区只设一个写手。
- 需要新建同机受管 peer 时，先核实任务、权限和可进入的绝对 taskDir。仅在用户要求且工具可用时走 `herdr_loop` 的 context → dispatch。核对返回的地址、进程和产物路径。使用默认模型 `magpie/group/deepseek-flash`，用户指定优先。现有扩展会带 `--keep` 与 `--auto-approve`，先确认用户接受该权限范围，deny 始终有效。Windows 保留 peer-launch.mjs 入口与现有编排器权限限制。

## 2. 显示和修复

`herdr-app ls` 核对 space、tab 和 pane，`herdr-app status` 检查焦点与缩放。GUI 不可达时保留进程，仅报告可确认的 hc 状态。PowerShell 中使用完整命令名。若当前会话缺少 shell 工具，报告限制，不切换执行路径。

将以下参数接在上面的脚本路径后。A、B 均代表刚核对的完整进程标识。

| 操作 | 效果 |
|---|---|
| `check A` | 核对归属与当前 pane。已显示就复用 |
| `show A` | 首个进程放在主终端右侧 |
| `show B A` | 把 B 放在 A 下方。第三个跟在第二个下方 |
| `park A` | 仅用户明确要求收起时使用。进程继续运行，但 core keep 会关闭 |
| `swap A B` | 修复同一 tab 内两个子进程的位置 |
| `resize A up 40` | 将 A 的边界向上移动 40 像素。其余方向见帮助 |

同屏上限一主三从。窗口有 mod、缩放或自定义布局时先核对，无法判断容量就停。目标已在其他 tab 时保留原位。调整前核对 `herdr-app commands` 支持相应动作。调整后检查 ls、status 和实际画面。像素位移不保证精确比例。状态未知时不重试，不关闭进程，不重置全局布局。

## 3. 跟进和跨机

- 原生子代理和 hc 进程分别管理。只向本次已登记、归属一致且空闲的 peer 跟进。运行中、受阻或状态未知时不输入命令。报告和回执按 taskId、attemptId、reportPath 核对，验收实际产物。没有通知时按需查一次状态，不轮询、不重复派发。
- 先用 `hc machine ls` 确认跨机通道。远端地址保留机器前缀，如 `panpc/t7`。在进程所在主机核对 PID 和父子关系，在窗口所在主机管理显示。脚本只接受本机地址。远端文件用 `hc file read --on <machine> <绝对路径>`。无反向通道时以远端产物为准，不承诺自动回报。
- 收尾报告进程、显示位置、验证结果及仍在运行的任务。关闭窗口不等于结束进程。未经授权不停止 App、core 或已有终端。
