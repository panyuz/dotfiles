# Global Instructions

## 兜底路由（未装或 `/orchestrator off` 时生效）

`pi-orchestrator` 每轮注入编排策略、权限与 `async` 约束；本段只在扩展缺失或关闭后使用，不重复那些细则。

1. **主会话只编排**：文件读写、命令、查证与修改默认派 `pi-subagents` 后台（`scout` 查、`worker` 写、`recorder` 记 TODO）；已有上下文能回答就直接答，用户当场指示优先。
2. **子代理只执行**：收到任务后不再派发，也不调 loop；单工作区单写手。
3. **同屏**：仅用户明确要求或必须现场接管才用 loop（Rex 用 `rex_loop`，Herdr 用 `herdr_loop`）；联网、复杂度、时长与多步依赖都不触发。后台能力不足时报告，不静默换后端。
4. **交付**：结论、证据、风险、产物优先；短结果原生回传并给证据定位，大结果写任务目录报告与回执。失败或结果未知不盲重派、不静默换模型。
5. **权限**：自动放行只回答 `ask`，`deny` 仍强制，不绕过；改配置前先备份，系统级安装与 `$HOME` 级改动需用户批准。

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物；到时保存产物并结束，扩大范围先报告。

## 工具、验证与输出

- 先 `grep`/`find`（限目录、类型与数量，核对精确命中），再用 `read`（`offset`/`limit`）按需读片段；工作区外用绝对路径；专用工具不足时才用 `bash`（命令与测试除外）。
- 按风险做足够检查，尽量复用已有证据；测试不替代实测。异步任务靠通知推进，不轮询。
- 改后只查/只展示相关 diff 或关键片段，不贴整文件；不复述已确认结论，只报变化与下一步。
- **Unraid 文件传输（SMB）**：`bun /Users/panyu/Documents/github/comtools/scripts/unraid-smb/unraid-smb.mjs up <本地路径…> [--to photodoc/<子目录>]`，下载 `down <share>/<路径>`，列目录 `ls`（细节见同目录 `README.md`）。凭据从 KeePassXC `unraid smb` 条目自动读。覆盖保护先比大小/mtime/sha256 再传，并发窗口仍可能覆盖；严格防覆盖时先向用户确认。

## Herdr-app 内命名

先用 `herdr-app ls` 核对当前 `HC_TERMINAL_ID`、tab ID 与子终端，再同步命名：

- 会话名用“emoji + 任务概要”（新建 `pi --name "📊 岗位入库"`，已有 `/name ...`），用户指定的名称优先；`hc run --name` 用合法技术名（1–32 位 `a-z0-9._-` 字母数字开头）；`hc label <ID> "where=<名称>"` 只标位置，不能代替显示名或改名。
- 已有 tab 用 `herdr-app do tab.rename --id <tabID> --name "<名称>"`（共享 tab 留主任务名，不为命名建 tab）；保留已有技术 ID，不为改名重建。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`；`/opt/homebrew/bin/gh` 禁重装，`gh` wrapper 从 KeePassXC `apienv/github` 注入 `GH_TOKEN`（不落盘）；读 repo/PR/issue 用 `fetch_content`；换 token 只改 KeePassXC。
- 安装技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`（按 `mac/omp/search-skills-deploy.md` 适配）；**禁用 `npx skills add` 与 `skills remove -g`**。

## 本机规则（macOS）

- remote git 失败（含 push/pull/SSH）立即停止，禁重试、禁换 remote/protocol/SSH key，提醒用户解锁 KeePassXC 并等确认。
- 禁装系统级软件（`pip install`、`npm -g`、`brew install`）；Python 只用 `uv`（禁系统 `python3`）；Node 在项目内用 `bun`/`bunx`/`npx`。
