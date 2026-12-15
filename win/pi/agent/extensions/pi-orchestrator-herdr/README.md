# pi-orchestrator-herdr（Windows 版）

Herdr 后端扩展：在**本机 hc 终端**内注册唯一工具 `herdr_loop`，五个固定动作
`context` / `status` / `dispatch` / `followup` / `rename`。与 mac 版同构；差异只在平台路径与 peer 启动方式。

## 与 mac 版的差异

| 项 | mac 版 | Windows 版 |
| --- | --- | --- |
| `hc` | `~/.local/bin/hc` | `C:\Users\smart\AppData\Local\Programs\herdr-core\hc.exe` |
| `herdr-app` | `~/.local/bin/herdr-app` | `C:\Users\smart\AppData\Local\Programs\herdr-app\herdr-app.exe` |
| peer 环境 | `/usr/bin/env PI_LOOP_ROLE=peer pi …` | `node.exe peer-launch.mjs pi-launcher.js …`（由启动器设 `PI_LOOP_ROLE=peer`） |
| 默认模型 | `magpie/auto/deepseek-flash` | `magpie/group/deepseek-flash` |

`taskDir` 双端同策：任意真实存在、可读可进入的绝对目录，不绑定项目也不设白名单根；报告与回执跟着 `taskDir` 落盘。

原因：Windows 没有 `/usr/bin/env`；`hc 0.1.23` 的 `run` 没有 `--env`（只有 `exec` 有）；
`pi.cmd` 依赖 PATH 里的 `node`。因此固定链路是「node → 固定启动器 → Pi 启动器」，全程参数数组，不经 shell。
（待办：hc 将来为 `run` 提供 `--env` 后，可删掉 peer-launch.mjs 简化为 `--env PI_LOOP_ROLE=peer pi …`。）

## 固定启动链（dispatch）

```
hc.exe run --bg --json --keep --name <hcName> --cwd <taskDir> --parent <本终端地址> -- \
  C:\Users\smart\scoop\apps\nodejs\current\node.exe \
  C:\Users\smart\Documents\github\dotfiles\win\pi\agent\extensions\pi-orchestrator-herdr\peer-launch.mjs \
  C:\Users\smart\.pi\agent\bin\pi-launcher.js \
  --auto-approve --name <role> --model <provider/model> --thinking <low|high|max> -- <首任务正文>
```

- 四项固定路径都在常量里，不经 PATH 解析；派发前逐个核对是否为文件，缺一个就返回 `spawn-failed`（`stage=preflight`，未创建终端）。
- `peer-launch.mjs` 只做两件事：把 `PI_LOOP_ROLE=peer` 放进子进程环境，把参数原样转交。它不解析任务正文，也不调 shell。
- `taskDir` 必须绝对、真实存在且可读可进入；不设项目白名单根。
- `rename` 只改已核验的本终端 tab 与自身 Pi 会话名；共享 tab（同 tab 多终端）只改 Pi 名，不动 tab；技术 ID 与终端都不重建。

## 环境与身份

- 只在 `HC_TERMINAL_ID` 匹配 `^t[0-9a-z]+$` 时注册；不在 hc 终端内、子代理进程、pi-subagents 桥子进程
  （`PI_SUBAGENTS_HERDR_BRIDGE=1`，工具集由上游桥设定）、`PI_LOOP_ROLE=peer`
  （peer 由通用扩展禁止递归）、Rex 与 Herdr 双标记（歧义）时，入口直接返回：零工具、零规则、零 CLI。
- `context`/`status` 用 `herdr-app ls` 与 `hc get --json` 双向核对 pane/tab/space/address/state/cwd；
  任一不符就停，不猜目标。`herdr-app` 不可用时返回 `app-unavailable`，不启动 GUI。
- 创建结果未知（超时、非 JSON、缺地址、name/parent/state 不符）记 `unknown` 并封锁后续 `dispatch`；
  只能 `context` 对账或人工核对后 `/reload`。不重派、不自行 kill。

## 选路规则

`before_agent_start` 从 Pi 实际 agent dir（`--agent-dir` / `PI_CODING_AGENT_DIR`，否则 `~/.pi/agent`）
下的 `skills\herdr-loop\SKILL.md` 读 `<!-- pi-orchestrator:herdr-routing:begin/end -->` 段。
段缺失、标记重复、空段或超长时不注入细则，改为注入一条带 `reason` 与 `source` 的诊断行。

PC 上 `~/.pi/agent/skills/herdr-loop` 是指向 `dotfiles\win\skills\herdr-loop` 的目录链接，
因此改技能即改规则来源，不需要重装扩展。

## 测试

```
node --test win\pi\tests\pi-orchestrator-herdr\herdr.win.test.mjs
```

离线：mock `exec` 与 `existsFile`，不启动 Pi、不发模型请求、不建终端。
另用 `hc exec` 与一次性 `hc run --rm --no-parent` 探针验证 argv 不经过 shell（测试报告里附输出）。

## 回退

删 `~/.pi/agent/extensions/pi-orchestrator` 与 `~/.pi/agent/extensions/pi-orchestrator-herdr` 两个链接即可
（真源文件留在 dotfiles）。只删 herdr 目录时 `herdr_loop` 消失，通用门控与策略照常。
