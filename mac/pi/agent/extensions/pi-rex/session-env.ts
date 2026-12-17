// session-env.ts — 临时补齐 REX_SESSION（上游修复前的最小兼容；撤除条件见文件末尾）。
//
// 背景：pi-subagents 0.90.0 的 `machine: "local"` 只认父进程环境里的 `REX_SESSION`
// （`src/runs/shared/herdr-machine.js:252`；`async:true` 也走同一解析，
// `src/runs/background/async-execution.js:877`）。Rex 终端在本机会给出 `REX_BLOCK` 与
// `REX_SERVER`，却不给 `REX_SESSION`，于是原生 Rex 放置被判定成“既不在 Herdr 也不在 Rex”。
//
// 本模块只做一件事：在**主 Pi 进程**里，用只读的 `rex block inspect <REX_BLOCK> --json`
// 核实当前 block 所在的 session，再把核实过的 session 写回本进程 `process.env.REX_SESSION`。
// 写入之后由父进程启动的后台 runner 与子代理自然继承，pi-subagents 自己再查一次
// （`rex session inspect`）确认身份，本模块不代替它的校验。
//
// 边界（任一不满足就不执行、不写）：
//   - 只在主 Pi：`PI_SUBAGENT_CHILD=1`、`PI_ORCHESTRATOR_CHILD=1`、`PI_ASYNC_NATIVE_RUNNER=1`、
//     `PI_LOOP_ROLE=peer` 全部跳过；peer 与子代理只按要求执行，不补环境
//   - 只在 Rex 环境：`REX_BLOCK` 必须是完整 block ID
//   - Herdr pane（`HERDR_ENV=1` 且 `HERDR_PANE_ID` 非空）跳过：pi-subagents 的 `local` 在
//     Herdr 里优先走 Herdr，补 Rex 变量只会制造歧义
//   - 已有非空 `REX_SESSION` 一律不覆盖（Rex 自己给的、用户给的、上一次 reload 前写的都算）
//   - 一次只读调用：`--autostart=false`，不启动服务器、不建窗格、不改任何 Rex 状态
//   - 失败（找不到 CLI、超时、非零退出、JSON 不合法、block/session 不匹配）一律不写，只回一条短诊断
//
// 幂等：成功后再调用会因为 `REX_SESSION` 已存在而跳过；`/reload` 同理。
// 开关：`PI_ORCHESTRATOR_REX_SESSION_SHIM=off` 关闭本次补齐（回滚用，不必改代码）。

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { FULL_ID, isFullId } from "./rex.ts";

/** 关闭开关：`off` / `0` / `false` 都视为关闭，其它值按默认开启。 */
export const SHIM_ENV = "PI_ORCHESTRATOR_REX_SESSION_SHIM";
/** 只读核实的最长等待：真实本机约 40ms，3s 足够，且不拖慢启动。 */
export const SHIM_TIMEOUT_MS = 3000;
/** `rex block inspect --json` 带 api 摘要，本机约 110KB；给足余量但不无限读。 */
export const SHIM_MAX_OUTPUT = 2 * 1024 * 1024;

export type ShimEnv = Record<string, string | undefined>;

/** 跳过原因；`null` 表示应当尝试补齐。 */
export type ShimSkip =
  | "disabled"
  | "not-main-pi"
  | "placed-child"
  | "herdr-pane"
  | "no-rex-block"
  | "already-set";

export type ShimResult =
  | { ok: true; applied: false; skip: ShimSkip }
  | { ok: true; applied: true; session: string }
  | { ok: false; code: string; error: string };

const trim = (value: unknown): string => String(value ?? "").trim();

/** `$REX_BIN_DIR/rex`，否则 PATH 上的 `rex`（与 pi-subagents 的回退顺序一致，不做额外探测）。 */
export function resolveRexBin(env: ShimEnv = process.env): string {
  const dir = trim(env.REX_BIN_DIR);
  return dir ? join(dir, "rex") : "rex";
}

/** 固定 argv：全局 flag 在前，block 作为位置参数，绝不拼 shell。 */
export function inspectArgs(block: string, server?: string): string[] {
  const args = ["--autostart=false"];
  const addr = trim(server);
  if (addr) args.push("-S", addr);
  args.push("block", "inspect", block, "--json");
  return args;
}

