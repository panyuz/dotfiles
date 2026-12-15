// herdr.win.test.mjs — Windows 版 herdr.ts（herdr_loop）的离线测试（零外部依赖，mock exec）。
// 运行（PC，dotfiles 仓根）：node --test win\pi\tests\pi-orchestrator-herdr\herdr.win.test.mjs
//
// 覆盖：Windows 绝对路径常量（无 /usr/bin/env、无 mac 路径、无项目白名单）、固定 argv（node → 启动器 → Pi 启动器）、
// 固定启动链预检、taskDir 任意有效目录、坐标核验、只登记本次创建的 peer、未知结果不重派、
// peer 与双环境歧义拦截、followup 前置核查、rename 固定 argv 与共享 tab、规则段读取与降级、peer 启动器语义。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHerdrRuntime,
  parameters,
  checkDisplayName,
  checkFollowupText,
  checkTask,
  checkTaskId,
  hcName,
  isHerdrSession,
  isLocalAddress,
  resolveTaskDir,
  DEFAULT_MODEL,
  HC_BIN,
  HERDR_APP_BIN,
  NODE_BIN,
  PEER_WRAPPER,
  PI_LAUNCHER,
  ROUTING_BEGIN,
  ROUTING_END,
  TOOL_NAME,
  agentDir,
  routingPathFor,
} from "../../agent/extensions/pi-orchestrator-herdr/herdr.ts";
import { clearSectionCache, extractSection, readSection, sectionLines } from "../../agent/extensions/pi-orchestrator-herdr/routing.ts";

const ADDRESS = "t7g";
const SPACE = "sp20a336356553fdc30d9b0d5c063a4a9e";
const TAB = "tbeb596e2e721dbc14fe03091eeba8cc6f";
const PANE = "p3ba4490bf6a97c1d610c0eb690fc21e3";
const PEER = "t7h";
const CWD = String.raw`C:\Users\smart\Documents\github\comtools`;

// 临时目录（测试自己建，结束后删）：taskDir 不设白名单，任意真实目录可用。
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "herdr-win-")));
const WORK = join(TMP, "work");
process.on("exit", () => {
  rmSync(TMP, { recursive: true, force: true });
  rmSync(WORK, { recursive: true, force: true });
});

const reply = (value) => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });
const remoteFail = (value, code = 1) => ({ ok: false, code, stdout: "", stderr: JSON.stringify(value), timedOut: false });

function appJson(overrides = {}, tabName = "1", extraTerminals = []) {
  const term = {
    terminal: ADDRESS,
    pane: PANE,
    status: "idle",
    app: "pi",
    name: null,
    sub_agents: [],
    ...overrides,
  };
  return { spaces: [{ id: SPACE, name: "comtools", tabs: [{ id: TAB, name: tabName, terminals: [term, ...extraTerminals] }] }] };
}

function hcGetJson(overrides = {}) {
  return {
    address: ADDRESS,
    state: "live",
    cwd: CWD,
    turn: 7,
    parent: null,
    name: null,
    labels: { "herdr.tab": TAB, "herdr.space": SPACE },
    status: { state: "idle" },
    ...overrides,
  };
}

/** mock exec：按命令与第一个参数分派，记录完整调用；tab 名随 tab.rename 更新，rename 复查才读得到新名。 */
function makeExec(overrides = {}) {
  const calls = [];
  let tabName = overrides.tabName ?? "1";
  const exec = async (cmd, args) => {
    calls.push({ cmd, args });
    const first = args[0];
    if (cmd === HERDR_APP_BIN) {
      if (first === "do" && args[1] === "tab.rename") {
        if (overrides.rename) return overrides.rename(args);
        const id = args[args.indexOf("--id") + 1];
        if (id !== TAB) return { ok: false, code: 1, stdout: "", stderr: "unknown tab", timedOut: false };
        tabName = args[args.indexOf("--name") + 1];
        return reply({ ok: true });
      }
      const extras = overrides.extraTerminals ?? [];
      return overrides.app ? overrides.app() : reply(appJson({}, tabName, extras));
    }
    if (first === "get") {
      const target = args[1];
      if (overrides.get) return overrides.get(target);
      return reply(
        target === ADDRESS ? hcGetJson() : hcGetJson({ address: target, parent: ADDRESS, name: hcName("win-a1") }),
      );
    }
    if (first === "run") {
      if (overrides.run) return overrides.run(args);
      const name = args[args.indexOf("--name") + 1];
      return reply({ address: PEER, name, parent: ADDRESS, state: "live", cwd: CWD });
    }
    if (first === "send") {
      if (overrides.send) return overrides.send();
      return reply({ ok: true });
    }
    return { ok: false, code: "ENOENT", stdout: "", stderr: "", timedOut: false };
  };
  return { exec, calls, runs: () => calls.filter((call) => call.args[0] === "run") };
}

