// rex.ts — Rex 侧最小桥接（Pi 扩展模块，非真源部署件）
//
// 由 pi-orchestrator-rex 入口在 Rex 环境调用一次，注册唯一工具 rex_loop。
// 固定六个动作：
//   context  只读坐标（whoami 核验过的 session / window / block + 当前窗口 pane 列表）
//   status   只读主 pane 的 program_status 与是否 blocked（附带同屏准入状态展示）
//   rename   只改 whoami 所在主 tab 名，并同步本 Pi 会话名
//   enable   显式开启本 tab 的同屏准入（默认关闭；回报“同屏已启用”，不动布局）
//   disable  显式关闭本 tab 的同屏准入（回报“同屏已关闭”）
//   layout   「显式同屏」时才用的安全辅助：把一条**已验证归属**的原生子 tab 并排到主 block 旁。
//            目标几何（用户明确要求）：总 2 pane 时主副各 50%；总 3/4 pane 时主 40%、右侧 60%、右列上下等分，最多 4 pane；
//            放置前先惰性回收右侧已终态的同屏 pane（complete/failed/stopped），完成任务后的
//            pane 平时保留可查看，等下一次同屏派发才腾位。比例常量与布局算法只在
//            `skills/rex-loop/scripts/rex-geometry.mjs`，终态判定与 close 只在
//            `rex-pane-reclaim.mjs`；本文件不含比例算法，只核验证据与拼固定 argv。
//
// 另有一条不在工具参数里的自动路径（child-label.ts）：`tool_result` 钩子看到本会话以
// `machine: "local"` 启动的原生 run 时，把该子 tab 与 pane 标签改成 `🐙sub <label>`
// （无 label 时 `🐙sub <agent> <run 尾 4 位>`）。它沿用同一份 journal + 身份核验，
// 不覆盖人工改名、不动主 tab、不注入按键。
//
// 派发不再由本工具负责。默认后台走 pi-subagents 原生 async；只有用户明确要求 Rex 内可见 /
// 可插话时，才由主代理调 `subagent({ ..., async: true, options: { machine: "local" } })`。
// 原生放置自己拥有 pane、桥接 socket、steer/followup/abort、supervisor 与回报，本模块不复制。
// 旧的自建派发 / 跟进 / 回执 / 登记 / 收尾提醒代码已从活跃入口摘除，脚本文件保留离线，
// **不会**被静默回退调用（见 SKILL 与 operations.md）。
//
// 安全边界（任何一条不满足就拒绝，不重试）：
//   - 主 block 固定取 REX_BLOCK，且必须是完整 block ID；whoami 结果必须与之逐字相等。
//   - 全部 ID 必须是完整形式（session:/window:/block: + UUID），不接受短 ID 或猜测。
//   - rename 只改 whoami 所在主 tab，目标窗口不取调用方输入，改完复查实况。
//   - layout 只接受一个**本会话亲自启动的原生 run id**，两层归属都成立才动：
//     父会话层 = 本 Pi session 记录里结构化的 `subagent` / `subagent_launch` 工具结果
//     （`ctx.sessionManager.getBranch()` 的 `details`，不读消息正文）；
//     宿主层 = placed owner journal + 实况 session inspect。
//     其余全从 journal 读，不接受调用方给的 block / window / label，不猜「最新 tab」，不跑任何命令。
//     父会话未绑定、run 未登记或有多个候选、同 session、单 pane tab、子 Pi 仍在运行、未与本 tab 同窗，
//     任一不成立就拒绝；执行失败只回报事实并保持原生 tab，不恢复自建派发。
//
// 角色标记 PI_LOOP_ROLE 只是调度提示，不是安全认证；真正的边界是上面的 REX_BLOCK 一致性、
// 完整 ID 要求与固定 argv。依赖：仅 node 内置模块 + 可选 type-only 导入。

import { execFile } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { consentGateReason, consentKey, createConsentStore, readSessionId, type ConsentStore } from "./consent.ts";
import { createChildLabeler, isLocalPlacement } from "./child-label.ts";
import { reclaimFinishedPanes, type OwnedPane } from "./reclaim.ts";
import {
  CHILD_SHARE_PCT,
  RIGHT_MAX,
  canonicalShape,
  mainShareForCount,
  parseLayoutTree,
  planNextMove,
  resizePlan,
  verifyRatios,
} from "../../../../skills/rex-loop/scripts/rex-geometry.mjs";

export const TOOL_NAME = "rex_loop";
/** 固定脚本目录（skill 部署位置，dotfiles 真源经符号链接到此）。只剩只读坐标脚本在用。 */
export const SCRIPT_DIR = "/Users/panyu/.pi/agent/skills/rex-loop/scripts";
export const BUN = "/opt/homebrew/bin/bun";
export const REX = "rex";

export const ACTIONS = ["context", "status", "rename", "layout", "enable", "disable"] as const;
export type Action = (typeof ACTIONS)[number];

export const SIDES = ["right", "left"] as const;
export type Side = (typeof SIDES)[number];

export const MAX_NAME_CHARS = 60;
export const TIMEOUTS = { context: 15000, status: 15000, rename: 15000, layout: 20000 } as const;

/**
 * journal 短重试（只针对 unregistered-run 的放置竞态）：machine:local 原生放置后，
 * journal 由上游在 pane 创建成功后异步写盘；layout 若在写盘前到达，会误报
 * unregistered-run。仅当「父绑定可核验且该 run 由本会话 machine:local 启动」时，
 * 按固定短间隔重读 journal，最多 4 次、总等待约 2 秒；仍未出现就原样报
 * unregistered-run，不猜、不移动。其余失败（ambiguous-run、journal-invalid、
 * ownership-mismatch 等）不重试。
 */
export const JOURNAL_WAIT = { attempts: 4, intervalMs: 500 } as const;

const defaultWait = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
export const FULL_ID = {
  session: new RegExp(`^session:${UUID}$`),
  window: new RegExp(`^window:${UUID}$`),
  block: new RegExp(`^block:${UUID}$`),
} as const;

export function isFullId(kind: "session" | "window" | "block", value: unknown): value is string {
  return typeof value === "string" && FULL_ID[kind].test(value);
}

/** tab 名：一行、≤60 字符，不允许控制字符。用户指定名优先。 */
export function checkDisplayName(value: unknown): string {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Error("缺少 name（主 tab 新名称）");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error("name 不可包含控制字符");
  if ([...name].length > MAX_NAME_CHARS) throw new Error(`name 超过 ${MAX_NAME_CHARS} 字符`);
  return name;
}

/**
 * run id 只当文件名用：精确等于 placed owner journal 的文件名。
 * 拒绝路径分隔符、点目录与控制字符，绝不把调用方字符串拼进命令或路径。
 */
export function checkRunId(value: unknown): string {
  const run = String(value ?? "").trim();
  if (!run) throw new Error("缺少 run（本次原生放置返回的 run id）");
  if (!/^[A-Za-z0-9._-]{8,120}$/.test(run)) throw new Error("run 不是合法的 run id");
  if (run === "." || run === ".." || run.startsWith("-")) throw new Error("run 不是合法的 run id");
  return run;
}

/** 分栏比例（回退路径与显式覆盖）：子 pane（移动方）占主|右横分的百分比，1–99。
 *  默认值 60 只在形状不可解析的保守回退路径用； canonical 路径未显式传 ratio 时
 *  按总 pane 数取份额（见 rex-geometry.mjs 的 mainShareForCount）。 */
