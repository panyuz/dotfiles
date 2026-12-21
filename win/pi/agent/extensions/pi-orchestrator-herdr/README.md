# pi-orchestrator-herdr（Windows 版）

Herdr 协调入口的 **hc 子终端适配层**：注册唯一工具 `herdr_loop`，动作集为
`rename` / `context` / `dispatch` / `status` / `followup` / `stop`。执行后端已从原生
`pi-subagents` 转调改为 **hc 子终端**（`hc.exe` 启动当前 `HC_TERMINAL_ID` 的子进程跑 pi 任务）。
原生 `pi-subagents` 0.91 runner 仍保留为后台批量的直接路径：主会话可直接调用，不经 `dispatch`。

## 职责

1. **`rename`**：每任务第一动作，只改当前主 Pi 会话名；失败阻断后续动作。
2. **`context`**：只读确认，返回会话名、`cwd` 与门控状态；可选 `taskDir` 存在性失败则闭锁。
3. **`dispatch`**：校验输入后经固定 `hc.exe`（`execFile`，无 shell）运行
   `hc run --bg --json --name <hcName> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <hcName> <task>`，
   在当前主会话所属 hc 终端下启动子终端跑 pi 任务，登记
   `handle`（address）/`name`/`childSessionName`/`taskDir`/`label`/`startedAt`（并保留 `taskId`/`cwd`/`agent`）。
   `pi` 的两个追加参数：`--auto-approve` 只回答权限 `ask`（`deny` 仍拒绝，避免子终端权限确认阻塞）；
   `--name <hcName>` 让子会话启动即已命名，名字与 hc 终端名一致（同一个由 `taskId` 派生的合法名）。
   子会话自己的 `rename` 门在省略 `name` 时保留非空原名，因此保留这个预置名，不再落到默认名
   `🧭 Herdr 主会话`；显式传 `name` 仍可覆盖。
   `timeoutMs` 可选：省略时 `dispatch` 立即返回；传入时转成 `hc wait <handle> --json --timeout <秒>`
   等待退出码，结果放 `wait_result`。
4. **`status`/`followup`/`stop`**：分别映射 `hc get`（状态）、`hc send`（跟进/注入输入）、
   `hc interrupt`（`interrupt:true` 停当前回合）与 `hc kill`（默认终止，随后 `hc wait` 取退出码）。
   hc 不可达、输出异常或句柄丢失时返回 `unknown`（`code:"unknown"`，附 `unknown` 对象），
   不猜、不重试；`dispatch` 结果不明时保留 `unknown` 并阻止盲目重派，先用 `status` 对账。

## 动作映射（hc）

| 动作 | hc 命令 | 适配层行为 |
| --- | --- | --- |
| `rename` | 无（Pi 会话 API） | 校验单行名，改名并确认；同名幂等；失败闭锁 |
| `context` | 无（只读） | 返回 `name`/`cwd`/门控状态与可选 `task_dir`/`terminal_id`；可选 `taskDir` 不存在则闭锁 |
| `dispatch` | `hc.exe run --bg --json --name <hcName> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <hcName> <task>` | 校验输入；生成合法 hc 名称（同时作为子会话预置名）；登记 `handle`/`name`/`childSessionName`/`taskDir`/`label`/`startedAt`；`timeoutMs` 可选作为 `hc wait` 超时；`name`/`parent` 不符或输出异常返回 `unknown` |
| `status` | `hc get --json <runId>` | 返回 `handle`/`name`/`state`/`terminal_status`/`turn`/`exit_code`/`reason` 与登记元数据；省略 `runId` 时列出已登记终端；失败为 `unknown` |
| `followup` | `hc send --json <runId> <text>`（传 `timeoutMs` 时加 `--wait --timeout <秒>`） | 投递跟进/注入输入；不可达/句柄丢失为 `unknown`，其它 hc 错误为 `hc-error` |
| `stop` | `interrupt:true` → `hc interrupt --json <runId>`；默认 → `hc kill --json <runId>` 后 `hc wait --json <runId>` | 停当前回合或终止程序；kill 后取退出码（`exit_code`/`wait_result`）；不可达/句柄丢失为 `unknown` |

