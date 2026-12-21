// herdr.win.test.mjs — Windows pi-orchestrator-herdr hc 子终端适配层离线测试（零外部依赖）。
// 运行（dotfiles 仓根）：node --test win/pi/tests/pi-orchestrator-herdr/herdr.win.test.mjs
//
// 所有 hc 调用都经注入的 exec mock：不真实调用 hc.exe、不启动子终端。
// 覆盖：schema/身份/静态边界、rename → context 门控、dispatch 参数与 hc 参数数组/登记、
// timeoutMs 作为 hc wait 超时、status/followup/stop 的 hc get/send/interrupt/kill/wait 映射、
// unknown（hc 不可达/句柄丢失/结果不明）、入口注册与规则固定段。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ACTIONS,
  DEFAULT_SESSION_NAME,
  GATE_CHANNEL,
  HC_BIN,
  NATIVE_GATE_TOOLS,
  PI_PROGRAM,
  RECURSIVE_DISPATCH_TOOLS,
  ROUTING_BEGIN,
  ROUTING_END,
  TOOL_NAME,
  agentDir,
  checkDisplayName,
  checkFollowupText,
  checkLabel,
  checkTask,
  checkTaskId,
  checkTimeoutMs,
  createHerdrRuntime,
  hcName,
  isHerdrSession,
  parameters,
  processIdentity,
  registerHerdr,
  resolveCwd,
  resolveTaskDir,
  routingPathFor,
  waitSeconds,
} from "../../agent/extensions/pi-orchestrator-herdr/herdr.ts";
import { clearSectionCache, extractSection, sectionLines } from "../../agent/extensions/pi-orchestrator-herdr/routing.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_WIN = resolve(HERE, "../../..");
const HERDR_SRC = readFileSync(resolve(HERE, "../../agent/extensions/pi-orchestrator-herdr/herdr.ts"), "utf8");
const INDEX_SRC = readFileSync(resolve(HERE, "../../agent/extensions/pi-orchestrator-herdr/index.ts"), "utf8");
const HERDR_README = readFileSync(resolve(HERE, "../../agent/extensions/pi-orchestrator-herdr/README.md"), "utf8");
const AGENTS_SRC = readFileSync(resolve(REPO_WIN, "pi/agent/AGENTS.md"), "utf8");
const SKILL_PATH = resolve(REPO_WIN, "skills/herdr-loop/SKILL.md");
const SKILL_SRC = readFileSync(SKILL_PATH, "utf8");
const INDEX_URL = pathToFileURL(resolve(HERE, "../../agent/extensions/pi-orchestrator-herdr/index.ts")).href;
const HERDR_URL = pathToFileURL(resolve(HERE, "../../agent/extensions/pi-orchestrator-herdr/herdr.ts")).href;

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "herdr-win-")));
const WORK = join(TMP, "work");
const CHILD_CWD = join(TMP, "child-cwd");
const TASK_DIR = join(TMP, "task");
const NOT_DIR = join(TMP, "not-a-dir.txt");
const AGENT_ROOT = join(TMP, "agent");
mkdirSync(WORK, { recursive: true });
mkdirSync(CHILD_CWD, { recursive: true });
mkdirSync(TASK_DIR, { recursive: true });
mkdirSync(join(AGENT_ROOT, "skills", "herdr-loop"), { recursive: true });
writeFileSync(NOT_DIR, "x", "utf8");
writeFileSync(join(AGENT_ROOT, "skills", "herdr-loop", "SKILL.md"), SKILL_SRC, "utf8");
process.on("exit", () => {
  rmSync(TMP, { recursive: true, force: true });
});

const HANDLE1 = "t88";
const HANDLE2 = "t89";
const MAIN_T = "t77";
const FIXED_NOW_MS = Date.parse("2026-12-21T12:00:00.000Z");
const FIXED_ISO = new Date(FIXED_NOW_MS).toISOString();

const okStdout = (value) => ({ ok: true, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
const failResult = (extra = {}) => ({ ok: false, code: 1, stdout: "", stderr: "boom", timedOut: false, ...extra });
const jsonError = (kind, message = "failed") => JSON.stringify({ error: { kind, message } });

function clearEnv() {
  for (const key of [
    "HC_TERMINAL_ID",
    "PI_SUBAGENT_CHILD",
    "PI_ORCHESTRATOR_CHILD",
    "PI_LOOP_ROLE",
    "PI_SUBAGENTS_HERDR_BRIDGE",
    "PI_CODING_AGENT_DIR",
    "PI_REX_SESSION",
    "REX_SESSION",
    "REX_BLOCK",
  ]) {
    delete process.env[key];
  }
}

function makeRuntime({
  env = { HC_TERMINAL_ID: MAIN_T },
  initial = "",
  exec,
  handler,
  getSessionName,
  setSessionName,
  conflict,
  emitGate,
  now,
} = {}) {
  let name = initial;
  const sessionOps = [];
  const get = getSessionName ?? (() => name);
  const set =
    setSessionName ??
    ((value) => {
      sessionOps.push(value);
      name = value;
    });
  const calls = [];
  const execFn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (exec) return exec(cmd, args, opts);
    if (handler) return handler(cmd, args, opts);
    return okStdout({ ok: true });
  };
  const gates = [];
  const rt = createHerdrRuntime({
    env,
    exec: execFn,
    getSessionName: get,
    setSessionName: set,
    conflict,
    emitGate: emitGate ?? ((gate) => gates.push(gate)),
    now: now ?? (() => new Date(FIXED_NOW_MS)),
  });
  return { rt, calls, sessionOps, gates, getName: () => name };
}

const DISPATCH = {
  action: "dispatch",
  agent: "scout",
  task: "只读检查并回报。",
  taskId: "win-a1",
  taskDir: TASK_DIR,
  cwd: CHILD_CWD,
  label: "phase8 hc",
  timeoutMs: 90000,
};

async function openGate(rt, name = "🧪 测试任务") {
  const renamed = await rt.run({ action: "rename", name });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  const ctx = await rt.run({ action: "context" });
  assert.equal(ctx.ok, true, JSON.stringify(ctx));
}

function runOk(overrides = {}) {
  return okStdout({
    address: HANDLE1,
    name: "win-a1",
    parent: MAIN_T,
    state: "live",
    cwd: CHILD_CWD,
    ...overrides,
  });
}

function getOk(overrides = {}) {
  return okStdout({
    address: HANDLE1,
    name: "win-a1",
    parent: MAIN_T,
    state: "live",
    status: { state: "working" },
    turn: 1,
    ...overrides,
  });
}

function makePi() {
  const handlers = new Map();
  const registered = [];
  const events = new Map();
  const emitted = [];
  let toolName = "旧名";
  const pi = {
    on: (name, fn) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return () => {};
    },
    registerTool: (def) => registered.push(def),
    getAllTools: () => registered.map((def) => ({ name: def.name })),
    getSessionName: () => toolName,
    setSessionName: (value) => {
      toolName = value;
    },
    events: {
      on: (name, fn) => events.set(name, [...(events.get(name) ?? []), fn]),
      emit: (name, data) => {
        emitted.push({ name, data });
        for (const fn of events.get(name) ?? []) fn(data);
      },
    },
  };
  return {
    pi,
    registered,
    events,
    emitted,
    getName: () => toolName,
    handlers: (name) => handlers.get(name) ?? [],
  };
}