export function checkRatio(value: unknown): number {
  if (value === undefined || value === null || value === "") return CHILD_SHARE_PCT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new Error("ratio 必须是 1–99 的整数");
  return n;
}

export function checkSide(value: unknown): Side {
  if (value === undefined || value === null || value === "") return "right";
  const side = String(value).trim();
  if (!(SIDES as readonly string[]).includes(side)) throw new Error("side 只能是 right 或 left");
  return side as Side;
}

export type ExecOk = { ok: true; stdout: string };
/**
 * 失败也必须带 stdout：脚本失败时把 JSON 诊断写在 stdout 上，丢掉它就只能靠猜。
 * `detail` 只装 stderr 或与参数无关的说明，绝不装完整命令行。
 */
export type ExecFail = { ok: false; code: string | number | null; detail: string; timedOut: boolean; stdout?: string };
export type ExecResult = ExecOk | ExecFail;
export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeout?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

/** execFile 包装：命令与参数都走数组，永不经过 shell。 */
export const execFileExec: ExecFn = (cmd, args, opts = {}) =>
  new Promise<ExecResult>((done) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeout ?? 15000,
        maxBuffer: 2 * 1024 * 1024,
        signal: opts.signal,
        encoding: "utf8",
        env: process.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as NodeJS.ErrnoException & { killed?: boolean };
          const stderrText = String(stderr ?? "").trim();
          const fallback =
            typeof err.code === "string"
              ? String(err.message ?? "").trim()
              : `退出码 ${err.code ?? "error"}（无 stderr）`;
          done({
            ok: false,
            code: err.code ?? null,
            detail: (stderrText || fallback).slice(0, 300),
            timedOut: Boolean(err.killed),
            stdout: String(stdout ?? ""),
          });
          return;
        }
        done({ ok: true, stdout: String(stdout ?? "") });
      },
    );
  });

export type ToolResult = {
  ok: boolean;
  code?: string;
  error?: string;
  instruction?: string;
  [key: string]: unknown;
};

export type RexParams = {
  action: Action;
  name?: string;
  run?: string;
  side?: string;
  ratio?: number | string;
};

export type RexRuntimeOptions = {
  exec?: ExecFn;
  env?: Record<string, string | undefined>;
  scriptDir?: string;
  /** rename 成功后同步命名本 Pi 会话；由入口注入，未注入时只改 tab。 */
  namePiSession?: (name: string) => void;
  /** 双环境冲突探针：由入口注入，命中时只允许 context/status。 */
  conflict?: () => boolean;
  /** Pi agent 目录（放置日志的根）；测试注入用。 */
  agentDir?: string;
  /** pi-subagents 临时根（status.json 所在）；缺省由 helper 按 env/tmpdir 解析，测试注入用。 */
  tempRoot?: string;
  /** journal 短重试参数与 sleep 注入（离线测试用）；缺省 JOURNAL_WAIT + 真实 setTimeout。 */
  journalWait?: { attempts?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> };
  /** 同屏准入状态存储注入（离线测试用）；缺省新建进程内 store。 */
  consent?: ConsentStore;
};

const fail = (code: string, error: string, extra: Record<string, unknown> = {}): ToolResult => ({
  ok: false,
  code,
  error,
  ...extra,
});

/** pi-subagents 原生放置的 owner journal：`<agentDir>/pi-subagents/herdr-run-journal/<runId>.json`。 */
export function journalDir(agentDir: string = join(homedir(), ".pi", "agent")): string {
  return join(agentDir, "pi-subagents", "herdr-run-journal");
}

export type PlacedIdentity = {
  runId: string;
  machineId: string;
  target: string;
  session: string;
  workspaceId: string;
  tabId: string;
  paneId: string;
  terminalId: string;
  agentName: string;
  nativeSessionId: string;
  cwd: string;
  runtimeDir: string;
};

export type JournalRead = { ok: true; identity: PlacedIdentity } | { ok: false; result: ToolResult };

/**
 * 工具可见的 run id 与放置日志文件名的差异：日志名 = 父 runId 截 48 + `_` + 16 hex
 * （`pi-subagents/src/runs/shared/herdr-placed-run.js:38` safeRunId）。
 * 这里支持两种精确写法，且**任一歧义都拒绝**：
 *   - 完整日志名（与文件名逐字相等）
 *   - 父 runId（只匹配 `<runId>_<16 hex>.json`，必须唯一）
 */
const JOURNAL_SUFFIX = /_[0-9a-f]{16}$/;

export function resolveJournalRunId(run: string, agentDir?: string): { ok: true; runId: string } | { ok: false; result: ToolResult } {
  const dir = journalDir(agentDir);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return { ok: false, result: fail("unregistered-run", "没有放置日志目录（未登记）", { retryable: false }) };
  }
  if (names.includes(`${run}.json`)) return { ok: true, runId: run };
  const exact = new RegExp(`^${run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_[0-9a-f]{16}\\.json$`);
  const hits = names.filter((name) => exact.test(name));
  if (hits.length === 1) return { ok: true, runId: hits[0].slice(0, -".json".length) };
  if (hits.length > 1) {
    return {
      ok: false,
      result: fail("ambiguous-run", `该 run id 对应多个放置日志（${hits.length} 个）；拒绝猜测`, {
        retryable: false,
        candidates: hits.slice(0, 8),
      }),
    };
  }
  return { ok: false, result: fail("unregistered-run", `没有该 run 的放置日志（未登记）：${run}`, { retryable: false }) };
}

/** 父 runId 候选：完整日志名本身，以及去掉 `_<16 hex>` 后的工具可见 id。 */
export function publicRunIds(journalRunId: string): string[] {
  const out = [journalRunId];
  if (JOURNAL_SUFFIX.test(journalRunId)) out.push(journalRunId.replace(JOURNAL_SUFFIX, ""));
  return out;
}

/** 能启动原生放置（或 workflow 子代理）的工具名；只从这些结构化结果里取 run id。
 *  `subagent_workflow` 是 0.90 的 workflow 脚本入口（顶层 `subagent` 已拒绝 `workflow` 字段）。 */
export const PLACED_LAUNCH_TOOLS = ["subagent", "subagent_launch", "subagent_workflow"] as const;

/**
 * 同屏准入门覆盖的派发工具（与 PLACED_LAUNCH_TOOLS 同集）：只看这些工具调用入参里的
 * `machine: "local"`（0.91 schema 中 `machine` 在 `subagent` / `subagent_workflow` 的
 * `options` 里；`subagent_launch` 入参没有 machine 字段，天然不命中）。
 */
export const GATED_LAUNCH_TOOLS = PLACED_LAUNCH_TOOLS;

export type ParentBinding =
  | { ok: true; sessionId: string; runs: Set<string>; localRuns: Set<string> }
  | { ok: false; result: ToolResult };

function collectRunIds(value: unknown, into: Set<string>, depth: number): void {
  if (!value || typeof value !== "object" || depth > 3) return;
  const record = value as Record<string, unknown>;
  // workflow 聚合结果 fail-closed：只递归 `results[]` 里已登记的子 run；顶层 runId/asyncId
  // 是 workflow 自己的 run（没有独立 pane），不能进布局/回收的归属集合。
  if (record.mode !== "workflow") {
    for (const key of ["runId", "asyncId"] as const) {
      const id = record[key];
      if (typeof id === "string" && id.trim()) into.add(id.trim());
    }
  }
  const results = record["results"];
  if (Array.isArray(results)) for (const item of results) collectRunIds(item, into, depth + 1);
}

