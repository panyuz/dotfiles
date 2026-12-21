---
name: herdr-loop
description: Windows 交互主会话先 rename，再 context；dispatch 主模式用 hc 子终端跑 pi 任务，原生 pi-subagents 保留为后台批量直接路径。
disable-model-invocation: true
---

# Herdr 适配层（hc 子终端模式）

`herdr_loop` 固定六个动作：`rename` 启动门、`context` 只读确认、`dispatch` 经 `hc.exe` 启动当前终端的 hc 子终端跑 pi 任务、`status`/`followup`/`stop` 映射 hc 的 `get`/`send`/`interrupt`/`kill` 与 `wait`，并在 hc 不可达或句柄丢失时保留 `unknown`。不再经原生 `pi-subagents` 转调 `dispatch`；原生 0.91 后台 runner 仍是主会话可直接调用的批量路径。禁止同屏、面板、终端标签/布局操作，禁止 Rex。

<!-- pi-orchestrator:herdr-routing:begin -->
- Windows 交互主会话新建、恢复、接管、切换主任务或重载后，第一动作必须是 herdr_loop action=rename（只改当前 Pi 主会话名；非空原名保留，空名用默认名，同名幂等），成功后再 action=context 确认会话名、cwd 与门控状态；任一步失败或未确认即闭锁停报，重新从 rename 开始，不派发。
- rename → context 后 dispatch 主模式为 hc 子终端：herdr_loop action=dispatch 校验 agent/task/taskId/taskDir/cwd/label 后，用固定 hc.exe 启动当前 HC_TERMINAL_ID 的子终端跑 pi 任务（pi --auto-approve --name <hcName>，子会话 rename 保留该名），登记句柄/名称/taskDir/label/startedAt；timeoutMs 可选，传了作为 hc wait 超时，不传不等待。
- status/followup/stop 映射 hc get（状态）、hc send（跟进/注入输入）、hc interrupt（interrupt:true 停当前回合）与 hc kill（默认终止，随后 hc wait 取退出码）；hc 不可达或句柄丢失返回 unknown，不猜、不重试。
- 原生 pi-subagents 0.91 runner 保留为后台批量直接路径：subagent 顶层即启动、action 参数被拒绝；subagent_status/subagent_steer/subagent_resume/subagent_stop/subagent_wait/subagent_reply 是独立工具；批量 subagent_agents，编排 subagent_workflow；显式 async:true，timeoutMs 可选，label 派生会话名；不经 herdr_loop dispatch。
- 子代理和 peer 禁止再派发或调用 subagent/subagent_workflow/subagent_launch/subagent_schedule/subagent_refine/subagent_project/loop 工具（herdr 扩展 tool_call 阻断）；rename→context 前原生 subagent/subagent_workflow/subagent_launch 被 tool_call 启动门拦截（subagent_workflow validate:true 例外），完成后原生派发须显式 async:true；禁止同屏、面板、终端布局和 Rex；少用工具经 tool_search 按需加载。
<!-- pi-orchestrator:herdr-routing:end -->

## 1. 启动协议

1. 调用 `herdr_loop({action:"rename"})`。显式传 `name` 时用合法单行名（建议 emoji + 任务概要，≤60 字符，无控制字符，不以 `-` 开头）。省略 `name` 时保留非空原名（含 dispatch 用 `--name` 预置的子会话名）；空名使用默认名 `🧭 Herdr 主会话`；与当前名相同直接成功（`changed=false`）。`rename` 只改当前 Pi 主会话显示名；子会话由 dispatch 预命名，省略 `name` 时不会落到默认名。
2. `rename` 失败（名称非法、会话 API 不可用、写入报错、改名未确认）立即停止，不调用 `context`/`dispatch`/`status`/`followup`/`stop`。
3. 成功后调用 `herdr_loop({action:"context"})`，核对 `name`、`cwd`、`renamed`、`context_ready`、`ready`。可选传绝对存在的目录 `taskDir`：不存在/不是目录会使 `context` 顶层失败并闭锁整个启动门，后续必须重新 `rename` → `context`。未成功 `context` 前 `dispatch`/`status`/`followup`/`stop` 返回 `context-required`。
4. 新会话、`/reload`、分支切换或真实用户新任务后重新从 `rename` 开始；完成通知等 `custom` 消息与工具续轮不重置。状态不明时先用 `status`（hc get）核对，不猜状态。

## 2. dispatch 主路径（hc 子终端）

