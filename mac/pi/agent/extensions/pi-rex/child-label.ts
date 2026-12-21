// child-label.ts — 原生 placed 子任务的自动命名（Rex tab + pane 标签）
//
// 目标：pi-subagents 用 `machine: "local"` 建的子 tab 默认叫 `subagent-<run 尾 8 位>`，
// 不可读。本模块把该 tab 与其 pane 标签改成 `🐙sub <用户给的名字>`；没有 name/label 时退回
// `🐙sub <agent> <run 尾 4 位>`。只用「本会话原生的结构化 launch 数据」+「上游 placed owner journal」，
// 不读 task 正文、不猜最新 tab、不注入按键、不改主 tab、不覆盖人工改名。
//
// 数据来源（全部为可信 launch 数据，不是消息文本）：
//   - `tool_result` 事件里 `subagent` / `subagent_launch` / `subagent_workflow` 的入参 `label` / `agent`（用户给的显示名优先）
//   - 同一结果的 `details.runId` / `details.asyncId`（含 `results[]`）→ 本会话确实启动过该 run
//   - workflow 聚合结果（`mode: "workflow"`）fail-closed：只认 `results[]` 里已登记的子 run，
//     **不**把 workflow 顶层 runId/asyncId 当子 run（那是 workflow 自己的 run，没有独立 pane）；
//     每个子 run 的名字优先取该条目结构化 `sessionName`（0.91 上游派发时已派生），缺失才退回 label / agent + run 尾
//   - `~/.pi/agent/pi-subagents/herdr-run-journal/<run id>.json`（`state: "ready"`）→ 宿主归属：
//     session / tabId / paneId / machineId / nativeSessionId
//   - `rex session inspect <session> --json` 实况 → tab 与 pane 当前标签
//
// 安全边界（任一不成立就不动，且不重试）：
//   - `PI_LOOP_ROLE=peer`、Rex/Herdr 双环境歧义 → 不动
//   - 日志不是 ready、machineId/target 不是 local、session 与本 pane 不一致 → 不动
//   - pane 就是本主 block → 不动
//   - tab 与 pane 标签**各自**判：tab 只在「仍是上游默认名，且实况窗口就是放置时的 tab」时改；
//     pane 只在「仍是原生初始标签（shell / flavor 尾段 / 上游 tab 同名）」时改。
//     任一侧是人工改名就保留那一侧，另一侧仍可命名；不认识的值一律不覆盖。
//   - 子块已先被 layout 并进**共享主 tab**（或已被移到其它 tab）时，只改子 pane 的 block 标签，
//     **永不**给共享主 tab 改名。
//   - 只调 `rex window rename` / `rex block rename` 两个固定子命令；改名不影响 stop/steer/layout，
//     它们按 journal 的 paneId 定位，不按标签。
//
// 子 Pi 会话名（`/name`）不在本模块自动设置：Pi 没有跨进程设置子会话名的接口，唯一手段是向
// 运行中的 pane 注入键入，这属于操控窗格，明确不做。

import type { ExecFn, ToolResult } from "./rex.ts";

export const SUB_PREFIX = "🐙sub";
/** 名字主体最多字符数（tab 名上限 60 字符，前缀与后缀要留余量）。 */
export const MAX_BASE_CHARS = 24;
/** 上游默认 tab 标签：`subagent-<run 尾 8 位>`（无 sessionName 时的旧默认）。 */
const DEFAULT_TAB_LABEL = /^subagent-[0-9a-z]{8}$/u;
/** 上游 tab 标题里名字主体的上限（`rex-pane-host.js:215` REX_TAB_TITLE_NAME_MAX_CHARS）。 */
const UPSTREAM_TITLE_MAX_CHARS = 40;
/**
 * 原生初始 block（pane）标签。证据（只读）：
 *   - 上游只给 `rex window new <run 尾8> …`，不带 `--label`（`src/runs/shared/rex-pane-host.js:239`）；
 *     而 `rex run --help` 明确只有 `--label TEXT` 会设 block 标签，`window new` 不设。
 *   - 本机 3 个 session `rex session inspect --json` 共 14 个未改名的 terminal.shell block，
 *     label 全部是 `shell`（= flavor 尾段），与新 block 的默认命名一致。
 *   因此允许接管的 pane 标签只有：`shell`、flavor 尾段、上游 tab 同名（几乎不出现）。
 *   其它任何值（含用户手改、AGY 的 `🐙sub｜…`）一律视为人工改名，不覆盖。
 */
export const NATIVE_BLOCK_LABEL = "shell";
const RENAME_TIMEOUT_MS = 15000;
const DEFAULT_DEADLINE_MS = 20000;
const DEFAULT_TICK_MS = 250;

