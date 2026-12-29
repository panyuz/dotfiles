// layout-flow.test.mjs — 同屏布局 + 惰性回收集成测试（布局树模拟器，零真实 rex）
// 运行：node --test mac/pi/tests/pi-rex/layout-flow.test.mjs
//
// 覆盖（用户明确要求的测试面）：
//   完成后保留、下一次 dispatch 回收、无停 pane 直接派发、未知归属保护、
//   0→1→3、达到上限、空间复用（等分重算）、幂等、close 失败报告且不重试。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUN, createRexRuntime, journalDir } from "../../agent/extensions/pi-rex/rex.ts";
import { leafFractions } from "../../../skills/rex-loop/scripts/rex-geometry.mjs";

const SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
const SESSION_KEY = "01a2736d-291a-7365-9fd3-c53a9ce5967a";
const MAIN_WINDOW = "window:01a2736d-1df1-7ab4-bc4f-7bca096dee5a";
const MAIN = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "pi-rex-flow-")));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

// status.json 目录按测试隔离：run id 是确定性的，共享根会让上一个测试的终态泄漏到下一个。
let currentTempRoot = "";
let harnessSeq = 0;
function nextTempRoot() {
  currentTempRoot = join(TMP, `subagents-root-${String(++harnessSeq).padStart(2, "0")}`);
  return currentTempRoot;
}

const leaf = (id) => ({ block_id: id });
const hsplit = (ratio, before, after) => ({ split: { direction: "horizontal", ratio, before, after } });
const vsplit = (ratio, before, after) => ({ split: { direction: "vertical", ratio, before, after } });

function firstLeafOf(node) {
  return node.block_id ?? firstLeafOf(node.split.before);
}
function leavesOf(node, out = []) {
  if (node.block_id) out.push(node.block_id);
  else {
    leavesOf(node.split.before, out);
    leavesOf(node.split.after, out);
  }
  return out;
}
function moveLeaf(tree, movedId, direction, anchorId, pct) {
  const ratio = direction === "left" || direction === "above" ? pct / 100 : 1 - pct / 100;
  const walk = (node) => {
    if (node.block_id === anchorId) {
      const before = direction === "right" || direction === "below" ? node : leaf(movedId);
      const after = direction === "right" || direction === "below" ? leaf(movedId) : node;
      const dir = direction === "right" || direction === "left" ? "horizontal" : "vertical";
      return { split: { direction: dir, ratio, before, after } };
    }
    if (node.split) return { split: { ...node.split, before: walk(node.split.before), after: walk(node.split.after) } };
    return node;
  };
  return walk(tree);
}
function removeLeaf(node, id) {
  if (node.block_id) return node.block_id === id ? null : node;
  if (!node.split) return node;
  const before = removeLeaf(node.split.before, id);
  const after = removeLeaf(node.split.after, id);
  if (before === null) return after;
  if (after === null) return before;
  return { split: { ...node.split, before, after } };
}
function applyResize(node, body) {
  if (!node.split) return node;
  if (node.split.direction === body.direction && firstLeafOf(node.split.before) === body.before_block_id && firstLeafOf(node.split.after) === body.after_block_id) {
    return { split: { ...node.split, ratio: body.ratio } };
  }
  return { split: { ...node.split, before: applyResize(node.split.before, body), after: applyResize(node.split.after, body) } };
}

/** 一个原生放置 run：独立 tab（单 pane），pane 归 journal。 */
function makeRun(index) {
  const hex = String(index).padStart(2, "0").repeat(8);
  const publicRun = `9ac47be3-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`;
  const windowId = `window:01a27500-0000-7000-8000-0000000000${String(index).padStart(2, "0")}`;
  const paneId = `block:01a27501-0000-7000-8000-0000000000${String(index).padStart(2, "0")}`;
  return { index, public: publicRun, full: `${publicRun}_${hex}`, window: windowId, pane: paneId };
}

function writeJournal(run) {
  mkdirSync(journalDir(TMP), { recursive: true });
  writeFileSync(
    join(journalDir(TMP), `${run.full}.json`),
    JSON.stringify({
      version: 1,
      state: "ready",
      updatedAt: Date.now(),
      identity: {
        runId: run.full,
        machineId: "local",
        target: "local",
        session: SESSION,
        workspaceId: SESSION,
        tabId: run.window,
        paneId: run.pane,
        terminalId: run.pane,
        agentName: `agent-${run.index}`,
        nativeSessionId: `01a275ff-0000-4000-8000-0000000000${String(run.index).padStart(2, "0")}`,
        cwd: "/tmp",
        runtimeDir: "/tmp/rt",
      },
    }),
  );
}

