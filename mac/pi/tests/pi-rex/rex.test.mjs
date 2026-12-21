// rex.test.mjs — 精简后的 rex 桥接离线测试（零外部依赖，mock exec）
// 运行：node --test mac/pi/tests/pi-rex/rex.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACTIONS,
  SIDES,
  createRexRuntime,
  registerRex,
  parameters,
  checkDisplayName,
  checkRunId,
  checkRatio,
  checkSide,
  isFullId,
  journalDir,
  readJournal,
  readParentBinding,
  resolveJournalRunId,
  REX_ROUTING_LINES,
} from "../../agent/extensions/pi-rex/rex.ts";

const SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
const WINDOW = "window:01a2736d-1df1-7ab4-bc4f-7bca096dee5a";
const BLOCK = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
const CHILD_WINDOW = "window:01a2747f-f9a2-747a-906a-e96681c96389";
const CHILD_BLOCK = "block:01a2747f-f996-7f1a-b775-bcf35efd9f52";
const PUBLIC_RUN = "9ac47be3-92df-45a8-b59f-b294798b3157";
const RUN = `${PUBLIC_RUN}_2a261c1214ea9ae4`;

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "pi-rex-")));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

function writeJournal(runId, identity, agentDir = TMP) {
  mkdirSync(journalDir(agentDir), { recursive: true });
  writeFileSync(
    join(journalDir(agentDir), `${runId}.json`),
    JSON.stringify({ version: 1, state: "ready", updatedAt: Date.now(), identity }),
  );
}

function placedIdentity(over = {}) {
  return {
    runId: RUN,
    machineId: "local",
    target: "local",
    session: SESSION,
    workspaceId: SESSION,
    tabId: CHILD_WINDOW,
    paneId: CHILD_BLOCK,
    terminalId: CHILD_BLOCK,
    agentName: "pi-157_2a261c1214ea9ae4",
    nativeSessionId: "01a2747f-fa33-71ff-8c60-2a90be319fb3",
    cwd: "/Users/panyu/Documents/github/writing",
    runtimeDir: "/tmp/pi-subagents-herdr-f508349f8175-1CDyPDPp",
    ...over,
  };
}

function view({ childWindow = CHILD_WINDOW, childBlocks = [CHILD_BLOCK], mainWindow = WINDOW } = {}) {
  const windows = [
    {
      window_id: mainWindow,
      label: "🛠 精简编排",
      focused_block_id: BLOCK,
      layers: [{ layer_id: "l1", kind: "split", blocks: [{ block_id: BLOCK, label: "pi" }] }],
    },
  ];
  if (childWindow) {
    windows.push({
      window_id: childWindow,
      label: "subagent-157",
      layers: [{ layer_id: "l2", kind: "split", blocks: childBlocks.map((id) => ({ block_id: id, label: "shell" })) }],
    });
  }
  return { session_id: SESSION, label: "writ", active_window_id: mainWindow, windows };
}

const RECTIFIED = {
  session_id: SESSION,
  label: "writ",
  active_window_id: WINDOW,
  windows: [
    {
      window_id: WINDOW,
      label: "🛠 精简编排",
      layers: [
        { layer_id: "l1", kind: "split", blocks: [{ block_id: BLOCK, label: "pi" }, { block_id: CHILD_BLOCK, label: "shell" }] },
      ],
    },
  ],
};

/** 父 Pi 会话记录 mock：只放结构化的 subagent 工具结果（不是消息文本）。 */
const PARENT_SESSION = "01a2736d-291a-7365-9fd3-c53a9ce5967a";

