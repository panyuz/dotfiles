# pi-orchestrator

主会话只编排，执行交给子代理的 Pi 扩展。三档模式：`off` / `delegate` / `strict`。

## 目录结构（三个独立扩展）

| 目录 | 职责 | 依赖 |
| --- | --- | --- |
| `pi-orchestrator/`（本目录） | 通用门控：档位、工具白名单、peer 与子代理判定、降级、`/orchestrator` 命令、通用策略注入 | 无（不 import 任何后端） |
| `pi-orchestrator-rex/` | Rex 后端：仅 Rex 环境注册 `rex_loop`；选路规则是本扩展常量 | 无 |
| `pi-orchestrator-herdr/` | Herdr 后端：仅本机 hc 终端注册 `herdr_loop`；选路规则取自 `herdr-loop` 技能固定段 | 无（运行时调 `hc` / `herdr-app`） |

三个目录互不 import，可单独加载、单独删除：

- 删后端目录 = 少一个 loop 接口，门控与策略照常（`dispatch` 行会显示只剩哪些）。
- 删通用目录 = 不再收紧工具集，后端仍注册工具（用户要求保留的独立接口）。
- 共享的只有字符串约定：工具名 `rex_loop` / `herdr_loop`、规则行前缀 `pi-orchestrator[<key>]`、会话状态 `customType`。测试逐个核对。

pid 与环境的判定放在各扩展入口，非对应环境**零副作用**（不注册工具、不改工具集、不注入规则、不执行外部命令）。

## 常驻提示的分工（避免同一会话注入两遍）

- `[mode]`：档位、可用 loop 接口、权限门、双环境歧义。单侧后端的用法**不**在这里复述。
- `[policy]`：通用策略（编排、验收、权限、语言；`output:false` 只限短只读侦察、需产物时保留显式 `output`）。
- `[rex-routing]` / `[herdr-routing]`：只由对应后端扩展在本环境注入，是 loop 用法的唯一常驻来源。
- 全局 `AGENTS.md` 只留兜底与项目专属项（Herdr 命名、Unraid、GitHub、macOS），不重复以上细则。

## 安装

`install.sh` 在 Pi 扩展的 `*.ts` 循环之后，单独 link 这三个目录（不把 `*.ts` 循环扩成子目录递归）：

```bash
for orch_ext in pi-orchestrator pi-orchestrator-rex pi-orchestrator-herdr; do
  link "$DOTFILES/mac/pi/agent/extensions/$orch_ext" "$HOME/.pi/agent/extensions/$orch_ext"
done
```

手动等价：`ln -sfn "$PWD/mac/pi/agent/extensions/pi-orchestrator" ~/.pi/agent/extensions/pi-orchestrator`（另两个同形）。装完 `/reload` 生效，无需重开 CLI。卸载就是删对应软链。

## 用法

```
/orchestrator            # 同 status
/orchestrator delegate   # 主会话只留调度/提问/控制类工具
/orchestrator strict     # 更窄：subagent、subagents_enable、两个 loop、ask_user_question
/orchestrator off        # 恢复进入前的工具集（快照回滚）
```

`status` 固定几行，用来判断"到底能用什么"：

| 行 | 含义 |
| --- | --- |
| `mode:` | 当前档位 |
| `gated:` | 是否真的收紧了工具（`no (降级)` 表示后端缺失已暂停限制） |
| `process:` | 进程身份：`interactive main` / `peer(不锁)` / `子代理(不锁)` / `rpc` |
| `backends:` | 环境判定：`rex=yes/no herdr=yes/no` |
| `loop tools:` | 实际已注册的 loop 工具（未注册即不可用） |
| `permission:` | 权限证据：`ready` / `unverified` / `absent`。`ready` 时顶层执行派发只放显式 `async:true`（且不能带 `clarify` / `foregroundOnly`），workflow 内部子代理只拦 `async:false`；`unverified` 与 `absent` 时执行派发整体封闭 |
| `routing:` | 选路规则来源；双环境时显示 `ambiguous`，两个 loop 工具都不注册，另有一条 `note:` 说明 |
| `dispatch:` | 真实可派发路径 |
| `allowed now:` | 当前放行的工具名 |

## 作用范围

