// herdr.test.mjs — herdr.ts（herdr_loop）的离线测试（零外部依赖，mock exec）。
// 运行：node --test mac/pi/tests/pi-orchestrator/herdr.test.mjs
//
// 覆盖：坐标核验、固定 argv、显式 cwd/parent/peer 标志、只登记本次创建的 peer、
// 未知结果封锁与对账、任意可读目录、peer 角色、状态与报告闭环、规则段提取与降级、
// 与 rex.ts 的双向无依赖、以及不使用未发布接口。
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHerdrRuntime,
  registerHerdr,
  parameters,
  checkRole,
  checkTask,
  checkTaskId,
  checkFollowupText,
  checkDisplayName,
  checkModel,
  hcName,
  isHerdrSession,
  isLocalAddress,
  isPeerAddress,
  resolveTaskDir,
  TOOL_NAME,
  HC_BIN,
  HERDR_APP_BIN,
  ENV_BIN,
  ROUTING_BEGIN,
  ROUTING_END,
  agentDir,
  routingPathFor,
  DEFAULT_MODEL,
} from "../../agent/extensions/pi-orchestrator-herdr/herdr.ts";
import { extractSection, sectionLines, clearSectionCache, readSection } from "../../agent/extensions/pi-orchestrator-herdr/routing.ts";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "pi-orchestrator-herdr-")));
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

const ADDRESS = "t7g";
const SPACE = "sp20a336356553fdc30d9b0d5c063a4a9e";
const TAB = "tbeb596e2e721dbc14fe03091eeba8cc6f";
const PANE = "p3ba4490bf6a97c1d610c0eb690fc21e3";
const PEER_ONE = "t7h";

const reply = (value) => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });
const remoteFail = (value, code = 1) => ({ ok: false, code, stdout: "", stderr: JSON.stringify(value), timedOut: false });
const spawnFail = (code = "ENOENT") => ({ ok: false, code, stdout: "", stderr: "", timedOut: false });

/** 被模拟的 herdr-app ls：默认只有一个 pane 上的 Pi 终端 t7g。 */
function appList(opts = {}) {
  const term = {
    terminal: opts.terminal ?? ADDRESS,
    pane: "pane" in opts ? opts.pane : PANE,
    status: "idle",
    app: "pi",
    name: null,
    sub_agents: [],
  };
  const second = opts.extraTerminal
    ? [{ terminal: opts.extraTerminal, pane: PANE, status: "idle", app: "pi", name: null, sub_agents: [] }]
    : [];
  return {
    spaces: [
      {
        id: SPACE,
        name: "comtools",
        folder: "/Users/panyu",
        active: true,
        tabs: [{ id: TAB, name: opts.tabName ?? "1", active: true, terminals: [term, ...second] }],
      },
    ],
  };
}

/** 被模拟的 hc get。 */
function hcRecord(opts = {}) {
  return {
    address: opts.address ?? ADDRESS,
    state: opts.state ?? "live",
    cwd: opts.cwd ?? "/Users/panyu/Documents/github/comtools",
    parent: opts.parent ?? null,
    name: opts.name ?? null,
    turn: 3,
    labels: "labels" in opts ? opts.labels : { "herdr.tab": TAB, "herdr.space": SPACE, where: "comtools / 1" },
    status: { app: "pi", state: opts.statusState ?? "done" },
  };
}

function harness(opts = {}) {
  const calls = [];
  let tabName = opts.tabName ?? "1";
  const exec = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === HERDR_APP_BIN) {
      if (args.length === 1 && args[0] === "ls") {
        return reply(opts.app ? opts.app() : appList({ ...(opts.appOpts ?? {}), tabName }));
      }
      if (args[0] === "do" && args[1] === "tab.rename") {
        if (opts.rename) return opts.rename(args);
        const id = args[args.indexOf("--id") + 1];
        if (id !== TAB) return { ok: false, code: 1, stdout: "", stderr: "unknown tab", timedOut: false };
        tabName = args[args.indexOf("--name") + 1];
        return reply({ ok: true });
      }
      throw new Error(`unexpected herdr-app argv: ${args.join(" ")}`);
    }
    if (cmd !== HC_BIN) throw new Error(`unexpected binary: ${cmd}`);
    const sub = args[0];
    if (sub === "get") {
      const target = args[1];
      if (opts.get) {
        const result = opts.get(target);
        if (result) return result;
      }
      if (target === ADDRESS) return reply(hcRecord(opts.record));
      return remoteFail({ error: { kind: "not_found", message: "no such terminal" } });
    }
    if (sub === "run") {
      if (opts.run) return opts.run(args);
      const name = args[args.indexOf("--name") + 1];
      const cwd = args[args.indexOf("--cwd") + 1];
      return reply({ address: PEER_ONE, name, parent: ADDRESS, state: "live", cwd });
    }
    if (sub === "send") return opts.send ? opts.send(args) : reply({ started: true });
    throw new Error(`unexpected hc argv: ${args.join(" ")}`);
  };
  const runtime = createHerdrRuntime({
    exec,
    env: { HC_TERMINAL_ID: ADDRESS, ...(opts.env ?? {}) },
    hcBin: HC_BIN,
    appBin: HERDR_APP_BIN,
    envBin: ENV_BIN,
    routingPath: join(TMP, "missing-skill.md"),
    conflict: opts.conflict,
    namePiSession: opts.namePiSession,
    now: () => new Date("2026-01-02T03:04:05.000Z"),
  });
  return { runtime, calls, hc: calls.filter((c) => c.cmd === HC_BIN), app: calls.filter((c) => c.cmd === HERDR_APP_BIN) };
}

