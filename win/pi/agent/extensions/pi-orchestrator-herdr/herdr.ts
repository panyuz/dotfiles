// herdr.ts — Herdr 适配层（hc 子终端模式，Pi 扩展模块）。
//
// 导出 registerHerdr(pi)：注册唯一协调入口工具 `herdr_loop`。动作集固定为
// rename / context / dispatch / status / followup / stop：
//   1. rename：每任务第一动作，只改当前主 Pi 会话名；失败阻断后续动作。
//   2. context：只读确认会话名、cwd 与门控状态；taskDir 存在性失败则闭锁。
//   3. dispatch：校验输入后用 execFile 固定调用 `hc.exe run --bg --json`，
//      启动当前 `HC_TERMINAL_ID` 的 hc 子终端并在其中运行 pi 任务（pi argv 带
//      `--auto-approve` 与 `--name <hcName>`；子会话名与 hc 终端名一致，子会话
//      rename 省略 name 时保留该预置名）；登记句柄（address）/名称/childSessionName/
//      taskDir/label/startedAt。timeoutMs 可选：传了在启动后用 `hc wait --timeout`
//      等退出码，不传不等待。
//   4. status/followup/stop：映射 `hc get`（状态）、`hc send`（跟进/注入输入）、
//      `hc interrupt`（停当前回合）与 `hc kill`（终止程序，随后 `hc wait` 取退出码）。
//      hc 不可达或句柄丢失时保留 unknown 语义，不猜、不重试。
//
// 唯一允许的子进程调用是固定二进制的 hc.exe（execFile、参数数组、无 shell）；
// 不再经原生 pi-subagents 转调 dispatch，不写任意 shell/命令，不操作终端标签/布局。
// 原生 pi-subagents 后台 runner 仍是主会话可直接调用的批量路径，不经本工具 dispatch。
//
// 启动门：任何任务第一动作必须是 `rename`；成功后再 `context`。之前 `context`/`dispatch`/
// `status`/`followup`/`stop` 返回 `rename-required`；未成功 `context` 前 `dispatch`/`status`/
// `followup`/`stop` 返回 `context-required`。
//
// 边界：仅交互主会话注册工具与规则；子代理、`PI_ORCHESTRATOR_CHILD=1`、peer、桥子进程
// 不注册工具、不执行任何动作（入口仅保留 tool_call 递归派发阻断）。主会话的 tool_call
// 启动门拦截未 rename → context 前的原生 subagent/subagent_workflow/subagent_launch，
// 要求原生派发显式 async:true，并拒绝前台开关。

import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readSection, sectionLines } from "./routing.ts";

export const TOOL_NAME = "herdr_loop";
export const ACTIONS = ["rename", "context", "dispatch", "status", "followup", "stop"] as const;
export const DEFAULT_SESSION_NAME = "🧭 Herdr 主会话";
export const MAX_TASK_CHARS = 8000;
export const MAX_FOLLOWUP_CHARS = 2000;
export const MAX_AGENT_CHARS = 60;
export const MAX_LABEL_CHARS = 80;
export const MAX_NAME_CHARS = 60;
export const GATE_CHANNEL = "pi-orchestrator:herdr-gate";

/** 本机 hc 固定路径（不经 PATH 解析）与固定 pi 程序名。 */
export const HC_BIN = "C:/Users/smart/AppData/Local/Programs/herdr-core/hc.exe";
export const PI_PROGRAM = "pi";
/** 本机终端地址形态（只驱动本机）；`HC_TERMINAL_ID` 用来挂父子关系。 */
export const LOCAL_ADDRESS = /^t[0-9a-z]+$/;
/** hc run --name 的技术名：1–32 位 a-z0-9-_。 */
export const HC_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** 各 hc 子命令的 execFile 默认超时（毫秒）。 */
export const HC_TIMEOUTS = { dispatch: 60000, get: 20000, send: 30000, kill: 30000, interrupt: 20000 };

/** herdr-loop 技能里的固定标记段：Herdr 侧唯一的规则来源。 */
export const ROUTING_SKILL = ["skills", "herdr-loop", "SKILL.md"] as const;
export const ROUTING_BEGIN = "<!-- pi-orchestrator:herdr-routing:begin -->";
export const ROUTING_END = "<!-- pi-orchestrator:herdr-routing:end -->";
export const MAX_ROUTING_CHARS = 1200;

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const TASK_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const FOLLOWUP_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;

/** 原生 pi-subagents 启动类工具：rename → context 未完成前由 tool_call 启动门拦截。 */
export const NATIVE_GATE_TOOLS = new Set<string>([
  "subagent",
  "subagent_workflow",
  "subagent_launch",
]);

/** peer / 子代理 / 桥进程禁止递归派发或调用 loop 的工具。 */
export const RECURSIVE_DISPATCH_TOOLS = new Set<string>([
  "subagent",
  "subagent_workflow",
  "subagent_launch",
  "subagent_schedule",
  "subagent_refine",
  "subagent_project",
  "herdr_loop",
  "rex_loop",
]);

const SUBAGENT_WORKFLOW_TOOL = "subagent_workflow";
const SUBAGENT_LAUNCH_TOOL = "subagent_launch";
const ASYNC_FIELD = "async";
const CLARIFY_FIELD = "clarify";
const FOREGROUND_ONLY_FIELD = "foregroundOnly";

export type Action = (typeof ACTIONS)[number];
export type ProcessIdentity = "main" | "child" | "peer" | "bridge";

/**
 * 身份判定只看进程环境：不是子代理/子进程、不是 peer、不是上游桥子进程。
 * 交互主会话由工具调用 ctx.mode 与 index.ts 的注入时机进一步限定。
 */
export function processIdentity(env: Record<string, string | undefined> = process.env): ProcessIdentity {
  if (env.PI_LOOP_ROLE === "peer") return "peer";
  if (env.PI_SUBAGENTS_HERDR_BRIDGE === "1") return "bridge";
  if (env.PI_SUBAGENT_CHILD === "1" || env.PI_ORCHESTRATOR_CHILD === "1") return "child";
  return "main";
}

export function isHerdrSession(env: Record<string, string | undefined> = process.env): boolean {
  return processIdentity(env) === "main";
}

/**
 * Pi 实际 agent 目录：只认 `--agent-dir` / PI_CODING_AGENT_DIR，否则 ~/.pi/agent。
 * 不用 cwd 相对路径：cwd 来自项目目录，可能是不可信输入。
 */
export function agentDir(env: Record<string, string | undefined> = process.env): string {
  const explicit = String(env.PI_CODING_AGENT_DIR ?? "").trim();
  if (!explicit) return join(homedir(), ".pi", "agent");
  return explicit.startsWith("~") ? join(homedir(), explicit.slice(1)) : explicit;
}

/** 可信规则来源：只能在 Pi 自己的 agent dir 下，每次调用时重新解析。 */
export function routingPathFor(env: Record<string, string | undefined> = process.env): string {
  return join(agentDir(env), ...ROUTING_SKILL);
}

