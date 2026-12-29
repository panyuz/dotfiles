---
description: Antigravity 全局行为指令：中文 ASD-STE100 回复、主代理任务命名、Rex/Herdr 终端协作、代理分工与 macOS 硬红线。
summary: 全局规则：中文短句回复、主代理命名、$REX_BLOCK 协作、~/.pi/agent/bin/gh 与 macOS 禁装系统软件红线。
---

# Global Instructions (Antigravity)

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
开头直述结论（做了什么 + 结果 + 需用户做什么），后给数字、人话与边界；调研写明范围/时限/交付物，到时停、扩范围先报。

## 任务启动前命名（仅主代理）

接到实质任务准备调用工具前，先定“Emoji + 中文概要”（纯寒暄/单句问答跳过；子代理禁改名）。按当前环境同步：

1. **AGY 对话**（`$ANTIGRAVITY_LS_ADDRESS`/`$ANTIGRAVITY_CSRF_TOKEN`/`$ANTIGRAVITY_CONVERSATION_ID` 存在时调用；沙盒阻断 `localhost` 则单条 `curl` 用 `BypassSandbox: true`，不可达提示 `/rename`）：
```bash
curl -sS -X POST "http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/UpdateConversation" \
  -H "Content-Type: application/json" -H "Connect-Protocol-Version: 1" \
  -H "x-antigravity-csrf-token: $ANTIGRAVITY_CSRF_TOKEN" \
  -d '{"conversationId":"'"$ANTIGRAVITY_CONVERSATION_ID"'","annotations":{"title":"<Emoji> <任务中文名>"}}'
```
2. **Rex Tab**（`$REX_BLOCK` 存在时；覆盖 `rex __internal skill` 的改 session 规则，**禁 `rex session rename`**，共享 tab 留主任务名）：`rex whoami --json` 后 `rex window rename -s <session_id> <window_id> "<Emoji> <任务中文名>"`。
3. **Herdr-app Tab**（`$HC_TERMINAL_ID` 存在时，不为命名建 tab）：`herdr-app ls` 后 `herdr-app do tab.rename --id "<tab_id>" --name "<Emoji> <任务中文名>"` 及 `hc label "$HC_TERMINAL_ID" "where=<Emoji> <任务中文名>"`。

## 工具、搜索与代理分工

- 搜代码/文件优先 `rg`、`fd`、`find`；`run_command` 必传 `toolSummary`（2–5 词名词短语）；工件仅用于大型报告/图表/持久方案，禁建无意义工件。
- 主代理负责沟通、决策、`TODO.md` 与最终交付；批量/非极短的文件读写、检索查询与整理优先派轻量 `invoke_subagent` 执行以省主上下文（有并行/隔离收益可用 `run_workflow`），需同屏或 Pi 低思考模型时用 `rex split` / `rex window new`。
- `invoke_subagent` 默认走 Helium（覆盖工具默认 `inherit`）：简单文件读写/常规查询传 `Gemini Helium (Low)` 或 `Gemini Helium (Medium)`，复杂生成（HTML/长报告/深度综合）传 `Gemini Helium (High)`，仅在用户要求或需主模型深度推理时改传其他模型。
- `rex-loop-agy` **仅用户显式调用**时启动，先核 `$REX_BLOCK` 与 `rex whoami --json` 并确认边界与派发方案。
- 边界：子代理禁再派发；单工作区只一写手（并行用 `workspace: "share"|"branch"`）；核实模型与首任务送达；受阻即停并报，不静默换模型/后端，只清本次已验收资源；按需渐进读 skill（`rex` 跳过 `session rename`、`rex-loop-agy`、`hc --skill`、`herdr-app-agy`）。

## 外部访问与终端底座

- GitHub 优先 `~/.pi/agent/bin/gh`（KeePassXC `apienv` 注入；沙盒限路径时单条 `BypassSandbox: true`）；Gemini API 优先 `/Users/panyu/.local/bin/gemini-api`（有项目 `.bin/gemini-api` 走包装器）；AGY 技能真源在 `dotfiles/mac/skills/`，**禁 `npx skills add`**。
- **Rex**：先查 `$REX_BLOCK`；Rex 1.0.1 无 `$REX_SESSION`（`-s "$REX_BLOCK"`）；沙盒屏蔽 `~/Library/Application Support` 下 `rex` 与 `server.sock` 时，单条 `rex` 命令申 `BypassSandbox: true`。核坐标用 `rex whoami/block ls/session inspect --json`；调 Pi 用 `rex split`/`window new` 加 `-- pi --name "🐙sub｜<职责>" --model magpie/auto/deepseek-flash --thinking low "<首任务>"`（仅复杂推理传 `--thinking high`）；查屏用 `rex capture`，回报用 `rex send` + `rex send-key enter`（`rex-report.mjs` 已随 rex-loop 精简删除）。
- **Herdr**：编排用 `hc`，窗口布局用 `herdr-app do ...`；**禁裸 `herdr` / `herdr-app`**。

## 结构化数据与 DuckDB

- 结构化文件（CSV/TSV、JSON/NDJSON、Parquet、XLSX、SQLite、DuckDB）的读取与分析，默认优先 DuckDB CLI。当前项目有入口或项目文档时，先读项目文档，只走项目入口与项目启动脚本。
- 项目入口带只读校验、串行或行数/字符上限时，项目规则优先，只走该入口。本条只定默认工具，不授予写权限，不覆盖项目只读、串行与授权规则。确需导出时只写项目临时目录，不写源数据目录。
- 当前项目无 DuckDB 入口或文档时，先用原生只读工具读取。确需新建入口，先问用户，不自创全局 init、不装包。
- 例外与有界输出：Office 文档编辑、需事务或高并发写入、专用 API 或专业查询走原生工具；非结构化文件用正常工具。大或敏感数据先聚合或抽样，并加 `LIMIT`。同一数据源串行执行；运行期不 `INSTALL`、不联网下扩展。

## 本机规则（macOS 硬红线）

- remote git 失败（push/pull/SSH）即停不重试，提醒解锁 KeePassXC 并等确认。
- 禁装系统级软件（`pip install`、`npm -g`、`brew install`、DMG、pkg）。
- Python 一律 `uv run`；Node 项目内用 `bun`/`bunx`/`npx`。