/**
 * 父会话绑定：只用**本 Pi session 的会话记录里的结构化工具结果**（不是消息文本）。
 * `ctx.sessionManager.getBranch()` 返回当前 session 已落盘的 entries；只看
 * `message.role === "toolResult"` 且 `toolName` 属于 PLACED_LAUNCH_TOOLS 的 `details`。
 *
 * 读不到 sessionManager / sessionId / branch，或记录里没有该 run：一律 fail closed。
 * 不靠 journal、不靠消息正文、不靠 label，也不写任何状态。
 *
 * `localRuns` 是其中由本会话以 `machine: "local"` 启动的 run（按 toolCallId 配对
 * assistant 消息里结构化的 toolCall arguments，复用 `isLocalPlacement` 判定；
 * 配不上或 arguments 缺失时不算 local）。供 journal 未就绪时的有限短重试做门槛。
 */
export function readParentBinding(ctx: unknown): ParentBinding {
  const sm = (ctx as { sessionManager?: Record<string, unknown> } | undefined)?.sessionManager;
  const sessionId = typeof sm?.getSessionId === "function" ? String((sm.getSessionId as () => unknown)() ?? "").trim() : "";
  if (!sm || typeof sm.getBranch !== "function" || !sessionId) {
    return {
      ok: false,
      result: fail("parent-unbound", "读不到本 Pi 会话记录（sessionManager/sessionId），无法证明该 run 由本会话启动；不动它", {
        retryable: false,
      }),
    };
  }
  let branch: unknown;
  try {
    branch = (sm.getBranch as () => unknown)();
  } catch {
    return {
      ok: false,
      result: fail("parent-unbound", "读取本 Pi 会话记录失败，无法证明该 run 由本会话启动；不动它", { retryable: false }),
    };
  }
  const runs = new Set<string>();
  const localRuns = new Set<string>();
  /** toolCallId → 该次 subagent 调用的入参是否 machine:local（只读结构化 arguments）。 */
  const localToolCalls = new Set<string>();
  for (const entry of Array.isArray(branch) ? branch : []) {
    const message = (entry as { type?: unknown; message?: unknown })?.type === "message"
      ? ((entry as { message?: Record<string, unknown> }).message ?? null)
      : null;
    if (!message) continue;
    if (message.role === "assistant") {
      for (const part of Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : []) {
        if (part?.type !== "toolCall") continue;
        if (!(PLACED_LAUNCH_TOOLS as readonly string[]).includes(String(part.name ?? ""))) continue;
        if (isLocalPlacement(part.arguments)) localToolCalls.add(String(part.id ?? ""));
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    if (!(PLACED_LAUNCH_TOOLS as readonly string[]).includes(String(message.toolName ?? ""))) continue;
    const fromThisCall = new Set<string>();
    collectRunIds(message.details, fromThisCall, 0);
    for (const id of fromThisCall) runs.add(id);
    if (localToolCalls.has(String(message.toolCallId ?? ""))) for (const id of fromThisCall) localRuns.add(id);
  }
  return { ok: true, sessionId, runs, localRuns };
}

/**
 * 只读放置日志。日志由上游在 pane 创建成功后用 `wx` 写一次（state=ready），因此
 * 「文件存在」＝该 run 的 pane 确实由 pi-subagents 创建并被记录，不需要猜。
 * 不跟随符号链接；不读日志以外的任何文件。
 */
export function readJournal(runId: string, agentDir?: string): JournalRead {
  const file = join(journalDir(agentDir), `${runId}.json`);
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(file);
  } catch {
    return { ok: false, result: fail("unregistered-run", `没有该 run 的放置日志（未登记）：${runId}`, { retryable: false }) };
  }
  if (!info.isFile()) {
    return { ok: false, result: fail("unregistered-run", "放置日志不是普通文件（拒绝符号链接）", { retryable: false }) };
  }
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ok: false, result: fail("journal-invalid", "放置日志不是合法 JSON", { retryable: false }) };
  }
  if (parsed?.version !== 1 || parsed?.state !== "ready") {
    return { ok: false, result: fail("journal-invalid", "放置日志版本或状态不符（不是 ready）", { retryable: false }) };
  }
  const identity = parsed?.identity;
  const fields = ["runId", "machineId", "target", "session", "tabId", "paneId", "terminalId", "nativeSessionId"] as const;
  for (const key of fields) {
    if (typeof identity?.[key] !== "string" || !identity[key].trim()) {
      return { ok: false, result: fail("journal-invalid", `放置日志缺少 ${key}`, { retryable: false }) };
    }
  }
  if (identity.runId !== runId) {
    return { ok: false, result: fail("journal-invalid", "放置日志的 runId 与文件名不一致", { retryable: false }) };
  }
  return { ok: true, identity: identity as PlacedIdentity };
}

/**
 * 主窗口里包含主 block 的那一层布局树。没有 layout 字段（旧实况）或找不到主 block 时返回 null，
 * 由调用方走保守路径（不解析形状、不做等分）。
 */
export function findMainLayer(view: any, windowId: string, mainBlockId: string) {
  const window = (Array.isArray(view?.windows) ? view.windows : []).find((w: any) => w?.window_id === windowId);
  for (const layer of Array.isArray(window?.layers) ? window.layers : []) {
    const parsed = parseLayoutTree(layer?.layout);
    if (parsed.ok && parsed.leaves.includes(mainBlockId)) return { layer, parsed };
  }
  return null;
}

/**
 * 本会话、本机原生放置的 journal 清单（只读扫描）。调用方再按 paneId 与父会话绑定
 * 过滤出「右侧同屏 pane → 拥有它的 run」映射；其余 journal 一律不碰。
 */
export function scanOwnedJournals(agentDir: string | undefined, sessionId: string) {
  const dir = journalDir(agentDir);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const out: Array<{ journalRunId: string; identity: PlacedIdentity }> = [];
  for (const name of names) {
    const runId = name.slice(0, -".json".length);
    const journal = readJournal(runId, agentDir);
    if (!journal.ok) continue;
    if (journal.identity.machineId !== "local" || journal.identity.target !== "local") continue;
    if (journal.identity.session !== sessionId) continue;
    out.push({ journalRunId: runId, identity: journal.identity });
  }
  return out;
}