只锁交互主会话（`ctx.mode === "tui"`）。不锁：

- 真实后台 runner 子代理：`PI_SUBAGENT_CHILD=1` 且 `PI_SUBAGENT_RUNNER_PID === String(process.pid)`
- 任意 `PI_SUBAGENT_CHILD=1` / `PI_ORCHESTRATOR_CHILD=1` 的子进程（前台子代理本就 `--no-extensions`，不加载本扩展）
- Rex / Herdr peer：只认 `PI_LOOP_ROLE=peer`
- pi-subagents 原生放置的桥子进程（`machine: "local"` 的 Rex/Herdr tab）：`PI_SUBAGENTS_HERDR_BRIDGE=1` + 合法 `PI_SUBAGENTS_HERDR_RUN_ID` + 真实存在且非软链的 `PI_SUBAGENTS_HERDR_RUNTIME_DIR`（`pi-subagents-herdr-*`）。三个独立信号缺一不可，所以单靠环境变量的人不能借此关掉门控；命中后也不放宽任何权限：工具集由上游桥 `pi.setActiveTools` 精确设定并逐项核对（`herdr-pi-bridge.js:286-290`），本扩展若再锁会把那套集合打散并让核对失败，因此只注入执行侧规则、不注册工具。`pi-orchestrator-rex` / `pi-orchestrator-herdr` 也在桥子进程里直接返回：那里“少注册”本身就是收紧，按单个 `PI_SUBAGENTS_HERDR_BRIDGE=1` 判定就够，不需要文件核对。

以上执行进程都不装门控；子代理与 peer 不改工具集、不注册命令，桥子进程的工具集完全归上游桥。三者只注入一条执行侧权限规则（见“执行侧的权限规则”）。
- `rpc` / `json`：默认不锁（只有显式 `/orchestrator delegate|strict` 或 `PI_ORCHESTRATOR_MODE` 才生效）
- `print`：**永不锁**，即使显式设定也不收紧

其它 `PI_LOOP_ROLE` 值（如 `main`）不是委派证据，不提前返回，照常判断。**不能单凭 `REX_BLOCK` 判断**：主会话也可能带它。

默认档位（按优先级）：

1. 显式 `/orchestrator ...` 或 `PI_ORCHESTRATOR_MODE`
2. 会话已存状态（`resume` / `/reload` / `/tree` 分支里的记录，含已存的 `off`）均尊重
3. 新交互主会话（`tui`）默认 `delegate`，**含项目外目录**
4. `rpc` / `json` 默认 `off`；`print` 永不锁
5. 没有可派发后端时自动降级：暂停限制、保留档位（见下节）

## 拦截

双层：

1. `pi.setActiveTools()` 收缩声明集，模型看不到被禁工具
2. `tool_call` fail-closed：未在白名单内一律 block，覆盖动态工具、`codemode`、MCP（`mcp__*`）、`tool_search`、`bash`、文件读写、联网工具

`delegate` 白名单：`subagent`、`subagents_enable`、`rex_loop`、`herdr_loop`、`bg_wait`、`contact_supervisor`、`subagent_supervisor`、`ask_user_question`、`rename_current_session`。
`strict` 白名单：`subagent`、`subagents_enable`、`rex_loop`、`herdr_loop`、`ask_user_question`。

另：两档都允许 pi-subagents 的 workflow 内部审批工具 `subagent_launch` 进入 `tool_call`，再按下一节的权限门判定（只拦 `async:false` 的前台启动）。它是 `exposure: "deferred"` 工具，不在模型工具列表里；workflow 每启动一个子代理都要经它换批准，全部拦掉等于禁用所有 workflow。它不进白名单集合，所以不会出现在活动集、`selectedTools` 或状态行里，也不改变其它工具的拦截。

### 派发前权限门（`tool_call`）

前台子会话在父进程内创建，pi-subagents 0.90 对它固定 `noExtensions: !ambientExtensions`，而 `ambientExtensions` 只在 `host === "runner"` 时为真（`src/runs/shared/child-launch.js:206`）。因此前台子代理**不加载**环境扩展，pi-permission-system 的权限检查与 `deny` 规则不会生效；后台 runner 子代理会加载环境扩展，权限检查照常。auto-approve 只回答 `ask`，`deny` 始终强制（`src/policy/restrictiveness.ts`：deny > ask > allow），所以前台这条路会把 `deny` 一起漏掉。

