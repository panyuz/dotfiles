// consent-gate.test.mjs — 同屏准入门（离线，不启动 Pi、不调 rex、不碰窗口）
// 运行：node --test mac/pi/tests/pi-rex/consent-gate.test.mjs
//
// 核对：machine:"local" 的可见放置默认拒绝；普通后台与管理动作放行；rex_loop enable/disable
// 显式开关本 tab；状态按「Pi session + Rex session+window+主 block」复合隔离，多 tab 互不影响；
// peer 不能变更状态；enable/disable 不做任何布局操作；入口接线注册 tool_call 门。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createConsentStore, consentKey, readSessionId } from "../../agent/extensions/pi-rex/consent.ts";
import { createRexRuntime, GATED_LAUNCH_TOOLS, parameters } from "../../agent/extensions/pi-rex/rex.ts";

const SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
const SESSION_B = "session:01a1cf41-c9f5-7b17-8916-d696304e42b9";
const WINDOW_A = "window:01a2736d-1df1-7ab4-bc4f-7bca096dee5a";
const WINDOW_B = "window:01a2747f-f9a2-747a-906a-e96681c96389";
const BLOCK_A = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
const BLOCK_B = "block:01a2747f-f996-7f1a-b775-bcf35efd9f52";

/** tab 坐标（rex-context.mjs 的核验输出形状）。 */
function tabCoords(over = {}) {
  return {
    ok: true,
    session_id: SESSION,
    window_id: WINDOW_A,
    block_id: BLOCK_A,
    session_label: "writ",
    window_label: "🛠 tabA",
    focused_block_id: BLOCK_A,
    layers: [],
    ...over,
  };
}

/** 只答 rex-context.mjs 与 program_status 的 mock exec；记录每次调用供断言。 */
function tabExec(coords = tabCoords(), execCalls) {
  const calls = execCalls ?? [];
  const fn = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if ((args[0] ?? "").endsWith("rex-context.mjs")) {
      return { ok: true, stdout: JSON.stringify(coords) };
    }
    if (args.slice(1, 5).includes("com.superlogical.terminal.program_status")) {
      return { ok: true, stdout: JSON.stringify({ records: [{ app: "pi", state: "idle", msg: null }] }) };
    }
    return { ok: false, code: 1, detail: `unexpected: ${args.join(" ")}`, timedOut: false };
  };
  return { fn, calls };
}

/** ctx：只带 sessionManager.getSessionId（准入路径不读 branch）。 */
function ctxFor(sessionId) {
  return { sessionManager: { getSessionId: () => sessionId, getBranch: () => [] } };
}

const LOCAL_SUBAGENT = { agent: "worker", task: "做事", async: true, options: { machine: "local" } };
const BACKGROUND_SUBAGENT = { agent: "worker", task: "做事", async: true };
const LOCAL_WORKFLOW = { script: "return 1;", async: true, options: { machine: "local" } };

function runtimeWith({ coords = tabCoords(), env = {}, store } = {}) {
  const { fn, calls } = tabExec(coords);
  // REX_BLOCK 跟随本 tab 主 block（每个 Rex tab 是独立进程，各自有自己的 REX_BLOCK）。
  const runtime = createRexRuntime({ exec: fn, env: { REX_BLOCK: coords.block_id ?? "", ...env }, scriptDir: "/scripts", consent: store });
  return { runtime, calls };
}

test("consentKey：任一分量缺失即空键（fail-closed），完整分量生成稳定复合键", () => {
  const full = { piSessionId: SESSION, rexSessionId: SESSION, rexWindowId: WINDOW_A, rexBlockId: BLOCK_A };
  assert.equal(consentKey(full).length > 0, true);
  for (const missing of ["piSessionId", "rexSessionId", "rexWindowId", "rexBlockId"]) {
    assert.equal(consentKey({ ...full, [missing]: "" }), "");
    assert.equal(consentKey({ ...full, [missing]: undefined }), "");
  }
  // 同一分量的两个 tab 键不同；同 tab 重复计算键稳定。
  assert.notEqual(consentKey(full), consentKey({ ...full, rexWindowId: WINDOW_B, rexBlockId: BLOCK_B }));
  assert.equal(consentKey(full), consentKey(full));
});

test("readSessionId：ctx 缺 sessionManager / getSessionId / 抛错时返回空", () => {
  assert.equal(readSessionId(undefined), "");
  assert.equal(readSessionId({}), "");
  assert.equal(readSessionId({ sessionManager: {} }), "");
  assert.equal(readSessionId({ sessionManager: { getSessionId: () => "" } }), "");
  assert.equal(
    readSessionId({
      sessionManager: {
        getSessionId() {
          throw new Error("boom");
        },
      },
    }),
    "",
  );
  assert.equal(readSessionId(ctxFor(SESSION)), SESSION);
});

