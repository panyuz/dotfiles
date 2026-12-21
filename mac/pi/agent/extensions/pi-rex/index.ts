/**
 * pi-orchestrator-rex — Rex 后端扩展（提供 rex_loop）。
 *
 * 入口自行检测后端，非对应环境零副作用：
 *   - 没有 Rex 标记（REX_BLOCK / REX_SESSION / PI_REX_SESSION）→ 直接返回：
 *     不注册工具、不注入规则、不执行 CLI、不读 Rex 坐标
 *   - 子代理进程 / peer 进程 → 直接返回（执行侧不再派发）
 *   - pi-subagents 原生放置的桥子进程（`PI_SUBAGENTS_HERDR_BRIDGE=1`）→ 直接返回：它不是主会话，
 *     工具集由上游桥设定，也不允许递归派发
 *   - Rex 与 Herdr 标记同时成立（双环境歧义）→ 直接返回：不注册工具、不注入规则、不执行 CLI；
 *     歧义由通用扩展在 /orchestrator status 里报出，选一侧环境后重开会话即可
 *
 * 另挂两个钩子：
 *   - `tool_result`（`child-label.ts`）：本会话以 `machine: "local"` 启动原生子任务后，
 *     把上游默认的 `subagent-<run 尾 8 位>` tab 与同一 pane 的标签改成 `🐙sub <label>`。
 *     它只看结构化 launch 数据与放置 journal，不读 task 正文，不覆盖人工改名，不动主 tab。
 *   - `tool_call`（同屏准入门）：subagent / subagent_workflow 入参带 `machine: "local"` 时，
 *     要求本 tab 先 `rex_loop({action:"enable"})`（默认关闭，状态按 Rex session+window+主 block
 *     与本 Pi session 复合绑定）；未启用就 block，普通后台派发不受影响。
 *
 * 本扩展与通用扩展（pi-orchestrator）、Herdr 后端扩展（pi-orchestrator-herdr）都不共享模块：
 * 三个目录可单独加载、单独删除。共享的只有字符串约定（工具名、`pi-orchestrator[...]` 规则前缀、
 * 会话状态 customType），由测试核对一致。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { applyRexChildLauncher } from "./child-launch.ts";
import { REX_ROUTING_LINES, registerRex } from "./rex.ts";

/** 规则行前缀：与通用扩展同名标记，key 不同，互不覆盖。 */
const GUIDELINE_TAG = "pi-orchestrator";
const ROUTING_KEY = "rex-routing";

/** 本机 hc 终端地址形式：只用来判断双环境歧义，不参与 Rex 自身判定。 */
const LOCAL_ADDRESS = /^t[0-9a-z]+$/;

export function isRunnerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_SUBAGENT_CHILD === "1" || env.PI_ORCHESTRATOR_CHILD === "1";
}

/**
 * pi-subagents 原生放置（Rex/Herdr）的桥子进程。只按上游变量判定：这里命中只会**少注册**
 * 一个工具、不补环境，属于收紧，不构成放宽权限；该进程也不应再递归派发。
 */
export function isPlacedBridgeChild(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_SUBAGENTS_HERDR_BRIDGE === "1";
}

export function isPeerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_LOOP_ROLE === "peer";
}

export function isRexSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PI_REX_SESSION || env.REX_SESSION || env.REX_BLOCK);
}

export function isHerdrSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return LOCAL_ADDRESS.test(String(env.HC_TERMINAL_ID ?? "").trim());
}

export default function (pi: ExtensionAPI) {
  const env = process.env;
  if (isRunnerProcess(env) || isPeerProcess(env) || isPlacedBridgeChild(env)) return;
  if (!isRexSession(env)) return;
  // 双环境歧义：两侧入口都不注册、不注入，避免两个后端争同一个派发口。
  if (isHerdrSession(env)) return;

  // Rex 同屏原生子代理以 --auto-approve 启动：消除 ask 弹窗，deny 仍拒绝。
  // 只在 Rex 主会话设（早退条件已排除子代理/peer/桥子进程/Herdr/非 Rex）。
  // 普通后台子代理走 in-process SDK、Herdr 子代理由 herdr daemon 启动，均不经过
  // PI_SUBAGENT_PI_BINARY 解析，不受影响。wrapper 侧再验子进程 env：须同时有
  // 原生 placed bridge 标记与 Rex 会话标记才注入，否则原样启动。
  // 回滚：PI_REX_CHILD_AUTO_APPROVE=off。
  applyRexChildLauncher(env);

  // conflict 是执行端兜底：两侧标记同时成立时，layout 与其它 Rex 动作一律拒绝。
  const runtime = registerRex(pi, { conflict: () => isHerdrSession(process.env) });

  // 原生 placed 子任务的自动命名：只看结构化 launch 数据，返回值不影响工具结果。
  pi.on("tool_result", (event) => {
    try {
      runtime.children.schedule(event.toolName, event.input, event.details);
    } catch {
      // 命名只是可读性，任何异常都不影响原生放置、工具结果与后续控制。
    }
  });

  // 同屏准入门（前置，不是事后 layout 才拒）：subagent / subagent_workflow 的入参带
  // `machine: "local"` 时，要求本 tab 先 rex_loop({action:"enable"}）——默认拒绝，
  // 错误里写明启用方法；普通后台派发（无 machine 或非 local）不经任何探测，直接放行；
  // subagent_launch 是 workflow 内部审批接口（入参无 machine 字段），按现有审批逻辑，不在此拦。
  // 状态由 runtime.guard 经 whoami 核验的 Rex session+window+主 block 与本 Pi session 复合绑定。
  pi.on("tool_call", async (event, ctx) => runtime.guard(event.toolName, event.input, ctx));

  // 选路规则是本扩展自己的常量（不读技能文件、不调用任何脚本）。
  pi.on("before_agent_start", async (event, ctx) => {
    const lines = event.systemPromptOptions?.promptGuidelines;
    if (!Array.isArray(lines)) return;
    const own = new RegExp(`^${GUIDELINE_TAG}\\[${ROUTING_KEY}\\] `);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (typeof lines[i] === "string" && own.test(lines[i])) lines.splice(i, 1);
    }
    if (ctx.mode === "print") return;
    for (const line of REX_ROUTING_LINES) lines.push(`${GUIDELINE_TAG}[${ROUTING_KEY}] ${line}`);
  });
}