/** run 是公开 runId（status.json 目录名）；写入当前 harness 的隔离 temp root。 */
function writeStatus(runId, state) {
  const dir = join(currentTempRoot, "async-subagent-runs", runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "status.json"), JSON.stringify({ runId, state }));
}

function parentCtx(runs) {
  return {
    sessionManager: {
      getSessionId: () => SESSION_KEY,
      // 真实现是方法：ctx.sessionManager.getBranch() 返回本 session 已落盘的 entries。
      getBranch: () =>
        runs.map((run, index) => ({
          type: "message",
          id: `e${index}`,
          message: {
            role: "toolResult",
            toolCallId: `c${index}`,
            toolName: "subagent",
            isError: false,
            content: [],
            details: { mode: "single", runId: run.public, asyncId: run.public, results: [{ runId: run.public }] },
          },
        })),
    },
  };
}

/**
 * 布局树模拟器：真现 Rex 的 move / resize_pane / block close 语义（叶子级近似）。
 * runningRuns 里的 run 视为运行中；closeFailures 里的 pane 模拟 close 失败。
 */
function harness({ runs = [], runningRuns = new Set(), doneRuns = new Set(), statuses = {}, closeFailures = new Set() } = {}) {
  const tempRoot = nextTempRoot();
  const knownRuns = [...runs];
  for (const run of runs) writeJournal(run);
  // 运行中的 run 在真实 pi-subagents 里也有 status.json（state=running）；statuses 里的显式覆盖优先。
  for (const index of runningRuns) {
    const run = runs.find((r) => r.index === index);
    if (run && !statuses[run.public]) writeStatus(run.public, "running");
  }
  for (const [runId, state] of Object.entries(statuses)) writeStatus(runId, state);
  // 原生放置：每个 run 一个独立 tab（单 pane）；主 tab 只含主 block。
  const windows = new Map([
    [MAIN_WINDOW, { id: MAIN_WINDOW, label: "main", tree: leaf(MAIN) }],
    ...runs.map((run) => [run.window, { id: run.window, label: `run-${run.index}`, tree: leaf(run.pane) }]),
  ]);
  const calls = [];
  const closeCalls = [];

  const viewOf = () => ({
    session_id: SESSION,
    label: "writ",
    active_window_id: MAIN_WINDOW,
    windows: [...windows.values()].map((win) => {
      const leaves = leavesOf(win.tree);
      return {
        window_id: win.id,
        label: win.label,
        focused_block_id: leaves[0],
        layers: [{ layer_id: "l", kind: "tiled", layout: win.tree, blocks: leaves.map((id) => ({ block_id: id, label: "shell" })) }],
      };
    }),
  });

  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const script = args[0] ?? "";
    if (script.endsWith("rex-context.mjs")) {
      const main = windows.get(MAIN_WINDOW);
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          session_id: SESSION,
          window_id: MAIN_WINDOW,
          block_id: MAIN,
          session_label: "writ",
          window_label: "main",
          focused_block_id: MAIN,
          layers: [{ layer_id: "l", kind: "tiled", layout: main.tree, blocks: leavesOf(main.tree).map((id) => ({ block_id: id, label: "shell" })) }],
        }),
      };
    }
    const joined = args.join(" ");
    if (joined.includes("com.superlogical.terminal.program_status")) {
      const blockId = JSON.parse(args[5]).block_id;
      const owner = knownRuns.find((run) => run.pane === blockId);
      const running = owner && runningRuns.has(owner.index);
      const record = owner
        ? { app: "pi", state: running ? "running" : doneRuns.has(owner.index) ? "done" : "idle", msg: null }
        : blockId === MAIN
          ? { app: "pi", state: "idle", msg: null }
          : { app: "shell", state: "idle", msg: null };
      return { ok: true, stdout: JSON.stringify({ records: [record] }) };
    }
    if (args[0] === "session" && args[1] === "inspect") return { ok: true, stdout: JSON.stringify(viewOf()) };
    if (args[0] === "window" && args[1] === "inspect") return { ok: true, stdout: JSON.stringify({ label: "main" }) };
    if (args[0] === "move") {
      const [paneId, direction, anchor] = [args[1], args[2], args[3]];
      const pct = Number(args[args.indexOf("--ratio") + 1]);
      const main = windows.get(MAIN_WINDOW);
      main.tree = moveLeaf(main.tree, paneId, direction, anchor, pct);
      // pane 移入主 tab 后离开源 tab；源 tab 只剩这一个 pane 时窗口随之消失（Rex 语义）。
      for (const [winId, win] of windows) {
        if (winId === MAIN_WINDOW) continue;
        win.tree = removeLeaf(win.tree, paneId);
        if (!win.tree) windows.delete(winId);
      }
      return { ok: true, stdout: "" };
    }
    if (args[0] === "api" && args[1] === "describe") {
      return {
        ok: true,
        stdout: JSON.stringify({ input_schema: { required: ["session_id", "direction", "before_block_id", "after_block_id", "ratio"] } }),
      };
    }
    if (args[0] === "api" && args[1] === "call" && args[4] === "session.resize_pane") {
      const body = JSON.parse(args[5]);
      const main = windows.get(MAIN_WINDOW);
      main.tree = applyResize(main.tree, body);
      return { ok: true, stdout: "" };
    }
    if (script.endsWith("rex-pane-reclaim.mjs")) {
      closeCalls.push(args);
      const paneId = args[args.indexOf("--pane") + 1];
      if (closeFailures.has(paneId)) return { ok: true, stdout: JSON.stringify({ ok: false, gone: false, error: "simulated close failure" }) };
      const main = windows.get(MAIN_WINDOW);
      main.tree = removeLeaf(main.tree, paneId);
      return { ok: true, stdout: JSON.stringify({ ok: true, gone: true, attempts: 1 }) };
    }
    return { ok: false, code: 1, detail: `unexpected: ${joined}`, timedOut: false };
  };

  const runtime = createRexRuntime({
    exec,
    env: { REX_BLOCK: MAIN },
    scriptDir: "/scripts",
    agentDir: TMP,
    tempRoot,
  });
  /**
   * 让 harness 创建之后才派发的 run 进入实况：写 journal、登记独立 tab、
   * 注册 program_status 记录（与真实原生放置一样，pane 先存在再 layout）。
   */
  const place = (run) => {
    writeJournal(run);
    knownRuns.push(run);
    windows.set(run.window, { id: run.window, label: `run-${run.index}`, tree: leaf(run.pane) });
  };
  return { runtime, calls, closeCalls, windows, viewOf, place };
}

