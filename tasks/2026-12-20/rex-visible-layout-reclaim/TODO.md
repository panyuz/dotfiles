# rex-visible-layout-reclaim — 进度与验收

日期：2026-12-20
范围：Rex 同屏布局（主 40% + 右侧最多 3 个上下等分）与惰性 pane 回收（完成保留、下次 dispatch 腾位）。

## 状态：测试全绿，验收通过

- `bun test mac/pi/tests/pi-rex/`：100 pass / 0 fail
- `bun test mac/skills/rex-loop/scripts/rex-layout.test.mjs`：4 pass / 0 fail
- `bun build --no-bundle mac/pi/agent/extensions/pi-rex/rex.ts`：通过
- `git diff --check`：clean（无空白错误）

## 追加修复：layout 的 unregistered-run 放置竞态（2026-12-20 下午）

- 现象：`machine: "local"` 原生放置后 journal 由上游异步写盘；layout 若在写盘前到达，误报 `unregistered-run`。
- 修复（`rex.ts`，只处理 `unregistered-run`，不动其它失败码）：
  - `readParentBinding` 新增 `localRuns`：按 `toolCallId` 配对 assistant 消息里结构化的 `toolCall arguments`，复用 `child-label.ts` 的 `isLocalPlacement` 判定 `machine: "local"`；配不上或 arguments 缺失时不算 local（fail closed）。
  - `actionLayout` 在 `resolveJournalRunId` 返回 `unregistered-run` 时，仅当「父绑定可核验 + 该 run 由本会话 machine:local 启动」（调用方给完整日志名时剥 `_` +16hex 后比对）才有限短重试：固定 500ms 间隔重读 journal，最多 4 次，总等待约 2 秒（`JOURNAL_WAIT = { attempts: 4, intervalMs: 500 }`，真实时序实测 2011ms）。
  - journal 出现后走原有双重归属检查（父绑定 + journal + 实况 ownership）；仍未出现则原样报 `unregistered-run`，不猜、不移动。`ambiguous-run` / `journal-invalid` / `ownership-mismatch` / foreign run / 父绑定不可核验均不重试。
  - `RexRuntimeOptions.journalWait` 供离线测试注入 sleep 与参数。
- 回归测试（`rex.test.mjs`，新增 7 项）：journal 立即存在不等待、第一次缺失后出现（重读命中后继续 move + 双重归属）、完整日志名同样能等、始终缺失（4 × 500ms 后原样报）、foreign run（非本会话 / 非 machine:local / 无 ctx）不重试、ownership-mismatch 仍拒绝、`readParentBinding.localRuns` 只收 machine:local 结构化 toolCall。
- 备份：`tmp/rex.ts.bak-20261220-144404-journal-retry`、`tmp/rex.test.mjs.bak-20261220-144404-journal-retry`、`tmp/TODO.md.bak-20261220-144404-journal-retry`。

## 本次 worker 修改

- `mac/pi/tests/pi-rex/layout-flow.test.mjs`：修复 `parentCtx` mock（`getBranch` 改为函数，匹配 `rex.ts:297` 的 `typeof getBranch === "function"` 检查）；修正模拟器保真问题：
  - `session inspect` 渲染每个 run 的独立 tab；`rex move` 后源 tab 消失（单 pane 移出）
  - `runningRuns` 写 `state:"running"` 的 status.json（与真实 pi-subagents 一致）
  - 每个 harness 独立 temp root（run id 确定性，共享根导致终态跨测试泄漏）
  - 迟派发 run 经 `h.place()` 进入实况与 program_status；终态 status 改在 buildThree 后写入（保住「下一次 dispatch 才回收」的测试意图）
- 陈旧断言随新规格更新（均先备份到 `tmp/`）：
  - `rex.test.mjs`：`checkRatio` 默认 50 → 60（主 40%）
  - `entry-hook.test.mjs`：选路规则 4 行 → 5 行（新增自动命名边界行）
  - `rex-layout.test.mjs`：旧几何（主 50%/.42）→ 主 40%；每次 split 后 resizePlan 调回
- 生产修复（测试暴露的真实问题）：`rex.ts` `REX_ROUTING_LINES[3]` 202 字符 > 200 契约，缩短为 193。

## 验收要点（对照用户要求）

1. 主 40%、右侧最多 3 个上下等分：`rex-geometry.mjs` MAIN_SHARE=0.4 / RIGHT_MAX=3；测试断言 main=0.4、每 pane=0.2 ✅
2. 惰性回收只在下一次 machine:local dispatch（layout）前发生：`reclaimFinishedPanes` 仅 `rex.ts:747` 调用，tool_result 钩子只改名不回收 ✅
3. 完成后保留 pane：0→1→3 全程零 close ✅
4. unknown/foreign/running 不回收：foreign-pane 拒绝、status-missing / state:running / program:running 一律 kept ✅
5. 回收幂等：pane 已消失跳过；`closeAndVerifyPane` inspect gone（退出码 3）即幂等成功；close 失败一次即报不重试 ✅
6. 未操作真实 Rex/Herdr 窗口、未改第三方包、未远程 git、未提交 ✅

## 未验证边界 / 已知问题

- 全仓 `bun test` 另有 1 个与本任务无关的既有失败：`mac/pi/tests/pi-orchestrator/index.test.ts`「herdr 固定段指向 AGENTS 命名规则」（HEAD 版本即失败，属 herdr-loop 边界，未动）。
- 真实 Rex 实况（真机 move/resize/close、Rex 实际 ratio 语义）未验证——所有测试基于叶子级布局树模拟器。
- 独立空终端路径（`rex-layout.mjs --panes`）只测了模拟 execFile 注入，未真跑。
- `child-launch.ts` / launcher bin 未在本任务测试面内，仅确认不被 reclaim 路径引用。

## 备份

`tmp/`：layout-flow / rex / entry-hook / rex-layout 四个测试文件的修改前副本（时间戳后缀，未覆盖）。
