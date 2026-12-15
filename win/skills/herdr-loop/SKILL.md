---
name: herdr-loop
description: Windows 的 hc 长任务循环，可选本地 herdr-app 窗口操作。子代理以文件回报，主代理拆分、验收并维护 TODO。仅在用户调用时使用。
disable-model-invocation: true
---

# Herdr Loop（Windows）

用户明确调用本技能时，授权在当前任务范围内派发。子代理不得再派发。主代理负责设计、纠偏和验收；长任务交给 `hc` 中的交互式代理。需要短小辅助任务时可用 `pi-subagents`，先读其 skill；不混用等待机制。

派发 `pi-subagents` 时用 `label` 写 2–4 个中文词的任务名（可按角色：调研/实现/复核），直接、并行、workflow 都传；`label` 只进状态数据的子步骤与 TUI 任务明细行，不改子会话名（仍是路由名），也不用文件名当标签。

用户指定模型优先。默认 `magpie/group/deepseek-flash`，不用 `magpie/auto/deepseek-flash`。简单执行用 `--thinking low`；复杂调研或排错按需提高。启动后核实实际模型与思考强度；footer 不证明上游参数或速度。启动失败或模型不可用时停止并报告，不换模型或 CLI。

## 0. 自动选路（扩展读取的固定段）

`pi-orchestrator` 扩展在 delegate 主会话里读取本段标记，作为本机 Herdr 侧唯一的选路规则。扩展未安装、本段缺失、标记重复或超长时，扩展不注入本段；此时按本文件其余章节与 `hc` 原生流程执行，不报错也不伪造调用。

<!-- pi-orchestrator:herdr-routing:begin -->
- `HC_TERMINAL_ID` 有值时，需人工接管、跨主机或长循环的执行走 `herdr_loop`；工具未注册时改用本文件的原生 `hc` 流程。
- 3 分钟内、只读调研用后台 `subagent` scout；单点文件增删改与短文档用后台 `worker`；`TODO.md` 活页用 `recorder`。
- `herdr_loop` 只有五个动作：`context` 核坐标、`status` 看 peer 与报告、`dispatch` 派同机 peer、`followup` 向本次已建 peer 发一条文本、`rename` 改当前已核验 tab 名并同步本 Pi 会话名。
- 先 `context` 再 `dispatch`；`taskDir` 用任意真实存在、可读可进入的绝对目录，报告与回执写在该目录内，不绑定项目。记下返回的 `report` 与 `receipt` 路径，用 `status` 或 peer 主动回报推进，不循环 `hc wait`。
- peer 只执行与回报，不再派发；`blocked` 要问用户，不加 `--force`。
- 只跟进本次确认创建的 peer；创建结果未知时先 `context` 对账，不重派。
<!-- pi-orchestrator:herdr-routing:end -->

## 计划与命名

