// child-label.test.mjs — 原生 placed 子任务自动命名（离线 fixture，零外部依赖）
// 运行：node --test mac/pi/tests/pi-orchestrator-rex/child-label.test.mjs
//
// fixture 结构对齐真实数据：`rex session inspect --json` 的 windows[].layers[].blocks[]，
// 未改名的 terminal.shell block 标签是 `shell`、带 `flavor`；tab 标签是上游的
// `subagent-<run 尾 8 位>`。覆盖：名字优先级、不泄露 task 原文、只对 machine:"local" 生效、
// 多任务、手改 tab / 手改 pane / 两侧手改、未知 pane 标签、layout 先并进共享主 tab、
// 被移到其它 tab、错绑、peer/双环境、journal 未就绪的有界等待、改名失败与复查不一致、
// 以及“改名途中被 move 进主 tab”的竞态。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SUB_PREFIX,
  childDisplayName,
  cleanBase,
  collectRunIds,
  createChildLabeler,
  isDefaultTabLabel,
  isLocalPlacement,
  isNativeBlockLabel,
  isTargetLabel,
} from "../../agent/extensions/pi-orchestrator-rex/child-label.ts";

const SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
const OTHER_SESSION = "session:01a2ffff-0000-7000-8000-000000000000";
const MAIN_WIN = "window:01a2736d-1df1-7ab4-bc4f-7bca096dee5a";
const MAIN_BLOCK = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
const RUN = "0bb0558e-aaaa-4bbb-8ccc-dddddddddddd_44a12022baa865eb";
const CHILD_WIN = "window:01a2747f-f9a2-747a-906a-e96681c96389";
const CHILD_BLOCK = "block:01a2747f-f996-7f1a-b775-bcf35efd9f52";
const FLAVOR = "com.superlogical.terminal.shell";
const NAME = `${SUB_PREFIX} 巡检`;

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const FULL = { session: new RegExp(`^session:${UUID}$`), window: new RegExp(`^window:${UUID}$`), block: new RegExp(`^block:${UUID}$`) };
const isFullId = (kind, value) => typeof value === "string" && FULL[kind].test(value);

const defaultLabel = (runId) => `subagent-${runId.slice(-8)}`;
const block = (blockId, label = "shell", flavor = FLAVOR) => ({ block_id: blockId, label, flavor });
const window = (windowId, label, blocks) => ({ window_id: windowId, label, layers: [{ layer_id: "layer:1", kind: "tiled", blocks }] });

function journalFor(runId, overrides = {}) {
  return {
    version: 1,
    state: "ready",
    identity: {
      runId,
      machineId: "local",
      target: "local",
      session: SESSION,
      workspaceId: SESSION,
      tabId: CHILD_WIN,
      paneId: CHILD_BLOCK,
      terminalId: CHILD_BLOCK,
      agentName: `pi-${runId.slice(-20)}`,
      nativeSessionId: "01a2747f-fa33-71ff-8c60-2a90be319fb3",
      cwd: "/tmp/task",
      runtimeDir: "/tmp/pi-subagents-run",
      ...overrides,
    },
  };
}

/**
 * 内存版 Rex：`rex session inspect` 的实况 + 固定 argv 记录。
 * `onRead(n)` 在第 n 次实况读取前调用，用来构造竞态（例如读到前把 pane 并进主 tab）。
 */
