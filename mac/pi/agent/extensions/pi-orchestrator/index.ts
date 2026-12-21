/**
 * pi-orchestrator — 通用编排门控（主会话只编排，执行交给子代理）。
 *
 * 三档模式：
 *   off       原样放行，不碰工具集
 *   delegate  主会话只留调度、提问、命名、控制类工具
 *   strict    更窄，只留派发与提问
 *
 * 本扩展**不依赖任何 loop 后端**：只按工具名放行或拦截。loop 接口由两个独立扩展提供，
 * 可缺任一侧、也允许都不装：
 *   pi-orchestrator-rex    提供 rex_loop（Rex 同屏）
 *   pi-orchestrator-herdr  提供 herdr_loop（hc 终端）
 * 后端扩展各自在入口检测自己的环境，并自己注入自己的选路规则；本扩展不 import 它们，
 * 也不替它们注册工具，避免重复注册与加载顺序耦合。
 *
 * 只作用于交互主会话（tui）。以下进程保留完整执行能力：
 *   - 子代理进程：PI_SUBAGENT_CHILD=1（后台 runner 额外校验 PI_SUBAGENT_RUNNER_PID），
 *     不改工具集、不注册命令，只注入执行侧的权限拒绝纠正规则
 *   - 原生放置桥子进程（pi-subagents 的 Rex/Herdr bridge child）：工具集由上游桥
 *     `pi.setActiveTools` 精确设定，本扩展不再加锁（见 isPlacedBridgeChild）
 *   - 前台子代理：--no-extensions，本扩展不加载；仍做兜底判断
 *   - peer 进程：PI_LOOP_ROLE=peer（只认这个约定）；可执行，只禁止递归派发，并注入同一条执行侧规则
 *   - 非 tui：rpc / json / print 默认 off，只有显式 /orchestrator 才生效
 *
 * 双层拦截：pi.setActiveTools() 收缩声明集，tool_call fail-closed 兜底，
 * 覆盖动态工具、codemode、MCP、tool_search、bash、文件读写与联网工具。
 * before_agent_start 会再把活动集与 selectedTools 拉回一致（应对运行时动态注册），
 * 并重写本扩展自己的模式提示行。
 *
 * 命令：/orchestrator status | off | delegate | strict
 */

import { lstatSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export type OrchestratorMode = "off" | "delegate" | "strict";

const STATE_ENTRY = "pi-orchestrator-state";
const STATUS_KEY = "pi-orchestrator";
/** 本扩展注入的规则行前缀：只重写自己的 key，不碰后端扩展写的行。 */
const GUIDELINE_TAG = "pi-orchestrator";
const MODE_KEY = "mode";
const POLICY_KEY = "policy";
/** 执行侧（子代理与 peer）专用 key：主会话不写，执行进程才写。 */
const EXECUTION_KEY = "execution";

/**
 * 执行侧的权限拒绝纠正规则。子代理不加载本扩展的门控路径，也不继承主会话的
 * `promptGuidelines`（pi-subagents 只给子会话 agent 系统提示与上下文文件），
 * 所以同一句话要单独注入到执行进程的提示里，否则被 deny 的执行侧无规则可循。
 */
const EXECUTION_PERMISSION_LINE =
  "权限拒绝后先核对是否真的没执行；已知未执行且任务授权范围内有等价合规命令时，最多纠正一次，不改写复杂 shell。系统级安装、未知副作用或真实失败一律停报，不绕过权限。";

/** pi-subagents 0.91 已移除 0.90 的 `subagents_enable` 加载器：不再保留引用。 */
const SUBAGENT_TOOL = "subagent";
/**
 * pi-subagents 的 workflow 内部审批工具（`exposure: "deferred"`，不进模型工具列表）。
 * workflow 每启动一个子代理都执行它换取批准；拦截它等于禁用全部 workflow。
 * 因此只在委派档放行它的 tool_call 事件，不加进活动集与 selectedTools；
 * 它带 `async:false` 时仍由派发前的权限门拦（workflow 里那是父进程内的前台子会话）。
 */
const SUBAGENT_LAUNCH_TOOL = "subagent_launch";
/**
 * workflow 脚本入口（0.90 起 `subagent` 顶层 `workflow`/`args` 字段已被上游拒绝，
 * `core-tools.js` WORKFLOW_REFUSAL）：它自身是顶层派单，入参带同名顶层 `async`，
 * 所以按顶层执行派发同规则门控；里面的每个子代理再经 `subagent_launch` 单独审批。
 */
const SUBAGENT_WORKFLOW_TOOL = "subagent_workflow";

/**
 * pi-permission-system 的公共广播通道（包内 `PERMISSIONS_READY_CHANNEL`）。
 * 该扩展在 session_start 与首个 before_agent_start 各广播一次，payload 带 sessionId；
 * 本扩展只订阅、不 import 它，权限规则仍只在权限扩展里。
 */
const PERMISSIONS_READY_CHANNEL = "permissions:ready";

/** 前台执行判定：直接子代理与 workflow 内部审批工具都用同名 `async` 字段。 */
const ASYNC_FIELD = "async";
/**
 * 顶层还有两个把调用强制转成前台的开关：`clarify:true` 让子代理改走交互澄清（
 * `effectiveAsync = requestedAsync && clarify !== true`），`foregroundOnly:true` 同理；
 * 两者都与 `async:true` 同时出现时前台优先（pi-subagents 0.90 `subagent-executor.js:7469`、`7940`）。
 */
const CLARIFY_FIELD = "clarify";
const FOREGROUND_ONLY_FIELD = "foregroundOnly";

/** loop 后端里会真的起一个同屏 peer 进程的动作；其余动作是查询、改名与恢复。 */
const PEER_DISPATCH_ACTION = "dispatch";

/**
 * loop 接口名（字符串约定，不是 import）：后端扩展注册同名工具即算可用，
 * 未注册就是没有该后端。改名前须同步两端扩展与测试。
 */
const REX_TOOL = "rex_loop";
const HERDR_TOOL = "herdr_loop";
const LOOP_TOOLS = [REX_TOOL, HERDR_TOOL];

/**
 * 通用编排策略（语义部分）：可判定的条件写在代码里（档位、白名单、可派发路径、
 * 双环境歧义、降级）；不能判定的取舍只放短句。每轮按 `pi-orchestrator[policy]`
 * 注入，与后端各自的 `[rex-routing]` / `[herdr-routing]` 互不覆盖。
 * 改这里等于改所有会话的策略来源，AGENTS.md 只留兜底与项目专属项。
 *
 * 内容是约 150 词的英文决策原则：只留主模型要做的判断（工具隔离、身份/防嵌套、
 * 同屏准入、验收、权限、单写手），细节交给子代理各自的 agent 提示与技能文档，
 * 避免与全局 AGENTS.md 重复。
 */
const POLICY_LINES = [
  "You are the coordinator. Protect the main context.",
  "Answer directly when existing context suffices.",
  "Delegate file access, commands, research and edits to pi-subagents; prefer native capabilities and existing agents. Pass output:false for short read-only recon; keep an explicit output when artifacts are needed.",
  "Pass minimal context and ask for concise, evidence-based results: conclusion, evidence, risks and artifacts first.",
  "Steer active agents, resume existing runs, and parallelize independent work.",
  "One writer per workspace.",
  "Use Rex or Herdr only for explicit same-screen requests or required interactive takeover; never for web research, complexity, duration or multi-step work. Report missing background capability instead of switching silently.",
  "Verify outcomes before accepting completion.",
  "Respect permissions and user instructions; never bypass a denial. After a denial, verify nothing ran, retry at most once with an equivalent approved command, and stop on system installs, unknown side effects or real failures.",
  "No new roles, frameworks, workflow templates or orchestration state machines.",
  "Keep conversations in Chinese with English technical terms.",
  "Subagents execute only; they never dispatch or call loop tools.",
];

/** delegate：派发 + 用户提问 + 会话命名 + 控制类（0.91 的 subagent_* 管理/控制工具、监督通道）。 */
const DELEGATE_ALLOWED = new Set<string>([
  SUBAGENT_TOOL,
  SUBAGENT_WORKFLOW_TOOL,
  REX_TOOL,
  HERDR_TOOL,
  // 0.91 把 0.90 `subagent` 的 action 拆成了独立工具；这些是管理/控制/查询面，
  // 不启动执行进程，委派档放行（等价于 0.90 时代的 bg_wait / subagent_supervisor）。
  "subagent_agents",
  "subagent_status",
  "subagent_steer",
  "subagent_resume",
  "subagent_stop",
  "subagent_wait",
  "subagent_reply",
  "contact_supervisor",
  "ask_user_question",
  "rename_current_session",
]);

/** strict：只留派发路径与用户提问。 */
const STRICT_ALLOWED = new Set<string>([SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, REX_TOOL, HERDR_TOOL, "ask_user_question"]);

/** peer 侧禁止的递归调度工具（含 workflow 脚本入口）；执行类工具不受影响。 */
const PEER_BLOCKED_TOOLS = new Set<string>([SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, ...LOOP_TOOLS]);

/** 本机 hc 终端地址形式（只用于诊断双环境，不参与放行判断）。 */
const LOCAL_ADDRESS = /^t[0-9a-z]+$/;

interface PersistedState {
  mode: OrchestratorMode;
  /** 限制前的主会话工具快照；reload / off 靠它还原。 */
  baseline?: string[];
}

function allowedFor(mode: OrchestratorMode): Set<string> {
  if (mode === "strict") return STRICT_ALLOWED;
  if (mode === "delegate") return DELEGATE_ALLOWED;
  return new Set();
}

/**
 * workflow 内部审批工具：只放行 tool_call 事件（派发链的一部分），
 * 不进白名单集合，所以不影响活动集、selectedTools 与模型可见工具。
 */
export function isInternalApprovalTool(name: string): boolean {
  return name === SUBAGENT_LAUNCH_TOOL;
}

/**
 * 该调用是否要启动一个子代理（管理/控制类 action 不是执行）。
 * pi-subagents 0.90 的顶层派发入口是 `subagent`（直接 / 并行 tasks）与 `subagent_workflow`
 * （脚本；顶层 `subagent` 传 `workflow`/`args` 会被上游 WORKFLOW_REFUSAL 拒绝）；
 * `subagent` 的 `action` 只用于管理、控制、离线校验与查询，不启动子代理。
 */
export function isSubagentExecution(toolName: string, input: unknown): boolean {
  if (toolName === SUBAGENT_LAUNCH_TOOL || toolName === SUBAGENT_WORKFLOW_TOOL) return true;
  if (toolName !== SUBAGENT_TOOL) return false;
  if (!input || typeof input !== "object") return false;
  const action = (input as Record<string, unknown>).action;
  return !(typeof action === "string" && action.trim() !== "");
}

/**
 * 调用是否明确要求前台执行：`async:false`（含 options 兼容写法），
 * 或 `clarify:true` / `foregroundOnly:true`（这两个即使同时写了 `async:true` 也会转前台）。
 */
export function requestsForeground(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const record = input as Record<string, unknown>;
  if (record[ASYNC_FIELD] === false) return true;
  if (record[CLARIFY_FIELD] === true || record[FOREGROUND_ONLY_FIELD] === true) return true;
  const options = record.options;
  return Boolean(options) && typeof options === "object" && (options as Record<string, unknown>)[ASYNC_FIELD] === false;
}

/**
 * 调用是否**显式**要求后台。只认顶层 `async: true`：pi-subagents 的 `subagent`
 * 只从顶层读 `async`（`options` 里没有这个字段），把 `options.async` 当证据会
 * 放过一次真实的前台派发。缺省不算后台——默认值还能被 agent 的 `defaultAsync`
 * 与全局 `asyncByDefault` 改成前台，`tool_call` 入参里看不到这两层。
 */
export function requestsExplicitBackground(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  return (input as Record<string, unknown>)[ASYNC_FIELD] === true;
}

/** 执行派发的形态；管理、控制、查询、恢复动作一律不是执行。 */
export type DispatchKind = "subagent" | "workflow-child" | "peer";

/**
 * 这次调用会不会真的起一个执行进程：
 *   subagent        顶层派单（直接、并行、`subagent_workflow` 脚本），`action` 非空是管理/控制/查询
 *   workflow-child  workflow 内部审批 `subagent_launch`，每起一个子代理过一次
 *   peer            herdr_loop 的 `dispatch`（以及仍带 dispatch 的旧 loop 工具），会起一个同屏 peer 进程
 */
export function dispatchKind(toolName: string, input: unknown): DispatchKind | undefined {
  if (toolName === SUBAGENT_LAUNCH_TOOL) return "workflow-child";
  if (toolName === SUBAGENT_WORKFLOW_TOOL) return "subagent";
  if (toolName === SUBAGENT_TOOL) return isSubagentExecution(toolName, input) ? "subagent" : undefined;
  if (!LOOP_TOOLS.includes(toolName)) return undefined;
  const action = input && typeof input === "object" ? (input as Record<string, unknown>).action : undefined;
  return action === PEER_DISPATCH_ACTION ? "peer" : undefined;
}

/** 后台 runner 子代理：PI_SUBAGENT_CHILD=1 且 PI_SUBAGENT_RUNNER_PID 指向本进程。 */
export function isBackgroundRunner(pid: number = process.pid): boolean {
  return process.env.PI_SUBAGENT_CHILD === "1" && process.env.PI_SUBAGENT_RUNNER_PID === String(pid);
}

/** 子代理进程：工厂不注册任何工具、不改工具集。 */
export function isRunnerProcess(env: NodeJS.ProcessEnv = process.env, pid: number = process.pid): boolean {
  if (env.PI_SUBAGENT_CHILD === "1") return true;
  if (env.PI_ORCHESTRATOR_CHILD === "1") return true;
  return isBackgroundRunner(pid);
}

/** peer：只认 PI_LOOP_ROLE=peer 这个约定；两个 loop 后端共用同一约定。 */
export function isPeerProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_LOOP_ROLE === "peer";
}

