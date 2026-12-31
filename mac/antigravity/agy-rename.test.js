"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { checkDisplayName, checkSubagentGuard, runRename } = require("./agy-rename");

test("checkDisplayName normalizes spaces and rejects invalid input", () => {
  assert.equal(checkDisplayName("  🔍  测试  任务  "), "🔍 测试 任务");
  assert.throws(() => checkDisplayName(""), /缺少任务名称/);
  assert.throws(() => checkDisplayName("line1\nline2"), /控制字符/);
  assert.throws(() => checkDisplayName("a".repeat(61)), /超过 60 字符/);
});

test("checkSubagentGuard blocks AGY subagent and Pi child/peer", () => {
  assert.equal(
    checkSubagentGuard({
      ANTIGRAVITY_CONVERSATION_ID: "aaa",
      ANTIGRAVITY_ROOT_CONVERSATION_ID: "aaa",
    }),
    null
  );
  assert.match(
    checkSubagentGuard({
      ANTIGRAVITY_CONVERSATION_ID: "sub-1",
      ANTIGRAVITY_ROOT_CONVERSATION_ID: "root-1",
    }),
    /子代理/
  );
  assert.match(checkSubagentGuard({ PI_SUBAGENT_CHILD: "1" }), /子代理/);
  assert.match(checkSubagentGuard({ PI_LOOP_ROLE: "peer" }), /peer/);
});

test("runRename updates AGY + Rex tab and verifies post-state", async () => {
  const rexCalls = [];
  let windowLabel = "old-tab";
  const exec = (_bin, args) => {
    rexCalls.push(args);
    if (args[0] === "whoami") {
      return {
        ok: true,
        stdout: JSON.stringify({
          session_id: "session:11111111-1111-1111-1111-111111111111",
          window_id: "window:22222222-2222-2222-2222-222222222222",
          block_id: "block:33333333-3333-3333-3333-333333333333",
        }),
      };
    }
    if (args[0] === "window" && args[1] === "inspect") {
      return { ok: true, stdout: JSON.stringify({ label: windowLabel }) };
    }
    if (args[0] === "window" && args[1] === "rename") {
      windowLabel = args[5];
      return { ok: true, stdout: "" };
    }
    return { ok: false, stderr: `unexpected: ${args.join(" ")}` };
  };

  let httpCalled = false;
  const httpPost = async (hostname, port, reqPath, headers, body) => {
    httpCalled = true;
    assert.equal(hostname, "localhost");
    assert.equal(port, 59958);
    assert.equal(reqPath, "/product.v1.ConversationService/UpdateConversation");
    assert.equal(headers["x-antigravity-csrf-token"], "tok");
    const parsed = JSON.parse(body);
    return { ok: true, statusCode: 200, body: JSON.stringify({ annotations: { title: parsed.annotations.title } }) };
  };

  const res = await runRename(
    ["🔍 测试改名"],
    {
      ANTIGRAVITY_LS_ADDRESS: "localhost:59958",
      ANTIGRAVITY_CSRF_TOKEN: "tok",
      ANTIGRAVITY_CONVERSATION_ID: "conv-1",
      ANTIGRAVITY_ROOT_CONVERSATION_ID: "conv-1",
      REX_BLOCK: "block:33333333-3333-3333-3333-333333333333",
    },
    { exec, httpPost }
  );

  assert.equal(res.exitCode, 0);
  assert.equal(httpCalled, true);
  assert.equal(res.output.channels.agy.status, "ok");
  assert.equal(res.output.channels.rex.status, "ok");
  assert.equal(res.output.channels.herdr.status, "skipped");
  assert.equal(
    rexCalls.some((a) => a[0] === "session" && a[1] === "rename"),
    false
  );
});

test("runRename refuses Rex rename when whoami block mismatches REX_BLOCK", async () => {
  const exec = () => ({
    ok: true,
    stdout: JSON.stringify({
      session_id: "session:11111111-1111-1111-1111-111111111111",
      window_id: "window:22222222-2222-2222-2222-222222222222",
      block_id: "block:99999999-9999-9999-9999-999999999999",
    }),
  });
  const res = await runRename(
    ["🔍 核验不一致"],
    { REX_BLOCK: "block:33333333-3333-3333-3333-333333333333" },
    { exec }
  );
  assert.equal(res.exitCode, 1);
  assert.equal(res.output.channels.rex.status, "error");
  assert.match(res.output.channels.rex.detail, /不一致/);
});

test("runRename skips shared Herdr tab rename while still updating hc label", async () => {
  const calls = [];
  const exec = (bin, args) => {
    calls.push([bin, args]);
    if (args[0] === "ls") {
      return {
        ok: true,
        stdout: JSON.stringify({
          spaces: [
            {
              tabs: [
                {
                  id: "tab-1",
                  name: "Shared Tab",
                  terminals: [{ terminal: "t1a" }, { terminal: "t2b" }],
                },
              ],
            },
          ],
        }),
      };
    }
    if (args[0] === "label") return { ok: true, stdout: "" };
    return { ok: false, stderr: "unexpected" };
  };

  const res = await runRename(["🔍 共享测试"], { HC_TERMINAL_ID: "t1a" }, { exec });
  assert.equal(res.exitCode, 0);
  assert.equal(res.output.channels.herdr.tab, "skipped-shared");
  assert.equal(
    calls.some(([, a]) => a[0] === "do" && a[1] === "tab.rename"),
    false
  );
});
