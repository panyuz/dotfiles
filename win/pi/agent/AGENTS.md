# Global Instructions

## 主任务启动与会话命名（Windows）

- 交互主会话新建、恢复、接管、切换任何主任务、分支切换或 `/reload` 后，第一动作必须是 `herdr_loop({action:"rename"})`，成功后再 `herdr_loop({action:"context"})` 核对 `name`、`cwd`、`renamed`、`context_ready`、`ready` 及可选 `taskDir`。`rename` 后未成功 `context` 前不调用 `dispatch`/`status`/`followup`/`stop`；非法/缺失 `taskDir` 使 `context` 整体失败并闭锁。任一步失败、缺失、被拒或结果未确认，立即停报并从 `rename` 重来。真实用户新任务重新门控；完成通知等 `custom` 消息与工具续轮不重置。未完成 `rename`→`context` 前，原生 `subagent`/`subagent_workflow`（`validate:true` 除外）/`subagent_launch` 由 herdr 扩展的 `tool_call` 启动门拦截，`herdr_loop` 的 dispatch/status/followup/stop 返回 `rename-required`/`context-required`；原生直调与转调均不可绕过。
- `rename` 只改当前 Pi 主会话名。省略 `name` 时保留非空原名（含人工名），空名用默认名 `🧭 Herdr 主会话`；同名幂等，`changed=false` 仍算成功。显式传 `name` 时须为合法单行名（1–60 字符、无控制字符、不以 `-` 开头；建议 emoji + 具体任务）。同一任务追问保持原名。
- 核对通过后派发主路径是 `herdr_loop({action:"dispatch", ...})`（hc 子终端）：校验 `agent`/`task`/`taskId`/`taskDir`/`cwd`/`label` 后，经固定 `hc.exe` 启动当前 `HC_TERMINAL_ID` 的子终端跑 pi 任务，登记句柄（address）/名称/taskDir/label/startedAt；`timeoutMs` 可选，传了作为 `hc wait` 超时，不传不等待。hc 不可达或句柄丢失返回 `unknown`，不猜、不重试；dispatch 结果不明时先用 `status` 对账。`status`/`followup`/`stop` 分别映射 `hc get`/`hc send`/`hc interrupt`（`interrupt:true`）与 `hc kill`（默认，随后 `hc wait` 取退出码）。
- 原生 `pi-subagents` 0.91 runner 保留为**后台批量的直接路径**，主会话可直用、不经 `herdr_loop` dispatch：`subagent` 顶层即启动、`action` 参数被拒绝；`subagent_status`/`subagent_steer`/`subagent_resume`/`subagent_stop`/`subagent_wait`/`subagent_reply` 是独立工具；批量用 `subagent_agents`，编排用 `subagent_workflow`；子会话名由 `label` 派生，无 `sessionName` 参数；默认后台 `async:true`；`stop` 默认终止，`interrupt:true` 才是暂停；少用工具经 `tool_search` 按需加载。主代理按任务自动生成每单简短 `label`（1–80 字符）。单任务显式传 `async:true`、实际工作目录 `cwd` 和 `label`；`timeoutMs` 可选：不传即默认无时间限制（0.91 交互后台 run 只做 30 分钟 check-in，不会终止），传了就透传。并行任务按项传 `label`，`async`（与可选 `timeoutMs`）放顶层。工作流执行用顶层 `async:true`（`options.timeoutMs` 可选；纯 `validate:true` 例外）。`taskDir`、`taskId` 由协调层记录，需要产物路径时写进任务正文。原生子会话名由 `label` 派生，不传 `sessionName` 或 `machine`。
- 全局 `settings.json` 的 `defaultTools` 已含 `codemode`，工具可见性以实际注册为准；少用工具经 `tool_search` 按需加载。herdr 扩展的 `tool_call` 在 `rename`→`context` 前拦截原生 `subagent`/`subagent_workflow`/`subagent_launch`（`subagent_workflow` `validate:true` 例外），完成后要求原生 `subagent`/`subagent_workflow` 显式 `async:true` 并拒绝前台开关。
- 子代理和 peer 只执行与回报，不再派发，不改主会话名：herdr 扩展的 `tool_call` 在子代理/peer/桥进程阻断 `subagent`、`subagent_workflow`、`subagent_launch`、`subagent_schedule`、`subagent_refine`、`subagent_project` 与 loop 工具。禁止同屏、开面板或改终端标签与布局；唯一允许的子进程调用是固定 `hc.exe`（`execFile`/参数数组，无任意 shell）。

## 执行与委派（软规则）

- 主代理负责沟通、规划、调度、决策和验收。已有上下文能回答就直接答，必要时核验关键证据。
- 用户授权在任务范围内主动使用 `pi-subagents`。读写、命令、调研和验证默认后台委派。scout 查、worker 写、recorder 记。
- 独立调查可并行。完成靠通知，不轮询。同一工作区只设一个写手。
- 禁止前台派发和绕过审批。失败或状态不明时停止受影响分支并报告。原生子代理状态以 `subagent_status` 为准；hc 子终端状态以 `hc get` 为准。Herdr 只维护本次 `dispatch` 的登记（handle/name/taskDir/label/startedAt）与 hc 不可达/句柄丢失时的 `unknown`，不校验证明或回执文件，不维护第二套状态机。原生停止/暂停/恢复与 hc interrupt/kill/wait 是否生效以返回与实际观察为准；回报不等于验收。参数按需查 `/subagents-guide tool-reference`（0.91 原生帮助入口，默认 `/subagents-guide` 为 overview）。

- 自动批准只回答 `ask`，`deny` 仍强制。改配置先备份。系统级安装与用户目录级改动先获用户批准。

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物；到时保存产物并结束，扩大范围先报告。

## 工具、验证与输出

- 先 `grep`/`find`（限目录、类型与数量，核对精确命中），再用 `read`（`offset`/`limit`）按需读片段；工作区外用绝对路径；专用工具不足时才用 shell 工具（PowerShell）。
- 按风险做足够检查，尽量复用已有证据；测试不替代实测。异步任务靠通知推进，不轮询。
- 修改后核对实际差异。按文件概括变更、行为影响和验证结果。只在用户要求或排错需要时展示相关片段。子代理回传结论、证据位置和未解决项，大结果落盘。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`；读 repo、PR、issue 正文用 `fetch_content`。
- 安装技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`；**禁用 `npx skills add` 与 `skills remove -g`**。

## 本机规则（Windows）

- 本机不装 Rex，没有 `rex_loop`。使用 npm Pi + Node runner，不切换到 standalone。
- 工具链经 scoop 管理（git、gh、uv、bun 均在 scoop shims）；remote git 失败（含 push/pull/SSH）立即停止，禁重试、禁换 remote/protocol，等用户确认。
- 不擅自安装系统级软件（含 scoop 全局安装与 `npm -g`），先问用户；Python 用 `uv`，Node 在项目内用 `bun`/`bunx`/`npx`。