function runtime(overrides = {}, options = {}) {
  const mock = makeExec(overrides);
  const rt = createHerdrRuntime({
    exec: mock.exec,
    env: { HC_TERMINAL_ID: ADDRESS, ...(options.env ?? {}) },
    existsFile: options.existsFile ?? (() => true),
    ...options.runtimeOptions,
  });
  return { rt, mock };
}

const DISPATCH = {
  action: "dispatch",
  role: "📊 报表",
  task: "只读报告，不要改文件。",
  taskId: "win-a1",
  taskDir: WORK,
  thinking: "low",
};

test("常量是 Windows 绝对路径，且不含 mac 路径或 /usr/bin/env", () => {
  for (const value of [HC_BIN, HERDR_APP_BIN, NODE_BIN, PEER_WRAPPER, PI_LAUNCHER]) {
    assert.match(value, /^[A-Za-z]:\\/);
    assert.ok(!value.startsWith("/"));
    assert.ok(!value.includes("/Users/panyu"));
    assert.ok(!value.includes("comtools"));
  }
  assert.equal(DEFAULT_MODEL, "magpie/group/deepseek-flash");
  assert.match(HC_BIN, /herdr-core\\hc\.exe$/);
  assert.match(HERDR_APP_BIN, /herdr-app\\herdr-app\.exe$/);
  assert.match(PEER_WRAPPER, /pi-orchestrator-herdr\\peer-launch\.mjs$/);
  assert.match(PI_LAUNCHER, /\.pi\\agent\\bin\\pi-launcher\.js$/);
});

test("工具定义只暴露固定动作，没有命令或 argv 字段", () => {
  assert.equal(TOOL_NAME, "herdr_loop");
  assert.deepEqual(parameters.properties.action.enum, ["context", "status", "dispatch", "followup", "rename"]);
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(parameters.required, ["action"]);
  const keys = Object.keys(parameters.properties).sort();
  assert.deepEqual(keys, ["action", "attemptId", "model", "name", "role", "task", "taskDir", "taskId", "terminal", "text", "thinking"]);
});

test("环境判定只认本机 hc 终端地址", () => {
  assert.equal(isHerdrSession({ HC_TERMINAL_ID: "t7g" }), true);
  assert.equal(isHerdrSession({ HC_TERMINAL_ID: "panpc/t7" }), false);
  assert.equal(isHerdrSession({}), false);
  assert.equal(isLocalAddress("t4k"), true);
  assert.equal(isLocalAddress("T4K"), false);
});

test("taskDir 任意真实可访问的绝对目录都行，不设白名单根", () => {
  assert.equal(resolveTaskDir(TMP), realpathSync(TMP));
  assert.throws(() => resolveTaskDir(String.raw`..\tasks`), /绝对路径/);
  assert.throws(() => resolveTaskDir(join(TMP, "missing")), /不存在或不可解析/);
  assert.throws(() => resolveTaskDir(""), /缺少 taskDir/);
});