/** 依次 layout 传入的 runs（默认三个），形成 0→1→2→3 的目标布局。 */
async function buildThree(h, runs = [1, 2, 3].map(makeRun)) {
  for (const run of runs) {
    const out = await h.runtime.run({ action: "layout", run: run.public }, { ctx: parentCtx(runs.slice(0, runs.indexOf(run) + 1)) });
    assert.equal(out.ok, true, JSON.stringify(out));
  }
  return runs;
}

test("0→1→3：三次 layout 形成主 40% + 右侧上下三等分；完成后 pane 保留（无 close）", async () => {
  const h = harness({ runs: [1, 2, 3].map(makeRun) });
  const runs = await buildThree(h);
  const tree = h.windows.get(MAIN_WINDOW).tree;
  assert.deepEqual(leavesOf(tree), [MAIN, runs[0].pane, runs[1].pane, runs[2].pane]);
  const fractions = leafFractions(tree);
  assert.ok(Math.abs(fractions.get(MAIN) - 0.4) < 0.001, `main=${fractions.get(MAIN)}`);
  for (const run of runs) assert.ok(Math.abs(fractions.get(run.pane) - 0.2) < 0.001, `${run.pane}=${fractions.get(run.pane)}`);
  // 完成后 pane 保留：整个流程没有一次 close
  assert.equal(h.closeCalls.length, 0);
  // 第一次 layout 的 move 是 right + 子 pane 50%（总 2 pane 主副各半）
  const firstMove = h.calls.find((c) => c[1] === "move");
  assert.deepEqual(firstMove, ["rex", "move", runs[0].pane, "right", MAIN, "--ratio", "50", "-s", SESSION, "--autostart=false"]);
  // 第三次的 move 是 below 右列末叶
  const moves = h.calls.filter((c) => c[1] === "move");
  assert.deepEqual(moves[2], ["rex", "move", runs[2].pane, "below", runs[1].pane, "--ratio", "50", "-s", SESSION, "--autostart=false"]);
});

