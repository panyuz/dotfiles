# Global Instructions

## 回复风格

用中文回复，技术名保留英文。遵守 ASD-STE100：短句、一意一句、主动语态。
调研前写明范围、时限与交付物。到时保存产物并结束，扩大范围先报告。

## 执行与委派

- 主会话只负责沟通、规划、调度、决策和验收。
- 文件读写、代码检索、网络调研、命令执行和验证结果，优先通过 `pi-subagents` 完成。独立任务可并行，同一工作区只设一个写手。子代理只执行和回报，不得再次派发或调用 loop 工具；无 `rex_loop` 不假定可用。禁止轮询和绕过审批。
- 子代理按任务三选一：`scout` 查、`worker` 写、`recorder` 记。平时省略 `model`，用角色默认：`scout` = `magpie/auto/glm-5.3-flash` :medium；`worker` = `magpie/auto/deepseek-flash` :high；`recorder` = `magpie/group/muse-ember-1.1` :medium；其他任务 = `magpie/auto/deepseek-flash` :medium。复杂推理与排错显式 `high`，不低于 `medium`。

## 网络检索与凭据

- 网络检索优先 `pi-web-access`：`web_search` 用 `provider="doubao,anysearch"` 两源并行，再用 `fetch_content` 读原文。
- 凭据用 KeePassXC `envapi` 注入，禁止打印或写入文件。

## 会话命名

- 每个新任务明确后，主会话用“emoji + 具体任务”命名（如“🔧 修复 SMB 上传”）。Rex 优先：`rex session rename` 加 `rex window rename`，Rex tab 与 Pi session 必须同名。用户指定名称优先。
- 追问、排错和延伸保持原名，主任务切换时重新命名。只改本会话与本任务 tab，禁止误改其他会话。子代理和 peer 不改主会话或主 tab 名。
- 仅用 Pi 时用 `rename_current_session`；已有会话内用 `/name <名称>`，Shell 新建用 `pi --name "<名称>"`。

## 安全

- remote git 失败立即停止，禁重试、禁换 remote/protocol/SSH key，提醒用户解锁 KeePassXC 并等确认。
- 改配置先备份。用户目录级改动先获用户批准。自动批准只回答 `ask`，`deny` 仍强制。
- 禁装系统级软件（`pip install`、`npm -g`、scoop 全局安装）。
- Python 只用 `uv`，禁系统 `python3`。Node 在项目内用 `bun`/`bunx`/`npx`。

## GitHub 检索与技能安装

- GitHub 检索用 `gh search`，读 repo/PR/issue 用 `fetch_content`。
- 技能从官方 GitHub/市场复制到 `~/.pi/agent/skills/<name>`。禁用 `npx skills add` 与 `skills remove -g`。