`status`/`followup`/`stop` 的 `runId` 可以是 dispatch 返回的 hc 句柄（address `tN`）或 hc 名称，
不要求先登记。`dispatch` 的 `cwd` 是子终端工作目录；`taskDir` 可选（缺省用 context 值或 `cwd`），
`taskId` 用来派生 hc 技术名（1–32 位 `a-z0-9-_`）与子会话名 `childSessionName`（两者一致），
同一名称已登记时拒绝重复创建。子会话的 `rename` 门按非空原名保留规则继承该预置名，
不落回默认名；需要改名时显式传 `name`。
`HC_TERMINAL_ID` 必须是本机终端地址（`t...`）；缺失或非法时 `dispatch` 返回 `no-terminal`。

## 原生 pi-subagents（后台批量直接路径）

- 0.91 管理语法：`subagent` 顶层即启动，`action` 参数被拒绝；`subagent_status`/`subagent_steer`/
  `subagent_resume`/`subagent_stop`/`subagent_wait`/`subagent_reply` 是独立工具；批量用
  `subagent_agents`，编排用 `subagent_workflow`（纯校验 `validate:true`）；子会话名由 `label` 派生，
  无 `sessionName` 参数；不传 `machine`。
- 主会话直调原生 `pi-subagents` 的后台 runner（**不经 `herdr_loop` dispatch**）：显式写 `async:true`；
  `timeoutMs` 可选（不传即默认无时间限制，传了就透传正整数毫秒）；`stop` 默认终止、`interrupt:true` 暂停；
  peer 禁止递归派发。
- 少用工具经 `tool_search` 按需加载；`codemode` 已按全局 `settings.json` 的 `defaultTools` 生效，
  工具可见性以实际注册为准。主会话直调原生工具时，本扩展的 `tool_call` 启动门会先要求
  `rename`→`context` 并强制显式 `async:true`；不改工具集，也不注入档位或白名单。

## 启动门与 tool_call 拦截

1. `rename` 第一动作：未成功前，`context`/`dispatch`/`status`/`followup`/`stop` 一律返回 `rename-required`。
2. `rename` 规则保持简单：
   - 显式 `name`：合法单行名（去空白非空、≤60 字符、无控制字符/换行、不以 `-` 开头）；
   - 省略 `name`：非空原名（含人工名与 dispatch `--name` 预置的子会话名）保持不变；空名写入默认名 `🧭 Herdr 主会话`；
   - 同名幂等：目标名与当前名相同直接成功（`changed=false`），不重复写入。
   - 名称非法、会话 API 不可用、写入失败或改名未确认均返回失败并阻断后续。
3. `rename` 成功后再 `context`：返回 `name`、`cwd`、`renamed`、`context_ready`、`ready`、
   `actions` 与可选 `task_dir`/`terminal_id`。可选 `taskDir` 必须是绝对、存在、目录；否则 `context`
   顶层返回 `ok:false`（`blocked:true`、`context_failed:true`）并闭锁整个启动门，后续必须重新
   `rename` → `context`。
4. 未成功 `context` 前，`dispatch`/`status`/`followup`/`stop` 返回 `context-required`。
5. 会话启动、`/reload`、分支切换或真实用户新任务后重新从 `rename` 开始；完成通知等 `custom`
   消息与工具续轮不重置启动门。
6. 本扩展自己注册 `tool_call` 拦截（仅交互主会话 `ctx.mode === "tui"`）：
   - 未完成 `rename`→`context` 前拦截原生 `subagent`/`subagent_workflow`/`subagent_launch`
     （`subagent_workflow({validate:true})` 只校验例外，嵌套经 `ctx.executeTool` 的调用同样过门）；
   - 完成后强制原生 `subagent`/`subagent_workflow` 显式 `async:true`，拒绝 `async:false`、
     `clarify`、`foregroundOnly` 与 `options.async`；`subagent_launch` 只拦 `async:false`
     （workflow 子代理前台启动）；不检查权限就绪证据、不改工具集。
   - 子代理/peer/桥进程的入口不注册工具与规则，只注册 `tool_call` 阻断递归派发：
     `subagent`/`subagent_workflow`/`subagent_launch`/`subagent_schedule`/`subagent_refine`/
     `subagent_project`/`herdr_loop`/`rex_loop`。

