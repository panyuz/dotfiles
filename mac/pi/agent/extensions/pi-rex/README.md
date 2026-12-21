# pi-rex — Rex 后端扩展

Rex 终端主会话的后端扩展：注册唯一工具 `rex_loop`（context / status / rename / enable / disable / layout），并挂 `tool_result`（子任务自动命名）与 `tool_call`（同屏准入门）两个钩子。只依赖 node 内置模块与 `rex` CLI；非 Rex 环境零副作用（不注册工具、不注入规则）。

## 同屏准入（默认关闭）

`machine: "local"` 的 pi-subagents 原生放置会把子代理开到本 Pi 所在终端的可见 pane。该路径默认拒绝：

- 准入门挂在 `tool_call` 上，派发**前**拦截：`subagent` / `subagent_workflow` 入参带 `options.machine: "local"` 且本 tab 未 enable 时返回明确错误，不启动任何子代理。普通后台派发（无 `machine` 或非 `local` 值）与管理/控制/查询动作不经任何探测，直接放行。
- `rex_loop({action: "enable"})` 显式开启**当前 tab**，成功回报「同屏已启用」；`disable` 只关本 tab，回报「同屏已关闭」。enable/disable 不操作窗口布局。
- 状态是复合键：**Pi session id + Rex session + window + 主 block**（enable/disable/guard 都经 `identity()` 用 whoami 与 `REX_BLOCK` 逐字核验后取坐标）。多个 Rex tab 可并行同屏、互不影响；新 tab 默认关闭；reload / 新会话回到默认关闭（fail-closed，进程内存储，不落盘、不读全局文件或环境开关）。
- peer / 子代理进程不加载本扩展；enable/disable 动作内再做 `PI_LOOP_ROLE=peer` 兜底拒绝。准入状态只能由本扩展的 enable/disable 动作写，不从文本、技能加载或子代理调用推断。

启用后 `machine: "local"` 走 pi-subagents 原生 placement（pane、桥接、steer/stop、回报归上游），再用 `rex_loop({action: "layout", run: <本会话 run id>})` 并排：主 pane 40%、右列最多 3 个等分、放置前惰性回收已终态的本会话 pane。

## 覆盖范围与已知边界

- 0.91 schema 里 `machine` 在 `subagent` / `subagent_workflow` 的 `options` 中（`src/extension/core-tools.js` 的 `LAUNCH_OPTION_KEYS` / `WORKFLOW_OPTION_KEYS`）；workflow 的 `options.machine` 会成为全部子代理的默认（`workflowChildDefaults`）。`subagent` 的 `tasks[]` 与 workflow 内部审批工具 `subagent_launch` 的入参都没有 machine 字段，天然不命中门。
- 门控只看工具调用入参。**agent 文件 frontmatter 的 `machine`**（`agentConfig.machine`）与 workflow 脚本内 `runs.run(key, {machine: "local"})` 的每子代理 machine 不经过工具入参，准入门观察不到，需要靠 agent 审核约束（见测试与维护说明）。

## 测试

```sh
node --test mac/pi/tests/pi-rex/consent-gate.test.mjs   # 准入门：默认拒、后台放、enable/disable、跨 tab、peer
node --test mac/pi/tests/pi-rex/*.test.mjs              # 全套（含 layout / reclaim 回归）
```