派发侧另有默认值盲区：`async` 的真实默认值是 `params.async ?? agent.defaultAsync ?? config.asyncByDefault`（`src/runs/foreground/subagent-executor.js:2690`、`src/extension/config.js:281`）；`async:true` 也不是充分的“后台”证据——`clarify:true` 与 `foregroundOnly:true` 会把调用转回前台（`effectiveAsync = requestedAsync && clarify !== true`，同文件 `7469`、`7940`）。`tool_call` 入参里只有模型显式写的字段，看不到 agent 的 `defaultAsync` 与全局 `asyncByDefault`，所以**省略 `async` 不能当后台证据**。

本扩展的 `tool_call` 在放行执行派发前做一次三段检查，只认三类执行形态：`subagent` 顶层执行调用、`subagent_launch`（workflow 子代理审批）、`rex_loop` / `herdr_loop` 的 `action: "dispatch"`。

| 本会话权限证据 | `subagent` 顶层执行调用 | `subagent_launch`（workflow 子代理） | `loop` 的 `dispatch` | 管理、控制、查询、恢复 |
| --- | --- | --- | --- | --- |
| `ready`（payload `sessionId` 与 `ctx.sessionManager.getSessionId()` 一致） | 只放显式 `async:true`，且不得带 `clarify` / `foregroundOnly` | 只拦 `async:false`；省略 `async` 与 `async:true` 放行 | 放行 | 放行 |
| `unverified`（只收到 `sessionId: null` 的广播，无法定位本会话） | 全拒 | 全拒 | 全拒 | 放行 |
| `absent`（本会话没收到 `permissions:ready`） | 全拒 | 全拒 | 全拒 | 放行 |

`unverified` 与 `absent` 全拒的依据：没有可验证的就绪信号，就无法证明 deny 会生效，按 fail-closed 处理。`permissions:ready` 的 payload 是 v51 的 `{ sessionId, adjudicatesLocally }`（`src/service/permission-events.ts:42`）；`sessionId: null` 只说明“该节点没发布带键的权限服务”，证明不了本会话，所以不当已加载。拒因写清恢复路径：确认 pi-permission-system 已安装并成功加载，然后 `/reload` 或新开会话；要本会话直接执行由用户决定 `/orchestrator off`。`status` 的 `permission:` 行同步显示该状态。

`ready` 下顶层只放显式 `async:true`（顶层字段）。`async:false` 与省略 `async` 都拒，拒因分别说明“前台不加载扩展”与“默认值可能是前台、请显式写 async:true”；`clarify:true` / `foregroundOnly:true` 即使同时写了 `async:true` 也拒，因为 0.90 会把它们转成前台。`options.async` 不是 pi-subagents 的 `subagent` 入参，不作后台证据，只作前台否决（`options.async:false` 同拦）。

workflow 子代理（`subagent_launch`）不同：它的参数由 workflow 脚本的子代理请求投影而来（`src/runs/foreground/subagent-executor.js:186-224` `workflowChildLaunchArgs`，只在 `typeof request.async === "boolean"` 时带 `async`）。`async:false` 在 workflow 里表示“排它地等这个子代理”，落地是父进程内的前台子会话，所以拦；省略 `async` 时 0.90 会补 `workflowAwaitAsync: true` 并走后台 runner（`prepareWorkflowLaunchParams`，同文件 `4702-4707`），父流程照样阻塞到它结束并收结果——这是 workflow 的正常路径，拦了等于禁 workflow，且会让模型去补 `async:true` 而误改语义。`subagent_launch` 本身只登记批准、不启动任何东西（`src/extension/subagent-launch-tool.js`）。

不受影响：`action` 非空的管理/控制/查询/恢复调用、`subagents_enable`、`bg_wait`、`contact_supervisor`、`subagent_supervisor`，以及 loop 的 `context` / `status` / `followup` / `rename`。