/** pi-subagents 0.90 原生放置（Rex/Herdr）在子进程里设置的三个变量（`herdr-pi-protocol.js`）。 */
export const PLACED_BRIDGE_MODE_ENV = "PI_SUBAGENTS_HERDR_BRIDGE";
export const PLACED_BRIDGE_RUN_ENV = "PI_SUBAGENTS_HERDR_RUN_ID";
export const PLACED_BRIDGE_RUNTIME_ENV = "PI_SUBAGENTS_HERDR_RUNTIME_DIR";
const PLACED_RUN_ID = /^[A-Za-z0-9_-]{8,96}$/;

/**
 * 原生放置桥子进程：它的工具集由上游桥 `pi.setActiveTools` 精确设定并逐项核对
 * （`herdr-pi-bridge.js:286-290`）；本扩展若再按主会话锁工具，就会覆盖那套集合并让核对失败。
 *
 * 单看环境变量不算：任意本机进程都能设置这三个变量。这里要求上游的运行目录同时在位
 * （`mktemp -d "$TMPDIR/pi-subagents-herdr-$RUNID-XXXXXXXX"`，真实目录、非软链）。
 * 命中后**不放宽**任何权限：只是不再施加本扩展的主会话工具锁，也不注册任何工具；
 * 权限与 `deny` 仍由权限扩展按本进程自己的配置判定。
 */
export function isPlacedBridgeChild(
  env: NodeJS.ProcessEnv = process.env,
  lstat: (path: string) => { isDirectory(): boolean; isSymbolicLink(): boolean } = lstatSync,
): boolean {
  if (env[PLACED_BRIDGE_MODE_ENV] !== "1") return false;
  const runId = String(env[PLACED_BRIDGE_RUN_ENV] ?? "").trim();
  const runtimeDir = String(env[PLACED_BRIDGE_RUNTIME_ENV] ?? "").trim();
  if (!PLACED_RUN_ID.test(runId)) return false;
  if (!runtimeDir.startsWith("/") || runtimeDir.length > 512) return false;
  const base = runtimeDir.slice(runtimeDir.lastIndexOf("/") + 1);
  if (!base.startsWith("pi-subagents-herdr-")) return false;
  try {
    const info = lstat(runtimeDir);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function isInteractiveTui(ctx: ExtensionContext): boolean {
  return ctx.mode === "tui";
}

/** Rex 环境标记（只用于状态诊断与歧义提示）。 */
function isRexSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PI_REX_SESSION || env.REX_SESSION || env.REX_BLOCK);
}

