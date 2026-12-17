/**
 * subagent-launch-guard — 最小安全 hook。
 *
 * 背景：2026-12-16 停用通用门控 pi-orchestrator（三模式/工具白名单/委派提示一并退场）后，
 * 其派发前权限门里「workflow 子代理只拦前台」的保护随之消失：
 * workflow 子步骤显式 `async: false` 会落成父进程内的前台子会话，
 * 不加载环境扩展，pi-permission-system 的 ask/deny 在该子会话内不生效。
 * pi-subagents 现有配置无法等价替代（forceTopLevelAsync 只管 depth-0；
 * 原生 permissions 只管子会话内工具调用；permission 扩展对扩展类工具的匹配值坍缩为 "*"，
 * 看不到入参里的 async 字段）。
 *
 * 本扩展只做一件事：对 workflow 子代理启动审批工具 `subagent_launch` 的 tool_call，
 * 在两类情况下拒绝（其余工具一概不碰，也不改活动工具集、不注册命令）：
 *   1. 本会话没有可验证的 pi-permission-system 就绪信号（fail-closed，沿用原门语义）；
 *   2. 调用明确要求前台（`async: false`，或防御性地带 `clarify: true` / `foregroundOnly: true`）。
 * 省略 `async` 走 pi-subagents 后台 runner + workflowAwaitAsync，正常放行；`async: true` 同。
 *
 * 与 pi-subagents 的契约：每个 workflow 子代理启动前，pi-subagents 会以嵌套工具调用
 * `subagent_launch`（入参含 workflowRunId/key/agent/task/cwd/model/async 等）跑完整
 * tool_call 链，block 即该子代理不启动（workflows.md「Approving workflow children」）。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** pi-permission-system 的公共广播通道（包内 PERMISSIONS_READY_CHANNEL）。 */
const PERMISSIONS_READY_CHANNEL = "permissions:ready";

/** 只拦 workflow 子代理审批这一个工具名。 */
export const SUBAGENT_LAUNCH_TOOL = "subagent_launch";

export type PermissionEvidence = "ready" | "unverified" | "absent";

/**
 * 子代理 / peer / 放置桥子进程一律不装 hook：它们不派发，且放置桥的工具集由上游桥
 * 精确设定，本进程任何多余拦截都可能破坏上游核对。约定与 pi-orchestrator 相同。
 */
export function isChildLikeProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PI_SUBAGENT_CHILD === "1" || env.PI_ORCHESTRATOR_CHILD === "1") return true;
  if (env.PI_LOOP_ROLE === "peer") return true;
  if (env.PI_SUBAGENTS_HERDR_BRIDGE !== undefined) return true;
  return false;
}

/**
 * 调用是否明确要求前台。只认顶层字段；`async` 省略时真实默认值
 * （agent.defaultAsync / asyncByDefault / workflowAwaitAsync）在入参里看不到，
 * 不作为前台证据 —— 这与原 pi-orchestrator 的 workflow-child 门一致。
 */
export function requestsForegroundLaunch(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const record = input as Record<string, unknown>;
  if (record["async"] === false) return true;
  if (record["clarify"] === true) return true;
  if (record["foregroundOnly"] === true) return true;
  return false;
}

/**
 * 纯决策函数：返回拒绝理由（string）或 undefined（放行）。
 * evidence 非 ready → 全部拒绝（fail-closed）；ready 下只拦前台。
 */
export function evaluateSubagentLaunch(input: unknown, evidence: PermissionEvidence): string | undefined {
  if (evidence !== "ready") {
    const detail =
      evidence === "unverified"
        ? "收到的 permissions:ready 广播没有 sessionId，定位不到本会话，无法证明 deny 规则会生效"
        : "本会话没有收到 pi-permission-system 的 permissions:ready 信号，无法证明 deny 规则会生效";
    return (
      `subagent-launch-guard: ${detail}，拒绝本次 workflow 子代理启动。` +
      `恢复：确认 @gotgenes/pi-permission-system 已安装并成功加载，然后 /reload 或新开会话。`
    );
  }
  if (requestsForegroundLaunch(input)) {
    return (
      "subagent-launch-guard: 拒绝 workflow 子代理的前台启动（subagent_launch 带 async:false" +
      "，或 clarify:true / foregroundOnly:true —— 这类子会话在父进程内运行、不加载环境扩展，" +
      "pi-permission-system 的权限检查与 deny 规则不会生效）。" +
      "安全改法：省略 async 或显式传 async:true（0.90 对省略 async 的 workflow 子代理设 " +
      "workflowAwaitAsync，父流程一样阻塞等它，权限检查照常）。"
    );
  }
  return undefined;
}

export default async function (pi: ExtensionAPI) {
  if (isChildLikeProcess()) return;

  const permissionSessions = new Set<string>();
  let permissionUnkeyed = false;

  pi.events.on(PERMISSIONS_READY_CHANNEL, (payload: unknown) => {
    const sessionId = (payload as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof sessionId === "string" && sessionId !== "") permissionSessions.add(sessionId);
    else permissionUnkeyed = true;
  });

  // 与 pi-orchestrator 同一取法：sessionId 从 sessionManager 拿，失败按未验证处理。
  const evidence = (ctx: ExtensionContext): PermissionEvidence => {
    let sessionId: unknown;
    try {
      sessionId = ctx.sessionManager?.getSessionId?.();
    } catch {
      sessionId = undefined;
    }
    if (typeof sessionId === "string" && sessionId !== "" && permissionSessions.has(sessionId)) return "ready";
    return permissionUnkeyed ? "unverified" : "absent";
  };

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== SUBAGENT_LAUNCH_TOOL) return undefined;
    const reason = evaluateSubagentLaunch(event.input, evidence(ctx));
    if (reason === undefined) return undefined;
    return { block: true, reason };
  });
}