function makeTaskDir(name = "task-a") {
  const dir = join(TMP, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const dispatchParams = (taskDir, extra = {}) => ({
  action: "dispatch",
  role: "🔎 模块分析",
  task: "只读分析 x.ts 并报告结论。",
  taskId: "H4-A1",
  taskDir,
  ...extra,
});

// ---- 1. 坐标核验 ----

test("context：HC_TERMINAL_ID 同时对上 herdr-app 的 pane/tab/space 与 hc 记录", async () => {
  const { runtime, calls } = harness();
  const out = await runtime.run({ action: "context" });
  assert.equal(out.ok, true);
  assert.equal(out.address, ADDRESS);
  assert.equal(out.tab_id, TAB);
  assert.equal(out.space_id, SPACE);
  assert.equal(out.pane, PANE);
  assert.equal(out.cwd, "/Users/panyu/Documents/github/comtools");
  assert.deepEqual(out.registered, []);
  assert.deepEqual(calls.map((c) => [c.cmd, c.args[0]]), [[HERDR_APP_BIN, "ls"], [HC_BIN, "get"]]);
  assert.deepEqual(calls[1].args, ["get", ADDRESS, "--json"]);
});

test("context：没有 pane（终端不可见）时停止", async () => {
  const { runtime, calls } = harness({ app: () => appList({ pane: null }) });
  const out = await runtime.run({ action: "context" });
  assert.equal(out.ok, false);
  assert.equal(out.code, "no-pane");
  assert.equal(calls.filter((c) => c.cmd === HC_BIN).length, 0, "坐标未确认前不应读 hc");
});

test("context：app 里找不到本终端 / 命中多次都不猜", async () => {
  const missing = harness({ app: () => appList({ terminal: "t9z" }) });
  assert.equal((await missing.runtime.run({ action: "context" })).code, "identity-mismatch");

  const twice = harness({ app: () => appList({ extraTerminal: ADDRESS }) });
  const out = await twice.runtime.run({ action: "context" });
  assert.equal(out.code, "identity-mismatch");
  assert.match(out.error, /命中 2 次/);
});

test("context：hc 记录的 herdr.tab 与 app 的 tab 不一致时停止", async () => {
  const { runtime } = harness({ record: { labels: { "herdr.tab": "tb-other", "herdr.space": SPACE } } });
  const out = await runtime.run({ action: "context" });
  assert.equal(out.code, "identity-mismatch");
});

test("context：终端不是 live 或地址不是本机形式都停止", async () => {
  assert.equal((await harness({ record: { state: "finished" } }).runtime.run({ action: "context" })).code, "not-live");
  assert.equal((await harness({ env: { HC_TERMINAL_ID: "panpc/t7" } }).runtime.run({ action: "context" })).code, "no-terminal");
  assert.equal((await harness({ env: { HC_TERMINAL_ID: "" } }).runtime.run({ action: "context" })).code, "no-terminal");
});

test("context：herdr-app 不可用时不改用 hc 猜", async () => {
  const calls = [];
  const runtime = createHerdrRuntime({
    exec: async (cmd) => {
      calls.push(cmd);
      return spawnFail("ENOENT");
    },
    env: { HC_TERMINAL_ID: ADDRESS },
    routingPath: join(TMP, "missing-skill.md"),
  });
  const out = await runtime.run({ action: "context" });
  assert.equal(out.code, "app-unavailable");
  assert.deepEqual(calls, [HERDR_APP_BIN]);
});

// ---- 2. dispatch：固定 argv 与显式标志 ----

test("dispatch：argv 是固定模板，cwd/parent/peer 标志显式，任务与回报要求原样传入", async () => {
  const taskDir = makeTaskDir();
  const { runtime, calls } = harness();
  const out = await runtime.run(dispatchParams(taskDir));
  assert.equal(out.ok, true);
  assert.equal(out.address, PEER_ONE);
  assert.equal(out.report, join(taskDir, "report-H4-A1.md"));
  assert.equal(out.receipt, join(taskDir, "receipts", "H4-A1-A1.json"));
  assert.equal(out.model, DEFAULT_MODEL);
  assert.equal(out.thinking, "low");

  const run = calls.find((c) => c.cmd === HC_BIN && c.args[0] === "run");
  const argv = run.args;
  assert.deepEqual(argv.slice(0, 15), [
    "run",
    "--bg",
    "--json",
    "--keep",
    "--name",
    "h4-a1",
    "--cwd",
    taskDir,
    "--parent",
    ADDRESS,
    "--",
    ENV_BIN,
    "PI_LOOP_ROLE=peer",
    "pi",
    "--auto-approve",
  ]);
  assert.deepEqual(argv.slice(15, 22), ["--name", "🔎 模块分析", "--model", DEFAULT_MODEL, "--thinking", "low", "--"]);
  const message = argv[22];
  assert.equal(argv.length, 23, "argv 末尾只能是任务文本，不能有别的旗标");
  assert.match(message, /只读分析 x\.ts/);
  assert.match(message, new RegExp(`写入 ${out.report.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(message, new RegExp(`回执 ${out.receipt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(message, new RegExp(`hc send ${ADDRESS}`));
  assert.match(message, /不要再派发/);
});

test("dispatch：argv 不含 shell、任意命令、machine 与未发布接口", async () => {
  const taskDir = makeTaskDir();
  const { runtime, calls } = harness();
  await runtime.run(dispatchParams(taskDir));
  const argv = calls.find((c) => c.args[0] === "run").args;
  for (const banned of ["sh", "-c", "bash", "--env", "machine", "--on", "--command", "--proc", "wait"]) {
    assert.equal(argv.includes(banned), false, `argv 不应含 ${banned}`);
  }
});

test("dispatch：显式 model 与 thinking 也走校验", async () => {
  const taskDir = makeTaskDir();
  const { runtime, calls } = harness();
  const out = await runtime.run(dispatchParams(taskDir, { model: "magpie/group/deepseek-flash", thinking: "high" }));
  assert.equal(out.ok, true);
  const argv = calls.find((c) => c.args[0] === "run").args;
  assert.equal(argv[argv.indexOf("--model") + 1], "magpie/group/deepseek-flash");
  assert.equal(argv[argv.indexOf("--thinking") + 1], "high");
  assert.equal((await runtime.run(dispatchParams(taskDir, { model: "bad model; rm" }))).code, "invalid-params");
});

test("dispatch：非法 taskDir、task 以 @ 开头、taskId 非法都拒绝且不调 hc run", async () => {
  const inside = makeTaskDir("task-b");
  const missing = join(TMP, "no-such-dir");
  const file = join(TMP, "not-a-dir.txt");
  writeFileSync(file, "x", "utf8");

  const { runtime, calls } = harness();
  assert.equal((await runtime.run(dispatchParams(missing))).code, "invalid-params");
  assert.equal((await runtime.run(dispatchParams(file))).code, "invalid-params");
  assert.equal((await runtime.run(dispatchParams("relative/dir"))).code, "invalid-params");
  assert.equal((await runtime.run(dispatchParams(inside, { task: "@brief.md" }))).code, "invalid-params");
  assert.equal((await runtime.run(dispatchParams(inside, { taskId: "../evil" }))).code, "invalid-params");
  assert.equal((await runtime.run(dispatchParams(inside, { role: "x".repeat(61) }))).code, "invalid-params");
  assert.equal(calls.filter((c) => c.args[0] === "run").length, 0);
});

test("dispatch：仓库外带空格的绝对目录可用，cwd 原样传入且报告/回执落在该目录", async () => {
  // 模拟仓库外目录：名字带空格与中文，且不在任何项目树下。
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "herdr outside 目录 ")));
  process.on("exit", () => rmSync(outside, { recursive: true, force: true }));
  const nested = join(outside, "任务 单 A");
  mkdirSync(nested, { recursive: true });

  const { runtime, calls } = harness();
  const out = await runtime.run(dispatchParams(nested));
  assert.equal(out.ok, true);
  assert.equal(out.report, join(nested, "report-H4-A1.md"));
  assert.equal(out.receipt, join(nested, "receipts", "H4-A1-A1.json"));

  const argv = calls.find((c) => c.args[0] === "run").args;
  assert.equal(argv[argv.indexOf("--cwd") + 1], nested, "cwd 原样传入，不做分词或截断");
  assert.equal(argv.filter((arg) => arg === nested).length, 1, "带空格的路径只占一个 argv 元素");
  assert.equal(argv.includes("任务"), false, "路径不被空格拆分");
  const message = argv[argv.length - 1];
  assert.match(message, new RegExp(out.report.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "回报要求写仓库外路径");
});

test("命名一致：peer 只用 role 当自己的 Pi 显示名，不改 tab 名", async () => {
  const taskDir = makeTaskDir("task-name");
  const { runtime, calls } = harness();
  await runtime.run(dispatchParams(taskDir, { role: "🧪 同机执行" }));
  const argv = calls.find((c) => c.args[0] === "run").args;
  assert.equal(argv[argv.lastIndexOf("--name") + 1], "🧪 同机执行", "peer 显示名来自 role，不是 hc 技术名");
  assert.equal(calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do"), false, "dispatch 不改任何 tab 名");
});

test("dispatch：hc 自己没起来 → spawn-failed 可重试，不算未知", async () => {
  const taskDir = makeTaskDir("task-c");
  const { runtime } = harness({ run: () => spawnFail("ENOENT") });
  const out = await runtime.run(dispatchParams(taskDir));
  assert.equal(out.code, "spawn-failed");
  assert.equal(out.retryable, true);
  assert.equal(runtime.state.unknown, null);
});

test("dispatch：hc 报 name_taken / spawn_failed → precheck-failed 可重试，不算未知", async () => {
  const taskDir = makeTaskDir("task-d");
  for (const kind of ["name_taken", "spawn_failed"]) {
    const { runtime } = harness({ run: () => remoteFail({ error: { kind, message: "refused" } }) });
    const out = await runtime.run(dispatchParams(taskDir));
    assert.equal(out.code, "precheck-failed", kind);
    assert.equal(out.retryable, true);
    assert.equal(runtime.state.unknown, null);
  }
});

test("dispatch：超时/非 JSON/归属不符 → status-unknown 且后续 dispatch 全部拒绝", async () => {
  const taskDir = makeTaskDir("task-e");
  const cases = [
    { run: () => ({ ok: false, code: null, stdout: "", stderr: "", timedOut: true }) },
    { run: () => ({ ok: true, stdout: "created ok", stderr: "" }) },
    { run: (args) => reply({ address: PEER_ONE, name: args[args.indexOf("--name") + 1], parent: "t9z", state: "live" }) },
    { run: () => reply({ name: "p1", parent: ADDRESS, state: "live" }) },
  ];
  for (const [index, variant] of cases.entries()) {
    const { runtime, calls } = harness(variant);
    const first = await runtime.run(dispatchParams(taskDir));
    assert.equal(first.code, "status-unknown", `case ${index}`);
    assert.ok(runtime.state.unknown, `case ${index} 应记录 unknown`);
    const second = await runtime.run(dispatchParams(taskDir));
    assert.equal(second.code, "duplicate-refused", `case ${index}`);
    assert.equal(calls.filter((c) => c.args[0] === "run").length, 1, `case ${index} 不应重派`);
  }
});

test("dispatch：同名 peer 本次已登记时拒绝再建", async () => {
  const taskDir = makeTaskDir("task-f");
  const { runtime } = harness();
  assert.equal((await runtime.run(dispatchParams(taskDir))).ok, true);
  const again = await runtime.run(dispatchParams(taskDir, { attemptId: "A2" }));
  assert.equal(again.code, "duplicate-refused");
  assert.equal(again.registered.length, 1);
});

// ---- 3. 未知对账与只认本次 peer ----

test("context 对账：同名、live、parent 匹配时登记并解除封锁", async () => {
  const taskDir = makeTaskDir("task-g");
  const { runtime } = harness({
    run: (args) => reply({ address: PEER_ONE, name: args[args.indexOf("--name") + 1], parent: "t9z", state: "live" }),
    get: (target) =>
      target === "h4-a1"
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
  });
  const failed = await runtime.run(dispatchParams(taskDir));
  assert.equal(failed.code, "status-unknown");
  const ctx = await runtime.run({ action: "context" });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.unknown, null);
  assert.deepEqual(ctx.registered.map((p) => p.address), [PEER_ONE]);
});

test("context 对账：parent 不符就保持封锁", async () => {
  const taskDir = makeTaskDir("task-h");
  const { runtime } = harness({
    run: (args) => reply({ address: PEER_ONE, name: args[args.indexOf("--name") + 1], parent: "t9z", state: "live" }),
    get: (target) =>
      target === "h4-a1" ? reply({ address: PEER_ONE, name: "h4-a1", parent: "t9z", state: "live" }) : undefined,
  });
  await runtime.run(dispatchParams(taskDir));
  const ctx = await runtime.run({ action: "context" });
  assert.ok(ctx.unknown);
  assert.deepEqual(ctx.registered, []);
});

test("followup：未登记的终端一律拒绝，不执行 send", async () => {
  const taskDir = makeTaskDir("task-i");
  const { runtime, calls } = harness();
  await runtime.run(dispatchParams(taskDir));
  const out = await runtime.run({ action: "followup", terminal: "t9z", text: "继续" });
  assert.equal(out.code, "unregistered-peer");
  assert.equal(calls.filter((c) => c.args[0] === "send").length, 0);

  const self = await runtime.run({ action: "followup", terminal: ADDRESS, text: "继续" });
  assert.equal(self.code, "unregistered-peer");
});

test("followup：已登记 peer 走一次 hc send --if idle", async () => {
  const taskDir = makeTaskDir("task-j");
  const { runtime, calls } = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
  });
  await runtime.run(dispatchParams(taskDir));
  const out = await runtime.run({ action: "followup", terminal: PEER_ONE, text: "补一段验证输出" });
  assert.equal(out.ok, true);
  assert.equal(out.sent, true);
  const sends = calls.filter((c) => c.args[0] === "send");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].args, ["send", "--json", "--if", "idle", PEER_ONE, "补一段验证输出"]);
});

