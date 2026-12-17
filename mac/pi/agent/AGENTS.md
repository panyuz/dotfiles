# Global Instructions

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物；到时保存产物并结束，扩大范围先报告。

## 执行与委派（软规则）

- 用户授权主代理在当前请求范围内主动使用 `pi-subagents`，无需逐次询问。委派不扩大操作权限。
- 主代理负责决策与验收。批量查读、琐碎执行和独立验证优先委派。独立调查可并行，已有上下文能回答时直接答。
- 顶层派发用 `async: true`。workflow 子步骤默认省略 `async`，在后台执行并等待最终结果。仅需启动回执时才给子步骤传 `async: true`。禁止 `async: false`、其他前台派发和绕过权限审批。
- 靠完成通知推进，不轮询。权限系统未就绪、派发失败或结果未知时，停止受影响的分支并报告，不盲重派、不静默换模型。
- 子代理只执行：收到任务后不再派发，也不调 loop；同任务单工作区单写手。
- 用户要求同屏或需现场接管时用 Rex（`rex_loop`）；后台能力不足时报告，不静默换后端。
- Rex 主会话任务明确后，核实当前主 tab 仍是默认名时用 `rex_loop` rename 同步命名（emoji + 简短任务概要，用户指定优先）；保留手动命名，子代理不动主 tab。

## 工具、验证与输出

- Pi 默认工具（`read`/`edit`/`write`/`bash`）+ `codemode`；检索用 `grep`/`find`/`ls`（fff override 模式接管 grep/find，工具名不变）。
- 先 `grep`/`find` 定位，再 `read`（`offset`/`limit`）按需读片段；工作区外用绝对路径；命令与测试用 `bash`。
- 按风险做足够检查，尽量复用已有证据；测试不替代实测。
- 改后只查/只展示相关 diff 或关键片段，不贴整文件；不复述已确认结论，只报变化与下一步。

## 安全

- 权限系统独立生效：自动放行只回答 `ask`，`deny` 强制，不绕过；改配置前先备份，系统级安装与 `$HOME` 级改动需用户批准。
- remote git 失败（含 push/pull/SSH）立即停止，禁重试、禁换 remote/protocol/SSH key，提醒用户解锁 KeePassXC 并等确认。
- 禁装系统级软件（`pip install`、`npm -g`、`brew install`）；Python 只用 `uv`（禁系统 `python3`）；Node 在项目内用 `bun`/`bunx`/`npx`。

## Unraid 文件传输（SMB）

`bun /Users/panyu/Documents/github/comtools/scripts/unraid-smb/unraid-smb.mjs up <本地路径…> [--to photodoc/<子目录>]`，下载 `down <share>/<路径>`，列目录 `ls`（细节见同目录 `README.md`）。凭据从 KeePassXC `unraid smb` 条目自动读。覆盖保护先比大小/mtime/sha256 再传，并发窗口仍可能覆盖；严格防覆盖时先向用户确认。

## Herdr-app 内命名

先用 `herdr-app ls` 核对当前 `HC_TERMINAL_ID`、tab ID 与子终端，再同步命名：

- 会话名用“emoji + 任务概要”（新建 `pi --name "📊 岗位入库"`，已有 `/name ...`），用户指定的名称优先；`hc run --name` 用合法技术名（1–32 位 `a-z0-9._-` 字母数字开头）；`hc label <ID> "where=<名称>"` 只标位置，不能代替显示名或改名。
- 已有 tab 用 `herdr-app do tab.rename --id <tabID> --name "<名称>"`（共享 tab 留主任务名，不为命名建 tab）；保留已有技术 ID，不为改名重建。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`；`/opt/homebrew/bin/gh` 禁重装，`gh` wrapper 从 KeePassXC `apienv/github` 注入 `GH_TOKEN`（不落盘）；读 repo/PR/issue 用 `fetch_content`；换 token 只改 KeePassXC。
- 安装技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`（按 `mac/omp/search-skills-deploy.md` 适配）；**禁用 `npx skills add` 与 `skills remove -g`**。