function parentCtx({ runs = [PUBLIC_RUN], toolName = "subagent", sessionId = PARENT_SESSION, branch } = {}) {
  const entries = branch ?? [
    { type: "message", id: "e1", message: { role: "user", content: [{ type: "text", text: `请把 ${RUN} 并排` }] } },
    {
      type: "message",
      id: "e2",
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName,
        isError: false,
        content: [{ type: "text", text: `Run id: ${runs.join(", ")}` }],
        details: { mode: "single", runId: runs[0], asyncId: runs[0], results: runs.map((runId) => ({ runId })) },
      },
    },
  ];
  return {
    sessionManager: {
      getSessionId: () => sessionId,
      getBranch: () => entries,
    },
  };
}

/**
 * 带真实 launch 证据的父会话记录：assistant 结构化 toolCall（入参含 options.machine）
 * + 配对 toolCallId 的 subagent toolResult（details.runId）。用于 journal 短重试门槛：
 * `readParentBinding` 从 toolCall arguments 判 machine:local，从 toolResult details 取 run id。
 */
function launchingCtx({ run = PUBLIC_RUN, machine = "local", callId = "c1", toolName = "subagent" } = {}) {
  const arguments_ = machine === null ? { async: true } : { async: true, options: { machine } };
  return {
    sessionManager: {
      getSessionId: () => PARENT_SESSION,
      getBranch: () => [
        {
          type: "message",
          id: "a1",
          message: { role: "assistant", content: [{ type: "toolCall", id: callId, name: toolName, arguments: arguments_ }] },
        },
        {
          type: "message",
          id: "e2",
          message: {
            role: "toolResult",
            toolCallId: callId,
            toolName,
            isError: false,
            content: [],
            details: { mode: "single", runId: run, asyncId: run, results: [{ runId: run }] },
          },
        },
      ],
    },
  };
}

/** 固定 mock：按 argv 认命令，返回预设 JSON；记录每次调用供断言。 */
function harness({ env = {}, identity = placedIdentity(), before = view(), after = view(), app = "pi", state = "idle", ctx, journal = true, journalWait, agentDir = TMP } = {}) {
  const calls = [];
  if (journal) writeJournal(RUN, identity, agentDir);
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const script = args[0] ?? "";
    if (script.endsWith("rex-context.mjs")) {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          session_id: SESSION,
          window_id: WINDOW,
          block_id: BLOCK,
          session_label: "writ",
          window_label: "🛠 精简编排",
          focused_block_id: BLOCK,
          layers: before.windows.find((w) => w.window_id === WINDOW).layers,
        }),
      };
    }
    const joined = args.join(" ");
    if (joined.includes("com.superlogical.terminal.program_status")) {
      const which = args[5] ?? "";
      const blockId = JSON.parse(which).block_id;
      const isChild = blockId === CHILD_BLOCK;
      return {
        ok: true,
        stdout: JSON.stringify({
          records: [isChild ? { app, state, msg: "ready" } : { app: "pi", state: "idle", msg: null }],
        }),
      };
    }
    if (args[0] === "session" && args[1] === "inspect") {
      const wantAfter = calls.some((c) => c[1] === "move");
      return { ok: true, stdout: JSON.stringify(wantAfter ? after : before) };
    }
    if (args[0] === "window" && args[1] === "inspect") {
      return { ok: true, stdout: JSON.stringify({ label: "🛠 精简编排" }) };
    }
    if (args[0] === "window" && args[1] === "rename") {
      return { ok: true, stdout: "" };
    }
    if (args[0] === "move") {
      return { ok: true, stdout: "" };
    }
    return { ok: false, code: 1, detail: `unexpected: ${joined}`, timedOut: false };
  };
  const runtime = createRexRuntime({
    exec,
    env: { REX_BLOCK: BLOCK, ...env },
    scriptDir: "/scripts",
    agentDir,
    journalWait,
  });
  return { runtime, calls, ctx: ctx === undefined ? parentCtx() : ctx };
}