Rex / Herdr 的 peer 通道不经过前台路径：两者都用固定 argv 启动完整 `pi`（Rex `DEFAULT_PI_ARGS` 含 `--auto-approve`、Herdr `dispatchPrefix` 的 `pi --auto-approve`），不带 `--no-extensions`，因此 peer 会加载环境扩展、`deny` 仍强制。这是按源码核对的结果，不是运行时探针。peer 进程自身若权限扩展没加载成功，本扩展不在 peer 内复验（见“已知边界”）。

### 执行侧的权限规则

主会话的 `promptGuidelines` 不传给子会话：pi-subagents 只给子会话 agent 系统提示与上下文文件（`appendSystemPrompt` 或 `systemPrompt`，`src/runs/shared/child-launch.js:240`），没有继承父会话规则行的路径。因此“权限拒绝后有限纠正”这条不能只写在主会话里。

本扩展在子代理进程（`PI_SUBAGENT_CHILD=1`）与 peer 进程里各注册一个 `before_agent_start`，注入 `pi-orchestrator[execution]` 一条：拒绝后先核对是否真的没执行；已知未执行且任务授权范围内有等价合规命令时最多纠正一次，不改写复杂 shell；系统级安装、未知副作用或真实失败一律停报。这些进程不改工具集、不注册命令，也不装门控。

前台子代理（`--no-extensions`）拿不到这条规则——它本来就被派发门拒绝，不进入正常路径。

`subagents_enable` 是 pi-subagents 0.90 的加载器：部分模型开局只有它，没有 `subagent`。两种模式都放行，模型调它启用 `subagent` 后即可派单；`before_agent_start` 每轮把活动集与 `selectedTools` 拉回白名单，只在真的漂移时才写。

白名单按**工具名**放行，不看后端：`rex_loop` 在非 Rex 环境只是未注册，不是特例。

## 规则注入（单一来源）

`before_agent_start` 每轮按 key 删旧再写新，只碰自己的行：

| key | 来源 |
| --- | --- |
| `pi-orchestrator[mode]` | 本扩展按档位与环境生成的一行 |
| `pi-orchestrator[policy]` | 本扩展 `POLICY_LINES`：约 150 词英文决策原则（保护主上下文、直接答、委托、单写手、同屏准入、验收、权限、防过早专用化、中文对话、子代理不再派发） |
| `pi-orchestrator[rex-routing]` | `pi-orchestrator-rex` 的常量 |
| `pi-orchestrator[execution]` | 执行进程（子代理 / peer）自己的权限拒绝纠正规则，主会话不写 |
| `pi-orchestrator[herdr-routing]` | `pi-orchestrator-herdr` 读 `herdr-loop` 技能固定段 |

前缀相同、key 不同，所以三个扩展互不覆盖。同 key 重复出现时只保留最新一轮注入。双环境歧义时两个后端入口都直接返回：不注册工具、不注入规则、不执行 CLI，执行端 `dispatch`/`followup` 另有 `ambiguous-backend` 兜底；`mode` 行只说明两侧都不注册，不指向任一后端。

AGENTS.md 只留兜底与项目专属项，不再复制这些策略；两边重复的细则只留在扩展里（`index.test.ts` 核对 AGENTS.md 不含被注入的细则）。

### 派发任务名（`label`）

pi-subagents 原生接受 `label`（1–80 字符；`src/extension/schemas.js:275`）：顶层的直接 `subagent` 调用、并行/chain 步骤与 workflow 步都收。它随步骤进入状态投影（`src/runs/shared/async-status-projection.js:128`），在 TUI 任务明细行里与任务文本合并显示（`compactTaskText`：`src/tui/render.js:236`，调用点 `1629`、`2306`、`2465`），不常驻栏；另作为 `taskLabel` 推给 Herdr 的 Agent 侧边栏元数据（展开时可见，`src/integrations/herdr-status.js:236`）。因此 `label` 仍建议每单传 2–4 个中文词的任务名，可按角色区分（调研/实现/复核）；它是可选描述，不进 `POLICY_LINES`（策略只保留决策原则）。

限制：`label` 只在启动时生效；已在跑或已结束的 run 不追改历史记录，要看到新名字只能新派一单。`label` 不进入子会话名（子会话名仍是 intercom 路由名，如 `subagent-<agent>-<run>-N`）、启动回执前缀（`Async: <agent> [<id>]`）、常驻状态栏与 `/subagents` 视图。路径均相对 `~/.pi/agent/npm/node_modules/pi-subagents/`。