test("followup：blocked / 地址被复用 / 非 idle / 发送失败都不重发", async () => {
  const taskDir = makeTaskDir("task-k");
  const blocked = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "blocked" } })
        : undefined,
  });
  await blocked.runtime.run(dispatchParams(taskDir));
  const blockedOut = await blocked.runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" });
  assert.equal(blockedOut.code, "preflight-failed");
  assert.equal(blocked.calls.filter((c) => c.args[0] === "send").length, 0);

  const reused = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "someone-else", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
  });
  await reused.runtime.run(dispatchParams(taskDir));
  assert.equal((await reused.runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" })).code, "preflight-failed");

  const notIdle = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
    send: () => remoteFail({ error: { kind: "status_mismatch", message: "not idle" } }, 10),
  });
  await notIdle.runtime.run(dispatchParams(taskDir));
  const notIdleOut = await notIdle.runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" });
  assert.equal(notIdleOut.code, "not-idle");
  assert.equal(notIdle.calls.filter((c) => c.args[0] === "send").length, 1);

  const sendFail = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
    send: () => ({ ok: false, code: null, stdout: "", stderr: "", timedOut: true }),
  });
  await sendFail.runtime.run(dispatchParams(taskDir));
  const sendFailOut = await sendFail.runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" });
  assert.equal(sendFailOut.code, "send-unknown");
  assert.equal(sendFailOut.sent, false);
  assert.equal(sendFail.calls.filter((c) => c.args[0] === "send").length, 1);
});

