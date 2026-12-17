---
name: herdr-loop
description: Mac 侧 hc 与 herdr-app 长任务循环（支持本机与 --on 远控 Windows 等主机，默认 magpie/auto/deepseek-flash）。子进程写文件落盘并主动回报驱动，主代理负责设计、验收并用 TODO 活页推进。
disable-model-invocation: true
---

# Herdr Loop（macOS / 跨机）

仅在用户明确调用时执行，可附任务书或已有 `TODO.md` 路径。

主代理负责设计、拆分、纠偏与验收；可复用、需现场接管或用户明确要求同屏的执行交给 `hc` 终端中的快速模型。联网、复杂度、时长与多步依赖不触发同屏；短平快、只读调研（`scout`）、`TODO.md` 记录（`recorder`）与短文档写作按需调用 `pi-subagents`（先读 `pi-subagents` skill，不混用等待机制）。

派发 `pi-subagents` 时用 `label` 写 2–4 个中文词的任务名（可按角色：调研/实现/复核），直接、并行、workflow 都传；`label` 只进状态数据的子步骤与 TUI 任务明细行（Herdr 侧边栏展开时也可见），不改子会话名（仍是路由名）、启动回执前缀与常驻栏，也不用文件名当标签。

## 0. 自动选路（扩展读取的固定段）

`pi-herdr` 后端扩展（原 `pi-orchestrator-herdr`；通用门控 2026-12-16 已退役）在主会话读取本段标记，作为 Herdr 侧唯一的选路规则；段缺失、标记重复或超长时扩展不注入，只留 `herdr_loop` 工具自带的说明。

<!-- pi-orchestrator:herdr-routing:begin -->
- Herdr 终端（`HC_TERMINAL_ID` 有值）里，只有用户明确要求同屏，或必须现场接管（人工处理 `blocked`、必须用远端主机执行）时才走 `herdr_loop`；普通后台工作派 `subagent`，不用 Rex 的 `rex_loop`，也不调用 `rex` 脚本。
- `herdr_loop` 只有五个固定动作：`context` 核坐标、`status` 看 peer 与报告、`dispatch` 派同机 peer、`followup` 向本次已建 peer 发一条文本、`rename` 改当前已核验 tab 名并同步本 Pi 会话名。
- 命名与共享 tab 同全局 AGENTS「Herdr-app 内命名」：主任务明确或切换后先 `context` 核 tab，再 `rename` 把当前 tab 与本 Pi 会话同步命名为 emoji + 任务概要（用户指定名优先）；共享 tab 只改本会话名、不改 tab；技术 ID 与终端不重建。
- 先 `context` 再 `dispatch`；`taskDir` 用任意真实存在、可读可进入的绝对目录，报告与回执写在该目录内，不绑定 comtools。之后记下返回的 `report` / `receipt` 路径，用 `status` 或 peer 主动回报推进，不循环 `hc wait`。
- peer 只执行与回报，不再派发；`blocked` 要问用户，不加 `--force`。
- 只跟进本次确认创建的 peer；创建结果未知时先 `context` 对账，不重派。
<!-- pi-orchestrator:herdr-routing:end -->

## 1. 授权、模型与思考档位

- 用户明确调用本技能即授权在当前任务范围内派发；授权不扩展到无关任务或子代理再派发。
- 用户指定模型优先。Mac 默认模型 `magpie/auto/deepseek-flash`（注意 `thinkingLevelMap` 仅支持 `low`/`high`/`max`，`off`/`minimal`/`medium` 均为 `null`）：确定性执行、`scout` 与 `recorder` 默认 `--thinking low`；仅复杂推理或深度排错显式升 `--thinking high`（必要时 `max`）。
- 不可用或启动失败时停止并报告，不静默换模型或 CLI；启动后核实实际 provider、model 与思考强度。

## 2. 命名、GUI 隐显与 TODO

按 Mac 全局 `AGENTS.md` 同步命名：先用 `herdr-app ls` 核对 `$HC_TERMINAL_ID`、tab ID 与 pane ID，不按焦点猜测。