function harness({ run = RUN, journal = journalFor(RUN), env = {}, onRead = null, execOverride = null } = {}) {
  const calls = [];
  const mainWindow = window(MAIN_WIN, "main", [block(MAIN_BLOCK, "shell")]);
  const childWindow = window(CHILD_WIN, defaultLabel(run), [block(CHILD_BLOCK)]);
  const windows = [mainWindow, childWindow];
  let reads = 0;

  const findPane = (id) => {
    for (const w of windows) for (const layer of w.layers) for (const b of layer.blocks) if (b.block_id === id) return { w, b };
    return null;
  };
  const findWindow = (id) => windows.find((w) => w.window_id === id);

  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (execOverride) {
      const forced = execOverride(cmd, args);
      if (forced) return forced;
    }
    const [group, verb] = args;
    if (group === "window" && verb === "rename") {
      // rex window rename -s <session> <window> <name>
      if (args[2] !== "-s" || args[3] !== SESSION) return { ok: false, code: 1, detail: "unexpected argv", timedOut: false };
      const w = findWindow(args[4]);
      if (!w) return { ok: false, code: 3, detail: "window not found", timedOut: false };
      w.label = args[5];
      return { ok: true, stdout: "" };
    }
    if (group === "block" && verb === "rename") {
      // rex block rename <block> <name> -s <session>
      if (args[4] !== "-s" || args[5] !== SESSION) return { ok: false, code: 1, detail: "unexpected argv", timedOut: false };
      const hit = findPane(args[2]);
      if (!hit) return { ok: false, code: 3, detail: "block not found", timedOut: false };
      hit.b.label = args[3];
      return { ok: true, stdout: "" };
    }
    return { ok: false, code: 1, detail: `unexpected ${group} ${verb}`, timedOut: false };
  };

  const deps = {
    exec,
    env,
    isFullId,
    identity: async () => ({ ok: true, value: { session_id: SESSION, window_id: MAIN_WIN, block_id: MAIN_BLOCK } }),
    sessionView: async (sessionId) => {
      reads += 1;
      if (onRead) onRead(reads, { windows, findPane, findWindow });
      if (sessionId !== SESSION) return { ok: false, detail: "session mismatch", code: "identity-mismatch" };
      return { ok: true, view: { session_id: SESSION, windows } };
    },
    resolveRun: (runId) => (journal && runId === run ? { ok: true, runId } : { ok: false, result: { ok: false, code: "unregistered-run", retryable: false } }),
    readJournal: (runId) => (journal && runId === run ? { ok: true, identity: journal.identity } : { ok: false, result: { ok: false, code: "unregistered-run", retryable: false } }),
    tickMs: 1,
    after: async () => {},
  };
  return { deps, calls, windows, reads: () => reads, findPane, findWindow, setJournal: (v) => (journal = v) };
}

// —— 纯函数 ——

test("名字：label 优先，其次 agent + run 尾 4 位，再次 run 尾 4 位", () => {
  const tail = RUN.replace(/[^A-Za-z0-9]/gu, "").slice(-4);
  assert.deepEqual(childDisplayName({ label: "岗位入库" }, RUN), { name: `${SUB_PREFIX} 岗位入库`, source: "label" });
  assert.deepEqual(childDisplayName({ agent: "worker" }, RUN), { name: `${SUB_PREFIX} worker ${tail}`, source: "agent" });
  assert.deepEqual(childDisplayName({}, RUN), { name: `${SUB_PREFIX} ${tail}`, source: "run" });
  assert.equal(childDisplayName({ label: "  \u0000 ", agent: "scout" }, RUN).source, "agent");
});

test("名字：不含 task 原文，单行且有上限", () => {
  const task = "把 /Users/someone/secret 里的凭据导出到 public";
  const { name } = childDisplayName({ label: "巡检", agent: "worker", task }, RUN);
  assert.equal(name.includes("secret"), false);
  assert.equal(name.includes("凭据"), false);
  const long = childDisplayName({ label: "很".repeat(100) }, RUN).name;
  assert.equal([...long].length <= SUB_PREFIX.length + 1 + 24, true);
  assert.equal(/[\u0000-\u001f]/.test(long), false);
});

test("cleanBase：压空白、去控制字符、按码点截断", () => {
  assert.equal(cleanBase("  a \t\n b  "), "a b");
  assert.equal(cleanBase("🐙🐙🐙", 2), "🐙🐙");
  assert.equal(cleanBase(""), "");
});

test("只对本机原生放置规划命名", () => {
  assert.equal(isLocalPlacement({ async: true, options: { machine: "local" } }), true);
  assert.equal(isLocalPlacement({ machine: "local" }), true);
  assert.equal(isLocalPlacement({ async: true }), false);
  assert.equal(isLocalPlacement({ options: { machine: "herdr-box" } }), false);
  assert.equal(isLocalPlacement(undefined), false);
});