// ---- 4. rename：只改已核验的当前 tab，不取任意目标 ----

test("rename：固定 argv 改当前 tab，复查实况并同步 Pi 会话名", async () => {
  const named = [];
  const { runtime, calls } = harness({
    tabName: "1",
    namePiSession: (name) => named.push(name),
  });
  const out = await runtime.run({ action: "rename", name: "🧪 派发修复", terminal: PEER_ONE });
  assert.equal(out.ok, true);
  assert.equal(out.changed, true);
  assert.equal(out.before, "1");
  assert.equal(out.tab_name, "🧪 派发修复");
  assert.equal(out.tab_id, TAB);
  assert.equal(out.shared, false);
  assert.equal(out.technical_ids_preserved, true);
  assert.deepEqual(out.pi_session, { named: true });
  assert.deepEqual(named, ["🧪 派发修复"]);

  const renameCall = calls.find((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do");
  assert.deepEqual(renameCall.args, ["do", "tab.rename", "--id", TAB, "--name", "🧪 派发修复"]);
  assert.equal(renameCall.args.includes(PEER_ONE), false, "rename 不采用调用方给的 terminal");
  // 只改 tab 名：不新建 tab、不重建终端、不改技术 ID 或 space。
  for (const call of calls) {
    for (const banned of ["tab.new", "space.new", "tab.kill", "terminal.kill"]) {
      assert.equal(call.args.includes(banned), false, `不应调用 ${banned}`);
    }
  }
});

test("rename：共享 tab 只改 Pi 会话名，不动 tab", async () => {
  const named = [];
  const { runtime, calls } = harness({
    appOpts: { extraTerminal: PEER_ONE },
    namePiSession: (name) => named.push(name),
  });
  const out = await runtime.run({ action: "rename", name: "🧪 共享任务" });
  assert.equal(out.ok, true);
  assert.equal(out.shared, true);
  assert.equal(out.changed, false);
  assert.equal(out.tab_name, "1", "共享 tab 保留原名");
  assert.deepEqual(named, ["🧪 共享任务"]);
  assert.equal(calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[1] === "tab.rename"), false, "共享 tab 不发 tab.rename");
});

test("rename：peer、身份不符、同名、改后不符都按事实处理", async () => {
  const peer = harness({ env: { PI_LOOP_ROLE: "peer" } });
  const peerOut = await peer.runtime.run({ action: "rename", name: "x" });
  assert.equal(peerOut.code, "peer-no-rename");
  assert.equal(peer.calls.length, 0);

  const mismatch = harness({ app: () => appList({ pane: null }) });
  const mismatchOut = await mismatch.runtime.run({ action: "rename", name: "x" });
  assert.equal(mismatchOut.code, "no-pane");
  assert.equal(mismatch.calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do"), false);

  const same = harness({ tabName: "🧪 已命名" });
  const sameOut = await same.runtime.run({ action: "rename", name: "🧪 已命名" });
  assert.equal(sameOut.ok, true);
  assert.equal(sameOut.changed, false);
  assert.equal(same.calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do"), false, "同名不发改名命令");

  const stale = harness({ rename: () => reply({ ok: true }) });
  const staleOut = await stale.runtime.run({ action: "rename", name: "新名" });
  assert.equal(staleOut.code, "rename-unverified");

  const failed = harness({ rename: () => ({ ok: false, code: 1, stdout: "", stderr: "boom", timedOut: false }) });
  const failedOut = await failed.runtime.run({ action: "rename", name: "新名" });
  assert.equal(failedOut.code, "rename-failed");
  assert.equal(failedOut.retryable, false);
  assert.equal(failed.calls.filter((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do").length, 1, "失败不重发");
});

test("rename：名称校验失败时不调外部命令；Pi 命名失败如实回报", async () => {
  const invalid = harness();
  for (const bad of ["", "   ", "-x", "a".repeat(61), "x\ny"]) {
    const out = await invalid.runtime.run({ action: "rename", name: bad });
    assert.equal(out.code, "invalid-params", JSON.stringify(bad));
  }
  assert.equal(invalid.calls.length, 0, "校验失败不调用任何外部命令");

  const failing = harness({
    namePiSession: () => {
      throw new Error("no session api");
    },
  });
  const out = await failing.runtime.run({ action: "rename", name: "新" });
  assert.equal(out.ok, true, "tab 改名成功仍算成功");
  assert.deepEqual(out.pi_session, { named: false, error: "no session api" });
});

test("rename：checkDisplayName 拒绝控制字符、超长与旗标前缀", () => {
  assert.equal(checkDisplayName("🧪 派发修复"), "🧪 派发修复");
  assert.throws(() => checkDisplayName("x\ny"), /控制字符/);
  assert.throws(() => checkDisplayName("a".repeat(61)), /过长/);
  assert.throws(() => checkDisplayName("-x"), /旗标/);
});

// ---- 5. peer 角色与状态闭环 ----

test("peer 角色：dispatch/followup 拒绝，context 仍可读坐标", async () => {
  const taskDir = makeTaskDir("task-l");
  const { runtime, calls } = harness({ env: { PI_LOOP_ROLE: "peer" } });
  assert.equal((await runtime.run(dispatchParams(taskDir))).code, "peer-no-dispatch");
  assert.equal((await runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" })).code, "peer-no-followup");
  assert.equal((await runtime.run({ action: "context" })).ok, true);
  assert.equal(calls.filter((c) => c.args[0] === "run").length, 0);
});

test("status：报告与回执落盘、blocked 与 unknown 都进 next 建议", async () => {
  const taskDir = makeTaskDir("task-m");
  mkdirSync(join(taskDir, "receipts"), { recursive: true });
  writeFileSync(join(taskDir, "report-H4-A1.md"), "结论\n", "utf8");
  const { runtime } = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", turn: 2, status: { app: "pi", state: "done" } })
        : undefined,
  });
  await runtime.run(dispatchParams(taskDir));
  const status = await runtime.run({ action: "status" });
  assert.equal(status.ok, true);
  assert.equal(status.peers.length, 1);
  assert.equal(status.peers[0].report.exists, true);
  assert.match(status.next, /已写报告/);

  const blocked = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "blocked" } })
        : undefined,
  });
  await blocked.runtime.run(dispatchParams(taskDir));
  const blockedStatus = await blocked.runtime.run({ action: "status" });
  assert.match(blockedStatus.next, /blocked/);
  assert.match(blockedStatus.next, /询问用户/);
});

test("status：没有 peer 时的建议是等待回报，不是循环 wait", async () => {
  const { runtime } = harness();
  const status = await runtime.run({ action: "status" });
  assert.equal(status.ok, true);
  assert.deepEqual(status.peers, []);
  assert.match(status.next, /尚无本次登记的 peer/);
});

// ---- 5. 参数与地址校验 ----

test("参数校验：role/task/taskId/followup/model/地址", () => {
  assert.equal(checkRole("🔎 模块分析"), "🔎 模块分析");
  assert.throws(() => checkRole("x".repeat(61)), /role 过长/);
  assert.throws(() => checkRole("a｜b"), /不可包含/);
  assert.throws(() => checkTask("@brief.md"), /@/);
  assert.throws(() => checkTaskId("../evil"), /taskId/);
  assert.throws(() => checkFollowupText("/name x"), /不能以/);
  assert.throws(() => checkModel("bad model; rm"), /model/);
  assert.equal(isLocalAddress(ADDRESS), true);
  assert.equal(isLocalAddress("panpc/t7"), false);
  assert.equal(isPeerAddress("panpc/t7"), true);
  assert.equal(isPeerAddress("../t7"), false);
  assert.equal(hcName("H4-A1"), "h4-a1");
  assert.equal(hcName("中文 任务"), "peer");
  assert.equal(hcName("9x"), "9x");
  assert.equal(hcName("--A--"), "a");
  assert.equal(hcName("a".repeat(40)), "a".repeat(32));
  assert.equal(isHerdrSession({ HC_TERMINAL_ID: ADDRESS }), true);
  assert.equal(isHerdrSession({}), false);
});

test("resolveTaskDir：任意真实可读绝对目录通过，无效输入拒绝", () => {
  const dir = makeTaskDir("task-n");
  assert.equal(resolveTaskDir(dir), dir);
  assert.equal(resolveTaskDir(TMP), TMP);
  // 仓库外目录（临时目录不在 comtools/tasks 下）同样通过，不再有白名单根。
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "herdr resolve 外部 ")));
  process.on("exit", () => rmSync(outside, { recursive: true, force: true }));
  assert.equal(resolveTaskDir(outside), outside);
  // 符号链接与 .. 只做真实路径归一，不当作逃逸。
  assert.equal(resolveTaskDir(join(outside, "..", outside.split("/").pop())), outside);

  assert.throws(() => resolveTaskDir("relative/dir"), /绝对路径/);
  assert.throws(() => resolveTaskDir(""), /缺少 taskDir/);
  assert.throws(() => resolveTaskDir(join(TMP, "no-such-dir")), /不存在或不可解析/);
  assert.throws(() => resolveTaskDir(`${TMP}/bad\u0000dir`), /控制字符/);
  const file = join(TMP, "file-not-dir.txt");
  writeFileSync(file, "x", "utf8");
  assert.throws(() => resolveTaskDir(file), /不是目录/);

  const locked = join(TMP, "locked-dir");
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o000);
  try {
    assert.throws(() => resolveTaskDir(locked), /不可读或不可进入/);
  } finally {
    chmodSync(locked, 0o755);
  }
});