test("动作面：context/status/rename/layout 加 enable/disable 准入，派发与跟进已从活跃入口摘除", () => {
  assert.deepEqual([...ACTIONS], ["context", "status", "rename", "layout", "enable", "disable"]);
  assert.deepEqual([...SIDES], ["right", "left"]);
  const props = Object.keys(parameters.properties);
  assert.deepEqual(props.sort(), ["action", "name", "ratio", "run", "side"].sort());
  assert.equal(parameters.additionalProperties, false);
  // 旧派发字段一律不存在
  for (const removed of ["role", "task", "taskId", "attemptId", "thinking", "taskDir", "block", "text"]) {
    assert.equal(props.includes(removed), false, `${removed} 不应再出现在参数里`);
  }
});

test("校验函数：run id、比例、方向、tab 名", () => {
  assert.equal(checkRunId(` ${RUN} `), RUN);
  for (const bad of ["", "..", "../x", "a/b", "run with space", "-abc", "短"]) {
    assert.throws(() => checkRunId(bad));
  }
  assert.equal(checkRatio(undefined), 60); // 默认 60 = 主 40%（见 rex-geometry.mjs 的 CHILD_SHARE_PCT）
  assert.equal(checkRatio("30"), 30);
  for (const bad of [0, 100, 1.5, "x"]) assert.throws(() => checkRatio(bad));
  assert.equal(checkSide(undefined), "right");
  assert.equal(checkSide("left"), "left");
  assert.throws(() => checkSide("above"));
  assert.equal(checkDisplayName("  🛠  精简编排 "), "🛠 精简编排");
  assert.throws(() => checkDisplayName("x".repeat(61)));
});

test("context：只读坐标与当前窗口 pane，不回传 peer 集合", async () => {
  const { runtime } = harness();
  const out = await runtime.run({ action: "context" });
  assert.equal(out.ok, true);
  assert.equal(out.session_id, SESSION);
  assert.equal(out.block_id, BLOCK);
  assert.deepEqual(out.panes, [{ block_id: BLOCK, label: "pi" }]);
  assert.equal("registered" in out, false);
  assert.equal("peers" in out, false);
});

test("context：REX_BLOCK 缺失时拒绝且不调脚本", async () => {
  const { runtime, calls } = harness({ env: { REX_BLOCK: "" } });
  const out = await runtime.run({ action: "context" });
  assert.equal(out.ok, false);
  assert.equal(out.code, "no-rex-block");
  assert.equal(calls.length, 0);
});

test("status：只报主 pane，并指向原生 status", async () => {
  const { runtime } = harness();
  const out = await runtime.run({ action: "status" });
  assert.equal(out.ok, true);
  assert.equal(out.app, "pi");
  assert.equal(out.blocked, false);
  assert.match(out.peers_hint, /subagent/);
});

test("rename：固定 argv 改主 tab，改后复查并同步 Pi 会话名", async () => {
  const names = [];
  const calls = [];
  let renamed = false;
  const runtime = createRexRuntime({
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if ((args[0] ?? "").endsWith("rex-context.mjs")) return fakeContext();
      if (args[0] === "window" && args[1] === "inspect") {
        return { ok: true, stdout: JSON.stringify({ label: renamed ? "🛠 精简编排" : "旧名" }) };
      }
      if (args[0] === "window" && args[1] === "rename") {
        renamed = true;
        return { ok: true, stdout: "" };
      }
      return { ok: false, code: 1, detail: "unexpected", timedOut: false };
    },
    env: { REX_BLOCK: BLOCK },
    scriptDir: "/scripts",
    agentDir: TMP,
    namePiSession: (n) => names.push(n),
  });
  const out = await runtime.run({ action: "rename", name: "🛠 精简编排" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.changed, true);
  assert.deepEqual(names, ["🛠 精简编排"]);
  const rename = calls.find((c) => c[1] === "window" && c[2] === "rename");
  assert.deepEqual(rename, ["rex", "window", "rename", "-s", SESSION, WINDOW, "🛠 精简编排"]);
});

