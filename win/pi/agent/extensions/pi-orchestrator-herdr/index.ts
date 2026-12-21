/**
 * pi-orchestrator-herdr — Herdr 薄适配层入口（提供 herdr_loop）。
 *
 * 入口按进程身份判定，不依赖终端环境变量：
 *   - 子代理/子进程（PI_SUBAGENT_CHILD=1、PI_ORCHESTRATOR_CHILD=1）→ 仅注册 tool_call 拦截：
 *     阻断递归派发与 loop 工具，不注册工具/规则/会话钩子
 *   - peer（PI_LOOP_ROLE=peer）→ 仅注册 tool_call 拦截：执行侧不再派发，也不得改名
 *   - pi-subagents 原生放置的桥子进程（PI_SUBAGENTS_HERDR_BRIDGE=1）→ 仅注册 tool_call 拦截：
 *     工具集由上游桥设定，不允许递归派发或改名
 *   - Rex 标记存在（main 双环境歧义）→ 直接返回：不注册工具、不注入规则；Windows 不使用 Rex
 *
 * 交互主会话由工具执行 ctx.mode === "tui" 与 before_agent_start 的 ctx.mode 进一步限定。
 * 本扩展只做 rename 启动门、规则注入、context 只读核对、身份边界与 tool_call 启动门拦截；
 * 原生 subagent/subagent_workflow/subagent_launch 在 rename → context 前拦截，完成后要求显式
 * async:true；hc 动作全部经固定 hc.exe 执行。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { RECURSIVE_DISPATCH_TOOLS, processIdentity, registerHerdr } from "./herdr.ts";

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
  const identity = processIdentity(env);
  if (identity !== "main") {
    pi.on("tool_call", async (event) => {
      if (!RECURSIVE_DISPATCH_TOOLS.has(event.toolName)) return;
      return {
        block: true,
        reason: `herdr-loop: 本进程是 ${identity}，只做执行、不再递归派发或调用 loop 工具。直接用自己的工具完成工作。`,
      };
    });
    return;
  }
  // Windows 不使用 Rex；存在 Rex 标记即不注册 Herdr，避免双后端争同一个入口。
  if (isRexSession(env)) return;

  // conflict 是执行端兜底：登记后若两侧标记同时成立，dispatch/followup/stop/rename 一律拒绝。
  const runtime = registerHerdr(pi, { conflict: () => isRexSession(process.env) });

  // 选路规则只从 herdr-loop 技能的固定标记段取；来源不可读就写一条显式诊断，不给细则。
  pi.on("before_agent_start", async (event, ctx) => {
    runtime.onBeforeAgentStart(event as { messageType?: unknown }, ctx);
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
          `本次不注入细则；用 herdr_loop action=context 自查，或补回 herdr-loop 技能固定段。`,
      );
      return;
    }
    for (const line of runtime.routingLines()) lines.push(`${GUIDELINE_TAG}[${ROUTING_KEY}] ${line}`);
  });
}
