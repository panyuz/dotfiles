/**
 * pi-orchestrator-herdr — Herdr 薄适配层入口（提供 herdr_loop）。
 *
 * 入口按进程身份判定，不依赖终端环境变量：
 *   - 子代理/子进程（PI_SUBAGENT_CHILD=1、PI_ORCHESTRATOR_CHILD=1）→ 直接早退：
 *     不注册工具、不注入规则、不挂钩子；子代理只执行和回报
 *   - peer（PI_LOOP_ROLE=peer）→ 直接早退：执行侧不再派发
 *   - pi-subagents 原生放置的桥子进程（PI_SUBAGENTS_HERDR_BRIDGE=1）→ 直接早退：
 *     工具集由上游桥设定，不递归派发
 *   - Rex 标记存在（main 双环境歧义）→ 直接返回：不注册工具、不注入规则；Windows 不使用 Rex
 *
 * 交互主会话注册工具 + 注入规则；工具执行还要求 ctx.mode === "tui"。
 * 会话改名不是工具动作：主会话用一行脚本 `hc label $env:HC_TERMINAL_ID name="<名称>"`
 * 改名，与派发并行、非前置。本扩展只承担显式可见通道：dispatch/status/followup/stop
 * 全部经固定 hc.exe 执行。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHerdr } from "./herdr.ts";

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
  // 子代理/peer/桥子进程一律早退：不注册工具、不注入规则、不挂钩子。
  if (isRunnerProcess(env) || isPeerProcess(env) || isPlacedBridgeChild(env)) return;
  // Windows 不使用 Rex；存在 Rex 标记即不注册 Herdr，避免双后端争同一个入口。
  if (isRexSession(env)) return;

  // conflict 是执行端兜底：登记后若两侧标记同时成立，dispatch/followup/stop 一律拒绝。
  const runtime = registerHerdr(pi, { conflict: () => isRexSession(process.env) });

  // 选路规则只从 herdr-loop 技能的固定标记段取；来源不可读就写一条显式诊断，不给细则。
  pi.on("before_agent_start", async (event, ctx) => {
    const lines = event.systemPromptOptions?.promptGuidelines;
    if (!Array.isArray(lines)) return;
    const own = new RegExp(`^${GUIDELINE_TAG}\\[${ROUTING_KEY}\\] `);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (typeof lines[i] === "string" && own.test(lines[i])) lines.splice(i, 1);
    }
    // 仅在交互主会话注入规则；print/rpc/json 等非交互会话不注入。
    if (ctx.mode !== "tui") return;
    const section = runtime.routing();
    if (!section.ok) {
      lines.push(
        `${GUIDELINE_TAG}[${ROUTING_KEY}] Herdr 选路规则不可用（${section.reason}，来源 ${section.source}）：` +
          `本次不注入细则；委派默认走原生 pi-subagents，需要 Herdr 子终端时先修回 herdr-loop 技能固定段。`,
      );
      return;
    }
    for (const line of runtime.routingLines()) lines.push(`${GUIDELINE_TAG}[${ROUTING_KEY}] ${line}`);
  });
}