test("默认关闭：machine:local 被拒，错误写明启用方法，且零 exec 快速拒绝", async () => {
  const { runtime, calls } = runtimeWith();
  const out = await runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION));
  assert.deepEqual(out && Object.keys(out), ["block", "reason"]);
  assert.match(out.reason, /同屏未启用/);
  assert.match(out.reason, /enable/);
  assert.match(out.reason, /machine.*local/);
  assert.equal(calls.length, 0); // store 为空时不跑坐标探测
});

test("普通后台派发与管理动作不受门控影响", async () => {
  const { runtime, calls } = runtimeWith();
  assert.equal(await runtime.guard("subagent", BACKGROUND_SUBAGENT, ctxFor(SESSION)), undefined);
  assert.equal(await runtime.guard("subagent", { async: true, options: { machine: "herdr-box" } }, ctxFor(SESSION)), undefined);
  assert.equal(await runtime.guard("subagent", { action: "status", id: "r1" }, ctxFor(SESSION)), undefined);
  assert.equal(await runtime.guard("subagent_status", { id: "r1" }, ctxFor(SESSION)), undefined);
  // subagent_launch 入参没有 machine 字段（0.91 schema）：workflow 内部审批不在此拦
  assert.equal(await runtime.guard("subagent_launch", { workflowRunId: "wf", key: "a" }, ctxFor(SESSION)), undefined);
  assert.equal(await runtime.guard("bash", { command: "ls" }, ctxFor(SESSION)), undefined);
  assert.equal(calls.length, 0);
});

test("enable 后本 tab machine:local 放行；回报“同屏已启用”；enable 只读坐标不做布局", async () => {
  const { runtime, calls } = runtimeWith();
  const out = await runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  assert.equal(out.ok, true);
  assert.equal(out.message, "同屏已启用");
  assert.equal(out.consent, true);
  assert.equal(out.block_id, BLOCK_A);
  assert.deepEqual(calls.map((c) => String(c[1] ?? "").split("/").pop()), ["rex-context.mjs"]); // 只跑坐标脚本
  assert.equal(await runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION)), undefined);
  assert.equal(await runtime.guard("subagent_workflow", LOCAL_WORKFLOW, ctxFor(SESSION)), undefined);
});

test("disable 后本 tab machine:local 重新被拒；回报“同屏已关闭”", async () => {
  const { runtime } = runtimeWith();
  await runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  const out = await runtime.run({ action: "disable" }, { ctx: ctxFor(SESSION) });
  assert.equal(out.ok, true);
  assert.equal(out.message, "同屏已关闭");
  assert.equal(out.changed, true);
  const gate = await runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION));
  assert.equal(gate?.block, true);
});

test("workflow 顶层 options.machine:'local' 同样门控；tasks[] 无 machine 字段不误伤", async () => {
  const { runtime } = runtimeWith();
  const gate = await runtime.guard("subagent_workflow", LOCAL_WORKFLOW, ctxFor(SESSION));
  assert.equal(gate?.block, true);
  assert.match(gate.reason, /subagent_workflow/);
  // 结构化 tasks[] 的 schema 没有 machine 字段，不命中
  assert.equal(await runtime.guard("subagent", { tasks: [{ agent: "a", task: "t" }], async: true }, ctxFor(SESSION)), undefined);
  await runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  assert.equal(await runtime.guard("subagent_workflow", LOCAL_WORKFLOW, ctxFor(SESSION)), undefined);
});

test("跨 tab 隔离：同 store 下 tab A enable，tab B 仍默认关闭；disable 只影响本 tab", async () => {
  const store = createConsentStore();
  const tabA = runtimeWith({ coords: tabCoords(), store });
  const tabB = runtimeWith({ coords: tabCoords({ window_id: WINDOW_B, block_id: BLOCK_B, window_label: "tabB" }), store });
  // 同一 Pi session、不同 Rex window+主 block：两个 tab 互不影响
  const ctxA = ctxFor(SESSION);
  const ctxB = ctxFor(SESSION);
  await tabA.runtime.run({ action: "enable" }, { ctx: ctxA });
  assert.equal(await tabA.runtime.guard("subagent", LOCAL_SUBAGENT, ctxA), undefined);
  const gateB = await tabB.runtime.guard("subagent", LOCAL_SUBAGENT, ctxB);
  assert.equal(gateB?.block, true);
  assert.match(gateB.reason, /同屏未启用/);
  // tab B 自己 enable 后放行；tab A disable 后只有 tab A 被拒
  await tabB.runtime.run({ action: "enable" }, { ctx: ctxB });
  assert.equal(await tabB.runtime.guard("subagent", LOCAL_SUBAGENT, ctxB), undefined);
  await tabA.runtime.run({ action: "disable" }, { ctx: ctxA });
  assert.equal((await tabA.runtime.guard("subagent", LOCAL_SUBAGENT, ctxA))?.block, true);
  assert.equal(await tabB.runtime.guard("subagent", LOCAL_SUBAGENT, ctxB), undefined);
  // 反向：不同 Pi session、相同 Rex 坐标也隔不开——键必须四元组齐全才放行
  const store2 = createConsentStore();
  const single = runtimeWith({ store: store2 });
  await single.runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  assert.equal((await single.runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION_B)))?.block, true);
});