export type NamingSource = "session" | "label" | "agent" | "run";
export type ChildNaming = { runId: string; name: string; source: NamingSource };

/** 单行、去控制字符、限长；不截断成半个代理名。 */
export function cleanBase(value: unknown, max = MAX_BASE_CHARS): string {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!text) return "";
  return [...text].slice(0, max).join("").trim();
}

/** 单个子 run 的每任务命名线索，只来自结构化 `details.results[]` 条目，缺省字段不参与。 */
export type ChildRunRef = { sessionName?: string; label?: string; agent?: string };

/**
 * 名字优先级：该子 run 结构化 `sessionName` → 每任务 `label` → 调用入参 `label` →
 * `agent` + run 尾 4 位 → 仅 run 尾 4 位。任何分支都不含 task 原文；最多 24 个字符。
 */
export function childDisplayName(input: unknown, runId: string, hint?: ChildRunRef): { name: string; source: NamingSource } {
  const params = (input ?? {}) as Record<string, unknown>;
  const suffix = cleanBase(String(runId ?? "").replace(/[^A-Za-z0-9]/gu, "").slice(-4), 4);
  const session = cleanBase(hint?.sessionName);
  if (session) return { name: `${SUB_PREFIX} ${session}`, source: "session" };
  // 每任务线索（results[] 条目）整体优先于聚合调用入参的 label/agent。
  const hintLabel = cleanBase(hint?.label);
  if (hintLabel) return { name: `${SUB_PREFIX} ${hintLabel}`, source: "label" };
  const hintAgent = cleanBase(hint?.agent, 16);
  if (hintAgent) return { name: `${SUB_PREFIX} ${hintAgent}${suffix ? ` ${suffix}` : ""}`, source: "agent" };
  const label = cleanBase(params.label);
  if (label) return { name: `${SUB_PREFIX} ${label}`, source: "label" };
  const agent = cleanBase(params.agent, 16);
  if (agent) return { name: `${SUB_PREFIX} ${agent}${suffix ? ` ${suffix}` : ""}`, source: "agent" };
  return { name: `${SUB_PREFIX} ${suffix || "run"}`, source: "run" };
}

/**
 * 上游 placed 子 tab 的默认标题（`rex-pane-host.js:221` rexTabTitle）：
 * 有 sessionName 时 `<单行 sessionName> · <run 尾 8>`（超 40 字符截断加 …），否则 `subagent-<run 尾 8>`。
 */
