// herdr.ts — Herdr 版 loop 工具（Pi 扩展模块）。
//
// 导出 registerHerdr(pi)：注册唯一工具 herdr_loop，五个固定动作
// context / status / dispatch / followup / rename，全部走本机固定二进制与参数数组，
// execFile 直连、无 shell、无通用命令、无任意 argv。
//
// 与 rex.ts 的边界（刻意重复，不互引）：本文件不 import rex.ts，不调用 Rex 的
// rex 二进制、rex-*.mjs 脚本或 rex-loop 技能；rex.ts 也不依赖本文件。两侧只共用
// 编排基础设施（权限门控、环境判定、注入时机、routing.ts 的读段工具）。
//
// 安全边界（任一不满足即拒绝，不重试）：
//   - HC_TERMINAL_ID 必须是本机终端地址，并同时对上 `herdr-app ls` 的 pane/tab/space
//     与 `hc get` 的 address / state / herdr.tab / herdr.space；任一不一致就停，不猜。
//   - taskDir 必须是绝对路径、真实存在、是目录且当前进程可读可进入；不绑定项目，也不设白名单根。
//   - dispatch 的 argv 是固定模板：只放校验过的值，绝不放调用方给的命令。
//   - 只登记本次确认创建的 peer（地址 + parent 与本终端一致 + name 唯一命中）。
//   - 创建结果未知（超时、非 JSON、缺地址）就封锁后续 dispatch，只允许 context 对账。
//   - PI_LOOP_ROLE=peer 的进程只能 context/status，不能 dispatch/followup/rename。
//   - rename 只改已核验的本终端 tab 与自身 Pi 会话名；tab 有多个终端时只改 Pi 名，
//     目标不取调用方输入，改完复查实况；不改技术 ID，不重建 tab。
//   - 按实装版本（hc 0.1.23 / herdr-app 0.1.21）取命令：不用 `hc ls --on`、
//     `machine: local`、`wait --children any` 等未发布或已变更语义的接口。
//
// Windows 版（与 mac 版同构，只换平台差异）：
//   - 没有 /usr/bin/env：peer 的 PI_LOOP_ROLE 由本目录固定启动器 peer-launch.mjs 设置，
//     该启动器只接受固定 3 项前缀（node 绝对路径 + 启动器 + Pi 启动器），不用 shell。
//   - hc 0.1.23 的 `run` 没有 --env（只有 `exec` 有），因此不能用环境前缀 argv。
//   - 所有二进制与目录都用本机绝对路径常量，不经 PATH 解析；派发前逐个核对存在。
//
// 依赖：node 内置模块 + 本目录 routing.ts + 可选 type-only 导入。

import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readSection, sectionLines } from "./routing.ts";

export const TOOL_NAME = "herdr_loop";
/** 固定二进制：装机版本路径，不经 PATH 解析，避免被同名程序替换。 */
export const HC_BIN = "C:\\Users\\smart\\AppData\\Local\\Programs\\herdr-core\\hc.exe";
export const HERDR_APP_BIN = "C:\\Users\\smart\\AppData\\Local\\Programs\\herdr-app\\herdr-app.exe";
/** 运行 Pi 的 node（scoop 稳定入口，随升级切换目标）。 */
export const NODE_BIN = "C:\\Users\\smart\\scoop\\apps\\nodejs\\current\\node.exe";
/** Pi 托管安装启动器：等价于 pi.cmd 内部调用，避开 node 查找。 */
export const PI_LAUNCHER = "C:\\Users\\smart\\.pi\\agent\\bin\\pi-launcher.js";
/** 固定 peer 启动器：只设 PI_LOOP_ROLE=peer，不解释任务正文。 */
export const PEER_WRAPPER =
  "C:\\Users\\smart\\Documents\\github\\dotfiles\\win\\pi\\agent\\extensions\\pi-orchestrator-herdr\\peer-launch.mjs";
export const DEFAULT_MODEL = "magpie/group/deepseek-flash";
export const THINKING = ["low", "high", "max"] as const;
export const ACTIONS = ["context", "status", "dispatch", "followup", "rename"] as const;

/** 本机终端地址（`t7g`）；不带机器前缀：本工具只驱动本机。 */
export const LOCAL_ADDRESS = /^t[0-9a-z]+$/;
/** peer 地址：本机或已知机器前缀都接受（`panpc/t7`）。 */
export const PEER_ADDRESS = /^[a-z0-9][a-z0-9._-]*\/t[0-9a-z]+$/;

export const MAX_TASK_CHARS = 8000;
export const MAX_FOLLOWUP_CHARS = 2000;
export const MAX_ROLE_CHARS = 60;
export const MAX_NAME_CHARS = 60;
export const TIMEOUTS = { identity: 20000, status: 20000, dispatch: 60000, followup: 30000, rename: 20000 };

/** herdr-loop 技能里的固定标记段：Herdr 侧唯一的规则来源。 */
export const ROUTING_SKILL = ["skills", "herdr-loop", "SKILL.md"] as const;
export const ROUTING_BEGIN = "<!-- pi-orchestrator:herdr-routing:begin -->";
export const ROUTING_END = "<!-- pi-orchestrator:herdr-routing:end -->";
export const MAX_ROUTING_CHARS = 1200;

const SEP = "｜";

export type Thinking = (typeof THINKING)[number];
export type Action = (typeof ACTIONS)[number];

