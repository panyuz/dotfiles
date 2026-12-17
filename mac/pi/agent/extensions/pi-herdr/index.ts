/**
 * pi-orchestrator-herdr — Herdr 后端扩展（提供 herdr_loop）。
 *
 * 入口自行检测后端，非对应环境零副作用：
 *   - 不是本机 hc 终端（无 HC_TERMINAL_ID）→ 直接返回：不注册工具、不注入规则、不执行 CLI
 *   - 子代理进程 / peer 进程 → 直接返回（执行侧不再派发）
 *   - pi-subagents 原生放置的桥子进程（`PI_SUBAGENTS_HERDR_BRIDGE=1`）→ 直接返回：它不是主会话，
 *     工具集由上游桥设定，也不允许递归派发
 *   - Rex 与 Herdr 标记同时成立（双环境歧义）→ 直接返回：不注册工具、不注入规则、不执行 CLI；
 *     歧义由通用扩展在 /orchestrator status 里报出，选一侧环境后重开会话即可
 *
 * 本扩展与通用扩展（pi-orchestrator）、Rex 后端扩展（pi-orchestrator-rex）都不共享模块：
 * 三个目录可单独加载、单独删除。共享的只有字符串约定（工具名、`pi-orchestrator[...]` 规则前缀、
 * 会话状态 customType），由测试核对一致。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isHerdrSession, registerHerdr } from "./herdr.ts";

/** 规则行前缀：与通用扩展同名标记，key 不同，互不覆盖。 */
const GUIDELINE_TAG = "pi-orchestrator";
const ROUTING_KEY = "herdr-routing";

export function isRunnerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_SUBAGENT_CHILD === "1" || env.PI_ORCHESTRATOR_CHILD === "1";
}

/**
 * pi-subagents 原生放置（Rex/Herdr）的桥子进程。这里命中只会**少注册**一个工具，属于收紧；
 * 它自己的工具集由上游桥设定，也不允许递归派发。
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

export default function (pi: ExtensionAPI) {
  const env = process.env;
  if (isRunnerProcess(env) || isPeerProcess(env) || isPlacedBridgeChild(env)) return;
  if (!isHerdrSession(env)) return;
  // 双环境歧义：两侧入口都不注册、不注入，避免两个后端争同一个派发口。
  if (isRexSession(env)) return;

  // conflict 是执行端兜底：登记后若两侧标记同时成立，dispatch/followup 一律拒绝。
  const runtime = registerHerdr(pi, { conflict: () => isRexSession(process.env) });

  // 选路规则只从 herdr-loop 技能的固定标记段取；来源不可读就写一条显式诊断，不给细则。
  pi.on("before_agent_start", async (event, ctx) => {
    const lines = event.systemPromptOptions?.promptGuidelines;
    if (!Array.isArray(lines)) return;
    const own = new RegExp(`^${GUIDELINE_TAG}\\[${ROUTING_KEY}\\] `);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (typeof lines[i] === "string" && own.test(lines[i])) lines.splice(i, 1);
    }
    if (ctx.mode === "print") return;
    const section = runtime.routing();
    if (!section.ok) {
      lines.push(
        `${GUIDELINE_TAG}[${ROUTING_KEY}] Herdr 选路规则不可用（${section.reason}，来源 ${section.source}）：` +
          `本次不注入细则；用 herdr_loop action=context 自查，或补回 herdr-loop 技能固定段。`,
      );
      return;
    }
    for (const line of runtime.routingLines()) lines.push(`${GUIDELINE_TAG}[${ROUTING_KEY}] ${line}`);
  });
}
