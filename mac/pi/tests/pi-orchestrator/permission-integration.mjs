/**
 * 派发前权限门 · 离线集成测试（Bun）。
 *
 * 与 index.test.ts 的差别：这里不 mock 扩展加载与事件总线。
 *   - 用本机安装的 Pi（1.10.0）自带 loader 真加载两个扩展的 TypeScript 源码；
 *   - 用 Pi 自带的 EventBus 真广播 `permissions:ready`；
 *   - 权限扩展是真实的 @gotgenes/pi-permission-system（版本取自 settings.json 的锁定项）；
 *   - 只有 ExtensionContext 是 stub：离线跑不出真会话。
 *
 * 不派发真实子代理、不联网、不调模型、不写真实 agent 目录：
 * `PI_CODING_AGENT_DIR` 指向临时目录，权限扩展读不到也写不到全局配置与日志。
 *
 * 运行：bun mac/pi/tests/pi-orchestrator/permission-integration.mjs
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HERE = new URL(".", import.meta.url).pathname;
const EXT_ROOT = resolve(HERE, "../../agent/extensions");
const ORCH = join(EXT_ROOT, "pi-orchestrator/index.ts");
const REPO = resolve(HERE, "../../..");
const HOME = homedir();
const INSTALL = join(HOME, ".pi/agent/install/releases");
const NPM = join(HOME, ".pi/agent/npm/node_modules");
const SETTINGS = join(HOME, ".pi/agent/settings.json");

/** 本机最新安装的 Pi：loader 与 EventBus 都从这里取，测试不另写一份实现。 */
function piRoot() {
  if (!existsSync(INSTALL)) throw new Error(`找不到 Pi 安装目录：${INSTALL}`);
  const versions = readdirSync(INSTALL)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .filter((name) => existsSync(join(INSTALL, name, "node_modules/@earendil-works/pi-coding-agent/dist/core/event-bus.js")))
    .sort((a, b) => {
      const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
      for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
      return 0;
    });
  if (versions.length === 0) throw new Error(`没有可用的 Pi 安装：${INSTALL}`);
  return join(INSTALL, versions[versions.length - 1], "node_modules/@earendil-works/pi-coding-agent/dist");
}

/** 权限扩展：按 settings.json 记录的版本取包内 `pi.extensions` 入口，不硬编码版本号。 */
function permissionEntry() {
  const pkgDir = join(NPM, "@gotgenes/pi-permission-system");
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const entry = pkg.pi?.extensions?.[0];
  if (!entry) throw new Error("权限扩展的 package.json 没有 pi.extensions 入口");
  const settings = JSON.parse(readFileSync(SETTINGS, "utf8"));
  const locked = settings.extensionChangelogVersions?.['{"source":"npm:@gotgenes/pi-permission-system","scope":"user"}'];
  return { path: join(pkgDir, entry), version: pkg.version, locked };
}

const PI = piRoot();
const permission = permissionEntry();

