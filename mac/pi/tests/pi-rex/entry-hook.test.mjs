// entry-hook.test.mjs — 入口接线（离线，不启动 Pi、不调 rex）
// 运行：node --test mac/pi/tests/pi-rex/entry-hook.test.mjs
//
// 核对：Rex 环境只注册一个 rex_loop 工具 + 三个钩子（before_agent_start 注入选路规则、
// tool_result 驱动子任务自动命名、tool_call 同屏准入门）；规则注入 5 行且幂等；非原生放置的 tool_result 不动。
// （session-env 临时补齐已随 pi-subagents 0.91 上游支持 REX_BLOCK 撤除，不再有 shim 相关接线。）
import { test } from "node:test";
import assert from "node:assert/strict";

const BLOCK = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";

/** 本机子代理进程会命中入口的零副作用门控，所以先清掉这些标记。 */
function cleanEnv() {
  const saved = { ...process.env };
  for (const key of ["PI_SUBAGENT_CHILD", "PI_ORCHESTRATOR_CHILD", "PI_LOOP_ROLE", "HC_TERMINAL_ID", "PI_REX_SESSION"]) {
    delete process.env[key];
  }
  process.env.REX_BLOCK = BLOCK;
  process.env.REX_SESSION = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
  return () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  };
}

async function loadEntry() {
  const restore = cleanEnv();
  try {
    const mod = await import(`../../agent/extensions/pi-rex/index.ts?entry=${Date.now()}`);
    const events = {};
    const tools = [];
    const pi = {
      on(name, fn) {
        (events[name] ??= []).push(fn);
      },
      registerTool(tool) {
        tools.push(tool);
      },
      setSessionName() {},
    };
    const runtime = mod.default(pi);
    return { tools, events, runtime };
  } finally {
    restore();
  }
}

test("入口：只注册 rex_loop 与三个钩子，选路规则 5 行且幂等", async () => {
  const { tools, events } = await loadEntry();
  assert.deepEqual(tools.map((t) => t.name), ["rex_loop"]);
  assert.deepEqual(Object.keys(events).sort(), ["before_agent_start", "tool_call", "tool_result"]);

  const lines = [];
  const event = { systemPromptOptions: { promptGuidelines: lines } };
  await events.before_agent_start[0](event, { mode: "interactive" });
  assert.equal(lines.length, 5);
  assert.equal(lines.every((line) => line.startsWith("pi-orchestrator[rex-routing] ")), true);
  assert.equal(lines.every((line) => line.length <= 200), true);

  // 重复调用不重复注入
  await events.before_agent_start[0](event, { mode: "interactive" });
  assert.equal(lines.length, 5);
});

test("入口：非 Rex 环境与子代理进程零副作用", async () => {
  const restore = cleanEnv();
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  try {
    const mod = await import(`../../agent/extensions/pi-rex/index.ts?entry=${Date.now()}`);
    const tools = [];
    const events = [];
    mod.default({ on: (name) => events.push(name), registerTool: (t) => tools.push(t.name) });
    assert.deepEqual(tools, []);
    assert.deepEqual(events, []);
  } finally {
    restore();
  }
});

test("入口：tool_result 钩子对后台派发与非 subagent 工具不动，也不抛错", async () => {
  const { events } = await loadEntry();
  const handler = events.tool_result[0];
  for (const [toolName, input] of [
    ["bash", { command: "ls" }],
    ["subagent", { async: true, agent: "worker" }],
    ["subagent", { async: true, options: { machine: "herdr-box" } }],
  ]) {
    await handler({ toolName, input, details: { runId: "0bb0558e-aaaa-4bbb-8ccc-dddddddddddd_44a12022baa865eb" } });
  }
  // 本机原生放置但 run 未登记：只进有界等待，不抛错、不改任何东西
  await handler({
    toolName: "subagent",
    input: { async: true, label: "巡检", options: { machine: "local" } },
    details: { runId: "0bb0558e-aaaa-4bbb-8ccc-dddddddddddd_44a12022baa865eb" },
  });
  assert.ok(true);
});