// ---- schema、身份与静态边界 ----

test("schema：固定六动作；参数只保留 hc 子终端校验字段，无任意命令/argv/旧原生覆盖字段", () => {
  assert.equal(TOOL_NAME, "herdr_loop");
  assert.deepEqual(parameters.properties.action.enum, ["rename", "context", "dispatch", "status", "followup", "stop"]);
  assert.deepEqual([...ACTIONS], ["rename", "context", "dispatch", "status", "followup", "stop"]);
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(parameters.required, ["action"]);
  const props = parameters.properties;
  for (const key of ["name", "agent", "task", "taskId", "taskDir", "cwd", "label", "timeoutMs", "runId", "text", "interrupt"]) {
    assert.ok(key in props, `缺少参数 ${key}`);
  }
  for (const forbidden of [
    "terminal",
    "role",
    "async",
    "sessionName",
    "machine",
    "workflow",
    "argv",
    "command",
    "model",
    "attemptId",
    "resume",
    "mode",
    "view",
    "index",
    "lines",
    "drain",
    "childId",
  ]) {
    assert.equal(forbidden in props, false, `不应暴露参数 ${forbidden}`);
  }
  assert.equal(props.timeoutMs.type, "integer");
  assert.equal(props.interrupt.type, "boolean");
  assert.equal(HC_BIN.endsWith("/hc.exe"), true);
  assert.equal(HC_BIN.includes("herdr-core"), true);
  assert.equal(PI_PROGRAM, "pi");
});

test("身份矩阵：只按进程身份判定；子代理/peer/桥进程不执行任何动作", async () => {
  assert.equal(processIdentity({}), "main");
  assert.equal(isHerdrSession({}), true);
  assert.equal(isHerdrSession({ PI_SUBAGENT_CHILD: "1" }), false);
  assert.equal(isHerdrSession({ PI_ORCHESTRATOR_CHILD: "1" }), false);
  assert.equal(isHerdrSession({ PI_LOOP_ROLE: "peer" }), false);
  assert.equal(isHerdrSession({ PI_SUBAGENTS_HERDR_BRIDGE: "1" }), false);
  assert.equal(processIdentity({ PI_LOOP_ROLE: "peer" }), "peer");
  assert.equal(processIdentity({ PI_SUBAGENT_CHILD: "1" }), "child");
  assert.equal(processIdentity({ PI_SUBAGENTS_HERDR_BRIDGE: "1" }), "bridge");

  for (const [env, expected] of [
    [{ HC_TERMINAL_ID: MAIN_T, PI_LOOP_ROLE: "peer" }, "peer"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_SUBAGENT_CHILD: "1" }, "child"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_ORCHESTRATOR_CHILD: "1" }, "child"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_SUBAGENTS_HERDR_BRIDGE: "1" }, "child"],
  ]) {
    const { rt, calls } = makeRuntime({ env, handler: () => runOk() });
    assert.equal((await rt.run({ action: "rename", name: "x" })).code, `${expected}-no-rename`);
    assert.equal((await rt.run({ action: "context" })).code, `${expected}-no-dispatch`);
    assert.equal((await rt.run(DISPATCH)).code, `${expected}-no-dispatch`);
    assert.equal(calls.length, 0);
  }
});