// ---- 6. 规则段：来源、降级与行裁剪 ----

function writeSkill(text) {
  const path = join(TMP, `skill-${Math.random().toString(16).slice(2)}.md`);
  writeFileSync(path, text, "utf8");
  return path;
}

test("规则段：唯一标记段被切成行；重复/缺失/超长都安全失败", () => {
  const ok = `前言\n${ROUTING_BEGIN}\n- 规则一\n\n- 规则二\n${ROUTING_END}\n后记`;
  const parsed = extractSection(ok, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(parsed.ok, true);
  assert.deepEqual(sectionLines(parsed.text), ["- 规则一", "- 规则二"]);

  assert.equal(extractSection("无标记", ROUTING_BEGIN, ROUTING_END, 1200).reason, "no-begin-marker");
  assert.equal(extractSection(`${ROUTING_BEGIN}a${ROUTING_BEGIN}b${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 1200).reason, "duplicate-begin-marker");
  assert.equal(extractSection(`${ROUTING_BEGIN}a${ROUTING_END}b${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 1200).reason, "duplicate-end-marker");
  assert.equal(extractSection(`${ROUTING_BEGIN}\n${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 1200).reason, "empty-section");
  assert.equal(extractSection(`${ROUTING_BEGIN}${"x".repeat(40)}${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 10).reason, "oversize(40>10)");
});

test("规则段：文件缺失、无标记时降级为空行并给出原因", () => {
  clearSectionCache();
  const missing = readSection(join(TMP, "no-such-skill.md"), ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "source-missing");

  const noMarker = readSection(writeSkill("# 无标记技能\n"), ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(noMarker.reason, "no-begin-marker");

  const runtime = createHerdrRuntime({ routingPath: writeSkill("x") });
  assert.deepEqual(runtime.routingLines(), []);
  assert.equal(runtime.routingStatus().ok, false);
});

test("规则段：内容变化后按 mtime 重读，不缓存旧规则", () => {
  clearSectionCache();
  const path = writeSkill(`${ROUTING_BEGIN}\n- 旧规则\n${ROUTING_END}`);
  const first = createHerdrRuntime({ routingPath: path });
  assert.deepEqual(first.routingLines(), ["- 旧规则"]);
  writeFileSync(path, `${ROUTING_BEGIN}\n- 新规则\n${ROUTING_END}`, "utf8");
  const second = createHerdrRuntime({ routingPath: path });
  assert.deepEqual(second.routingLines(), ["- 新规则"]);
});

test("规则段：技能真源里的标记段可解析且不超过上限", () => {
  const source = join(import.meta.dirname, "../../../skills/herdr-loop/SKILL.md");
  clearSectionCache();
  const section = readSection(source, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(section.ok, true, section.reason);
  const lines = sectionLines(section.text);
  assert.ok(lines.length >= 4, `规则行太少：${lines.length}`);
  for (const line of lines) assert.ok(line.length <= 400, `规则行过长：${line.slice(0, 40)}…`);
});

test("规则来源：按 Pi 实际 agent dir 解析，不看 cwd，缺文件时给原因", () => {
  const saved = { dir: process.env.PI_CODING_AGENT_DIR, cwd: process.cwd() };
  try {
    delete process.env.PI_CODING_AGENT_DIR;
    assert.equal(agentDir(), join(homedir(), ".pi", "agent"));
    assert.equal(routingPathFor(), join(homedir(), ".pi", "agent", "skills", "herdr-loop", "SKILL.md"));
    process.env.PI_CODING_AGENT_DIR = TMP;
    assert.equal(routingPathFor(), join(TMP, "skills", "herdr-loop", "SKILL.md"));
    clearSectionCache();
    const status = createHerdrRuntime({}).routingStatus();
    assert.equal(status.ok, false);
    assert.equal(status.source, join(TMP, "skills", "herdr-loop", "SKILL.md"));
    assert.equal(status.reason, "source-missing");
    // 换 cwd 不影响来源
    process.chdir(join(TMP, ".."));
    assert.equal(routingPathFor(), join(TMP, "skills", "herdr-loop", "SKILL.md"));
  } finally {
    process.chdir(saved.cwd);
    if (saved.dir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved.dir;
    clearSectionCache();
  }
});

test("执行端：双环境歧义时 dispatch/followup 拒绝，context/status 仍可诊断", async () => {
  const { runtime, hc } = harness({ conflict: () => true });
  const dispatch = await runtime.run({ ...dispatchParams(makeTaskDir("ambiguous")), action: "dispatch" });
  assert.equal(dispatch.ok, false);
  assert.equal(dispatch.code, "ambiguous-backend");
  assert.equal(hc.length, 0, "歧义时不得执行任何 hc 命令");
  const followup = await runtime.run({ action: "followup", terminal: PEER_ONE, text: "x" });
  assert.equal(followup.code, "ambiguous-backend");
  const status = await runtime.run({ action: "status" });
  assert.notEqual(status.code, "ambiguous-backend");
});

// ---- 7. 两套独立 + 不用未发布接口 ----

test("与 rex 双向无依赖：herdr.ts 不引用 rex 文件/脚本/二进制，rex.ts 不引用 herdr.ts", () => {
  const root = join(import.meta.dirname, "../../agent/extensions");
  const herdr = readFileSync(join(root, "pi-orchestrator-herdr", "herdr.ts"), "utf8");
  const rex = readFileSync(join(root, "pi-orchestrator-rex", "rex.ts"), "utf8");
  assert.equal(/from\s+["']\.\/rex\.ts["']/.test(herdr), false);
  for (const banned of ["rex-dispatch", "rex-layout", "rex-report", "rex-worktab", "rex-context", "receipt-check", "REX_BLOCK", "skills/rex-loop"]) {
    assert.equal(herdr.includes(banned), false, `herdr.ts 不应引用 ${banned}`);
  }
  // rex 侧只允许在规则文本里提 herdr_loop 作边界说明，不能有代码依赖。
  assert.equal(/from\s+["'][^"']*herdr/.test(rex), false);
  assert.equal(/import\s*\(\s*["'][^"']*herdr/.test(rex), false);
  assert.equal(rex.includes("pi-orchestrator-herdr"), false);
  assert.equal(rex.includes("HC_TERMINAL_ID"), false);
});

test("不用未发布接口：hc 命令面只有 get/run/send，herdr-app 只有 ls 与 do tab.rename", async () => {
  const taskDir = makeTaskDir("task-o");
  const { runtime, calls } = harness({
    get: (target) =>
      target === PEER_ONE
        ? reply({ address: PEER_ONE, name: "h4-a1", parent: ADDRESS, state: "live", status: { app: "pi", state: "idle" } })
        : undefined,
  });
  await runtime.run({ action: "context" });
  await runtime.run(dispatchParams(taskDir));
  await runtime.run({ action: "status" });
  await runtime.run({ action: "followup", terminal: PEER_ONE, text: "继续" });
  await runtime.run({ action: "rename", name: "🧪 接口核对" });
  const hcSubs = new Set(calls.filter((c) => c.cmd === HC_BIN).map((c) => c.args[0]));
  assert.deepEqual([...hcSubs].sort(), ["get", "run", "send"]);
  const appSubs = new Set(calls.filter((c) => c.cmd === HERDR_APP_BIN).map((c) => c.args[0]));
  assert.deepEqual([...appSubs].sort(), ["do", "ls"]);
  const renameCall = calls.find((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do");
  assert.deepEqual(renameCall.args, ["do", "tab.rename", "--id", TAB, "--name", "🧪 接口核对"]);
  for (const call of calls) {
    for (const banned of ["--on", "--children", "test_notification", "corners", "tab.new", "space.new"]) {
      assert.equal(call.args.includes(banned), false, `不应使用未发布/越界参数 ${banned}`);
    }
  }
});

test("registerHerdr：只注册 herdr_loop，参数面封闭，不改工具集", async () => {
  const registered = [];
  const events = [];
  const writes = [];
  const pi = {
    registerTool: (def) => registered.push(def),
    on: (name, fn) => events.push({ name, fn }),
    getActiveTools: () => ["read"],
    setActiveTools: (names) => writes.push(names),
  };
  const runtime = registerHerdr(pi);
  assert.equal(registered.length, 1);
  const tool = registered[0];
  assert.equal(tool.name, TOOL_NAME);
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(parameters.properties).sort(), [
    "action",
    "attemptId",
    "model",
    "name",
    "role",
    "task",
    "taskDir",
    "taskId",
    "terminal",
    "text",
    "thinking",
  ]);
  assert.deepEqual(events.map((e) => e.name), ["session_shutdown"], "活动集与规则注入归通用扩展，本模块不碰");
  assert.equal(writes.length, 0);
  // 工具描述区只留边界行：动作细节由 herdr-routing 行、参数 schema 与 action=context 提供。
  const guidelines = tool.promptGuidelines ?? [];
  assert.ok(guidelines.length <= 3, `guidelines=${guidelines.length}`);
  assert.ok(guidelines.join("").length <= 500, String(guidelines.join("").length));
  assert.match(guidelines.join("\n"), /Fixed actions only/);
  assert.match(guidelines.join("\n"), /--force/);
  assert.match(guidelines.join("\n"), /Never use Rex/);
  assert.doesNotMatch(guidelines.join("\n"), /emoji|shared tab keeps its name/);
  const result = await tool.execute("id", { action: "nope" }, undefined, undefined, undefined);
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).code, "invalid-params");
  assert.ok(runtime.routingStatus());
});

// ---- 8. 入口门控：非对应环境零副作用 ----

function entryPi() {
  const registered = [];
  const handlers = new Map();
  const writes = [];
  return {
    pi: {
      registerTool: (def) => registered.push(def),
      on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      getActiveTools: () => ["read"],
      setActiveTools: (names) => writes.push(names),
    },
    registered,
    handlers,
    writes,
  };
}

async function loadHerdrEntry() {
  const mod = await import(`../../agent/extensions/pi-orchestrator-herdr/index.ts?t=${Math.random()}`);
  return mod.default;
}

function clearEntryEnv() {
  delete process.env.HC_TERMINAL_ID;
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  delete process.env.PI_REX_SESSION;
  delete process.env.PI_LOOP_ROLE;
  delete process.env.PI_SUBAGENT_CHILD;
  delete process.env.PI_ORCHESTRATOR_CHILD;
}

test("入口：非 Herdr 环境不注册工具、不挂 handler、不改活动集", async () => {
  clearEntryEnv();
  const entry = await loadHerdrEntry();
  const h = entryPi();
  entry(h.pi);
  assert.deepEqual(h.registered, []);
  assert.equal(h.handlers.size, 0);
  assert.deepEqual(h.writes, []);
});

test("入口：peer 与子代理进程都不注册", async () => {
  clearEntryEnv();
  const entry = await loadHerdrEntry();

  process.env.HC_TERMINAL_ID = ADDRESS;
  process.env.PI_LOOP_ROLE = "peer";
  const peer = entryPi();
  entry(peer.pi);
  assert.deepEqual(peer.registered, []);
  assert.equal(peer.handlers.size, 0);

  clearEntryEnv();
  process.env.HC_TERMINAL_ID = ADDRESS;
  process.env.PI_SUBAGENT_CHILD = "1";
  const child = entryPi();
  entry(child.pi);
  assert.deepEqual(child.registered, []);
  assert.equal(child.handlers.size, 0);
  clearEntryEnv();
});

test("入口：Herdr 环境注册 herdr_loop 并注入带标记的选路规则", async () => {
  clearEntryEnv();
  process.env.HC_TERMINAL_ID = ADDRESS;
  const entry = await loadHerdrEntry();
  const h = entryPi();
  entry(h.pi);
  assert.equal(h.registered.length, 1);
  assert.equal(h.registered[0].name, "herdr_loop");
  assert.deepEqual([...h.handlers.keys()].sort(), ["before_agent_start", "session_shutdown"]);

  const opts = { promptGuidelines: ["keep me"] };
  const ctx = { mode: "tui" };
  for (const fn of h.handlers.get("before_agent_start")) await fn({ systemPromptOptions: opts }, ctx);
  const injected = opts.promptGuidelines.filter((line) => line.startsWith("pi-orchestrator[herdr-routing] "));
  assert.ok(injected.length >= 4, `规则行不足：${injected.length}`);
  assert.ok(opts.promptGuidelines.includes("keep me"));
  // 重跑不重复
  for (const fn of h.handlers.get("before_agent_start")) await fn({ systemPromptOptions: opts }, ctx);
  assert.equal(opts.promptGuidelines.filter((line) => line.startsWith("pi-orchestrator[herdr-routing] ")).length, injected.length);
  clearEntryEnv();
});

test("入口：print 模式与双环境歧义都清掉自己的规则行且不注入", async () => {
  clearEntryEnv();
  process.env.HC_TERMINAL_ID = ADDRESS;
  const entry = await loadHerdrEntry();

  const printRun = entryPi();
  entry(printRun.pi);
  const printOpts = { promptGuidelines: ["pi-orchestrator[herdr-routing] 旧规则", "keep me"] };
  for (const fn of printRun.handlers.get("before_agent_start")) await fn({ systemPromptOptions: printOpts }, { mode: "print" });
  assert.deepEqual(printOpts.promptGuidelines, ["keep me"]);

  process.env.REX_BLOCK = "block:01a1cf41-c9f5-7b17-8916-d696304e42b0";
  const ambiguousRun = entryPi();
  entry(ambiguousRun.pi);
  assert.deepEqual(ambiguousRun.registered, [], "歧义时不注册任何工具");
  assert.equal(ambiguousRun.handlers.size, 0, "歧义时不挂任何处理器");
  clearEntryEnv();
});

test("桥子进程：入口不注册 herdr_loop", async () => {
  const mod = await import("../../agent/extensions/pi-orchestrator-herdr/index.ts");
  assert.equal(mod.isPlacedBridgeChild({ PI_SUBAGENTS_HERDR_BRIDGE: "1" }), true);
  assert.equal(mod.isPlacedBridgeChild({}), false);
  assert.equal(mod.isPlacedBridgeChild({ PI_SUBAGENTS_HERDR_BRIDGE: "0" }), false);
});
