# Global Instructions

## 执行与委派（软规则）

- 主代理负责沟通、规划、调度、决策和验收。已有上下文能回答就直接答，必要时核验关键证据。
- 用户授权在任务范围内主动使用 `pi-subagents`。读写、命令、调研和验证默认后台委派。scout 查、worker 写、recorder 记。
- 独立调查可并行。完成靠通知，不轮询。子代理只执行和回报，不再派发。同一工作区只设一个写手。
- 禁止前台派发和绕过审批。失败或状态不明时停止受影响分支并报告。参数按需查 `subagent({action:"guide",options:{topic:"tool-reference"}})`。

- 自动批准只回答 `ask`，`deny` 仍强制。改配置先备份。系统级安装与用户目录级改动先获用户批准。

## 回复风格（最高优先级）

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物；到时保存产物并结束，扩大范围先报告。

## 工具、验证与输出

- 先 `grep`/`find`（限目录、类型与数量，核对精确命中），再用 `read`（`offset`/`limit`）按需读片段；工作区外用绝对路径；专用工具不足时才用 shell 工具（PowerShell）。
- 按风险做足够检查，尽量复用已有证据；测试不替代实测。异步任务靠通知推进，不轮询。
- 修改后核对实际差异。按文件概括变更、行为影响和验证结果。只在用户要求或排错需要时展示相关片段。子代理回传结论、证据位置和未解决项，大结果落盘。

## Herdr-app 内命名

先用 `herdr-app ls` 核对当前 `HC_TERMINAL_ID`、tab ID 与子终端，再同步命名：

- 会话名用"emoji + 任务概要"（新建 `pi --name "📊 岗位入库"`，已有 `/name ...`），用户指定的名称优先；`hc run --name` 用合法技术名（1–32 位 `a-z0-9._-` 字母数字开头）；`hc label <ID> "where=<名称>"` 只标位置，不能代替显示名或改名。
- 已有 tab 用 `herdr-app do tab.rename --id <tabID> --name "<名称>"`（共享 tab 留主任务名，不为命名建 tab）；保留已有技术 ID，不为改名重建。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`；读 repo、PR、issue 正文用 `fetch_content`。
- 安装技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`；**禁用 `npx skills add` 与 `skills remove -g`**。

## 本机规则（Windows）

- 工具链经 scoop 管理（git、gh、uv、bun 均在 scoop shims）；remote git 失败（含 push/pull/SSH）立即停止，禁重试、禁换 remote/protocol，等用户确认。
- 不擅自安装系统级软件（含 scoop 全局安装与 `npm -g`），先问用户；Python 用 `uv`，Node 在项目内用 `bun`/`bunx`/`npx`。