test("静态边界：只允许固定 hc.exe 的 execFile 参数数组；无旧原生转调/布局/证明/第二状态", () => {
  const banned = [
    "readObservedProof",
    "parseReceipt",
    "checkReceiptFile",
    "AUTO_NAME_ENTRY",
    "pi-orchestrator-herdr-auto-names",
    "restoreAutoNames",
    "replacementRunId",
    "deadlineAt",
    "process-terminal.json",
    "status.json",
    "receiptPath",
    "reportPath",
    "appendEntry",
    "herdr-app",
    "herdr-layout",
    "peer-launch",
    "cmd.exe",
    "powershell",
    "ctx.executeTool",
    "NATIVE_SUBAGENT",
    "subagent_status",
  ];
  for (const token of banned) {
    assert.equal(HERDR_SRC.includes(token), false, `herdr.ts 不应保留 ${token}`);
  }
  for (const re of [/\bspawn\s*\(/, /\bfork\s*\(/, /\bexecSync\s*\(/, /\bexec\s*\(/, /\bexecFileSync\s*\(/, /\bshell\s*:\s*true/, /machine\s*:/, /sessionName\s*:/]) {
    assert.equal(re.test(HERDR_SRC), false, `herdr.ts 不应包含 ${re}`);
  }
  assert.match(HERDR_SRC, /import \{ execFile \} from "node:child_process"/);
  assert.match(HERDR_SRC, /execFile\(/);
  assert.match(HERDR_SRC, /"run",\s*"--bg",\s*"--json"/);
  assert.match(HERDR_SRC, /"--auto-approve",\s*"--name",\s*childSessionName/);
  assert.match(HERDR_SRC, /"get",\s*"--json"/);
  assert.match(HERDR_SRC, /"send",\s*"--json"/);
  assert.match(HERDR_SRC, /"kill",\s*"--json"/);
  assert.match(HERDR_SRC, /"interrupt",\s*"--json"/);
  assert.match(HERDR_SRC, /"wait"/);
  assert.match(HERDR_SRC, /"tool_call"/);
  assert.match(HERDR_SRC, /NATIVE_GATE_TOOLS/);
  assert.deepEqual([...NATIVE_GATE_TOOLS], ["subagent", "subagent_workflow", "subagent_launch"]);
});

test("静态边界：文档与源码无旧 pi-orchestrator 命令/扩展路径/delegate-strict 档位引用", () => {
  const files = {
    AGENTS: AGENTS_SRC,
    SKILL: SKILL_SRC,
    README: HERDR_README,
    INDEX: INDEX_SRC,
    HERDR: HERDR_SRC,
  };
  for (const [label, text] of Object.entries(files)) {
    assert.equal(/\/orchestrator\b/.test(text), false, `${label} 不应引用 /orchestrator 命令`);
    assert.equal(text.includes("PI_ORCHESTRATOR_MODE"), false, `${label} 不应引用 PI_ORCHESTRATOR_MODE`);
    assert.equal(text.includes("pi-orchestrator-state"), false, `${label} 不应引用 pi-orchestrator-state`);
    assert.equal(
      /(?:extensions|tests)\/pi-orchestrator\/(?!-)/.test(text),
      false,
      `${label} 不应引用已删除的 pi-orchestrator 扩展/测试路径`,
    );
    assert.equal(/delegate\s*\/\s*strict/.test(text), false, `${label} 不应引用已删除的 delegate/strict 档位`);
  }
});

test("命名继承文档：README/SKILL/源码/测试说明 --auto-approve 与子会话预置名（与 hc 名一致）", () => {
  for (const [label, text] of [
    ["README", HERDR_README],
    ["SKILL", SKILL_SRC],
    ["HERDR", HERDR_SRC],
    ["TEST", readFileSync(fileURLToPath(import.meta.url), "utf8")],
  ]) {
    assert.match(text, /--auto-approve/, `${label} 说明 --auto-approve`);
    assert.match(text, /childSessionName/, `${label} 说明 childSessionName`);
  }
  assert.match(HERDR_README, /子会话.*rename.*保留/s);
  assert.match(SKILL_SRC, /子会话.*预置名|预置.*子会话名/s);
  assert.match(SKILL_SRC, /--name <hcName>/);
});

// ---- rename 启动门 ----

test("启动门：未成功 rename 前 context/dispatch/status/followup/stop 全部 rename-required 且零 hc 调用", async () => {
  const { rt, calls } = makeRuntime({ handler: () => getOk() });
  for (const input of [
    { action: "context" },
    DISPATCH,
    { action: "status", runId: HANDLE1 },
    { action: "followup", runId: HANDLE1, text: "继续" },
    { action: "stop", runId: HANDLE1 },
  ]) {
    const out = await rt.run(input);
    assert.equal(out.ok, false, JSON.stringify(input));
    assert.equal(out.code, "rename-required", JSON.stringify(out));
  }
  assert.equal(calls.length, 0);
});

test("rename 失败阻断：非法名称/API 缺失/写入抛错/改名未确认都不打开启动门", async () => {
  for (const name of ["", "   ", "-x", "a".repeat(61), "x\ny"]) {
    const { rt, calls, sessionOps } = makeRuntime({ initial: "旧名", handler: () => runOk() });
    const out = await rt.run({ action: "rename", name });
    assert.equal(out.code, "invalid-input", JSON.stringify(name));
    assert.equal(out.blocked, true);
    assert.equal(sessionOps.length, 0);
    assert.equal((await rt.run({ action: "context" })).code, "rename-required");
    assert.equal((await rt.run(DISPATCH)).code, "rename-required");
    assert.equal(calls.length, 0);
  }

  const noApi = createHerdrRuntime({ env: {} });
  assert.equal((await noApi.run({ action: "rename", name: "📌 任务" })).code, "rename-failed");
  assert.equal((await noApi.run({ action: "context" })).code, "rename-required");

  const setFails = makeRuntime({
    initial: "旧名",
    setSessionName: () => {
      throw new Error("session api failed");
    },
  });
  const failOut = await setFails.rt.run({ action: "rename", name: "📌 任务" });
  assert.equal(failOut.code, "rename-failed");
  assert.match(failOut.error, /session api failed/);
  assert.equal((await setFails.rt.run({ action: "context" })).code, "rename-required");

  let current = "旧名";
  const unverified = makeRuntime({
    getSessionName: () => current,
    setSessionName: () => {
      current = "别的名";
    },
  });
  const unverifiedOut = await unverified.rt.run({ action: "rename", name: "📌 任务" });
  assert.equal(unverifiedOut.code, "rename-unverified");
  assert.equal(unverifiedOut.blocked, true);
  assert.equal((await unverified.rt.run({ action: "context" })).code, "rename-required");
});

test("rename 简单规则：改名一次并确认；同名幂等；省略 name 保留人工原名；空名用默认名", async () => {
  const fresh = makeRuntime({ initial: "旧名" });
  const out = await fresh.rt.run({ action: "rename", name: "📊 简化任务" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.name, "📊 简化任务");
  assert.equal(out.changed, true);
  assert.equal(fresh.getName(), "📊 简化任务");
  assert.deepEqual(fresh.sessionOps, ["📊 简化任务"]);

  const again = await fresh.rt.run({ action: "rename", name: "📊 简化任务" });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(again.preserved, true);
  assert.deepEqual(fresh.sessionOps, ["📊 简化任务"], "同名幂等不重复写入");

  const manual = makeRuntime({ initial: "人工会话名" });
  const keep = await manual.rt.run({ action: "rename" });
  assert.equal(keep.ok, true);
  assert.equal(keep.name, "人工会话名");
  assert.equal(keep.changed, false);
  assert.equal(keep.preserved, true);
  assert.equal(keep.renamed, true);
  assert.equal(manual.sessionOps.length, 0, "人工名不改动仍算成功");

  const empty = makeRuntime({ initial: "" });
  const filled = await empty.rt.run({ action: "rename" });
  assert.equal(filled.ok, true);
  assert.equal(filled.name, DEFAULT_SESSION_NAME);
  assert.equal(filled.changed, true);
  assert.deepEqual(empty.sessionOps, [DEFAULT_SESSION_NAME]);
});

// ---- context 只读确认与闭锁 ----

test("context 门：rename 后必须 context 才放行动作；context 返回名称/cwd/门控状态且零 hc 调用", async () => {
  const { rt, calls } = makeRuntime({ initial: "旧名", handler: () => getOk() });
  const renamed = await rt.run({ action: "rename", name: "📌 核对" });
  assert.equal(renamed.ok, true);
  for (const input of [
    DISPATCH,
    { action: "status", runId: HANDLE1 },
    { action: "followup", runId: HANDLE1, text: "继续" },
    { action: "stop", runId: HANDLE1 },
  ]) {
    assert.equal((await rt.run(input)).code, "context-required", JSON.stringify(input));
  }
  assert.equal(calls.length, 0);

  const ctx = await rt.run({ action: "context", taskDir: TASK_DIR }, { ctx: { cwd: WORK } });
  assert.equal(ctx.ok, true, JSON.stringify(ctx));
  assert.equal(ctx.name, "📌 核对");
  assert.equal(ctx.cwd, WORK);
  assert.equal(ctx.renamed, true);
  assert.equal(ctx.context_ready, true);
  assert.equal(ctx.ready, true);
  assert.equal(ctx.terminal_id, MAIN_T);
  assert.deepEqual(ctx.task_dir, { ok: true, path: TASK_DIR });
  assert.deepEqual(ctx.actions, [...ACTIONS]);
  assert.equal(calls.length, 0);

  await rt.run({ action: "rename", name: "📌 再核对" });
  assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).code, "context-required");
});

test("context 闭锁：非法/缺失 taskDir 顶层失败并闭锁，后续必须重新 rename → context", async () => {
  for (const bad of [join(TMP, "missing"), "relative/path", NOT_DIR]) {
    const { rt, calls, gates } = makeRuntime({ initial: "旧名", handler: () => getOk() });
    await rt.run({ action: "rename", name: "📌 闭锁测试" });
    const out = await rt.run({ action: "context", taskDir: bad });
    assert.equal(out.ok, false, JSON.stringify(bad));
    assert.equal(out.code, "invalid-input");
    assert.equal(out.blocked, true);
    assert.equal(out.context_failed, true);
    assert.equal(out.context_ready, false);
    assert.equal(out.task_dir.ok, false);
    assert.equal(calls.length, 0);
    const lastGate = gates.at(-1);
    assert.equal(lastGate.renamed, false);
    assert.equal(lastGate.contextReady, false);
    assert.equal(lastGate.ready, false);

    assert.equal((await rt.run({ action: "context" })).code, "rename-required");
    assert.equal((await rt.run({ action: "dispatch", ...DISPATCH })).code, "rename-required");
    assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).code, "rename-required");
    assert.equal((await rt.run({ action: "followup", runId: HANDLE1, text: "x" })).code, "rename-required");
    assert.equal((await rt.run({ action: "stop", runId: HANDLE1 })).code, "rename-required");
    assert.equal(calls.length, 0);

    assert.equal((await rt.run({ action: "rename", name: "📌 闭锁测试" })).ok, true);
    assert.equal((await rt.run({ action: "context" })).ok, true);
    assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).ok, true);
  }
});

test("门事件与重置：user 新任务/会话启动/分支切换重门控，custom 不重置；参数辅助校验", async () => {
  const gates = [];
  const { rt } = makeRuntime({ initial: "旧名", emitGate: (gate) => gates.push(gate), handler: () => getOk() });
  await openGate(rt, "📌 事件");
  const ready = gates.at(-1);
  assert.equal(ready.version, 1);
  assert.equal(ready.renamed, true);
  assert.equal(ready.contextReady, true);
  assert.equal(ready.ready, true);
  assert.equal(ready.code, "ok");

  assert.equal(rt.onBeforeAgentStart({ messageType: "custom" }, { mode: "tui" }), false);
  assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).ok, true);
  assert.equal(rt.onBeforeAgentStart({ messageType: "user" }, { mode: "tui" }), true);
  assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).code, "rename-required");
  assert.equal(gates.at(-1).ready, false);

  await openGate(rt, "📌 事件");
  rt.sessionStart({ reason: "resume" }, {});
  assert.equal((await rt.run({ action: "context" })).code, "rename-required");
  await openGate(rt, "📌 事件");
  rt.sessionTree({});
  assert.equal((await rt.run({ action: "context" })).code, "rename-required");

  assert.equal(checkDisplayName("✅ 名称"), "✅ 名称");
  assert.equal(checkLabel("lbl"), "lbl");
  assert.equal(checkTask("task"), "task");
  assert.equal(checkTaskId("win-a1"), "win-a1");
  assert.equal(checkFollowupText("继续"), "继续");
  assert.equal(checkTimeoutMs(90), 90);
  assert.equal(checkTimeoutMs(undefined), undefined);
  assert.equal(checkTimeoutMs(""), undefined);
  assert.throws(() => checkTimeoutMs(0), /timeoutMs/);
  assert.equal(resolveTaskDir(TASK_DIR), TASK_DIR);
  assert.equal(resolveCwd(CHILD_CWD), CHILD_CWD);
  assert.throws(() => resolveTaskDir(NOT_DIR), /不是目录/);
  assert.equal(hcName("win-a1"), "win-a1");
  assert.equal(hcName("任务 A/1"), "a-1");
  assert.equal(hcName("😀"), "worker");
  assert.equal(hcName("A".repeat(40)).length <= 32, true);
  assert.equal(waitSeconds(undefined), undefined);
  assert.equal(waitSeconds(1), 1);
  assert.equal(waitSeconds(1500), 2);
});