test("达到上限：右侧 3 个未结束时第 4 次 layout 拒绝，不动任何 pane", async () => {
  const runs = [1, 2, 3].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 2, 3]) });
  await buildThree(h);
  const before = leavesOf(h.windows.get(MAIN_WINDOW).tree).join();
  const fourth = makeRun(4);
  h.place(fourth);
  const out = await h.runtime.run({ action: "layout", run: fourth.public }, { ctx: parentCtx([...runs, fourth]) });
  assert.equal(out.ok, false);
  assert.equal(out.code, "layout-limit");
  assert.equal(out.right_panes.length, 3);
  assert.equal(h.closeCalls.length, 0);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).join(), before);
});

test("无停 pane 直接派发：右侧 1 个运行中，第 2 次不触发 close、直接并排", async () => {
  const runs = [1, 2].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1]) });
  // 先只排 run1（右侧 1 个运行中）；run2 是第 2 次 dispatch
  await buildThree(h, [runs[0]]);
  const out = await h.runtime.run({ action: "layout", run: runs[1].public }, { ctx: parentCtx(runs) });
  // 无终态 pane：不 close，直接并排
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.closeCalls.length, 0);
  assert.equal(out.reclaim.kept.length, 1);
  assert.equal(out.reclaim.kept[0].reason, "state:running");
});

test("完成后保留、下一次 dispatch 回收：终态 pane 被关，新 pane 复用空位且仍三等分", async () => {
  const runs = [1, 2, 3].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 3]) });
  await buildThree(h);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).length, 4);
  // run2 在三次 layout 之后才完成：按惰性回收语义，它的 pane 在下一次 dispatch（第 4 次）才被腾位。
  writeStatus(runs[1].public, "complete");
  const fourth = makeRun(4);
  h.place(fourth);
  const out = await h.runtime.run({ action: "layout", run: fourth.public }, { ctx: parentCtx([...runs, fourth]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.closeCalls.length, 1, "只 close 终态 pane");
  assert.deepEqual(h.closeCalls[0].slice(-5), ["--session", SESSION, "--pane", runs[1].pane, "--json"]);
  assert.equal(out.reclaim.reclaimed.length, 1);
  assert.equal(out.reclaim.reclaimed[0].status, "complete");
  assert.deepEqual(out.reclaim.kept.map((k) => k.reason).sort(), ["state:running", "state:running"]);
  // 空位复用：终态 pane 腾出后新 pane 进来，右列仍上下三等分
  const tree = h.windows.get(MAIN_WINDOW).tree;
  const fractions = leafFractions(tree);
  assert.ok(Math.abs(fractions.get(MAIN) - 0.4) < 0.001);
  for (const id of [runs[0].pane, runs[2].pane, fourth.pane]) assert.ok(Math.abs(fractions.get(id) - 0.2) < 0.001, `${id}=${fractions.get(id)}`);
});

test("program=done 且终态 complete：下一次 dispatch 回收 done pane", async () => {
  // 实况证据：已完成 placed pi 的 program_status.state 是 done（schema 五值 idle/working/done/blocked/error）。
  // done 只在归属+终态都通过后才放行回收；本例 run2 已 complete 且 program=done，应被回收。
  const runs = [1, 2, 3].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 3]), doneRuns: new Set([2]) });
  await buildThree(h);
  writeStatus(runs[1].public, "complete");
  const fourth = makeRun(4);
  h.place(fourth);
  const out = await h.runtime.run({ action: "layout", run: fourth.public }, { ctx: parentCtx([...runs, fourth]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.reclaim.reclaimed.length, 1);
  assert.equal(out.reclaim.reclaimed[0].pane_id, runs[1].pane);
  assert.equal(out.reclaim.reclaimed[0].status, "complete");
});

