// herdr.win.test.mjs — Windows pi-orchestrator-herdr hc 子终端适配层离线测试（零外部依赖）。
// 运行（dotfiles 仓根）：node --test win/pi/tests/pi-orchestrator-herdr/herdr.win.test.mjs
//
// 所有 hc 调用都经注入的 exec mock：不真实调用 hc.exe、不启动子终端。
// 覆盖：schema/身份/静态边界、dispatch 参数与 hc 参数数组/登记、
// timeoutMs 作为 hc wait 超时、status/followup/stop 的 hc get/send/interrupt/kill/wait 映射、
// unknown（hc 不可达/句柄丢失/结果不明）、入口注册与规则固定段（子代理进程不注册工具）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ACTIONS,
  HC_BIN,
  PI_PROGRAM,
  ROUTING_BEGIN,
  ROUTING_END,
  TOOL_NAME,
  agentDir,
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
  exec,
  handler,
  conflict,
  routingPath,
  now,
} = {}) {
  const calls = [];
  const execFn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (exec) return exec(cmd, args, opts);
    if (handler) return handler(cmd, args, opts);
    return okStdout({ ok: true });
  };
  const rt = createHerdrRuntime({
    env,
    exec: execFn,
    conflict,
    now: now ?? (() => new Date(FIXED_NOW_MS)),
    ...(routingPath ? { routingPath } : {}),
  });
  return { rt, calls };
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

test("schema：固定四动作；参数只保留 hc 子终端校验字段，无任意命令/argv/旧原生覆盖字段", () => {
  assert.equal(TOOL_NAME, "herdr_loop");
  assert.deepEqual(parameters.properties.action.enum, ["dispatch", "status", "followup", "stop"]);
  assert.deepEqual([...ACTIONS], ["dispatch", "status", "followup", "stop"]);
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(parameters.required, ["action"]);
  const props = parameters.properties;
  for (const key of ["agent", "task", "taskId", "taskDir", "cwd", "label", "timeoutMs", "runId", "text", "interrupt"]) {
    assert.ok(key in props, `缺少参数 ${key}`);
  }
  assert.equal("name" in props, false, "rename 已改为 hc label 脚本，不再暴露 name 参数");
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

  const inputs = [
    DISPATCH,
    { action: "status", runId: HANDLE1 },
    { action: "followup", runId: HANDLE1, text: "继续" },
    { action: "stop", runId: HANDLE1 },
  ];
  for (const [env, expected] of [
    [{ HC_TERMINAL_ID: MAIN_T, PI_LOOP_ROLE: "peer" }, "peer-no-dispatch"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_SUBAGENT_CHILD: "1" }, "child-no-dispatch"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_ORCHESTRATOR_CHILD: "1" }, "child-no-dispatch"],
    [{ HC_TERMINAL_ID: MAIN_T, PI_SUBAGENTS_HERDR_BRIDGE: "1" }, "child-no-dispatch"],
  ]) {
    const { rt, calls } = makeRuntime({ env, handler: () => runOk() });
    for (const input of inputs) {
      assert.equal((await rt.run(input)).code, expected, JSON.stringify(input));
    }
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
  assert.equal(/rename-required|context-required/.test(HERDR_SRC), false, "门控状态码已删除");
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

// ---- 参数辅助校验 ----

test("参数辅助校验：正文/超时/目录/hc 名规则", () => {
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

// ---- conflict ----

test("conflict：Rex/Herdr 双环境歧义阻断 dispatch/followup/stop，status 保留读取", async () => {
  let conflict = true;
  const { rt, calls } = makeRuntime({
    conflict: () => conflict,
    handler: () => getOk(),
  });
  assert.equal((await rt.run(DISPATCH)).code, "ambiguous-backend");
  conflict = false;
  await rt.run({ ...DISPATCH, timeoutMs: undefined });
  conflict = true;
  assert.equal((await rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "stop", runId: HANDLE1 })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "status", runId: HANDLE1 })).ok, true);
  assert.equal(calls.length, 2, "只有 dispatch run 与 status get 调用 hc");
  assert.deepEqual(calls[1].args, ["get", "--json", HANDLE1]);
});

// ---- dispatch（hc 子终端）----

