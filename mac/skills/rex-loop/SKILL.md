---
name: rex-loop
description: 手动安排 Rex 同屏代理，主窗格在左，右侧最多三个独立终端。
disable-model-invocation: true
---

# Rex 同屏

速查命令为 `bun ~/.pi/agent/skills/rex-loop/scripts/rex-layout.mjs --help`。只处理本次请求的同屏操作。日常委派、执行和验收遵循全局及项目 AGENTS.md。加载技能本身不启动任务，不改布局。

1. 用 `rex_loop({action:"context"})` 核对主 pane。坐标不明或当前为子代理时停止布局操作。保留用户命名和现有工作区。
2. 用户要独立终端时，按 [独立窗格](operations.md#独立窗格) 核对布局。每个 tab 最多四个 pane，左侧主窗格，右侧至多三个独立终端。仅当用户明确要求并排空终端时才创建。Pi 或 agy 由用户在终端中启动。独立 Pi 主会话可按全局规则委派读写。
3. 用户要求由主代理管理的可见任务时，按 [原生可见代理](operations.md#21-原生可见代理) 使用 pi-subagents。同屏准入默认关闭：先 `rex_loop({action:"enable"})` 开启本 tab（回报“同屏已启用”后才能带 `machine: "local"` 派发），不用时 `disable` 关闭。只在用户要求并排时调用原生 layout。分屏显示的受管子代理仍遵守禁止再派发的规则。
4. 只报告实际新增或保留的窗格及异常。失败后保留现场，不自动重试、不变更后端、不关闭用户终端。退出同屏管理不终止独立进程。

不把终端当作代理消息通道。不得通过发送按键、命令或脚本另建派发路径。手动运行的 CLI 没有原生 run ID。