/** 纯判定：只读 env，不执行、不写。 */
export function shimSkipReason(env: ShimEnv = process.env): ShimSkip | null {
  const flag = trim(env[SHIM_ENV]).toLowerCase();
  if (flag === "off" || flag === "0" || flag === "false") return "disabled";
  if (trim(env.PI_SUBAGENT_CHILD) === "1") return "not-main-pi";
  if (trim(env.PI_ORCHESTRATOR_CHILD) === "1") return "not-main-pi";
  if (trim(env.PI_ASYNC_NATIVE_RUNNER) === "1") return "not-main-pi";
  if (trim(env.PI_LOOP_ROLE) === "peer") return "not-main-pi";
  // 原生放置的桥子进程：工具集与坐标由上游桥设定，补环境只会制造第二份真源。
  if (trim(env.PI_SUBAGENTS_HERDR_BRIDGE) === "1") return "placed-child";
  if (trim(env.HERDR_ENV) === "1" && trim(env.HERDR_PANE_ID)) return "herdr-pane";
  if (!isFullId("block", trim(env.REX_BLOCK))) return "no-rex-block";
  if (trim(env.REX_SESSION)) return "already-set";
  return null;
}

export type InspectRunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  /** 进程未能启动（ENOENT 等）或被杀（超时）时由实现方给出。 */
  error?: string;
  timedOut?: boolean;
};

export type InspectRun = (bin: string, args: string[], opts: { timeout: number; maxBuffer: number }) => InspectRunResult;

/** 默认实现：execFileSync + 固定 argv，env 原样（此时 REX_SESSION 尚不存在）。 */
export const defaultInspectRun: InspectRun = (bin, args, opts) => {
  try {
    const stdout = execFileSync(bin, args, {
      encoding: "utf8",
      timeout: opts.timeout,
      maxBuffer: opts.maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { status: 0, stdout: String(stdout ?? ""), stderr: "" };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { status?: number | null; stdout?: string; stderr?: string; killed?: boolean };
    return {
      status: typeof err.status === "number" ? err.status : null,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
      error: typeof err.code === "string" ? err.code : undefined,
      timedOut: Boolean(err.killed),
    };
  }
};

const fail = (code: string, error: string): ShimResult => ({ ok: false, code, error });

/** 只读核实 + 写入。成功也只写 `REX_SESSION`，不碰其它变量。 */
export function applyRexSession(env: ShimEnv = process.env, run: InspectRun = defaultInspectRun): ShimResult {
  const skip = shimSkipReason(env);
  if (skip) return { ok: true, applied: false, skip };

  const block = trim(env.REX_BLOCK);
  const result = run(resolveRexBin(env), inspectArgs(block, env.REX_SERVER), {
    timeout: SHIM_TIMEOUT_MS,
    maxBuffer: SHIM_MAX_OUTPUT,
  });
  if (result.error === "ENOENT") return fail("rex-missing", "找不到 rex 命令（REX_BIN_DIR 或 PATH）");
  if (result.timedOut) return fail("rex-timeout", `rex block inspect 超时（${SHIM_TIMEOUT_MS}ms）`);
  if (result.error) return fail("rex-failed", `rex block inspect 无法执行（${result.error}）`);
  if (result.status !== 0) {
    const detail = trim(result.stderr).split("\n")[0]?.slice(0, 120);
    return fail("rex-exit", `rex block inspect 退出码 ${result.status ?? "unknown"}${detail ? `：${detail}` : ""}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return fail("bad-json", "rex block inspect 输出不是 JSON");
  }
  const view = parsed as { session_id?: unknown; block?: { block_id?: unknown; window_id?: unknown } };
  const session = trim(view?.session_id);
  const returned = trim(view?.block?.block_id);
  const window = trim(view?.block?.window_id);

  if (!isFullId("session", session)) return fail("session-invalid", "rex 返回的 session_id 不是完整 ID");
  if (returned !== block) return fail("block-mismatch", "rex 返回的 block 与 REX_BLOCK 不一致");
  if (!FULL_ID.window.test(window)) return fail("window-invalid", "rex 返回的 window_id 不是完整 ID");

  env.REX_SESSION = session;
  return { ok: true, applied: true, session };
}

/** 入口用的短诊断：一行、无 argv、无正文。 */
export function shimDiagnostic(result: ShimResult): string | null {
  if (result.ok) return null;
  return `[pi-orchestrator-rex] 未补 REX_SESSION（${result.code}）：${result.error}`;
}

// 撤除条件：上游修好“Rex 终端自带 REX_SESSION”（或 pi-subagents #3409 在解析 `local` 时
// 接受 REX_BLOCK/SERVER 核实出的 session）后，删除本文件并在 index.ts 去掉两行调用；
// 届时 `PI_ORCHESTRATOR_REX_SESSION_SHIM` 一并失效，不需要迁移任何配置。