test("dispatch 用固定 argv：node → 启动器 → Pi 启动器，没有 env 前缀也没有 shell", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime();
  const result = await rt.run(DISPATCH);
  assert.equal(result.ok, true, JSON.stringify(result));
  const runs = mock.runs();
  assert.equal(runs.length, 1);
  const args = runs[0].args;
  assert.equal(runs[0].cmd, HC_BIN);
  assert.deepEqual(args.slice(0, 11), [
    "run",
    "--bg",
    "--json",
    "--keep",
    "--name",
    hcName("win-a1"),
    "--cwd",
    realpathSync(WORK),
    "--parent",
    ADDRESS,
    "--",
  ]);
  assert.deepEqual(args.slice(11, 17), [NODE_BIN, PEER_WRAPPER, PI_LAUNCHER, "--auto-approve", "--name", "📊 报表"]);
  assert.deepEqual(args.slice(17, 22), ["--model", DEFAULT_MODEL, "--thinking", "low", "--"]);
  const message = args[22];
  const report = join(realpathSync(WORK), "report-win-a1.md");
  const receipt = join(realpathSync(WORK), "receipts", "win-a1-A1.json");
  assert.ok(message.startsWith("只读报告，不要改文件。"));
  assert.ok(message.includes(report));
  assert.ok(message.includes(receipt));
  assert.ok(message.includes(`hc send ${ADDRESS}`));
  assert.ok(message.includes("你是 peer"));
  assert.ok(!args.some((arg) => arg === "/usr/bin/env"));
  assert.ok(!args.some((arg) => arg.startsWith("PI_LOOP_ROLE=")));
  assert.equal(result.address, PEER);
  assert.equal(result.report, report);
  assert.equal(result.receipt, receipt);
  assert.equal(result.argv_forms.peer, "固定启动器 peer-launch.mjs 设 PI_LOOP_ROLE=peer");
  assert.equal(result.cwd, CWD);
});

test("固定启动链缺一个文件就不派发（未创建终端）", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime({}, { existsFile: (path) => path !== PEER_WRAPPER });
  const result = await rt.run(DISPATCH);
  assert.equal(result.ok, false);
  assert.equal(result.code, "spawn-failed");
  assert.equal(result.stage, "preflight");
  assert.ok(result.error.includes(PEER_WRAPPER));
  assert.equal(mock.runs().length, 0);
});

test("坐标核验：herdr-app 命中两次就停", async () => {
  mkdirSync(WORK, { recursive: true });
  const dup = {
    spaces: [
      {
        id: SPACE,
        name: "comtools",
        tabs: [{ id: TAB, name: "1", terminals: [{ terminal: ADDRESS, pane: PANE }, { terminal: ADDRESS, pane: "p2" }] }],
      },
    ],
  };
  const { rt, mock } = runtime({ app: () => reply(dup) });
  const result = await rt.run({ action: "context" });
  assert.equal(result.code, "identity-mismatch");
  assert.equal(mock.runs().length, 0);
});

test("坐标核验：herdr-app 不可用时不启动 GUI，也不派发", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime({ app: () => ({ ok: false, code: "ENOENT", stdout: "", stderr: "", timedOut: false }) });
  const result = await rt.run(DISPATCH);
  assert.equal(result.code, "app-unavailable");
  assert.equal(mock.runs().length, 0);
});

test("坐标核验：tab/space 标签不一致就停", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt } = runtime({ get: () => reply(hcGetJson({ labels: { "herdr.tab": "tb-other", "herdr.space": SPACE } })) });
  const result = await rt.run({ action: "context" });
  assert.equal(result.code, "identity-mismatch");
});

test("坐标核验：终端不是 live 就停", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt } = runtime({ get: () => reply(hcGetJson({ state: "finished" })) });
  const result = await rt.run({ action: "context" });
  assert.equal(result.code, "not-live");
});

test("创建结果未知：封锁后续 dispatch，只允许 context 对账", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime({
    run: () => remoteFail({ error: { kind: "timeout", message: "no address" } }, 124),
  });
  const first = await rt.run(DISPATCH);
  assert.equal(first.code, "status-unknown");
  const second = await rt.run(DISPATCH);
  assert.equal(second.code, "duplicate-refused");
  assert.equal(second.retryable, false);
  assert.equal(mock.runs().length, 1);
});

test("hc 明确没创建（name_taken）可以修正后重试，不算未知", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt } = runtime({ run: () => remoteFail({ error: { kind: "name_taken", message: "taken" } }, 1) });
  const result = await rt.run(DISPATCH);
  assert.equal(result.code, "precheck-failed");
  assert.equal(result.retryable, true);
});

