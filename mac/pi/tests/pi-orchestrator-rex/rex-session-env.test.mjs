// rex-session-env.test.mjs — session-env.ts 的离线测试（模型 A1）
// 运行：node --test mac/pi/tests/pi-orchestrator-rex/rex-session-env.test.mjs
//
// 规则：只有“主 Pi + Rex 环境 + 合法 REX_BLOCK + REX_SESSION 缺失”才补；
// 不覆盖已有值、不碰 Herdr、失败不写、诊断不带 argv。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  applyRexSession,
  shimDiagnostic,
  shimSkipReason,
  inspectArgs,
  resolveRexBin,
  SHIM_ENV,
} from "../../agent/extensions/pi-orchestrator-rex/session-env.ts";

const SESSION = "session:01a1ced6-842f-7d69-9f8f-c2b8670c357e";
const BLOCK = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
const WINDOW = "window:01a2736d-1df1-7ab4-bc4f-7bca096dee5a";
const SERVER = "unix:///Users/panyu/Library/Application%20Support/rex/server.sock";

/** 主 Pi + Rex 的基线环境；每个用例只覆盖差异字段。 */
function baseEnv(extra = {}) {
  return { REX_BLOCK: BLOCK, REX_SERVER: SERVER, ...extra };
}

function okRun(stdout, spy) {
  return (bin, args, opts) => {
    spy?.push({ bin, args, opts });
    return { status: 0, stdout, stderr: "" };
  };
}

const inspectJson = (overrides = {}) =>
  JSON.stringify({ session_id: SESSION, block: { block_id: BLOCK, window_id: WINDOW, ...overrides } });

test("无 REX_BLOCK：跳过且不执行 rex", () => {
  const calls = [];
  const env = { REX_SERVER: SERVER };
  assert.equal(shimSkipReason(env), "no-rex-block");
  const result = applyRexSession(env, okRun("{}", calls));
  assert.deepEqual(result, { ok: true, applied: false, skip: "no-rex-block" });
  assert.equal(calls.length, 0);
  assert.equal(env.REX_SESSION, undefined);
});

test("REX_BLOCK 不是完整 ID：跳过（不接受短 ID / 猜测）", () => {
  for (const block of ["01a2736d-1dcf-7449-93d0-a6e8cc8930f7", "block:abc", " "]) {
    const env = baseEnv({ REX_BLOCK: block });
    assert.equal(shimSkipReason(env), "no-rex-block", block);
    assert.equal(applyRexSession(env, okRun(inspectJson())).applied, false);
    assert.equal(env.REX_SESSION, undefined);
  }
});

test("子代理 / 后台 runner / peer：跳过，不补也不覆盖", () => {
  for (const extra of [
    { PI_SUBAGENT_CHILD: "1" },
    { PI_ORCHESTRATOR_CHILD: "1" },
    { PI_ASYNC_NATIVE_RUNNER: "1" },
    { PI_LOOP_ROLE: "peer" },
  ]) {
    const calls = [];
    const env = baseEnv(extra);
    assert.equal(shimSkipReason(env), "not-main-pi", JSON.stringify(extra));
    const result = applyRexSession(env, okRun(inspectJson(), calls));
    assert.equal(result.applied, false);
    assert.equal(calls.length, 0);
    assert.equal(env.REX_SESSION, undefined);
  }
  // PI_LOOP_ROLE=main 不是“非主 Pi”的证据，照常补齐。
  assert.equal(shimSkipReason(baseEnv({ PI_LOOP_ROLE: "main" })), null);
});

test("Herdr pane：跳过（Herdr 在 pi-subagents 的 local 里优先）", () => {
  const env = baseEnv({ HERDR_ENV: "1", HERDR_PANE_ID: "pane-7" });
  assert.equal(shimSkipReason(env), "herdr-pane");
  assert.equal(applyRexSession(env, okRun(inspectJson())).applied, false);
  // 只有其中一个时不当作 Herdr pane。
  assert.equal(shimSkipReason(baseEnv({ HERDR_ENV: "1" })), null);
  assert.equal(shimSkipReason(baseEnv({ HERDR_PANE_ID: "pane-7" })), null);
});

test("已有非空 REX_SESSION：不覆盖、不执行", () => {
  const calls = [];
  const existing = "session:01a1cf41-c9f5-7b17-8916-d696304e42b0";
  const env = baseEnv({ REX_SESSION: existing });
  assert.equal(shimSkipReason(env), "already-set");
  const result = applyRexSession(env, okRun(inspectJson(), calls));
  assert.equal(result.applied, false);
  assert.equal(calls.length, 0);
  assert.equal(env.REX_SESSION, existing);
  // 空白值不算“已有”。
  assert.equal(shimSkipReason(baseEnv({ REX_SESSION: "  " })), null);
});