/** rename 名称：一行、无控制字符、长度受限；它就是当前 Pi 会话显示名。 */
export function checkDisplayName(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 name（当前 Pi 会话的新名称）");
  if (text.length > MAX_NAME_CHARS) throw new Error(`name 过长（${text.length} > ${MAX_NAME_CHARS}）`);
  if (CONTROL_RE.test(text)) throw new Error("name 不可包含控制字符或换行");
  if (text.startsWith("-")) throw new Error("name 不能以 - 开头");
  return text;
}

/** dispatch 的 agent 名：一行、无控制字符、长度受限。 */
export function checkAgent(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 agent（任务角色/代理名）");
  if (text.length > MAX_AGENT_CHARS) throw new Error(`agent 过长（${text.length} > ${MAX_AGENT_CHARS}）`);
  if (CONTROL_RE.test(text)) throw new Error("agent 不可包含控制字符或换行");
  return text;
}

/** dispatch 的 label：1–80 字符、一行、无控制字符。 */
export function checkLabel(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 label（任务显示名摘要，1–80 字符）");
  if (text.length > MAX_LABEL_CHARS) throw new Error(`label 过长（${text.length} > ${MAX_LABEL_CHARS}）`);
  if (CONTROL_RE.test(text)) throw new Error("label 不可包含控制字符或换行");
  return text;
}

export function checkTaskId(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 taskId");
  if (!/^[\p{L}\p{N}._-]{1,40}$/u.test(text)) {
    throw new Error("taskId 只允许字母、数字、点、下划线、连字符（1–40 字符）");
  }
  return text;
}

export function checkRunId(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 runId（hc 句柄或名称）");
  if (!RUN_ID_RE.test(text)) throw new Error("runId 只允许字母、数字、点、下划线、连字符、冒号（1–96 字符）");
  return text;
}

/** 首任务正文：长度与控制字符受限，拒绝 Pi 会当成附件的前缀。 */
export function checkTask(value: unknown): string {
  const text = String(value ?? "");
  if (!text.trim()) throw new Error("缺少 task（首任务正文）");
  if (text.length > MAX_TASK_CHARS) throw new Error(`task 过长（${text.length} > ${MAX_TASK_CHARS}）`);
  if (TASK_CONTROL_RE.test(text)) throw new Error("task 不可包含 NUL/ESC 等控制字符");
  if (text.trimStart().startsWith("@")) throw new Error("task 不能以 @ 开头：Pi 会当成附件，任务会丢失");
  return text;
}

/** 可选 timeoutMs：省略/空表示不设；传了必须是正整数毫秒，hc 模式转成 wait 秒数。 */
export function checkTimeoutMs(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error("timeoutMs 必须是正整数（毫秒）；省略表示不等待/使用默认");
  }
  return value;
}

/** `hc run --name` 技术名：1–32 位 a-z0-9-_，字母数字开头；非 ASCII 名退回固定值。 */
export function hcName(value: string): string {
  const base = String(value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 32)
    .replace(/[-_]+$/, "");
  return base || "worker";
}

/** timeoutMs 转 hc --timeout（秒，向上取整，至少 1 秒）。 */
export function waitSeconds(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined) return undefined;
  return Math.max(1, Math.ceil(timeoutMs / 1000));
}

/** 跟进正文：一段文字，不是命令；拒绝会被接收方当成斜杠命令或附件的前缀。 */
export function checkFollowupText(value: unknown): string {
  const text = String(value ?? "");
  if (!text.trim()) throw new Error("缺少 text（跟进正文）");
  if (text.length > MAX_FOLLOWUP_CHARS) throw new Error(`text 过长（${text.length} > ${MAX_FOLLOWUP_CHARS}）`);
  if (FOLLOWUP_CONTROL_RE.test(text)) throw new Error("text 不可包含 NUL/ESC 等控制字符");
  if (/^\s*[/!@#]/.test(text)) throw new Error("text 不能以 / ! @ # 开头：接收方会当成命令、附件或变量");
  return text;
}

/** 目录输入：绝对、存在、是目录。 */
function resolveExistingDir(value: unknown, field: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error(`缺少 ${field}（绝对目录）`);
  if (!isAbsolute(raw)) throw new Error(`${field} 必须是绝对路径`);
  if (CONTROL_RE.test(raw)) throw new Error(`${field} 不可包含控制字符`);
  let info;
  try {
    info = statSync(raw);
  } catch {
    throw new Error(`${field} 不存在或不可访问`);
  }
  if (!info.isDirectory()) throw new Error(`${field} 不是目录`);
  return resolve(raw);
}

export function resolveTaskDir(value: unknown): string {
  return resolveExistingDir(value, "taskDir");
}

export function resolveCwd(value: unknown): string {
  return resolveExistingDir(value, "cwd");
}

export type ToolResult = {
  ok: boolean;
  code?: string;
  error?: string;
  [key: string]: unknown;
};

export type HerdrGateState = {
  version: 1;
  renamed: boolean;
  contextReady: boolean;
  ready: boolean;
  code?: string;
  error?: string;
  at: string;
};

export type HerdrParams = {
  action?: unknown;
  name?: unknown;
  agent?: unknown;
  task?: unknown;
  taskId?: unknown;
  taskDir?: unknown;
  cwd?: unknown;
  label?: unknown;
  timeoutMs?: unknown;
  runId?: unknown;
  text?: unknown;
  interrupt?: unknown;
};

export type ExecOk = { ok: true; stdout: string; stderr: string };
export type ExecFail = { ok: false; code: string | number | null; stdout: string; stderr: string; timedOut: boolean };
export type ExecResult = ExecOk | ExecFail;
export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeout?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

/** execFile 包装：固定二进制 + 参数数组，永不经过 shell。 */
export const execFileExec: ExecFn = (cmd, args, opts = {}) =>
  new Promise<ExecResult>((done) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeout ?? 20000,
        maxBuffer: 4 * 1024 * 1024,
        signal: opts.signal,
        encoding: "utf8",
        env: process.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "");
        const err = String(stderr ?? "");
        if (error) {
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          done({
            ok: false,
            code: failure.code ?? null,
            stdout: out,
            stderr: err,
            timedOut: Boolean(failure.killed),
          });
          return;
        }
        done({ ok: true, stdout: out, stderr: err });
      },
    );
  });

export type HerdrRuntimeOptions = {
  env?: Record<string, string | undefined>;
  exec?: ExecFn;
  hcBin?: string;
  piProgram?: string;
  getSessionName?: () => string | undefined;
  setSessionName?: (name: string) => void;
  cwd?: () => string;
  emitGate?: (gate: HerdrGateState) => void;
  routingPath?: string;
  conflict?: () => boolean;
  readFile?: (path: string) => string;
  stat?: (path: string) => { mtimeMs: number; size: number };
  now?: () => Date;
};

type RunRecord = {
  handle: string;
  name: string;
  childSessionName: string;
  taskId: string;
  taskDir: string;
  cwd: string;
  label: string;
  agent: string;
  startedAt: string;
};

type UnknownState = {
  name: string;
  childSessionName: string;
  handle?: string;
  taskId: string;
  taskDir: string;
  cwd: string;
  label: string;
  agent: string;
  startedAt: string;
  reason: string;
  detail?: string;
  at: string;
};