function fakeContext() {
  return {
    ok: true,
    stdout: JSON.stringify({
      ok: true,
      session_id: SESSION,
      window_id: WINDOW,
      block_id: BLOCK,
      layers: [{ layer_id: "l1", blocks: [{ block_id: BLOCK, label: "pi" }] }],
    }),
  };
}

test("rename：peer 进程不改主 tab", async () => {
  const { runtime } = harness({ env: { PI_LOOP_ROLE: "peer" } });
  const out = await runtime.run({ action: "rename", name: "x" });
  assert.equal(out.ok, false);
  assert.equal(out.code, "peer-no-rename");
});

test("layout：只按 journal 定位，固定 argv 移到主 block 右侧并按比例复查", async () => {
  const rectified = {
    session_id: SESSION,
    label: "writ",
    active_window_id: WINDOW,
    windows: [
      {
        window_id: WINDOW,
        label: "🛠 精简编排",
        layers: [
          {
            layer_id: "l1",
            kind: "split",
            blocks: [
              { block_id: BLOCK, label: "pi" },
              { block_id: CHILD_BLOCK, label: "shell" },
            ],
          },
        ],
      },
    ],
  };
  const { runtime, calls, ctx } = harness({ after: rectified });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN, side: "right", ratio: 30 }, { ctx });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.child_block, CHILD_BLOCK);
  assert.equal(out.ratio, 30);
  assert.equal(out.pane_count, 2);
  const move = calls.find((c) => c[1] === "move");
  assert.deepEqual(move, ["rex", "move", CHILD_BLOCK, "right", BLOCK, "--ratio", "30", "-s", SESSION, "--autostart=false"]);
  // 不接受调用方给 block / window / label
  assert.equal(calls.some((c) => c.includes("--label")), false);
});

test("layout：未登记的 run 拒绝，且不执行 move", async () => {
  const { runtime, calls, ctx } = harness();
  const out = await runtime.run({ action: "layout", run: "00000000-0000-0000-0000-000000000000_x" }, { ctx });
  assert.equal(out.ok, false);
  assert.equal(out.code, "unregistered-run");
  assert.equal(calls.some((c) => c[1] === "move"), false);
});

test("readParentBinding：localRuns 只收 machine:local 的结构化 toolCall", () => {
  const local = readParentBinding(launchingCtx());
  assert.equal(local.ok, true);
  assert.equal(local.runs.has(PUBLIC_RUN), true);
  assert.equal(local.localRuns.has(PUBLIC_RUN), true);

  const remote = readParentBinding(launchingCtx({ machine: "herdr-box" }));
  assert.equal(remote.ok, true);
  assert.equal(remote.runs.has(PUBLIC_RUN), true);
  assert.equal(remote.localRuns.has(PUBLIC_RUN), false);

  // 没有配对的 assistant toolCall：不算 local（fail closed）
  assert.equal(readParentBinding(parentCtx()).localRuns.size, 0);
});

test("layout：journal 立即存在时不等待、不重试", async () => {
  const sleeps = [];
  const { runtime, ctx } = harness({ after: RECTIFIED, journalWait: { sleep: async (ms) => sleeps.push(ms) } });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(sleeps, []);
});

test("layout：journal 第一次缺失后出现——有限短重试后继续双重归属检查", async () => {
  const sleeps = [];
  const dir = mkdtempSync(join(TMP, "jr1-"));
  const { runtime, calls } = harness({
    after: RECTIFIED,
    journal: false,
    agentDir: dir,
    journalWait: {
      sleep: async (ms) => {
        sleeps.push(ms);
        writeJournal(RUN, placedIdentity(), dir); // 模拟上游在等待期间把 journal 写盘
      },
    },
  });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: launchingCtx() });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.child_block, CHILD_BLOCK);
  assert.deepEqual(sleeps, [500]); // 第一次重读即命中，固定短间隔
  assert.equal(calls.filter((c) => c[1] === "move").length, 1);
});