test("conflict：Rex/Herdr 双环境歧义阻断 rename/dispatch/followup/stop，context/status 保留读取", async () => {
  let conflict = true;
  const { rt, calls } = makeRuntime({
    initial: "旧名",
    conflict: () => conflict,
    handler: () => getOk(),
  });
  assert.equal((await rt.run({ action: "rename", name: "📌 冲突" })).code, "ambiguous-backend");
  conflict = false;
  await openGate(rt, "📌 冲突");
  conflict = true;
  assert.equal((await rt.run({ action: "dispatch", ...DISPATCH })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "stop", runId: HANDLE1 })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).ok, true);
  assert.equal((await rt.run({ action: "context" })).ok, true);
  assert.equal(calls.length, 1, "只有 status 调用 hc get");
  assert.deepEqual(calls[0].args, ["get", "--json", HANDLE1]);
});

// ---- dispatch（hc 子终端）----

test("dispatch 参数校验：缺字段/非法值不调用 hc", async () => {
  const { rt, calls } = makeRuntime({ handler: () => runOk() });
  await openGate(rt);
  const badInputs = [
    { ...DISPATCH, agent: "" },
    { ...DISPATCH, task: "   " },
    { ...DISPATCH, task: "@file" },
    { ...DISPATCH, label: "" },
    { ...DISPATCH, label: "x".repeat(81) },
    { ...DISPATCH, timeoutMs: 0 },
    { ...DISPATCH, timeoutMs: 1.5 },
    { ...DISPATCH, timeoutMs: "90000" },
    { ...DISPATCH, taskId: "" },
    { ...DISPATCH, taskId: "a/b" },
    { ...DISPATCH, cwd: undefined, taskDir: undefined },
    { ...DISPATCH, cwd: "relative/dir" },
    { ...DISPATCH, cwd: NOT_DIR },
    { ...DISPATCH, cwd: join(TMP, "missing") },
    { ...DISPATCH, taskDir: "relative/task" },
    { ...DISPATCH, taskDir: NOT_DIR },
  ];
  for (const input of badInputs) {
    const out = await rt.run(input);
    assert.equal(out.ok, false, JSON.stringify(input));
    assert.equal(out.code, "invalid-input", JSON.stringify(input));
  }
  assert.equal(calls.length, 0);
});

test("dispatch：固定 hc.exe 参数数组启动子终端并登记 handle/name/taskDir/label/startedAt", async () => {
  const { rt, calls } = makeRuntime({
    handler: () => runOk(),
    now: () => new Date(FIXED_NOW_MS),
  });
  await openGate(rt);
  const out = await rt.run({ ...DISPATCH });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.runId, HANDLE1);
  assert.equal(out.handle, HANDLE1);
  assert.equal(out.name, "win-a1");
  assert.equal(out.taskDir, TASK_DIR);
  assert.equal(out.cwd, CHILD_CWD);
  assert.equal(out.label, "phase8 hc");
  assert.equal(out.agent, "scout");
  assert.equal(out.childSessionName, "win-a1");
  assert.equal(out.startedAt, FIXED_ISO);
  assert.equal(out.registered, true);
  assert.equal(calls.length, 2, "run + wait（因为传了 timeoutMs）");
  assert.equal(calls[0].cmd, HC_BIN);
  assert.deepEqual(calls[0].args, [
    "run",
    "--bg",
    "--json",
    "--name",
    "win-a1",
    "--cwd",
    CHILD_CWD,
    "--parent",
    MAIN_T,
    "--",
    PI_PROGRAM,
    "--auto-approve",
    "--name",
    "win-a1",
    "只读检查并回报。",
  ]);
  assert.deepEqual(calls[1].args, ["wait", HANDLE1, "--json", "--timeout", "90"]);
  assert.deepEqual(rt.registered(), [
    {
      handle: HANDLE1,
      name: "win-a1",
      childSessionName: "win-a1",
      taskId: "win-a1",
      taskDir: TASK_DIR,
      cwd: CHILD_CWD,
      label: "phase8 hc",
      agent: "scout",
      startedAt: FIXED_ISO,
    },
  ]);
});