- 显示名用“emoji + 任务概要”（例如 `🔧 远端构建排错`），用户指定的名称优先。delegate / strict 主会话用 `herdr_loop` 的 `rename` 同步当前 tab 与本 Pi 会话名；手工会话用 Pi 会话改名（`rename_current_session` 或请用户 `/name`）加 `herdr-app do tab.rename --id <tabID> --name "<名称>"`。
- 共享 tab 保留主任务名：同 tab 有多个终端时只改 Pi 会话名，不改 tab。peer 与主代理同一规则：peer 的显示名只在启动时由 `pi --name <role>` 给定，peer 不改 tab 名；tab 名只由主代理在专属 tab 上用 `rename` 改。`hc label <ID> "where=<名称>"` 只标位置，不能代替显示名或改名。
- `hc run --name` 只用合法技术名（1–32 位 `a-z0-9._-`，字母数字开头）；保留已有技术 ID 与 tab ID，不为改名建 tab 或重启代理。
- **按需同屏隐显（`herdr-app 0.1.21`）**：后台子代理默认不建 GUI tab。需要人工查看或处理 `blocked` 时，用 `herdr-app do terminal.keep --terminal <地址> --place right|down|tab` 拉出同屏；处理完用 `herdr-app do terminal.park --terminal <地址>` 退回后台。需不抢焦点建可见 tab 时用 `tab.new --focus false`。

在项目任务目录建立或续用 `TODO.md` 活页（≤ 150 行），历史流水归档到 `logs/events.md`。优先委派轻量 `recorder`（`magpie/auto/deepseek-flash:low`）维护 `TODO.md`（它不继承上下文，调用时须给 `TODO.md` 绝对路径与确切事实）；未启用时由主代理直接维护。

```markdown
# 任务目标
范围 / 机器 / cwd：
验收标准：
阶段时限：
主代理终端 / 显示名 / tab ID：

## TODO
- [ ] 任务｜地址（含 machine/tX） / 显示名 / 技术名｜实际模型 / 思考强度｜报告与回执路径｜状态或阻塞

## 交接
下一步：
```

## 3. 派发执行

先读 `hc --skill` 与 `herdr-app --skill`；参数以 `--help` 为准。

- 先查 `hc templates`，无合适模板再直启交互式 `pi`；必加 `--bg`，禁 `pi -p`/`--print`。
- Pi 子进程加 `--auto-approve`（仅本次覆盖 `ask`，`deny` 仍拒），且 **`--auto-approve` 后必须紧跟另一个选项**（如 `--name`），防止吞掉任务或 `@brief.md`。
- 需要宿主重启或崩溃后自恢复的长任务，可加 `--keep`（`hc 0.1.23` 支持 Pi 的 OSC 7577 自动拉起）；需父退出后继续运行仅在用户明确要求时加 `--outlive-parent`。
- 任务书、返工书和目标报告父目录先落盘再引用；首任务放启动参数直传，不在启动中补发。
- **四栏执行单**（写入 `brief.md`）：1. **范围与边界**（只读路径、唯一可写目录）；2. **确切动作**（具体命令、脚本或修改点）；3. **机器验收**（1 条验证命令及期望）；4. **止损红线**（遇权限/弹窗、缺依赖或连续报错 2 次立即停止，写报告以 `受阻` 回报）。
- **慢命令解耦**：构建、测试、CI 用 `hc run --bg --rm --no-notify --name <slug> "<cmd>"`，避免阻塞主代理自身 shell 工具。

```bash
parent_terminal="$HC_TERMINAL_ID"
[ -n "$parent_terminal" ] || { echo "缺少父终端地址"; exit 1; }
hc run --bg --keep --name worker-a --cwd "$task_dir" \
  pi --auto-approve --name "🔎 模块分析" --model magpie/auto/deepseek-flash --thinking low \
  "@$task_dir/brief.md" "执行任务书；先写报告与回执文件，再向 $parent_terminal 主动回报；禁止再派发子代理。"
```

- 模板启动核查 `first_message.sent`；直启 `pi` 用 `hc get` 与 `hc read` 核对首任务送达、working/turn 状态及实际模型与思考强度。同一目录同时只设一个写手。

### 3.5 工具入口 `herdr_loop`（delegate / strict 主会话）