test("开关 PI_ORCHESTRATOR_REX_SESSION_SHIM=off 关闭补齐", () => {
  for (const flag of ["off", "0", "false", "OFF"]) {
    const env = baseEnv({ [SHIM_ENV]: flag });
    assert.equal(shimSkipReason(env), "disabled", flag);
    assert.equal(applyRexSession(env, okRun(inspectJson())).applied, false);
    assert.equal(env.REX_SESSION, undefined);
  }
  assert.equal(shimSkipReason(baseEnv({ [SHIM_ENV]: "on" })), null);
});

test("成功：一次只读调用、固定 argv、只写 REX_SESSION", () => {
  const calls = [];
  const env = baseEnv();
  const result = applyRexSession(env, okRun(inspectJson(), calls));
  assert.deepEqual(result, { ok: true, applied: true, session: SESSION });
  assert.equal(env.REX_SESSION, SESSION);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.args[0], "--autostart=false");
  assert.deepEqual(call.args.slice(0, 2), ["--autostart=false", "-S"]);
  assert.equal(call.args[2], SERVER);
  assert.deepEqual(call.args.slice(3), ["block", "inspect", BLOCK, "--json"]);
  assert.equal(call.opts.timeout, 3000);
  assert.ok(call.opts.maxBuffer >= 1024 * 1024);
  // 不含任何写命令（window new / send / kill / block close）。
  const joined = call.args.join(" ");
  for (const forbidden of ["window", "send", "kill", "close", "new", "focus", "split"]) {
    assert.ok(!joined.includes(forbidden), `argv 不应包含 ${forbidden}`);
  }
});

test("没有 REX_SERVER 时不带 -S", () => {
  assert.deepEqual(inspectArgs(BLOCK), ["--autostart=false", "block", "inspect", BLOCK, "--json"]);
  const calls = [];
  applyRexSession({ REX_BLOCK: BLOCK }, okRun(inspectJson(), calls));
  assert.ok(!calls[0].args.includes("-S"));
});

test("幂等：成功后再次调用跳过，不重复执行", () => {
  const calls = [];
  const env = baseEnv();
  const run = okRun(inspectJson(), calls);
  assert.equal(applyRexSession(env, run).applied, true);
  const again = applyRexSession(env, run);
  assert.deepEqual(again, { ok: true, applied: false, skip: "already-set" });
  assert.equal(calls.length, 1);
  assert.equal(env.REX_SESSION, SESSION);
});

test("block 不匹配：不写，报 block-mismatch", () => {
  const env = baseEnv();
  const result = applyRexSession(env, okRun(inspectJson({ block_id: "block:01a2ffff-0000-7000-8000-000000000001" })));
  assert.equal(result.ok, false);
  assert.equal(result.code, "block-mismatch");
  assert.equal(env.REX_SESSION, undefined);
});

test("session_id 非法或缺失：不写", () => {
  for (const session of ["", "01a1ced6-842f-7d69-9f8f-c2b8670c357e", "session:abc", undefined]) {
    const env = baseEnv();
    const result = applyRexSession(env, okRun(JSON.stringify({ session_id: session, block: { block_id: BLOCK, window_id: WINDOW } })));
    assert.equal(result.ok, false);
    assert.equal(result.code, "session-invalid", String(session));
    assert.equal(env.REX_SESSION, undefined);
  }
});

test("window_id 非法：不写", () => {
  const env = baseEnv();
  const result = applyRexSession(env, okRun(inspectJson({ window_id: "window:abc" })));
  assert.equal(result.ok, false);
  assert.equal(result.code, "window-invalid");
  assert.equal(env.REX_SESSION, undefined);
});

test("rex 退出码 3 / 4：不写，诊断只带退出码与第一行 stderr", () => {
  for (const status of [3, 4]) {
    const env = baseEnv();
    const result = applyRexSession(env, () => ({ status, stdout: "", stderr: "target gone\r\nstack line 2" }));
    assert.equal(result.code, "rex-exit");
    assert.ok(result.error.includes(String(status)));
    assert.ok(!result.error.includes("line 2"));
    assert.equal(env.REX_SESSION, undefined);
  }
});