test("dispatch 预置子会话名：--name 与 hc 终端名一致；子会话 rename 省略 name 保留该名，不落默认名", async () => {
  const { rt, calls } = makeRuntime({ handler: () => runOk() });
  await openGate(rt);
  const out = await rt.run({ ...DISPATCH, timeoutMs: undefined });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.name, "win-a1");
  assert.equal(out.childSessionName, "win-a1");
  assert.equal(rt.registered()[0].childSessionName, "win-a1");
  const piArgs = calls[0].args.slice(calls[0].args.indexOf(PI_PROGRAM) + 1);
  assert.deepEqual(piArgs, ["--auto-approve", "--name", "win-a1", "只读检查并回报。"]);
  assert.equal(piArgs.includes("--auto-approve"), true);

  // 子会话启动时已带 --name：rename 省略 name 应保留预置名（changed=false），不写成默认名。
  const child = makeRuntime({ initial: out.childSessionName });
  const kept = await child.rt.run({ action: "rename" });
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal(kept.name, "win-a1");
  assert.equal(kept.changed, false);
  assert.equal(kept.preserved, true);
  assert.equal(kept.name === DEFAULT_SESSION_NAME, false);
  assert.deepEqual(child.sessionOps, [], "预置名不改写");
  assert.equal((await child.rt.run({ action: "context" })).name, "win-a1");

  // 子会话显式传 name 时仍可自行改名（沿用既有显式覆盖语义）。
  const renamed = await child.rt.run({ action: "rename", name: "📌 子会话显式改名" });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  assert.equal(renamed.changed, true);
  assert.equal(renamed.name, "📌 子会话显式改名");
});

test("dispatch：timeoutMs 可选，不传不等待；传了作为 hc wait --timeout 并返回退出码", async () => {
  const { timeoutMs: _omitted, ...noTimeout } = DISPATCH;
  const { rt, calls } = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "run") {
        const hcNameValue = args[args.indexOf("--name") + 1];
        return hcNameValue === "win-a9" ? runOk({ address: HANDLE2, name: "win-a9" }) : runOk();
      }
      if (args[0] === "wait") return okStdout({ reason: "exit", exit_code: 0 });
      throw new Error(`unexpected ${args[0]}`);
    },
  });
  await openGate(rt);
  const out = await rt.run(noTimeout);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.runId, HANDLE1);
  assert.equal(calls.length, 1, "未传 timeoutMs 不调用 hc wait");
  assert.equal("wait_result" in out, false);

  const withTimeout = await rt.run({ ...noTimeout, taskId: "win-a9", timeoutMs: 1500 });
  assert.equal(withTimeout.ok, true, JSON.stringify(withTimeout));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].args, ["wait", HANDLE2, "--json", "--timeout", "2"]);
  assert.equal(withTimeout.exit_code, 0);
  assert.equal(withTimeout.wait_reason, "exit");
  assert.deepEqual(withTimeout.wait_result, { reason: "exit", exit_code: 0 });
});

test("dispatch：hc 输出可嵌套 terminal 对象；缺少地址/name/parent 不符/非 JSON/超时保留 unknown 并阻断重派", async () => {
  const nested = makeRuntime({
    handler: () => okStdout({ terminal: { address: HANDLE1, name: "win-a1", parent: MAIN_T, state: "live" } }),
  });
  await openGate(nested.rt);
  const ok = await nested.rt.run({ ...DISPATCH, timeoutMs: undefined });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.handle, HANDLE1);
  assert.equal(nested.calls.length, 1);

  for (const mode of ["non-json", "no-address", "parent-mismatch", "timeout"]) {
    const { rt } = makeRuntime({
      handler: () => {
        if (mode === "non-json") return okStdout("not json");
        if (mode === "no-address") return okStdout({ name: "win-a1", parent: MAIN_T, state: "live" });
        if (mode === "parent-mismatch") return runOk({ parent: "t99" });
        return failResult({ code: null, timedOut: true, stderr: "timeout" });
      },
    });
    await openGate(rt);
    const out = await rt.run(DISPATCH);
    assert.equal(out.ok, false, mode);
    assert.equal(out.code, "unknown", mode);
    assert.equal(out.status, "unknown", mode);
    assert.ok(rt.state.unknown, mode);
    assert.equal(rt.state.unknown.childSessionName, "win-a1", mode);
    const blocked = await rt.run({ ...DISPATCH, taskId: "win-a2" });
    assert.equal(blocked.code, "duplicate-refused", mode);
    assert.equal(rt.registered().length, 0, mode);
  }
});

test("dispatch：hc.exe 未执行/明确拒绝创建不记 unknown；status 对账可恢复 unknown", async () => {
  const spawnFail = makeRuntime({
    handler: () => failResult({ code: "ENOENT", stderr: "missing" }),
  });
  await openGate(spawnFail.rt);
  const unavailable = await spawnFail.rt.run(DISPATCH);
  assert.equal(unavailable.code, "hc-unavailable");
  assert.equal(spawnFail.rt.state.unknown, null);

  const rejected = makeRuntime({
    handler: () => failResult({ stderr: jsonError("name_taken", "name win-a1 exists") }),
  });
  await openGate(rejected.rt);
  const precheck = await rejected.rt.run(DISPATCH);
  assert.equal(precheck.code, "hc-error");
  assert.equal(precheck.stage, "precheck");
  assert.equal(rejected.rt.state.unknown, null);

  // 先制造 unknown，再用 status 按 name 对账恢复同一终端并解除重派封锁
  let mode = "ambiguous";
  const { rt, calls } = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "run") return mode === "ambiguous" ? okStdout("garbage") : runOk({ address: HANDLE2, name: "win-a2" });
      if (args[0] === "get") return getOk({ address: HANDLE1, name: "win-a1", parent: MAIN_T });
      throw new Error("unexpected");
    },
  });
  await openGate(rt);
  const ambiguous = await rt.run(DISPATCH);
  assert.equal(ambiguous.code, "unknown");
  assert.equal((await rt.run({ ...DISPATCH, taskId: "win-a2" })).code, "duplicate-refused");
  const reconciled = await rt.run({ action: "status", runId: "win-a1" });
  assert.equal(reconciled.ok, true, JSON.stringify(reconciled));
  assert.equal(rt.state.unknown, null);
  assert.equal(rt.registered()[0].handle, HANDLE1);
  assert.equal(rt.registered()[0].childSessionName, "win-a1");
  mode = "ok";
  const next = await rt.run({ ...DISPATCH, taskId: "win-a2", timeoutMs: undefined });
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(calls.some((call) => call.args[0] === "get"), true);
  assert.equal(next.handle, HANDLE2);
});

// ---- status/followup/stop 映射 ----

test("status：映射 hc get --json；返回状态/退出码/登记元数据，省略 runId 时列出已登记终端", async () => {
  const { rt, calls } = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "run") return runOk();
      if (args[0] === "get") {
        return getOk({
          state: "finished",
          status: { state: "done" },
          turn: 3,
          exit_code: 0,
          reason: "exit",
          cwd: CHILD_CWD,
        });
      }
      throw new Error("unexpected");
    },
  });
  await openGate(rt);
  await rt.run({ ...DISPATCH, timeoutMs: undefined });
  const out = await rt.run({ action: "status", runId: HANDLE1 });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.handle, HANDLE1);
  assert.equal(out.name, "win-a1");
  assert.equal(out.childSessionName, "win-a1");
  assert.equal(out.state, "finished");
  assert.equal(out.terminal_status, "done");
  assert.equal(out.turn, 3);
  assert.equal(out.exit_code, 0);
  assert.equal(out.reason, "exit");
  assert.equal(out.registered, true);
  assert.equal(out.taskDir, TASK_DIR);
  assert.equal(out.label, "phase8 hc");
  assert.equal(out.startedAt, FIXED_ISO);
  assert.deepEqual(calls[1].args, ["get", "--json", HANDLE1]);

  const list = await rt.run({ action: "status" });
  assert.equal(list.ok, true, JSON.stringify(list));
  assert.equal(list.runs.length, 1);
  assert.equal(list.runs[0].handle, HANDLE1);

  const empty = makeRuntime();
  await openGate(empty.rt);
  const bare = await empty.rt.run({ action: "status" });
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.runs, []);
  assert.equal(empty.calls.length, 0);
});