export function createRexRuntime(options: RexRuntimeOptions = {}) {
  const exec = options.exec ?? execFileExec;
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  const scriptDir = options.scriptDir ?? SCRIPT_DIR;
  const namePiSession = options.namePiSession;
  const conflict = options.conflict;
  const agentDir = options.agentDir;
  const journalWait = {
    attempts: options.journalWait?.attempts ?? JOURNAL_WAIT.attempts,
    intervalMs: options.journalWait?.intervalMs ?? JOURNAL_WAIT.intervalMs,
    sleep: options.journalWait?.sleep ?? defaultWait,
  };

  const role = () => String(env.PI_LOOP_ROLE ?? "").trim();
  /** 同屏准入状态：复合键（Pi session + Rex session/window/主 block）绑定，默认关闭；只有 enable/disable 动作写。 */
  const consent: ConsentStore = options.consent ?? createConsentStore();

  /** 当前 tab 的复合准入键：Rex identity（whoami 核验）+ 本 Pi session id；任一分量缺失返回 ""。 */
  function consentKeyNow(id: { ok: true; value: any } | ToolResult, ctx?: unknown): string {
    if (!id.ok) return "";
    return consentKey({
      piSessionId: readSessionId(ctx),
      rexSessionId: String(id.value?.session_id ?? ""),
      rexWindowId: String(id.value?.window_id ?? ""),
      rexBlockId: String(id.value?.block_id ?? ""),
    });
  }

  async function script(name: string, args: string[], timeout: number, signal?: AbortSignal) {
    return exec(BUN, [join(scriptDir, name), ...args], { timeout, signal });
  }

  function parseJson(stdout: string): { ok: true; value: any } | { ok: false } {
    try {
      return { ok: true, value: JSON.parse(String(stdout ?? "").trim()) };
    } catch {
      return { ok: false };
    }
  }

  // REX_BLOCK 是唯一允许的主 block 来源；rex-context.mjs 内部用 whoami 校验。
  async function identity(signal?: AbortSignal) {
    const envBlock = String(env.REX_BLOCK ?? "").trim();
    if (!isFullId("block", envBlock)) {
      return fail("no-rex-block", "REX_BLOCK 缺失或不是完整 block ID；本工具只在 Rex 终端内可用");
    }
    const out = await script("rex-context.mjs", [], TIMEOUTS.context, signal);
    if (!out.ok) {
      return fail("context-failed", `rex-context.mjs 失败（${out.code ?? "error"}）：${out.detail}`, {
        timed_out: out.timedOut,
      });
    }
    const parsed = parseJson(out.stdout);
    if (!parsed.ok) return fail("protocol-error", "rex-context.mjs 输出不是 JSON");
    const value = parsed.value;
    if (!value?.ok) return fail(value?.reason ?? "context-failed", String(value?.detail ?? "坐标读取失败"));
    if (value.block_id !== envBlock) {
      return fail("identity-mismatch", "whoami 的 block 与 REX_BLOCK 不一致；停止，不猜测目标");
    }
    if (!isFullId("session", value.session_id) || !isFullId("window", value.window_id)) {
      return fail("identity-mismatch", "session 或 window 不是完整 ID；停止");
    }
    return { ok: true as const, value };
  }

  /** 只读坐标：不回传整棵 layout 树，只给当前窗口的 pane ID 与标签。 */
  function compactContext(value: any) {
    const layers = Array.isArray(value?.layers) ? value.layers : [];
    return {
      session_id: value.session_id,
      window_id: value.window_id,
      block_id: value.block_id,
      session_label: value.session_label ?? null,
      window_label: value.window_label ?? null,
      focused_block_id: value.focused_block_id ?? null,
      panes: layers.flatMap((layer: any) =>
        (Array.isArray(layer?.blocks) ? layer.blocks : []).map((b: any) => ({
          block_id: b?.block_id ?? null,
          label: b?.label ?? null,
        })),
      ),
    };
  }

  async function actionContext(signal?: AbortSignal): Promise<ToolResult> {
    const id = await identity(signal);
    if (!id.ok) return id;
    return { ok: true, code: "ok", role: role() || "main", ...compactContext(id.value) };
  }

  /** 一个 block 的运行记录：优先主 Pi 交互记录（无 id）。 */
  async function programRecord(sessionId: string, blockId: string, signal?: AbortSignal) {
    const out = await exec(
      REX,
      ["api", "call", "-s", sessionId, "com.superlogical.terminal.program_status", JSON.stringify({ block_id: blockId })],
      { timeout: TIMEOUTS.status, signal },
    );
    if (!out.ok) return { ok: false as const, detail: out.detail, code: out.code ?? null };
    const parsed = parseJson(out.stdout);
    if (!parsed.ok) return { ok: false as const, detail: "program_status 输出不是 JSON", code: "protocol-error" };
    const records = Array.isArray(parsed.value?.records) ? parsed.value.records : [];
    const main = records.filter((r: any) => r && !r.id);
    const chosen = main.find((r: any) => r.app === "pi") ?? main.find((r: any) => r.app !== "pi-subagents") ?? main[0] ?? null;
    return { ok: true as const, record: chosen };
  }

  /** 主 pane 实况：只报本 pane，不聚合 peer（peer 状态归 pi-subagents 原生 status）。 */
  async function actionStatus(signal?: AbortSignal, ctx?: unknown): Promise<ToolResult> {
    const id = await identity(signal);
    if (!id.ok) return id;
    const { session_id, block_id, window_id } = id.value;
    const probe = await programRecord(session_id, block_id, signal);
    if (!probe.ok) return fail("status-failed", `program_status 失败（${probe.code ?? "error"}）：${probe.detail}`);
    return {
      ok: true,
      code: "ok",
      role: role() || "main",
      session_id,
      window_id,
      block_id,
      app: probe.record?.app ?? null,
      state: probe.record?.state ?? null,
      msg: probe.record?.msg ?? null,
      blocked: probe.record?.state === "blocked",
      // 同屏准入状态只读展示：不在这里改状态，改动只能走 enable/disable。
      same_screen: consent.enabled(consentKeyNow(id, ctx)) ? "enabled" : "disabled",
      peers_hint: 'Rex 内可见的子任务用 subagent({ action: "status", id }) 查；本工具不再聚合 peer',
    };
  }

  /**
   * 同屏准入：显式 enable。默认关闭；状态绑定**当前 tab**（whoami 核验的 Rex
   * session+window+主 block）加本 Pi session id，多个 Rex tab 并行同屏时互不影响，
   * 新 tab 默认关闭。不操作窗口布局、不派发任何东西；只改状态并明确回报“同屏已启用”。
   */
  async function actionEnable(ctx?: unknown): Promise<ToolResult> {
    if (role() === "peer") {
      return fail("peer-no-consent", "PI_LOOP_ROLE=peer：peer 不能变更同屏准入状态");
    }
    const id = await identity();
    if (!id.ok) {
      return fail(id.code ?? "identity-failed", `同屏准入前先核验本 tab 的 Rex 坐标：${id.error ?? "坐标读取失败"}`);
    }
    const key = consentKeyNow(id, ctx);
    if (!consent.enable(key)) {
      return fail("parent-unbound", "读不到本 Pi 会话 ID 或 Rex 坐标不完整，无法绑定同屏准入状态；拒绝开启");
    }
    return {
      ok: true,
      code: "ok",
      consent: true,
      session_id: id.value.session_id,
      window_id: id.value.window_id,
      block_id: id.value.block_id,
      message: "同屏已启用",
      instruction:
        '同屏已启用：本 tab 内 subagent / subagent_workflow 的 options.machine="local" 放行，' +
        '走 pi-subagents 原生放置后再用 rex_loop layout 并排。其它 tab 与会话不受影响；用 disable 关闭本 tab。',
    };
  }

  /** 同屏准入：显式 disable，只关本 tab，回到默认关闭并回报“同屏已关闭”。 */
  async function actionDisable(ctx?: unknown): Promise<ToolResult> {
    if (role() === "peer") {
      return fail("peer-no-consent", "PI_LOOP_ROLE=peer：peer 不能变更同屏准入状态");
    }
    const id = await identity();
    if (!id.ok) {
      return fail(id.code ?? "identity-failed", `关闭同屏准入前先核验本 tab 的 Rex 坐标：${id.error ?? "坐标读取失败"}`);
    }
    const key = consentKeyNow(id, ctx);
    if (!key) {
      return fail("parent-unbound", "读不到本 Pi 会话 ID 或 Rex 坐标不完整，无法定位要关闭的准入状态");
    }
    const was = consent.enabled(key);
    consent.disable(key);
    return {
      ok: true,
      code: "ok",
      consent: false,
      session_id: id.value.session_id,
      window_id: id.value.window_id,
      block_id: id.value.block_id,
      changed: was,
      message: "同屏已关闭",
      instruction: '同屏已关闭（仅本 tab）：machine="local" 的可见放置重新被拒；其它 tab 不受影响，普通后台派发不受影响。',
    };
  }

  /**
   * 同屏准入门（tool_call 前置，不是事后 layout 拦截）：
   *   - 只看 subagent / subagent_workflow / subagent_launch 的入参；`machine: "local"`
   *     才需要准入（其余值是 SSH/Herdr 机器，不是本终端可见放置）。
   *   - 未 enable（含读不到 Rex 坐标 / Pi session id）→ block，错误里写明怎么开、后台怎么走。
   *   - 普通后台派发、管理/控制/查询动作、无 machine 字段的 subagent_launch 审批：一律放行。
   *   - store 从未 enable 过时走零 exec 快速拒绝，不给每次后台调用加坐标探测开销。
   * 返回 undefined 表示放行（Pi 约定），与 pi-orchestrator 的 tool_call 拦截同一形状。
   */
  async function guard(toolName: string, input: unknown, ctx: unknown): Promise<{ block: true; reason: string } | undefined> {
    if (!(GATED_LAUNCH_TOOLS as readonly string[]).includes(String(toolName ?? ""))) return undefined;
    if (!isLocalPlacement(input)) return undefined;
    if (!consent.anyEnabled()) return { block: true, reason: consentGateReason() };
    const id = await identity();
    if (!id.ok) return { block: true, reason: consentGateReason() };
    if (consent.enabled(consentKeyNow(id, ctx))) return undefined;
    return { block: true, reason: consentGateReason() };
  }

  /** 实况窗口标签；读不到返回 null，由调用方拒绝，不猜目标。 */
  async function windowLabel(sessionId: string, windowId: string, signal?: AbortSignal): Promise<string | null> {
    const out = await exec(REX, ["window", "inspect", "-s", sessionId, windowId, "--json"], {
      timeout: TIMEOUTS.status,
      signal,
    });
    if (!out.ok) return null;
    const parsed = parseJson(out.stdout);
    if (!parsed.ok) return null;
    const label = parsed.value?.label;
    return typeof label === "string" ? label : null;
  }

  /**
   * 只改 whoami 所在主 tab 的标签：目标窗口固定取 identity()，不接受调用方指定。
   * 改前读一次、改后复查实况；名称未变时不改 tab。接入 Pi 会话命名时同步命名。
   */
  async function actionRename(params: RexParams, signal?: AbortSignal): Promise<ToolResult> {
    if (role() === "peer") {
      return fail("peer-no-rename", "PI_LOOP_ROLE=peer：peer 只改自己的 Pi session 名，不改主 tab");
    }
    let name: string;
    try {
      name = checkDisplayName(params.name);
    } catch (error) {
      return fail("invalid-params", (error as Error).message);
    }
    const id = await identity(signal);
    if (!id.ok) return id;
    const { session_id, window_id } = id.value;

    const before = await windowLabel(session_id, window_id, signal);
    if (before === null) {
      return fail("precheck-failed", "读不到当前主 tab 标签；停止，不猜目标", { window_id });
    }
    let changed = false;
    if (before !== name) {
      const renamed = await exec(REX, ["window", "rename", "-s", session_id, window_id, name], {
        timeout: TIMEOUTS.rename,
        signal,
      });
      if (!renamed.ok) {
        return fail("rename-failed", `window rename 失败（${renamed.code ?? "error"}）：${renamed.detail}`, {
          window_id,
          before,
          retryable: false,
          instruction: "改名结果未确认：先 action=context 核对标签，不重复发送，不重建 tab 或 pane",
        });
      }
      const after = await windowLabel(session_id, window_id, signal);
      if (after !== name) {
        return fail("rename-unverified", `改名未确认：实况标签 ${JSON.stringify(after)} ≠ 请求 ${JSON.stringify(name)}`, {
          window_id,
          before,
          requested: name,
        });
      }
      changed = true;
    }

    let piSession: Record<string, unknown> = { named: false, reason: "未接入本 Pi 会话命名" };
    if (namePiSession) {
      try {
        namePiSession(name);
        piSession = { named: true };
      } catch (error) {
        piSession = { named: false, error: String((error as Error)?.message ?? error).slice(0, 200) };
      }
    }
    return { ok: true, code: "ok", session_id, window_id, label: name, before, changed, pi_session: piSession };
  }

  /** 会话实况里的全部 block，连同归属 window。 */
  function blocksOf(view: any): Array<{ window_id?: string; block: any }> {
    const out: Array<{ window_id?: string; block: any }> = [];
    for (const window of Array.isArray(view?.windows) ? view.windows : []) {
      const wid = isFullId("window", window?.window_id) ? window.window_id : undefined;
      for (const layer of Array.isArray(window?.layers) ? window.layers : []) {
        for (const block of Array.isArray(layer?.blocks) ? layer.blocks : []) out.push({ window_id: wid, block });
      }
    }
    return out;
  }

  async function sessionView(sessionId: string, signal?: AbortSignal) {
    const out = await exec(REX, ["session", "inspect", sessionId, "--json"], { timeout: TIMEOUTS.status, signal });
    if (!out.ok) return { ok: false as const, detail: out.detail, code: out.code ?? null };
    const parsed = parseJson(out.stdout);
    if (!parsed.ok) return { ok: false as const, detail: "session inspect 输出不是 JSON", code: "protocol-error" };
    if (parsed.value?.session_id !== sessionId) {
      return { ok: false as const, detail: "session inspect 返回的 session 不一致", code: "identity-mismatch" };
    }
    return { ok: true as const, view: parsed.value };
  }

  /**
   * 显式同屏的极简按需分栏：把一条**本会话启动的原生子 tab**移到主 block 的右侧/左侧。
   *
   * 证据分两层，缺一不可：
   *   1. 父会话绑定：本 Pi session 记录（`ctx.sessionManager.getBranch()`）里存在结构化的
   *      `subagent` / `subagent_launch` 工具结果，其 `details` 带这个 run id；不看消息文本。
   *   2. 宿主归属：上游 placed owner journal 的 `session/tabId/paneId` 与实况 session inspect 一致。
   * 调用方只能给 run id（完整日志名或父 runId）；block / window / label 一律从日志读，
   * 因此不存在「猜最新 tab」「按 label 认领」「把任意 block 拖过来」的路径。
   *
   * 拒绝条件（任一成立就停，原生 tab 保持原样）：
   *   非 Rex 主进程角色、run 未登记或有多个候选、日志不合法、**不属于本父会话**、
   *   跨 Rex session、block 与主 block 相同、子 tab 与主 tab 同窗、
   *   子 tab 不是只有一个 pane 的放置 tab、block 已不在实况、
   *   子 pane 内已不是运行中的 Pi（退出即拒绝）、
   *   右侧已有 3 个未结束同屏 pane、右侧存在归属不明 pane。
   * 放置前先惰性回收右侧已终态（complete/failed/stopped）的本会话 pane；
   * 回收失败只报告不重试，完成后的 pane 平时保留可查看。
   */
  async function actionLayout(params: RexParams, signal?: AbortSignal, ctx?: unknown): Promise<ToolResult> {
    if (role() === "peer") {
      return fail("peer-no-layout", "PI_LOOP_ROLE=peer：peer 不调整布局");
    }
    if (conflict?.()) {
      return fail("environment-conflict", "Rex 与 Herdr 标记同时成立：不调整布局，先选一侧环境");
    }
    let runId: string;
    let side: Side;
    let ratio: number;
    let ratioExplicit = false;
    try {
      runId = checkRunId(params.run);
      side = checkSide(params.side);
      ratioExplicit = params.ratio !== undefined && params.ratio !== null && params.ratio !== "";
      ratio = checkRatio(params.ratio);
    } catch (error) {
      return fail("invalid-params", (error as Error).message);
    }

    const id = await identity(signal);
    if (!id.ok) return id;
    const { session_id: sessionId, window_id: mainWindow, block_id: mainBlock } = id.value;

    let resolved = resolveJournalRunId(runId, agentDir);
    let binding: ParentBinding | null = null;
    if (!resolved.ok && resolved.result.code === "unregistered-run") {
      // 放置竞态：父绑定可核验且该 run 由本会话 machine:local 启动时，journal 可能还没写盘。
      // 只在这种窄前提下有限短重试；其余（含父绑定不可核验的 foreign run）立即原样失败。
      binding = readParentBinding(ctx);
      const parentRunId = JOURNAL_SUFFIX.test(runId) ? runId.replace(JOURNAL_SUFFIX, "") : runId;
      const localDispatch = binding.ok && (binding.localRuns.has(runId) || binding.localRuns.has(parentRunId));
      if (localDispatch) {
        for (let attempt = 0; attempt < journalWait.attempts; attempt++) {
          if (signal?.aborted) break;
          await journalWait.sleep(journalWait.intervalMs);
          if (signal?.aborted) break;
          const retried = resolveJournalRunId(runId, agentDir);
          if (retried.ok || retried.result.code !== "unregistered-run") {
            resolved = retried;
            break;
          }
        }
      }
    }
    if (!resolved.ok) return resolved.result;
    const journal = readJournal(resolved.runId, agentDir);
    if (!journal.ok) return journal.result;
    const placed = journal.identity;

    // 父会话绑定：只认本 Pi session 记录里结构化的 subagent 工具结果，不认消息文本、不只看 Rex session。
    const bound = binding ?? readParentBinding(ctx);
    if (!bound.ok) return bound.result;
    const wanted = publicRunIds(placed.runId);
    if (!wanted.some((runIdValue) => bound.runs.has(runIdValue))) {
      return fail("not-parent-run", "该 run 不是本 Pi 会话启动的（会话记录里没有对应的 subagent 工具结果）；不动它", {
        retryable: false,
        parent_session: bound.sessionId,
        known_runs: bound.runs.size,
        instruction: "只对本会话亲自启动的 run 分栏；不要用其它会话、旧会话或文本中出现的 run id",
      });
    }

    if (placed.machineId !== "local" || placed.target !== "local") {
      return fail("foreign-machine", "该 run 不是本机原生放置（machineId/target 不是 local）", { retryable: false });
    }
    if (placed.session !== sessionId) {
      return fail("foreign-session", "该 run 属于另一个 Rex session；不动它", { retryable: false });
    }
    if (!isFullId("window", placed.tabId) || !isFullId("block", placed.paneId)) {
      return fail("journal-invalid", "放置日志的 tabId 或 paneId 不是完整 ID", { retryable: false });
    }
    if (placed.paneId === mainBlock) {
      return fail("same-block", "该 run 的 pane 就是本主 block；不移动", { retryable: false });
    }
    if (placed.tabId === mainWindow) {
      return fail("same-window", "该 run 的 tab 与本主 tab 相同；不重排", { retryable: false });
    }

    const before = await sessionView(sessionId, signal);
    if (!before.ok) {
      return fail("precheck-failed", `读不到 session 实况（${before.code ?? "error"}）：${before.detail}`, {
        retryable: false,
      });
    }
    const blocks = blocksOf(before.view);
    const child = blocks.find((entry) => entry.block?.block_id === placed.paneId);
    if (!child) {
      return fail("block-gone", "该 pane 已不在实况（已退出或已关闭）；不移动", { retryable: false });
    }
    if (child.window_id !== placed.tabId) {
      return fail("ownership-mismatch", "实况里该 block 的窗口与放置日志不一致；不猜归属，不移动", {
        retryable: false,
      });
    }
    const childWindowBlocks = blocks.filter((entry) => entry.window_id === placed.tabId);
    if (childWindowBlocks.length !== 1) {
      return fail("multi-pane-tab", "该 tab 不止一个 pane，移动可能影响其它 pane；拒绝", {
        pane_count: childWindowBlocks.length,
        retryable: false,
      });
    }
    const mainEntry = blocks.find((entry) => entry.block?.block_id === mainBlock);
    if (!mainEntry || mainEntry.window_id !== mainWindow) {
      return fail("identity-mismatch", "实况里主 block 不在 whoami 的窗口；停止", { retryable: false });
    }

    // 子 pane 里必须还是活着的 Pi：用 program_status 判定，退出/停止一律拒绝。
    const probe = await programRecord(sessionId, placed.paneId, signal);
    if (!probe.ok) {
      return fail("precheck-failed", `读不到子 pane 的运行记录（${probe.code ?? "error"}）：${probe.detail}`, {
        retryable: false,
      });
    }
    const app = probe.record?.app ?? null;
    const state = probe.record?.state ?? null;
    if (app !== "pi") {
      return fail("not-a-pi-pane", `子 pane 里不是 Pi（app=${JSON.stringify(app)}）；不移动`, { retryable: false });
    }
    if (state === "exited" || state === "stopped") {
      return fail("child-exited", `子 Pi 已退出（state=${state}）；不移动`, { retryable: false });
    }

    // ── 惰性回收：右侧已终态的本会话 pane 先腾位；运行中/未知/外属 pane 一律不动 ──
    const paneOwner = new Map<string, OwnedPane>();
    for (const entry of scanOwnedJournals(agentDir, sessionId)) {
      const identity = entry.identity;
      if (!isFullId("block", identity.paneId)) continue;
      if (!publicRunIds(entry.journalRunId).some((runIdValue) => bound.runs.has(runIdValue))) continue;
      paneOwner.set(identity.paneId, {
        paneId: identity.paneId,
        journalRunId: entry.journalRunId,
        publicIds: publicRunIds(entry.journalRunId),
        identity,
      });
    }
    const mainLayerBefore = findMainLayer(before.view, mainWindow, mainBlock);
    const shapeBefore = mainLayerBefore ? canonicalShape(mainLayerBefore.parsed, mainBlock) : { ok: false as const };
    const rightBefore = shapeBefore.ok
      ? shapeBefore.rightLeaves
      : blocks
          .filter((entry) => entry.window_id === mainWindow)
          .map((entry) => entry.block?.block_id)
          .filter((id): id is string => typeof id === "string" && id && id !== mainBlock);
    const reclaim = await reclaimFinishedPanes(
      { exec, bun: BUN, scriptDir, programRecord, tempRoot: options.tempRoot },
      { sessionId, owned: rightBefore.flatMap((id) => (paneOwner.has(id) ? [paneOwner.get(id) as OwnedPane] : [])), signal },
    );
    const reclaimedPaneIds = new Set(reclaim.reclaimed.map((out) => out.pane_id));

    // 回收改变了布局时重读实况；关闭失败/保留的 pane 以实况为准。
    let current = before;
    if (reclaim.reclaimed.length > 0) {
      const mid = await sessionView(sessionId, signal);
      if (!mid.ok) {
        return fail("precheck-failed", `回收后读不到 session 实况（${mid.code ?? "error"}）：${mid.detail}`, {
          retryable: false,
          reclaim,
        });
      }
      current = mid;
    }
    const blocksNow = blocksOf(current.view);
    const layerNow = findMainLayer(current.view, mainWindow, mainBlock);
    const shapeNow = layerNow ? canonicalShape(layerNow.parsed, mainBlock) : { ok: false as const };
    const rightNow = shapeNow.ok
      ? shapeNow.rightLeaves
      : blocksNow
          .filter((entry) => entry.window_id === mainWindow)
          .map((entry) => entry.block?.block_id)
          .filter((id): id is string => typeof id === "string" && id && id !== mainBlock);

    // 归属不明（非本会话放置/手动创建）的右侧 pane 存在时不做同屏放置：等分 resize 会
    // 改变无关 pane 的大小，宁可拒绝也不动它们。
    const foreignPanes = rightNow.filter((id) => !paneOwner.has(id));
    if (foreignPanes.length > 0) {
      return fail("foreign-pane", "主窗口右侧有归属不明的 pane；为不移动无关 pane，本次不做同屏放置", {
        retryable: false,
        foreign_panes: foreignPanes,
        reclaim,
      });
    }
    if (rightNow.length >= RIGHT_MAX) {
      return fail("layout-limit", `右侧已有 ${rightNow.length} 个同屏 pane 且均未结束；最多 ${RIGHT_MAX} 个`, {
        retryable: false,
        right_panes: rightNow,
        reclaim,
        instruction: "等一个同屏代理结束后再派发，或先 subagent({ action: \"stop\" }) 终止一个再试",
      });
    }

    // ── 放置：形状可解析时按几何计划（首块 right 主块、后续 below 右列末叶），否则保守回退 ──
    const plan = shapeNow.ok ? planNextMove(layerNow?.parsed as any, mainBlock, ratioExplicit ? ratio : undefined) : null;
    const moveArgs = plan
      ? ["move", placed.paneId, plan.direction, plan.anchor, "--ratio", String(plan.ratioPct), "-s", sessionId, "--autostart=false"]
      : ["move", placed.paneId, side, mainBlock, "--ratio", String(ratio), "-s", sessionId, "--autostart=false"];
    const moved = await exec(REX, moveArgs, { timeout: TIMEOUTS.layout, signal });
    if (!moved.ok) {
      return fail("layout-failed", `rex move 失败（${moved.code ?? "error"}）：${moved.detail}`, {
        retryable: false,
        session_id: sessionId,
        main_block: mainBlock,
        main_window: mainWindow,
        child_block: placed.paneId,
        child_window: placed.tabId,
        reclaim,
        instruction: "分栏未完成：原生 tab 保持原样，不要重试或手工改布局；先向用户报告事实",
      });
    }

    const after = await sessionView(sessionId, signal);
    if (!after.ok) {
      return fail("layout-unverified", `分栏后读不到实况（${after.code ?? "error"}）：${after.detail}`, {
        retryable: false,
        reclaim,
        instruction: "结果未确认：不要重试，先人工看主 tab",
      });
    }
    const afterBlocks = blocksOf(after.view);
    const childAfter = afterBlocks.find((entry) => entry.block?.block_id === placed.paneId);
    const mainAfter = afterBlocks.find((entry) => entry.block?.block_id === mainBlock);
    const sameWindow = Boolean(childAfter && mainAfter && childAfter.window_id && childAfter.window_id === mainAfter.window_id);
    if (!sameWindow) {
      return fail("layout-unverified", "分栏后两个 block 不在同一窗口；如实回报，不重试", {
        retryable: false,
        reclaim,
        main_window: mainAfter?.window_id ?? null,
        child_window: childAfter?.window_id ?? null,
        instruction: "布局未按预期生效：保持原样并报告，不重试、不手工改布局",
      });
    }
    const finalWindowBlocks = afterBlocks.filter((entry) => entry.window_id === childAfter?.window_id);

    // ── 等分：几何 helper 出 resize 计划（先深后浅），执行后复查；形状/比例不合预期只报告 ──
    // 未显式传 ratio 时按最终总 pane 数取主份额（2 pane 主副各半，3/4 pane 主 40%）；
    // 显式 ratio 保持旧语义（子份额 → 主份额），兼容既有调用与测试。
    const mainShare = ratioExplicit ? 1 - ratio / 100 : (mainShareForCount(finalWindowBlocks.length) ?? 1 - ratio / 100);
    const effectiveRatio = Math.round((1 - mainShare) * 100);
    const layerAfter = findMainLayer(after.view, mainWindow, mainBlock);
    const balance: Record<string, unknown> = { attempted: false };
    let balancedView = after;
    if (layerAfter) {
      const balancePlan = resizePlan(layerAfter.parsed, mainBlock, mainShare);
      if (balancePlan.shape !== "canonical") {
        balance.unexpected_shape = balancePlan.reason;
      } else {
        balance.attempted = true;
        balance.resizes = balancePlan.resizes;
        if (balancePlan.resizes.length > 0) {
          const described = await exec(REX, ["api", "describe", "session.resize_pane", "--json"], {
            timeout: TIMEOUTS.layout,
            signal,
          });
          const schema = described.ok ? parseJson(described.stdout).value?.input_schema : null;
          const required = ["session_id", "direction", "before_block_id", "after_block_id", "ratio"];
          if (!required.every((key) => schema?.required?.includes(key))) {
            balance.resize_unsupported = true;
          } else {
            balance.applied = [];
            for (const resize of balancePlan.resizes) {
              const applied = await exec(
                REX,
                [
                  "api",
                  "call",
                  "-s",
                  sessionId,
                  "session.resize_pane",
                  JSON.stringify({
                    before_block_id: resize.before_block_id,
                    after_block_id: resize.after_block_id,
                    direction: resize.direction,
                    ratio: resize.ratio,
                  }),
                ],
                { timeout: TIMEOUTS.layout, signal },
              );
              if (!applied.ok) {
                balance.resize_failed = `session.resize_pane 失败（${applied.code ?? "error"}）：${applied.detail}`;
                break;
              }
              (balance.applied as unknown[]).push({ before: resize.before_block_id, after: resize.after_block_id, direction: resize.direction, ratio: resize.ratio });
            }
            if (!balance.resize_failed) {
              const settled = await sessionView(sessionId, signal);
              if (!settled.ok) {
                balance.unverified = `复查读不到实况（${settled.code ?? "error"}）：${settled.detail}`;
              } else {
                balancedView = settled;
                const layerSettled = findMainLayer(settled.view, mainWindow, mainBlock);
                const verified = layerSettled
                  ? verifyRatios(layerSettled.parsed, mainBlock, mainShare)
                  : { ok: false, reason: "layout-missing", deviations: [] };
                balance.verified = verified.ok;
                if (!verified.ok) balance.deviations = verified.deviations;
              }
            }
          }
        }
      }
    }
    const settledBlocks = blocksOf(balancedView.view);
    const settledChild = settledBlocks.find((entry) => entry.block?.block_id === placed.paneId);
    const unbalanced = balance.unexpected_shape || balance.resize_unsupported || balance.resize_failed || balance.unverified || balance.verified === false;
    const finalRight = settledChild
      ? settledBlocks
          .filter((entry) => entry.window_id === settledChild.window_id)
          .map((entry) => entry.block?.block_id)
          .filter((id): id is string => typeof id === "string" && id !== mainBlock)
      : [];

    const base = {
      ok: true,
      session_id: sessionId,
      window_id: settledChild?.window_id ?? mainWindow,
      main_block: mainBlock,
      child_block: placed.paneId,
      run_id: runId,
      side: plan ? plan.direction : side,
      ratio: effectiveRatio,
      native_session_id: placed.nativeSessionId,
      pane_count: finalWindowBlocks.length,
      moved_from: placed.tabId,
      main_ratio: mainShare,
      right_panes: finalRight,
      reclaim,
    };
    if (unbalanced) {
      // 子 pane 已并入主 tab，但等分/形状未确认：如实报告事实，不假装已按 40/60 等分。
      return {
        ...base,
        code: "placed-unverified",
        balance,
        retryable: false,
        instruction: "子 pane 已并排，但等分未确认；向用户报告实况，不要盲目重试或手工改布局",
      };
    }
    return { ...base, code: "ok", balance };
  }

  async function run(params: RexParams, opts: { signal?: AbortSignal; ctx?: unknown } = {}): Promise<ToolResult> {
    const action = String(params?.action ?? "").trim() as Action;
    if (!(ACTIONS as readonly string[]).includes(action)) {
      return fail("invalid-params", `未知动作：${JSON.stringify(params?.action)}`);
    }
    try {
      switch (action) {
        case "context":
          return await actionContext(opts.signal);
        case "status":
          return await actionStatus(opts.signal, opts.ctx);
        case "rename":
          return await actionRename(params, opts.signal);
        case "layout":
          return await actionLayout(params, opts.signal, opts.ctx);
        case "enable":
          return await actionEnable(opts.ctx);
        case "disable":
          return await actionDisable(opts.ctx);
        default:
          return fail("invalid-params", `未知动作：${action}`);
      }
    } catch (error) {
      return fail("error", String((error as Error)?.message ?? error).slice(0, 300));
    }
  }

  // 原生 placed 子任务的自动命名（不挂在工具参数上，由入口的 tool_result 钩子驱动）。
  const children = createChildLabeler({
    exec,
    env,
    isFullId,
    identity,
    sessionView,
    resolveRun: (run) => resolveJournalRunId(run, agentDir),
    readJournal: (run) => readJournal(run, agentDir),
    conflict,
  });

  return { run, role, guard, consent, journal: readJournal, children };
}