## 防锁死（降级，不覆盖用户选择）

每轮检查真实可派发路径：`subagent` / `subagents_enable`（已注册才算），加上**已注册**的 `rex_loop` / `herdr_loop`。

一个都没有时：**暂停**工具限制并把已收紧的工具还原，档位保持用户选择，不持久化成 `off`；状态显示 `(降级)`，`/orchestrator status` 说明缺什么后端。后端晚于 `session_start` 才注册也算可用（`activatable` 认启动后新注册的派发工具），下一轮 `before_agent_start` 自动恢复限制；`off` 归还启动原集合与观察到的活动工具，不复活 `--tools` / `--exclude-tools` 禁用的工具。

单侧缺失不是故障：只有 Rex 环境缺 herdr 后端、或反之，`dispatch` 仍成立，限制照旧。

## 后端扩展

两侧共用一条约定：`PI_LOOP_ROLE=peer` 只是调度提示，不是安全认证；真正的边界在各自的固定 argv、路径校验与坐标核验里。

### `pi-orchestrator-rex`：`rex_loop`

仅在 `REX_BLOCK` / `REX_SESSION` / `PI_REX_SESSION` 成立时注册。工具动作（固定四个）：`context`（坐标与本窗口 pane）、`status`（主 block 状态）、`rename`（改当前主 tab 名并同步本 Pi 会话名）、`layout`（把本会话启动的原生 placed 子 tab 并排到主 block 旁）。派发、跟进、回执全部由 pi-subagents 原生负责。

另挂 `tool_result` 钩子（`child-label.ts`）：本会话以 `machine: "local"` 启动原生子任务后，把上游默认的 `subagent-<run 尾 8 位>` tab 与同一 pane 标签改成 `🐙sub <label>`（无 label 时 `🐙sub <agent> <run 尾 4 位>`）。依据结构化 launch 数据与放置 journal，不读 task 正文；journal 未就绪时做一次 ≤ 20 秒的有界等待，到点放弃且不重试。

tab 与 pane **两侧独立判定与保留**（`child-label.ts:decideTab/decidePane`）：

- tab：仅当实况窗口就是放置时的 tab、且标签仍是上游默认名时改；实况窗口是主窗口（先 `layout` 过）或已换 tab 时不动 tab。
- pane：仅当 block 标签仍是原生初始值（`shell`、flavor 尾段、上游 tab 同名）时改；证据为本机 3 个 session 共 14 个未改名 terminal.shell block 全为 `shell`，且 `rex run --label` 是唯一能设 block 标签的入口（上游 `window new` 不带）。
- 只手改了一侧 → 保留那一侧，另一侧仍命名；两侧都手改或标签不认识 → `manual-rename`，一个命令不发。
- 改名后按 block id 复查两侧；被上游覆盖或改名途中被 move 进主 tab → `label-unverified`，不重试，主 tab 标签不变。

`session-env.ts`（临时补齐，上游修复后删）：Rex 1.0.2 终端在本机给 `REX_BLOCK` + `REX_SERVER` 却不给 `REX_SESSION`，而 pi-subagents 0.90.0 的 `machine: "local"` 只认 `REX_SESSION`（`src/runs/shared/herdr-machine.js:252`，`async:true` 同路径 `src/runs/background/async-execution.js:877`）。入口在注册前做一次补齐：只在主 Pi（`PI_SUBAGENT_CHILD` / `PI_ORCHESTRATOR_CHILD` / `PI_ASYNC_NATIVE_RUNNER` / `PI_LOOP_ROLE=peer` 全部跳过）、非 Herdr pane（`HERDR_ENV=1` + `HERDR_PANE_ID`）、`REX_BLOCK` 是完整 block ID 且 `REX_SESSION` 为空时，跑一次只读 `rex --autostart=false [-S <REX_SERVER>] block inspect <REX_BLOCK> --json`（3s 超时，本机约 40ms），核对返回的 `session_id` / `block_id` / `window_id` 完整且一致后只写 `process.env.REX_SESSION`。不覆盖已有值、不建窗格、不启服务器；失败只写一行 stderr 诊断（`[pi-orchestrator-rex] 未补 REX_SESSION（<code>）：…`），不带 argv 与 block ID。幂等：成功后再进（含 `/reload`）因 `REX_SESSION` 已存在而跳过。回滚开关 `PI_ORCHESTRATOR_REX_SESSION_SHIM=off`，不必改代码。