test("layout：用完整日志名请求时同样能等到 journal 出现", async () => {
  const sleeps = [];
  const dir = mkdtempSync(join(TMP, "jr2-"));
  const { runtime } = harness({
    after: RECTIFIED,
    journal: false,
    agentDir: dir,
    journalWait: {
      sleep: async (ms) => {
        sleeps.push(ms);
        writeJournal(RUN, placedIdentity(), dir);
      },
    },
  });
  const out = await runtime.run({ action: "layout", run: RUN }, { ctx: launchingCtx() });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(sleeps, [500]);
});

test("layout：journal 始终缺失——最多 4 次、总等待约 2 秒，原样报 unregistered-run", async () => {
  const sleeps = [];
  const { runtime, calls } = harness({
    journal: false,
    agentDir: mkdtempSync(join(TMP, "jr3-")),
    journalWait: { sleep: async (ms) => sleeps.push(ms) },
  });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: launchingCtx() });
  assert.equal(out.ok, false);
  assert.equal(out.code, "unregistered-run");
  assert.deepEqual(sleeps, [500, 500, 500, 500]); // 4 次 × 500ms ≈ 2s，到点就停
  assert.equal(calls.some((c) => c[1] === "move"), false);
});

test("layout：foreign run（非本会话启动 / 非 machine:local）不重试", async () => {
  const neverSleep = async () => {
    throw new Error("foreign run 不应等待");
  };
  // run 不在父会话记录里
  const noBind = harness({ journal: false, agentDir: mkdtempSync(join(TMP, "jr4-")), journalWait: { sleep: neverSleep } });
  const r1 = await noBind.runtime.run(
    { action: "layout", run: PUBLIC_RUN },
    { ctx: parentCtx({ runs: ["0bb0558e-dd08-4749-b3bf-49793fceaf86"] }) },
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "unregistered-run");

  // run 在父会话记录里，但不是 machine:local 启动
  const notLocal = harness({ journal: false, agentDir: mkdtempSync(join(TMP, "jr5-")), journalWait: { sleep: neverSleep } });
  const r2 = await notLocal.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: launchingCtx({ machine: "herdr-box" }) });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, "unregistered-run");

  // 父绑定不可核验（无 ctx）：不重试
  const unbound = harness({ journal: false, agentDir: mkdtempSync(join(TMP, "jr6-")), journalWait: { sleep: neverSleep } });
  const r3 = await unbound.runtime.run({ action: "layout", run: PUBLIC_RUN });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, "unregistered-run");
});

test("layout：ownership-mismatch 仍拒绝（journal 已存在、父绑定 local 也一样）", async () => {
  const sleeps = [];
  const { runtime, calls } = harness({
    before: view({ childWindow: "window:01a2ffff-0000-7000-8000-000000000003" }),
    journalWait: { sleep: async (ms) => sleeps.push(ms) },
  });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: launchingCtx() });
  assert.equal(out.ok, false);
  assert.equal(out.code, "ownership-mismatch");
  assert.deepEqual(sleeps, []); // journal 已在，不进入等待路径
  assert.equal(calls.some((c) => c[1] === "move"), false);
});

test("layout：符号链接、坏 JSON、非 ready 的日志一律拒绝", async () => {
  const agentDir = mkdtempSync(join(TMP, "j-"));
  mkdirSync(journalDir(agentDir), { recursive: true });
  writeFileSync(join(journalDir(agentDir), "run-bad.json"), "{oops");
  writeFileSync(
    join(journalDir(agentDir), "run-state.json"),
    JSON.stringify({ version: 1, state: "launching", identity: placedIdentity({ runId: "run-state" }) }),
  );
  const bad = readJournal("run-bad", agentDir);
  assert.equal(bad.ok, false);
  assert.equal(bad.result.code, "journal-invalid");
  const state = readJournal("run-state", agentDir);
  assert.equal(state.ok, false);
  assert.equal(state.result.code, "journal-invalid");
  const missing = readJournal("run-missing", agentDir);
  assert.equal(missing.ok, false);
  assert.equal(missing.result.code, "unregistered-run");
});

