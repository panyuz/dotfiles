---
name: rex-loop
description: 手动运行 Rex 长期任务。入口、准备与 Rex 专用操作在本文件；工作项路由、派发边界、启动核对、回报与通知、验收与恢复以 rex-main-loop.md 为准。
disable-model-invocation: true
---

# Rex 长期任务

本技能专用于 **Rex 环境下的 Pi 长期任务**（强依赖固定分屏同屏核对或人工随时插话）；跨主机、大批量后台或需崩溃自恢复的长任务，在 Herdr 环境请改用 `herdr-loop`。

仅在用户显式调用时使用。用户可提供任务书或已有任务目录。只要求状态或暂停时，只执行对应动作。未给目标时先整理任务，不启动代理。

流程权威是 [Rex 主循环](rex-main-loop.md)：路由、边界、启动核对、回报通知、安全等待、验收、恢复与完成判定都在那里。需要字段示例时只读 [任务记录示例](references/task-state.md) 的字段，忽略写入角色与文件名。需要回执细节时读 [Rex 文件回执](references/rex-reports.md)。命令参数、修复模式与退出码按需查 [Rex 操作细节](operations.md)。`references` 是指向共享目录的软链，默认不改；用户明确要求时才改。

本技能只用于 `rex-loop` 调用，不改变 `herdr-loop` 或其它技能。遵守上级指令与项目硬规则；用户明确指示优先。

## 1. 准备

1. 开始或恢复前，在执行主机运行 `date '+%Y-%m-%d %H:%M:%S %Z'` 确定当前日期与时区（细节见 [Rex 主循环](rex-main-loop.md) 第 1 节）。
2. 确定“emoji + 任务概要”。读当前 `rex` skill，并按其指令执行 `rex __internal skill`。运行 `rex-context.mjs` 核对主代理完整坐标与 tab 布局（见 [操作细节](operations.md) 第 1 节）；脚本退出码 4 表示服务不可达，停止依赖坐标的操作且不得记为资源消失。把主代理专属 tab 和 Pi 会话改成该名称（优先 `rename_current_session`，不可用时请用户 `/name <名称>`）；共享 tab 保留整体任务名；Rex session 名称不动，除非用户要求。
3. 先派轻量 `recorder` 后台代理（`magpie/auto/deepseek-flash:low`，不可用时退回 `worker`）建立并维护 `TODO.md` 活页（≤ 150 行，流水追加 `logs/events.md`）。`recorder` 不继承项目上下文，调用时须给出 `TODO.md` 绝对路径与确切变更事实；只读调研或独立目录执行可并行派发。
4. 记下主代理 block ID 作为回报地址。主动通知是首选通道，文件回执是备用。远程任务先验证远程通道。

## 2. Rex 专用操作

### 2.1 同屏 peer 派发

用于长耗时、需同屏核对或随时人工插话的工作。默认每个 tab 最多 4 个 pane，主代理在左，子代理在右。本技能内所有可见代理统一经 `rex-dispatch.mjs` 登记管理，不另开未登记的 `pi-subagents` 本地 tab（`options: { machine: "local" }`）。

- 派发统一调 `rex-dispatch.mjs`，只登记本任务已确认的 pane 与工作 tab，不按标签认领，也不手工推算比例、顺序或锚点。满 4 pane 时由主代理决定复用空闲 pane、在已登记且有空位的工作 tab 追加，还是新建 `🐙sub` 工作 tab；代理仍向原主代理 block 回报。
- 传 `--receipt` 时同时显式传 `--task-id` 与 `--report`，使注入的 `rex-report.mjs` 命令与任务目录报告路径一致；可加 `--verify` 一次完成启动预览。
- 用户明确指定自定义布局（例如 2x2）时加 `--repair=none` 并在 `TODO.md` 登记布局与 `--ratios`，不每次重商。
- 脚本拒绝（含 `layout-mismatch`）时不创建，创建已发出而结果不明时保留已返回坐标核对并报告，禁止重试、手改布局或自动关闭 pane。修复模式（`auto`/`ratio`/`shape`/`none`）、`layout-mismatch` 三条出路与退出码见 [操作细节](operations.md) 第 3 节。

同一 tab 内多个 pane 只是并排终端，不是进程树，报告按 pane 和 tab 描述。独立目标且持续多轮的新主题可另建主任务 tab 与 Pi 会话并独立建档；共享工作区时先协调写入权。

### 2.2 pi-subagents 后台

调研（`scout`）、`TODO.md` 维护（`recorder`）、文档写作与约 3 分钟内短平快确定性执行（`worker`）统一走 `pi-subagents` 后台，不为它们建 pane。三者默认 `magpie/auto/deepseek-flash:low`，复杂推理才显式升 `:high`；路由规则见 [Rex 主循环](rex-main-loop.md) 第 2 节，调用语法见 [操作细节](operations.md) 第 2 节。

## 3. 复用与命名

优先复用空闲 Rex peer 或可恢复的后台 run。复用前先核对状态与输入框，再改名，再发新任务。

- 代理工作 tab、pane 标签与 Pi 会话名统一以 `🐙sub` 开头，后接职责；共享 tab 保留主任务名；用户指定名称优先。一个 pane 同一时间只跑一个任务，职责变化时先发 `/name <新名称>`。
- 后台 run 的 `status`/`interrupt`/`stop`/`resume`/`steer` 语法见 [操作细节](operations.md) 第 4.1 节；空闲 Rex peer pane 的抓屏核对、改名与派发命令序列见第 4.2 节。每次 `resume` 后把最新返回的 run ID 登记到 `TODO.md`。
- 仅在原资源不可恢复或上下文会污染结论时新派，并在 `TODO.md` 记录原因与新旧 ID。

## 4. 退出与暂停

完成判定、检查点、异常状态、验收与安全边界见 [Rex 主循环](rex-main-loop.md) 第 5 至 7 节。用户取消时终止循环并记录原因；暂停或改范围时按第 6 节处理。
