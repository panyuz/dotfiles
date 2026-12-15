# Rex 操作细节

`rex-loop` 的按需参考，默认不读。做坐标核对、原生放置、按需分栏、运行控制或权限自查时，读对应节。

规则与流程见 [`SKILL.md`](SKILL.md)。本文件只放动态参数、命令与失败分类。

## 1. 坐标核对

```sh
bun "<rex-loop技能目录>/scripts/rex-context.mjs"
```

同一会话内的主代理用 `rex_loop` 两个只读动作即可，不必手敲 `rex api call`：

- `action=context`：whoami 校验过的 session / window / block 完整 ID、tab 标签、当前 tab 内的 pane 列表。
- `action=status`：本 pane 的 `app`、`state`、`msg`、`blocked`。子任务实况用 pi-subagents 原生 `subagent({ action: "status", id })`，本工具不再聚合 peer。

- 退出码 4 表示服务器不可达，资源状态未知。脚本失败时停止依赖坐标的操作，按错误诊断。
- Rex 0.90 起用 label 引用主机与服务器（`-S <label>`）；命令只写 label，不硬编码 socket 地址或端口。旧版仍接受地址，以本机 `rex send --help` 与实际输出为准。

## 2. pi-subagents 后台调用

```js
subagent({ agent: "recorder", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<更新 TODO.md 活页与检查点，≤150行>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
subagent({ agent: "scout", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<读取或调研任务，含报告和回执绝对路径>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
subagent({ agent: "worker", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<执行或文档写作任务（复杂推理才改 :high），含报告和回执绝对路径>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
```

- `recorder` 配置了 `inheritProjectContext: false` 与 `inheritGlobalContext: false`；调用时必须在 `task` 中给出 `TODO.md` 绝对路径及本次完整变更事实（ID、路径、状态），不要写“按惯例更新”。
- `outputMode: "file-only"` 只保留文件引用。失败和保存错误仍保留常规输出。
- `cwd` 用独立任务目录。子代理收到任务后亲自用工具，不得再派发。
- 默认后台、`async` 缺省即后台，不建 pane。只有用户明确要求同屏或必须现场接管时才用 2.1。

### 2.1 原生 Rex 放置（`machine: "local"`，唯一的同屏路径）

```js
subagent({ agent: "worker", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", async: true, label: "<2-4 字任务名>", task: "<执行单>", options: { machine: "local" } })
```

- 必须在调用时显式写 `async: true` 与 `options.machine: "local"`；两者缺一就不是原生可见放置。
- 它开一个后台 Rex tab（上游默认标签 `subagent-<run id 尾 8 位>`），tab 内是独立 Pi；父进程用上游同一座桥做 `steer` / `followup` / `interrupt` / `stop`，子代理可 `contact_supervisor`。
- **自动命名**：放置成功后，`pi-orchestrator-rex` 的 `tool_result` 钩子把 tab 与同一 pane 标签改成 `🐙sub <label>`（`label` 优先，无 label 退回 `🐙sub <agent> <run 尾 4 位>`）。只用结构化 launch 数据与放置日志，不读 task 正文。
- 两侧**各自**判定，互不牽连：tab 只在“仍是上游默认名 `subagent-<run 尾 8 位>`，且实况窗口就是放置时的 tab”时改；pane 只在“仍是原生初始标签 `shell`（或 flavor 尾段 / 上游 tab 同名）”时改。手改其中一侧就保留那一侧，另一侧仍命名；两侧都手改或标签不认识就不改（`manual-rename`）。
- **共享主 tab 永不改名**：如果先调了 `layout`，子块已经在主 tab 里，就只命名子 pane 的 block 标签，tab 标签一律不动；子块被移到其它 tab 时也只改 pane。
- 回报走原生：完成通知与 `subagent({ action: "status", id })`。不再写回执文件、不再 `rex send` 通知，也不再登记 peer。
- 前置（任一不满足就不用原生放置，也不用任何自建派发脚本，直接报告原因）：