const fail = (code: string, error: string, extra: Record<string, unknown> = {}): ToolResult => ({
  ok: false,
  code,
  error,
  ...extra,
});

const NOT_STARTED_CODES = new Set(["ENOENT", "EACCES", "ENOEXEC", "ENOTDIR", "EPERM", "E2BIG", "EINVAL"]);
const NOT_CREATED_KINDS = new Set(["name_taken", "spawn_failed", "invalid", "bad_argument", "not_found"]);
const LOST_KINDS = new Set(["not_found", "terminal_not_found", "no_such_terminal", "gone", "unknown_terminal"]);

function errorMessage(error: unknown): string {
  return String((error as Error)?.message ?? error);
}

function parseJson(text: string): { ok: true; value: any } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(String(text ?? "").trim()) };
  } catch {
    return { ok: false };
  }
}

function extractTerminal(value: any): {
  address?: string;
  name?: string;
  parent?: string | null;
  state?: string;
  cwd?: string;
  root: any;
} {
  const root = value && typeof value === "object" && value.terminal && typeof value.terminal === "object" ? value.terminal : value;
  const bag = root && typeof root === "object" ? root : {};
  const address =
    typeof bag.address === "string"
      ? bag.address
      : typeof bag.handle === "string"
        ? bag.handle
        : typeof bag.terminal === "string"
          ? bag.terminal
          : undefined;
  return {
    ...(address ? { address } : {}),
    ...(typeof bag.name === "string" ? { name: bag.name } : {}),
    ...(bag.parent === null || typeof bag.parent === "string" ? { parent: bag.parent } : {}),
    ...(typeof bag.state === "string" ? { state: bag.state } : {}),
    ...(typeof bag.cwd === "string" ? { cwd: bag.cwd } : {}),
    root: bag,
  };
}

function errorKindOf(parsed: { ok: true; value: any } | { ok: false }): string {
  if (!parsed.ok) return "";
  const value = parsed.value;
  const bag = value && typeof value === "object" && value.error && typeof value.error === "object" ? value.error : value;
  return bag && typeof bag === "object" && typeof bag.kind === "string" ? bag.kind : "";
}

function errorDetailOf(parsed: { ok: true; value: any } | { ok: false }, out: ExecResult): string {
  if (parsed.ok) {
    const value = parsed.value;
    const bag = value && typeof value === "object" && value.error && typeof value.error === "object" ? value.error : value;
    if (bag && typeof bag === "object" && typeof bag.message === "string" && bag.message) return bag.message;
  }
  const text = (out.ok ? out.stderr : out.stderr || out.stdout || "").trim();
  return text.slice(0, 200);
}

/** `subagent_workflow({ validate: true })` 只校验脚本、不启动任何子代理。 */
export function isWorkflowValidation(input: unknown): boolean {
  return Boolean(input) && typeof input === "object" && (input as Record<string, unknown>).validate === true;
}

/** 调用是否明确要求前台执行：顶层 async:false，或 clarify/foregroundOnly，或 options.async:false。 */
export function requestsForeground(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const record = input as Record<string, unknown>;
  if (record[ASYNC_FIELD] === false) return true;
  if (record[CLARIFY_FIELD] === true || record[FOREGROUND_ONLY_FIELD] === true) return true;
  const options = record.options;
  return Boolean(options) && typeof options === "object" && (options as Record<string, unknown>)[ASYNC_FIELD] === false;
}

/** 只认顶层显式 async:true：pi-subagents 0.91 的默认值来自 agent/config，tool_call 入参不可见。 */
export function requestsExplicitBackground(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  return (input as Record<string, unknown>)[ASYNC_FIELD] === true;
}