主会话没有 `read` / `bash` 时用扩展工具 `herdr_loop`，不要手拼命令。它固定 argv、不经 shell：

| 动作 | 固定命令 | 关键返回 |
| --- | --- | --- |
| `context` | `herdr-app ls` + `hc get <HC_TERMINAL_ID> --json` | 核验过的 space/tab/pane、本次已登记 peer、规则段状态 |
| `status` | 自身 `hc get` + 每个已登记 peer 的 `hc get` | peer 状态、报告/回执是否落盘、下一步建议 |
| `dispatch` | `hc run --bg --json --keep --name <slug> --cwd <taskDir> --parent <地址> -- /usr/bin/env PI_LOOP_ROLE=peer pi --auto-approve --name <显示名> --model <模型> --thinking <档位> -- <任务+回报要求>` | 地址、`report` / `receipt` 路径、已登记列表 |
| `followup` | `hc send --json --if idle <地址> <文本>` | 是否发出；失败不重发 |
| `rename` | `herdr-app do tab.rename --id <已核验tabID> --name <名称>` | 改后复查的 tab 名、是否共享 tab、Pi 会话命名结果 |

- 参数只有 `action`、`role`、`task`、`taskId`、`attemptId`、`thinking`、`model`、`taskDir`、`terminal`、`text`、`name`；没有命令、argv 或任意目标字段。
- `dispatch` 的 `taskDir` 是任意真实存在、可读可进入的绝对目录：可在项目任务目录外（写作库、仓库外目录、临时目录），含空格也原样传给 `--cwd`；报告与回执跟着 `taskDir` 落盘，不绑定 comtools。
- 坐标不一致、taskDir 不是可用绝对目录、非本次登记的 peer、创建结果未知：一律拒绝并按返回的 `instruction` 处理。
- 同机可见放置优先用 pi-subagents 原生能力：`subagent({ …, async: true, options: { machine: "local" } })` 在 Herdr pane 内自动开后台 tab，原生 steer/interrupt/stop 与完成通知管理（查证自 pi-subagents 0.90.0 文档与源码；hc/Core 裸终端不支持该放置，未实测）。
- 本工具与 Rex 的 `rex_loop` 完全独立：不共用脚本、技能或登记表，也不互换参数。
- `dispatch` 不传 `--no-notify`：peer 的退出/`blocked` 提示会作为输入到达本会话，这是回报通道的一部分。

## 4. Mac 远控 Windows / 跨主机（`--on <machine>`）

1. **连通与环境预检**：先跑 `hc machine ls` 核对目标机（如 `panpc`）连通性与 `hc` 版本；若为远端 Linux，留意 `! stops at logout` 告警（必要时提示运行 `sudo loginctl enable-linger -- <user>`）。
2. **远程命令与文件工具**：远端派发用 `hc run --bg --on panpc --cwd <远端路径> ...`（返回地址为 `panpc/tX`）；短查询用 `hc exec --on panpc`；读写远端报告与配置一律用 `hc file read|write|edit --on panpc`，**严禁用本机文件工具直接操作远端路径**。
3. **跨机回报通道分流**：
   - **情形 A（Mac 控制 `panpc` 子代理）**：若 `panpc` 未配置回连 Mac 的 `hc machine`，子代理无法执行 `hc send` 到 Mac 地址。此时**以远端磁盘报告/回执文件为唯一回报真源**：Mac 侧通过 `hc` 系统退出/状态通知或按需 `hc ls --table` / 单次 `hc wait` 感知 turn 结束后，用 `hc file read --on panpc <远端报告路径>` 读取验收。
   - **情形 B（在 Mac `herdr-app` 中直接操控 `panpc` 上的主代理 Pi）**：由 `panpc` 上的 Windows 主代理加载并使用 `win/skills/herdr-loop`（默认 `magpie/group/deepseek-flash`）做同机派发与 `hc send` 唤醒；Mac 侧只负责 `herdr-app` 窗口 tab 命名与 `terminal.keep`/`terminal.park` 展示接管。

## 5. 回报驱动、复用与改名

### 5.1 主动回报与文件落盘驱动（默认不 wait）