/** Herdr 环境：只有本机终端地址。Rex 会话另算，由 index.ts 分开判定。 */
export function isHerdrSession(env: Record<string, string | undefined> = process.env): boolean {
  return LOCAL_ADDRESS.test(String(env.HC_TERMINAL_ID ?? "").trim());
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

export function isLocalAddress(value: unknown): value is string {
  return typeof value === "string" && LOCAL_ADDRESS.test(value);
}

export function isPeerAddress(value: unknown): value is string {
  return typeof value === "string" && (LOCAL_ADDRESS.test(value) || PEER_ADDRESS.test(value));
}

/** 一行、无控制字符、长度受限的职责摘要；会成为 Pi 会话显示名。 */
export function checkRole(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 role（职责摘要）");
  if (text.length > MAX_ROLE_CHARS) throw new Error(`role 过长（${text.length} > ${MAX_ROLE_CHARS}）`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error("role 不可包含控制字符或换行");
  if (text.includes(SEP)) throw new Error(`role 不可包含 ${SEP}`);
  return text;
}

/** rename 名称：一行、无控制字符、长度受限；它就是 tab 与 Pi 会话显示名。 */
export function checkDisplayName(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("缺少 name（tab 与 Pi 会话的新名称）");
  if (text.length > MAX_NAME_CHARS) throw new Error(`name 过长（${text.length} > ${MAX_NAME_CHARS}）`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error("name 不可包含控制字符或换行");
  if (text.startsWith("-")) throw new Error("name 不能以 - 开头：会被当成命令行旗标");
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

export function checkAttemptId(value: unknown): string {
  const text = value === undefined || value === "" ? "A1" : String(value).trim();
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(text)) {
    throw new Error("attemptId 只允许字母、数字、点、下划线、连字符（1–40 字符）");
  }
  return text;
}

/** 首任务正文：原样放进启动参数，长度与控制字符受限，拒绝 Pi 会当成附件的前缀。 */
export function checkTask(value: unknown): string {
  const text = String(value ?? "");
  if (!text.trim()) throw new Error("缺少 task（首任务正文）");
  if (text.length > MAX_TASK_CHARS) throw new Error(`task 过长（${text.length} > ${MAX_TASK_CHARS}）`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new Error("task 不可包含 NUL/ESC 等控制字符");
  if (text.trimStart().startsWith("@")) throw new Error("task 不能以 @ 开头：Pi 会当成附件，任务会丢失");
  return text;
}

export function checkThinking(value: unknown): Thinking {
  const level = value === undefined || value === "" ? "low" : String(value);
  if (!(THINKING as readonly string[]).includes(level)) throw new Error(`thinking 只能是 ${THINKING.join(" / ")}`);
  return level as Thinking;
}

export function checkModel(value: unknown): string {
  const model = value === undefined || value === "" ? DEFAULT_MODEL : String(value);
  if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(model)) throw new Error("model 只允许 provider/model 形式");
  return model;
}

/** 跟进正文：一段文字，不是命令；拒绝会被接收方当成斜杠命令或附件的前缀。 */
export function checkFollowupText(value: unknown): string {
  const text = String(value ?? "");
  if (!text.trim()) throw new Error("缺少 text（跟进正文）");
  if (text.length > MAX_FOLLOWUP_CHARS) throw new Error(`text 过长（${text.length} > ${MAX_FOLLOWUP_CHARS}）`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new Error("text 不可包含 NUL/ESC 等控制字符");
  if (/^\s*[/!@#]/.test(text)) throw new Error("text 不能以 / ! @ # 开头：接收方会当成命令、附件或变量");
  return text;
}

/** `hc run --name` 的技术名：1–32 位 a-z0-9-_，字母数字开头；非 ASCII 名退回固定值。 */
export function hcName(value: string): string {
  const base = String(value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 32);
  return base || "peer";
}

export function slug(value: string): string {
  return (
    String(value)
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "peer"
  );
}

/**
 * taskDir：任意真实可访问的绝对目录，不绑定项目也不设白名单根（与 mac 版同策）。
 * 拒绝相对路径、不可解析路径、非目录、含控制字符与不可读/不可进入的目录。
 */
export function resolveTaskDir(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) throw new Error("缺少 taskDir（peer 绝对工作目录）");
  if (!isAbsolute(raw)) throw new Error("taskDir 必须是绝对路径");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error("taskDir 不可包含控制字符");
  let real: string;
  try {
    real = realpathSync(resolve(raw));
  } catch {
    throw new Error("taskDir 不存在或不可解析");
  }
  if (!statSync(real).isDirectory()) throw new Error("taskDir 不是目录");
  try {
    accessSync(real, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error("taskDir 不可读或不可进入");
  }
  return real;
}

/** 子进程根本没起来（hc 自身缺失）：确定未创建，可修正环境后重试。 */
export const NOT_STARTED_CODES = new Set(["ENOENT", "EACCES", "ENOEXEC", "ENOTDIR", "EPERM", "E2BIG", "EINVAL"]);

/** hc 报告「确实没创建」的错误类型：name_taken / spawn_failed 都是 precheck 结果。 */
export const NOT_CREATED_ERROR_KINDS = new Set(["name_taken", "spawn_failed", "invalid", "bad_argument", "not_found"]);

export type ExecOk = { ok: true; stdout: string; stderr: string };
export type ExecFail = { ok: false; code: string | number | null; stdout: string; stderr: string; timedOut: boolean };
export type ExecResult = ExecOk | ExecFail;
export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeout?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

/** execFile 包装：命令与参数都走数组，永不经过 shell；stdout/stderr 分开返回。 */
export const execFileExec: ExecFn = (cmd, args, opts = {}) =>
  new Promise<ExecResult>((done) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts.timeout ?? 15000,
        maxBuffer: 4 * 1024 * 1024,
        signal: opts.signal,
        encoding: "utf8",
        env: process.env,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "");
        const err = String(stderr ?? "");
        if (error) {
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          done({ ok: false, code: failure.code ?? null, stdout: out, stderr: err, timedOut: Boolean(failure.killed) });
          return;
        }
        done({ ok: true, stdout: out, stderr: err });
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

export type HerdrParams = {
  action: Action;
  role?: string;
  task?: string;
  taskId?: string;
  attemptId?: string;
  thinking?: string;
  model?: string;
  taskDir?: string;
  terminal?: string;
  text?: string;
  name?: string;
};

export type HerdrRuntimeOptions = {
  exec?: ExecFn;
  env?: Record<string, string | undefined>;
  hcBin?: string;
  appBin?: string;
  nodeBin?: string;
  piLauncher?: string;
  peerWrapper?: string;
  /** 派发前的固定文件核对；测试可注入。默认 statSync。 */
  existsFile?: (path: string) => boolean;
  model?: string;
  routingPath?: string;
  /** 双环境冲突探针：由入口注入，命中时只允许 context/status。 */
  conflict?: () => boolean;
  readFile?: (path: string) => string;
  stat?: (path: string) => { mtimeMs: number; size: number };
  /** rename 成功后同步命名本 Pi 会话；由入口注入，未注入时只改 tab。 */
  namePiSession?: (name: string) => void;
  now?: () => Date;
};

const fail = (code: string, error: string, extra: Record<string, unknown> = {}): ToolResult => ({
  ok: false,
  code,
  error,
  ...extra,
});

type PeerRecord = {
  address: string;
  name: string;
  role: string;
  task_id: string;
  attempt_id: string;
  report: string;
  receipt: string;
  created_at: string;
};

type AppTerminal = { terminal: string; pane?: string | null; tab_id: string; tab_name?: string | null; space_id: string; space_name?: string | null; app?: string | null; status?: string | null };

export function createHerdrRuntime(options: HerdrRuntimeOptions = {}) {
  const exec = options.exec ?? execFileExec;
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  const hcBin = options.hcBin ?? HC_BIN;
  const appBin = options.appBin ?? HERDR_APP_BIN;
  const nodeBin = options.nodeBin ?? NODE_BIN;
  const piLauncher = options.piLauncher ?? PI_LAUNCHER;
  const peerWrapper = options.peerWrapper ?? PEER_WRAPPER;
  const existsFile =
    options.existsFile ??
    ((path: string) => {
      try {
        return statSync(path).isFile();
      } catch {
        return false;
      }
    });
  const model = options.model ?? DEFAULT_MODEL;
  const conflict = options.conflict;
  const readFile = options.readFile;
  const stat = options.stat;
  const namePiSession = options.namePiSession;
  const now = options.now ?? (() => new Date());

  // 本次已确认创建的 peer；只由 dispatch 成功后写入。
  const state = {
    peers: new Map<string, PeerRecord>(),
    unknown: null as null | { code: string; name: string; detail?: string; at: string },
  };

  const role = () => String(env.PI_LOOP_ROLE ?? "").trim();
  const mainAddress = () => String(env.HC_TERMINAL_ID ?? "").trim();

  function reset() {
    state.peers.clear();
    state.unknown = null;
  }

  function registered() {
    return [...state.peers.values()].map((peer) => ({ ...peer }));
  }

  function parseJson(text: string): { ok: true; value: any } | { ok: false } {
    try {
      return { ok: true, value: JSON.parse(String(text ?? "").trim()) };
    } catch {
      return { ok: false };
    }
  }

  /** hc 的 JSON 输出；失败时带上 hc 的错误 kind，便于区分「没创建」与「结果未知」。 */
  async function hcCall(args: string[], timeout: number, signal?: AbortSignal) {
    const out = await exec(hcBin, args, { timeout, signal });
    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    return { out, kind: parsed.ok ? String(parsed.value?.error?.kind ?? "") : "" };
  }

  async function appTerminals(signal?: AbortSignal) {
    const out = await exec(appBin, ["ls"], { timeout: TIMEOUTS.identity, signal });
    if (!out.ok) return { ok: false as const, code: "app-unavailable", detail: `herdr-app ls 失败（${out.code ?? "error"}）` };
    const parsed = parseJson(out.stdout);
    if (!parsed.ok) return { ok: false as const, code: "protocol-error", detail: "herdr-app ls 输出不是 JSON" };
    const list: AppTerminal[] = [];
    for (const space of Array.isArray(parsed.value?.spaces) ? parsed.value.spaces : []) {
      for (const tab of Array.isArray(space?.tabs) ? space.tabs : []) {
        for (const term of Array.isArray(tab?.terminals) ? tab.terminals : []) {
          list.push({
            terminal: String(term?.terminal ?? ""),
            pane: typeof term?.pane === "string" ? term.pane : null,
            tab_id: String(tab?.id ?? ""),
            tab_name: typeof tab?.name === "string" ? tab.name : null,
            space_id: String(space?.id ?? ""),
            space_name: typeof space?.name === "string" ? space.name : null,
            app: typeof term?.app === "string" ? term.app : null,
            status: typeof term?.status === "string" ? term.status : null,
          });
        }
      }
    }
    return { ok: true as const, value: list };
  }

  /**
   * 坐标核验：HC_TERMINAL_ID 必须同时对上 app 的 pane/tab/space 与 hc 记录的
   * address/state/herdr.tab/herdr.space。任一不符或出现重复命中就停。
   */
  async function identity(signal?: AbortSignal) {
    const address = mainAddress();
    if (!isLocalAddress(address)) {
      return fail("no-terminal", "HC_TERMINAL_ID 缺失或不是本机终端地址；herdr_loop 只在 hc 终端内可用");
    }
    const app = await appTerminals(signal);
    if (!app.ok) return fail(app.code, app.detail);
    const hits = app.value.filter((term) => term.terminal === address);
    if (hits.length !== 1) {
      return fail("identity-mismatch", `herdr-app ls 中 ${address} 命中 ${hits.length} 次（应为 1 次）；停止，不猜目标`);
    }
    const term = hits[0];
    if (!term.pane) {
      return fail("no-pane", `${address} 在 herdr-app 中没有 pane；先确认本终端是可见 tab，再重试`);
    }
    if (!term.tab_id || !term.space_id) {
      return fail("identity-mismatch", `${address} 的 tab/space ID 不完整；停止`);
    }
    // 同一 tab 内的终端数量：多于 1 就是共享 tab，rename 只改本进程的 Pi 名。
    const tabTerminals = app.value.filter((entry) => entry.tab_id === term.tab_id).length;

    const got = await hcCall(["get", address, "--json"], TIMEOUTS.identity, signal);
    if (!got.out.ok) {
      return fail("status-failed", `hc get ${address} 失败（${got.out.code ?? "error"}）：${got.out.stderr.trim().slice(0, 200)}`);
    }
    const record = parseJson(got.out.stdout);
    if (!record.ok) return fail("protocol-error", "hc get 输出不是 JSON");
    const value = record.value ?? {};
    if (value.address !== address) return fail("identity-mismatch", "hc get 的 address 与 HC_TERMINAL_ID 不一致；停止");
    if (value.state !== "live") return fail("not-live", `本终端状态是 ${String(value.state)}，不是 live；停止`);
    const labels = value.labels && typeof value.labels === "object" ? value.labels : {};
    if (labels["herdr.tab"] && labels["herdr.tab"] !== term.tab_id) {
      return fail("identity-mismatch", "hc 记录的 herdr.tab 与 herdr-app 的 tab 不一致；停止");
    }
    if (labels["herdr.space"] && labels["herdr.space"] !== term.space_id) {
      return fail("identity-mismatch", "hc 记录的 herdr.space 与 herdr-app 的 space 不一致；停止");
    }
    if (typeof value.cwd !== "string" || !value.cwd) {
      return fail("identity-mismatch", "hc get 没有 cwd；无法确认本终端工作目录");
    }

    return {
      ok: true as const,
      value: {
        address,
        space_id: term.space_id,
        space_name: term.space_name ?? null,
        tab_id: term.tab_id,
        tab_name: term.tab_name ?? null,
        tab_terminals: tabTerminals,
        pane: term.pane,
        app: term.app ?? null,
        status: value.status?.state ?? term.status ?? null,
        cwd: value.cwd,
        turn: typeof value.turn === "number" ? value.turn : null,
      },
    };
  }

  /**
   * 未知结果对账：只认「同名、live、parent 是本终端」的那一个，登记后解除封锁。
   * 找不到或有歧义就保持封锁，绝不猜。
   */
  async function reconcile(signal?: AbortSignal) {
    const unknown = state.unknown;
    if (!unknown) return;
    const got = await hcCall(["get", unknown.name, "--json"], TIMEOUTS.identity, signal);
    if (!got.out.ok) return;
    const parsed = parseJson(got.out.stdout);
    if (!parsed.ok) return;
    const value = parsed.value ?? {};
    if (value.name !== unknown.name) return;
    if (value.state !== "live") return;
    if (value.parent !== mainAddress()) return;
    if (!isLocalAddress(value.address)) return;
    state.peers.set(value.address, {
      address: value.address,
      name: unknown.name,
      role: "unknown-reconciled",
      task_id: unknown.name,
      attempt_id: "unknown",
      report: "",
      receipt: "",
      created_at: unknown.at,
    });
    state.unknown = null;
  }

  function peerFileStatus(path: string) {
    if (!path) return { path: "", exists: false, bytes: 0, mtime: null };
    try {
      const info = statSync(path);
      return { path, exists: true, bytes: info.size, mtime: new Date(info.mtimeMs).toISOString() };
    } catch {
      return { path, exists: false, bytes: 0, mtime: null };
    }
  }

  async function peerView(record: PeerRecord, signal?: AbortSignal) {
    const base = {
      address: record.address,
      name: record.name,
      role: record.role,
      task_id: record.task_id,
      attempt_id: record.attempt_id,
      report: peerFileStatus(record.report),
      receipt: peerFileStatus(record.receipt),
    };
    const got = await hcCall(["get", record.address, "--json"], TIMEOUTS.status, signal);
    if (!got.out.ok) return { ...base, found: false, error: `hc get 失败（${got.out.code ?? "error"}）` };
    const parsed = parseJson(got.out.stdout);
    if (!parsed.ok) return { ...base, found: false, error: "hc get 输出不是 JSON" };
    const value = parsed.value ?? {};
    return {
      ...base,
      found: true,
      state: value.state ?? null,
      status: value.status?.state ?? null,
      app: value.status?.app ?? null,
      turn: typeof value.turn === "number" ? value.turn : null,
      parent_matches: value.parent === mainAddress(),
    };
  }

  /**
   * 固定启动前缀：hc 选项 → `--` → node → 固定 peer 启动器 → Pi 启动器 → Pi 固定参数。
   * 启动器只做「设 PI_LOOP_ROLE=peer 并转交 argv」，任务正文永不进入任何 shell。
   */
  function dispatchPrefix(taskDir: string, name: string) {
    return [
      "run",
      "--bg",
      "--json",
      "--keep",
      "--name",
      name,
      "--cwd",
      taskDir,
      "--parent",
      mainAddress(),
      "--",
      nodeBin,
      peerWrapper,
      piLauncher,
      "--auto-approve",
      "--name",
    ];
  }

  /** 派发前核对固定启动链：缺任一环就安全失败，不让 hc 起一个必然退出的终端。 */
  function launchChainProblem(): string | null {
    const chain: [string, string][] = [
      ["hc", hcBin],
      ["node", nodeBin],
      ["peer 启动器", peerWrapper],
      ["Pi 启动器", piLauncher],
    ];
    for (const [label, path] of chain) {
      if (!existsFile(path)) return `${label} 缺失或不是文件：${path}`;
    }
    return null;
  }

  /** 首任务正文 + 固定回报要求：peer 就知道写哪里、回报给谁、不许再派发。 */
  function dispatchMessage(task: string, info: { taskId: string; attemptId: string; report: string; receipt: string }) {
    return (
      `${task}\n\n` +
      `回报要求（固定）：先建好 ${dirname(info.receipt)}/ 目录（如不存在），完成后把结论、证据与验证输出写入 ${info.report}，` +
      `再原子写入回执 ${info.receipt}（含 taskId="${info.taskId}"、attemptId="${info.attemptId}"、status、reportPath）。` +
      `随后执行 hc send ${mainAddress()} "子代理回报${SEP}${info.taskId}${SEP}完成/受阻/失败${SEP}<简短摘要>${SEP}${info.report}"。` +
      `正常结束保持存活等下一轮；你是 peer：不要再派发子代理或 loop 工具，也不要改主终端。`
    );
  }

  /** 只读当前 tab 名：rename 改前改后都用同一条固定 `herdr-app ls`，不信任命令输出。 */
  async function currentTabName(tabId: string, signal?: AbortSignal): Promise<string | null> {
    const app = await appTerminals(signal);
    if (!app.ok) return null;
    const hit = app.value.find((entry) => entry.tab_id === tabId);
    return hit ? hit.tab_name ?? null : null;
  }

  /**
   * 只改 identity 所在 tab 与自身 Pi 会话名：目标固定取 identity()，不接受调用方指定 tab/终端。
   * 共享 tab（同 tab 多于一个终端）只改 Pi 名，不动 tab；技术 ID 与终端都不重建。
   */
  async function actionRename(params: HerdrParams, signal?: AbortSignal) {
    if (role() === "peer") return fail("peer-no-rename", "PI_LOOP_ROLE=peer：peer 只改自己的 Pi session 名，不改主 tab");
    let name: string;
    try {
      name = checkDisplayName(params.name);
    } catch (error) {
      return fail("invalid-params", (error as Error).message);
    }
    const id = await identity(signal);
    if (!id.ok) return id;
    const { tab_id, tab_name, tab_terminals } = id.value;
    const shared = tab_terminals > 1;
    const before = tab_name ?? null;
    let changed = false;

    if (!shared && before !== name) {
      const out = await exec(appBin, ["do", "tab.rename", "--id", tab_id, "--name", name], {
        timeout: TIMEOUTS.rename,
        signal,
      });
      if (!out.ok) {
        return fail("rename-failed", `herdr-app tab.rename 失败（${out.code ?? "error"}）：${out.stderr.trim().slice(0, 200)}`, {
          tab_id,
          before,
          retryable: false,
          instruction: "改名结果未确认：先 action=context 核对 tab 名，不重复发送，不重建 tab 或终端",
        });
      }
      const after = await currentTabName(tab_id, signal);
      if (after !== name) {
        return fail("rename-unverified", `改名未确认：实况 tab 名 ${JSON.stringify(after)} ≠ 请求 ${JSON.stringify(name)}`, {
          tab_id,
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

    return {
      ok: true,
      code: "ok",
      tab_id,
      tab_name: shared ? before : name,
      before,
      shared,
      changed,
      pi_session: piSession,
      technical_ids_preserved: true,
    };
  }

  async function actionContext(signal?: AbortSignal) {
    const id = await identity(signal);
    if (!id.ok) return id;
    await reconcile(signal);
    return {
      ok: true,
      code: "ok",
      role: role() || "main",
      ...id.value,
      registered: registered(),
      unknown: state.unknown,
      routing: routingStatus(),
    };
  }

  async function actionStatus(signal?: AbortSignal) {
    const id = await identity(signal);
    if (!id.ok) return id;
    const peers = [];
    for (const record of state.peers.values()) peers.push(await peerView(record, signal));
    const blocked = peers.filter((peer) => peer.status === "blocked").map((peer) => peer.address);
    const ready = peers.filter((peer) => peer.report.exists).map((peer) => peer.address);
    const next = state.unknown
      ? "上次创建结果未知：先 action=context 对账；仍不能确认就人工核对，不得重派"
      : blocked.length > 0
        ? `有 peer 处于 blocked（${blocked.join(", ")}）：读屏幕原因并询问用户，不要 --force`
        : ready.length > 0
          ? `有 peer 已写报告（${ready.join(", ")}）：派后台 scout/worker 读报告与产物验收`
          : peers.length > 0
            ? "等待 peer 回报（报告/回执/hc 消息）；不要循环 wait"
            : "尚无本次登记的 peer；需要时 action=dispatch";
    return {
      ok: true,
      code: "ok",
      role: role() || "main",
      address: id.value.address,
      space_id: id.value.space_id,
      tab_id: id.value.tab_id,
      pane: id.value.pane,
      app: id.value.app,
      status: id.value.status,
      cwd: id.value.cwd,
      turn: id.value.turn,
      peers,
      unknown: state.unknown,
      next,
      routing: routingStatus(),
    };
  }

  async function actionDispatch(params: HerdrParams, signal?: AbortSignal) {
    if (role() === "peer") return fail("peer-no-dispatch", "PI_LOOP_ROLE=peer：peer 不可再派发");
    if (state.unknown) {
      return fail("duplicate-refused", "上次创建结果未知：先 action=context 对账，拒绝重复创建", {
        unknown: state.unknown,
        retryable: false,
        instruction: "先 action=context 对账；仍不能确认就人工核对 hc ls，然后 /reload 重置本进程登记，不得盲目重派。",
        recovery: "context 对账 → 人工核对 → /reload",
      });
    }
    let roleText: string;
    let taskText: string;
    let taskId: string;
    let attemptId: string;
    let thinking: Thinking;
    let taskDir: string;
    try {
      roleText = checkRole(params.role);
      taskText = checkTask(params.task);
      taskId = checkTaskId(params.taskId);
      attemptId = checkAttemptId(params.attemptId);
      thinking = checkThinking(params.thinking);
      taskDir = resolveTaskDir(params.taskDir);
      if (params.model !== undefined && params.model !== "") checkModel(params.model);
    } catch (error) {
      return fail("invalid-params", (error as Error).message);
    }

    const id = await identity(signal);
    if (!id.ok) return id;

    const chainProblem = launchChainProblem();
    if (chainProblem) {
      return fail("spawn-failed", `固定启动链不可用：${chainProblem}`, {
        stage: "preflight",
        retryable: true,
        instruction: "未创建任何终端。修好该路径（或重新部署扩展）后再派发；仍失败就停下报告。",
      });
    }

    const name = hcName(taskId);
    if ([...state.peers.values()].some((peer) => peer.name === name)) {
      return fail("duplicate-refused", `本次已用 name ${name} 建过 peer；不重复创建`, { registered: registered() });
    }
    const report = join(taskDir, `report-${slug(taskId)}.md`);
    const receipt = join(taskDir, "receipts", `${slug(taskId)}-${attemptId}.json`);
    const message = dispatchMessage(taskText, { taskId, attemptId, report, receipt });

    // 固定 argv：只有校验过的值，没有调用方给的命令、路径或旗标。
    const args = [
      ...dispatchPrefix(taskDir, name),
      roleText,
      "--model",
      params.model ? checkModel(params.model) : model,
      "--thinking",
      thinking,
      "--",
      message,
    ];

    const out = await exec(hcBin, args, { timeout: TIMEOUTS.dispatch, signal });
    if (!out.ok && !out.timedOut && typeof out.code === "string" && NOT_STARTED_CODES.has(out.code)) {
      return fail("spawn-failed", `hc 未执行（${out.code}）：${out.stderr.trim().slice(0, 200)}`, {
        stage: "spawn",
        retryable: true,
        instruction: "hc 子进程没起来，未创建任何终端。修好路径或权限后可重试；仍失败就停下报告。",
      });
    }

    const parsed = parseJson(out.ok ? out.stdout : out.stderr);
    const errorKind = parsed.ok ? String(parsed.value?.error?.kind ?? "") : "";
    if (!out.ok) {
      if (NOT_CREATED_ERROR_KINDS.has(errorKind)) {
        return fail("precheck-failed", `hc run 拒绝创建（${errorKind}）：${parsed.ok ? String(parsed.value?.error?.message ?? "") : out.stderr.trim().slice(0, 200)}`, {
          stage: "precheck",
          retryable: true,
          instruction: "hc 已确认没有创建终端。修正参数（名字冲突/目录不存在）后可重试；不要换名字硬撞。",
        });
      }
      state.unknown = { code: errorKind || "status-unknown", name, at: now().toISOString() };
      return fail("status-unknown", `hc run 失败（${out.code ?? "error"}）：${out.stderr.trim().slice(0, 200)}`, {
        stage: "spawn",
        retryable: false,
        unknown: state.unknown,
        instruction: "可能已创建（超时/中断/非零退出）：禁止重派。先 action=context 对账，再人工核对 hc ls。",
        recovery: "context 对账 → 人工核对 → /reload",
      });
    }
    if (!parsed.ok) {
      state.unknown = { code: "protocol-error", name, at: now().toISOString() };
      return fail("status-unknown", "hc run 输出不是 JSON：创建结果未知", {
        stage: "parse",
        retryable: false,
        unknown: state.unknown,
        instruction: "禁止重派；先 action=context 对账，再人工核对 hc ls",
        recovery: "context 对账 → 人工核对 → /reload",
      });
    }

    const value = parsed.value ?? {};
    const address = value.address;
    if (!isLocalAddress(address)) {
      state.unknown = { code: "protocol-error", name, at: now().toISOString() };
      return fail("status-unknown", "hc run 返回成功但缺少终端地址：创建结果未知", {
        retryable: false,
        unknown: state.unknown,
        instruction: "禁止重派；人工核对 hc ls，确认后 /reload 重置登记",
        recovery: "人工核对 → /reload",
      });
    }
    if (value.name !== name || value.parent !== id.value.address || value.state !== "live") {
      // 地址已创建但我们无法确认归属：登记为未归属，封锁后续创建。
      state.unknown = { code: "unverified-parent", name, detail: address, at: now().toISOString() };
      return fail("status-unknown", "hc run 返回的 name/parent/state 与本终端不符：归属未知", {
        address,
        retryable: false,
        unknown: state.unknown,
        instruction: "终端可能已创建：不要重派、不要自行 kill；人工核对 hc get 后 /reload",
        recovery: "人工核对 → /reload",
      });
    }

    const record: PeerRecord = {
      address,
      name,
      role: roleText,
      task_id: taskId,
      attempt_id: attemptId,
      report,
      receipt,
      created_at: now().toISOString(),
    };
    state.peers.set(address, record);
    return {
      ok: true,
      code: "ok",
      status: "created",
      address,
      name,
      parent: id.value.address,
      cwd: value.cwd ?? taskDir,
      role: roleText,
      task_id: taskId,
      attempt_id: attemptId,
      report,
      receipt,
      model,
      thinking,
      argv_forms: {
        cwd: "--cwd <taskDir>",
        peer: "固定启动器 peer-launch.mjs 设 PI_LOOP_ROLE=peer",
        parent: "--parent <本终端地址>",
      },
      registered: registered(),
      next_action: "记下 report/receipt；用 action=status 看状态，等 peer 主动回报或 hc 消息，不要循环 wait",
    };
  }

  async function actionFollowup(params: HerdrParams, signal?: AbortSignal) {
    if (role() === "peer") return fail("peer-no-followup", "PI_LOOP_ROLE=peer：peer 不向其它 peer 发消息");
    let text: string;
    try {
      text = checkFollowupText(params.text);
    } catch (error) {
      return fail("invalid-params", (error as Error).message);
    }
    const target = String(params.terminal ?? "").trim();
    if (!isPeerAddress(target)) return fail("invalid-params", "terminal 必须是 hc 终端地址（t7 或 machine/t7）");
    const record = state.peers.get(target);
    if (!record) {
      return fail("unregistered-peer", "目标不是本次由 herdr_loop 创建并登记的 peer；拒绝发送", { registered: registered() });
    }
    if (target === mainAddress()) return fail("unregistered-peer", "目标是本终端自身；拒绝发送");

    // 机械核查：仍在跑、parent 是本终端、名字与登记一致、没有待处理的 blocked。
    const got = await hcCall(["get", target, "--json"], TIMEOUTS.status, signal);
    if (!got.out.ok) return fail("preflight-failed", `hc get 失败（${got.out.code ?? "error"}）：${got.out.stderr.trim().slice(0, 200)}`);
    const parsed = parseJson(got.out.stdout);
    if (!parsed.ok) return fail("protocol-error", "hc get 输出不是 JSON");
    const value = parsed.value ?? {};
    if (value.state !== "live") return fail("preflight-failed", `目标状态是 ${String(value.state)}，不是 live；拒绝发送`);
    if (value.parent !== mainAddress() || value.name !== record.name) {
      return fail("preflight-failed", "目标的 parent 或 name 与登记不一致；地址可能已被复用，拒绝发送");
    }
    if (value.status?.state === "blocked") {
      return fail("preflight-failed", "目标处于 blocked（有提示待处理）：读屏幕并询问用户，不要绕开", {
        state: "blocked",
      });
    }

    // 一次 send：`--if idle` 保证只在空闲时输入；失败不重发。
    const sent = await hcCall(["send", "--json", "--if", "idle", target, text], TIMEOUTS.followup, signal);
    if (!sent.out.ok) {
      if (sent.kind === "status_mismatch") {
        return fail("not-idle", "目标不在 idle：本轮不发，先 action=status 看状态", { address: target, sent: false });
      }
      return fail("send-unknown", `hc send 失败（${sent.out.code ?? "error"}）：${sent.out.stderr.trim().slice(0, 200)}`, {
        address: target,
        sent: false,
        instruction: "提交未确认：先 action=status 与 hc read 核对，不要重发",
      });
    }
    return { ok: true, code: "ok", address: target, sent: true, submitted: true, chars: text.length };
  }

  async function run(params: HerdrParams, opts: { signal?: AbortSignal } = {}): Promise<ToolResult> {
    const action = params?.action;
    if (!(ACTIONS as readonly string[]).includes(String(action))) {
      return fail("invalid-params", `action 只能是 ${ACTIONS.join(" / ")}`);
    }
    // 执行端兜底：双环境歧义时只允许诊断动作，不派发、不跟进。
    if (action !== "context" && action !== "status" && conflict?.()) {
      return fail(
        "ambiguous-backend",
        "本进程同时带 Rex 与 Herdr 标记：两个 loop 后端都不注册，拒绝派发；只保留一侧环境标记后重开会话",
      );
    }
    try {
      if (action === "context") return await actionContext(opts.signal);
      if (action === "status") return await actionStatus(opts.signal);
      if (action === "dispatch") return await actionDispatch(params, opts.signal);
      if (action === "rename") return await actionRename(params, opts.signal);
      return await actionFollowup(params, opts.signal);
    } catch (error) {
      return fail("error", String((error as Error)?.message ?? error).slice(0, 300));
    }
  }

  /** Herdr 侧规则来源：herdr-loop 技能的固定标记段（缺失/不可读就降级，不注入）。 */
  function routing() {
    const path = options.routingPath ?? routingPathFor(env);
    return readSection(path, ROUTING_BEGIN, ROUTING_END, MAX_ROUTING_CHARS, { readFile, stat });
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

  return { run, reset, registered, role, routing, routingStatus, routingLines, state };
}

/** 工具参数：纯 JSON Schema，无命令、无 argv 字段。 */
export const parameters = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...ACTIONS],
      description:
        "context 核验本终端坐标并列出本次已登记 peer；status 看本终端与 peer 状态/报告；dispatch 派发同机 peer；followup 向本次已建 peer 发一条文本；rename 改当前已核验 tab 名并同步本 Pi 会话名",
    },
    role: { type: "string", description: "dispatch：职责摘要（一行，≤60 字符），成为 peer 的会话显示名" },
    task: { type: "string", description: "dispatch：peer 的首任务正文（原样传入启动参数，不以 @ 开头）" },
    taskId: { type: "string", description: "dispatch：任务编号（字母/数字/._-，≤40），决定 hc 技术名与报告/回执文件名" },
    attemptId: { type: "string", description: "dispatch：尝试编号（默认 A1），进回执文件名" },
    thinking: { type: "string", enum: ["low", "high", "max"], description: "dispatch：思考强度（默认 low）" },
    taskDir: { type: "string", description: "dispatch：peer 的绝对工作目录，任意真实存在且可读可进入的目录都行（含仓库外与带空格路径）" },
    model: { type: "string", description: "dispatch：模型（默认 magpie/group/deepseek-flash，只允许 provider/model 形式）" },
    terminal: { type: "string", description: "followup：目标 hc 终端地址（必须是本次 dispatch 创建的）" },
    text: { type: "string", description: "followup：跟进正文（≤2000 字符，不以 / ! @ # 开头）" },
    name: { type: "string", description: "rename：当前 tab 与本 Pi 会话的新名称（emoji + 简短任务概要，一行，≤60 字符；用户指定名优先）" },
  },
  required: ["action"],
  additionalProperties: false,
};

const DESCRIPTION =
  "Herdr 同屏/同机 loop 桥接：核验本终端坐标、查 peer 状态与报告落盘、按固定 argv 派发同机 peer、向本次已建 peer 发一条跟进文本、改当前已核验 tab 名。" +
  "只接受固定动作；不接受命令、argv 或任意目标。坐标必须同时对上 herdr-app 的 pane/tab/space 与 hc 记录；" +
  "派发只登记本次确认创建的 peer，创建结果未知时拒绝再次创建；rename 目标固定为已核验的当前 tab。";

const SNIPPET = "核验 Herdr 坐标、查 peer 状态/报告，或派发、跟进同机 peer、改当前 tab 名（固定 argv，无 shell）";

/**
 * 工具描述区的边界行：只写“本工具能做什么、不能做什么”。
 * 具体动作细节与命名规则由 `pi-orchestrator[herdr-routing]` 行（来自 herdr-loop 技能固定段）
 * 与参数 schema / `action=context` 输出提供，这里不复述，避免同一会话出现两份。
 */
const GUIDELINES = [
  "Fixed actions only: context before dispatch (verifies HC_TERMINAL_ID against herdr-app and the hc record), status for this pane plus peer reports, dispatch one same-machine peer, followup one plain-text message, rename the verified current tab. No commands, argv, arbitrary targets, retries or --force.",
  "With PI_LOOP_ROLE=peer: report only; never dispatch, follow up or rename.",
  "Never use Rex commands, scripts or skills for Herdr work.",
];

export function registerHerdr(pi: ExtensionAPI, options: HerdrRuntimeOptions = {}): HerdrRuntime {
  // 本 Pi 进程支持会话命名时，rename 一并同步；不支持时只改 tab，如实回报。
  const setSessionName = typeof pi.setSessionName === "function" ? (name: string) => pi.setSessionName(name) : undefined;
  const runtime = createHerdrRuntime({ ...options, namePiSession: options.namePiSession ?? setSessionName });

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
      _ctx: unknown,
    ) {
      // 工具是否可用由通用扩展的门控与活动集决定；这里只做固定动作的校验与执行。
      const result = await runtime.run(params, { signal });
      const text = JSON.stringify(result);
      return result.ok
        ? { content: [{ type: "text", text }], details: result }
        : { content: [{ type: "text", text }], details: result, isError: true };
    },
  };

  pi.registerTool(tool);

  // 只清本进程的登记（peers / unknown）；不改工具集，活动集归通用扩展门控。
  pi.on("session_shutdown", () => runtime.reset());

  return runtime;
}

export type HerdrRuntime = ReturnType<typeof createHerdrRuntime>;