export function createHerdrRuntime(options: HerdrRuntimeOptions = {}) {
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  const runCmd = options.exec ?? execFileExec;
  const hcBin = options.hcBin ?? HC_BIN;
  const piProgram = options.piProgram ?? PI_PROGRAM;
  const now = options.now ?? (() => new Date());

  const state = {
    renamed: false,
    contextReady: false,
    renameError: null as null | { code: string; error: string; at: string },
    contextError: null as null | { code: string; error: string; at: string },
    contextTaskDir: null as string | null,
    runs: new Map<string, RunRecord>(),
    order: [] as RunRecord[],
    unknown: null as UnknownState | null,
  };

  const role = () => processIdentity(env);
  const mainAddress = () => String(env.HC_TERMINAL_ID ?? "").trim();

  function registered(): RunRecord[] {
    return state.order.map((record) => ({ ...record }));
  }

  function findRecord(target: string): RunRecord | undefined {
    return state.runs.get(target) ?? state.order.find((record) => record.name === target);
  }

  function reset() {
    state.renamed = false;
    state.contextReady = false;
    state.renameError = null;
    state.contextError = null;
    state.contextTaskDir = null;
    state.runs.clear();
    state.order = [];
    state.unknown = null;
  }

  function emitGate(code?: string, error?: string) {
    const ready = state.renamed && state.contextReady;
    const gate: HerdrGateState = {
      version: 1,
      renamed: state.renamed,
      contextReady: state.contextReady,
      ready,
      ...(code ? { code } : {}),
      ...(error ? { error } : {}),
      at: now().toISOString(),
    };
    try {
      options.emitGate?.(gate);
    } catch {
      // 事件总线不可用时不改变本地门状态；动作仍按本地状态 fail-closed。
    }
    return gate;
  }

  function resetGate(code = "rename-required", error?: string) {
    state.renamed = false;
    state.contextReady = false;
    state.renameError = null;
    state.contextError = null;
    emitGate(code, error);
  }

  function lockGate(code: string, error: string) {
    state.renamed = false;
    state.contextReady = false;
    state.contextError = { code, error, at: now().toISOString() };
    emitGate(code, error);
  }

  /** 新用户任务/重载/切换后重新门控；custom 通知与工具续轮不触发。 */
  function onBeforeAgentStart(event: { messageType?: unknown } | undefined, ctx: unknown): boolean {
    const mode = (ctx as { mode?: unknown } | undefined)?.mode;
    if (event?.messageType !== "user" || mode !== "tui") return false;
    resetGate("rename-required", "新的用户任务：先 rename 再 context");
    return true;
  }

  function sessionStart(event: { reason?: string } | undefined, _ctx: unknown) {
    if (event?.reason === "new") {
      state.runs.clear();
      state.order = [];
      state.unknown = null;
    }
    resetGate("rename-required", "会话启动/重载/切换后重新执行 rename → context");
    return { ok: true, reason: event?.reason ?? "startup" };
  }

  function sessionTree(_ctx: unknown) {
    resetGate("rename-required", "会话分支切换后重新执行 rename → context");
    return { ok: true, reason: "tree" };
  }

  const renameBlock = (code: string, error: string, extra: Record<string, unknown> = {}) => {
    state.renamed = false;
    state.contextReady = false;
    state.renameError = { code, error, at: now().toISOString() };
    emitGate(code, error);
    return fail(code, error, { ...extra, blocked: true, rename_failed: true });
  };

  function renameOpened(name: string, extra: Record<string, unknown>): ToolResult {
    state.renamed = true;
    state.contextReady = false;
    state.renameError = null;
    state.contextError = null;
    emitGate("context-required", "rename 已成功，继续 context 后才能派发");
    return { ok: true, code: "ok", renamed: true, name, ...extra };
  }

  async function actionRename(params: HerdrParams): Promise<ToolResult> {
    const getter = options.getSessionName;
    const setter = options.setSessionName;
    if (typeof getter !== "function" || typeof setter !== "function") {
      return renameBlock("rename-failed", "当前 Pi 会话不支持 getSessionName/setSessionName，无法确认改名");
    }
    let currentRaw: string | undefined;
    try {
      currentRaw = getter();
    } catch (error) {
      return renameBlock("rename-failed", `读取当前 Pi 会话名失败：${errorMessage(error).slice(0, 200)}`);
    }
    const current = typeof currentRaw === "string" ? currentRaw : "";
    let target: string;
    if (params.name !== undefined) {
      try {
        target = checkDisplayName(params.name);
      } catch (error) {
        return renameBlock("invalid-input", errorMessage(error));
      }
    } else {
      // 省略 name：非空原名（含人工名）保持不变；空名用默认会话名。
      target = current.trim() ? current : DEFAULT_SESSION_NAME;
    }

    // 同名幂等：不写入，直接算成功。
    if (current === target) {
      return renameOpened(target, { changed: false, preserved: true });
    }

    try {
      setter(target);
    } catch (error) {
      return renameBlock("rename-failed", `setSessionName 失败：${errorMessage(error).slice(0, 200)}`, {
        before: current,
        requested: target,
      });
    }
    let after: string | undefined;
    try {
      after = getter();
    } catch (error) {
      return renameBlock("rename-unverified", `改名后无法读取会话名：${errorMessage(error).slice(0, 200)}`, {
        before: current,
        requested: target,
      });
    }
    if (after !== target) {
      return renameBlock(
        "rename-unverified",
        `改名未确认：当前 Pi 会话名 ${JSON.stringify(after)} ≠ 请求 ${JSON.stringify(target)}`,
        { before: current, requested: target },
      );
    }
    return renameOpened(target, { changed: true, preserved: false, before: current || null });
  }

  function actionContext(params: HerdrParams, opts: { ctx?: unknown }): ToolResult {
    let taskInfo: Record<string, unknown> | undefined;
    if (params.taskDir !== undefined) {
      try {
        taskInfo = { ok: true, path: resolveTaskDir(params.taskDir) };
      } catch (error) {
        const message = errorMessage(error);
        lockGate("invalid-input", `context 任务目录非法：${message}`);
        return fail("invalid-input", `context 任务目录非法：${message}`, {
          blocked: true,
          context_failed: true,
          context_ready: false,
          task_dir: { ok: false, error: message },
        });
      }
    }
    state.contextTaskDir = taskInfo ? String(taskInfo.path) : null;
    let name: string | null = null;
    if (typeof options.getSessionName === "function") {
      try {
        const raw = options.getSessionName();
        name = typeof raw === "string" ? raw : null;
      } catch {
        name = null;
      }
    }
    const ctxCwd = (opts.ctx as { cwd?: unknown } | undefined)?.cwd;
    const cwd = typeof ctxCwd === "string" && ctxCwd ? ctxCwd : (options.cwd?.() ?? process.cwd());
    state.contextReady = true;
    state.contextError = null;
    emitGate("ok");
    const terminalId = mainAddress();
    return {
      ok: true,
      code: "ok",
      name,
      cwd,
      renamed: state.renamed,
      context_ready: true,
      ready: state.renamed && state.contextReady,
      actions: [...ACTIONS],
      ...(terminalId ? { terminal_id: terminalId } : {}),
      ...(taskInfo ? { task_dir: taskInfo } : {}),
    };
  }

  async function runHc(args: string[], timeout: number, signal?: AbortSignal): Promise<ExecResult> {
    return runCmd(hcBin, args, { timeout, signal });
  }

  function unknownResult(
    target: string | undefined,
    reason: string,
    detail: string,
    extra: Record<string, unknown> = {},
  ): ToolResult {
    const unknown = {
      reason,
      ...(target ? { target } : {}),
      at: now().toISOString(),
      ...(detail ? { detail } : {}),
    };
    return fail("unknown", `hc 不可达或句柄丢失（${reason}）：${detail}`, {
      status: "unknown",
      ...(target ? { runId: target, handle: target } : {}),
      unknown,
      ...extra,
    });
  }

  function classifyFailure(
    out: ExecResult,
    parsed: { ok: true; value: any } | { ok: false },
  ): "unreachable" | "timeout" | "handle-lost" | "error" {
    if (out.ok) return "error";
    if (out.timedOut) return "timeout";
    if (typeof out.code === "string" && out.code) return "unreachable";
    const kind = errorKindOf(parsed);
    if (LOST_KINDS.has(kind) || /not.?found|no.?such|missing|gone|lost|unknown/i.test(kind)) return "handle-lost";
    if (!parsed.ok) return "unreachable";
    return "error";
  }

  function registerRecovered(record: RunRecord) {
    state.order = state.order.filter((item) => item.handle !== record.handle);
    state.order.push(record);
    state.runs.set(record.handle, record);
  }

  async function reconcileUnknown(signal?: AbortSignal): Promise<boolean> {
    const unknown = state.unknown;
    if (!unknown) return false;
    const target = unknown.handle ?? unknown.name;
    const out = await runHc(["get", "--json", target], HC_TIMEOUTS.get, signal);
    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    if (!out.ok || !parsed.ok) return false;
    const term = extractTerminal(parsed.value);
    if (!term.address || !LOCAL_ADDRESS.test(term.address)) return false;
    if (term.name !== unknown.name) return false;
    if (term.parent !== mainAddress()) return false;
    const record: RunRecord = {
      handle: term.address,
      name: unknown.name,
      childSessionName: unknown.childSessionName,
      taskId: unknown.taskId,
      taskDir: unknown.taskDir,
      cwd: unknown.cwd,
      label: unknown.label,
      agent: unknown.agent,
      startedAt: unknown.startedAt,
    };
    registerRecovered(record);
    state.unknown = null;
    return true;
  }

  async function actionDispatch(params: HerdrParams, opts: { signal?: AbortSignal }): Promise<ToolResult> {
    if (state.unknown) {
      return fail("duplicate-refused", "上次 hc 子终端创建结果未知（unknown）：先用 status 对账，不盲目重派", {
        status: "unknown",
        unknown: state.unknown,
        retryable: false,
      });
    }
    let agent: string;
    let taskText: string;
    let taskId: string;
    let cwd: string;
    let taskDir: string;
    let label: string;
    let timeoutMs: number | undefined;
    try {
      agent = checkAgent(params.agent);
      taskText = checkTask(params.task);
      taskId = checkTaskId(params.taskId);
      cwd = params.cwd !== undefined ? resolveCwd(params.cwd) : resolveTaskDir(params.taskDir);
      taskDir = params.taskDir !== undefined ? resolveTaskDir(params.taskDir) : (state.contextTaskDir ?? cwd);
      label = checkLabel(params.label);
      timeoutMs = checkTimeoutMs(params.timeoutMs);
    } catch (error) {
      return fail("invalid-input", errorMessage(error));
    }
    const parent = mainAddress();
    if (!LOCAL_ADDRESS.test(parent)) {
      return fail("no-terminal", "HC_TERMINAL_ID 缺失或不是本机终端地址；无法把 hc 子终端挂到当前终端");
    }
    const name = hcName(taskId);
    if (!HC_NAME_RE.test(name)) return fail("invalid-input", "无法从 taskId 生成合法 hc 名称");
    // 子会话名与 hc 终端名一致：hc run --name 与 pi --name 用同一个派生名。
    const childSessionName = name;
    if (state.order.some((record) => record.name === name)) {
      return fail("duplicate-refused", `本次已登记 hc 名称 ${name}；换 taskId，不重复创建`, {
        registered: registered(),
      });
    }

    const args = [
      "run",
      "--bg",
      "--json",
      "--name",
      name,
      "--cwd",
      cwd,
      "--parent",
      parent,
      "--",
      piProgram,
      "--auto-approve",
      "--name",
      childSessionName,
      taskText,
    ];
    const startedAt = now().toISOString();
    let out: ExecResult;
    try {
      out = await runHc(args, HC_TIMEOUTS.dispatch, opts.signal);
    } catch (error) {
      return fail("hc-unavailable", `hc.exe 调用抛出：${errorMessage(error).slice(0, 200)}`, { retryable: true });
    }
    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    const kind = errorKindOf(parsed);
    if (!out.ok) {
      if (!out.timedOut && typeof out.code === "string" && NOT_STARTED_CODES.has(out.code)) {
        return fail("hc-unavailable", `hc.exe 未执行（${out.code}）：${errorDetailOf(parsed, out)}`, {
          stage: "spawn",
          retryable: true,
        });
      }
      if (!out.timedOut && NOT_CREATED_KINDS.has(kind)) {
        return fail("hc-error", `hc run 拒绝创建（${kind}）：${errorDetailOf(parsed, out)}`, {
          stage: "precheck",
          retryable: true,
        });
      }
      const reason = classifyFailure(out, parsed);
      const detail = errorDetailOf(parsed, out);
      state.unknown = {
        name,
        childSessionName,
        taskId,
        taskDir,
        cwd,
        label,
        agent,
        startedAt,
        reason: kind || reason,
        detail,
        at: now().toISOString(),
      };
      return fail("unknown", `hc run 失败且创建结果未知（${reason}）：${detail}`, {
        status: "unknown",
        unknown: state.unknown,
        retryable: false,
      });
    }
    if (!parsed.ok) {
      state.unknown = {
        name,
        childSessionName,
        taskId,
        taskDir,
        cwd,
        label,
        agent,
        startedAt,
        reason: "protocol-error",
        detail: "hc run 输出不是 JSON",
        at: now().toISOString(),
      };
      return fail("unknown", "hc run 输出不是 JSON：创建结果未知", {
        status: "unknown",
        unknown: state.unknown,
        retryable: false,
      });
    }
    const term = extractTerminal(parsed.value);
    if (!term.address || !LOCAL_ADDRESS.test(term.address)) {
      state.unknown = {
        name,
        childSessionName,
        taskId,
        taskDir,
        cwd,
        label,
        agent,
        startedAt,
        reason: "missing-address",
        detail: "hc run 成功但缺少终端地址",
        at: now().toISOString(),
      };
      return fail("unknown", "hc run 返回成功但缺少终端地址：创建结果未知", {
        status: "unknown",
        unknown: state.unknown,
        retryable: false,
      });
    }
    if ((term.name && term.name !== name) || (term.parent !== undefined && term.parent !== parent)) {
      state.unknown = {
        name,
        childSessionName,
        handle: term.address,
        taskId,
        taskDir,
        cwd,
        label,
        agent,
        startedAt,
        reason: "unverified-parent",
        detail: `hc run 返回 name=${String(term.name)} parent=${String(term.parent)}`,
        at: now().toISOString(),
      };
      return fail("unknown", "hc run 返回的 name/parent 与当前终端不符：归属未知", {
        status: "unknown",
        address: term.address,
        unknown: state.unknown,
        retryable: false,
      });
    }

    const record: RunRecord = {
      handle: term.address,
      name,
      childSessionName,
      taskId,
      taskDir,
      cwd,
      label,
      agent,
      startedAt,
    };
    registerRecovered(record);

    let waitResult: Record<string, unknown> | undefined;
    let waitUnknown: Record<string, unknown> | undefined;
    const seconds = waitSeconds(timeoutMs);
    if (seconds !== undefined) {
      const waitArgs = ["wait", term.address, "--json", "--timeout", String(seconds)];
      const waitOut = await runHc(waitArgs, (seconds + 15) * 1000, opts.signal);
      const waitParsed = parseJson(waitOut.ok ? waitOut.stdout : waitOut.stderr);
      if (waitOut.ok && waitParsed.ok) {
        waitResult = waitParsed.value && typeof waitParsed.value === "object" ? waitParsed.value : { value: waitParsed.value };
      } else if (!waitOut.ok) {
        const reason = classifyFailure(waitOut, waitParsed);
        waitUnknown = {
          reason,
          detail: errorDetailOf(waitParsed, waitOut),
          at: now().toISOString(),
        };
      } else {
        waitUnknown = { reason: "protocol-error", detail: "hc wait 输出不是 JSON", at: now().toISOString() };
      }
    }

    return {
      ok: true,
      code: "ok",
      runId: record.handle,
      handle: record.handle,
      name: record.name,
      childSessionName: record.childSessionName,
      taskId: record.taskId,
      taskDir: record.taskDir,
      cwd: record.cwd,
      label: record.label,
      agent: record.agent,
      startedAt: record.startedAt,
      registered: true,
      ...(waitResult
        ? {
            wait_result: waitResult,
            ...(typeof waitResult.exit_code === "number" ? { exit_code: waitResult.exit_code } : {}),
            ...(typeof waitResult.reason === "string" ? { wait_reason: waitResult.reason } : {}),
          }
        : {}),
      ...(waitUnknown ? { wait_unknown: waitUnknown } : {}),
    };
  }

  async function statusOne(
    target: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<ToolResult> {
    const out = await runHc(["get", "--json", target], HC_TIMEOUTS.get, opts.signal);
    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    if (!out.ok) {
      const reason = classifyFailure(out, parsed);
      return unknownResult(target, reason === "error" ? errorKindOf(parsed) || "hc-error" : reason, errorDetailOf(parsed, out), {
        registered: Boolean(findRecord(target)),
      });
    }
    if (!parsed.ok) {
      return unknownResult(target, "protocol-error", "hc get 输出不是 JSON", { registered: Boolean(findRecord(target)) });
    }
    const term = extractTerminal(parsed.value);
    if (!term.state) {
      return unknownResult(target, "protocol-error", "hc get 输出缺少 state", { registered: Boolean(findRecord(target)) });
    }
    const record = findRecord(target);
    const address = term.address ?? target;
    const statusBag = term.root && typeof term.root === "object" && term.root.status && typeof term.root.status === "object"
      ? term.root.status
      : null;
    return {
      ok: true,
      code: "ok",
      runId: address,
      handle: address,
      target,
      name: term.name ?? record?.name ?? null,
      state: term.state,
      terminal_status: statusBag && typeof statusBag.state === "string" ? statusBag.state : null,
      turn: typeof term.root?.turn === "number" ? term.root.turn : null,
      exit_code: typeof term.root?.exit_code === "number" ? term.root.exit_code : null,
      reason: typeof term.root?.reason === "string" ? term.root.reason : null,
      cwd: term.cwd ?? record?.cwd ?? null,
      parent: term.parent ?? null,
      registered: Boolean(record),
      ...(record
        ? {
            childSessionName: record.childSessionName,
            taskId: record.taskId,
            taskDir: record.taskDir,
            label: record.label,
            startedAt: record.startedAt,
            agent: record.agent,
          }
        : {}),
      terminal: parsed.value,
    };
  }

  async function actionStatus(params: HerdrParams, opts: { signal?: AbortSignal }): Promise<ToolResult> {
    let runId: string | undefined;
    if (params.runId !== undefined && params.runId !== "") {
      try {
        runId = checkRunId(params.runId);
      } catch (error) {
        return fail("invalid-input", errorMessage(error));
      }
    }
    if (runId !== undefined) {
      if (state.unknown && (runId === state.unknown.name || runId === state.unknown.handle)) {
        await reconcileUnknown(opts.signal);
      }
      return statusOne(runId, opts);
    }
    if (state.unknown) {
      const reconciled = await reconcileUnknown(opts.signal);
      if (!reconciled) {
        return fail("unknown", "上次 hc 子终端创建结果未知（unknown）：status 对账尚未确认", {
          status: "unknown",
          unknown: state.unknown,
        });
      }
    }
    const runs: Record<string, unknown>[] = [];
    for (const record of state.order) {
      const result = await statusOne(record.handle, opts);
      runs.push({
        runId: record.handle,
        handle: record.handle,
        name: record.name,
        childSessionName: record.childSessionName,
        taskId: record.taskId,
        taskDir: record.taskDir,
        label: record.label,
        startedAt: record.startedAt,
        ...result,
      });
    }
    return { ok: true, code: "ok", runs };
  }

  async function actionFollowup(params: HerdrParams, opts: { signal?: AbortSignal }): Promise<ToolResult> {
    let runId: string;
    let text: string;
    let timeoutMs: number | undefined;
    try {
      runId = checkRunId(params.runId);
      text = checkFollowupText(params.text);
      timeoutMs = checkTimeoutMs(params.timeoutMs);
    } catch (error) {
      return fail("invalid-input", errorMessage(error));
    }
    const seconds = waitSeconds(timeoutMs);
    const args =
      seconds === undefined
        ? ["send", "--json", runId, text]
        : ["send", "--json", "--wait", "--timeout", String(seconds), runId, text];
    const out = await runHc(args, seconds === undefined ? HC_TIMEOUTS.send : (seconds + 15) * 1000, opts.signal);
    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    if (!out.ok) {
      const reason = classifyFailure(out, parsed);
      if (reason === "unreachable" || reason === "timeout" || reason === "handle-lost") {
        return unknownResult(
          runId,
          reason === "error" ? errorKindOf(parsed) || "hc-error" : reason,
          errorDetailOf(parsed, out),
          { registered: Boolean(findRecord(runId)) },
        );
      }
      return fail("hc-error", `hc send 失败（${errorKindOf(parsed) || out.code || "error"}）：${errorDetailOf(parsed, out)}`, {
        runId,
        handle: runId,
        sent: false,
      });
    }
    if (!parsed.ok) {
      return unknownResult(runId, "protocol-error", "hc send 输出不是 JSON", {
        sent: false,
        registered: Boolean(findRecord(runId)),
      });
    }
    return {
      ok: true,
      code: "ok",
      runId,
      handle: runId,
      sent: true,
      result: parsed.value,
      registered: Boolean(findRecord(runId)),
    };
  }

  async function actionStop(params: HerdrParams, opts: { signal?: AbortSignal }): Promise<ToolResult> {
    let runId: string;
    let interrupt = false;
    let timeoutMs: number | undefined;
    try {
      runId = checkRunId(params.runId);
      if (params.interrupt !== undefined && typeof params.interrupt !== "boolean") {
        throw new Error("interrupt 必须是布尔值");
      }
      interrupt = params.interrupt === true;
      timeoutMs = checkTimeoutMs(params.timeoutMs);
    } catch (error) {
      return fail("invalid-input", errorMessage(error));
    }

    if (interrupt) {
      const out = await runHc(["interrupt", "--json", runId], HC_TIMEOUTS.interrupt, opts.signal);
      const parsed = parseJson(out.ok ? out.stdout : out.stderr);
      if (!out.ok) {
        const reason = classifyFailure(out, parsed);
        if (reason === "unreachable" || reason === "timeout" || reason === "handle-lost") {
          return unknownResult(runId, reason, errorDetailOf(parsed, out), { mode: "interrupt" });
        }
        return fail("hc-error", `hc interrupt 失败（${errorKindOf(parsed) || out.code || "error"}）：${errorDetailOf(parsed, out)}`, {
          mode: "interrupt",
          runId,
          handle: runId,
        });
      }
      return {
        ok: true,
        code: "ok",
        mode: "interrupt",
        runId,
        handle: runId,
        interrupted: true,
        result: parsed.ok ? parsed.value : out.stdout.trim(),
        registered: Boolean(findRecord(runId)),
      };
    }

    const killed = await runHc(["kill", "--json", runId], HC_TIMEOUTS.kill, opts.signal);
    const killParsed = parseJson(killed.ok ? killed.stdout : killed.stderr);
    if (!killed.ok) {
      const reason = classifyFailure(killed, killParsed);
      if (reason === "unreachable" || reason === "timeout" || reason === "handle-lost") {
        return unknownResult(runId, reason, errorDetailOf(killParsed, killed), { mode: "kill" });
      }
      return fail("hc-error", `hc kill 失败（${errorKindOf(killParsed) || killed.code || "error"}）：${errorDetailOf(killParsed, killed)}`, {
        mode: "kill",
        runId,
        handle: runId,
      });
    }

    const seconds = waitSeconds(timeoutMs);
    const waitArgs =
      seconds === undefined ? ["wait", runId, "--json"] : ["wait", runId, "--json", "--timeout", String(seconds)];
    const waited = await runHc(waitArgs, seconds === undefined ? 180000 : (seconds + 15) * 1000, opts.signal);
    const waitParsed = parseJson(waited.ok ? waited.stdout : waited.stderr);
    if (!waited.ok) {
      const reason = classifyFailure(waited, waitParsed);
      return unknownResult(runId, reason, `hc kill 已执行，但 hc wait 无法确认退出码：${errorDetailOf(waitParsed, waited)}`, {
        mode: "kill",
        killed: true,
        registered: Boolean(findRecord(runId)),
      });
    }
    if (!waitParsed.ok) {
      return unknownResult(runId, "protocol-error", "hc kill 已执行，但 hc wait 输出不是 JSON", {
        mode: "kill",
        killed: true,
        registered: Boolean(findRecord(runId)),
      });
    }
    const waitValue = waitParsed.value && typeof waitParsed.value === "object" ? waitParsed.value : { value: waitParsed.value };
    return {
      ok: true,
      code: "ok",
      mode: "kill",
      runId,
      handle: runId,
      killed: true,
      exit_code: typeof waitValue.exit_code === "number" ? waitValue.exit_code : null,
      ...(typeof waitValue.reason === "string" ? { wait_reason: waitValue.reason } : {}),
      wait_result: waitValue,
      kill_result: killParsed.ok ? killParsed.value : killed.stdout.trim(),
      registered: Boolean(findRecord(runId)),
    };
  }

  function gateCode(): string {
    if (state.contextError?.code) return state.contextError.code;
    if (state.renameError?.code) return state.renameError.code;
    return state.renamed ? "context-required" : "rename-required";
  }

  function nativeDispatchGateReason(toolName: string, input: unknown): string | undefined {
    if (toolName === SUBAGENT_LAUNCH_TOOL) {
      if (!requestsForeground(input)) return undefined;
      return (
        "herdr-loop: 拒绝 workflow 子代理的前台启动（subagent_launch 带 async:false）：" +
        "前台子会话在父进程内运行、不加载环境扩展，权限检查与 deny 规则不会生效。" +
        "不改语义的写法：省略 async 或显式传 async:true，父流程照样等待子代理并走后台 runner。"
      );
    }
    if (requestsForeground(input)) {
      return (
        "herdr-loop: 拒绝前台子代理（async:false，或 clarify:true / foregroundOnly:true）：" +
        "前台子会话在父进程内运行、不加载环境扩展，权限检查与 deny 规则不会生效。" +
        "安全改法：传 async:true 并去掉 clarify / foregroundOnly，改后台 runner 子代理。"
      );
    }
    if (!requestsExplicitBackground(input)) {
      return (
        "herdr-loop: 拒绝没写 async 的执行派发，因为无法确定它是否为后台：" +
        "pi-subagents 的默认值取自该 agent 的 defaultAsync 与全局 asyncByDefault，" +
        "可能转成不受管的前台子会话。安全改法：显式传 async:true，走后台 runner。"
      );
    }
    const optionBag = input && typeof input === "object" ? (input as Record<string, unknown>).options : undefined;
    if (
      optionBag &&
      typeof optionBag === "object" &&
      !Array.isArray(optionBag) &&
      Object.prototype.hasOwnProperty.call(optionBag, ASYNC_FIELD)
    ) {
      return (
        `herdr-loop: 拒绝 ${toolName}.options.async：pi-subagents 0.91 只接受顶层 async:true，` +
        "options.async 不是合法字段，可能被静默丢弃或改变前台语义。"
      );
    }
    return undefined;
  }

  /**
   * tool_call 启动门：未完成 rename → context 前拦截原生 subagent/subagent_workflow/
   * subagent_launch（subagent_workflow validate:true 例外）；完成后原生派发须显式
   * async:true 并拒绝前台开关。仅交互主会话（ctx.mode === "tui"）生效。
   */
  function toolCall(
    event: { toolName?: unknown; input?: unknown } | undefined,
    ctx: unknown,
  ): { block: true; reason: string } | undefined {
    const mode = (ctx as { mode?: unknown } | undefined)?.mode;
    if (mode !== "tui") return undefined;
    const toolName = String(event?.toolName ?? "");
    if (!NATIVE_GATE_TOOLS.has(toolName)) return undefined;
    const input = event?.input;
    if (toolName === SUBAGENT_WORKFLOW_TOOL && isWorkflowValidation(input)) return undefined;
    if (!state.renamed || !state.contextReady) {
      return {
        block: true,
        reason:
          `herdr-loop: Herdr 启动门未完成（${gateCode()}）：` +
          `调用原生 ${toolName} 前必须先 herdr_loop({action:"rename"})，成功后再 herdr_loop({action:"context"})；` +
          "未完成前禁止原生直调或转调绕过。",
      };
    }
    const reason = nativeDispatchGateReason(toolName, input);
    return reason ? { block: true, reason } : undefined;
  }

  async function run(
    params: HerdrParams,
    opts: { signal?: AbortSignal; ctx?: unknown } = {},
  ): Promise<ToolResult> {
    const action = params?.action;
    if (!(ACTIONS as readonly string[]).includes(String(action))) {
      return fail("invalid-input", `action 只能是 ${ACTIONS.join(" / ")}`);
    }
    const kind = role();
    if (kind !== "main") {
      const code =
        action === "rename"
          ? kind === "peer"
            ? "peer-no-rename"
            : "child-no-rename"
          : kind === "peer"
            ? "peer-no-dispatch"
            : "child-no-dispatch";
      return fail(code, `${kind} 进程不执行 herdr_loop 动作（不注册协调工具、不改主会话名、不派发）`);
    }
    if (action !== "context" && action !== "status" && options.conflict?.()) {
      return fail("ambiguous-backend", "本进程同时带 Rex 与 Herdr 标记：拒绝派发/改名/跟进；只保留一侧环境标记后重开会话", {
        blocked: true,
      });
    }
    if (action !== "rename" && !state.renamed) {
      return fail("rename-required", "任务第一动作必须是 rename；未成功 rename 前不执行 context/dispatch/status/followup/stop", {
        ...(state.renameError ? { rename_error: state.renameError } : {}),
        ...(state.contextError ? { context_error: state.contextError } : {}),
      });
    }
    if (action !== "rename" && action !== "context" && !state.contextReady) {
      return fail("context-required", "rename 后必须先成功 context；未成功 context 前不执行 dispatch/status/followup/stop", {
        ...(state.contextError ? { context_error: state.contextError } : {}),
      });
    }
    try {
      if (action === "rename") return await actionRename(params);
      if (action === "context") return actionContext(params, opts);
      if (action === "dispatch") return await actionDispatch(params, opts);
      if (action === "status") return await actionStatus(params, opts);
      if (action === "followup") return await actionFollowup(params, opts);
      return await actionStop(params, opts);
    } catch (error) {
      return fail("error", errorMessage(error).slice(0, 300));
    }
  }

  /** Herdr 侧规则来源：herdr-loop 技能的固定标记段（缺失/不可读就降级，不注入）。 */
  function routing() {
    const path = options.routingPath ?? routingPathFor(env);
    return readSection(path, ROUTING_BEGIN, ROUTING_END, MAX_ROUTING_CHARS, {
      readFile: options.readFile,
      stat: options.stat,
    });
  }

  function routingStatus() {
    const section = routing();
    return section.ok
      ? { ok: true, source: section.source, chars: section.chars }
      : { ok: false, source: section.source, reason: section.reason };
  }

  function routingLines() {
    const section = routing();
    return section.ok ? sectionLines(section.text) : [];
  }

  return {
    run,
    toolCall,
    reset,
    sessionStart,
    sessionTree,
    onBeforeAgentStart,
    registered,
    role,
    routing,
    routingStatus,
    routingLines,
    state,
  };
}

/** 工具参数：纯 JSON Schema；只有 hc 子终端固定动作与校验字段，无命令/argv。 */
export const parameters = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...ACTIONS],
      description:
        "rename 任务第一动作（改当前主 Pi 会话名）；context 只读确认；dispatch 经 hc.exe 启动当前终端的 hc 子终端跑 pi 任务；status/followup/stop 映射 hc get/send/interrupt/kill",
    },
    name: { type: "string", description: "rename：当前主 Pi 会话的新名称（合法单行名，≤60 字符，不以 - 开头）" },
    agent: { type: "string", description: "dispatch：任务角色/代理名（≤60 字符，登记用）" },
    task: { type: "string", description: "dispatch：子终端首任务正文（≤8000 字符，不以 @ 开头）" },
    taskId: { type: "string", description: "dispatch：任务编号（字母/数字/._-，≤40），用于派生 hc 终端名与子会话名（两者一致）" },
    taskDir: { type: "string", description: "context/dispatch：可选任务目录（绝对、存在、目录；context 失败闭锁；dispatch 省略用 context 值或 cwd）" },
    cwd: { type: "string", description: "dispatch：hc 子终端工作目录（绝对、存在、目录；省略时可用 taskDir）" },
    label: { type: "string", description: "dispatch：任务显示名摘要（1–80 字符，登记与文档用）" },
    timeoutMs: {
      type: "integer",
      minimum: 1,
      description:
        "可选：dispatch 在 hc run --bg 后用 hc wait 等待退出码的 check-in 超时（毫秒，向上取整为秒）；followup 传了则 hc send --wait；stop 终止后 hc wait 超时。省略时 dispatch 不等待、followup 不等待、stop 用 hc 默认",
    },
    runId: { type: "string", description: "status/followup/stop：hc 句柄（dispatch 返回的 address）或 hc 名称；status 省略时列出已登记终端" },
    text: { type: "string", description: "followup：跟进正文（≤2000 字符，不以 / ! @ # 开头）" },
    interrupt: { type: "boolean", description: "stop：true 用 hc interrupt 停当前回合；省略/false 用 hc kill 终止程序并用 hc wait 取退出码" },
  },
  required: ["action"],
  additionalProperties: false,
};

