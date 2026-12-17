# Global Instructions

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物；到时保存产物并结束，扩大范围先报告。

## 执行与委派（软规则）

- 主代理负责沟通、规划、调度、决策和验收。已有上下文能回答就直接答，必要时核验关键证据。
- 用户授权在任务范围内主动使用 `pi-subagents`。读写、命令、调研和验证默认后台委派。scout 查、worker 写、recorder 记。
- 独立调查可并行。完成靠通知，不轮询。子代理只执行和回报，不再派发。同一工作区只设一个写手。
- 禁止前台派发和绕过审批。失败或状态不明时停止受影响分支并报告。参数按需查 `subagent({action:"guide",options:{topic:"tool-reference"}})`。

## 工具、验证与输出

- Pi 默认工具（`read`/`edit`/`write`/`bash`）+ `codemode`；检索用 `grep`/`find`/`ls`（fff override 模式接管 grep/find，工具名不变）。
- 先 `grep`/`find` 定位，再 `read`（`offset`/`limit`）按需读片段；工作区外用绝对路径；命令与测试用 `bash`。
- 按风险做足够检查，尽量复用已有证据；测试不替代实测。
- 修改后核对实际差异。默认按文件概括改了什么、行为影响和验证结果。相同改动合并说，不贴原始 diff、命令输出或完整文件。用户要求或排错确有必要时只展示相关片段。
- 子代理默认只回传结论、变更摘要、证据位置和未解决项。大结果落盘，只需索引时用 `output` 和 `options.outputMode: "file-only"`。主代理按风险核验，不重复转述通知或读取整份日志。

## 安全

- 权限系统独立生效：自动放行只回答 `ask`，`deny` 强制，不绕过；改配置前先备份，系统级安装与 `$HOME` 级改动需用户批准。
- remote git 失败（含 push/pull/SSH）立即停止，禁重试、禁换 remote/protocol/SSH key，提醒用户解锁 KeePassXC 并等确认。
- 禁装系统级软件（`pip install`、`npm -g`、`brew install`）；Python 只用 `uv`（禁系统 `python3`）；Node 在项目内用 `bun`/`bunx`/`npx`。

## Unraid 文件传输（SMB）

`bun /Users/panyu/Documents/github/comtools/scripts/unraid-smb/unraid-smb.mjs up <本地路径…> [--to photodoc/<子目录>]`，下载 `down <share>/<路径>`，列目录 `ls`（细节见同目录 `README.md`）。凭据从 KeePassXC `unraid smb` 条目自动读。覆盖保护先比大小/mtime/sha256 再传，并发窗口仍可能覆盖；严格防覆盖时先向用户确认。

## 终端命名

Rex 主会话任务明确后同步命名，仅改默认名，保留用户命名。

### Herdr-app 内命名

先用 `herdr-app ls` 核对当前 `HC_TERMINAL_ID`、tab ID 与子终端，再同步命名：

- 会话名用“emoji + 任务概要”（新建 `pi --name "📊 岗位入库"`，已有 `/name ...`），用户指定的名称优先；`hc run --name` 用合法技术名（1–32 位 `a-z0-9._-` 字母数字开头）；`hc label <ID> "where=<名称>"` 只标位置，不能代替显示名或改名。
- 已有 tab 用 `herdr-app do tab.rename --id <tabID> --name "<名称>"`（共享 tab 留主任务名，不为命名建 tab）；保留已有技术 ID，不为改名重建。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`；`/opt/homebrew/bin/gh` 禁重装，`gh` wrapper 从 KeePassXC `apienv/github` 注入 `GH_TOKEN`（不落盘）；读 repo/PR/issue 用 `fetch_content`；换 token 只改 KeePassXC。
- 安装技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`（按 `mac/omp/search-skills-deploy.md` 适配）；**禁用 `npx skills add` 与 `skills remove -g`**。