test("layout：跨 Rex session、同 block、同窗口都拒绝", async () => {
  for (const [identity, code] of [
    [placedIdentity({ runId: RUN, session: "session:01a1ffff-0000-7000-8000-000000000001" }), "foreign-session"],
    [placedIdentity({ runId: RUN, paneId: BLOCK, terminalId: BLOCK }), "same-block"],
    [placedIdentity({ runId: RUN, tabId: WINDOW }), "same-window"],
    [placedIdentity({ runId: RUN, machineId: "workmac" }), "foreign-machine"],
  ]) {
    const { runtime, calls, ctx } = harness({ identity });
    const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
    assert.equal(out.ok, false, code);
    assert.equal(out.code, code);
    assert.equal(calls.some((c) => c[1] === "move"), false);
  }
});

test("layout：block 已退出/不在实况、tab 多 pane、子 pane 不是 Pi 都拒绝", async () => {
  const gone = harness({ before: view({ childBlocks: [], childWindow: null }) });
  const r1 = await gone.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: gone.ctx });
  assert.equal(r1.code, "block-gone");

  const multi = harness({ before: view({ childBlocks: [CHILD_BLOCK, "block:01a2ffff-0000-7000-8000-000000000002"] }) });
  const r2 = await multi.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: multi.ctx });
  assert.equal(r2.code, "multi-pane-tab");

  const notPi = harness({ app: "shell" });
  const r3 = await notPi.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: notPi.ctx });
  assert.equal(r3.code, "not-a-pi-pane");

  const exited = harness({ state: "exited" });
  const r4 = await exited.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: exited.ctx });
  assert.equal(r4.code, "child-exited");

  for (const h of [gone, multi, notPi, exited]) {
    assert.equal(h.calls.some((c) => c[1] === "move"), false);
  }
});

test("layout：实况窗口与日志不一致时按归属不符拒绝", async () => {
  const { runtime, calls, ctx } = harness({ before: view({ childWindow: "window:01a2ffff-0000-7000-8000-000000000003" }) });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
  assert.equal(out.code, "ownership-mismatch");
  assert.equal(calls.some((c) => c[1] === "move"), false);
});

test("layout：move 失败只回报事实、保持原生 tab，不重试", async () => {
  const calls = [];
  const rt = createRexRuntime({
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if ((args[0] ?? "").endsWith("rex-context.mjs")) return fakeContext();
      if (args.join(" ").includes("program_status")) {
        return { ok: true, stdout: JSON.stringify({ records: [{ app: "pi", state: "idle" }] }) };
      }
      if (args[0] === "session" && args[1] === "inspect") return { ok: true, stdout: JSON.stringify(view()) };
      if (args[0] === "move") return { ok: false, code: 1, detail: "blocks are not visible", timedOut: false };
      return { ok: false, code: 1, detail: "unexpected", timedOut: false };
    },
    env: { REX_BLOCK: BLOCK },
    scriptDir: "/scripts",
    agentDir: TMP,
  });
  const out = await rt.run({ action: "layout", run: PUBLIC_RUN }, { ctx: parentCtx() });
  assert.equal(out.ok, false);
  assert.equal(out.code, "layout-failed");
  assert.equal(out.retryable, false);
  assert.match(out.instruction, /保持原样/);
  assert.equal(calls.filter((c) => c[1] === "move").length, 1);
});

test("layout：move 后两 block 不同窗时如实报未确认", async () => {
  const { runtime, ctx } = harness({ after: view() });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
  assert.equal(out.ok, false);
  assert.equal(out.code, "layout-unverified");
});