test("collectRunIds：只认结构化 runId / asyncId 与 results[]", () => {
  assert.deepEqual([...collectRunIds({ runId: "r1", asyncId: "r2", results: [{ runId: "r3" }], text: "runId: r9" })], ["r1", "r2", "r3"]);
  assert.deepEqual([...collectRunIds({ content: [{ type: "text", text: "runId: r9" }] })], []);
});

test("默认标签识别：上游默认 tab 名允许接管，人工名放过", () => {
  assert.equal(isDefaultTabLabel(defaultLabel(RUN), RUN), true);
  assert.equal(isDefaultTabLabel("subagent-1a2b3c4d", RUN), true);
  assert.equal(isDefaultTabLabel("我的任务", RUN), false);
  assert.equal(isDefaultTabLabel(`${SUB_PREFIX} 巡检`, "subagent-1a2b3c4d"), false);
  assert.equal(isTargetLabel(NAME, NAME), true);
});

test("原生 pane 初始标签：只认 shell / flavor 尾段 / 上游 tab 同名", () => {
  assert.equal(isNativeBlockLabel("shell", FLAVOR, RUN), true);
  assert.equal(isNativeBlockLabel("zsh", "com.superlogical.terminal.zsh", RUN), true);
  assert.equal(isNativeBlockLabel(defaultLabel(RUN), FLAVOR, RUN), true);
  // 人工改名 / 未知默认值（例如以后上游改成命令名）一律不认
  assert.equal(isNativeBlockLabel(`${SUB_PREFIX}｜支撑材料`, FLAVOR, RUN), false);
  assert.equal(isNativeBlockLabel("env", FLAVOR, RUN), false);
  assert.equal(isNativeBlockLabel(null, FLAVOR, RUN), false);
  assert.equal(isNativeBlockLabel("  ", FLAVOR, RUN), false);
});

test("schedule：只对 subagent/subagent_launch + machine local 生效", () => {
  const h = harness();
  const labeler = createChildLabeler(h.deps);
  assert.deepEqual(labeler.schedule("bash", { options: { machine: "local" } }, { runId: RUN }), []);
  assert.deepEqual(labeler.schedule("subagent", { options: { machine: "local" } }, {}), []);
  assert.deepEqual(labeler.schedule("subagent", { async: true }, { runId: RUN }), []);
  const plans = labeler.schedule("subagent", { async: true, label: "巡检", options: { machine: "local" } }, { runId: RUN, asyncId: RUN });
  assert.deepEqual(plans, [{ runId: RUN, name: NAME, source: "label" }]);
  labeler.schedule("subagent", { async: true, label: "巡检", options: { machine: "local" } }, { runId: RUN });
  assert.equal(labeler.pending(), 1);
  labeler.stop();
});

// —— 正常路径 ——

test("label：tab 与 pane 都是原生初始值 → 两侧一起改名，固定 argv，改后复查", async () => {
  const h = harness();
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.ok, true);
  assert.equal(out.code, "ok");
  assert.deepEqual(out.renamed, { tab: true, pane: true });
  assert.deepEqual(h.calls, [
    ["rex", "window", "rename", "-s", SESSION, CHILD_WIN, NAME],
    ["rex", "block", "rename", CHILD_BLOCK, NAME, "-s", SESSION],
  ]);
  assert.equal(h.findWindow(CHILD_WIN).label, NAME);
  assert.equal(h.findPane(CHILD_BLOCK).b.label, NAME);
  assert.equal(h.findWindow(MAIN_WIN).label, "main");
  assert.equal(h.calls.some((argv) => argv.includes(MAIN_WIN) || argv.includes(MAIN_BLOCK)), false);
});

test("label：已是我们命名的名字时不重复改名", async () => {
  const h = harness();
  h.findWindow(CHILD_WIN).label = NAME;
  h.findPane(CHILD_BLOCK).b.label = NAME;
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "already-named");
  assert.deepEqual(out.renamed, { tab: false, pane: false });
  assert.deepEqual(h.calls, []);
});

// —— 人工改名：两侧独立保护 ——