test("enable/disable 在坐标核验失败时拒绝且不改状态；guard 读不到坐标时 fail-closed", async () => {
  const { runtime } = runtimeWith({ coords: tabCoords({ ok: false }) });
  const out = await runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  assert.equal(out.ok, false);
  assert.match(String(out.error), /Rex 坐标/);
  const gate = await runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION));
  assert.equal(gate?.block, true);
  const off = await runtime.run({ action: "disable" }, { ctx: ctxFor(SESSION) });
  assert.equal(off.ok, false);
  // 坐标正常但 ctx 没有 Pi session id：enable/disable 与 guard 都拒绝
  const { runtime: rt2 } = runtimeWith();
  assert.equal((await rt2.run({ action: "enable" }, { ctx: {} })).ok, false);
  assert.equal((await rt2.run({ action: "disable" }, { ctx: {} })).ok, false);
  assert.equal((await rt2.guard("subagent", LOCAL_SUBAGENT, {}))?.block, true);
});

test("peer 不能变更准入状态（兜底拒绝，状态保持关闭）", async () => {
  const { runtime } = runtimeWith({ env: { PI_LOOP_ROLE: "peer" } });
  for (const action of ["enable", "disable"]) {
    const out = await runtime.run({ action }, { ctx: ctxFor(SESSION) });
    assert.equal(out.ok, false);
    assert.equal(out.code, "peer-no-consent");
  }
  assert.equal((await runtime.guard("subagent", LOCAL_SUBAGENT, ctxFor(SESSION)))?.block, true);
});

test("status 只读展示准入状态（disabled → enabled → disabled），不改状态", async () => {
  const { runtime, calls } = runtimeWith();
  assert.equal((await runtime.run({ action: "status" }, { ctx: ctxFor(SESSION) })).same_screen, "disabled");
  await runtime.run({ action: "enable" }, { ctx: ctxFor(SESSION) });
  assert.equal((await runtime.run({ action: "status" }, { ctx: ctxFor(SESSION) })).same_screen, "enabled");
  await runtime.run({ action: "disable" }, { ctx: ctxFor(SESSION) });
  assert.equal((await runtime.run({ action: "status" }, { ctx: ctxFor(SESSION) })).same_screen, "disabled");
  // status 不写状态：除坐标与 program_status 探测外没有其它调用
  assert.equal(calls.some((c) => String(c.join(" ")).includes("window rename")), false);
});

test("工具参数与门控工具集：action 枚举含 enable/disable，门控覆盖三个派发工具", () => {
  assert.deepEqual([...parameters.properties.action.enum], ["context", "status", "rename", "layout", "enable", "disable"]);
  assert.deepEqual([...GATED_LAUNCH_TOOLS], ["subagent", "subagent_launch", "subagent_workflow"]);
});

test("入口接线：tool_call 准入门已注册，默认拒绝 machine:local，后台放行", async () => {
  const saved = { ...process.env };
  for (const key of ["PI_SUBAGENT_CHILD", "PI_ORCHESTRATOR_CHILD", "PI_LOOP_ROLE", "HC_TERMINAL_ID", "PI_REX_SESSION"]) delete process.env[key];
  process.env.REX_BLOCK = BLOCK_A;
  try {
    const mod = await import(`../../agent/extensions/pi-rex/index.ts?consent=${Date.now()}`);
    const events = {};
    mod.default({ on(name, fn) { (events[name] ??= []).push(fn); }, registerTool() {}, setSessionName() {} });
    assert.deepEqual(Object.keys(events).sort(), ["before_agent_start", "tool_call", "tool_result"]);
    const gate = events.tool_call[0];
    const blocked = await gate({ toolName: "subagent", input: LOCAL_SUBAGENT }, ctxFor(SESSION));
    assert.equal(blocked?.block, true);
    assert.match(blocked.reason, /同屏未启用/);
    assert.equal(await gate({ toolName: "subagent", input: BACKGROUND_SUBAGENT }, ctxFor(SESSION)), undefined);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