test("超时 / 找不到 rex / 非 JSON：不写", () => {
  const timeoutEnv = baseEnv();
  const timeout = applyRexSession(timeoutEnv, () => ({ status: null, stdout: "", stderr: "", timedOut: true }));
  assert.equal(timeout.code, "rex-timeout");
  assert.equal(timeoutEnv.REX_SESSION, undefined);

  const missingEnv = baseEnv();
  const missing = applyRexSession(missingEnv, () => ({ status: null, stdout: "", stderr: "", error: "ENOENT" }));
  assert.equal(missing.code, "rex-missing");
  assert.equal(missingEnv.REX_SESSION, undefined);

  const badEnv = baseEnv();
  const bad = applyRexSession(badEnv, okRun("not json"));
  assert.equal(bad.code, "bad-json");
  assert.equal(badEnv.REX_SESSION, undefined);
});

test("诊断：成功为 null；失败一行、含 code、不含 block 与 argv", () => {
  assert.equal(shimDiagnostic({ ok: true, applied: true, session: SESSION }), null);
  assert.equal(shimDiagnostic({ ok: true, applied: false, skip: "already-set" }), null);
  const env = baseEnv();
  const failed = shimDiagnostic(applyRexSession(env, () => ({ status: 4, stdout: "", stderr: "unreachable" })));
  assert.ok(failed.startsWith("[pi-orchestrator-rex] 未补 REX_SESSION（rex-exit）"));
  assert.ok(!failed.includes(BLOCK));
  assert.ok(!failed.includes(SERVER));
  assert.ok(!failed.includes("--autostart"));
  assert.ok(!failed.includes("--json"));
});

test("rex 路径：$REX_BIN_DIR/rex 优先，否则 PATH 上的 rex", () => {
  assert.equal(resolveRexBin({ REX_BIN_DIR: "/opt/rex/bin" }), "/opt/rex/bin/rex");
  assert.equal(resolveRexBin({}), "rex");
  assert.equal(resolveRexBin({ REX_BIN_DIR: "  " }), "rex");
});

// 真实只读查询：只在本机有 rex 且有合法 REX_BLOCK 时执行；不做任何写入或窗格操作。
const realRex = spawnSync("rex", ["--help"], { encoding: "utf8", timeout: 5000, env: process.env });
const realBlock = String(process.env.REX_BLOCK ?? "").trim();

test("真实 rex 只读核实：补齐值合法且可被子进程继承", { skip: realRex.error || !/^block:[0-9a-fA-F-]{36}$/.test(realBlock) ? "本机无 rex 或无 REX_BLOCK" : false }, () => {
  // 用当前真实环境，但改成“主 Pi”并强制 REX_SESSION 缺失，走补齐路径（不依赖本机是否已给）。
  // 测试自身可能跑在子代理里，所以先去掉执行侧标记；门控本身由上面的单元用例覆盖。
  const env = { ...process.env, REX_BLOCK: realBlock };
  for (const name of ["REX_SESSION", "PI_SUBAGENT_CHILD", "PI_ORCHESTRATOR_CHILD", "PI_ASYNC_NATIVE_RUNNER", "PI_LOOP_ROLE", "HERDR_ENV", "HERDR_PANE_ID"]) delete env[name];
  const result = applyRexSession(env);
  assert.equal(result.ok, true);
  assert.equal(result.applied, true, "应在真实 Rex 终端里补齐");
  assert.match(result.session, /^session:[0-9a-fA-F-]{36}$/);

  // 子进程继承：写进真实 process.env 后，用不带 env 参数的 spawn 核对子进程读到的值。
  const saved = process.env.REX_SESSION;
  process.env.REX_SESSION = env.REX_SESSION;
  try {
    const child = spawnSync("/usr/bin/env", [], { encoding: "utf8", timeout: 5000 });
    assert.equal(child.status, 0);
    assert.ok(child.stdout.split("\n").includes(`REX_SESSION=${env.REX_SESSION}`));
  } finally {
    if (saved === undefined) delete process.env.REX_SESSION;
    else process.env.REX_SESSION = saved;
  }
});

test("桥子进程：入口不补环境，也不注册 rex_loop", async () => {
  const { isPlacedBridgeChild } = await import("../../agent/extensions/pi-orchestrator-rex/index.ts");
  assert.equal(isPlacedBridgeChild({ PI_SUBAGENTS_HERDR_BRIDGE: "1" }), true);
  assert.equal(isPlacedBridgeChild({}), false);
  assert.equal(isPlacedBridgeChild({ PI_SUBAGENTS_HERDR_BRIDGE: "0" }), false);
  // 补齐层同样跳过（桥子进程的工具集与坐标归上游桥）。
  const env = baseEnv({ PI_SUBAGENTS_HERDR_BRIDGE: "1" });
  assert.equal(shimSkipReason(env), "placed-child");
  assert.equal(applyRexSession(env, okRun(inspectJson())).applied, false);
  assert.equal(env.REX_SESSION, undefined);
});