1. 本 Pi 跑在 Rex tab 内且 `REX_SESSION` 可用。Rex 1.0.2 只给 `REX_BLOCK` + `REX_SERVER`；`pi-orchestrator-rex` 入口用只读 `rex block inspect "$REX_BLOCK" --json` 核实 session 后补到本进程，失败时 stderr 有一行 `[pi-orchestrator-rex] 未补 REX_SESSION（<code>）：…`，此时不启用。`PI_ORCHESTRATOR_REX_SESSION_SHIM=off` 可关掉补齐。
2. 上游核验通过：pi-subagents 自己跑 `rex session inspect <session> --json`，会话不存在 / 不可达 / 身份不符都在建窗前失败。
3. `cwd` 是本机真实目录。原生放置不支持 worktree、本地扩展路径、进程环境、嵌套派发、权限规则、`toolBudget`、`outputSchema`；`cwd` 必须是已存在目录，且子会话只加载它自己的配置。
4. **短查询显式传 `output: false`**：`scout` 等内置 agent 自带 `output: context.md`，会给子会话下自动写文件的指令，写到 `cwd` 之外时就会引发 `external_directory` 的 ask。默认写法：

```js
subagent({ agent: "scout", task: "<只读查询>", async: true, output: false, options: { machine: "local" } })
```

   确需落盘时再显式给 `output`（例如 `output: "<任务目录>/context.md"`），把写限制在任务目录内；不要让内置默认值替你选路径。

   注意：这只是取消自动写指令、减少不必要的 ask，**不是自动批准**，也不改变 `deny`、不改变审批归属。

只读核实（可随时跑，不建 tab）：

```sh
rex --autostart=false block inspect "$REX_BLOCK" --json   # 看 session_id / block.block_id / block.window_id
```

放置归属证据：上游在 pane 创建成功后写一次
`~/.pi/agent/pi-subagents/herdr-run-journal/<run id>.json`（`state: "ready"`，含 `tabId`、`paneId`、`nativeSessionId`、`session`）。它与 `rex session inspect` 一一对应，是 `layout` 唯一的定位来源；日志缺失或状态不是 `ready` 一律视为未登记。

## 3. 按需分栏（`layout`，仅显式同屏）

```js
rex_loop({ action: "layout", run: "<本次原生放置返回的 run id>", side: "right", ratio: 30 })
```

- 只在用户明确要求“并排看”时调用一次；默认不调整布局，原生 tab 就留在自己的 tab 里。
- 调用方只给 run id、方向（`right`/`left`，默认 `right`）与比例（1–99，默认 50）。block、window、label 全部从放置日志读，不接受调用方指定，也不猜最新 tab。
- **run id 的两种写法都精确解析**：工具可见的父 runId（`subagent` 返回的 `runId`/`asyncId`），或完整日志名。放置日志名是父 runId 截 48 + `_` + 16 hex（上游 `safeRunId`）；同一父 runId 命中多份日志时报 `ambiguous-run` 并拒绝，不做选择。
- **必须绑定当前父 Pi session**：`ctx.sessionManager.getBranch()` 里存在结构化的 `subagent` / `subagent_launch` 工具结果，其 `details`（含 `results[]`）带这个 run id。只看结构化字段，不读消息正文；读不到 sessionManager、sessionId 或 branch 一律 `parent-unbound`。日志只证明宿主归属，不能单独证明父会话。
- 执行固定 argv：`rex move <paneId> <side> <REX_BLOCK> --ratio <n> -s <session> --autostart=false`，无 shell、无自由命令。
- 拒绝条件（任一成立就停，原生 tab 保持原样）：run 未登记或有多个候选、日志不是 `ready`、**不属于本父会话**（`not-parent-run`）、读不到本会话记录（`parent-unbound`）、跨 Rex session、不是本机放置、pane 就是主 block、该 tab 不止一个 pane、block 已不在实况、子 pane 内不是运行中的 Pi、子 Pi 已退出或停止、双环境冲突、`PI_LOOP_ROLE=peer`。
- 注：`layout` 与自动命名不冲突。`layout` 把子块并进主 tab 后，自动命名只改子 pane 的 block 标签（`shared-main-tab` 跳过 tab 一侧），主 tab 名不变。
- 执行后复查：两个 block 必须在同一 Rex session 的同一窗口才报 `ok`；否则 `layout-unverified`，如实回报并保持原样。
- 失败一律不重试、不手工改布局、不关闭任何 pane，也不回到已摘除的自建派发。
- 实机结论（本机已实测）：原生放置的 tab 初始落在**同一 Rex session 的另一个窗口**，两侧不在同一窗口是常态，不是失败。`rex move` 能把子 block 移到主窗口右侧 50%，移动后共享主 tab 的名称保留、子 block ID 不变，因此后续跟踪与关闭按 block ID 走，不按 tab 名找。
- 已知限制：`rex move` 要求两个 block 都“可见”。原生 tab 是后台 tab，若 Rex 判定不可见，`move` 可能失败，此时按 `layout-failed` 处理并保留原生 tab，不重试。
## 4. 运行控制