- `herdr_loop({action:"dispatch", agent, task, taskId, taskDir?, cwd, label, timeoutMs?})` 经固定 `hc.exe`（`execFile`、参数数组、无 shell）运行 `hc run --bg --json --name <hcName> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <hcName> <task>`，在当前主会话所属 hc 终端（`HC_TERMINAL_ID`）下启动子终端跑 pi 任务。
- `pi` 的追加参数：`--auto-approve` 只回答权限 `ask`，`deny` 仍拒绝，避免子终端权限确认阻塞；`--name <hcName>` 让子会话启动即已命名，名字与 hc 终端名一致（同一个由 `taskId` 派生的合法名）。子会话的 `rename` 门省略 `name` 时保留非空原名，因此继承这个预置名，不落回默认名 `🧭 Herdr 主会话`；显式 `name` 仍可覆盖。
- 成功后登记 `handle`（hc 地址 `tN`，同时作为 `runId` 返回）/`name`（由 `taskId` 派生的合法 hc 技术名）/`childSessionName`（与 hc 终端名一致）/`taskDir`/`label`/`startedAt`（并保留 `taskId`/`cwd`/`agent` 记录）。同一名称已登记时不重复创建。
- `timeoutMs` 可选：省略时 dispatch 启动后立即返回，不等待；传入时转换为 `hc wait <handle> --json --timeout <秒>` 等待退出码，返回值放 `wait_result`（含 `exit_code`/`reason`）。不把 check-in 超时当失败。
- hc 不可达、输出不是 JSON、缺少地址或 `name`/`parent` 与当前终端不符时保留 `unknown` 语义：`dispatch` 返回 `unknown`（或后续 `duplicate-refused`），不猜、不重试，先用 `status` 对账；已创建但归属不明时需人工核对 `hc ls`。
- 不再经原生 `pi-subagents` 转调 `dispatch`。同样，主代理需要原生子代理时直接调用 `pi-subagents` 0.91 工具，不经 `herdr_loop`。

## 3. 原生 pi-subagents（后台批量直接路径）

- 0.91 管理语法：`subagent` 顶层即启动、`action` 参数被拒绝；`subagent_status`/`subagent_steer`/`subagent_resume`/`subagent_stop`/`subagent_wait`/`subagent_reply` 是独立工具；批量用 `subagent_agents`，编排用 `subagent_workflow`（纯校验 `validate:true`）；子会话名由 `label` 派生，无 `sessionName` 参数；不传 `machine`。
- 主会话直调原生后台 runner 时显式传 `async:true`；`timeoutMs` 可选（不传即默认无时间限制，传了就透传正整数毫秒）。并行 `tasks[]` 各项写 `agent`、`task`、`cwd`、`label`，`async`（与可选 `timeoutMs`）放顶层。
- `stop` 默认终止（不可 resume）；`interrupt:true` 才是暂停。`contact_supervisor` 只在子会话内提问；父会话用 `subagent_reply` 回答。少用工具经 `tool_search` 按需加载。
- 少用工具经 `tool_search` 按需加载；全局 `settings.json` 的 `defaultTools` 已含 `codemode`，工具是否可见以实际注册为准。原生派发被 herdr 扩展的 `tool_call` 启动门约束：`rename`→`context` 未完成前拦截 `subagent`/`subagent_workflow`（`validate:true` 除外）/`subagent_launch`；完成后 `subagent`/`subagent_workflow` 需显式 `async:true` 并拒绝前台开关。
- 子代理名由 `label` 派生；`taskId`/`taskDir` 只留在协调层记录，需要产物路径时写进任务正文。完成靠通知，同一工作区只设一个写手。

## 4. 兼容动作（hc 映射）

| 动作 | hc 映射 |
| --- | --- |
| `dispatch` | `hc.exe run --bg --json --name <name> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <name> <task>`；子会话名与 hc 名一致，子会话 rename 保留该预置名；登记 `handle`/`name`/`childSessionName`/`taskDir`/`label`/`startedAt`；`timeoutMs` 可选作为 `hc wait` 超时 |
| `status` | `hc get <runId> --json`；返回 `handle`/`name`/`state`/`terminal_status`/`turn`/`exit_code`/`reason` 等；省略 `runId` 时列出已登记终端；hc 不可达或句柄丢失返回 `unknown` |
| `followup` | `hc send --json <runId> <text>`；传 `timeoutMs` 时加 `--wait --timeout <秒>`；失败时不可达/句柄丢失为 `unknown`，其余为 `hc-error` |
| `stop` | `interrupt:true` 用 `hc interrupt --json <runId>`；默认用 `hc kill --json <runId>` 后 `hc wait --json <runId>` 取退出码（可带 `timeoutMs` 转换的 `--timeout`） |

`status`/`followup`/`stop` 不要求目标已经登记（`runId` 可直接给 hc 句柄或名称）；`unknown` 不靠猜或重试消除，需对账（`status`）或人工核对 `hc ls`。

## 5. 边界与验证

- Windows 宿主固定为 npm Pi + Node runner；不切换 standalone。
- 唯一允许的子进程调用是固定路径 `hc.exe` 的 `execFile` 参数数组；不写任意 shell/命令，不操作终端标签/布局，不使用 Rex，不绕过 herdr 启动门或权限门。
- 子代理与 peer 只执行与回报：禁止再派发、禁止调用 loop 工具、禁止使用少用派发类工具（herdr 扩展的 `tool_call` 在子代理/peer/桥进程阻断）；与 `rename` 启动门、`context` 门和身份边界一致。
- 离线测试不启动真实 hc 子终端：`node --test win/pi/tests/pi-orchestrator-herdr/herdr.win.test.mjs`。