test("status unknown：hc 不可达 / 句柄丢失 / 非 JSON / 缺 state 都返回 unknown，不缓存第二状态", async () => {
  const cases = [
    ["unreachable", () => failResult({ code: "ENOENT", stderr: "not found" }), "unreachable"],
    ["handle-lost", () => failResult({ stderr: jsonError("not_found", "no terminal t88") }), "handle-lost"],
    ["non-json", () => okStdout("plain text"), "protocol-error"],
    ["no-state", () => okStdout({ address: HANDLE1, name: "win-a1" }), "protocol-error"],
  ];
  for (const [label, respond, reason] of cases) {
    const { rt } = makeRuntime({ handler: respond });
    await openGate(rt);
    const out = await rt.run({ action: "status", runId: HANDLE1 });
    assert.equal(out.ok, false, label);
    assert.equal(out.code, "unknown", label);
    assert.equal(out.status, "unknown", label);
    assert.equal(out.unknown.reason, reason, label);
    assert.equal(rt.state.unknown, null, `${label} 不写跨任务 unknown 状态`);
  }
});

test("followup：映射 hc send；timeoutMs 加 --wait/--timeout；不可达/句柄丢失 unknown，其它 hc 错误 hc-error", async () => {
  const { rt, calls } = makeRuntime({
    handler: () => okStdout({ delivered: true }),
  });
  await openGate(rt);
  const out = await rt.run({ action: "followup", runId: HANDLE1, text: "只改 src" });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.sent, true);
  assert.deepEqual(out.result, { delivered: true });
  assert.deepEqual(calls[0].args, ["send", "--json", HANDLE1, "只改 src"]);

  const waited = await rt.run({ action: "followup", runId: HANDLE1, text: "继续", timeoutMs: 1500 });
  assert.equal(waited.ok, true, JSON.stringify(waited));
  assert.deepEqual(calls[1].args, ["send", "--json", "--wait", "--timeout", "2", HANDLE1, "继续"]);

  for (const bad of [
    { action: "followup", runId: HANDLE1, text: "" },
    { action: "followup", runId: HANDLE1, text: "/reload" },
    { action: "followup", runId: HANDLE1, text: "x".repeat(2001) },
    { action: "followup", runId: "", text: "继续" },
    { action: "followup", runId: HANDLE1, text: "继续", timeoutMs: 0 },
  ]) {
    assert.equal((await rt.run(bad)).code, "invalid-input", JSON.stringify(bad));
  }
  assert.equal(calls.length, 2, "非法输入不调用 hc");

  const lost = makeRuntime({ handler: () => failResult({ stderr: jsonError("not_found") }) });
  await openGate(lost.rt);
  assert.equal((await lost.rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "unknown");

  const unreachable = makeRuntime({ handler: () => failResult({ code: "ENOENT", stderr: "missing" }) });
  await openGate(unreachable.rt);
  assert.equal((await unreachable.rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "unknown");

  const denied = makeRuntime({ handler: () => failResult({ stderr: jsonError("status_mismatch", "busy") }) });
  await openGate(denied.rt);
  const hcErr = await denied.rt.run({ action: "followup", runId: HANDLE1, text: "继续" });
  assert.equal(hcErr.code, "hc-error");
  assert.equal(hcErr.sent, false);
});

test("stop：interrupt:true 映射 hc interrupt；默认映射 hc kill + hc wait 取退出码；timeoutMs 作为 wait 超时", async () => {
  const { rt, calls } = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "interrupt") return okStdout({ interrupted: true, status: "idle" });
      if (args[0] === "kill") return okStdout({ killed: true });
      if (args[0] === "wait") return okStdout({ reason: "exit", exit_code: 143 });
      throw new Error(`unexpected ${args[0]}`);
    },
  });
  await openGate(rt);

  const intr = await rt.run({ action: "stop", runId: HANDLE1, interrupt: true });
  assert.equal(intr.ok, true, JSON.stringify(intr));
  assert.equal(intr.mode, "interrupt");
  assert.equal(intr.interrupted, true);
  assert.deepEqual(calls[0].args, ["interrupt", "--json", HANDLE1]);
  assert.equal(calls.length, 1, "interrupt 不调用 wait");

  const killed = await rt.run({ action: "stop", runId: HANDLE1 });
  assert.equal(killed.ok, true, JSON.stringify(killed));
  assert.equal(killed.mode, "kill");
  assert.equal(killed.killed, true);
  assert.equal(killed.exit_code, 143);
  assert.equal(killed.wait_reason, "exit");
  assert.deepEqual(calls[1].args, ["kill", "--json", HANDLE1]);
  assert.deepEqual(calls[2].args, ["wait", HANDLE1, "--json"]);

  const timed = await rt.run({ action: "stop", runId: HANDLE1, timeoutMs: 5000 });
  assert.equal(timed.ok, true, JSON.stringify(timed));
  assert.deepEqual(calls[4].args, ["wait", HANDLE1, "--json", "--timeout", "5"]);

  for (const bad of [
    { action: "stop", runId: "" },
    { action: "stop", runId: HANDLE1, interrupt: "true" },
    { action: "stop", runId: HANDLE1, timeoutMs: -1 },
  ]) {
    assert.equal((await rt.run(bad)).code, "invalid-input", JSON.stringify(bad));
  }
  assert.equal(calls.length, 5, "非法输入不调用 hc");
});

test("stop unknown：hc kill/interrupt/wait 不可达或句柄丢失返回 unknown，不重试", async () => {
  for (const interrupt of [true, false]) {
    const lost = makeRuntime({ handler: () => failResult({ stderr: jsonError("not_found") }) });
    await openGate(lost.rt);
    const out = await lost.rt.run({ action: "stop", runId: HANDLE1, interrupt });
    assert.equal(out.ok, false);
    assert.equal(out.code, "unknown", `interrupt=${interrupt}`);
    assert.equal(lost.calls.length, 1, `interrupt=${interrupt} 不重试`);
  }

  const unreachable = makeRuntime({ handler: () => failResult({ code: "ENOENT" }) });
  await openGate(unreachable.rt);
  assert.equal((await unreachable.rt.run({ action: "stop", runId: HANDLE1 })).code, "unknown");

  const waitFails = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "kill") return okStdout({ killed: true });
      return failResult({ code: null, timedOut: true, stderr: "wait timeout" });
    },
  });
  await openGate(waitFails.rt);
  const waitUnknown = await waitFails.rt.run({ action: "stop", runId: HANDLE1 });
  assert.equal(waitUnknown.code, "unknown");
  assert.equal(waitUnknown.killed, true);
  assert.equal(waitUnknown.unknown.reason, "timeout");
});

// ---- 注册入口与规则固定段 ----