test("label：人工改了 tab → 保留 tab，只命名子 pane", async () => {
  const h = harness();
  h.findWindow(CHILD_WIN).label = "用户自己起的名字";
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.ok, true);
  assert.deepEqual(out.renamed, { tab: false, pane: true });
  assert.deepEqual(out.preserved, ["tab"]);
  assert.equal(out.skip.tab, "manual");
  assert.deepEqual(h.calls, [["rex", "block", "rename", CHILD_BLOCK, NAME, "-s", SESSION]]);
  assert.equal(h.findWindow(CHILD_WIN).label, "用户自己起的名字");
  assert.equal(h.findPane(CHILD_BLOCK).b.label, NAME);
});

test("label：人工改了 pane → 保留 pane，只命名 tab", async () => {
  const h = harness();
  h.findPane(CHILD_BLOCK).b.label = `${SUB_PREFIX}｜支撑材料`;
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.ok, true);
  assert.deepEqual(out.renamed, { tab: true, pane: false });
  assert.deepEqual(out.preserved, ["pane"]);
  assert.equal(out.skip.pane, "manual");
  assert.deepEqual(h.calls, [["rex", "window", "rename", "-s", SESSION, CHILD_WIN, NAME]]);
  assert.equal(h.findPane(CHILD_BLOCK).b.label, `${SUB_PREFIX}｜支撑材料`);
});

test("label：两侧都被手改 → manual-rename，一个命令都不发", async () => {
  const h = harness();
  h.findWindow(CHILD_WIN).label = "用户的 tab";
  h.findPane(CHILD_BLOCK).b.label = "用户的 pane";
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.ok, false);
  assert.equal(out.code, "manual-rename");
  assert.deepEqual(out.preserved.sort(), ["pane", "tab"]);
  assert.deepEqual(h.calls, []);
});

test("label：pane 是未知标签（不是原生初始值）→ 不覆盖，tab 仍可命名", async () => {
  const h = harness();
  h.findPane(CHILD_BLOCK).b.label = "env"; // 例如上游将来改了默认 block 命名
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "ok");
  assert.deepEqual(out.renamed, { tab: true, pane: false });
  assert.equal(h.findPane(CHILD_BLOCK).b.label, "env");
  assert.deepEqual(h.calls.map((argv) => argv[1] + " " + argv[2]), ["window rename"]);
});

// —— layout 先发生的场景 ——

test("label：子块已先被 layout 并进共享主 tab → 只命名子 pane，绝不给主 tab 改名", async () => {
  const h = harness({
    onRead: (n) => {
      if (n !== 1) return;
      // 模拟 layout 先跑：子块进入主 tab，原来的子 tab 关闭
      const hit = h.findPane(CHILD_BLOCK);
      const child = h.findWindow(CHILD_WIN);
      child.layers[0].blocks = [];
      h.findWindow(MAIN_WIN).layers[0].blocks.push(hit.b);
      h.windows.splice(h.windows.indexOf(child), 1);
    },
  });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.ok, true);
  assert.deepEqual(out.renamed, { tab: false, pane: true });
  assert.equal(out.skip.tab, "shared-main-tab");
  assert.deepEqual(out.preserved, ["tab"]);
  assert.equal(out.tab_id, MAIN_WIN);
  assert.deepEqual(h.calls, [["rex", "block", "rename", CHILD_BLOCK, NAME, "-s", SESSION]]);
  assert.equal(h.findWindow(MAIN_WIN).label, "main");
  assert.equal(h.findPane(CHILD_BLOCK).b.label, NAME);
});

test("label：子块被移到其它 tab → 只命名子 pane，不给陌生 tab 改名", async () => {
  const otherWin = "window:01a2aaaa-0000-7000-8000-000000000001";
  const h = harness({
    onRead: (n) => {
      if (n !== 1) return;
      const hit = h.findPane(CHILD_BLOCK);
      const child = h.findWindow(CHILD_WIN);
      child.layers[0].blocks = [];
      h.windows.splice(h.windows.indexOf(child), 1);
      h.windows.push(window(otherWin, "另一个 tab", [hit.b]));
    },
  });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "ok");
  assert.deepEqual(out.renamed, { tab: false, pane: true });
  assert.equal(out.skip.tab, "moved-tab");
  assert.deepEqual(h.calls, [["rex", "block", "rename", CHILD_BLOCK, NAME, "-s", SESSION]]);
  assert.equal(h.findWindow(otherWin).label, "另一个 tab");
});