test("program=done 但 status 非终态：不回收（done 单独不放行）", async () => {
  const runs = [1, 2].map(makeRun);
  const h = harness({ runs: [...runs, makeRun(3)], runningRuns: new Set([1]), doneRuns: new Set([2]), statuses: { [runs[1].public]: "running" } });
  await buildThree(h, runs);
  const third = makeRun(3);
  const out = await h.runtime.run({ action: "layout", run: third.public }, { ctx: parentCtx([...runs, third]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.reclaim.reclaimed.length, 0);
  assert.ok(out.reclaim.kept.some((k) => k.pane_id === runs[1].pane && k.reason === "state:running"), JSON.stringify(out.reclaim.kept));
});

test("未知归属保护：右侧混入非本会话 pane 时拒绝 layout，foreign pane 与终态 pane 都不被误关", async () => {
  const runs = [1, 2, 3].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 3]) });
  await buildThree(h);
  // run2 同样在三次 layout 之后才完成，才能验证「下一次 dispatch 时回收先于归属检查」。
  writeStatus(runs[1].public, "complete");
  // 手动 pane：无 journal、shell 程序
  h.windows.get(MAIN_WINDOW).tree = moveLeaf(h.windows.get(MAIN_WINDOW).tree, "block:01a29999-0000-7000-8000-0000000000ff", "below", runs[2].pane, 50);
  const foreign = "block:01a29999-0000-7000-8000-0000000000ff";
  const fourth = makeRun(4);
  h.place(fourth);
  const before = leavesOf(h.windows.get(MAIN_WINDOW).tree).join();
  const callsBefore = h.calls.length; // buildThree 自身的 move 不计入本次判定
  const out = await h.runtime.run({ action: "layout", run: fourth.public }, { ctx: parentCtx([...runs, fourth]) });
  assert.equal(out.ok, false);
  assert.equal(out.code, "foreign-pane");
  assert.deepEqual(out.foreign_panes, [foreign]);
  // 本会话终态 pane 已被回收（回收先于归属检查），但 foreign pane 原样保留、无 move
  assert.equal(h.closeCalls.length, 1);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).includes(foreign), true);
  assert.equal(h.calls.slice(callsBefore).some((c) => c[1] === "move"), false);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).join() !== before, true, "终态 pane 已被回收");
});

test("未知归属保护：只有 foreign pane 时零 close、零 move", async () => {
  const h = harness({});
  h.windows.get(MAIN_WINDOW).tree = moveLeaf(leaf(MAIN), "block:01a29999-0000-7000-8000-0000000000ff", "right", MAIN, 50);
  const run = makeRun(1);
  h.place(run);
  const out = await h.runtime.run({ action: "layout", run: run.public }, { ctx: parentCtx([run]) });
  assert.equal(out.ok, false);
  assert.equal(out.code, "foreign-pane");
  assert.equal(h.closeCalls.length, 0);
  assert.equal(h.calls.some((c) => c[1] === "move"), false);
});

test("幂等：终态 pane 已先被关闭（如上游 stop 已收走）时跳过回收，layout 正常完成", async () => {
  const runs = [1, 2].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1]) });
  await buildThree(h, runs);
  // run2 的 pane 已不在实况（被上游 stop 收走），但 status.json 仍是终态
  writeStatus(runs[1].public, "stopped");
  h.windows.get(MAIN_WINDOW).tree = removeLeaf(h.windows.get(MAIN_WINDOW).tree, runs[1].pane);
  const third = makeRun(3);
  h.place(third);
  const out = await h.runtime.run({ action: "layout", run: third.public }, { ctx: parentCtx([...runs, third]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.closeCalls.length, 0, "pane 已消失，不再 close");
  assert.deepEqual(leavesOf(h.windows.get(MAIN_WINDOW).tree), [MAIN, runs[0].pane, third.pane]);
});

test("close 失败只报告不重试：一次 close、pane 保留、layout 继续用剩余空位", async () => {
  const runs = [1, 2].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([2]), closeFailures: new Set([runs[0].pane]) });
  await buildThree(h, runs);
  // run1 在两次 layout 之后才失败：下一次 dispatch（第 3 次）时才触发唯一一次 close 尝试。
  writeStatus(runs[0].public, "failed");
  const third = makeRun(3);
  h.place(third);
  const out = await h.runtime.run({ action: "layout", run: third.public }, { ctx: parentCtx([...runs, third]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.closeCalls.length, 1, "close 只试一次");
  assert.equal(out.reclaim.failed.length, 1);
  assert.equal(out.reclaim.failed[0].reason, "close-failed");
  assert.match(out.reclaim.failed[0].detail, /simulated close failure/);
  assert.equal(out.reclaim.kept.length, 1);
  // 失败 pane 仍在右侧，未结束 pane 2 个 + 新 1 个 = 3 个，等分
  const tree = h.windows.get(MAIN_WINDOW).tree;
  const fractions = leafFractions(tree);
  assert.ok(Math.abs(fractions.get(MAIN) - 0.4) < 0.001);
  for (const id of [runs[0].pane, runs[1].pane, third.pane]) assert.ok(Math.abs(fractions.get(id) - 0.2) < 0.001);
});

