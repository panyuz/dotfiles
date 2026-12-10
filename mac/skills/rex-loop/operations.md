# Rex 操作细节

`rex-loop` 的按需参考，默认不读。执行坐标核对、同屏派发、复用与控制、通知发送或批量补收时，读对应节。

规则与流程见 [`rex-main-loop.md`](rex-main-loop.md)。本文件只放动态参数、失败分类和字面格式，不写布局算法，也不承担流程权威。

## 1. 坐标核对

```sh
bun "<rex-loop技能目录>/scripts/rex-context.mjs"
```

- 输出含 session、window、block 完整 ID 与当前 tab 布局。
- 退出码 4 表示服务器不可达，资源状态未知。脚本失败时停止依赖坐标的操作，按错误诊断。
- 需要脚本未覆盖的信息时，再查 Rex 原生命令。

## 2. pi-subagents 后台调用

```js
subagent({ agent: "recorder", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<更新 TODO.md 活页与检查点，≤150行>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
subagent({ agent: "scout", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<读取或调研任务，含报告和回执绝对路径>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
subagent({ agent: "worker", model: "magpie/auto/deepseek-flash:low", cwd: "<任务目录>", task: "<执行或文档写作任务（复杂推理才改 :high），含报告和回执绝对路径>", output: "<运行时产物绝对路径>", options: { outputMode: "file-only" } })
```

- `recorder` 配置了 `inheritProjectContext: false` 与 `inheritGlobalContext: false`；调用时必须在 `task` 中给出 `TODO.md` 绝对路径及本次完整变更事实（ID、路径、状态），不要写“按惯例更新”。
- `outputMode: "file-only"` 只保留文件引用。失败和保存错误仍保留常规输出。
- `cwd` 用独立任务目录。子代理不得再派发。

## 3. 同屏派发

```sh
bun "<rex-loop技能目录>/scripts/rex-dispatch.mjs" \
  [--session "<session:…>"] --main "<主代理block完整ID>" \
  --task-dir "<任务目录绝对路径>" --role "<职责>" \
  [--task-id "<任务编号>" --report "<报告绝对路径>"] \
  [--receipt "<回执绝对路径>" --attempt-id "A1"] [--thinking low|high|max] [--verify] \
  --task "<首任务，含报告与回执绝对路径>" \
  [--pane "<本任务已登记代理block>" …] \
  [--worktab "<本任务已登记工作tab>" …] \
  [--worktab-pane "<tab>=<pane>" …]
```