test("layout：双环境冲突与 peer 角色都拒绝", async () => {
  const conflict = createRexRuntime({
    exec: async () => ({ ok: false, code: 1, detail: "unused", timedOut: false }),
    env: { REX_BLOCK: BLOCK },
    agentDir: TMP,
    conflict: () => true,
  });
  const out = await conflict.run({ action: "layout", run: RUN }, { ctx: parentCtx() });
  assert.equal(out.code, "environment-conflict");

  const { runtime } = harness({ env: { PI_LOOP_ROLE: "peer" } });
  const peer = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: parentCtx() });
  assert.equal(peer.code, "peer-no-layout");
});

test("layout：完整日志名与父 runId 两种写法都精确解析", async () => {
  const byPublic = harness({ after: RECTIFIED });
  const a = await byPublic.runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: byPublic.ctx });
  assert.equal(a.ok, true, JSON.stringify(a));

  const byFull = harness({ after: RECTIFIED });
  const b = await byFull.runtime.run({ action: "layout", run: RUN }, { ctx: byFull.ctx });
  assert.equal(b.ok, true, JSON.stringify(b));
});

test("layout：同一父 runId 对应多份日志时拒绝，不猜", async () => {
  // 独立目录，避免污染其它用例的日志集合
  const dir = mkdtempSync(join(TMP, "amb-"));
  writeJournal(RUN, placedIdentity(), dir);
  writeJournal(`${PUBLIC_RUN}_deadbeefdeadbeef`, placedIdentity({ runId: `${PUBLIC_RUN}_deadbeefdeadbeef` }), dir);
  const calls = [];
  const runtime = createRexRuntime({
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if ((args[0] ?? "").endsWith("rex-context.mjs")) return fakeContext();
      return { ok: false, code: 1, detail: "unexpected", timedOut: false };
    },
    env: { REX_BLOCK: BLOCK },
    scriptDir: "/scripts",
    agentDir: dir,
  });
  const ctx = parentCtx();
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
  assert.equal(out.ok, false);
  assert.equal(out.code, "ambiguous-run");
  assert.equal(out.candidates.length, 2);
  assert.equal(calls.some((c) => c[1] === "move"), false);
});

test("layout：读不到父会话记录时 fail closed", async () => {
  // 没有 ctx：直接调用，不套 harness 的默认父会话
  const bare = harness();
  const noCtx = await bare.runtime.run({ action: "layout", run: PUBLIC_RUN });
  assert.equal(noCtx.ok, false);
  assert.equal(noCtx.code, "parent-unbound");
  assert.equal(bare.calls.some((c) => c[1] === "move"), false);

  for (const ctx of [{}, { sessionManager: {} }, { sessionManager: { getSessionId: () => "", getBranch: () => [] } }]) {
    const { runtime, calls } = harness();
    const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
    assert.equal(out.ok, false, JSON.stringify(ctx));
    assert.equal(out.code, "parent-unbound");
    assert.equal(calls.some((c) => c[1] === "move"), false);
  }
});

test("layout：同 Rex 不同父会话 / 旧会话 / 伪造消息都拒绝", async () => {
  const otherRun = "0bb0558e-dd08-4749-b3bf-49793fceaf86_44a12022baa865eb";
  const forgedBranch = [
    // 用户与助手文本里出现 run id：不得当作证据
    { type: "message", id: "u", message: { role: "user", content: [{ type: "text", text: `把 ${PUBLIC_RUN} 并排` }] } },
    { type: "message", id: "a", message: { role: "assistant", content: [{ type: "text", text: `runId: ${PUBLIC_RUN}` }] } },
    { type: "custom_message", id: "c", customType: "x", content: PUBLIC_RUN, display: false },
    // 结构化结果但工具不是 subagent
    {
      type: "message",
      id: "b",
      message: { role: "toolResult", toolCallId: "t", toolName: "bash", isError: false, content: [], details: { runId: PUBLIC_RUN } },
    },
    // 结构化结果但 run id 不同（同 Rex session 的另一个父会话）
    {
      type: "message",
      id: "d",
      message: { role: "toolResult", toolCallId: "t2", toolName: "subagent", isError: false, content: [], details: { runId: otherRun, asyncId: otherRun } },
    },
  ];
  const { runtime, calls } = harness();
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx: parentCtx({ branch: forgedBranch }) });
  assert.equal(out.ok, false);
  assert.equal(out.code, "not-parent-run");
  assert.equal(out.parent_session, PARENT_SESSION);
  assert.equal(calls.some((c) => c[1] === "move"), false);
  assert.equal(runtime.run.length >= 0, true);
});