/** 工具参数：纯 JSON Schema，无命令、无 argv、无自由路径字段。 */
export const parameters = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...ACTIONS],
      description:
        "context 读本 pane 坐标；status 查本 pane 运行状态；rename 改当前主 tab 名；enable/disable 开关本 tab 的同屏准入（默认关闭）；layout 把本次原生放置的子 tab 并排到主 block 旁（仅在用户明确要求同屏时用）",
    },
    name: {
      type: "string",
      description: "rename：当前主 tab 的新名称（emoji + 简短任务概要，一行，≤60 字符；用户指定名优先）",
    },
    run: {
      type: "string",
      description:
        "layout：本次原生放置返回的 run id（父 runId 或完整日志名；必须是本会话启动的 run；不接受 block、window 或 label）",
    },
    side: { type: "string", enum: [...SIDES], description: "layout：并排方向（默认 right）" },
    ratio: { type: "number", description: "layout：子 pane 占主|右横分的百分比（1–99；不传时按总 pane 数：2 pane 主副各 50%，3–4 pane 主 40% 右列等分）" },
  },
  required: ["action"],
  additionalProperties: false,
};

const DESCRIPTION =
  "Rex bridge: read this pane's coordinates/state, name the verified main tab, toggle this tab's same-screen consent, and place a native child tab side by side on request. " +
  "machine:'local' placement is denied until this tab's rex_loop enable; it does not dispatch, follow up, or write receipts. " +
  "Fixed actions only: no commands, argv, arbitrary blocks or labels; layout accepts only a registered run id and leaves the native tab on failure.";

