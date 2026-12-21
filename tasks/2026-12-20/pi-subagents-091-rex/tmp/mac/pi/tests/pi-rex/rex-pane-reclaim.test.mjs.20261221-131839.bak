// rex-pane-reclaim.test.mjs — 终态判定与 close 核验 helper 测试（离线，不跑真实 rex）
// 运行：node --test mac/pi/tests/pi-rex/rex-pane-reclaim.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLOSE_POLLS,
  asyncRunsDir,
  classifyRunStatus,
  closeAndVerifyPane,
  readRunStatus,
  tempRoot,
} from "../../../skills/rex-loop/scripts/rex-pane-reclaim.mjs";

const SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
const PANE = "block:01a2747f-f996-7f1a-b775-bcf35efd9f52";

const TMP = mkdtempSync(join(tmpdir(), "reclaim-"));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

function statusDir(base, runId, data) {
  mkdirSync(join(base, runId), { recursive: true });
  writeFileSync(join(base, runId, "status.json"), JSON.stringify(data));
}

test("tempRoot：env 优先，否则 uid 作用域", () => {
  assert.equal(tempRoot({ env: { PI_SUBAGENTS_TEMP_ROOT: "/tmp/custom" } }), "/tmp/custom");
  const byUid = tempRoot({ env: {}, tmpdir: "/tmp", getuid: () => 501 });
  assert.equal(byUid, "/tmp/pi-subagents-uid-501");
  assert.equal(asyncRunsDir({ env: {}, tmpdir: "/tmp", getuid: () => 501 }), "/tmp/pi-subagents-uid-501/async-subagent-runs");
});

test("classifyRunStatus：只认 complete/failed/stopped 三种终态", () => {
  for (const [state, want] of [
    ["complete", "complete"],
    ["failed", "failed"],
    ["stopped", "stopped"],
  ]) {
    const verdict = classifyRunStatus({ state });
    assert.equal(verdict.terminal, true, state);
    assert.equal(verdict.status, want);
  }
  // stopped 标记优先于 state
  assert.equal(classifyRunStatus({ state: "complete", stopped: true }).status, "stopped");
  // paused / partial / rejected / running / 缺文件 / 坏数据一律不回收
  for (const data of [
    { state: "paused" },
    { state: "partial" },
    { state: "rejected" },
    { state: "running" },
    {},
    null,
    "junk",
  ]) {
    const verdict = classifyRunStatus(data);
    assert.equal(verdict.terminal, false, JSON.stringify(data));
    assert.equal(verdict.status, null);
  }
  assert.equal(classifyRunStatus({ state: "paused" }).reason, "state:paused");
  assert.equal(classifyRunStatus(null).reason, "status-missing");
});

test("readRunStatus：普通文件才读；符号链接与缺失返回 null", () => {
  const base = join(TMP, "runs");
  statusDir(base, "run-a", { state: "complete", runId: "run-a" });
  assert.equal(readRunStatus(base, "run-a")?.state, "complete");
  assert.equal(readRunStatus(base, "run-missing"), null);
  // 符号链接的 status.json 不跟随
  const linkDir = join(base, "run-link");
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(join(base, "run-a", "status.json"), join(linkDir, "status.json"));
  assert.equal(readRunStatus(base, "run-link"), null);
  // 路径穿越拒绝
  assert.equal(readRunStatus(base, "../run-a"), null);
});

test("closeAndVerifyPane：先 inspect，gone 即幂等成功", async () => {
  const calls = [];
  const runRex = async (args) => {
    calls.push(args);
    return { status: 3, stdout: "" };
  };
  const out = await closeAndVerifyPane(runRex, SESSION, PANE);
  assert.deepEqual(out, { gone: true, attempts: 0, already: true });
  assert.equal(calls.length, 1);
});

test("closeAndVerifyPane：close 后核验 gone；仍在则如实报失败", async () => {
  let inspectAfterClose = 0;
  const runRex = async (args) => {
    if (args[0] === "block" && args[1] === "inspect") {
      inspectAfterClose += 1;
      return { status: inspectAfterClose > 1 ? 3 : 0, stdout: "{}" };
    }
    return { status: 0, stdout: "" };
  };
  const gone = await closeAndVerifyPane(runRex, SESSION, PANE, { pollMs: 0 });
  assert.equal(gone.gone, true);
  assert.equal(gone.attempts, 1);
  // 一直不消失：核验到上限后报失败，不无限轮询
  const stuck = await closeAndVerifyPane(async () => ({ status: 0, stdout: "{}" }), SESSION, PANE, { pollMs: 0 });
  assert.equal(stuck.gone, false);
  assert.equal(stuck.attempts, CLOSE_POLLS);
  assert.match(stuck.error, /仍在/);
  // close 本身失败
  const failed = await closeAndVerifyPane(async (args) => (args[1] === "close" ? { status: 1, stdout: "" } : { status: 0, stdout: "{}" }), SESSION, PANE, { pollMs: 0 });
  assert.equal(failed.gone, false);
  assert.match(failed.error, /block close/);
});