test("layout：workflow 子代理的结构化结果也能精确绑定", async () => {
  const { runtime } = harness({ after: RECTIFIED });
  const ctx = parentCtx({ toolName: "subagent_launch" });
  const out = await runtime.run({ action: "layout", run: PUBLIC_RUN }, { ctx });
  assert.equal(out.ok, true, JSON.stringify(out));
});

test("readParentBinding：只认结构化 toolResult，不读消息正文", () => {
  const ok = readParentBinding(parentCtx());
  assert.equal(ok.ok, true);
  assert.equal(ok.sessionId, PARENT_SESSION);
  assert.equal(ok.runs.has(PUBLIC_RUN), true);
  assert.equal(ok.runs.has(RUN), false);

  const forged = readParentBinding(
    parentCtx({
      branch: [{ type: "message", id: "a", message: { role: "assistant", content: [{ type: "text", text: PUBLIC_RUN }] } }],
    }),
  );
  assert.equal(forged.ok, true);
  assert.equal(forged.runs.size, 0);
});

test("registerRex：只注册一个工具，不再挂收尾提醒 handler", () => {  const tools = [];
  const events = [];
  registerRex({
    registerTool: (t) => tools.push(t),
    on: (name) => events.push(name),
    setSessionName: () => {},
  });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "rex_loop");
  // 工具描述区只留边界行：选路、同屏准入、命名与 layout 细节由 rex-routing 行负责，不重复注入。
  const guidelines = tools[0].promptGuidelines ?? [];
  assert.ok(guidelines.length <= 2, `guidelines=${guidelines.length}`);
  assert.ok(guidelines.join("").length <= 400, String(guidelines.join("").length));
  assert.match(guidelines.join("\n"), /Fixed actions only/);
  assert.match(guidelines.join("\n"), /Never dispatch/);
  assert.match(guidelines.join("\n"), /PI_LOOP_ROLE=peer/);
  assert.doesNotMatch(guidelines.join("\n"), /machine: 'local'|interrupt pauses|auto-name|🐙sub/);
  assert.deepEqual(events, []);
});

test("选路规则：默认后台、同屏准入 enable、原生 machine local、interrupt/stop 区分、layout 边界", () => {
  const text = REX_ROUTING_LINES.join("\n");
  assert.match(text, /machine: 'local'/);
  assert.match(text, /enable/);
  assert.match(text, /interrupt/);
  assert.match(text, /stop/);
  assert.match(text, /run id/);
  // 压缩后：不超过 5 行、每行 ≤ 240 字符，且不再重复长篇派发说明。
  assert.equal(REX_ROUTING_LINES.length <= 5, true);
  assert.equal(REX_ROUTING_LINES.every((l) => l.length <= 200), true);
  // 子任务命名由扩展自动完成，规则行只给约束，不给操作步骤。
  assert.match(text, /🐙sub/);
});

test("isFullId：只接受完整 ID", () => {
  assert.equal(isFullId("session", SESSION), true);
  assert.equal(isFullId("window", WINDOW), true);
  assert.equal(isFullId("block", BLOCK), true);
  assert.equal(isFullId("block", "01a2736d"), false);
  assert.equal(isFullId("block", "pane:1"), false);
});