```js
subagent({ action: "status", id: "<run-id>" })
subagent({ action: "steer", id: "<run-id>", message: "<补充要求>" })
subagent({ action: "interrupt", id: "<run-id>" })   // 暂停
subagent({ action: "stop", id: "<run-id>" })        // 终止
subagent({ action: "resume", id: "<run-id>", message: "<继续任务>" })
```

- `interrupt` 是**暂停**：run 保留、tab 保留、之后可 `resume`。暂停后先 `status` 确认已停并记录产物，再交接写入权；状态不明不交接。
- `stop` 是**终止**：不可 `resume`，原生 tab 由上游关闭（实机 B2 已验证窗格消失，主窗无损）。需要继续时新建 run，并在 `TODO.md` 记录新旧 ID 与原因。
- 正常完成（`complete`）保留 tab 与空闲 Pi，直到人工关闭；只有 `stop` 或异常终止由上游关闭 tab。
- `steer` 只给运行中的 run 补方向，不新建 run，也不改变 tab 归属。
- `resume` 沿用原 agent、model 与工具契约；每次 `resume` 后记最新返回的 run ID。
- 复用空闲原生 tab：先 `status` 看状态，空闲才 `steer`/`resume`；不向 busy、blocked、stopped 的 run 发文字，不重复发送。

## 5. 权限（子代理自动批准）

本机 pi-permission-system 52.0.0 的 `auto-approve` 是**唯一**受支持的自动批准机制，且只存在于会话内存，从不写入文件：

| 命令 | 作用 |
|---|---|
| `/permission-system:auto-approve on forwarded` | 只自动批准子代理转发到本会话的 ask（本会话自身的 ask 仍提示） |
| `/permission-system:auto-approve on agent <名称>` | 只自动批准指定名字的子代理转发来的 ask |
| `/permission-system:auto-approve off [forwarded\|agent <名称>]` | 关掉对应范围 |
| `/permission-system:auto-approve status` | 看当前开着哪些范围、由什么开启 |

- `deny` 仍然硬生效：规则层的 deny 在 ask 之前决定，auto-approve 看不到它；链接层 deny 也先跑。实机证据：`worker` 的 `python3 …` 被 `python?*` 规则直接拒绝。
- 身份由 pi-permission-system 自己判定（`PI_SUBAGENT_PARENT_SESSION` 等子代理标记），只看它登记的转发 ask。
- 普通后台子代理的转发 ask 有实测记录（`decidedBy{kind:"forwarded"}`）；原生 placed child（`machine:"local"`）的转发与自动批准**尚无实测**，实际可能落到对话框手批。因此不得声称 placed child 已自动批准，也不承诺自动通过；待独立查证。
- 主会话自身的 ask 不受 `on forwarded` 影响；不要用 `on`（无范围）放开自己，也不要写进任何配置文件。
- 原生 tab 在 run 结束后的普通交互阶段仍带着子代理标记；这段不该继承临时自动批准，所以**可见 run 结束后**用 `off forwarded` 或 `off agent <名称>` 关掉，或另开一个没有子代理标记的 Rex tab 处理交互。
- 现有公开服务没有 auto-approve setter，扩展拿不到开关；不要模拟键入、不要改第三方源码、不要伪造子代理身份。