test("run 返回的 parent/name/state 不符时按未归属封锁", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt } = runtime({
    run: (args) => reply({ address: PEER, name: args[args.indexOf("--name") + 1], parent: "t4k", state: "live" }),
  });
  const result = await rt.run(DISPATCH);
  assert.equal(result.code, "status-unknown");
  assert.equal(result.ok, false);
});

test("只登记本次确认创建的 peer：未登记的 followup 被拒", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt } = runtime();
  const result = await rt.run({ action: "followup", terminal: PEER, text: "继续" });
  assert.equal(result.code, "unregistered-peer");
});

test("followup 只对已登记 peer 发一次，并前置核对 parent 与状态", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime();
  assert.equal((await rt.run(DISPATCH)).ok, true);
  const sent = await rt.run({ action: "followup", terminal: PEER, text: "继续" });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const sends = mock.calls.filter((call) => call.args[0] === "send");
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].args, ["send", "--json", "--if", "idle", PEER, "继续"]);
});

test("followup：目标 blocked 时拒绝，不绕 --force", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime({
    get: (target) =>
      reply(
        target === ADDRESS
          ? hcGetJson()
          : hcGetJson({ address: target, parent: ADDRESS, name: hcName("win-a1"), status: { state: "blocked" } }),
      ),
  });
  assert.equal((await rt.run(DISPATCH)).ok, true);
  const result = await rt.run({ action: "followup", terminal: PEER, text: "继续" });
  assert.equal(result.code, "preflight-failed");
  assert.equal(result.state, "blocked");
  assert.equal(mock.calls.filter((call) => call.args[0] === "send").length, 0);
});

test("peer 进程只能 context/status，不能 dispatch/followup", async () => {
  mkdirSync(WORK, { recursive: true });
  const { rt, mock } = runtime({}, { env: { PI_LOOP_ROLE: "peer" } });
  const dispatch = await rt.run(DISPATCH);
  assert.equal(dispatch.code, "peer-no-dispatch");
  const followup = await rt.run({ action: "followup", terminal: PEER, text: "继续" });
  assert.equal(followup.code, "peer-no-followup");
  const context = await rt.run({ action: "context" });
  assert.equal(context.ok, true);
  assert.equal(mock.runs().length, 0);
});

test("双环境歧义：dispatch/followup 一律 ambiguous-backend，context 保留", async () => {
  mkdirSync(WORK, { recursive: true });
  const mock = makeExec();
  const rt = createHerdrRuntime({
    exec: mock.exec,
    env: { HC_TERMINAL_ID: ADDRESS },
    existsFile: () => true,
    conflict: () => true,
  });
  assert.equal((await rt.run(DISPATCH)).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "followup", terminal: PEER, text: "继续" })).code, "ambiguous-backend");
  assert.equal((await rt.run({ action: "context" })).ok, true);
  assert.equal(mock.runs().length, 0);
});