test("registerHerdr：工具 execute 返回 JSON 结果；非 tui 拒绝；门事件发布", async () => {
  const h = makePi();
  const calls = [];
  const runtime = registerHerdr(h.pi, {
    env: { HC_TERMINAL_ID: MAIN_T },
    exec: async (cmd, args) => {
      calls.push({ cmd, args });
      if (args[0] === "run") return runOk();
      if (args[0] === "get") return getOk();
      return okStdout({ ok: true });
    },
  });
  assert.equal(h.registered.length, 1);
  assert.equal(h.registered[0].name, TOOL_NAME);
  for (const fn of h.handlers("session_start")) fn({ reason: "startup" }, {});
  const tool = h.registered[0];
  const ctx = { mode: "tui", cwd: WORK };
  const nonTui = await tool.execute("id", { action: "context" }, undefined, undefined, { mode: "print" });
  assert.equal(nonTui.isError, true);
  assert.match(nonTui.content[0].text, /not-interactive-main/);

  const rename = await tool.execute("id", { action: "rename", name: "📌 入口" }, undefined, undefined, ctx);
  assert.equal(rename.isError, undefined);
  assert.equal(JSON.parse(rename.content[0].text).ok, true);
  const context = await tool.execute("id", { action: "context" }, undefined, undefined, ctx);
  assert.equal(JSON.parse(context.content[0].text).name, "📌 入口");
  const gateEvents = h.emitted.filter((item) => item.name === GATE_CHANNEL);
  assert.ok(gateEvents.length >= 2, "rename/context 发布门事件");
  assert.equal(gateEvents.at(-1).data.version, 1);
  assert.equal(gateEvents.at(-1).data.renamed, true);
  assert.equal(gateEvents.at(-1).data.contextReady, true);
  assert.equal(gateEvents.at(-1).data.ready, true);
  assert.ok(runtime);

  const dispatch = await tool.execute("id", { ...DISPATCH, timeoutMs: undefined }, undefined, undefined, ctx);
  assert.equal(dispatch.isError, undefined);
  assert.equal(JSON.parse(dispatch.content[0].text).handle, HANDLE1);

  const status = await tool.execute("id", { action: "status", runId: HANDLE1 }, undefined, undefined, ctx);
  assert.equal(status.isError, undefined);
  assert.equal(JSON.parse(status.content[0].text).state, "live");

  const failed = await tool.execute(
    "id",
    { action: "status", runId: HANDLE1 },
    undefined,
    undefined,
    ctx,
  );
  assert.equal(failed.isError, undefined, "status 成功时不是错误");
  assert.equal(calls.every((call) => call.cmd === HC_BIN), true);
});

test("入口 index.ts：子代理/peer/桥进程零注册；tui 注入技能固定段规则行；print 不注入", async () => {
  clearEnv();
  const index = await import(INDEX_URL);
  const saved = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = AGENT_ROOT;
  clearSectionCache();
  try {
    for (const env of [
      { PI_SUBAGENT_CHILD: "1" },
      { PI_ORCHESTRATOR_CHILD: "1" },
      { PI_LOOP_ROLE: "peer" },
      { PI_SUBAGENTS_HERDR_BRIDGE: "1" },
    ]) {
      clearEnv();
      Object.assign(process.env, env);
      const h = makePi();
      await index.default(h.pi);
      assert.equal(h.registered.length, 0, JSON.stringify(env));
      assert.equal(h.handlers("before_agent_start").length, 0, JSON.stringify(env));
      assert.equal(h.handlers("session_start").length, 0, JSON.stringify(env));
      assert.equal(h.handlers("tool_call").length, 1, JSON.stringify(env));
    }

    clearEnv();
    const h = makePi();
    await index.default(h.pi);
    assert.equal(h.registered.length, 1);
    assert.equal(h.handlers("session_start").length, 1);
    assert.equal(h.handlers("before_agent_start").length, 1);
    assert.equal(h.handlers("tool_call").length, 1);
    const opts = { promptGuidelines: [] };
    await h.handlers("before_agent_start")[0]({ messageType: "user", systemPromptOptions: opts }, { mode: "tui" });
    const routing = opts.promptGuidelines.filter((line) => line.startsWith("pi-orchestrator[herdr-routing] "));
    assert.ok(routing.length >= 3, JSON.stringify(opts.promptGuidelines));
    assert.ok(routing.some((line) => /rename/.test(line) && /context/.test(line)));
    assert.ok(routing.some((line) => /hc\.exe/.test(line) && /dispatch/.test(line)));
    assert.ok(routing.some((line) => /hc get|hc\s+get/.test(line)));

    const printOpts = { promptGuidelines: [] };
    await h.handlers("before_agent_start")[0]({ messageType: "user", systemPromptOptions: printOpts }, { mode: "print" });
    assert.equal(printOpts.promptGuidelines.length, 0);
  } finally {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    clearEnv();
  }
});

test("路由固定段：技能内标记段可解析，说明 hc 子终端/hc 映射/unknown/门控", () => {
  clearSectionCache();
  assert.equal(routingPathFor({ PI_CODING_AGENT_DIR: AGENT_ROOT }), join(AGENT_ROOT, "skills", "herdr-loop", "SKILL.md"));
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: AGENT_ROOT }), AGENT_ROOT);
  const section = extractSection(SKILL_SRC, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(section.ok, true, JSON.stringify(section));
  assert.ok(section.text.length <= 1200);
  const lines = sectionLines(section.text);
  assert.ok(lines.length >= 3 && lines.length <= 6, `固定段行数 ${lines.length}`);
  const joined = lines.join("\n");
  assert.match(joined, /rename/);
  assert.match(joined, /context/);
  assert.match(joined, /hc\.exe/);
  assert.match(joined, /dispatch/);
  assert.match(joined, /hc get/);
  assert.match(joined, /unknown/);
  assert.match(joined, /tool_search/);
  assert.match(joined, /--auto-approve/);
  assert.match(joined, /--name/);
  const { rt } = makeRuntime();
  const status = rt.routingStatus();
  assert.equal(status.ok, true);
  assert.equal(rt.routingLines().length, lines.length);
});

test("tool_call 启动门：rename→context 前拦截原生 subagent/workflow/launch，validate:true 例外，嵌套同样拦截", async () => {
  clearEnv();
  const h = makePi();
  const runtime = registerHerdr(h.pi, {
    env: { HC_TERMINAL_ID: MAIN_T },
    exec: async () => runOk(),
  });
  const handler = h.handlers("tool_call")[0];
  assert.equal(typeof handler, "function");
  const ctx = { mode: "tui", cwd: WORK };
  const launchInput = { agent: "scout", task: "t", async: true, timeoutMs: 90000 };
  for (const [name, input] of [
    ["subagent", launchInput],
    ["subagent_workflow", { script: "return 1", async: true }],
    ["subagent_launch", { workflowRunId: "w", key: "k", agent: "scout", task: "t" }],
  ]) {
    const out = await handler({ toolName: name, input }, ctx);
    assert.equal(out?.block, true, name);
    assert.match(out.reason, /启动门/);
    assert.match(out.reason, /rename/);
    assert.match(out.reason, /context/);
  }
  const nested = await handler(
    { toolName: "subagent", input: launchInput, parentToolCallId: "p1", toolCallId: "p1/1" },
    ctx,
  );
  assert.equal(nested?.block, true);
  assert.equal(
    await handler({ toolName: "subagent_workflow", input: { script: "return 1", validate: true } }, ctx),
    undefined,
  );
  assert.equal(await handler({ toolName: "bash", input: { command: "ls" } }, ctx), undefined);
  assert.equal(await handler({ toolName: "subagent_status", input: { id: "r1" } }, ctx), undefined);

  await runtime.run({ action: "rename", name: "📌 门控" });
  const afterRename = await handler({ toolName: "subagent", input: launchInput }, ctx);
  assert.equal(afterRename?.block, true);
  assert.match(afterRename.reason, /context-required/);
  await runtime.run({ action: "context" });
  assert.equal(await handler({ toolName: "subagent", input: launchInput }, ctx), undefined);
  assert.equal(
    await handler({ toolName: "subagent", input: { agent: "scout", task: "t" } }, { mode: "print" }),
    undefined,
  );
  clearEnv();
});