// —— 错绑与越界 ——

test("label：错绑与越界都拒绝且不改名", async () => {
  const cases = [
    [{ session: OTHER_SESSION }, "foreign-session"],
    [{ paneId: MAIN_BLOCK }, "same-block"],
    [{ machineId: "herdr-box" }, "foreign-machine"],
    [{ target: "remote" }, "foreign-machine"],
  ];
  for (const [overrides, code] of cases) {
    const h = harness({ journal: journalFor(RUN, overrides) });
    const out = await createChildLabeler(h.deps).label(RUN, NAME);
    assert.equal(out.code, code, `${code} 期望 ${JSON.stringify(overrides)}`);
    assert.deepEqual(h.calls, []);
  }
});

test("label：peer 角色与双环境冲突不动", async () => {
  const peer = harness({ env: { PI_LOOP_ROLE: "peer" } });
  assert.equal((await createChildLabeler(peer.deps).label(RUN, NAME)).code, "peer-no-label");
  assert.deepEqual(peer.calls, []);

  const conflicted = harness();
  const out = await createChildLabeler({ ...conflicted.deps, conflict: () => true }).label(RUN, NAME);
  assert.equal(out.code, "environment-conflict");
  assert.deepEqual(conflicted.calls, []);
});

test("label：未登记的 run 不改名；pane 已消失时拒绝", async () => {
  const missing = harness();
  const out = await createChildLabeler(missing.deps).label("ffffffff-0000-4000-8000-000000000000", NAME);
  assert.equal(out.code, "unregistered-run");
  assert.deepEqual(missing.calls, []);

  const gone = harness({
    onRead: (n) => {
      if (n === 1) gone.findWindow(CHILD_WIN).layers[0].blocks = [];
    },
  });
  const goneOut = await createChildLabeler(gone.deps).label(RUN, NAME);
  assert.equal(goneOut.code, "block-gone");
  assert.deepEqual(gone.calls, []);
});

// —— 失败与竞态 ——

test("label：tab 改名失败只回报事实，不重试，也不动 pane", async () => {
  const h = harness({ execOverride: (cmd, args) => (args[1] === "rename" && args[0] === "window" ? { ok: false, code: 3, detail: "block not found", timedOut: false } : null) });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "rename-failed");
  assert.equal(out.side, "tab");
  assert.equal(out.retryable, false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.findPane(CHILD_BLOCK).b.label, "shell");
});

test("label：pane 改名失败时如实报，且不修补已改的 tab", async () => {
  const h = harness({ execOverride: (cmd, args) => (args[1] === "rename" && args[0] === "block" ? { ok: false, code: 3, detail: "block not found", timedOut: false } : null) });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "rename-failed");
  assert.equal(out.side, "pane");
  assert.equal(h.calls.length, 2);
  assert.equal(h.findWindow(CHILD_WIN).label, NAME);
  assert.equal(h.findPane(CHILD_BLOCK).b.label, "shell");
});

test("label：改名未生效时按 label-unverified 报，不再重试", async () => {
  const h = harness({
    onRead: (n) => {
      // 第二次读取（复查）前把 pane 标签复原，模拟被上游覆盖
      if (n === 2) h.findPane(CHILD_BLOCK).b.label = "shell";
    },
  });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  assert.equal(out.code, "label-unverified");
  assert.equal(h.calls.length, 2);
});

test("label：改名途中子块被 move 进主 tab → 报 label-unverified，主 tab 标签不变", async () => {
  const h = harness({
    onRead: (n) => {
      if (n !== 2) return; // 复查前发生 move
      const hit = h.findPane(CHILD_BLOCK);
      const child = h.findWindow(CHILD_WIN);
      child.layers[0].blocks = [];
      h.windows.splice(h.windows.indexOf(child), 1);
      h.findWindow(MAIN_WIN).layers[0].blocks.push(hit.b);
    },
  });
  const out = await createChildLabeler(h.deps).label(RUN, NAME);
  // tab 已按放行前的事实改名（子 tab 当时仍是默认名），但复查时窗口已不是它 → 不确认
  assert.equal(out.code, "label-unverified");
  assert.equal(out.retryable, false);
  assert.equal(h.findWindow(MAIN_WIN).label, "main");
  assert.equal(h.findPane(CHILD_BLOCK).b.label, NAME);
  assert.equal(h.calls.some((argv) => argv.includes(MAIN_WIN)), false);
});