- 先读 `hc --skill`，参数用 `--help` 核对；涉及窗口时读 `herdr-app --skill`，命令清单用 `herdr-app commands`。先用 `$HC_TERMINAL_ID` 和 `hc get` 核实主代理完整地址。
- `hc` 与 `herdr-app` 已装在本机（`hc 0.1.23`、`herdr-app 0.1.21`，均在 `%LOCALAPPDATA%\Programs\` 下）。安装不等于可用：先用 `herdr-app status` 与 `herdr-app ls` 确认有运行中的窗口。失败时只走 `hc`，不启动、重启或假设 GUI 可用，也不声称已改名或已接管。
- 主代理会话名用“emoji + 任务概要”。用会话改名工具，无法使用时请用户改名；不向自身终端发送 `/name`。仅在目标窗口所在机器核实 tab ID 后，才可重命名专属 tab。共享 tab 保留整体名称；不为改名新建窗口或重启代理。peer 与主代理同一规则：peer 显示名只在启动时由 `pi --name` 给定，peer 不改 tab 名或窗口名；tab 名只由主代理在专属 tab 上改。
- 窗口操作只改显示层：`herdr-app do tab.rename --id <tabID> --name "<名称>"`；需不抢焦点新建 tab 时加 `tab.new --focus false`；需人工查看或处理 `blocked` 时用 `terminal.keep --terminal <完整地址> --place right|down|tab` 拉出同屏，处理完用 `terminal.park --terminal <完整地址>` 退回后台。参数以 `--help` 为准，地址用 `hc get` 核实，不按焦点猜测。
- 在项目任务目录建立或续用 `TODO.md`。记录目标、写入范围、验收标准、阶段时限、依赖、任务、完整终端地址、模型、思考强度、产物和下一步。无用户时限时不自行设定到期停止。历史可移至 `logs/events.md`。
- `TODO.md` 同时只有一名写手。可委派已配置的 recorder；须提供绝对路径与确切事实。主代理交出写入权后，待写手停止才收回。

## 派发

1. 先查 `hc templates`；无合适模板时启动交互式 Pi。按可并行且互不干扰的任务数派发。同一目录只设一名写手。编辑或 clone 仓库前检查路径、origin 和 dirty 状态。
2. 先写好 `brief.md` 与报告目录。写明输入、允许写入的路径、具体任务、验收方法、止损条件、报告路径和回报通道。权限阻塞、依赖缺失或启动失败时保存报告并停止。
3. 子进程用 `hc run --bg`。首任务放在启动参数中；禁止 `pi -p`、`--print`。Pi 必须加 `--auto-approve`，其后紧跟另一个选项；该开关只自动批准本会话的 `ask`，不覆盖 `deny`。禁止行为写入任务书或权限规则。
4. 每个子进程必须显式 `--cwd <绝对路径>`，不依赖当前目录或父 shell 位置。父地址用已核实的完整地址；子代理只回报给父地址，不用自身 `$HC_TERMINAL_ID`。
5. 默认不加 `--keep` 或 `--outlive-parent`；仅用户明确要求时使用（`hc 0.1.23` 下 `--keep` 支持 Pi 的 OSC 7577 崩溃/重启后自动拉起；Windows 需非提权 core、用户目录下私有状态目录与 PowerShell）。模板启动核查 `first_message.sent`；直接启动时核查首任务、状态、实际模型与思考强度，记入 TODO。不要把缺失字段当作已送达。

```powershell
$taskDir = "C:/path/project/tmp/_session/task/nga"
$parent = $env:HC_TERMINAL_ID
if (-not $parent) { throw "缺少父终端地址" }
hc run --bg --name forum-nga --cwd $taskDir `
  pi --auto-approve --name "🔎 NGA 调研" --provider magpie --model group/deepseek-flash --thinking low `
  "@$taskDir/brief.md" "执行任务书；先写报告，再向 $parent 汇报；不派发子代理。"