- 只传动态值：`--session` 可省略（Rex 1.0.1 无 `$REX_SESSION`，省略时自动调 `rex whoami --json` 解析），传主代理 block、任务目录、职责、首任务、本任务登记项。未登记的资源不传；脚本不按标签认领 tab。
- 比例、pane 顺序、锚点、满额后走工作 tab 还是新建 tab，全由脚本读实况布局计算。正文不复制这些步骤，也不手填锚点。
- 首任务自动附带 Rex 常用命令与可直接执行的 `rex-report.mjs` 单条命令；传入 `--receipt` 时自动附带 `--attempt-id`、`--receipt` 与 `--wait-safe`，让低思考模型一条命令完成原子写回执、安全等待与提交。**传 `--receipt` 时一并传 `--task-id` 与 `--report`**，否则 `--report` 默认落到 `<task-dir>/report-<task-id>.md`，易与 `reports/Txx-A1.md` 路径不一致。`--no-brief` 可关闭命令注入。
- 可选 `--verify`（搭配 `--verify-wait-ms`，默认 `2500`）在创建成功后自动等待并抓屏一次，输出 `verified` 预览，省去手动多跑一轮 `rex capture`。
- Pi 位置参数前固定插 `--`，以 `-` 开头的任务也不会被当旗标。任务以 `@` 开头时脚本拒绝（Pi 会当附件，任务静默丢失）。两者按参数数组传递，不经 shell 拼接。非 pi 程序不加 `--`、不加 `--name`、不附命令块；其任务以 `-` 开头时直接拒绝。
- 输出含 `mode`、`block_id`、`anchor`、`panes`、`capacity_left`、`next_action`、`focus`、`created[]`。出现修复时另有 `repaired.layout`（`mode`、`moves`、`resizes`、`revision_before`、`revision_after`）或 `repaired.zoom`。
- 布局偏差自动修复（默认 `--repair=auto`）：用户拖动边界或拖乱 pane 位置后，脚本在创建前把 tab 摆回目标形态。前提全部满足才修：单一 tiled 层、无缩放、实况 pane 集合与登记一致（一个 block 只属于一个 window，集合相等即含“pane 仍在目标 tab”）。每步重读实况；失败或状态不明立即停止，不重试、不重试创建、不关闭任何 pane。`--repair=ratio` 只改比例，遇结构不符拒绝；`--repair=shape` 允许重建结构，也修比例；`--repair=none` 不修，不符即报错。
- 用户明确指定自定义布局（例如 2x2）时默认尊重：派发加 `--repair=none`，并把布局与参数写入 `TODO.md`，不要每次重商。用户主动给出比例时用 `--ratios` 按用户要求传，不用默认值。
- 加 `--repair=none` 的 tab 偏离目标形态时，脚本报 `layout-mismatch` 并以退出码 1 停下：不修复、不创建，也不顺位到下一个工作 tab。出路只有三条：请用户改回；或这次临时允许修复；或主 tab 已有 4 pane（其形态不参与判定）时在已登记且形态正确的工作 tab 派发。
- 目标比例默认 2 pane 50/50；3 pane 50/50+50/50；4 pane 42% / 1/3 / 50%。用 `--ratios 0.42,0.34,0.5` 按层覆盖（从外到内），修复与创建后核对共用同一组值。
- 目标 tab 处于缩放态时，脚本默认先还原缩放再继续并在 `repaired.zoom` 记录；加 `--no-unzoom` 则直接拒绝。
- 默认进程参数为 `pi --name "🐙sub｜<职责>" --auto-approve --model magpie/auto/deepseek-flash --thinking low <首任务>`。复杂推理单用 `--thinking high`（或 `--arg --thinking --arg high`）覆盖，`--arg --model …` 覆盖模型。`--auto-approve` 让同屏 peer 会话及其子代理自动通过 ask 级审批，deny 仍拒绝。`requested` 是请求值；实际 provider/model/强度须在启动后核对。
- `--main-window W` 断言主代理 block 所在 tab。`-- /完整命令/` 可替换默认命令。

失败处理：

| 退出码 | code | 动作 |
|---|---|---|
| 0 | `ok` | 已创建并核对，登记坐标 |
| 1 | `usage`、`precheck`、`layout-mismatch`、`layout-repair-refused`、`layout-repair-incomplete`、`unregistered-pane`、`registered-pane-missing`、`label-conflict`、`duplicate-registration`、`cli-missing`、`timeout`、`rex-error`、`protocol-error`、`unknown-error` | 未创建。报 code 与实际布局，不重试。`layout-repair-refused` 表示前提不满足，未改动布局；`layout-repair-incomplete` 表示修复已发出但未达成，核对实况后再决定 |
| 3 | `resource-not-found` | 目标 block 或 window 不存在；记状态未知，不猜 |
| 4 | `server-unreachable` | 保留资源记录，报告状态未知 |
| 5 | `status-unknown` | 创建已发出、结果不明。保留已知 ID，按坐标核对实况，禁止重试与自动清理 |
| 6 | `needs-input` | 预留、未启用。出现时停下问用户 |

部署状态：脚本已随技能部署在 `scripts/`，与 `rex-layout.mjs`、`rex-worktab.mjs`、`rex-repair.mjs` 同目录；它导入这三个文件，不另建 `lib/` 副本。回报脚本 `rex-report.mjs` 也在同目录，独立运行。缺件或 `--help` 失败时停止同屏派发并报告缺件，不改用其它分割方式，也不手工推算比例与锚点。