export function upstreamDefaultTabTitle(sessionName: unknown, runId: string): string {
  const suffix = String(runId ?? "").slice(-8);
  const line = String(sessionName ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  if (!line) return `subagent-${suffix}`;
  const chars = [...line];
  const name = chars.length <= UPSTREAM_TITLE_MAX_CHARS ? line : `${chars.slice(0, UPSTREAM_TITLE_MAX_CHARS - 1).join("").trimEnd()}…`;
  return `${name} · ${suffix}`;
}

/**
 * 上游默认标签（未改名）才允许接管；已人工改名的一律放过。
 * `<sessionName> · <尾 8>` 只在调用方持有**同一来源**（`details.results[].sessionName`）的
 * sessionName 且逐字一致时才算默认；没有 sessionName 或对不上按人工改名处理（fail-closed）。
 */
export function isDefaultTabLabel(label: unknown, journalRunId: string, sessionName?: unknown): boolean {
  if (typeof label !== "string") return false;
  const text = label.trim();
  if (!text) return false;
  if (DEFAULT_TAB_LABEL.test(text)) return true;
  if (text === `subagent-${journalRunId.slice(-8)}`) return true;
  const name = typeof sessionName === "string" ? sessionName.trim() : "";
  return Boolean(name) && text === upstreamDefaultTabTitle(name, journalRunId);
}

/** 该标签是否已经是我们（或用户）想要的名字。 */
export function isTargetLabel(label: unknown, name: string): boolean {
  return typeof label === "string" && label.trim() === name;
}

/**
 * pane 标签是否仍是原生初始值（未被人手改过）。
 * 只认三个可核对的值：`shell`、flavor 尾段、上游 tab 同名；其余一律 false。
 */
export function isNativeBlockLabel(label: unknown, flavor: unknown, journalRunId: string): boolean {
  if (typeof label !== "string") return false;
  const text = label.trim();
  if (!text) return false;
  if (text === NATIVE_BLOCK_LABEL) return true;
  const tail = String(flavor ?? "").trim().split(".").pop() ?? "";
  if (tail && text === tail) return true;
  return text === `subagent-${journalRunId.slice(-8)}`;
}

/**
 * 从结构化 launch 结果里收集「run id → 每任务命名线索」；只认 `runId` / `asyncId` 与
 * `results[]` 条目的 `sessionName` / `label` / `agent`，不读文本。
 *
 * workflow fail-closed：`mode: "workflow"` 的聚合结果只递归 `results[]` 里已登记的子 run，
 * 不收该记录自身的 runId/asyncId——那是 workflow 顶层 run，没有独立 pane，不能当子 run
 * 命名或布局。其它结果（single / parallel 收据、subagent_launch）维持原行为。
 */
export function collectChildRuns(value: unknown, into: Map<string, ChildRunRef> = new Map(), depth = 0): Map<string, ChildRunRef> {
  if (!value || typeof value !== "object" || depth > 3) return into;
  const record = value as Record<string, unknown>;
  const isWorkflow = record.mode === "workflow";
  if (!isWorkflow) {
    for (const key of ["runId", "asyncId"] as const) {
      const id = record[key];
      if (typeof id === "string" && id.trim() && !into.has(id.trim())) into.set(id.trim(), {});
    }
  }
  const results = record.results;
  if (Array.isArray(results)) {
    for (const item of results) {
      if (!item || typeof item !== "object") continue;
      const hint: ChildRunRef = {};
      for (const key of ["sessionName", "label", "agent"] as const) {
        const text = cleanBase((item as Record<string, unknown>)[key], key === "agent" ? 16 : MAX_BASE_CHARS);
        if (text) hint[key] = text;
      }
      const before = into.size;
      collectChildRuns(item, into, depth + 1);
      if (into.size > before) {
        for (const id of [...into.keys()].slice(before)) {
          const known = into.get(id) as ChildRunRef;
          into.set(id, { ...hint, ...Object.keys(known).length ? known : {} });
        }
      }
    }
  }
  return into;
}

/** 只对本机原生放置（`machine: "local"`）的 launch 规划命名。 */
export function isLocalPlacement(input: unknown): boolean {
  const params = (input ?? {}) as Record<string, unknown>;
  const options = (params.options ?? {}) as Record<string, unknown>;
  return params.machine === "local" || options.machine === "local";
}

export const LABEL_TOOLS = ["subagent", "subagent_launch", "subagent_workflow"] as const;

export type ChildLabelDeps = {
  exec: ExecFn;
  env: Record<string, string | undefined>;
  isFullId: (kind: "session" | "window" | "block", value: unknown) => value is string;
  identity: (signal?: AbortSignal) => Promise<{ ok: true; value: any } | ToolResult>;
  sessionView: (
    sessionId: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: true; view: any } | { ok: false; detail: string; code: string | number | null }>;
  resolveRun: (runId: string) => { ok: true; runId: string } | { ok: false; result: ToolResult };
  readJournal: (runId: string) => { ok: true; identity: any } | { ok: false; result: ToolResult };
  conflict?: () => boolean;
  /** 等上游写完 journal 的上限与检查间隔（只对本会话启动的 run，每个 run 一次，不重排）。 */
  deadlineMs?: number;
  tickMs?: number;
  now?: () => number;
  /** 离线测试注入；默认 setTimeout。 */
  after?: (ms: number) => Promise<void>;
};

export type LabelOutcome = { ok: boolean; code: string; run_id: string; name?: string; [key: string]: unknown };

function fail(code: string, runId: string, extra: Record<string, unknown> = {}): LabelOutcome {
  return { ok: false, code, run_id: runId, ...extra };
}

const defaultAfter = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

/**
 * 名字规划 + 有界等待 + 一次性改名。
 *
 * 等待只为「等上游把 placed owner journal 写完」，是单次有界等待：每个 run 一个 deadline，
 * 到点就放弃（标签只是可读性，不是正确性），不重试、不轮询编排状态、不重新启动任何东西。
 */
export function createChildLabeler(deps: ChildLabelDeps) {
  const { exec, env, isFullId, identity, sessionView, resolveRun, readJournal } = deps;
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const tickMs = deps.tickMs ?? DEFAULT_TICK_MS;
  const now = deps.now ?? Date.now;
  const after = deps.after ?? defaultAfter;

  const pending = new Map<string, { naming: ChildNaming; sessionName?: string; deadline: number }>();
  const waiting = new Map<string, Promise<void>>();
  const outcomes: LabelOutcome[] = [];
  let disposed = false;

  const role = () => String(env.PI_LOOP_ROLE ?? "").trim();

  /** 实况里的目标 pane：所属 window、label、flavor（flavor 用于识别原生默认 label）。 */
  function viewPane(view: any, paneId: string) {
    const windows = Array.isArray(view?.windows) ? view.windows : [];
    for (const window of windows) {
      if (!isFullId("window", window?.window_id)) continue;
      for (const layer of Array.isArray(window?.layers) ? window.layers : []) {
        for (const block of Array.isArray(layer?.blocks) ? layer.blocks : []) {
          if (block?.block_id === paneId) {
            return {
              found: true as const,
              windowId: String(window.window_id),
              tabLabel: window.label ?? null,
              label: block.label ?? null,
              flavor: block.flavor ?? null,
            };
          }
        }
      }
    }
    return { found: false as const };
  }

  type Decision = { action: "rename" } | { action: "keep"; reason: "already" | "manual" | "shared-main-tab" | "moved-tab" };

  /**
   * 两侧各自决策，互不牵连：
   *   - 共享主 tab（实况窗口 = 主窗口）或已不在原放置 tab → **永不动 tab**；
   *   - tab 标签不是上游默认名也不是本名 → 判人工改名，不覆盖；
   *   - pane 标签不是原生初始值也不是本名 → 判人工改名，不覆盖；
   *   - 两侧都独立决定，因此 layout 先把子块并进主 tab、或用户只改了其中一侧，都能各做各的。
   */
  function decideTab(
    pane: { windowId: string; tabLabel: unknown },
    placed: any,
    mainWindow: string,
    name: string,
    sessionName?: string,
  ): Decision {
    if (isTargetLabel(pane.tabLabel, name)) return { action: "keep", reason: "already" };
    if (pane.windowId === mainWindow) return { action: "keep", reason: "shared-main-tab" };
    if (pane.windowId !== placed.tabId) return { action: "keep", reason: "moved-tab" };
    if (!isDefaultTabLabel(pane.tabLabel, placed.runId, sessionName)) return { action: "keep", reason: "manual" };
    return { action: "rename" };
  }

  function decidePane(
    pane: { label: unknown; flavor: unknown },
    placed: any,
    name: string,
  ): Decision {
    if (isTargetLabel(pane.label, name)) return { action: "keep", reason: "already" };
    if (!isNativeBlockLabel(pane.label, pane.flavor, placed.runId)) return { action: "keep", reason: "manual" };
    return { action: "rename" };
  }

  /**
   * 对一个 run 做完整核验并改名。journal 未就绪时返回 `unregistered-run`，
   * 由调度方在 deadline 内重试；其余失败都不重试。
   *
   * 主 tab 保护：rename 只发给**实况里属于该子 pane 的那个 window**，并且在该 window 等于主窗口
   * 时一律不发。因此“layout 先把子块并排进主 tab、再命名”的场景只会改子 pane 的 block 标签。
   */
  async function label(runId: string, name: string, sessionName?: string): Promise<LabelOutcome> {
    if (role() === "peer") return fail("peer-no-label", runId);
    if (deps.conflict?.()) return fail("environment-conflict", runId);

    const resolved = resolveRun(runId);
    if (!resolved.ok) return { ...resolved.result, run_id: runId, ok: false, code: resolved.result.code ?? "unregistered-run" } as LabelOutcome;
    const journal = readJournal(resolved.runId);
    if (!journal.ok) {
      return { ...journal.result, run_id: runId, ok: false, code: journal.result.code ?? "unregistered-run" } as LabelOutcome;
    }
    const placed = journal.identity;
    if (placed.machineId !== "local" || placed.target !== "local") return fail("foreign-machine", runId);
    if (!isFullId("window", placed.tabId) || !isFullId("block", placed.paneId)) return fail("journal-invalid", runId);

    const id = await identity();
    if (!id.ok) return { ...id, run_id: runId, code: id.code ?? "context-failed" } as LabelOutcome;
    const { session_id: sessionId, window_id: mainWindow, block_id: mainBlock } = id.value;
    if (placed.session !== sessionId) return fail("foreign-session", runId);
    if (placed.paneId === mainBlock) return fail("same-block", runId);

    const before = await sessionView(sessionId);
    if (!before.ok) return fail("precheck-failed", runId, { detail: before.detail });
    const pane = viewPane(before.view, placed.paneId);
    if (!pane.found) return fail("block-gone", runId);

    const tab = decideTab(pane, placed, mainWindow, name, sessionName);
    const child = decidePane(pane, placed, name);
    const skip: Record<string, string> = {};
    if (tab.action === "keep") skip.tab = tab.reason;
    if (child.action === "keep") skip.pane = child.reason;
    const preserved = ["tab", "pane"].filter((side) => skip[side] === "manual" || skip[side] === "shared-main-tab");
    const base = {
      run_id: runId,
      name,
      session_id: sessionId,
      tab_id: pane.windowId,
      pane_id: placed.paneId,
      journal_tab_id: placed.tabId,
      before: { tab: pane.tabLabel, pane: pane.label },
      ...(Object.keys(skip).length ? { skip } : {}),
      ...(preserved.length ? { preserved } : {}),
    };

    if (tab.action === "keep" && child.action === "keep") {
      const manual = preserved.length > 0;
      return {
        ...base,
        ok: !manual,
        code: manual ? "manual-rename" : skip.tab === "already" && skip.pane === "already" ? "already-named" : "noop",
        renamed: { tab: false, pane: false },
      };
    }

    if (tab.action === "rename") {
      const renamed = await exec(
        "rex",
        ["window", "rename", "-s", sessionId, pane.windowId, name],
        { timeout: RENAME_TIMEOUT_MS },
      );
      if (!renamed.ok) return fail("rename-failed", runId, { side: "tab", detail: renamed.detail, retryable: false });
    }
    if (child.action === "rename") {
      const renamed = await exec(
        "rex",
        ["block", "rename", placed.paneId, name, "-s", sessionId],
        { timeout: RENAME_TIMEOUT_MS },
      );
      if (!renamed.ok) return fail("rename-failed", runId, { side: "pane", detail: renamed.detail, retryable: false });
    }

    const after = await sessionView(sessionId);
    if (!after.ok) return fail("label-unverified", runId, { retryable: false });
    const final = viewPane(after.view, placed.paneId);
    const tabOk = tab.action === "keep" || isTargetLabel(final.found ? final.tabLabel : null, name);
    const paneOk = child.action === "keep" || isTargetLabel(final.found ? final.label : null, name);
    if (!tabOk || !paneOk) {
      return fail("label-unverified", runId, {
        tab_label: final.found ? final.tabLabel : null,
        pane_label: final.found ? final.label : null,
        retryable: false,
      });
    }
    return {
      ...base,
      ok: true,
      code: "ok",
      renamed: { tab: tab.action === "rename", pane: child.action === "rename" },
    };
  }

  function record(outcome: LabelOutcome) {
    outcomes.push(outcome);
    if (outcomes.length > 20) outcomes.splice(0, outcomes.length - 20);
    return outcome;
  }

  /** 每个 run 一次有界等待：journal 还没写好就等到 deadline，绝不无限循环。 */
  async function waitAndLabel(runId: string, name: string, sessionName?: string): Promise<void> {
    if (disposed) return;
    const deadline = now() + deadlineMs;
    let last: LabelOutcome = fail("unregistered-run", runId);
    while (!disposed) {
      last = await label(runId, name, sessionName);
      if (last.ok || last.code !== "unregistered-run") break;
      if (now() >= deadline) break;
      await after(tickMs);
    }
    record(last);
  }

  /**
   * 由 `tool_result` 钩子调用：只对 `machine: "local"` 的原生 launch 规划命名。
   * workflow 聚合结果只认 `results[]` 里已登记的子 run；每个 run 用自己的结构化
   * sessionName/label 命名，缺失退回入参 label / agent + run 尾。返回命名计划（供日志/测试），
   * 命名本身在后台有界等待里完成。
   */
  function schedule(toolName: string, input: unknown, details: unknown): ChildNaming[] {
    if (disposed) return [];
    if (!(LABEL_TOOLS as readonly string[]).includes(String(toolName ?? ""))) return [];
    if (!isLocalPlacement(input)) return [];
    const childRuns = collectChildRuns(details);
    const plans: ChildNaming[] = [];
    for (const [runId, hint] of childRuns) {
      const { name, source } = childDisplayName(input, runId, hint);
      const plan = { runId, name, source };
      plans.push(plan);
      if (waiting.has(runId)) continue;
      pending.set(runId, { naming: plan, sessionName: hint.sessionName, deadline: now() + deadlineMs });
      const task = waitAndLabel(runId, name, hint.sessionName).finally(() => {
        pending.delete(runId);
        waiting.delete(runId);
      });
      waiting.set(runId, task);
    }
    return plans;
  }

  return {
    schedule,
    label,
    /** 未结束的等待数（测试与退出用）。 */
    pending: () => waiting.size,
    settled: () => waiting.size === 0,
    outcomes: () => outcomes.slice(),
    async drain() {
      await Promise.allSettled([...waiting.values()]);
    },
    stop() {
      disposed = true;
      pending.clear();
    },
  };
}