```

`hc --name` 是 1–32 位 ASCII slug；Pi 显示名用“emoji + 任务概要”。路径用 `C:/…` 正斜杠形式，含空格时整体加引号。命令在 PowerShell 中跑，不要用 bash 语法或 `&&`。

### 工具入口 `herdr_loop`（仅在已注册时）

- 主会话没有 `read`、`bash` 且 `herdr_loop` 已注册时，用该工具代替手拼命令。未注册时用上面的原生 `hc`、`herdr-app` 流程。本机已随 dotfiles 部署 `pi-orchestrator` 与 `pi-orchestrator-herdr`（`~/.pi/agent/extensions/` 目录链接）；注册与否以会话内实况为准。
- 固定动作 `context`、`status`、`dispatch`、`followup`、`rename`。参数只有 `action`、`role`、`task`、`taskId`、`attemptId`、`thinking`、`model`、`taskDir`、`terminal`、`text`、`name`；没有命令、argv 或任意路径字段。
- `dispatch` 固定 argv：`hc run --bg --json --keep --name <slug> --cwd <taskDir> --parent <地址> -- node peer-launch.mjs pi-launcher.js --auto-approve …`。不传 `--no-notify`：peer 退出或 `blocked` 提示是本轮回报通道的一部分。
- `rename` 只改已核验的当前 tab 与本 Pi 会话名；共享 tab 只改 Pi 名；技术 ID 与终端不重建。
- `taskDir` 是任意真实存在、可读可进入的绝对目录（含仓库外与带空格路径），不设项目白名单根；报告与回执跟着 `taskDir` 落盘，不绑定某个项目。
- 坐标不一致、非本次登记 peer、创建结果未知：按返回的 `instruction` 处理，不绕过、不重派。
- 与 `rex_loop` 完全独立，不共用脚本、技能或登记表，也不互换参数。本机不装 Rex。

## 回报与等待

报告文件是持久依据。子代理把结论、证据、验收结果和改动清单写入指定文件。并发或需防漏收时，另原子写入回执 `receipts/<任务编号>-<尝试ID>.json`，包含 `taskId`、`attemptId`、`status`（`reported|blocked|failed`）和 `reportPath`。派发时在 TODO 记录当前尝试与路径；重试用新 ID 和路径。

同机任务落盘后，以 `hc send <主代理地址> "任务编号｜状态｜摘要｜报告绝对路径"` 通知。发送失败时保留文件，在本轮最终回复写明原因；不反复重发。汇报后结束本轮，保持代理存活，不自行接新任务。

跨机派发先确认反向通信。`hc machine ls` 列出已配置主机；本机当前未配置主机。没有反向通道时，任务书明确只写文件；主控机在状态通知或同步收尾时用 `hc file read --on <machine> <绝对路径>` 读取。未验证通知可靠时，不承诺自动唤醒或补收。

主代理派发后处理独立工作和用户消息，不持续等待或轮询。支持消息唤醒的交互会话可结束本轮，收到通知后继续。结束本轮不等于退出 Pi；子进程默认随父进程退出。

仅当当前步骤依赖结果且需同步收尾时用 `hc wait`：多子进程用 `--children any`，单个依赖指定完整地址，需要全部结果用 `--children all`。单次工具调用最多一次 `hc wait`，超时不超过 60 秒；不循环 `hc wait`，不用 `sleep` 或 `Start-Sleep` 轮询。`reason=message` 后结束工具调用以接收消息。普通 timeout 是检查点，不自动续等。

慢构建、测试或 CI 可用 `hc run --bg`。需要检查输出时不加 `--rm`；等待后用 `hc read` 读取，验收后清理。仅不需保留输出时按需加 `--rm --no-notify`。

## 复用与事件处理

复用前检查 TODO、完整地址、Pi 会话、上一轮状态和输入框。一个代理同一时间只执行一个任务。目标改变时改显示名；同任务补充或返工不必改名。`idle` 时可用 `hc send --if idle`；`done` 时确认轮次结束且输入框安全，再用普通 `hc send`。`--if idle` 不匹配 `done`。改名后核实，再更新 TODO 并发任务；无法安全改名时记录原因，可沿用旧名。

不向 `working`、`blocked`、`error` 或状态不明的代理发改名或新任务。不用 `--force`、键鼠或 `hc keys` 绕过阻塞或用户草稿。`hc send` 返回 `started:false` 时先 `hc read`；只有确认存在未提交输入，才按手册提交，不盲目重发。

- 收到通知或发现报告：核对任务、当前尝试、状态、路径和产物；旧回执不算当前结果。
- 轮次结束但无报告：核实状态与输出，代理可接收时只要求补报。
- `blocked`：读取原因并询问用户。`error`、异常退出或启动失败：保存状态并报告，不自行重启或替换。
- `timeout` 不是完成。`done` 和子代理自报完成也不是验收通过。

## 验收与结束

主代理读取报告和实际产物，并运行必要验证。高影响、难恢复、跨组件或有争议的结果，按授权另派独立代理核对；无法执行时记录阻塞。只有工作完成、验证通过、主代理验收且 TODO 记录证据后，才勾选任务。未通过时把缺口交回原代理。

调研报告按需提供原文短引文、URL、日期、版本及读取范围。搜索片段不等于全文；核查后续是否解决。图文冲突须标明，结论不得超出证据。GB2312 网页可用 Node `TextDecoder('gb18030')`，不静默添加依赖。

用户询问状态时简短答复后继续，除非要求停止。仅用户要求或确认的阶段时限到期时暂停，并保存下一步。恢复时读取 TODO、报告和回执，核实终端后复用。主代理退出前暂停并交接；只有用户明确要求才安排子代理继续或使用 `--outlive-parent`。

全部验收后报告产物路径。只清理本次创建且已验收的终端，保留用户既有终端。不承诺跨重启自动恢复或继续危险操作。