## 4. 复用与运行控制

### 4.1 后台 run 操作

```js
subagent({ action: "status", id: "<run-id>" })
subagent({ action: "interrupt", id: "<run-id>" })
subagent({ action: "stop", id: "<run-id>" })
subagent({ action: "resume", id: "<run-id>", message: "<补充任务>" })
subagent({ action: "steer", id: "<run-id>", message: "<补充要求>" })
```

- `interrupt` 暂停运行中的 run。用 `status` 确认写入和子进程已停止，记录产物与状态后再交接写入权；状态不明时不交接。
- `stop` 终止 run，之后不能 `resume`。
- `resume` 复用可恢复的 run，沿用原 agent、model 与工具契约；每次 `resume` 后登记最新返回的 run ID。
- `steer` 给运行中的 run 补方向，不新建 run。

### 4.2 复用空闲 Rex peer pane

1. 抓屏核对目标仍是原 Pi 会话、处于空闲状态、输入框无草稿且无权限提示（任一不满足不发送）：

```sh
rex capture -s "<session:…>" -b "<peer_block>" --trim
```

2. 职责改变时先改名（`enter` 不可省）：

```sh
rex send -s "<session:…>" -b "<peer_block>" '/name 🐙sub｜<新职责>'
rex send-key -s "<session:…>" -b "<peer_block>" enter
```

3. 发送新任务（含四栏执行单及新的 `--task-id`/`--attempt-id`/`--report`/`--receipt` 回报命令；`enter` 不可省）：

```sh
rex send -s "<session:…>" -b "<peer_block>" "<任务指令>"
rex send-key -s "<session:…>" -b "<peer_block>" enter
```

## 5. 回报通知命令

只用于 Rex 同屏 peer。四项内容与字面格式见 [`rex-main-loop.md` 第 4 节](rex-main-loop.md)。

派发脚本已把下面这一条命令写进首任务。子代理照抄，只需换摘要与状态：

```sh
bun "<技能目录>/scripts/rex-report.mjs" --session "session:…" --block "block:…" \
  --task-id "<任务编号>" --status 完成|受阻|失败 \
  --summary "<一句摘要>" --report "<报告绝对路径>" \
  [--receipt "<回执绝对路径>" --attempt-id "A1" --wait-safe]
```

- 脚本支持 `--receipt` 在发送前原子写回执 JSON（符合 `receipt-protocol.mjs`），支持 `--wait-safe` 在发送前自动 `rex capture` 核对无权限弹窗与输入草稿、遇阻塞时按 `--wait-interval-ms`（默认 60000）只读等待至 `--wait-timeout-ms`（默认 600000）。
- `--status` 亦兼容 `reported|blocked|failed`；`--report` 路径上限 300 字符，超长直接拒绝不截断。
- 脚本先 `rex send`，成功后才执行 `rex send-key … enter`。分开手写两条命令时，漏掉 `enter` 会把文字留在输入框。
- 状态按本次实际结果填：完成 / 受阻 / 失败。报文为单个参数，不经 shell 拼接；全角竖线是分隔符，摘要和任务编号里不能出现。
- 机械核查：block 在该会话中，且目标 pane 有 `app:"pi"` 程序状态。未传 `--wait-safe` 时，输入框是否为空、是否有权限提示仍需自己 `rex capture`。
- `--dry-run` 只打印两条命令。`--force` 只跳过 Pi 状态核查；block 仍必须在会话中。
- 退出码：0 已发送并已按 enter；1 参数错误、回执写入失败或核查未过（未发送）；2 send 失败（未按 enter）；3 enter 未确认（文本已送出）；4 `--wait-safe` 等待超时（未发送，回执已保留）。
- 2 与 3 都是状态未知：先 `rex capture` 核对。文本还在输入框就只补一次 enter；文本已提交就不要重发。脚本不自动重试。
- 脚本缺失时才手发：`rex send -s … -b … '<四项报文>'` 后单独 `rex send-key -s … -b … enter`。`enter` 不可省。