const DESCRIPTION =
  "Herdr 适配层（hc 子终端模式）：rename 启动门、context 只读确认、dispatch 经 hc.exe run --bg 启动当前终端" +
  "（HC_TERMINAL_ID）的 hc 子终端跑 pi 任务（pi argv 带 --auto-approve 与 --name，子会话名与 hc 终端名一致），" +
  "登记句柄/名称/childSessionName/taskDir/label/startedAt；status/followup/stop 映射 " +
  "hc get/send/interrupt/kill 与 hc wait；hc 不可达或句柄丢失保留 unknown。除固定 hc.exe 外不启动其它子进程、" +
  "不写任意 shell、不操作终端标签/布局。";

const SNIPPET =
  "Herdr hc 子终端：rename 第一动作 → context → dispatch 经 hc.exe 启动子终端跑 pi 任务；status/followup/stop 映射 hc get/send/interrupt/kill";

const GUIDELINES = [
  "Compatibility actions only (the routing requirement comes from the herdr-loop fixed section): rename first (current main Pi session name), then context; then dispatch/status/followup/stop.",
  "dispatch validates input and runs hc.exe with a fixed argv (execFile, no shell): hc run --bg --json --name <hcName> --cwd <cwd> --parent <HC_TERMINAL_ID> -- pi --auto-approve --name <hcName> <task>. The child Pi session is pre-named with the same hc terminal name, so its rename gate (name omitted) preserves it instead of falling back to the default session name; --auto-approve only answers asks (deny still denies). It registers handle/name/childSessionName/taskDir/label/startedAt; timeoutMs is optional and becomes hc wait --timeout when present.",
  "status maps to hc get, followup maps to hc send, stop maps to hc interrupt (interrupt:true) or hc kill plus hc wait for exit code; hc unreachable or handle lost returns unknown and never guesses or retries. Native pi-subagents background runs remain a direct main-session path for batch work, outside dispatch.",
  "pi-subagents 0.91 management syntax: top-level subagent always launches and rejects action; status/steer/resume/stop/wait/reply are separate tools; batch uses subagent_agents and orchestration uses subagent_workflow; stop terminates by default and interrupt:true pauses; rare tools load on demand via tool_search; peers never dispatch.",
  "Native subagent/subagent_workflow/subagent_launch calls are blocked by this extension's tool_call gate until rename → context (subagent_workflow validate:true excepted); native launches must pass explicit async:true and reject foreground switches; peers/subagents never dispatch or call loop tools; no arbitrary shell, terminal layout/tab operations or Rex, and never use contact_supervisor as the main tool.",
];