test("program_status 不可读或运行中的终态 pane 不 close", async () => {
  const runs = [1, 2].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 2]) });
  await buildThree(h, runs);
  // run1/run2 终态（status.json complete）但程序状态仍 running → 矛盾时保留，不 close
  writeStatus(runs[0].public, "complete");
  writeStatus(runs[1].public, "complete");
  const third = makeRun(3);
  h.place(third);
  const out = await h.runtime.run({ action: "layout", run: third.public }, { ctx: parentCtx([...runs, third]) });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.closeCalls.length, 0, "运行中/矛盾状态的 pane 不 close");
  assert.deepEqual(out.reclaim.kept.map((k) => k.reason).sort(), ["program:running", "program:running"]);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).length, 4);
});

test("workflow fail-closed：容器 run 不进布局，results[] 里登记的子 run 才可布局", async () => {
  const runs = [1, 2, 3].map(makeRun);
  const container = makeRun(9);
  // 容器 run 也给它 journal 与独立 tab：证明拒绝不是因为没有 journal，而是 fail-closed 不认容器 id
  const h = harness({ runs: [...runs, container] });
  const branch = [
    {
      type: "message",
      id: "wf",
      message: {
        role: "toolResult",
        toolCallId: "wf1",
        toolName: "subagent_workflow",
        isError: false,
        content: [],
        details: { mode: "workflow", runId: container.public, asyncId: container.public, results: [{ workflowKey: "a", agent: "scout", runId: runs[0].public }] },
      },
    },
  ];
  const ctx = { sessionManager: { getSessionId: () => SESSION_KEY, getBranch: () => branch } };
  // 容器 run：journal 存在但不在父会话绑定的子 run 集合 → not-parent-run，不动任何 pane
  const refused = await h.runtime.run({ action: "layout", run: container.public }, { ctx });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "not-parent-run");
  assert.equal(h.closeCalls.length, 0);
  assert.equal(h.calls.some((c) => c[1] === "move"), false);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).join(), MAIN);
  // results[] 里登记的子 run 正常进布局
  const out = await h.runtime.run({ action: "layout", run: runs[0].public }, { ctx });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).includes(runs[0].pane), true);
  // 容器 pane 原样留在自己的 tab 里
  assert.equal(leavesOf(h.windows.get(container.window).tree).join(), container.pane);
});

test("resume 换 pane：journal 重写到新 pane 后，layout 按新 pane 移动，不找旧 pane", async () => {
  const runs = [1, 2, 3].map(makeRun);
  const h = harness({ runs, runningRuns: new Set([1, 3]) });
  await buildThree(h);
  // run2 完成后用户 resume：上游关旧 pane（从主窗消失）、开新 tab，并把 journal 重写到新 pane
  writeStatus(runs[1].public, "complete");
  const resumed = makeRun(9);
  h.place(resumed);
  const identity = {
    runId: runs[1].full,
    machineId: "local",
    target: "local",
    session: SESSION,
    workspaceId: SESSION,
    tabId: resumed.window,
    paneId: resumed.pane,
    terminalId: resumed.pane,
    agentName: `agent-${runs[1].index}`,
    nativeSessionId: resumed.window.replace(/^window:/, ""),
    cwd: "/tmp",
    runtimeDir: "/tmp/rt",
  };
  writeFileSync(join(journalDir(TMP), `${runs[1].full}.json`), JSON.stringify({ version: 1, state: "ready", updatedAt: Date.now(), identity }));
  h.windows.get(MAIN_WINDOW).tree = removeLeaf(h.windows.get(MAIN_WINDOW).tree, runs[1].pane);
  const out = await h.runtime.run({ action: "layout", run: runs[1].public }, { ctx: parentCtx(runs) });
  assert.equal(out.ok, true, JSON.stringify(out));
  const move = h.calls.filter((c) => c[1] === "move").at(-1);
  assert.equal(move[2], resumed.pane, "移动的是 journal 重写后的新 pane");
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).includes(resumed.pane), true);
  assert.equal(leavesOf(h.windows.get(MAIN_WINDOW).tree).includes(runs[1].pane), false, "旧 pane 不再出现");
});