## 边界

- 入口判定：按进程身份，不依赖终端坐标环境变量。子代理/子进程（`PI_SUBAGENT_CHILD=1`、
  `PI_ORCHESTRATOR_CHILD=1`）、peer（`PI_LOOP_ROLE=peer`）、上游桥子进程
  （`PI_SUBAGENTS_HERDR_BRIDGE=1`）与带 Rex 标记的主进程都不注册工具、不注入规则，
  前三种只注册 `tool_call` 递归派发阻断；新会话/重载/分支切换的钩子与 `herdr_loop` 仅主进程有。
  `herdr_loop` 工具执行还要求交互主会话（`ctx.mode === "tui"`）。
- 双环境歧义（Rex 与 Herdr 标记同时存在）时拒绝 `rename`/`dispatch`/`followup`/`stop`，
  `context`/`status` 保留读取；只保留一侧环境标记后重开会话。
- 唯一允许的子进程调用是固定路径 `HC_BIN`（`C:/Users/smart/AppData/Local/Programs/herdr-core/hc.exe`）
  的 `execFile` 参数数组，永不经过 shell；不写任意 shell/命令，不操作终端标签/布局，不操作
  `herdr-app`，不使用 Rex，不包装 `contact_supervisor` 或 12 个少用工具。
- `unknown` 语义：`hc.exe` 不可达（spawn/连接失败）、输出不是 JSON、缺少地址/状态、或 `hc get` 报
  句柄不存在时，返回 `code:"unknown"` 并带 `unknown` 字段；不缓存第二状态、不猜测、不重试。
- Windows 宿主固定为 npm Pi + Node runner；不切换 standalone，不按 PID 或信号清理进程。
  hc 子终端默认随父终端结束，不承诺跨退出存活。

## 规则注入

`before_agent_start` 在本扩展注册的交互主会话（`ctx.mode === "tui"`）读取
`win/skills/herdr-loop/SKILL.md` 的固定标记段，注入 `pi-orchestrator[herdr-routing]` 行。
技能缺失、标记重复、段空或超长时只注入诊断行，不给细则。

## 测试

```powershell
node --test win/pi/tests/pi-orchestrator-herdr/herdr.win.test.mjs
```

`herdr.win.test.mjs` 离线 mock `ExtensionAPI`、会话 API、`execFile` 层（`exec` 注入）与 hc JSON 结果；
**不真实调用 hc.exe、不启动子终端**。覆盖：schema/身份/静态边界、rename 门与失败阻断、rename 幂等、
context 返回与非法 `taskDir` 闭锁、门事件与 user/custom 重置、dispatch 参数校验与 hc 参数数组/登记
（argv 含 `--auto-approve` 与 `--name <childSessionName>`、子会话预置名在 rename 门保留）、
`timeoutMs` 作为 hc wait 超时、status/followup/stop 的 hc 映射（get/send/interrupt/kill/wait）、
unknown（hc 不可达与句柄丢失）、入口注册与规则固定段解析；以及合并的 `tool_call` 门控测试：
启动门前原生 `subagent`/`subagent_workflow`/`subagent_launch` 拦截、`validate:true` 例外、
完成后显式 `async:true` 与前台字段拒绝、嵌套调用、子代理/peer 递归派发阻断。

## 回退

用任务目录备份（`tmp/phase10-backup/`、`tmp/phase9-backup/`、`tmp/phase8-hc-backup/` 等）恢复扩展与文档，再在 Pi 交互会话内 `/reload`。
只停用本扩展时删除 `~/.pi/agent/extensions/pi-orchestrator-herdr` 软链；不存在通用编排扩展，停用后只剩原生 `pi-subagents` 与权限门。