export function registerHerdr(pi: ExtensionAPI, options: HerdrRuntimeOptions = {}) {
  const api = pi as unknown as {
    getSessionName?: () => string | undefined;
    setSessionName?: (name: string) => void;
    events?: { emit?: (channel: string, payload: unknown) => void };
  };
  const runtime = createHerdrRuntime({
    ...options,
    emitGate:
      options.emitGate ??
      ((gate: HerdrGateState) => {
        api.events?.emit?.(GATE_CHANNEL, gate);
      }),
    getSessionName:
      options.getSessionName ??
      (typeof api.getSessionName === "function" ? () => api.getSessionName?.() : undefined),
    setSessionName:
      options.setSessionName ??
      (typeof api.setSessionName === "function" ? (name: string) => api.setSessionName?.(name) : undefined),
  });

  const tool = {
    name: TOOL_NAME,
    label: "Herdr Loop",
    description: DESCRIPTION,
    promptSnippet: SNIPPET,
    promptGuidelines: GUIDELINES,
    parameters,
    executionMode: "sequential" as const,
    async execute(
      _toolCallId: string,
      params: HerdrParams,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: unknown,
    ) {
      const callCtx = ctx as { mode?: unknown; cwd?: unknown } | undefined;
      if (callCtx && typeof callCtx.mode === "string" && callCtx.mode !== "tui") {
        const result = fail("not-interactive-main", `herdr_loop 只在交互主会话（tui）可用；当前 mode=${callCtx.mode}`, {
          mode: callCtx.mode,
        });
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result, isError: true };
      }
      const result = await runtime.run(params, { signal, ctx: callCtx });
      const text = JSON.stringify(result);
      return result.ok
        ? { content: [{ type: "text", text }], details: result }
        : { content: [{ type: "text", text }], details: result, isError: true };
    },
  };

  pi.registerTool(tool as never);

  pi.on("tool_call", async (event, ctx) =>
    runtime.toolCall(event as { toolName?: unknown; input?: unknown }, ctx),
  );
  pi.on("session_start", (event, ctx) => {
    runtime.sessionStart(event as { reason?: string }, ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    runtime.sessionTree(ctx);
  });
  pi.on("session_shutdown", () => runtime.reset());

  return runtime;
}

export type HerdrRuntime = ReturnType<typeof createHerdrRuntime>;