/** Herdr 环境标记：本机 hc 终端地址。 */
function isHerdrSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return LOCAL_ADDRESS.test(String(env.HC_TERMINAL_ID ?? "").trim());
}

function normalizeMode(value: unknown): OrchestratorMode | undefined {
  return value === "off" || value === "delegate" || value === "strict" ? value : undefined;
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((item) => set.has(item));
}

/** 执行进程（子代理 / peer）只装一条执行侧规则，不动工具集、不注册命令。 */
function registerExecutionGuidance(pi: ExtensionAPI): void {
  pi.on("before_agent_start", async (event) => {
    const lines = event.systemPromptOptions?.promptGuidelines;
    if (!Array.isArray(lines)) return;
    const prefix = `${GUIDELINE_TAG}[${EXECUTION_KEY}] `;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (typeof lines[i] === "string" && lines[i].startsWith(prefix)) lines.splice(i, 1);
    }
    lines.push(`${prefix}${EXECUTION_PERMISSION_LINE}`);
  });
}

export default async function (pi: ExtensionAPI) {
  // 子代理侧：不改工具集、不注册命令，只补执行侧的权限拒绝规则。
  if (isRunnerProcess()) {
    registerExecutionGuidance(pi);
    return;
  }

  // peer：挂一条禁递归拦截 + 执行侧权限规则，其余不碰。
  if (isPeerProcess()) {
    registerExecutionGuidance(pi);
    pi.on("tool_call", async (event) => {
      if (!PEER_BLOCKED_TOOLS.has(event.toolName)) return;
      return {
        block: true,
        reason: "pi-orchestrator: 本进程是 peer，只做执行、不再递归派发。直接用自己的工具完成工作。",
      };
    });
    return;
  }

  // 原生放置桥子进程：工具集由上游桥设定并核对，这里只补执行侧规则，不锁、不注册。
  if (isPlacedBridgeChild()) {
    registerExecutionGuidance(pi);
    return;
  }

  // 其它 PI_LOOP_ROLE（如 main）不是委派证据，继续走正常判断，不做提前放行。

  let mode: OrchestratorMode = "off";
  let gated = false;
  let degraded = false;
  /** 主会话本进程首次观察到的工具集；分支无状态时用它兜底，避免把收紧后的集合当 baseline。 */
  let initialBaseline: string[] | undefined;
  /** 当前生效的 baseline 快照。 */
  let baselineTools: string[] | undefined;
  /** 启动时已注册的工具名：用来区分「启动时被显式禁用」与「启动后才注册」。 */
  let startToolNames: Set<string> | undefined;
  /** 本进程观察到的活动工具（含后注册的），off 还原时一并归还。 */
  const observedActive = new Set<string>();
  let lastNotice = "";

  /**
   * 权限扩展的就绪证据：按 sessionId 记录 `permissions:ready`。
   * 不带 sessionId 的广播（v51 里 `sessionId: null`）只记一个标记：它证明“某个节点加载了权限扩展”，
   * 证明不了“本会话的权限服务已发布”，所以门控按未验证处理，不当已加载。
   */
  const permissionSessions = new Set<string>();
  let permissionUnkeyed = false;

  pi.events.on(PERMISSIONS_READY_CHANNEL, (payload: unknown) => {
    const sessionId = (payload as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof sessionId === "string" && sessionId !== "") permissionSessions.add(sessionId);
    else permissionUnkeyed = true;
  });

  const availableToolNames = (): Set<string> => new Set(pi.getAllTools().map((tool) => tool.name));

  /**
   * 已注册的 loop 后端工具。后端扩展可在本扩展之后加载，因此每次判定都现查；
   * 它们属于环境能力，不进 baseline，也不因 off 被关掉。
   */
  const presentLoopTools = (): string[] => {
    const names = availableToolNames();
    return LOOP_TOOLS.filter((name) => names.has(name));
  };

  /** 记录曾处于活动集的工具，供 off 精确归还；不记录只注册未激活的工具。 */
  const noteActive = (): void => {
    for (const name of pi.getActiveTools()) observedActive.add(name);
  };

  /** 启动后才注册的工具：不在启动快照里，因此没有被 --tools / --exclude-tools 显式禁用。 */
  const lateRegistered = (name: string): boolean => startToolNames !== undefined && !startToolNames.has(name);

  /**
   * 可派发 = 工具已注册且真的能用：在 baseline 或当前活动集里，或启动后才注册。
   * 启动时就被排除的工具不能算数，否则会收紧成什么都派不出去（也不激活它凑数）。
   */
  const activatable = (name: string): boolean => {
    const names = availableToolNames();
    if (!names.has(name)) return false;
    if ((baselineTools ?? []).includes(name) || pi.getActiveTools().includes(name)) return true;
    return lateRegistered(name);
  };

  /** 启动后才注册的派发类工具：保持门控，不因启动快照缺它而永久降级。 */
  const lateDispatchTools = (): string[] => {
    const names = availableToolNames();
    return [SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, ...LOOP_TOOLS].filter((name) => names.has(name) && lateRegistered(name));
  };

  /** 真实可派发路径：可激活的 subagent / workflow，或任一个已注册的 loop 工具。 */
  const hasDispatchPath = (): boolean => {
    if (!baselineTools) return false;
    if (activatable(SUBAGENT_TOOL) || activatable(SUBAGENT_WORKFLOW_TOOL)) return true;
    return presentLoopTools().length > 0;
  };

  const gatingApplies = (ctx: ExtensionContext): boolean => {
    if (mode === "off") return false;
    // print 永不锁；rpc / json 只有显式设定后才按用户选择执行。
    if (ctx.mode === "print") return false;
    return isInteractiveTui(ctx) || ctx.mode === "rpc" || ctx.mode === "json";
  };

  /**
   * 当前会话的权限证据：
   *   ready       广播的 sessionId 与本会话一致，deny 会生效
   *   unverified  只收到不带 sessionId 的广播，定位不到本会话，按未验证处理
   *   absent      没有收到任何就绪广播
   */
  const permissionEvidence = (ctx: ExtensionContext): "ready" | "unverified" | "absent" => {
    let sessionId: unknown;
    try {
      sessionId = ctx.sessionManager?.getSessionId?.();
    } catch {
      sessionId = undefined;
    }
    // 带本会话 sessionId 的广播优先：另外还有一个 unkeyed 广播不影响本会话结论。
    if (typeof sessionId === "string" && sessionId !== "" && permissionSessions.has(sessionId)) return "ready";
    return permissionUnkeyed ? "unverified" : "absent";
  };

  /**
   * 派发前的权限门：只拦执行（subagent 执行调用、workflow 子代理审批、peer dispatch）。
   *
   * 三段规则：
   *   1. 本会话没有可验证的权限就绪信号（absent / unverified）→ 执行派发全封，
   *      管理/控制/查询/恢复照常。
   *   2. 有信号 → 顶层执行派发必须显式 `async:true`，且不能带 `clarify` / `foregroundOnly`。
   *      `async:false` 与省略 `async` 都拒：省略时真实默认值是 `agent.defaultAsync ??
   *      asyncByDefault`，`tool_call` 入参里看不到，可能转成不受管的前台。
   *   3. workflow 子代理审批（`subagent_launch`）只拦 `async:false`：它在 workflow 里的语义是
   *      “父流程等这个子代理”，落地成父进程内的前台子会话；省略 async 与 `async:true` 都走后台
   *      runner，是 workflow 的正常路径，不能按顶层的“必须显式 async:true”去拦。
   * peer 不受约束：它用固定 argv 启动完整 `pi`，自带环境扩展。
   */
  const noEvidenceReason = (evidence: "unverified" | "absent"): string => {
    const head =
      evidence === "unverified"
        ? `pi-orchestrator: 收到的 permissions:ready 广播没有 sessionId（v51 里 sessionId: null 表示该节点没发布带键的权限服务），` +
          `定位不到本会话，无法证明本会话的 deny 会生效，因此拒绝本次执行派发（子代理、workflow 子代理与 peer dispatch 一律拒绝）。`
        : `pi-orchestrator: 本会话没有收到 pi-permission-system 的 permissions:ready 信号，` +
          `无法证明 deny 规则会生效，因此拒绝本次执行派发（子代理、workflow 子代理与 peer dispatch 一律拒绝）。`;
    return (
      head +
      `管理、控制、查询与恢复动作照常可用：subagent 的 action 调用、` +
      `subagent_status / subagent_wait / subagent_stop 等控制工具、contact_supervisor。` +
      `恢复：确认 pi-permission-system 已安装并成功加载（/orchestrator status 的 permission: 应为 ready），然后 /reload 或新开会话；` +
      `状态行用 /orchestrator status 看 permission: 一项。` +
      `确实要本会话直接执行时由用户决定 /orchestrator off。`
    );
  };

  /**
   * workflow 子代理只拦明确要求前台的那一种。`async:false` 在 workflow 里表示“排它地等这个子代理”，
   * 落地是父进程内的前台子会话（不加载环境扩展）；省略 async 与 `async:true` 由 0.90 补
   * `workflowAwaitAsync` 后走后台 runner，父流程照样等它，语义不变。
   */
  const workflowChildGateReason = (input: unknown): string | undefined => {
    if (!requestsForeground(input)) return undefined;
    return (
      `pi-orchestrator: 拒绝 workflow 子代理的前台启动（subagent_launch 带 async:false）：` +
      `前台子会话在父进程内运行，不加载环境扩展，pi-permission-system 的权限检查与 deny 规则不会生效。` +
      `不改语义的写法：省略 async 或显式传 async:true。0.90 对省略 async 的 workflow 子代理设 workflowAwaitAsync，` +
      `父流程一样阻塞到它结束并收结果，只是改走后台 runner，权限检查照常。`
    );
  };

  const dispatchGateReason = (toolName: string, input: unknown, ctx: ExtensionContext): string | undefined => {
    const kind = dispatchKind(toolName, input);
    if (!kind) return undefined;
    const evidence = permissionEvidence(ctx);
    if (evidence !== "ready") return noEvidenceReason(evidence);
    if (kind === "peer") return undefined;
    if (kind === "workflow-child") return workflowChildGateReason(input);
    if (requestsForeground(input)) {
      return (
        `pi-orchestrator: 拒绝前台子代理（async:false，或 clarify:true / foregroundOnly:true——0.90 里这两个开关也会把调用转成前台）：` +
        `前台子会话在父进程内运行，不加载环境扩展，pi-permission-system 的权限检查与 deny 规则不会生效。` +
        `当前会话已加载权限系统（permissions:ready 带本会话 sessionId），不能无保护执行。` +
        `安全改法：传 async:true 并去掉 clarify / foregroundOnly，改后台 runner 子代理（独立进程加载环境扩展，权限检查照常）；` +
        `确需前台的，先在该 agent 的 extensions 或 subagentOnlyExtensions 中显式加入权限扩展并核验后再派发。` +
        `本拦截不提供绕过开关；确需本机直接执行时由用户决定 /orchestrator off。`
      );
    }
    if (requestsExplicitBackground(input)) return undefined;
    return (
      `pi-orchestrator: 拒绝没写 async 的执行派发，因为无法确定它是不是后台：` +
      `pi-subagents 的默认值取自该 agent 的 defaultAsync 与全局 asyncByDefault，` +
      `tool_call 入参里看不到这两层，可能转成不受管的前台子会话（前台子会话不加载环境扩展，deny 不生效）。` +
      `安全改法：显式传 async:true，走后台 runner（独立进程加载环境扩展，权限检查照常）。` +
      `管理、控制、查询与恢复动作不受影响（subagent 的 action 调用、loop 的 context / status / rename / layout）。`
    );
  };

  const permissionStateText = (ctx: ExtensionContext): string => {
    const evidence = permissionEvidence(ctx);
    if (evidence === "ready") {
      return "ready（deny 生效；顶层执行派发需显式 async:true，前台、clarify 与省略 async 都拦；workflow 内部子代理省略 async 不受限）";
    }
    if (evidence === "unverified") {
      return "unverified（广播未带 sessionId，证明不了本会话就绪：执行派发已封闭；请 /reload 或新开会话，或 /orchestrator off）";
    }
    return "absent（未收到 permissions:ready：执行派发已封闭；装好并加载权限系统后 /reload，或 /orchestrator off）";
  };

  const setStatus = (ctx: ExtensionContext): void => {
    if (!ctx.hasUI) return;
    if (!gated && !degraded) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    const label = mode === "strict" ? "🪶 strict" : "🎛 delegate";
    ctx.ui.setStatus(STATUS_KEY, degraded ? `${label} (降级)` : label);
  };

  const notifyOnce = (ctx: ExtensionContext, text: string, level: "info" | "warning" | "error" = "info") => {
    if (!ctx.hasUI) return;
    if (text === lastNotice) return;
    lastNotice = text;
    ctx.ui.notify(text, level);
  };

  const persist = (): void => {
    pi.appendEntry<PersistedState>(STATE_ENTRY, { mode, baseline: baselineTools });
  };

  /** 目标活动集：白名单工具，来自 baseline 或当前活动集，另加已注册的 loop 工具。 */
  const desiredActiveTools = (): string[] => {
    const allowed = allowedFor(mode);
    const names = availableToolNames();
    const base = [...(baselineTools ?? []), ...presentLoopTools(), ...lateDispatchTools()];
    const kept = [...pi.getActiveTools().filter((n) => allowed.has(n)), ...base.filter((n) => allowed.has(n))];
    return [...new Set(kept)].filter((n) => names.has(n));
  };

  const applyGating = (ctx: ExtensionContext): void => {
    gated = true;
    degraded = false;
    const desired = desiredActiveTools();
    if (!sameSet(desired, pi.getActiveTools())) pi.setActiveTools(desired);
    setStatus(ctx);
  };

  /** off 的还原目标：进入限制前的快照，加上当前已注册的 loop 工具（别的扩展的接口不代关）。 */
  const baselineTarget = (): string[] => {
    const names = availableToolNames();
    noteActive();
    const restoreTo = [...(baselineTools ?? initialBaseline ?? []), ...observedActive, ...presentLoopTools(), ...lateDispatchTools()];
    return [...new Set(restoreTo)].filter((name) => names.has(name));
  };

  const restoreBaseline = (): void => {
    if (!baselineTools && !initialBaseline) return;
    pi.setActiveTools(baselineTarget());
  };

  const disableGating = (ctx: ExtensionContext): void => {
    const wasGated = gated;
    gated = false;
    degraded = false;
    if (wasGated) restoreBaseline();
    setStatus(ctx);
  };

  /**
   * 后端缺失只暂停限制，保留用户选择的档位（不被持久化成 off）。
   */
  const degrade = (ctx: ExtensionContext): void => {
    const hadGating = gated;
    gated = false;
    degraded = true;
    if (hadGating) restoreBaseline();
    setStatus(ctx);
    notifyOnce(
      ctx,
      `pi-orchestrator: 当前没有可用的调度后端（${[SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, ...LOOP_TOOLS].join(" / ")} 都未注册）。` +
        `已暂停工具限制，档位 ${mode} 保持不变；` +
        `装好后端后执行 /orchestrator status 复查，或 /orchestrator off 彻底放行。`,
      "warning",
    );
  };

  const syncMode = (ctx: ExtensionContext, options: { notify?: boolean } = {}): void => {
    if (!gatingApplies(ctx)) {
      if (gated) disableGating(ctx);
      return;
    }
    if (!baselineTools) baselineTools = initialBaseline ?? pi.getActiveTools();
    noteActive();
    if (!hasDispatchPath()) {
      degrade(ctx);
      return;
    }
    lastNotice = "";
    applyGating(ctx);
    if (options.notify) {
      notifyOnce(ctx, `pi-orchestrator: ${mode}。执行类工具已收紧，用 /orchestrator off 恢复。`, "info");
    }
  };

  const readState = (ctx: ExtensionContext): { mode: OrchestratorMode; baseline?: string[] } | undefined => {
    let found: { mode: OrchestratorMode; baseline?: string[] } | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      const custom = entry as unknown as { type: string; customType?: string; data?: PersistedState };
      if (custom.type === "custom" && custom.customType === STATE_ENTRY) {
        const persisted = normalizeMode(custom.data?.mode);
        if (persisted) {
          const baseline = custom.data?.baseline;
          found = { mode: persisted, baseline: Array.isArray(baseline) ? baseline : undefined };
        }
      }
    }
    return found;
  };

  const defaultMode = (ctx: ExtensionContext): OrchestratorMode => {
    const explicit = normalizeMode(process.env.PI_ORCHESTRATOR_MODE);
    if (explicit) return explicit;
    // 新交互主会话（tui）默认 delegate，含项目外；print 永不锁；rpc / json 默认不锁。
    if (!isInteractiveTui(ctx)) return "off";
    return "delegate";
  };

  /** 双环境歧义：Rex 与 Herdr 标记同时成立时，两个 loop 的选路规则都不注入。 */
  const loopBackends = (): { rex: boolean; herdr: boolean; ambiguous: boolean } => {
    const rex = isRexSession();
    const herdr = isHerdrSession();
    return { rex, herdr, ambiguous: rex && herdr };
  };

  const routingState = (): string => {
    const { rex, herdr, ambiguous } = loopBackends();
    const present = presentLoopTools();
    if (ambiguous) return "ambiguous (rex + herdr)：两侧 loop 工具都不注册，按任务显式选一侧";
    if (rex) return present.includes(REX_TOOL) ? "rex（规则随 rex_loop 工具）" : "rex 标记存在，但 rex_loop 未注册：不注入选路规则";
    if (herdr) {
      return present.includes(HERDR_TOOL) ? "herdr（规则来自 herdr-loop 技能固定段）" : "herdr 标记存在，但 herdr_loop 未注册：不注入选路规则";
    }
    return "none (无 loop 环境)";
  };

  const describe = (ctx: ExtensionContext): string => {
    const names = availableToolNames();
    const { rex, herdr } = loopBackends();
    const dispatch = [SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, ...LOOP_TOOLS].filter((name) => names.has(name));
    return [
      `mode: ${mode}`,
      `gated: ${gated ? "yes" : degraded ? "no (降级)" : "no"}`,
      `process: ${isRunnerProcess() ? "子代理(不锁)" : isPeerProcess() ? "peer(不锁)" : isInteractiveTui(ctx) ? "interactive main" : ctx.mode}`,
      `backends: rex=${rex ? "yes" : "no"} herdr=${herdr ? "yes" : "no"}`,
      `loop tools: ${presentLoopTools().join(", ") || "none"}`,
      `permission: ${permissionStateText(ctx)}`,
      `routing: ${routingState()}`,
      `dispatch: ${dispatch.length > 0 ? dispatch.join(", ") : "none"}`,
      `allowed now: ${[...(gated ? allowedFor(mode) : names)].join(", ") || "(none)"}`,
      loopBackends().ambiguous ? "note: 双环境歧义：两个 loop 后端都不注册、不注入选路规则" : "",
      degraded ? "note: 后端缺失已暂停限制，档位保留" : gated ? "恢复：/orchestrator off" : "进入：/orchestrator delegate | strict",
    ]
      .filter((line) => line !== "")
      .join("\n");
  };

  /**
   * 只重写本扩展自己的规则行：按 key 删旧再写新（mode / policy），
   * 不碰后端扩展写的 `pi-orchestrator[<其它 key>]` 行，也不靠 includes 判重。
   */
  const writeGuidelines = (
    options: { promptGuidelines?: string[] } | undefined,
    entries: { key: string; text: string }[],
  ): void => {
    const lines = options?.promptGuidelines;
    if (!Array.isArray(lines)) return;
    const prefix = `${GUIDELINE_TAG}[`;
    const own = new RegExp(`^${GUIDELINE_TAG}\\[(${MODE_KEY}|${POLICY_KEY})\\] `);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (typeof lines[i] === "string" && lines[i].startsWith(prefix) && own.test(lines[i])) lines.splice(i, 1);
    }
    for (const entry of entries) lines.push(`${prefix}${entry.key}] ${entry.text}`);
  };

  /** 当前该注入的规则行；不给就只清理。 */
  const guidelineEntries = (text?: string): { key: string; text: string }[] => {
    if (!text) return [];
    return [{ key: MODE_KEY, text }, ...POLICY_LINES.map((line) => ({ key: POLICY_KEY, text: line }))];
  };

  const modeHint = (ctx: ExtensionContext): string => {
    const { ambiguous } = loopBackends();
    const present = presentLoopTools();
    const evidence = permissionEvidence(ctx);
    const foreground =
      evidence === "ready"
        ? "执行派发必须显式写 async:true（后台 runner 加载权限扩展，deny 生效）；async:false、clarify、foregroundOnly 与省略 async 都会被拒；workflow 子步骤省略 async 即可"
        : evidence === "unverified"
          ? "permissions:ready 未带 sessionId，执行派发一律被拒：先 /reload 或新开会话，或 /orchestrator off"
          : "未收到权限就绪信号，执行派发一律被拒：确认 pi-permission-system 已加载后 /reload，或 /orchestrator off";
    // 单侧后端的用法由后端扩展各自的 routing 行注入，本行不复述，避免同一会话重复两遍。
    const loop =
      present.length > 0
        ? `可用 loop 接口：${present.join(", ")}（未注册即不可用；用法见后端规则行）`
        : `当前没有 loop 接口，用 ${SUBAGENT_TOOL} 派后台代理`;
    const picks = ambiguous
      ? `环境同时带 Rex 与 Herdr 坐标：两个 loop 工具都不注册，不要调用 ${LOOP_TOOLS.join(" / ")}；改用 ${SUBAGENT_TOOL} 派后台，确需同屏先只保留一侧环境标记后重开会话`
      : "";
    const parts = [loop, picks, foreground].filter((part) => part !== "");
    const tail = parts.join("；");
    if (mode === "strict") {
      return (
        `${GUIDELINE_TAG} strict：主会话只留派发类工具（${[SUBAGENT_TOOL, SUBAGENT_WORKFLOW_TOOL, ...LOOP_TOOLS].join(" / ")}）与 ask_user_question，没有 read/bash。` +
        `${tail}。`
      );
    }
    return `${GUIDELINE_TAG} delegate：主会话只做路由、提问与验收，没有 read/bash。${tail}。`;
  };

  const switchMode = (ctx: ExtensionContext, next: OrchestratorMode): void => {
    if (next === mode) {
      syncMode(ctx, { notify: true });
      return;
    }
    if (next === "off") {
      mode = "off";
      persist();
      disableGating(ctx);
      notifyOnce(ctx, "pi-orchestrator: off，工具已恢复原状。", "info");
      return;
    }
    mode = next;
    persist();
    syncMode(ctx, { notify: true });
  };

  pi.registerCommand("orchestrator", {
    description: "编排模式：status | off | delegate | strict",
    getArgumentCompletions: (prefix: string) =>
      ["status", "off", "delegate", "strict"]
        .filter((value) => value.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    handler: async (args, ctx) => {
      const arg = (args ?? "").trim().toLowerCase();
      if (arg === "" || arg === "status") {
        ctx.ui.notify(describe(ctx), "info");
        return;
      }
      const next = normalizeMode(arg);
      if (!next) {
        ctx.ui.notify("用法：/orchestrator status | off | delegate | strict", "error");
        return;
      }
      switchMode(ctx, next);
    },
  });

  // ---- 第一层：tool_call fail-closed ----
  pi.on("tool_call", async (event, ctx) => {
    if (!gated || mode === "off") return;
    if (!gatingApplies(ctx)) return;
    const gate = dispatchGateReason(event.toolName, event.input, ctx);
    if (gate) {
      const evidence = permissionEvidence(ctx);
      notifyOnce(
        ctx,
        evidence === "absent"
          ? "pi-orchestrator: 未收到权限就绪信号，执行派发已封闭；/orchestrator status 看详情，/orchestrator off 放行。"
          : evidence === "unverified"
            ? "pi-orchestrator: 权限就绪广播没带 sessionId，证明不了本会话就绪，执行派发已封闭；/orchestrator status 看详情。"
            : dispatchKind(event.toolName, event.input) === "workflow-child"
              ? "pi-orchestrator: workflow 子代理不能以前台启动（async:false）；省略 async 或写 async:true，父流程照样等它。"
              : "pi-orchestrator: 执行派发需要显式 async:true，后台 runner 才有权限检查。",
        "warning",
      );
      return { block: true, reason: gate };
    }
    if (allowedFor(mode).has(event.toolName) || isInternalApprovalTool(event.toolName)) return;
    return {
      block: true,
      reason:
        `pi-orchestrator(${mode}) 拦截了 ${event.toolName}：主会话只做编排。` +
        `改用 ${[SUBAGENT_TOOL, ...LOOP_TOOLS].join(" / ")} 把该工作派给子代理；需要本机自己执行时先 /orchestrator off。`,
    };
  });

  /**
   * 第二层：每轮把活动集与 selectedTools 拉回一致（覆盖运行时动态注册的工具），
   * 并重写本扩展的模式规则行；只有真的漂移才写活动集。
   */
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (mode === "off" || !gatingApplies(ctx)) {
      writeGuidelines(options, []);
      return;
    }
    noteActive();
    if (!hasDispatchPath()) {
      writeGuidelines(options, []);
      degrade(ctx);
      return;
    }
    if (!gated) applyGating(ctx);

    const desired = desiredActiveTools();
    if (!sameSet(desired, pi.getActiveTools())) pi.setActiveTools(desired);

    const allowed = allowedFor(mode);
    if (Array.isArray(options?.selectedTools)) {
      const kept = options.selectedTools.filter((name) => allowed.has(name));
      if (kept.length !== options.selectedTools.length) {
        options.selectedTools.length = 0;
        options.selectedTools.push(...kept);
      }
    }

    writeGuidelines(options, guidelineEntries(modeHint(ctx)));
  });

  // ---- 会话生命周期：reload / new / resume / 分支切换都要能复原或退出 ----
  pi.on("session_start", async (event, ctx) => {
    const restored = event.reason === "new" ? undefined : readState(ctx);
    mode = restored?.mode ?? defaultMode(ctx);
    gated = false;
    degraded = false;
    baselineTools = restored?.baseline;
    if (!initialBaseline) initialBaseline = restored?.baseline ?? pi.getActiveTools();
    if (!baselineTools) baselineTools = initialBaseline;
    if (!startToolNames) startToolNames = new Set(availableToolNames());
    noteActive();
    if (restored === undefined && mode !== "off") persist();
    if (mode === "off") {
      setStatus(ctx);
      return;
    }
    syncMode(ctx);
  });

  // 分支没有本扩展状态条目时按默认重算，不继承上一分支的档位。
  pi.on("session_tree", async (_event, ctx) => {
    if (!startToolNames) startToolNames = new Set(availableToolNames());
    const restored = readState(ctx);
    mode = restored?.mode ?? defaultMode(ctx);
    gated = false;
    degraded = false;
    baselineTools = restored?.baseline ?? initialBaseline;
    if (!initialBaseline) initialBaseline = baselineTools;
    if (mode === "off") {
      setStatus(ctx);
      return;
    }
    syncMode(ctx);
  });

  pi.on("agent_settled", async (_event, ctx) => {
    setStatus(ctx);
  });
}