上限与依赖（不代替上游校验）：补齐只是让上游能解析到本会话；pi-subagents 随后自己 `rex session inspect` 核对 `session_id`，核对不过就在建窗前失败。原生放置的已知限制见“已知边界”。

「已删除的自建派发、回执与工作 tab 脚本」：`rex-dispatch.mjs`、`rex-worktab.mjs`、`rex-layout.mjs`、`rex-repair.mjs`、`rex-report.mjs`、`receipt-check.mjs`、`receipt-protocol.mjs`、`wait-report.mjs` 及其测试均已删除（无活跃引用），`scripts/` 只留 `rex-context.mjs`。没有可回退的自建派发路径。

`rename` 的目标窗口固定取 `rex-context.mjs` 核验过的 whoami 窗口，不接受调用方指定 window / block / argv；改前读 `rex window inspect`、改后复查标签，同名不发改名命令。`PI_LOOP_ROLE=peer` 不能 rename。`rename_current_session` 是 `rename-current-session.ts` 注册的模型工具（Pi 上游只有 `/name` 与 `pi.setSessionName()`，没有同名模型工具），白名单放行它；`rex` / `herdr` 的 `rename` 动作另外用 `pi.setSessionName` 同步本会话名。

### `pi-orchestrator-herdr`：`herdr_loop`

仅在本机 hc 终端（`HC_TERMINAL_ID` 形如 `t7g`）注册。动作同名：`context`（用 `herdr-app ls` 与 `hc get` 核坐标）、`status`（peer 状态与报告/回执是否落盘）、`dispatch`（`hc run --bg --json --keep … -- /usr/bin/env PI_LOOP_ROLE=peer pi …`）、`followup`（`hc send --if idle`）、`rename`（改当前已核验 tab 名并同步本 Pi 会话名）。

`taskDir` 与 Rex 同策：接受任意真实存在、可读可进入的绝对目录（不绑定 comtools，也不设白名单根；可带空格或在仓库外），仍拒绝相对路径、不存在路径、文件与不可读目录；报告与回执由 `taskDir` + `taskId` 拼出。

`rename` 的目标 tab 固定取 `identity()` 核验过的当前 tab，不接受调用方指定 tab/终端/argv；改前读 `herdr-app ls`、改后复查 tab 名，同名不发。同 tab 多于一个终端时只改本 Pi 会话名，不改共享 tab；技术 ID 与终端不重建。`PI_LOOP_ROLE=peer` 不能 rename。

只登记本次确认创建的 peer；创建结果未知时先 `context` 对账，不重派。选路规则读 `herdr-loop` 技能的 `<!-- pi-orchestrator:herdr-routing:begin/end -->` 段，路径按 Pi 实际 agent dir 解析（`--agent-dir` / `PI_CODING_AGENT_DIR`，否则 `~/.pi/agent`），不读 cwd 相对路径：段缺失、标记重复或超长时不注入（不猜），改为注入一条带原因的诊断行。

## 状态与恢复

模式写入 session 自定义条目 `pi-orchestrator-state`，按分支恢复：

| 场景 | 行为 |
| --- | --- |
| `/reload` | 按当前分支最后一条状态恢复 |
| 同会话 resume | 同上 |
| `/tree` 切分支 | 重读该分支状态；分支无本扩展条目时按默认重算，不继承旧档位 |
| `/new` 新会话 | 回到默认（tui → delegate，rpc/json → off，print → 不锁） |

完全退出的两条路：`/orchestrator off`，或以 `PI_ORCHESTRATOR_MODE=off` 启动。`off` 用快照精确还原，包括 `--tools` / `--exclude-tools` 限定的集合，不会借白名单多开工具。

## 测试

保留在仓库 `mac/pi/tests/`（不在自动加载位，不会被 Pi 当扩展加载）：