// —— 调度与多任务 ——

test("有界等待：journal 后到也能命名，超时放弃不再重试", async () => {
  let clock = 0;
  const late = harness();
  let tries = 0;
  const deps = { ...late.deps, now: () => clock, after: async (ms) => { tries += 1; clock += ms; } };
  const labeler = createChildLabeler({ ...deps, deadlineMs: 100, tickMs: 10 });
  late.setJournal(null);
  labeler.schedule("subagent", { async: true, label: "巡检", options: { machine: "local" } }, { runId: RUN });
  late.setJournal(journalFor(RUN));
  await labeler.drain();
  const outcomes = labeler.outcomes();
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].ok, true);
  assert.equal(late.findWindow(CHILD_WIN).label, NAME);

  const expired = createChildLabeler({ ...deps, deadlineMs: 30, tickMs: 10 });
  const gone = harness();
  gone.setJournal(null);
  const expiredDeps = { ...gone.deps, now: () => clock, after: async (ms) => { clock += ms; } };
  const expiredLabeler = createChildLabeler({ ...expiredDeps, deadlineMs: 30, tickMs: 10 });
  expiredLabeler.schedule("subagent", { async: true, label: "巡检", options: { machine: "local" } }, { runId: RUN });
  await expiredLabeler.drain();
  assert.equal(expiredLabeler.outcomes()[0].code, "unregistered-run");
  assert.deepEqual(gone.calls, []);
  void expired;
});

test("多任务：两个 run 各自命名，互不覆盖主 tab", async () => {
  const run2 = "1bb0558e-bbbb-4bbb-8ccc-eeeeeeeeeeee_55a12022aabbaacc";
  const win2 = "window:01a27480-1111-7222-8333-944455566677";
  const block2 = "block:01a27480-1111-7222-8333-944455566677";
  const journals = new Map([
    [RUN, journalFor(RUN)],
    [run2, journalFor(run2, { tabId: win2, paneId: block2 })],
  ]);
  const h = harness();
  h.windows.push(window(win2, defaultLabel(run2), [block(block2)]));
  const deps = {
    ...h.deps,
    resolveRun: (runId) => (journals.has(runId) ? { ok: true, runId } : { ok: false, result: { ok: false, code: "unregistered-run" } }),
    readJournal: (runId) => (journals.has(runId) ? { ok: true, identity: journals.get(runId).identity } : { ok: false, result: { ok: false, code: "unregistered-run" } }),
  };
  const labeler = createChildLabeler(deps);
  labeler.schedule("subagent", { async: true, label: "巡检", options: { machine: "local" } }, { runId: RUN, results: [{ runId: run2 }] });
  await labeler.drain();
  assert.equal(labeler.outcomes().every((o) => o.ok), true);
  assert.equal(h.findWindow(CHILD_WIN).label, NAME);
  assert.equal(h.findWindow(win2).label, NAME);
  assert.equal(h.findWindow(MAIN_WIN).label, "main");
  assert.equal(h.findPane(block2).b.label, NAME);
});

test("无 label：回退 agent + run 短 id，名字不重复", async () => {
  const h = harness();
  const labeler = createChildLabeler(h.deps);
  const plans = labeler.schedule("subagent", { async: true, agent: "worker", options: { machine: "local" } }, { runId: RUN });
  await labeler.drain();
  const expected = childDisplayName({ agent: "worker" }, RUN).name;
  assert.equal(plans[0].name, expected);
  assert.match(expected, new RegExp(`^${SUB_PREFIX} worker [A-Za-z0-9]{4}$`));
  assert.equal(h.findWindow(CHILD_WIN).label, expected);
  assert.equal(h.findPane(CHILD_BLOCK).b.label, expected);
});