test("参数校验在核验坐标之前完成", async () => {
  const { rt, mock } = runtime();
  const cases = [
    [{ ...DISPATCH, role: "" }, "缺少 role"],
    [{ ...DISPATCH, task: "" }, "缺少 task"],
    [{ ...DISPATCH, task: "  @file.md" }, "不能以 @ 开头"],
    [{ ...DISPATCH, taskId: "有 空格" }, "taskId 只允许"],
    [{ ...DISPATCH, thinking: "medium" }, "thinking 只能是"],
    [{ ...DISPATCH, taskDir: "" }, "缺少 taskDir"],
    [{ action: "nope" }, "action 只能是"],
  ];
  for (const [input, message] of cases) {
    const result = await rt.run(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.ok(String(result.error).includes(message), `${result.error} !~ ${message}`);
  }
  assert.equal(mock.calls.length, 0);
});

test("跟进正文拒绝命令前缀与控制字符", () => {
  assert.equal(checkFollowupText("继续"), "继续");
  assert.throws(() => checkFollowupText("/orchestrator off"), /不能以/);
  assert.throws(() => checkFollowupText("@file"), /不能以/);
  assert.throws(() => checkFollowupText("a\u0007b"), /控制字符/);
  assert.throws(() => checkTask("x".repeat(8001)), /task 过长/);
  assert.equal(checkTaskId("win_a1"), "win_a1");
});

test("rename：固定 argv 改当前 tab，复查实况并同步 Pi 会话名", async () => {
  const named = [];
  const { rt, mock } = runtime({}, { runtimeOptions: { namePiSession: (name) => named.push(name) } });
  const out = await rt.run({ action: "rename", name: "🧪 派发修复", terminal: PEER });
  assert.equal(out.ok, true);
  assert.equal(out.changed, true);
  assert.equal(out.before, "1");
  assert.equal(out.tab_name, "🧪 派发修复");
  assert.equal(out.tab_id, TAB);
  assert.equal(out.shared, false);
  assert.equal(out.technical_ids_preserved, true);
  assert.deepEqual(out.pi_session, { named: true });
  assert.deepEqual(named, ["🧪 派发修复"]);

  const renameCall = mock.calls.find((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do");
  assert.deepEqual(renameCall.args, ["do", "tab.rename", "--id", TAB, "--name", "🧪 派发修复"]);
  assert.equal(renameCall.args.includes(PEER), false, "rename 不采用调用方给的 terminal");
  // 只改 tab 名：不新建 tab、不重建终端、不改技术 ID 或 space。
  for (const call of mock.calls) {
    for (const banned of ["tab.new", "space.new", "tab.kill", "terminal.kill"]) {
      assert.equal(call.args.includes(banned), false, `不应调用 ${banned}`);
    }
  }
});

test("rename：共享 tab 只改 Pi 会话名，不动 tab", async () => {
  const named = [];
  const extra = { terminal: PEER, pane: "p2", status: "idle", app: "pi", name: null, sub_agents: [] };
  const { rt, mock } = runtime({ extraTerminals: [extra] }, { runtimeOptions: { namePiSession: (name) => named.push(name) } });
  const out = await rt.run({ action: "rename", name: "🧪 共享任务" });
  assert.equal(out.ok, true);
  assert.equal(out.shared, true);
  assert.equal(out.changed, false);
  assert.equal(out.tab_name, "1", "共享 tab 保留原名");
  assert.deepEqual(named, ["🧪 共享任务"]);
  assert.equal(mock.calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[1] === "tab.rename"), false, "共享 tab 不发 tab.rename");
});

test("rename：peer、身份不符、同名、改后不符都按事实处理", async () => {
  const peer = runtime({}, { env: { PI_LOOP_ROLE: "peer" } });
  const peerOut = await peer.rt.run({ action: "rename", name: "x" });
  assert.equal(peerOut.code, "peer-no-rename");
  assert.equal(peer.mock.calls.length, 0);

  const mismatch = runtime({ app: () => reply(appJson({ pane: null })) });
  const mismatchOut = await mismatch.rt.run({ action: "rename", name: "x" });
  assert.equal(mismatchOut.code, "no-pane");
  assert.equal(mismatch.mock.calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do"), false);

  const same = runtime({ tabName: "🧪 已命名" });
  const sameOut = await same.rt.run({ action: "rename", name: "🧪 已命名" });
  assert.equal(sameOut.ok, true);
  assert.equal(sameOut.changed, false);
  assert.equal(same.mock.calls.some((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do"), false, "同名不发改名命令");

  const stale = runtime({ rename: () => reply({ ok: true }) });
  const staleOut = await stale.rt.run({ action: "rename", name: "新名" });
  assert.equal(staleOut.code, "rename-unverified");

  const failed = runtime({ rename: () => ({ ok: false, code: 1, stdout: "", stderr: "boom", timedOut: false }) });
  const failedOut = await failed.rt.run({ action: "rename", name: "新名" });
  assert.equal(failedOut.code, "rename-failed");
  assert.equal(failedOut.retryable, false);
  assert.equal(failed.mock.calls.filter((c) => c.cmd === HERDR_APP_BIN && c.args[0] === "do").length, 1, "失败不重发");
});

test("rename：名称校验失败时不调外部命令；Pi 命名失败如实回报", async () => {
  const invalid = runtime();
  for (const bad of ["", "   ", "-x", "a".repeat(61), "x\ny"]) {
    const out = await invalid.rt.run({ action: "rename", name: bad });
    assert.equal(out.code, "invalid-params", JSON.stringify(bad));
  }
  assert.equal(invalid.mock.calls.length, 0, "校验失败不调用任何外部命令");

  const failing = runtime({}, { runtimeOptions: { namePiSession: () => {
    throw new Error("no session api");
  } } });
  const out = await failing.rt.run({ action: "rename", name: "新" });
  assert.equal(out.ok, true, "tab 改名成功仍算成功");
  assert.deepEqual(out.pi_session, { named: false, error: "no session api" });
});

test("rename：checkDisplayName 拒绝控制字符、超长与旗标前缀", () => {
  assert.equal(checkDisplayName("🧪 派发修复"), "🧪 派发修复");
  assert.throws(() => checkDisplayName("x\ny"), /控制字符/);
  assert.throws(() => checkDisplayName("a".repeat(61)), /过长/);
  assert.throws(() => checkDisplayName("-x"), /旗标/);
});

test("规则段：按实际 agent dir 解析，段缺失时不猜内容", () => {
  const fakeAgent = join(TMP, "agent");
  mkdirSync(join(fakeAgent, "skills", "herdr-loop"), { recursive: true });
  const skill = join(fakeAgent, "skills", "herdr-loop", "SKILL.md");
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: fakeAgent }), fakeAgent);
  assert.equal(routingPathFor({ PI_CODING_AGENT_DIR: fakeAgent }), skill);

  clearSectionCache();
  const missing = readSection(skill, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "source-missing");

  writeFileSync(skill, `${ROUTING_BEGIN}\nWindows 用 herdr_loop dispatch。\n${ROUTING_END}\n`, "utf8");
  clearSectionCache();
  const ok = readSection(skill, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(ok.ok, true);
  assert.deepEqual(sectionLines(ok.text), ["Windows 用 herdr_loop dispatch。"]);

  assert.equal(extractSection(`${ROUTING_BEGIN}a${ROUTING_END}${ROUTING_BEGIN}b${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 1200).reason, "duplicate-begin-marker");
  assert.equal(extractSection(`${ROUTING_BEGIN}${"x".repeat(1300)}${ROUTING_END}`, ROUTING_BEGIN, ROUTING_END, 1200).ok, false);
});

test("peer 启动器：设置 PI_LOOP_ROLE=peer，argv 原样转交，不经过 shell", () => {
  const stub = join(TMP, "stub-launcher.mjs");
  writeFileSync(
    stub,
    'process.stdout.write(JSON.stringify({ role: process.env.PI_LOOP_ROLE ?? "", argv: process.argv.slice(2) }) + "\\n");\n',
    "utf8",
  );
  const out = spawnSync(
    process.execPath,
    [PEER_WRAPPER, stub, "--auto-approve", "--name", "📊 报表", "--", 'a "b" & c | d'],
    { encoding: "utf8", env: { ...process.env, PI_LOOP_ROLE: "" } },
  );
  assert.equal(out.status, 0, out.stderr);
  const parsed = JSON.parse(out.stdout.trim());
  assert.equal(parsed.role, "peer");
  assert.deepEqual(parsed.argv, ["--auto-approve", "--name", "📊 报表", "--", 'a "b" & c | d']);
});

test("peer 启动器拒绝相对路径的 Pi 启动器", () => {
  const out = spawnSync(process.execPath, [PEER_WRAPPER, "pi-launcher.js", "--version"], { encoding: "utf8" });
  assert.equal(out.status, 64);
  assert.match(out.stderr, /缺少 Pi 启动器绝对路径/);
});

test("routing 规则从 PowerShell 视角可读：段内行已去空行与标记", () => {
  const agent = join(TMP, "agent2");
  mkdirSync(join(agent, "skills", "herdr-loop"), { recursive: true });
  const skill = join(agent, "skills", "herdr-loop", "SKILL.md");
  writeFileSync(skill, `${ROUTING_BEGIN}\r\nA\r\n\r\n<!-- 注释 -->\r\nB\r\n${ROUTING_END}\r\n`, "utf8");
  clearSectionCache();
  const section = readSection(skill, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(section.ok, true);
  assert.deepEqual(sectionLines(section.text), ["A", "B"]);
});

test("skills 目录里的真实规则段可被解析（PC 部署路径，缺失则跳过）", () => {
  const real = join(agentDir(), "skills", "herdr-loop", "SKILL.md");
  if (!existsSync(real)) return;
  clearSectionCache();
  const section = readSection(real, ROUTING_BEGIN, ROUTING_END, 1200);
  assert.equal(section.ok, true, JSON.stringify(section));
  assert.ok(sectionLines(section.text).length >= 1);
});

// ---- 入口（index.ts）零副作用与规则注入：用假 ExtensionAPI 直接调用默认导出 ----
import registerHerdrExtension from "../../agent/extensions/pi-orchestrator-herdr/index.ts";

function fakeApi() {
  const tools = [];
  const handlers = new Map();
  const commands = [];
  return {
    tools,
    handlers,
    commands,
    api: {
      registerTool(tool) {
        tools.push(tool.name);
      },
      registerCommand(name) {
        commands.push(name);
      },
      on(name, handler) {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
      },
    },
  };
}

const SAVED = {};
const ENV_KEYS = ["HC_TERMINAL_ID", "PI_LOOP_ROLE", "PI_SUBAGENT_CHILD", "PI_ORCHESTRATOR_CHILD", "REX_BLOCK", "REX_SESSION", "PI_REX_SESSION", "PI_CODING_AGENT_DIR"];
function setEnv(values) {
  for (const key of ENV_KEYS) {
    if (!(key in SAVED)) SAVED[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}
process.on("exit", () => {
  for (const key of Object.keys(SAVED)) {
    if (SAVED[key] === undefined) delete process.env[key];
    else process.env[key] = SAVED[key];
  }
});

test("入口：本机 hc 终端内注册 herdr_loop 并注入技能规则行", async () => {
  const realSkill = join(agentDir(), "skills", "herdr-loop", "SKILL.md");
  if (!existsSync(realSkill)) return;
  setEnv({ HC_TERMINAL_ID: ADDRESS });
  clearSectionCache();
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, ["herdr_loop"]);
  assert.equal(fake.handlers.has("before_agent_start"), true);

  const event = { systemPromptOptions: { promptGuidelines: ["既有规则"] } };
  await fake.handlers.get("before_agent_start")[0](event, { mode: "tui" });
  const lines = event.systemPromptOptions.promptGuidelines;
  assert.equal(lines[0], "既有规则");
  const injected = lines.filter((line) => line.startsWith("pi-orchestrator[herdr-routing] "));
  assert.ok(injected.length >= 1, JSON.stringify(lines));
  assert.ok(!lines.some((line) => line.includes("选路规则不可用")), JSON.stringify(lines));
});

test("入口：普通环境（无 hc 坐标）零注册、零注入", () => {
  setEnv({});
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, []);
  assert.equal(fake.handlers.size, 0);
  assert.deepEqual(fake.commands, []);
});

test("入口：peer 进程零注册", () => {
  setEnv({ HC_TERMINAL_ID: ADDRESS, PI_LOOP_ROLE: "peer" });
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, []);
  assert.equal(fake.handlers.size, 0);
});

test("入口：子代理进程零注册", () => {
  setEnv({ HC_TERMINAL_ID: ADDRESS, PI_SUBAGENT_CHILD: "1" });
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, []);
});

test("入口：双环境歧义零注册，避免两个后端争同一派发口", () => {
  setEnv({ HC_TERMINAL_ID: ADDRESS, REX_BLOCK: "block:deadbeef" });
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, []);
  assert.equal(fake.handlers.size, 0);
});

test("入口：标记在但没有技能文件时只注入诊断行（不猜细则）", async () => {
  const emptyAgent = join(TMP, "agent-empty");
  mkdirSync(emptyAgent, { recursive: true });
  setEnv({ HC_TERMINAL_ID: ADDRESS, PI_CODING_AGENT_DIR: emptyAgent });
  clearSectionCache();
  const fake = fakeApi();
  registerHerdrExtension(fake.api);
  assert.deepEqual(fake.tools, ["herdr_loop"]);
  const event = { systemPromptOptions: { promptGuidelines: [] } };
  await fake.handlers.get("before_agent_start")[0](event, { mode: "tui" });
  const lines = event.systemPromptOptions.promptGuidelines;
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^pi-orchestrator\[herdr-routing\] Herdr 选路规则不可用（source-missing/);
});