| 文件 | 内容 |
| --- | --- |
| `pi-orchestrator/index.test.ts` | 通用门控 221 项（档位、白名单、workflow 内部审批的前台/后台分界、降级、迟注册恢复、peer、子代理、执行侧规则注入、注入去重与双环境歧义、策略与 AGENTS.md 去重及注入长度上限、派发前权限门的 ready/unverified/absent 三态与 clarify 前台开关） |
| `pi-orchestrator/permission-integration.mjs` | 离线集成 52 项：用本机安装的 Pi 自带 loader 与 EventBus 真加载两个扩展（含真实的 `@gotgenes/pi-permission-system`），真广播 `permissions:ready`（含 v51 payload 形状核对），再跑门控与执行侧规则注入 |
| `pi-orchestrator/permission-probe.mjs` | 权限策略无副作用探针 9 项（只读真实全局配置，用权限扩展自己的 `normalize` / `compose` / `evaluate` 对固定命令求值；不执行命令、不发 API） |
| `pi-orchestrator-rex/rex.test.mjs` | Rex 后端 25 项（入口零副作用、固定 argv、layout 两层归属、rename 目标固定、歧义执行端拦截、选路规则压缩形） |
| `pi-orchestrator-rex/child-label.test.mjs` | 原生子任务自动命名 26 项（label 优先与无 label 回退、不泄 task 原文、只对 `machine:"local"` 生效、多任务、手改 tab / 手改 pane / 两侧手改、未知 pane 标签不覆盖、layout 先并进共享主 tab、被移到其它 tab、错绑、peer / 双环境、journal 未就绪的有界等待、改名失败与复查不一致、改名途中被 move 的竞态） |
| `pi-orchestrator-rex/entry-hook.test.mjs` | 入口接线 3 项（只注册一个工具 + 两个钩子、选路规则 4 行幂等、非 Rex 环境零副作用、`tool_result` 对后台派发不动） |
| `pi-orchestrator-rex/rex-session-env.test.mjs` | `REX_SESSION` 临时补齐 18 项（门控：子代理/后台 runner/peer/Herdr pane/无 Rex/已有值/开关；失败：block 与 session 不匹配、窗口非法、退出码 3·4、超时、无 CLI、非 JSON；幂等；固定只读 argv；诊断不带 argv；真实 rex 只读核实 + 子进程继承） |
| `pi-orchestrator-herdr/herdr.test.mjs` | Herdr 后端 44 项（坐标核验、固定 argv、任意可读 taskDir、只登记本次 peer、rename 与共享 tab 命名、规则段与 agent dir 解析、歧义执行端拦截、与 Rex 双向无依赖） |
| `pi-subagents/agent-config.mjs` | 三角色配置 5 项：用 pi-subagents 自己的 `discoverAgents` 解析真实用户配置，核对角色发现无诊断、`agentOverrides` 只用受支持字段、scout/worker 提示被覆盖且短于内置（scout 以只读工具边界代替过期比例门槛）、各角色职责写进提示、白名单不含递归派发工具 |

运行（在 dotfiles 仓根）：

```bash
bun mac/pi/tests/pi-orchestrator/index.test.ts
bun mac/pi/tests/pi-orchestrator/permission-integration.mjs
bun mac/pi/tests/pi-orchestrator/permission-probe.mjs
node --test mac/pi/tests/pi-orchestrator-rex/rex.test.mjs \
              mac/pi/tests/pi-orchestrator-rex/child-label.test.mjs \
              mac/pi/tests/pi-orchestrator-rex/entry-hook.test.mjs \
              mac/pi/tests/pi-orchestrator-rex/rex-session-env.test.mjs
node --test mac/pi/tests/pi-orchestrator-herdr/herdr.test.mjs
node --test mac/pi/tests/pi-subagents/agent-config.mjs
```

均为离线测试：不启动 Pi 进程、不发 API、不派发真实子代理、不调模型、不操作真实终端或已部署目录；临时目录走 `os.tmpdir()`（可用 `TMPDIR` 指定）。