## 6. 回执批量核对（按需入口）

脚本已随技能部署在 `scripts/`：`receipt-check.mjs`、`receipt-protocol.mjs`。对照测试用同目录现有 `wait-report.mjs`，不另存副本；缺件时按 [`references/rex-reports.md`](references/rex-reports.md) 的等待器补收，不得声称本节工具可用。

自检（两个环境变量必须显式给出，无默认值；fixture 放任务 `tmp/`，不写系统 `/tmp`）：

```sh
mkdir -p "<任务目录>/tmp/receipt-fixtures"
cd "<rex-loop技能目录>/scripts"
RECEIPT_TEST_TMP="<任务目录>/tmp/receipt-fixtures" \
WAIT_REPORT_MODULE=./wait-report.mjs \
bun test receipt-check.test.mjs
```

期望 13 pass / 0 fail。缺任一变量应失败，不应静默通过。

同屏派发自检（同样只用任务 `tmp/`）：

```sh
cd "<rex-loop技能目录>/scripts"
mkdir -p "<任务目录>/tmp/dispatch-fixtures"
DISPATCH_TEST_TMP="<任务目录>/tmp/dispatch-fixtures" bun test rex-dispatch.test.mjs rex-probe.test.mjs
bun rex-dispatch.mjs --help
```

部署后的用法（`receipt-check.mjs`）：
```sh
bun "<rex-loop技能目录>/scripts/receipt-check.mjs" \
  --expect <任务ID> <尝试ID> <回执绝对路径> [--expect …] \
  [--wait-ms N] [--report-root <报告根>] [--require-status reported]
```

- `--wait-ms`：1..60000，只等仍缺失的项。
- `--report-root`：只给报告范围提示，越界加 `warnings`，不拒绝。
- `--require-status reported`：把 `blocked`/`failed` 记为未通过（`ok:false`）。
- 输出一行 JSON：`ok`、`protocolComplete`、`taskCompletion`、`attention`、`summary`、`results[]`。只核对协议与元数据，不读报告正文。

四项语义（必读）：

1. `ok:true` 与退出码 0 只表示协议完整，不代表任务成功，也不代表验收。
2. `blocked` 与 `failed` 也是 `match` 与退出码 0；必须看 `attention` 与 `status` 并呈现，不得当成完成。
3. 需要闸门时加 `--require-status reported`，否则 `ok` 不能当通过条件。
4. `watch-error` 是通道问题，不是缺失；回执与报告的权限问题分属 `permission` 与 `report-unreadable`。

| state | 含义 |
|---|---|
| `match` | 回执有效、ID 匹配、报告存在可读；`blocked`/`failed` 也是 `match` |
| `missing` | 未等到回执；带 `--wait-ms` 且等待超时才带 `waited:true` |
| `watch-error` | 监听目录不存在或监听运行失败；不是缺失 |
| `permission` | 回执读取 EACCES/EPERM；报告的权限问题见 `report-unreadable` |
| `invalid-json`、`invalid-field`、`invalid-status`、`invalid` | 格式不合规，或不是普通文件 |
| `too-large` | 达到或超过 64 KiB |
| `id-mismatch`、`duplicate` | ID 不符，或同路径、同任务加尝试重复 |
| `report-missing`、`report-unreadable`、`report-not-file` | 报告元数据问题，含报告无权限 |

退出码：0 = 全部 `match`（含 `blocked`/`failed`，协议完整）；1 = 存在待处理或协议问题，或 `--require-status` 未满足；2 = 参数错误。

`late:true` 表示回执在本次 `--wait-ms` 等待窗口内迟到到达；按历史证据处理，不当新结果。核对结果不替代报告读取与验收。