// 隔离：临时 agent 目录，扩展读不到全局配置，也写不进真实日志。
const agentDir = mkdtempSync(join(tmpdir(), "pi-orch-perm-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
for (const key of [
  "PI_SUBAGENT_CHILD",
  "PI_SUBAGENT_RUNNER_PID",
  "PI_ORCHESTRATOR_CHILD",
  "PI_ORCHESTRATOR_MODE",
  "PI_LOOP_ROLE",
  "REX_BLOCK",
  "REX_SESSION",
  "PI_REX_SESSION",
  "HC_TERMINAL_ID",
]) {
  delete process.env[key];
}

const { loadExtensions, createExtensionRuntime, clearExtensionCache } = await import(`${PI}/core/extensions/loader.js`);
const { createEventBus } = await import(`${PI}/core/event-bus.js`);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
}

/**
 * 离线工具集：真实 Pi 里这些工具由别的扩展（pi-subagents）与内置工具注册，
 * 离线集成只关心门控，所以直接把它们标成已注册。真实 loader 仍按自己的 API 读取。
 */
const OFFLINE_TOOLS = [
  "read",
  "bash",
  "subagent",
  "subagent_workflow",
  "subagent_status",
  "subagent_wait",
  "contact_supervisor",
  "subagent_supervisor",
  "ask_user_question",
  "rename_current_session",
];

/** 只替换 Pi 在 Runner.bindCore() 之后才装上的动作方法；注册与事件仍走真实 loader。 */
function bindOfflineRuntime(runtime) {
  let active = [...OFFLINE_TOOLS];
  runtime.getAllTools = () => OFFLINE_TOOLS.map((name) => ({ name }));
  runtime.getActiveTools = () => [...active];
  runtime.setActiveTools = (list) => {
    active = list.filter((name) => OFFLINE_TOOLS.includes(name));
  };
  runtime.getSettings = () => ({});
  runtime.appendEntry = () => {};
  runtime.sendMessage = () => {};
  runtime.sendUserMessage = () => {};
  runtime.setSessionName = () => {};
  runtime.getSessionName = () => undefined;
  runtime.getCommands = () => [];
}

/** 真实 loader：jiti 转译 TS、真实事件总线、真实扩展模块。 */
async function boot(paths, cwd = REPO) {
  const bus = createEventBus();
  const runtime = createExtensionRuntime();
  bindOfflineRuntime(runtime);
  const ready = [];
  bus.on("permissions:ready", (payload) => ready.push(payload));
  const loaded = await loadExtensions(paths, cwd, bus, runtime);
  return { bus, runtime, ready, loaded, errors: loaded.errors };
}

/** 离线会话上下文：只补扩展实际读到的字段，不模拟模型与工具执行。 */
function makeCtx(sessionId, cwd = REPO) {
  const notifications = [];
  const statuses = {};
  return {
    ctx: {
      mode: "tui",
      hasUI: true,
      cwd,
      sessionManager: {
        getSessionId: () => sessionId,
        getSessionDir: () => join(agentDir, "sessions"),
        getSessionFile: () => join(agentDir, "sessions", `${sessionId}.jsonl`),
        getBranch: () => [],
        getEntries: () => [],
        getLeafId: () => undefined,
      },
      isProjectTrusted: () => false,
      isIdle: () => true,
      getSettings: () => ({}),
      getModel: () => undefined,
      getThinkingLevel: () => "low",
      ui: {
        notify: (text, level = "info") => notifications.push({ text, level }),
        setStatus: (key, value) => {
          statuses[key] = value;
        },
        theme: { fg: () => (text) => text },
      },
    },
    notifications,
    statuses,
  };
}

/** 按真实 Pi 的派发顺序把事件交给各扩展注册的处理器。 */
async function emit(loaded, name, event, ctx) {
  const errors = [];
  for (const ext of loaded.extensions) {
    for (const handler of ext.handlers.get(name) ?? []) {
      try {
        await handler(event, ctx);
      } catch (error) {
        errors.push(`${ext.path.split("/").slice(-3).join("/")}: ${String(error).slice(0, 200)}`);
      }
    }
  }
  return errors;
}

function orchestratorToolCall(loaded) {
  const ext = loaded.extensions.find((e) => e.path.endsWith("pi-orchestrator/index.ts"));
  if (!ext) throw new Error("真实 loader 没有加载 pi-orchestrator");
  return ext.handlers.get("tool_call")?.[0];
}

function orchestratorStatus(loaded) {
  const ext = loaded.extensions.find((e) => e.path.endsWith("pi-orchestrator/index.ts"));
  const command = ext?.commands?.get("orchestrator");
  if (!command) throw new Error("真实 loader 没有注册 /orchestrator");
  return command.options?.handler ?? command.handler;
}

const watchdog = setTimeout(() => {
  console.log("FAIL 集成测试超时（60s）：检查是否有未关闭的句柄");
  process.exit(1);
}, 60_000);

try {
  // 1. 两个扩展都由真实 loader 加载成功
  {
    const booted = await boot([ORCH, permission.path]);
    check("真实 loader 加载两个扩展无错误", booted.errors.length === 0, JSON.stringify(booted.errors.map((e) => String(e.error).slice(0, 120))));
    check("权限扩展入口来自本机安装包", existsSync(permission.path) && permission.version === permission.locked, `${permission.version} / locked ${permission.locked}`);
    const paths = booted.loaded.extensions.map((e) => e.path);
    check(
      "两个扩展都在加载结果里",
      paths.some((p) => p.endsWith("pi-orchestrator/index.ts")) && paths.some((p) => p.includes("pi-permission-system")),
      paths.join(","),
    );
    clearExtensionCache();
  }

  // 2. 真实权限扩展在 session_start 广播 permissions:ready，本扩展按 sessionId 收下证据
  {
    const sessionId = `itest-${Date.now()}`;
    const booted = await boot([ORCH, permission.path]);
    const { ctx } = makeCtx(sessionId);
    const sessionErrors = await emit(booted.loaded, "session_start", { reason: "startup" }, ctx);
    check("session_start 无扩展报错", sessionErrors.length === 0, JSON.stringify(sessionErrors));
    check("权限扩展在 session_start 就广播了一次", booted.ready.length >= 1, JSON.stringify(booted.ready));
    check("广播带本会话 sessionId", booted.ready.every((p) => p.sessionId === sessionId), JSON.stringify(booted.ready));
    check("广播声明本地裁决", booted.ready.every((p) => typeof p.adjudicatesLocally === "boolean"), JSON.stringify(booted.ready));
    // v51 的 payload 字段就是这两项（src/service/permission-events.ts:42-68）：门控只能按 sessionId 定位。
    check(
      "v51 广播字段就是 sessionId + adjudicatesLocally",
      booted.ready.every((p) => Object.keys(p).sort().join(",") === "adjudicatesLocally,sessionId"),
      JSON.stringify(booted.ready[0]),
    );

    const beforeErrors = await emit(
      booted.loaded,
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", systemPromptOptions: { promptGuidelines: [], selectedTools: [], skills: [] } },
      ctx,
    );
    check("before_agent_start 无扩展报错", beforeErrors.length === 0, JSON.stringify(beforeErrors));
    check("就绪广播至少一次（契约：至少一次，可重复）", booted.ready.length >= 1, String(booted.ready.length));

    const toolCall = orchestratorToolCall(booted.loaded);
    const background = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true } }, ctx);
    check("真实信号 + async:true：放行", background === undefined, JSON.stringify(background));
    const omitted = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研" } }, ctx);
    check("真实信号 + 省略 async：拒绝", omitted?.block === true, JSON.stringify(omitted));
    check("拒绝原因要求显式 async:true", /显式传 async:true/.test(String(omitted?.reason)), String(omitted?.reason));
    const foreground = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: false } }, ctx);
    check("真实信号 + async:false：拒绝", foreground?.block === true, JSON.stringify(foreground));
    const clarify = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true, clarify: true } }, ctx);
    check("真实信号 + async:true 但 clarify:true：拒绝（clarify 转前台）", clarify?.block === true, JSON.stringify(clarify));
    const foregroundOnly = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true, foregroundOnly: true } }, ctx);
    check("真实信号 + async:true 但 foregroundOnly:true：拒绝", foregroundOnly?.block === true, JSON.stringify(foregroundOnly));
    // workflow 子代理：省略 async 与 async:true 都走 background runner，只有显式 async:false 是前台。
    const workflowDefault = await toolCall({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, ctx);
    check("真实信号 + workflow 子代理省略 async：放行", workflowDefault === undefined, JSON.stringify(workflowDefault));
    const workflowAsync = await toolCall({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", async: true } }, ctx);
    check("真实信号 + workflow 子代理 async:true：放行", workflowAsync === undefined, JSON.stringify(workflowAsync));
    const workflowForeground = await toolCall({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研", async: false } }, ctx);
    check("真实信号 + workflow 子代理 async:false：拒绝", workflowForeground?.block === true, JSON.stringify(workflowForeground));
    check(
      "workflow 子代理拒因给不改语义的写法",
      /workflowAwaitAsync/.test(String(workflowForeground?.reason)),
      String(workflowForeground?.reason),
    );
    const peer = await toolCall({ toolName: "rex_loop", input: { action: "dispatch" } }, ctx);
    check("真实信号 + peer dispatch：放行（有信号时不受 async 约束）", peer === undefined, JSON.stringify(peer));
    const loopQuery = await toolCall({ toolName: "herdr_loop", input: { action: "status" } }, ctx);
    check("真实信号 + loop 查询：放行", loopQuery === undefined, JSON.stringify(loopQuery));
    const action = await toolCall({ toolName: "subagent", input: { action: "status", id: "r1" } }, ctx);
    check("真实信号 + 管理动作：放行", action === undefined, JSON.stringify(action));

    const status = orchestratorStatus(booted.loaded);
    check("真实扩展注册了 /orchestrator 命令", typeof status === "function");
    const statusRun = makeCtx(sessionId);
    await status("status", statusRun.ctx);
    const text = String(statusRun.notifications.at(-1)?.text ?? "");
    check("status 报告权限证据 ready", /permission: ready/.test(text), text);
    clearExtensionCache();
  }

  // 3. 未加载权限扩展：absent，执行派发封闭，管理查询与恢复仍可用
  {
    const sessionId = `itest-absent-${Date.now()}`;
    const booted = await boot([ORCH]);
    const { ctx, notifications } = makeCtx(sessionId);
    await emit(booted.loaded, "session_start", { reason: "startup" }, ctx);
    check("只装编排扩展时没有就绪广播", booted.ready.length === 0, String(booted.ready.length));

    const toolCall = orchestratorToolCall(booted.loaded);
    const background = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true } }, ctx);
    check("absent：显式后台也被拒", background?.block === true, JSON.stringify(background));
    check("absent：拒因指到 permissions:ready", /permissions:ready/.test(String(background?.reason)), String(background?.reason));
    check("absent：拒因给恢复路径", /\/reload/.test(String(background?.reason)) && /\/orchestrator off/.test(String(background?.reason)), String(background?.reason));
    check("absent：拒绝时给人看提示", notifications.some((n) => String(n.text).includes("执行派发已封闭")));
    const workflowChild = await toolCall({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", async: true } }, ctx);
    check("absent：workflow 子代理被拒", workflowChild?.block === true, JSON.stringify(workflowChild));
    const workflowChildDefault = await toolCall({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, ctx);
    check("absent：workflow 子代理省略 async 也被拒", workflowChildDefault?.block === true, JSON.stringify(workflowChildDefault));
    const peer = await toolCall({ toolName: "rex_loop", input: { action: "dispatch" } }, ctx);
    check("absent：peer dispatch 被拒", peer?.block === true, JSON.stringify(peer));
    for (const [tool, action] of [
      ["rex_loop", "context"],
      ["rex_loop", "status"],
      ["herdr_loop", "followup"],
      ["herdr_loop", "rename"],
    ]) {
      const out = await toolCall({ toolName: tool, input: { action } }, ctx);
      check(`absent：${tool} ${action} 仍可用`, out === undefined, JSON.stringify(out));
    }
    for (const input of [{ action: "status", id: "r1" }, { action: "list" }, { action: "resume", id: "r1", message: "继续" }]) {
      const out = await toolCall({ toolName: "subagent", input }, ctx);
      check(`absent：管理动作 ${input.action} 仍可用`, out === undefined, JSON.stringify(out));
    }
    const control = await toolCall({ toolName: "subagent_status", input: {} }, ctx);
    check("absent：管理/控制工具仍可用", control === undefined, JSON.stringify(control));
    // 0.91 已移除加载器，也不再在白名单：无信号时同样被门控拦截。
    const loader = await toolCall({ toolName: "subagents_enable", input: {} }, ctx);
    check("absent：已移除的加载器被拦", loader?.block === true, JSON.stringify(loader));
    clearExtensionCache();
  }

  // 4. 广播属于别的 sessionId：不构成本会话证据
  {
    const sessionId = `itest-other-${Date.now()}`;
    const booted = await boot([ORCH]);
    const { ctx } = makeCtx(sessionId);
    await emit(booted.loaded, "session_start", { reason: "startup" }, ctx);
    booted.bus.emit("permissions:ready", { sessionId: `${sessionId}-other`, adjudicatesLocally: true });
    const toolCall = orchestratorToolCall(booted.loaded);
    const out = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true } }, ctx);
    check("别的会话就绪不算本会话证据", out?.block === true, JSON.stringify(out));
    clearExtensionCache();
  }

  // 5. 不带 sessionId 的广播：v51 里 sessionId:null 表示该节点没发布带键的服务，
  // 定位不到本会话，证明不了本会话就绪，按未验证处理，不放行执行派发。
  {
    const sessionId = `itest-unkeyed-${Date.now()}`;
    const booted = await boot([ORCH]);
    const { ctx } = makeCtx(sessionId);
    await emit(booted.loaded, "session_start", { reason: "startup" }, ctx);
    booted.bus.emit("permissions:ready", { sessionId: null, adjudicatesLocally: true });
    const toolCall = orchestratorToolCall(booted.loaded);
    const background = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true } }, ctx);
    check("无 sessionId 广播：显式后台也拒", background?.block === true, JSON.stringify(background));
    check("无 sessionId 广播：拒因说明定位不到本会话", /sessionId/.test(String(background?.reason)), String(background?.reason));
    const foreground = await toolCall({ toolName: "subagent", input: { agent: "scout", task: "调研", async: false } }, ctx);
    check("无 sessionId 广播：前台仍拒", foreground?.block === true, JSON.stringify(foreground));
    const status = orchestratorStatus(booted.loaded);
    const statusRun = makeCtx(sessionId);
    await status("status", statusRun.ctx);
    const text = String(statusRun.notifications.at(-1)?.text ?? "");
    check("status 报告 unverified", /permission: unverified/.test(text), text);
    clearExtensionCache();
  }
  // 6. 执行进程：真实 loader 下只装执行侧规则，不装门控
  {
    process.env.PI_SUBAGENT_CHILD = "1";
    process.env.PI_SUBAGENT_RUNNER_PID = String(process.pid);
    const sessionId = `itest-runner-${Date.now()}`;
    const booted = await boot([ORCH]);
    const orch = booted.loaded.extensions.find((e) => e.path.endsWith("pi-orchestrator/index.ts"));
    check("子代理进程：注册 before_agent_start", (orch.handlers.get("before_agent_start") ?? []).length === 1, String((orch.handlers.get("before_agent_start") ?? []).length));
    check("子代理进程：不注册门控事件", !orch.handlers.has("tool_call") && !orch.handlers.has("session_start"), JSON.stringify([...orch.handlers.keys()]));
    check("子代理进程：不注册命令", !orch.commands || orch.commands.size === 0, String(orch.commands?.size ?? 0));
    const { ctx } = makeCtx(sessionId);
    const options = { promptGuidelines: [], selectedTools: [], skills: [] };
    await emit(booted.loaded, "before_agent_start", { messageType: "user", systemPrompt: "base", systemPromptOptions: options }, ctx);
    const lines = options.promptGuidelines.filter((line) => line.startsWith("pi-orchestrator[execution] "));
    check("子代理进程：注入一条执行侧规则", lines.length === 1, JSON.stringify(options.promptGuidelines));
    check("子代理进程：规则含有限纠正", lines[0].includes("最多纠正一次"), lines[0]);
    await emit(booted.loaded, "before_agent_start", { messageType: "user", systemPrompt: "base", systemPromptOptions: options }, ctx);
    check("子代理进程：重复注入不叠加", options.promptGuidelines.length === 1, JSON.stringify(options.promptGuidelines));
    delete process.env.PI_SUBAGENT_CHILD;
    delete process.env.PI_SUBAGENT_RUNNER_PID;
    clearExtensionCache();
  }
} finally {
  clearTimeout(watchdog);
  try {
    clearExtensionCache();
    rmSync(agentDir, { recursive: true, force: true });
  } finally {
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length > 0) {
      console.log("失败项：");
      for (const f of failed) console.log(`- ${f.name}${f.detail ? `: ${f.detail}` : ""}`);
    }
    // 真实扩展会留计时器与 watcher：显式退出，避免测试进程挂住。
    process.exit(failed.length > 0 ? 1 : 0);
  }
}