`index.test.ts` 用 mock `ExtensionAPI` / `ExtensionContext` 驱动。`permission-integration.mjs` 不走 mock 的加载路径：它从本机最新 Pi 安装里取 `loadExtensions` 与 `createEventBus`，用 jiti 真加载 `pi-orchestrator/index.ts` 与权限扩展 `src/index.ts`，权限扩展按自己的 `session_start` 广播 `permissions:ready`，本扩展再从真实总线上收到证据。只有 `ExtensionContext` 与“已注册工具集”是离线替身，且 `PI_CODING_AGENT_DIR` 指向临时目录，读不到也写不到真实配置与日志；结束时显式 `process.exit`，不留挂起句柄。

未覆盖：真实 Pi 进程内三扩展同时加载的 TUI 长跑、真实 `subagent` 往返、真实 Rex peer 与 `hc` 终端联调、`--exclude-tools` 启动组合；子代理进程拿执行侧规则的路径只在 mock 里验过，没有真起一个 runner 子进程。

## 已知边界

- 省略 `async` 的顶层执行派发一律按“无法判定”拒绝，因为 `tool_call` 入参里没有 agent 的 `defaultAsync` 与全局 `asyncByDefault`；本扩展不读 pi-subagents 的配置文件与 agent 定义，避免第二份真源。要后台就必须在调用里显式写 `async:true`。
- workflow 子代理是同一盲区的例外：省略 `async` 放行，按 `asyncByDefault` 默认 `true` 走后台 runner。若本机把 `asyncByDefault` 设为 `false`，或该 agent 定义写了 `defaultAsync: false`，省略 `async` 的 workflow 子代理会落回前台而本扩展看不到：`workflowAwaitAsync` 仍会被写上，但前台子代理没有 `asyncDir`，`waitForWorkflowAsyncSingleResult` 直接返回，不产生后台等待。要让 workflow 子代理稳定受保护，就别关 `asyncByDefault`、别给 agent 写 `defaultAsync: false`；本扩展只拦显式 `async:false`。
- `permissions:ready` 只在权限扩展正常绑定后广播。权限扩展装而未加载、加载时报错、或广播被总线丢弃时与“未安装”不可区分，本扩展按 `absent` 封闭执行派发（fail-closed），不当作“无策略可绕”。`sessionId: null` 的广播按 `unverified` 处理，同样不放行执行派发。恢复靠 `/reload` 或 `/orchestrator off`。
- 时序与 sessionId 的核对结论：权限扩展在 `session_start`（`PermissionServiceLifecycle.activate`）与首个 `before_agent_start`（`announceReady`）各广播一次，`sessionId` 用 `ctx.sessionManager.getSessionId()` 读（`src/session/session-identity.ts`），与本扩展读的是同一个函数，所以键能对上；本扩展在工厂期订阅总线，早于任何 `session_start`，两个广播点都覆盖。`sessionId: null` 表示该节点没发布带键的服务，按未验证处理，不当已加载。
- 父/子证据分开：本扩展只认“与本次会话 id 相同的广播”。同一进程里前台子会话（若真加载了环境扩展）广播的 sessionId 不同，不构成父会话证据。
- Rex / Herdr peer 的保护来自其固定 argv 启动完整 `pi`，属于按源码核对；本扩展不在 peer 内再验证一次权限扩展是否成功绑定，peer 进程只拿执行侧规则、不装门控。
- `machine: "local"` 的原生 Rex 放置不继承父会话的权限规则、工具预算、`outputSchema`、本地扩展路径与进程环境（`pi-subagents/docs/agents.md:295-300`），子会话权限按它自己加载的配置判定。因此本机只在**用户明确需要 Rex 内可插话/现场接管**时选用，不做默认切换，也不把“补齐了 env”当成“权限等价”。上线条件：真实 Rex tab 内 `REX_SESSION` 补齐成功、上游 `rex session inspect` 身份核对通过、子会话按自身权限配置拒绝本应拒绝的写入，三条都实测过；任一条不成立就退回 `rex_loop` 同屏 peer 或后台 runner（旧路径保留，不自动回退，也不删除）。
- 探针直接调用已安装权限扩展的内部策略模块（`src/policy/normalize|synthesize|rule`）。包升级后路径可能变化，探针会导入失败而不是静默通过；它不是公共 API 承诺。
- 不做命令改写、不复制黑名单，也不提供“已授权的话可以绕过”的运行时开关。