test("tool_call 原生派发强制显式 async:true：拒前台开关与 options.async；launch 只拦 async:false", async () => {
  clearEnv();
  const h = makePi();
  const runtime = registerHerdr(h.pi, {
    env: { HC_TERMINAL_ID: MAIN_T },
    exec: async (cmd, args) => (args[0] === "run" ? runOk() : okStdout({})),
  });
  const handler = h.handlers("tool_call")[0];
  const ctx = { mode: "tui", cwd: WORK };
  await openGate(runtime, "📌 异步门");
  const base = { agent: "scout", task: "t" };
  assert.equal(await handler({ toolName: "subagent", input: { ...base, async: true } }, ctx), undefined);
  assert.equal(
    await handler({ toolName: "subagent", input: { ...base, async: true, timeoutMs: 90000 } }, ctx),
    undefined,
  );
  assert.equal(
    await handler({ toolName: "subagent", input: { tasks: [{ agent: "scout", task: "t" }], async: true } }, ctx),
    undefined,
  );
  for (const input of [
    base,
    { ...base, async: false },
    { ...base, async: true, clarify: true },
    { ...base, async: true, foregroundOnly: true },
    { ...base, options: { async: false } },
    { ...base, async: true, options: { async: true } },
  ]) {
    assert.equal((await handler({ toolName: "subagent", input }, ctx))?.block, true, JSON.stringify(input));
  }
  const missing = await handler({ toolName: "subagent", input: { ...base, timeoutMs: 90000 } }, ctx);
  assert.equal(missing?.block, true);
  assert.match(missing.reason, /async:true/);
  assert.equal(
    (await handler({ toolName: "subagent", input: base, parentToolCallId: "p1" }, ctx))?.block,
    true,
  );
  assert.equal(
    await handler({ toolName: "subagent", input: { ...base, async: true }, parentToolCallId: "p1" }, ctx),
    undefined,
  );

  assert.equal(
    await handler({ toolName: "subagent_workflow", input: { script: "return 1", async: true } }, ctx),
    undefined,
  );
  assert.equal(
    await handler(
      { toolName: "subagent_workflow", input: { script: "return 1", async: true, options: { timeoutMs: 90000 } } },
      ctx,
    ),
    undefined,
  );
  assert.equal(
    await handler({ toolName: "subagent_workflow", input: { script: "return 1", validate: true } }, ctx),
    undefined,
  );
  for (const input of [
    { script: "return 1" },
    { script: "return 1", async: false },
    { script: "return 1", async: true, clarify: true },
    { script: "return 1", async: true, options: { async: true } },
  ]) {
    assert.equal(
      (await handler({ toolName: "subagent_workflow", input }, ctx))?.block,
      true,
      JSON.stringify(input),
    );
  }
  const approval = { workflowRunId: "w", key: "k", agent: "scout", task: "t" };
  assert.equal(await handler({ toolName: "subagent_launch", input: approval }, ctx), undefined);
  assert.equal(
    await handler({ toolName: "subagent_launch", input: { ...approval, async: true } }, ctx),
    undefined,
  );
  assert.equal(
    (await handler({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", async: false } }, ctx))
      ?.block,
    true,
  );
  clearEnv();
});

test("tool_call 启动门随用户新任务/会话/分支重门控，custom 不重置", async () => {
  clearEnv();
  const h = makePi();
  const runtime = registerHerdr(h.pi, {
    env: { HC_TERMINAL_ID: MAIN_T },
    exec: async () => runOk(),
  });
  const handler = h.handlers("tool_call")[0];
  const ctx = { mode: "tui", cwd: WORK };
  const input = { agent: "scout", task: "t", async: true };
  await openGate(runtime, "📌 重置门");
  assert.equal(await handler({ toolName: "subagent", input }, ctx), undefined);
  runtime.onBeforeAgentStart({ messageType: "custom" }, ctx);
  assert.equal(await handler({ toolName: "subagent", input }, ctx), undefined);
  runtime.onBeforeAgentStart({ messageType: "user" }, ctx);
  assert.equal((await handler({ toolName: "subagent", input }, ctx))?.block, true);
  await openGate(runtime, "📌 重置门");
  runtime.sessionTree(ctx);
  assert.equal((await handler({ toolName: "subagent", input }, ctx))?.block, true);
  await openGate(runtime, "📌 重置门");
  runtime.sessionStart({ reason: "resume" }, ctx);
  assert.equal((await handler({ toolName: "subagent", input }, ctx))?.block, true);
  clearEnv();
});

test("递归派发阻断：peer/子代理/桥入口只注册 tool_call，阻断 subagent/workflow/launch/schedule/refine/project/loop", async () => {
  clearEnv();
  const index = await import(INDEX_URL);
  for (const env of [
    { PI_SUBAGENT_CHILD: "1" },
    { PI_ORCHESTRATOR_CHILD: "1" },
    { PI_LOOP_ROLE: "peer" },
    { PI_SUBAGENTS_HERDR_BRIDGE: "1" },
  ]) {
    clearEnv();
    Object.assign(process.env, env);
    const h = makePi();
    await index.default(h.pi);
    assert.equal(h.registered.length, 0, JSON.stringify(env));
    assert.equal(h.handlers("before_agent_start").length, 0, JSON.stringify(env));
    assert.equal(h.handlers("session_start").length, 0, JSON.stringify(env));
    const blocker = h.handlers("tool_call")[0];
    assert.equal(typeof blocker, "function", JSON.stringify(env));
    for (const name of [...RECURSIVE_DISPATCH_TOOLS]) {
      const out = await blocker({ toolName: name, input: { action: "dispatch" } }, { mode: "tui" });
      assert.equal(out?.block, true, `${JSON.stringify(env)} ${name}`);
      assert.match(out.reason, /递归派发/, `${JSON.stringify(env)} ${name}`);
    }
    for (const name of ["bash", "read", "subagent_status", "ask_user_question"]) {
      assert.equal(
        await blocker({ toolName: name, input: {} }, { mode: "tui" }),
        undefined,
        `${JSON.stringify(env)} ${name}`,
      );
    }
  }
  clearEnv();
  assert.deepEqual([...RECURSIVE_DISPATCH_TOOLS].sort(), [
    "herdr_loop",
    "rex_loop",
    "subagent",
    "subagent_launch",
    "subagent_project",
    "subagent_refine",
    "subagent_schedule",
    "subagent_workflow",
  ]);
});

test("runtime 模块可独立导入（index.ts 间接加载）", async () => {
  const mod = await import(HERDR_URL);
  assert.equal(typeof mod.default, "undefined");
  assert.equal(typeof mod.registerHerdr, "function");
});