const SNIPPET =
  "Read Rex coordinates/state, name the main tab, toggle same-screen consent for this tab, or place this session's native child tab beside the main block (fixed argv)";

/**
 * 工具描述区的边界行：只写“本工具能做什么、不能做什么”。
 * 选路、同屏准入、自动命名、interrupt/stop 语义与 layout 失败处理都由本扩展注入的
 * `pi-orchestrator[rex-routing]` 行负责（见 REX_ROUTING_LINES），这里不复述，避免同一会话出现两份。
 */
const GUIDELINES = [
  "Fixed actions only: context, status, rename, enable/disable (this tab's same-screen consent, off by default), layout (only this session's run id, on explicit side-by-side). Never dispatch, follow up, write receipts, or accept commands, argv and arbitrary labels.",
  "With PI_LOOP_ROLE=peer: run and report only; no layout, rename, consent changes or dispatch.",
];

/** Rex 侧选路规则（随环境注入系统提示的固定行）。 */
export const REX_ROUTING_LINES = [
  "Default: background subagents. Rex-visible needs tab consent: rex_loop({action:'enable'}) first, then subagent({agent, task, async: true, options: { machine: 'local' }}).",
  "Placement owns pane, bridge, steer/interrupt/stop and reporting; no second dispatch path. interrupt pauses (resumable), stop terminates.",
  "rex_loop: context, status, rename, enable/disable (per-tab consent, off by default), layout (own run id only; 2 panes 50/50, 3-4 main 40% + equal rights, max 4).",
  "Finished same-screen panes stay visible; next layout reclaims terminal (complete/failed/stopped), parent-bound panes before placing; one attempt, failures reported.",
  "Child tab/pane labels auto-name to 🐙sub + sessionName/label (or agent + run id); never overwrite manual renames or the shared main tab; peers name only their own session.",
];

export function registerRex(pi: ExtensionAPI, options: RexRuntimeOptions = {}) {
  // 本 Pi 进程支持会话命名时，rename 一并同步；不支持时只改 tab，如实回报。
  const setSessionName = typeof pi.setSessionName === "function" ? (name: string) => pi.setSessionName(name) : undefined;
  const runtime = createRexRuntime({ ...options, namePiSession: options.namePiSession ?? setSessionName });

  const tool = {
    name: TOOL_NAME,
    label: "Rex Loop",
    description: DESCRIPTION,
    promptSnippet: SNIPPET,
    promptGuidelines: GUIDELINES,
    parameters,
    executionMode: "sequential" as const,
    async execute(
      _toolCallId: string,
      params: RexParams,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: unknown,
    ) {
      const result = await runtime.run(params, { signal, ctx });
      const text = JSON.stringify(result);
      return result.ok
        ? { content: [{ type: "text", text }], details: result }
        : { content: [{ type: "text", text }], details: result, isError: true };
    },
  };

  pi.registerTool(tool);
  return runtime;
}
