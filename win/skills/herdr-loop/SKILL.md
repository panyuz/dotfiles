---
name: herdr-loop
description: Windows 主会话默认派发原生 pi-subagents（scout 检索 / worker 干活 / recorder 记录）；改名走 hc label 脚本；仅用户明确要求 Herdr 可见子终端时用 herdr_loop dispatch，status/followup/stop 跟进。
disable-model-invocation: true
---

# Herdr 适配层（hc 子终端模式）

`herdr_loop` 固定四个动作：`dispatch` 经 `hc.exe` 启动当前终端的 hc 子终端跑 pi 任务、`status`/`followup`/`stop` 映射 hc 的 `get`/`send`/`interrupt`/`kill` 与 `wait`，并在 hc 不可达或句柄丢失时保留 `unknown`。会话改名不是工具动作：主会话直接执行一行脚本 `hc label $env:HC_TERMINAL_ID name="<名称>"`（与派发并行，非前置，失败只影响名字）。原生 `pi-subagents` 0.91 后台 runner 是主会话默认的批量路径。禁止同屏、面板、终端标签/布局操作，禁止 Rex。

<!-- pi-orchestrator:herdr-routing:begin -->
- 用户给任务后：主会话默认派发原生 pi-subagents（scout 检索 / worker 干活 / recorder 记录，可并行，后台默认由 pi-subagents 配置维护）；同一轮并行执行一行改名脚本：`hc label $env:HC_TERMINAL_ID name="<emoji+任务>"`（非前置，失败只影响名字）。
- 仅当用户明确要求 Herdr 可见子终端时才调 herdr_loop action=dispatch：校验 agent/task/taskId/taskDir/cwd/label 后，用固定 hc.exe 启动当前 HC_TERMINAL_ID 的子终端跑 pi 任务（pi --auto-approve --name <hcName>，子会话名与 hc 终端名一致），登记句柄/名称/taskDir/label/startedAt；timeoutMs 可选，传了作为 hc wait 超时，不传不等待。
- status/followup/stop 跟进：映射 hc get（状态）、hc send（跟进/注入输入）、hc interrupt（interrupt:true 停当前回合）与 hc kill（默认终止，随后 hc wait 取退出码）；hc 不可达或句柄丢失返回 unknown，不猜、不重试。
- 原生 pi-subagents 0.91 runner 是主会话默认批量路径：subagent 顶层即启动、action 参数被拒绝；subagent_status/subagent_steer/subagent_resume/subagent_stop/subagent_wait/subagent_reply 是独立工具；批量 subagent_agents，编排 subagent_workflow；后台默认由 pi-subagents 配置维护，timeoutMs 可选，label 派生会话名；不经 herdr_loop dispatch。
- 子代理与 peer 只执行和回报，不再派发或调用 loop 工具（规则层约束，不靠代码）；少用工具经 tool_search 按需加载；禁止同屏、面板、终端布局和 Rex。
<!-- pi-orchestrator:herdr-routing:end -->

## 1. 默认路径：原生 pi-subagents 与改名脚本

- 用户给任务后，主会话默认派发原生 pi-subagents：`scout` 检索、`worker` 干活、`recorder` 记录；独立任务可并行，同一工作区只设一个写手，后台默认由 pi-subagents 配置维护。
- 同一轮并行执行一行改名脚本（与派发并行，非前置，失败只影响名字）：

  ```powershell
  hc label $env:HC_TERMINAL_ID name="<emoji+任务>"
  ```

- 改名一次即可；主任务切换时更新，后续改名等用户显式要求。名称用"emoji + 具体任务"，保留便于搜索的关键词。

## 2. dispatch：Herdr 可见子终端（hc 子终端）