## 6. 脚本与回滚

`scripts/` 现在只留 `rex-context.mjs`（只读坐标，`rex_loop action=context` 用它）：

```sh
bun "<rex-loop技能目录>/scripts/rex-context.mjs"
```

已删除（无活跃引用、已备份）：`rex-dispatch.mjs`、`rex-worktab.mjs`、`rex-layout.mjs`、`rex-repair.mjs`、`rex-report.mjs`、`receipt-check.mjs`、`receipt-protocol.mjs`、`wait-report.mjs`、`rex-probe.test.mjs` 及对应测试。派发、跟进、回执、登记、布局全部由 pi-subagents 原生负责，没有可回退的自建路径。

- 停止使用原生放置时，删掉 `machine` 字段回到后台 runner 即可；`PI_ORCHESTRATOR_REX_SESSION_SHIM=off` 只关 `REX_SESSION` 补齐。
- `REX_SESSION` 补齐是临时兼容层：上游 #3409（Rex 终端自带 `REX_SESSION`）发布后，按 `pi-orchestrator-rex/session-env.ts` 末尾条件删除。

## 7. 暂停、失败、恢复与退出

| 触发条件 | 主代理动作 |
|---|---|
| 用户叫停或改变范围 | 暂停受影响任务，保存状态后再按新范围安排 |
| 权限阻塞、启动失败或工具错误 | 停止受影响分支，记录错误、已有产物与资源状态并报告；未写入时如实说明 |
| 到期、预算耗尽或无下一步 | 保存检查点，说明未完成项，暂停循环 |
| 仅普通等待超时 | 核对状态和本阶段边界，不据此重启代理 |
| 上下文压缩、切换会话或接管 | 保存检查点，恢复时核对实际环境再继续 |

- 重试前须明确原因、权限依据与重复执行风险；新尝试用新报告路径，旧尝试的迟到回报不覆盖当前结果。
- 恢复：先读任务书与检查点，再核实实际资源与产物。后台与原生放置都先 `subagent({ action: "status", id })`，需坐标再用 `rex_loop` `action=context` 按完整 session 与 block ID 核实。
- 原生放置的 tab 归属分两层：宿主层看 `~/.pi/agent/pi-subagents/herdr-run-journal/<run id>.json`（绑定 Rex session，不绑定 Pi 会话），父会话层看本会话记录里的结构化 `subagent` 工具结果；两者都成立才可视为“本次自己启动的 tab”。`/reload` 或重开会话后据此对账，不因内存清空而重派，也不在残留 tab 旁再造。仍在工作的代理继续复用；状态未知时先核实。
- 退出限制：主代理退出前交代仍在跑的 subtask、停止条件与结果位置；未经约定的持续任务安全暂停。子代理不得向自己的 block 发送回报，阻塞时就地写报告后结束本轮。
- 主代理退出或断连后不自动唤醒；恢复靠重开或读检查点。

## 8. 跨独立 Pi 会话留言边界

受管子代理（后台或原生放置）的联络一律走 pi-subagents 原生通道，不用本节。要与**不是本任务派发的独立 Pi 主会话**联系时，须同时满足：

- 用户明确给出目标与留言意图；不自行推断、广播或群发。
- 使用宿主的许可通道；无可用通道时直接告知用户，不另寻路径。
- 发送前核实目标身份（会话/窗口 ID 或用户确认的标识），并确认目标空闲且输入为空；目标忙或输入非空时不发。
- 提交只是投递动作，不等于对方收到或处理；回报时区分“已提交”与“已确认送达”。

禁止用终端键入注入等方式绕过许可通道。