test("dispatch 参数校验：缺字段/非法值不调用 hc", async () => {
  const { rt, calls } = makeRuntime({ handler: () => runOk() });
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

test("dispatch 预置子会话名：--name 与 hc 终端名一致（childSessionName 同名）", async () => {
  const { rt, calls } = makeRuntime({ handler: () => runOk() });
  const out = await rt.run({ ...DISPATCH, timeoutMs: undefined });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.name, "win-a1");
  assert.equal(out.childSessionName, "win-a1");
  assert.equal(rt.registered()[0].childSessionName, "win-a1");
  const piArgs = calls[0].args.slice(calls[0].args.indexOf(PI_PROGRAM) + 1);
  assert.deepEqual(piArgs, ["--auto-approve", "--name", "win-a1", "只读检查并回报。"]);
  assert.equal(piArgs.includes("--auto-approve"), true);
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
  const unavailable = await spawnFail.rt.run(DISPATCH);
  assert.equal(unavailable.code, "hc-unavailable");
  assert.equal(spawnFail.rt.state.unknown, null);

  const rejected = makeRuntime({
    handler: () => failResult({ stderr: jsonError("name_taken", "name win-a1 exists") }),
  });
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
  assert.equal((await lost.rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "unknown");

  const unreachable = makeRuntime({ handler: () => failResult({ code: "ENOENT", stderr: "missing" }) });
  assert.equal((await unreachable.rt.run({ action: "followup", runId: HANDLE1, text: "继续" })).code, "unknown");

  const denied = makeRuntime({ handler: () => failResult({ stderr: jsonError("status_mismatch", "busy") }) });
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
    const out = await lost.rt.run({ action: "stop", runId: HANDLE1, interrupt });
    assert.equal(out.ok, false);
    assert.equal(out.code, "unknown", `interrupt=${interrupt}`);
    assert.equal(lost.calls.length, 1, `interrupt=${interrupt} 不重试`);
  }

  const unreachable = makeRuntime({ handler: () => failResult({ code: "ENOENT" }) });
  assert.equal((await unreachable.rt.run({ action: "stop", runId: HANDLE1 })).code, "unknown");

  const waitFails = makeRuntime({
    handler: (cmd, args) => {
      if (args[0] === "kill") return okStdout({ killed: true });
      return failResult({ code: null, timedOut: true, stderr: "wait timeout" });
    },
  });
  const waitUnknown = await waitFails.rt.run({ action: "stop", runId: HANDLE1 });
  assert.equal(waitUnknown.code, "unknown");
  assert.equal(waitUnknown.killed, true);
  assert.equal(waitUnknown.unknown.reason, "timeout");
});

// ---- 注册入口与规则固定段 ----

test("registerHerdr：工具 execute 返回 JSON 结果；非 tui 拒绝；不再挂钩 tool_call", async () => {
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
  assert.equal(h.handlers("tool_call").length, 0, "启动门已删除：不再挂钩 tool_call");
  for (const fn of h.handlers("session_start")) fn({ reason: "startup" }, {});
  const tool = h.registered[0];
  const ctx = { mode: "tui", cwd: WORK };
  const nonTui = await tool.execute("id", { action: "status", runId: HANDLE1 }, undefined, undefined, { mode: "print" });
  assert.equal(nonTui.isError, true);
  assert.match(nonTui.content[0].text, /not-interactive-main/);

  const dispatch = await tool.execute("id", { ...DISPATCH, timeoutMs: undefined }, undefined, undefined, ctx);
  assert.equal(dispatch.isError, undefined);
  assert.equal(JSON.parse(dispatch.content[0].text).handle, HANDLE1);

  const status = await tool.execute("id", { action: "status", runId: HANDLE1 }, undefined, undefined, ctx);
  assert.equal(status.isError, undefined);
  assert.equal(JSON.parse(status.content[0].text).state, "live");
  assert.ok(runtime);
  assert.equal(calls.every((call) => call.cmd === HC_BIN), true);
});

test("入口 index.ts：子代理/peer/桥进程零注册零钩子；tui 注入技能固定段规则行；print 不注入", async () => {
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
      assert.equal(h.handlers("tool_call").length, 0, JSON.stringify(env));
    }

    clearEnv();
    const h = makePi();
    await index.default(h.pi);
    assert.equal(h.registered.length, 1);
    assert.equal(h.handlers("session_start").length, 1);
    assert.equal(h.handlers("before_agent_start").length, 1);
    assert.equal(h.handlers("tool_call").length, 0);
    const opts = { promptGuidelines: [] };
    await h.handlers("before_agent_start")[0]({ messageType: "user", systemPromptOptions: opts }, { mode: "tui" });
    const routing = opts.promptGuidelines.filter((line) => line.startsWith("pi-orchestrator[herdr-routing] "));
    assert.ok(routing.length >= 3, JSON.stringify(opts.promptGuidelines));
    assert.ok(routing.some((line) => /hc\.exe/.test(line) && /dispatch/.test(line)));
    assert.ok(routing.some((line) => /hc label/.test(line)));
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

test("路由固定段：技能内标记段可解析，说明 hc 子终端/hc 映射/unknown/改名脚本", () => {
  clearSectionCache();
  assert.equal(routingPathFor({ PI_CODING_AGENT_DIR: AGENT_ROOT }), join(AGENT_ROOT, "skills", "herdr-loop", "SKILL.md"));
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: AGENT_ROOT }), AGENT_ROOT);
  const section = extractSection(SKILL_SRC, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(section.ok, true, JSON.stringify(section));
  assert.ok(section.text.length <= 1200);
  const lines = sectionLines(section.text);
  assert.ok(lines.length >= 3 && lines.length <= 6, `固定段行数 ${lines.length}`);
  const joined = lines.join("\n");
  assert.match(joined, /hc\.exe/);
  assert.match(joined, /dispatch/);
  assert.match(joined, /hc label/);
  assert.match(joined, /scout/);
  assert.match(joined, /worker/);
  assert.match(joined, /recorder/);
  assert.match(joined, /hc get/);
  assert.match(joined, /unknown/);
  assert.match(joined, /tool_search/);
  assert.match(joined, /--auto-approve/);
  assert.match(joined, /--name/);
  assert.equal(/门控|拦截|rename-required/.test(joined), false, "路由文本不出现门控/拦截/rename-required");
  const { rt } = makeRuntime({ routingPath: join(AGENT_ROOT, "skills", "herdr-loop", "SKILL.md") });
  const status = rt.routingStatus();
  assert.equal(status.ok, true);
  assert.equal(rt.routingLines().length, lines.length);
});

test("子代理进程不注册工具：入口早退，零注册零钩子", async () => {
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
    assert.deepEqual(h.registered, [], JSON.stringify(env));
    for (const hook of ["tool_call", "before_agent_start", "session_start", "session_tree", "session_shutdown"]) {
      assert.equal(h.handlers(hook).length, 0, `${JSON.stringify(env)} ${hook}`);
    }
  }
  clearEnv();
});

test("runtime 模块可独立导入（index.ts 间接加载）", async () => {
  const mod = await import(HERDR_URL);
  assert.equal(typeof mod.default, "undefined");
  assert.equal(typeof mod.registerHerdr, "function");
});