- 仅当用户明确要求 Herdr 可见子终端时调用。`herdr_loop({action:"dispatch", agent, task, taskId, taskDir?, cwd, label, timeoutMs?})` 经固定 `hc.exe`（`execFile`、参数数组、无 shell）运行 `hc run --bg --json --name <hcName> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <hcName> <task>`，在当前主会话所属 hc 终端（`HC_TERMINAL_ID`）下启动子终端跑 pi 任务。
- `pi` 的追加参数：`--auto-approve` 只回答权限 `ask`，`deny` 仍拒绝，避免子终端权限确认阻塞；`--name <hcName>` 让子会话启动即已命名，名字与 hc 终端名一致（同一个由 `taskId` 派生的合法名，作为子会话预置名）。
- 成功后登记 `handle`（hc 地址 `tN`，同时作为 `runId` 返回）/`name`（由 `taskId` 派生的合法 hc 技术名）/`childSessionName`（与 hc 终端名一致）/`taskDir`/`label`/`startedAt`（并保留 `taskId`/`cwd`/`agent` 记录）。同一名称已登记时不重复创建。
- `timeoutMs` 可选：省略时 dispatch 启动后立即返回，不等待；传入时转换为 `hc wait <handle> --json --timeout <秒>` 等待退出码，返回值放 `wait_result`（含 `exit_code`/`reason`）。不把 check-in 超时当失败。
- hc 不可达、输出不是 JSON、缺少地址或 `name`/`parent` 与当前终端不符时保留 `unknown` 语义：`dispatch` 返回 `unknown`（或后续 `duplicate-refused`），不猜、不重试，先用 `status` 对账；已创建但归属不明时需人工核对 `hc ls`。
- 主代理需要原生 pi-subagents 子代理时直接调用原生工具，不经 `herdr_loop` dispatch。

## 3. 原生 pi-subagents（默认批量路径）

- 0.91 管理语法：`subagent` 顶层即启动、`action` 参数被拒绝；`subagent_status`/`subagent_steer`/`subagent_resume`/`subagent_stop`/`subagent_wait`/`subagent_reply` 是独立工具；批量用 `subagent_agents`，编排用 `subagent_workflow`（纯校验 `validate:true`）；子会话名由 `label` 派生，无 `sessionName` 参数；不传 `machine`。
- 后台默认由 pi-subagents 配置维护；`timeoutMs` 可选（不传即默认无时间限制，传了就透传正整数毫秒）。并行 `tasks[]` 各项写 `agent`、`task`、`cwd`、`label`，可选 `timeoutMs` 放顶层。
- `stop` 默认终止（不可 resume）；`interrupt:true` 才是暂停。`contact_supervisor` 只在子会话内提问；父会话用 `subagent_reply` 回答。
- 少用工具经 `tool_search` 按需加载；全局 `settings.json` 的 `defaultTools` 已含 `codemode`，工具是否可见以实际注册为准。
- 子代理名由 `label` 派生；`taskId`/`taskDir` 只留在协调层记录，需要产物路径时写进任务正文。完成靠通知，同一工作区只设一个写手。

## 4. 动作映射（hc）

| 动作 | hc 映射 |
| --- | --- |
| `dispatch` | `hc.exe run --bg --json --name <name> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <name> <task>`；子会话名与 hc 名一致；登记 `handle`/`name`/`childSessionName`/`taskDir`/`label`/`startedAt`；`timeoutMs` 可选作为 `hc wait` 超时 |
| `status` | `hc get <runId> --json`；返回 `handle`/`name`/`state`/`terminal_status`/`turn`/`exit_code`/`reason` 等；省略 `runId` 时列出已登记终端；hc 不可达或句柄丢失返回 `unknown` |
| `followup` | `hc send --json <runId> <text>`；传 `timeoutMs` 时加 `--wait --timeout <秒>`；失败时不可达/句柄丢失为 `unknown`，其余为 `hc-error` |
| `stop` | `interrupt:true` 用 `hc interrupt --json <runId>`；默认用 `hc kill --json <runId>` 后 `hc wait --json <runId>` 取退出码（可带 `timeoutMs` 转换的 `--timeout`） |

`status`/`followup`/`stop` 不要求目标已经登记（`runId` 可直接给 hc 句柄或名称）；`unknown` 不靠猜或重试消除，需对账（`status`）或人工核对 `hc ls`。

## 5. 边界与验证

- Windows 宿主固定为 npm Pi + Node runner；不切换 standalone。
- 唯一允许的子进程调用是固定路径 `hc.exe` 的 `execFile` 参数数组；不写任意 shell/命令，不操作终端标签/布局，不使用 Rex，不绕过权限门。
- 子代理与 peer 只执行与回报：不再派发、不调用 loop 工具、不用少用派发类工具（规则层约束，不靠代码）；委派默认走原生 pi-subagents。
- 离线测试不启动真实 hc 子终端：`node --test win/pi/tests/pi-orchestrator-herdr/herdr.win.test.mjs`。