**默认推进模式为“派发 → 更新 `TODO.md` → 结束本轮等待唤醒”**。严禁把 `hc wait` 当作默认推进循环，严禁循环执行 `hc wait --timeout 60`。

- **子进程双步收尾（先落盘、再推送）**：
  1. **文件回报（必做）**：先将完整结论、证据与验证输出写入指定报告文件（推荐 3 行结论 + 实测验收输出 + 变更清单，长日志落 `logs/`）。多任务并发或防漏收时，另原子写入回执 JSON（`receipts/<任务编号>-<尝试ID>.json`，含 `taskId`/`attemptId`/`status: "reported"|"blocked"|"failed"`/`reportPath`），重试换新 `attemptId`。
  2. **主动推送（同机可达时必做）**：确认落盘后执行 `hc send <主代理明确地址> "子代理回报｜<任务编号>｜完成/受阻/失败｜<简短摘要>｜<报告绝对路径>"`。若 `hc send` 失败或属单向跨机通道，保留报告与回执文件，在自身最终回复写明状态、摘要、报告路径与原因后结束本轮。
  3. 正常执行不逐步报进度；汇报后结束本轮保持存活，不自行开启下一任务。
- **`hc wait` 严格限定场景**：仅用于 1. 非代理慢命令（`hc run --bg --rm --no-notify`）；2. 异常补收/失联排查（先查磁盘报告/回执与 `hc ls --table`/`hc get`，确认仍在跑且本轮必须同步拿到结果时）；3. 单向跨机通道本轮同步收尾。
- **`hc wait` 硬规则**：单次工具调用最多 1 个 `hc wait`（批等用 `--children all`），严禁循环或 `sleep`；返回 `reason=message` 立刻结束工具调用接收消息；普通 `timeout` 后先查磁盘文件与独立工作，无事则结束本轮等待唤醒，不再续等。

### 5.2 复用与改名

先查 `TODO.md` 中空闲代理，核对 `hc get` 与 `hc read` 确认是原 Pi、上一轮已结束、输入框无用户草稿且无弹窗后，优先使用 `hc send --if idle`：

1. 目标改变时先改名：`hc send --if idle <地址> '/name <emoji 新职责>'` 并核实显示名（禁止对 `working`/`blocked`/`error` 代理发 `/name`，不用 `--force`）。
2. 发送新任务（含新任务编号、attemptId、报告/回执路径）：`hc send --if idle <地址> "<任务指令>"`。
3. 返回 `started:false` 先 `hc read` 核对，不盲目重发；`hc send` 会等待用户草稿（`draft_wait` 默认约 60s），变慢时先核实草稿。

## 6. 事件、分级验收与收尾

| 事件 | 主代理动作 |
|---|---|
| 收到 `<hc>` 推送或发现磁盘新报告/回执 | 按任务编号核对 `TODO.md`，读取报告与实际产物并验收 |
| 兜底 `wait` 返回 `timeout` | 检查磁盘报告/回执与独立工作；无事则结束本轮等主动回报，不重发不重启 |
| `reason=message` | 立即结束工具调用以接收消息 |
| 轮次结束但无报告无回执 | `hc get` + `hc read` 核实；空闲时用 `hc send --if idle` 只要求写文件并补报 |
| `blocked` | 读阻塞原因并询问用户（必要时用 `herdr-app do terminal.keep` 拉出接管），不用 `--force` |
| `error` / 异常退出 / 启动失败 | 保存状态并报告用户；未确认前不重启或替换 |

- **分级验收**：低风险任务由执行代理自检，主代理读报告与产物验收；高影响、跨组件或结论有争议的任务另派独立代理验收。
- **完成判定（四条同时成立）**：1. 实际工作完成且产物可读；2. 完成适用等级验证；3. 主代理验收最终报告；4. `TODO.md` 已记完成与证据。派发成功、自报完成、终端 `done`、`wait` 超时或上下文压缩均不算完成。
- **暂停与清理**：仅在用户要求或用户确认的阶段时限到期时暂停并写好交接；恢复时先读 `TODO.md`、磁盘报告/回执与 `hc ls --table`。全部验收后报告产物路径，只 `hc kill` 与 `hc rm` 本次自建且已验收的终端，保留既有用户终端。
