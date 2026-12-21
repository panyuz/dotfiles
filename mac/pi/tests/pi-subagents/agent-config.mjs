/**
 * 三角色（scout / worker / recorder）配置解析回归（Node，离线）。
 *
 * 只读真实 Pi 用户配置与已安装的 pi-subagents 解析器：不启动 Pi、不派发子代理、
 * 不发 API、不执行命令。用 pi-subagents 自己的 discoverAgents 解析，保证测的是
 * 实际生效的定义（settings 覆盖 + 用户 agent 文件 + builtin），不是本测试的猜测。
 *
 * 运行：node --test mac/pi/tests/pi-subagents/agent-config.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const PKG = process.env.PI_SUBAGENTS_PKG ?? join(AGENT_DIR, "npm", "node_modules", "pi-subagents");
const SETTINGS = join(AGENT_DIR, "settings.json");
const DISCOVERY = join(PKG, "src", "agents", "agents.js");

/** pi-subagents docs/agents.md 列出的 agentOverrides 支持字段。 */
const SUPPORTED_OVERRIDE_FIELDS = new Set([
  "description",
  "advertise",
  "machine",
  "output",
  "outputMode",
  "defaultReads",
  "model",
  "defaultProvider",
  "thinking",
  "systemPromptMode",
  "inheritProjectContext",
  "inheritGlobalContext",
  "inheritSkills",
  "defaultContext",
  "acceptanceRole",
  "disabled",
  "skills",
  "tools",
  "systemPrompt",
]);

/** 主角色集合：新增角色属扩大编排面，必须有明确授权。 */
const ROLES = ["scout", "worker", "recorder"];

/** 子代理不得再派发：递归工具名不进任何角色的白名单（0.91 无 subagents_enable，已换 subagent_workflow）。 */
const DISPATCH_TOOLS = ["subagent", "subagent_workflow", "subagent_launch", "rex_loop", "herdr_loop"];

const skip = !existsSync(SETTINGS) || !existsSync(DISCOVERY);

function readBody(markdown) {
  const parts = markdown.split(/^---$/m);
  return parts.slice(2).join("---").trim();
}

async function resolvedAgents() {
  const module = await import(pathToFileURL(DISCOVERY).href);
  const snapshot = module.discoverAgents(homedir(), "user", "magpie");
  return { snapshot, agents: Object.fromEntries(snapshot.agents.map((agent) => [agent.name, agent])) };
}

test("三角色在真实解析结果里都可发现，且无诊断", { skip }, async () => {
  const { snapshot, agents } = await resolvedAgents();
  assert.deepEqual(snapshot.agentDiagnostics, []);
  for (const name of ROLES) assert.ok(agents[name], `缺少角色 ${name}`);
});

test("agentOverrides 只用 pi-subagents 支持的字段", { skip }, () => {
  const settings = JSON.parse(readFileSync(SETTINGS, "utf8"));
  const overrides = settings.subagents?.agentOverrides ?? {};
  for (const [name, fields] of Object.entries(overrides)) {
    for (const field of Object.keys(fields)) {
      assert.ok(SUPPORTED_OVERRIDE_FIELDS.has(field), `${name}: 覆盖字段 ${field} 不受支持`);
    }
  }
});

// scout 的 60% 比例门槛已过期：上一次授权变更把 scout 的写工具移除后，systemPrompt 里增写了
// 只读边界（“do not modify files / never write, install, move or delete”），本机实测 1118 字符 /
// 内置正文 1442 字符 = 77.5%，不再满足 ≤60%。现在改为对两个角色分别断言真实边界：
//   1) 仍是 replace 语义、短于内置正文、≤1200 字符、不保留大段 Code Context 模板、要求中文；
//   2) worker 保留 60% 压缩门槛（当前 39.6%）；
//   3) scout 用硬的只读边界代替比例：tools 不含 write/edit，提示里声明只读与禁止写入。
test("scout 与 worker 的 systemPrompt 覆盖生效；scout 保持只读边界", { skip }, async () => {
  const { agents } = await resolvedAgents();
  for (const name of ["scout", "worker"]) {
    const bundled = readBody(readFileSync(join(PKG, "agents", `${name}.md`), "utf8"));
    const resolved = agents[name];
    assert.equal(resolved.systemPromptMode, "replace", `${name} 应保持 replace 语义`);
    assert.ok(
      resolved.systemPrompt.length < bundled.length,
      `${name} 覆盖后应短于内置提示（${resolved.systemPrompt.length} vs ${bundled.length}）`,
    );
    assert.ok(resolved.systemPrompt.length <= 1200, `${name} 提示过长：${resolved.systemPrompt.length}`);
    assert.doesNotMatch(resolved.systemPrompt, /^## Key Code$/m, `${name} 仍保留大段 Code Context 模板`);
    assert.match(resolved.systemPrompt, /Chinese/, `${name} 应要求中文回报`);
  }

  // worker：压缩门槛保留（当前约占内置正文 40%）
  const workerBundled = readBody(readFileSync(join(PKG, "agents", "worker.md"), "utf8"));
  assert.ok(
    agents.worker.systemPrompt.length <= workerBundled.length * 0.6,
    `worker 提示未明显缩短：${agents.worker.systemPrompt.length}/${workerBundled.length}`,
  );

  // scout：只读边界替代比例门槛
  const scout = agents.scout;
  assert.match(scout.systemPrompt, /read-only/i, "scout 应声明只读");
  assert.match(scout.systemPrompt, /do not modify files/i, "scout 应禁止修改文件");
  assert.doesNotMatch(scout.systemPrompt, /\b(you (may|can|should) (write|edit|create)|write files?|edit files?)\b/i, "scout 提示不得授权写入");
  for (const banned of ["write", "edit"]) {
    assert.equal((scout.tools ?? []).includes(banned), false, `scout 不应拥有 ${banned}`);
  }
  for (const required of ["read", "grep", "find"]) {
    assert.ok((scout.tools ?? []).includes(required), `scout 应保留只读工具 ${required}`);
  }
});

test("三角色职责边界写进各自提示", { skip }, async () => {
  const { agents } = await resolvedAgents();
  assert.match(agents.scout.systemPrompt, /read-only/);
  assert.match(agents.scout.systemPrompt, /path:line/);
  assert.match(agents.worker.systemPrompt, /single writer/);
  assert.match(agents.worker.systemPrompt, /conclusion/);
  assert.match(agents.recorder.systemPrompt, /TODO\.md/);
  assert.equal(agents.recorder.tools.join(","), "read,write,edit");
});

test("角色白名单不含递归派发工具", { skip }, async () => {
  const { agents } = await resolvedAgents();
  for (const name of ROLES) {
    const tools = agents[name].tools ?? [];
    for (const tool of DISPATCH_TOOLS) assert.ok(!tools.includes(tool), `${name} 不得拥有 ${tool}`);
  }
});
