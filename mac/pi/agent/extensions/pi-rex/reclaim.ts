// reclaim.ts — 同屏 pane 惰性回收（扩展侧薄桥）
//
// 原则（用户明确要求）：任务完成后 pane 保留（可查看结果）；只在下一次同屏派发（layout）
// 之前回收已终态的右侧 pane，腾出空位。判定证据三层，缺一不动：
//   1. run 归属：journal（machine/target = local、session 一致）+ 父会话结构化绑定（rex.ts 核验）；
//   2. 终态：`<tempRoot>/async-subagent-runs/<runId>/status.json` 为 complete / failed / stopped
//      （判定逻辑在 rex-pane-reclaim.mjs 的 classifyRunStatus，本文件不复制）；
//   3. pane 非运行中：program_status 里 app=pi 且 state 属 idle/done/exited/stopped。
//      done 可回收的依据：官方 schema 里 state 只有 idle/working/done/blocked/error 五值
//      （未知值按 idle 对待），done 是程序自报「完成」而非 working/blocked；且本闸只在
//      上面 1、2 两层（归属 + status.json 终态）都通过后才看这一层，单凭 done 不回收。
// 关闭本身由固定 argv 的 `rex-pane-reclaim.mjs close` 子进程执行（close + 有界核验 gone），
// 本扩展不发裸 `rex block close`。任何一步不确定 → 保留并如实报告，不重试；
// 幂等由「pane 已消失即跳过、close 后核验 gone」保证。

import { join } from "node:path";
import { classifyRunStatus, readRunStatus, tempRoot } from "../../../../skills/rex-loop/scripts/rex-pane-reclaim.mjs";
import type { ExecFn, PlacedIdentity } from "./rex.ts";

export const RECLAIM_TIMEOUT_MS = 20000;

export type OwnedPane = {
  paneId: string;
  journalRunId: string;
  /** status.json 目录以公开 runId 命名（journal 文件名是 `<公开 id>_<16 hex>`）。 */
  publicIds: string[];
  identity: PlacedIdentity;
};

export type ReclaimOutcome = {
  pane_id: string;
  run_id: string;
  action: "reclaimed" | "kept" | "failed";
  reason: string;
  status?: string | null;
  state?: string | null;
  detail?: string;
};

export type ReclaimReport = {
  reclaimed: ReclaimOutcome[];
  kept: ReclaimOutcome[];
  failed: ReclaimOutcome[];
};

export type ReclaimDeps = {
  exec: ExecFn;
  bun: string;
  scriptDir: string;
  programRecord: (
    sessionId: string,
    blockId: string,
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; record?: any; detail?: string; code?: string | number | null }>;
  /** 测试注入的 pi-subagents 临时根；缺省由 helper 按 env/tmpdir 解析。 */
  tempRoot?: string;
};

const parseJsonLoose = (text: string): any => {
  try {
    return JSON.parse(String(text ?? "").trim());
  } catch {
    return null;
  }
};

/** pane 里程序处于这些状态才允许 close；working / blocked / error / 未知一律保留。 */
const IDLE_PROGRAM_STATES = new Set(["idle", "done", "exited", "stopped"]);

/**
 * 对已确认归属的右侧 pane 做一次惰性回收。只处理传入的 owned 清单；
 * 不在清单里的 pane（运行中、状态未知、归属不明、手动创建）绝不触碰。
 */
export async function reclaimFinishedPanes(
  deps: ReclaimDeps,
  args: { sessionId: string; owned: OwnedPane[]; signal?: AbortSignal },
): Promise<ReclaimReport> {
  const base = join(deps.tempRoot ?? tempRoot({}), "async-subagent-runs");
  const report: ReclaimReport = { reclaimed: [], kept: [], failed: [] };
  for (const pane of args.owned) {
    const common = { pane_id: pane.paneId, run_id: pane.journalRunId };
    let data: unknown = null;
    for (const id of [...pane.publicIds, pane.journalRunId]) {
      data = readRunStatus(base, id);
      if (data) break;
    }
    const verdict = classifyRunStatus(data);
    if (!verdict.terminal) {
      report.kept.push({
        ...common,
        action: "kept",
        reason: verdict.found ? `state:${verdict.state ?? "unknown"}` : "status-missing",
        state: verdict.state,
      });
      continue;
    }
    const probe = await deps.programRecord(args.sessionId, pane.paneId, args.signal);
    if (!probe.ok || !probe.record) {
      report.kept.push({
        ...common,
        action: "kept",
        reason: "status-unknown",
        status: verdict.status,
        detail: probe.ok ? "program_status 无运行记录" : probe.detail,
      });
      continue;
    }
    const app = probe.record?.app ?? null;
    const state = probe.record?.state ?? null;
    if (app !== "pi" || !IDLE_PROGRAM_STATES.has(String(state))) {
      report.kept.push({
        ...common,
        action: "kept",
        reason: app !== "pi" ? "not-a-pi-pane" : `program:${state ?? "unknown"}`,
        status: verdict.status,
        state,
      });
      continue;
    }
    // 关闭走 helper 子进程：固定 argv、close 后有界核验 gone；失败只报告，不重试。
    const out = await deps.exec(
      deps.bun,
      [join(deps.scriptDir, "rex-pane-reclaim.mjs"), "close", "--session", args.sessionId, "--pane", pane.paneId, "--json"],
      { timeout: RECLAIM_TIMEOUT_MS, signal: args.signal },
    );
    const parsed = out.ok ? parseJsonLoose(out.stdout) : null;
    if (out.ok && parsed?.ok === true && parsed.gone === true) {
      report.reclaimed.push({ ...common, action: "reclaimed", reason: "terminal", status: verdict.status });
    } else {
      report.failed.push({
        ...common,
        action: "failed",
        reason: "close-failed",
        status: verdict.status,
        detail: String(parsed?.error ?? (out.ok ? "helper 输出未确认 gone" : out.detail ?? "close 失败")).slice(0, 200),
      });
    }
  }
  return report;
}
