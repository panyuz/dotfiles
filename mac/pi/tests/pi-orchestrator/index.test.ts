/**
 * pi-orchestrator 通用门控回归（Bun，离线）。
 * 只 mock ExtensionAPI / ExtensionContext：不启动 Pi、不发 API、不碰真实终端或已部署目录。
 * loop 后端（rex_loop / herdr_loop）在本套里只以「已注册的同名工具」形式出现，
 * 不加载后端扩展——这正是拆分后的真实关系。
 * 运行：bun mac/pi/tests/pi-orchestrator/index.test.ts
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HERE = new URL(".", import.meta.url).pathname;
const EXT = join(HERE, "../../agent/extensions/pi-orchestrator/index.ts");
const EXT_ROOT = resolve(HERE, "../../agent/extensions");
const REPO = resolve(HERE, "../../..");

/** 通用工具箱；loop 接口由后端扩展提供，测试按需追加。
 *  工具面以 pi-subagents 0.91 为准：控制类是独立的 subagent_* 工具，
 *  `bg_wait` / `subagent_supervisor` / `subagents_enable` 已在上游移除。 */
const BASE_TOOLS = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "codemode",
  "tool_search",
  "web_search",
  "fetch_content",
  "mcp__docs__search",
  "subagent",
  "subagent_workflow",
  "subagent_agents",
  "subagent_status",
  "subagent_steer",
  "subagent_resume",
  "subagent_stop",
  "subagent_wait",
  "subagent_reply",
  "contact_supervisor",
  "ask_user_question",
  "rename_current_session",
];

const LOOP_TOOLS = ["rex_loop", "herdr_loop"];

type Handler = (event: any, ctx: any) => any;

function makePi(toolNames: string[], activeInit?: string[]) {
  const handlers = new Map<string, Handler[]>();
  const registered: any[] = [];
  const entries: any[] = [];
  let commands: { name: string; opts: any }[] = [];
  let names = [...toolNames];
  let active = [...(activeInit ?? toolNames)];
  let writes = 0;
  const eventHandlers = new Map<string, ((data: any) => void)[]>();
  const pi: any = {
    on: (name: string, fn: Handler) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return () => {};
    },
    registerCommand: (name: string, opts: any) => {
      commands.push({ name, opts });
    },
    registerTool: (def: any) => {
      registered.push(def);
      if (!names.includes(def.name)) {
        names = [...names, def.name];
        // 模拟 Pi：direct 暴露且未声明 defaultActive: false 时注册即激活
        if (def.defaultActive !== false) active = [...active, def.name];
      }
    },
    getAllTools: () => names.map((name) => ({ name })),
    getActiveTools: () => [...active],
    setActiveTools: (list: string[]) => {
      writes += 1;
      active = list.filter((n) => names.includes(n));
    },
    getFlag: () => undefined,
    appendEntry: (customType: string, data: any) => entries.push({ type: "custom", customType, data }),
    sendMessage: () => {},
    setSessionName: () => {},
    exec: async () => ({ stdout: "", stderr: "", code: 0 }),
    getSettings: () => ({}),
    events: {
      on: (name: string, fn: (data: any) => void) => {
        eventHandlers.set(name, [...(eventHandlers.get(name) ?? []), fn]);
        return () => {};
      },
      emit: (name: string, data: any) => {
        for (const fn of eventHandlers.get(name) ?? []) fn(data);
      },
    },
  };
  return {
    pi,
    get: (name: string) => handlers.get(name) ?? [],
    handlers: (name: string) => handlers.get(name) ?? [],
    registered,
    entries,
    commands,
    toolNames: () => names,
    active: () => [...active],
    writes: () => writes,
    addDynamicTool: (name: string) => {
      names = [...names, name];
      active = [...active, name];
    },
    addLoopTool: (name: string) => {
      pi.registerTool({ name, defaultActive: true });
    },
  };
}

function makeCtx(mode = "tui", cwd = REPO) {
  const notifications: { text: string; level: string }[] = [];
  const statuses: Record<string, string | undefined> = {};
  const sessionId = `test-session-${Math.random().toString(36).slice(2)}`;
  let branch: any[] = [];
  const ctx: any = {
    mode,
    hasUI: mode === "tui" || mode === "rpc",
    cwd,
    ui: {
      notify: (text: string, level = "info") => notifications.push({ text, level }),
      setStatus: (key: string, value?: string) => {
        statuses[key] = value;
      },
      theme: { fg: (_c: string, t: string) => t },
    },
    sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionId: () => sessionId },
    isIdle: () => true,
  };
  return { ctx, notifications, statuses, sessionId, setBranch: (b: any[]) => (branch = b) };
}

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
  if (!ok) console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
}

function clearDelegationEnv() {
  delete process.env.HC_TERMINAL_ID;
  delete process.env.PI_SUBAGENT_CHILD;
  delete process.env.PI_SUBAGENT_RUNNER_PID;
  delete process.env.PI_LOOP_ROLE;
  delete process.env.PI_ORCHESTRATOR_CHILD;
  delete process.env.PI_ORCHESTRATOR_MODE;
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  delete process.env.PI_REX_SESSION;
  delete process.env.PI_SUBAGENTS_HERDR_BRIDGE;
  delete process.env.PI_SUBAGENTS_HERDR_RUN_ID;
  delete process.env.PI_SUBAGENTS_HERDR_RUNTIME_DIR;
}

async function load(pi: any) {
  const mod: any = await import(`${EXT}?t=${Math.random()}`);
  await mod.default(pi);
  return mod;
}

async function boot(toolNames = BASE_TOOLS, activeInit?: string[], ctxMode = "tui", cwd?: string) {
  const h = makePi([...toolNames], activeInit);
  await load(h.pi);
  const s = makeCtx(ctxMode, cwd);
  for (const fn of h.handlers("session_start")) await fn({ reason: "startup" }, s.ctx);
  return { ...h, ...s, h };
}

function orchestratorCommand(h: any): any {
  return h.commands.find((c: any) => c.name === "orchestrator")?.opts?.handler;
}

async function statusText(b: any): Promise<string> {
  await orchestratorCommand(b)("status", b.ctx);
  return String(b.notifications[b.notifications.length - 1]?.text ?? "");
}

function runBefore(h: any, opts: any, ctx?: any) {
  return (async () => {
    for (const fn of h.handlers("before_agent_start")) {
      await fn({ messageType: "user", systemPrompt: "base", systemPromptOptions: opts }, ctx ?? h.ctx);
    }
  })();
}

/** 模拟 pi-permission-system 的就绪广播（真实扩展在 session_start 与首个 before_agent_start 各发一次）。 */
function announcePermission(h: any, sessionId?: string) {
  h.pi.events.emit("permissions:ready", { sessionId: sessionId ?? h.sessionId, adjudicatesLocally: true });
}

// 1. 交互主会话：默认 delegate，工具收紧
{
  clearDelegationEnv();
  const b = await boot();
  check("tui 主会话默认 delegate", b.active().includes("subagent") && !b.active().includes("bash"), b.active().join(","));
  const tc = b.handlers("tool_call")[0];
  check("tool_call 拦 bash", (await tc({ toolName: "bash", input: { command: "ls" } }, b.ctx))?.block === true);
  // 本 harness 不广播 permissions:ready：执行派发按 absent 封闭，白名单内的执行调用也不例外。
  check("无权限信号：执行派发被拒", (await tc({ toolName: "subagent", input: {} }, b.ctx))?.block === true);
  announcePermission(b);
  check("显式后台派发放行", (await tc({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true } }, b.ctx)) === undefined);
  for (const name of ["codemode", "tool_search", "edit", "write", "web_search", "grep", "mcp__docs__search"]) {
    check(`delegate 拦截 ${name}`, (await tc({ toolName: name, input: {} }, b.ctx))?.block === true);
  }
  for (const name of ["ask_user_question", "rename_current_session", "contact_supervisor", "subagent_status", "subagent_wait", "subagent_stop", "subagent_steer", "subagent_resume", "subagent_reply", "subagent_agents"]) {
    check(`delegate 放行 ${name}`, (await tc({ toolName: name, input: {} }, b.ctx)) === undefined);
  }
  for (const name of ["bg_wait", "subagent_supervisor", "subagents_enable"]) {
    check(`delegate 拦截已移除的 ${name}`, (await tc({ toolName: name, input: {} }, b.ctx))?.block === true);
  }
  check("delegate 状态显示", String(b.statuses["pi-orchestrator"]).includes("delegate"), String(b.statuses["pi-orchestrator"]));
  check("通用扩展不注册 loop 工具", b.registered.length === 0, JSON.stringify(b.registered.map((t: any) => t.name)));
}

// 2. strict 更窄
{
  clearDelegationEnv();
  process.env.PI_ORCHESTRATOR_MODE = "strict";
  const s2 = await boot([...BASE_TOOLS, ...LOOP_TOOLS]);
  announcePermission(s2);
  check(
    "strict 放行执行派发（显式 async:true）",
    (await s2.handlers("tool_call")[0]({ toolName: "subagent", input: { agent: "scout", task: "t", async: true } }, s2.ctx)) === undefined,
  );
  check("strict 放行 ask_user_question", (await s2.handlers("tool_call")[0]({ toolName: "ask_user_question", input: {} }, s2.ctx)) === undefined);
  check("strict 拦截已移除的 subagents_enable", (await s2.handlers("tool_call")[0]({ toolName: "subagents_enable", input: {} }, s2.ctx))?.block === true);
  check(
    "strict 放行 workflow 派发（显式 async:true）",
    (await s2.handlers("tool_call")[0]({ toolName: "subagent_workflow", input: { script: "...", async: true } }, s2.ctx)) === undefined,
  );
  check(
    "strict 拦 workflow 派发（省略 async）",
    (await s2.handlers("tool_call")[0]({ toolName: "subagent_workflow", input: { script: "..." } }, s2.ctx))?.block === true,
  );
  for (const loop of LOOP_TOOLS) {
    check(`strict 放行 ${loop} 查询`, (await s2.handlers("tool_call")[0]({ toolName: loop, input: { action: "status" } }, s2.ctx)) === undefined);
    check(`strict 放行 ${loop} dispatch`, (await s2.handlers("tool_call")[0]({ toolName: loop, input: { action: "dispatch" } }, s2.ctx)) === undefined);
  }
  check("strict 未写 async 的执行派发被拒", (await s2.handlers("tool_call")[0]({ toolName: "subagent", input: { agent: "scout", task: "t" } }, s2.ctx))?.block === true);
  for (const name of ["subagent_status", "subagent_wait", "contact_supervisor", "bash", "read"]) {
    check(`strict 拦截 ${name}`, (await s2.handlers("tool_call")[0]({ toolName: name, input: {} }, s2.ctx))?.block === true);
  }
  check(
    "strict 工具集更窄",
    s2.active().sort().join(",") === "ask_user_question,herdr_loop,rex_loop,subagent,subagent_workflow",
    s2.active().join(","),
  );
  clearDelegationEnv();
}

// 2b. workflow 内部审批工具：只放行 tool_call，不扩大可见/可调用集合
{
  clearDelegationEnv();
  const deferred = "subagent_launch";
  const b = await boot([...BASE_TOOLS, deferred], [...BASE_TOOLS]);
  const tc = b.handlers("tool_call")[0];
  announcePermission(b);
  check("delegate 放行 workflow 内部审批（显式后台）", (await tc({ toolName: deferred, input: { workflowRunId: "w", key: "k", async: true } }, b.ctx)) === undefined);
  // workflow 子代理默认省略 async（0.90 补 workflowAwaitAsync，父流程等它），是正常路径，不能拦。
  check(
    "delegate 放行 workflow 内部审批（省略 async）",
    (await tc({ toolName: deferred, input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, b.ctx)) === undefined,
  );
  const wfForeground = await tc({ toolName: deferred, input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研", async: false } }, b.ctx);
  check("delegate 拦 workflow 内部审批的前台启动", wfForeground?.block === true, JSON.stringify(wfForeground));
  check("内部审批工具不进活动集", !b.active().includes(deferred), b.active().join(","));
  const opts: any = { promptGuidelines: [], selectedTools: [...b.active(), deferred] };
  await runBefore(b, opts);
  check("内部审批工具不进 selectedTools", !opts.selectedTools.includes(deferred), JSON.stringify(opts.selectedTools));
  check("放行内部审批不绕过 bash 拦截", (await tc({ toolName: "bash", input: {} }, b.ctx))?.block === true);

  clearDelegationEnv();
  process.env.PI_ORCHESTRATOR_MODE = "strict";
  const s3 = await boot([...BASE_TOOLS, ...LOOP_TOOLS, deferred], [...BASE_TOOLS]);
  const tc3 = s3.handlers("tool_call")[0];
  announcePermission(s3);
  check("strict 放行 workflow 内部审批（显式后台）", (await tc3({ toolName: deferred, input: { workflowRunId: "w", key: "k", async: true } }, s3.ctx)) === undefined);
  check(
    "strict 放行 workflow 内部审批（省略 async）",
    (await tc3({ toolName: deferred, input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, s3.ctx)) === undefined,
  );
  check("strict 拦 workflow 内部审批的前台启动", (await tc3({ toolName: deferred, input: { workflowRunId: "w", key: "k", async: false } }, s3.ctx))?.block === true);
  check("strict 内部审批工具不进活动集", !s3.active().includes(deferred), s3.active().join(","));
  check("strict 仍拦 read", (await tc3({ toolName: "read", input: {} }, s3.ctx))?.block === true);
  clearDelegationEnv();
}

// 2c. 派发前权限门：无信号封闭执行派发；有信号只放显式 async:true
{
  clearDelegationEnv();
  const b = await boot([...BASE_TOOLS, "subagent_launch", ...LOOP_TOOLS], [...BASE_TOOLS]);
  const tc = b.handlers("tool_call")[0];
  const foregroundDirect = { agent: "scout", task: "调研", async: false };
  const backgroundDirect = { agent: "scout", task: "调研", async: true };
  const defaultAsyncDirect = { agent: "scout", task: "调研" };

  // absent：本会话没有可验证的权限信号，执行派发全封，管理/查询/恢复照常。
  const absentBlock = await tc({ toolName: "subagent", input: backgroundDirect }, b.ctx);
  check("无信号：执行派发被拒（含显式后台）", absentBlock?.block === true, JSON.stringify(absentBlock));
  check("无信号：拒因说明缺 permissions:ready", /permissions:ready/.test(String(absentBlock?.reason)), String(absentBlock?.reason));
  check("无信号：拒因给恢复路径", /\/reload/.test(String(absentBlock?.reason)) && /\/orchestrator off/.test(String(absentBlock?.reason)), String(absentBlock?.reason));
  check("无信号：workflow 子代理被拒", (await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", async: true } }, b.ctx))?.block === true);
  check(
    "无信号：workflow 子代理省略 async 也被拒",
    (await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, b.ctx))?.block === true,
  );
  check("无信号：peer dispatch 被拒", (await tc({ toolName: LOOP_TOOLS[0], input: { action: "dispatch" } }, b.ctx))?.block === true);
  for (const [loop, action] of [[LOOP_TOOLS[0], "context"], [LOOP_TOOLS[0], "status"], [LOOP_TOOLS[1], "followup"], [LOOP_TOOLS[1], "rename"]] as const) {
    check(`无信号：${loop} ${action} 仍可用`, (await tc({ toolName: loop, input: { action } }, b.ctx)) === undefined);
  }
  for (const input of [{ action: "status", id: "r1" }, { action: "list" }, { action: "resume", id: "r1", message: "继续" }]) {
    check(`无信号：管理动作不被拦：${input.action}`, (await tc({ toolName: "subagent", input }, b.ctx)) === undefined);
  }
  check("无信号：管理/控制工具（subagent_status）不被拦", (await tc({ toolName: "subagent_status", input: {} }, b.ctx)) === undefined);
  check("无信号：status 标 absent 与封闭", /permission: absent.*执行派发已封闭/.test(await statusText(b)), await statusText(b));
  check("无信号：给出人类提示", b.notifications.some((n: any) => String(n.text).includes("执行派发已封闭")));

  // ready：本会话收到带 sessionId 的广播。
  announcePermission(b);
  const blocked = await tc({ toolName: "subagent", input: foregroundDirect }, b.ctx);
  check("有信号：拦前台子代理", blocked?.block === true, JSON.stringify(blocked));
  check("有信号：拒因说明前台不加载扩展", /不加载环境扩展/.test(String(blocked?.reason)), String(blocked?.reason));
  check("有信号：拒因给出后台安全方式", /async:true/.test(String(blocked?.reason)) && /后台/.test(String(blocked?.reason)), String(blocked?.reason));
  check("有信号：options.async:false 同拦", (await tc({ toolName: "subagent", input: { agent: "scout", task: "调研", options: { async: false } } }, b.ctx))?.block === true);
  const unspecified = await tc({ toolName: "subagent", input: defaultAsyncDirect }, b.ctx);
  check("有信号：省略 async 被拒（默认值可能是前台）", unspecified?.block === true, JSON.stringify(unspecified));
  check("有信号：省略 async 的拒因要求显式 async:true", /显式传 async:true/.test(String(unspecified?.reason)), String(unspecified?.reason));
  check("有信号：省略 async 的拒因说明默认值来源", /defaultAsync/.test(String(unspecified?.reason)) && /asyncByDefault/.test(String(unspecified?.reason)), String(unspecified?.reason));
  check("有信号：options.async:true 不算后台证据", (await tc({ toolName: "subagent", input: { agent: "scout", task: "调研", options: { async: true } } }, b.ctx))?.block === true);
  check("有信号：async:true 放行", (await tc({ toolName: "subagent", input: backgroundDirect }, b.ctx)) === undefined);
  check("有信号：后台模型覆盖放行", (await tc({ toolName: "subagent", input: { ...backgroundDirect, model: "magpie/auto/deepseek-flash" } }, b.ctx)) === undefined);
  for (const input of [
    { action: "status", id: "r1", async: false },
    { action: "steer", id: "r1", message: "继续", options: { mode: "follow_up", async: false } },
    { action: "list" },
    { action: "validate", workflow: true },
  ]) {
    check(`有信号：管理/控制动作不被拦：${input.action}`, (await tc({ toolName: "subagent", input }, b.ctx)) === undefined);
  }
  check("有信号：管理/控制工具（subagent_status）不被拦", (await tc({ toolName: "subagent_status", input: {} }, b.ctx)) === undefined);
  check("有信号：前台 workflow 外包调用被拦", (await tc({ toolName: "subagent", input: { workflow: true, async: false } }, b.ctx))?.block === true);
  check("有信号：命名 workflow（parallel）前台被拦", (await tc({ toolName: "subagent", input: { workflow: "parallel", async: false } }, b.ctx))?.block === true);
  check("有信号：省略 async 的 workflow 外包调用被拦", (await tc({ toolName: "subagent", input: { workflow: true } }, b.ctx))?.block === true);
  check("有信号：显式后台 workflow 放行", (await tc({ toolName: "subagent", input: { workflow: true, async: true } }, b.ctx)) === undefined);
  check(
    "有信号：workflow 子代理省略 async 放行（0.90 默认后台并由父流程等）",
    (await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, b.ctx)) === undefined,
  );
  check("有信号：workflow 子代理 async:true 放行", (await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", async: true } }, b.ctx)) === undefined);
  const wfAsyncFalse = await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研", async: false } }, b.ctx);
  check("有信号：workflow 子代理 async:false 被拦", wfAsyncFalse?.block === true, JSON.stringify(wfAsyncFalse));
  check(
    "workflow 子代理拒因指出前台不加载扩展",
    /不加载环境扩展/.test(String(wfAsyncFalse?.reason)) && /前台/.test(String(wfAsyncFalse?.reason)),
    String(wfAsyncFalse?.reason),
  );
  check(
    "workflow 子代理拒因给不改语义的写法",
    /workflowAwaitAsync/.test(String(wfAsyncFalse?.reason)) && /省略 async/.test(String(wfAsyncFalse?.reason)),
    String(wfAsyncFalse?.reason),
  );
  check(
    "workflow 子代理拦截给人看提示",
    b.notifications.some((n: any) => String(n.text).includes("workflow 子代理不能以前台启动")),
    JSON.stringify(b.notifications.slice(-3)),
  );
  check(
    "有信号：workflow 子代理 resume 省略 async 放行",
    (await tc({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", resume: "r1" } }, b.ctx)) === undefined,
  );
  // clarify / foregroundOnly 会把 async:true 的调用转成前台（0.90 `effectiveAsync = requestedAsync && clarify !== true`）。
  const clarifyGate = await tc({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true, clarify: true } }, b.ctx);
  check("有信号：async:true + clarify:true 被拦", clarifyGate?.block === true, JSON.stringify(clarifyGate));
  check("clarify 拒因点名该开关", /clarify/.test(String(clarifyGate?.reason)), String(clarifyGate?.reason));
  check(
    "有信号：async:true + foregroundOnly:true 被拦",
    (await tc({ toolName: "subagent", input: { agent: "scout", task: "调研", async: true, foregroundOnly: true } }, b.ctx))?.block === true,
  );
  for (const loop of LOOP_TOOLS) {
    check(`有信号：${loop} dispatch 放行`, (await tc({ toolName: loop, input: { action: "dispatch" } }, b.ctx)) === undefined);
    check(`有信号：${loop} context 放行`, (await tc({ toolName: loop, input: { action: "context" } }, b.ctx)) === undefined);
  }
  check("有信号：status 标 async:true 要求", /permission: ready.*async:true/.test(await statusText(b)), await statusText(b));

  const opts: any = { promptGuidelines: [], selectedTools: [...b.active()] };
  await runBefore(b, opts);
  const modeLine = opts.promptGuidelines.find((line: string) => line.startsWith("pi-orchestrator[mode] ")) ?? "";
  check("模式行告知必须显式 async:true", modeLine.includes("async:true") && modeLine.includes("省略"), modeLine);
  check(
    "主会话不写执行侧 key",
    opts.promptGuidelines.filter((line: string) => line.startsWith("pi-orchestrator[execution] ")).length === 0,
    JSON.stringify(opts.promptGuidelines.filter((line: string) => line.startsWith("pi-orchestrator[execution] "))),
  );
  check(
    "主会话策略行仍带拒绝纠正口径",
    opts.promptGuidelines.some((line: string) => line.startsWith("pi-orchestrator[policy] ") && line.includes("retry at most once")),
    JSON.stringify(opts.promptGuidelines.filter((line: string) => line.includes("denial"))),
  );

  // 只认本会话的 sessionId；别的会话就绪不构成本会话证据，仍按 absent 封闭。
  clearDelegationEnv();
  const other = await boot();
  announcePermission(other, "another-session");
  check(
    "其他会话就绪不算本会话证据",
    (await other.handlers("tool_call")[0]({ toolName: "subagent", input: backgroundDirect }, other.ctx))?.block === true,
  );

  // 广播不带 sessionId：v51 里 `sessionId: null` 只证明有节点加载了权限扩展，定位不到本会话，
  // 证明不了本会话的 deny 会生效，按未验证处理，不放行执行派发。
  clearDelegationEnv();
  const unkeyed = await boot();
  unkeyed.pi.events.emit("permissions:ready", { sessionId: null, adjudicatesLocally: true });
  check("无 sessionId 广播：前台仍拦", (await unkeyed.handlers("tool_call")[0]({ toolName: "subagent", input: foregroundDirect }, unkeyed.ctx))?.block === true);
  const unkeyedBackground = await unkeyed.handlers("tool_call")[0]({ toolName: "subagent", input: backgroundDirect }, unkeyed.ctx);
  check("无 sessionId 广播：显式后台也拒", unkeyedBackground?.block === true, JSON.stringify(unkeyedBackground));
  check("无 sessionId 广播：拒因说明定位不到本会话", /sessionId/.test(String(unkeyedBackground?.reason)), String(unkeyedBackground?.reason));
  check("status 标明 unverified 与封闭", /permission: unverified.*封闭/.test(await statusText(unkeyed)), await statusText(unkeyed));
  check(
    "无 sessionId 广播：管理动作仍可用",
    (await unkeyed.handlers("tool_call")[0]({ toolName: "subagent", input: { action: "status", id: "r1" } }, unkeyed.ctx)) === undefined,
  );
  check(
    "无 sessionId 广播：workflow 子代理也拒",
    (await unkeyed.handlers("tool_call")[0]({ toolName: "subagent_launch", input: { workflowRunId: "w", key: "k", agent: "scout", task: "调研" } }, unkeyed.ctx))?.block === true,
  );
  // 同一进程里随后收到带本会话 sessionId 的广播：以带键那条为准，恢复 ready。
  announcePermission(unkeyed);
  check(
    "带键广播覆盖 unkeyed：显式后台放行",
    (await unkeyed.handlers("tool_call")[0]({ toolName: "subagent", input: backgroundDirect }, unkeyed.ctx)) === undefined,
  );

  // off：门关掉后连 absent 也不拦（用户显式放行）。
  clearDelegationEnv();
  const off = await boot();
  await orchestratorCommand(off)("off", off.ctx);
  check("off 后不拦执行派发", (await off.handlers("tool_call")[0]({ toolName: "subagent", input: defaultAsyncDirect }, off.ctx)) === undefined);
  clearDelegationEnv();
}

// 3. 子代理 / peer / 非 tui
{
  clearDelegationEnv();
  process.env.PI_SUBAGENT_CHILD = "1";
  process.env.PI_SUBAGENT_RUNNER_PID = String(process.pid);
  const h = makePi([...BASE_TOOLS]);
  await load(h.pi);
  check("runner：工厂未注册任何工具", h.registered.length === 0);
  check("runner：不注册命令，也不介入门控事件", h.commands.length === 0 && h.handlers("session_start").length === 0 && h.handlers("tool_call").length === 0);
  check("runner：工具集未变、无写入", h.active().length === BASE_TOOLS.length && h.writes() === 0);
  // 执行侧拿不到主会话的 promptGuidelines，所以这里单独注入一条权限拒绝纠正规则。
  const childOpts: any = { promptGuidelines: [], selectedTools: [] };
  for (const fn of h.handlers("before_agent_start")) await fn({ messageType: "user", systemPrompt: "base", systemPromptOptions: childOpts }, makeCtx().ctx);
  const execLines = childOpts.promptGuidelines.filter((line: string) => line.startsWith("pi-orchestrator[execution] "));
  check("runner：注入一条执行侧权限规则", execLines.length === 1, JSON.stringify(childOpts.promptGuidelines));
  check("runner：执行侧规则含拒绝后有限纠正", execLines[0].includes("最多纠正一次"), execLines[0]);
  for (const fn of h.handlers("before_agent_start")) await fn({ messageType: "user", systemPrompt: "base", systemPromptOptions: childOpts }, makeCtx().ctx);
  check("runner：执行侧规则重复注入不叠加", childOpts.promptGuidelines.length === 1, JSON.stringify(childOpts.promptGuidelines));

  clearDelegationEnv();
  process.env.PI_SUBAGENT_CHILD = "1";
  const fg = makePi([...BASE_TOOLS]);
  await load(fg.pi);
  check("前台子代理：不注册不锁", fg.registered.length === 0 && fg.active().includes("bash"));

  clearDelegationEnv();
  process.env.PI_LOOP_ROLE = "peer";
  const peer = makePi([...BASE_TOOLS, ...LOOP_TOOLS]);
  await load(peer.pi);
  check("peer：未注册任何工具", peer.registered.length === 0);
  check("peer：工具集未改、无写入", peer.active().length === BASE_TOOLS.length + LOOP_TOOLS.length && peer.writes() === 0);
  const peerOpts: any = { promptGuidelines: [], selectedTools: [] };
  for (const fn of peer.handlers("before_agent_start")) await fn({ messageType: "user", systemPrompt: "base", systemPromptOptions: peerOpts }, makeCtx().ctx);
  check(
    "peer：同样拿到执行侧权限规则",
    peerOpts.promptGuidelines.filter((line: string) => line.startsWith("pi-orchestrator[execution] ")).length === 1,
    JSON.stringify(peerOpts.promptGuidelines),
  );
  const guard = peer.handlers("tool_call")[0];
  for (const name of ["subagent", "subagent_workflow", ...LOOP_TOOLS]) {
    check(`peer 禁止递归 ${name}`, (await guard({ toolName: name, input: {} }, makeCtx().ctx))?.block === true);
  }
  for (const name of ["bash", "read", "edit", "write", "web_search", "codemode", "ask_user_question"]) {
    check(`peer 仍可执行 ${name}`, (await guard({ toolName: name, input: {} }, makeCtx().ctx)) === undefined);
  }

  clearDelegationEnv();
  process.env.PI_LOOP_ROLE = "main";
  const roleMain = await boot();
  check("非 peer 的 role 走正常判断", roleMain.active().includes("subagent") && !roleMain.active().includes("bash"), roleMain.active().join(","));

  clearDelegationEnv();
  const printHarness = makePi([...BASE_TOOLS]);
  await load(printHarness.pi);
  const p = makeCtx("print");
  for (const fn of printHarness.handlers("session_start")) await fn({ reason: "startup" }, p.ctx);
  check("print 模式默认不锁", printHarness.active().includes("bash"));

  const rpcHarness = makePi([...BASE_TOOLS]);
  await load(rpcHarness.pi);
  const rc = makeCtx("rpc");
  for (const fn of rpcHarness.handlers("session_start")) await fn({ reason: "startup" }, rc.ctx);
  check("rpc 默认不自动锁", rpcHarness.active().includes("bash"));
}

// 3.5 pi-subagents 原生放置的桥子进程：工具集归上游桥，本扩展不锁也不注册
{
  clearDelegationEnv();
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(join(tmpdir(), "orch-bridge-"));
  const runId = "01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
  const runtimeDir = join(root, `pi-subagents-herdr-${runId}-abcdefgh`);
  mkdirSync(runtimeDir, { recursive: true });
  process.env.PI_SUBAGENTS_HERDR_BRIDGE = "1";
  process.env.PI_SUBAGENTS_HERDR_RUN_ID = runId;
  process.env.PI_SUBAGENTS_HERDR_RUNTIME_DIR = runtimeDir;
  const bridge = makePi([...BASE_TOOLS]);
  await load(bridge.pi);
  check("桥子进程：不注册任何工具", bridge.registered.length === 0);
  check("桥子进程：不注册命令、不介入门控", bridge.commands.length === 0 && bridge.handlers("session_start").length === 0 && bridge.handlers("tool_call").length === 0);
  check("桥子进程：不改工具集（由上游桥 setActiveTools 决定）", bridge.active().length === BASE_TOOLS.length && bridge.writes() === 0, bridge.active().join(","));
  const bridgeOpts: any = { promptGuidelines: [], selectedTools: [] };
  for (const fn of bridge.handlers("before_agent_start")) await fn({ messageType: "user", systemPrompt: "base", systemPromptOptions: bridgeOpts }, makeCtx().ctx);
  check(
    "桥子进程：只注入执行侧权限规则",
    bridgeOpts.promptGuidelines.length === 1 && bridgeOpts.promptGuidelines[0].startsWith("pi-orchestrator[execution] "),
    JSON.stringify(bridgeOpts.promptGuidelines),
  );

  // 只有环境变量、没有真实运行目录：不认作桥子进程，照常按主会话门控。
  clearDelegationEnv();
  process.env.PI_SUBAGENTS_HERDR_BRIDGE = "1";
  process.env.PI_SUBAGENTS_HERDR_RUN_ID = runId;
  process.env.PI_SUBAGENTS_HERDR_RUNTIME_DIR = join(root, "pi-subagents-herdr-missing-abcdefgh");
  const notBridge = await boot([...BASE_TOOLS, ...LOOP_TOOLS]);
  check("仅环境变量伪桥：仍按主会话锁工具", notBridge.active().includes("subagent") && !notBridge.active().includes("bash"), notBridge.active().join(","));

  // 运行目录是软链或名字不符：同样不认。
  clearDelegationEnv();
  process.env.PI_SUBAGENTS_HERDR_BRIDGE = "1";
  process.env.PI_SUBAGENTS_HERDR_RUN_ID = runId;
  process.env.PI_SUBAGENTS_HERDR_RUNTIME_DIR = join(root, "not-a-placed-dir");
  mkdirSync(join(root, "not-a-placed-dir"), { recursive: true });
  const wrongName = await boot([...BASE_TOOLS, ...LOOP_TOOLS]);
  check("运行目录名不符：仍按主会话锁工具", !wrongName.active().includes("bash"), wrongName.active().join(","));

  clearDelegationEnv();
  rmSync(root, { recursive: true, force: true });
}

// 4. 缺后端：暂停限制但保留档位，不持久化成 off
{
  clearDelegationEnv();
  const bare = ["read", "bash", "edit", "ask_user_question"];
  const b = await boot(bare);
  check("无调度后端：不收紧", b.active().includes("bash"), b.active().join(","));
  check("无调度后端：降级提示", b.notifications.some((n) => n.text.includes("已暂停工具限制")));
  check("无调度后端：档位仍是 delegate", (await statusText(b)).includes("mode: delegate"));
  check("无调度后端：状态标降级", String(b.statuses["pi-orchestrator"]).includes("降级"), String(b.statuses["pi-orchestrator"]));
  clearDelegationEnv();
}

// 5. 派发路径只看「有没有注册」：只装一个 loop 后端也够
{
  for (const loop of LOOP_TOOLS) {
    clearDelegationEnv();
    const b = await boot(["read", "bash", "ask_user_question", loop]);
    check(`${loop} 单独存在即算调度`, b.active().includes(loop) && !b.active().includes("bash"), b.active().join(","));
    check(`${loop} 单独存在不降级`, !b.notifications.some((n) => n.text.includes("已暂停工具限制")));
    check(`${loop} 单独存在时 dispatch 只列它`, new RegExp(`dispatch:.*${loop}`).test(await statusText(b)));
  }
  clearDelegationEnv();
}

// 6. 加载顺序：后端工具在本扩展 session_start 之后注册，仍要保留并在 off 时归还
{
  clearDelegationEnv();
  const b = await boot(["read", "bash", "subagent"]);
  check("先收紧", !b.active().includes("bash"), b.active().join(","));
  b.addLoopTool("herdr_loop"); // 后端扩展后加载
  const opts: any = { promptGuidelines: [], selectedTools: [...b.active(), "herdr_loop"] };
  await runBefore(b, opts);
  check("后注册的 loop 工具保留在活动集", b.active().includes("herdr_loop"), b.active().join(","));
  check("后注册的 loop 工具仍被放行", opts.selectedTools.includes("herdr_loop"), JSON.stringify(opts.selectedTools));
  await orchestratorCommand(b)("off", b.ctx);
  check("off 归还后注册的 loop 工具", b.active().includes("herdr_loop") && b.active().includes("bash"), b.active().join(","));
  check("off 后仍无 read 之外的越界", b.active().length === 4, b.active().join(","));
  clearDelegationEnv();
}

// 7. workflow-only 模型：只注册 subagent_workflow 也算派发路径，delegate 保留并可派发
{
  clearDelegationEnv();
  const workflowOnly = ["read", "bash", "subagent_workflow", "ask_user_question"];
  const b = await boot(workflowOnly);
  check("workflow-only 仍 delegate", b.active().includes("subagent_workflow") && !b.active().includes("bash"), b.active().join(","));
  announcePermission(b);
  const opts: any = { promptGuidelines: [], selectedTools: [...b.active()] };
  await runBefore(b, opts);
  check("workflow-only 的派发工具在 selectedTools", opts.selectedTools.includes("subagent_workflow"), JSON.stringify(opts.selectedTools));
  check("workflow-only 可派发（显式 async:true）", (await b.handlers("tool_call")[0]({ toolName: "subagent_workflow", input: { script: "...", async: true } }, b.ctx)) === undefined);
  clearDelegationEnv();
}

// 8. session_tree：分支无状态时按默认重算，不继承旧档位
{
  clearDelegationEnv();
  const b = await boot();
  await orchestratorCommand(b)("strict", b.ctx);
  check("先进入 strict", b.active().sort().join(",") === "ask_user_question,subagent,subagent_workflow", b.active().join(","));
  b.setBranch([]);
  for (const fn of b.handlers("session_tree")) await fn({}, b.ctx);
  check("无状态分支重算为默认 delegate", b.active().includes("subagent_wait") && !b.active().includes("bash"), b.active().join(","));
  check("重算后 baseline 不被污染", b.active().length > 2);
}

// 9. before_agent_start 动态工具漂移：拉回白名单，且不重复写
{
  clearDelegationEnv();
  const b = await boot();
  const before = b.writes();
  b.addDynamicTool("late_mcp_tool");
  const opts: any = { promptGuidelines: [], selectedTools: [...b.active()] };
  await runBefore(b, opts);
  check("动态工具被移出活动集", !b.active().includes("late_mcp_tool"), b.active().join(","));
  check("动态工具被移出 selectedTools", !opts.selectedTools.includes("late_mcp_tool"), JSON.stringify(opts.selectedTools));
  check("动态工具被 tool_call 拦", (await b.handlers("tool_call")[0]({ toolName: "late_mcp_tool", input: {} }, b.ctx))?.block === true);
  const afterFirst = b.writes();
  const opts2: any = { promptGuidelines: [], selectedTools: [...b.active()] };
  await runBefore(b, opts2);
  check("无漂移时不再写活动集", b.writes() === afterFirst, `${before}->${afterFirst}->${b.writes()}`);
}

// 9b. 迟注册：启动时无后端→降级；后端后注册→恢复门控，不永久降级
{
  clearDelegationEnv();
  const b = await boot(["read", "bash", "edit", "ask_user_question"]);
  check("启动时无后端先降级", b.notifications.some((n) => n.text.includes("已暂停工具限制")));
  b.pi.registerTool({ name: "subagent", defaultActive: false });
  const opts: any = { promptGuidelines: [], selectedTools: [...b.active()] };
  await runBefore(b, opts);
  const after = await statusText(b);
  check("迟注册后恢复门控", after.includes("gated: yes"), after);
  check("迟注册后端算作派发路径", after.includes("dispatch: subagent"), after);
  check("迟注册后端被计入活动集", b.active().includes("subagent"), b.active().join(","));
  check("恢复门控后 bash 仍被拦", (await b.handlers("tool_call")[0]({ toolName: "bash", input: {} }, b.ctx))?.block === true);
  await orchestratorCommand(b)("off", b.ctx);
  check(
    "off 归还原集合与迟注册工具",
    b.active().sort().join(",") === ["ask_user_question", "bash", "edit", "read", "subagent"].join(","),
    b.active().join(","),
  );
  check("off 不复活启动时被排除的工具", b.active().sort().join(",") === ["ask_user_question", "bash", "edit", "read", "subagent"].join(","));
  clearDelegationEnv();
}

// 10. --tools 不得被放宽
{
  clearDelegationEnv();
  const restricted = ["read", "bash", "subagent"];
  const h = makePi([...BASE_TOOLS]);
  h.pi.setActiveTools([...restricted]);
  await load(h.pi);
  const s = makeCtx();
  for (const fn of h.handlers("session_start")) await fn({ reason: "startup" }, s.ctx);
  check("--tools 下只留 baseline 内白名单", h.active().sort().join(",") === "subagent", h.active().join(","));
  await orchestratorCommand(h)("off", s.ctx);
  check("off 精确还原 --tools 集合", h.active().sort().join(",") === [...restricted].sort().join(","), h.active().join(","));
}

// 11. baseline 无调度工具：不激活 subagent 凑数
{
  clearDelegationEnv();
  const h = makePi([...BASE_TOOLS], ["read", "write"]);
  await load(h.pi);
  const s = makeCtx();
  for (const fn of h.handlers("session_start")) await fn({ reason: "startup" }, s.ctx);
  check("不激活 subagent 凑数", !h.active().includes("subagent") && h.active().includes("read"), h.active().join(","));
}

// 12. 持久化：会话条目带档位与 baseline
{
  clearDelegationEnv();
  const b = await boot();
  const persisted = b.entries.find((e: any) => e.customType === "pi-orchestrator-state");
  check("写入状态条目", persisted?.data?.mode === "delegate", JSON.stringify(persisted?.data));
  check("持久化含 baseline", Array.isArray(persisted?.data?.baseline) && persisted.data.baseline.length === BASE_TOOLS.length);
}

// 13. 模式规则行：只写一条、只删自己的，切档不留旧行，off 清空但不碰后端行
{
  clearDelegationEnv();
  const b = await boot();
  const opts: any = { promptGuidelines: ["keep me", "pi-orchestrator[herdr-routing] 后端规则"], selectedTools: [...b.active()] };
  await runBefore(b, opts);
  const modeLines = opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[mode] "));
  check("注入一条模式行", modeLines.length === 1, opts.promptGuidelines.join(" | "));
  check("模式行点名 loop 接口与边界", /loop 接口|子代理/.test(modeLines[0]), modeLines[0]);
  const policyLines = opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[policy] "));
  check("注入通用策略行", policyLines.length >= 8, String(policyLines.length));
  const policyText = policyLines.join("\n");
  for (const must of [
    "You are the coordinator",
    "Answer directly",
    "Delegate file access",
    "One writer per workspace",
    "explicit same-screen",
    "Verify outcomes",
    "never bypass a denial",
    "Keep conversations in Chinese",
    "never dispatch",
  ]) {
    check(`策略含「${must}」`, policyText.includes(must), must);
  }
  check(
    "策略声明联网/复杂度/时长/多步不触发同屏",
    /never for web research, complexity, duration or multi-step work/.test(policyText),
    policyText,
  );
  check("策略不教主会话自己执行", /bash|read 文件/.test(policyText) === false && policyText.includes("Delegate"), policyText);
  const policyChars = policyText.length + (modeLines[0]?.length ?? 0);
  check("策略与模式行总量受限（<= 2600 字符）", policyChars <= 2600, String(policyChars));
  const globalAgentsMd = readFileSync(resolve(HERE, "../../agent/AGENTS.md"), "utf8");
  check(
    "AGENTS.md 不再重复扩展注入的细则",
    !globalAgentsMd.includes("label 写 2–4") && !globalAgentsMd.includes("强度默认 low") && !globalAgentsMd.includes("多步依赖执行时走 loop"),
    "AGENTS.md 与注入策略重复",
  );
  // 2026-12-16 起 pi-orchestrator 停载（软链删除，源码保留），兜底路由节随之删除；
  // 全局 AGENTS.md 改为独立软规则（执行与委派），不再服务扩展注入的分工契约。
  check(
    "AGENTS.md 已随退役删除兜底路由，代理分工软规则独立成节",
    !globalAgentsMd.includes("## 代理分工") && !globalAgentsMd.includes("**常设授权**") &&
      !globalAgentsMd.includes("## 兜底路由") && globalAgentsMd.includes("## 执行与委派"),
    "AGENTS.md 与退役契约不一致",
  );
  check("AGENTS.md 常驻字符受限（<= 3800）", globalAgentsMd.length <= 3800, String(globalAgentsMd.length));
  check(
    "output:false 只限短只读侦察、不全局强制",
    policyText.includes("Pass output:false for short read-only recon") && policyText.includes("keep an explicit output"),
    policyText,
  );
  // 重复注入不叠加
  await runBefore(b, opts);
  check(
    "策略行重写后不重复",
    opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[policy] ")).length === policyLines.length,
    String(opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[policy] ")).length),
  );
  check("保留他人与后端规则行", opts.promptGuidelines.includes("keep me") && opts.promptGuidelines.includes("pi-orchestrator[herdr-routing] 后端规则"));

  await orchestratorCommand(b)("strict", b.ctx);
  await runBefore(b, opts);
  const strictLines = opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[mode] "));
  check("切档只留一条模式行", strictLines.length === 1 && strictLines[0].includes("strict"), strictLines.join(" | "));

  await orchestratorCommand(b)("off", b.ctx);
  await runBefore(b, opts);
  check("off 清空模式行", opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[mode] ")).length === 0, JSON.stringify(opts.promptGuidelines));
  check(
    "off 清空策略行",
    opts.promptGuidelines.filter((l: string) => l.startsWith("pi-orchestrator[policy] ")).length === 0,
    JSON.stringify(opts.promptGuidelines),
  );
  check("off 不碰后端规则行", opts.promptGuidelines.includes("pi-orchestrator[herdr-routing] 后端规则"));
  clearDelegationEnv();
}

// 14. 环境诊断：单侧、双侧歧义、都没有
{
  clearDelegationEnv();
  process.env.HC_TERMINAL_ID = "t7g";
  const herdr = await boot([...BASE_TOOLS, "herdr_loop"]);
  let text = await statusText(herdr);
  check("status 报 herdr 环境", text.includes("backends: rex=no herdr=yes"), text);
  check("status 报 loop 工具", text.includes("loop tools: herdr_loop"), text);
  check("status routing 指向 herdr", text.includes("routing: herdr"), text);
  clearDelegationEnv();

  process.env.REX_BLOCK = "block:abc";
  const rex = await boot([...BASE_TOOLS, "rex_loop"]);
  text = await statusText(rex);
  check("status 报 rex 环境", text.includes("backends: rex=yes herdr=no"), text);
  check("status routing 指向 rex", text.includes("routing: rex"), text);
  clearDelegationEnv();

  process.env.REX_BLOCK = "block:abc";
  process.env.HC_TERMINAL_ID = "t7g";
  const both = await boot([...BASE_TOOLS]);
  text = await statusText(both);
  check("双环境报歧义", text.includes("routing: ambiguous"), text);
  check("歧义时两个 loop 都不注册", !/dispatch:.*(rex_loop|herdr_loop)/.test(text), text);
  check("歧义时给可诊断备注", text.includes("两个 loop 后端都不注册"), text);
  const opts: any = { promptGuidelines: [], selectedTools: [...both.active()] };
  await runBefore(both, opts);
  const modeLine = opts.promptGuidelines.find((l: string) => l.startsWith("pi-orchestrator[mode] ")) ?? "";
  check("歧义模式行不指向任一后端", !/Rex 侧用 rex_loop|Herdr 侧用 herdr_loop/.test(modeLine), modeLine);
  check("歧义模式行说明两侧都不注册", modeLine.includes("都不注册"), modeLine);
  check("歧义模式行不再教『不混用』", !modeLine.includes("不混用"), modeLine);
  clearDelegationEnv();

  const none = await boot();
  check("无 loop 环境 routing none", (await statusText(none)).includes("routing: none"));
  clearDelegationEnv();
}

// 15. 静态边界：通用扩展不静态依赖任何后端
{
  const source = readFileSync(EXT, "utf8");
  for (const banned of ["./rex.ts", "./herdr.ts", "registerRex", "registerHerdr", "rex-dispatch", "herdr-app", "HC_BIN"]) {
    check(`通用扩展不引用 ${banned}`, source.includes(banned) === false, banned);
  }
  check("通用扩展只按名字放行 loop 工具", source.includes('"rex_loop"') && source.includes('"herdr_loop"'));
}

// 16. 字符串约定一致：三个扩展用同名状态条目与规则前缀
{
  const files = {
    generic: join(EXT_ROOT, "pi-orchestrator/index.ts"),
    herdr: join(EXT_ROOT, "pi-herdr/index.ts"),
    rex: join(EXT_ROOT, "pi-rex/index.ts"),
  };
  const generic = readFileSync(files.generic, "utf8");
  const herdr = readFileSync(files.herdr, "utf8");
  const rex = readFileSync(files.rex, "utf8");
  check("通用扩展用 pi-orchestrator-state", generic.includes('"pi-orchestrator-state"'));
  for (const [name, source] of Object.entries({ herdr, rex })) {
    check(`${name} 用同一规则前缀`, source.includes('"pi-orchestrator"'));
    check(`${name} 用独立 key`, /ROUTING_KEY = "[a-z]+-routing"/.test(source));
  }
  check("herdr 与 rex 的 key 不同", /ROUTING_KEY = "herdr-routing"/.test(herdr) && /ROUTING_KEY = "rex-routing"/.test(rex));
  const importsDir = (source: string, dir: string) => new RegExp(`from\\s+["'][^"']*${dir}`).test(source);
  check("后端互不 import", importsDir(herdr, "pi-rex") === false && importsDir(rex, "pi-herdr") === false);
  check("后端不 import 通用扩展", importsDir(herdr, "pi-orchestrator/") === false && importsDir(rex, "pi-orchestrator/") === false);
}

// 17. reload / 恢复：从会话状态回到 strict 并可再 off
{
  clearDelegationEnv();
  const b = await boot();
  await orchestratorCommand(b)("strict", b.ctx);
  const h3 = makePi([...BASE_TOOLS, ...LOOP_TOOLS]);
  await load(h3.pi);
  const s3 = makeCtx();
  s3.setBranch(b.entries.map((e: any) => ({ ...e })));
  for (const fn of h3.handlers("session_start")) await fn({ reason: "reload" }, s3.ctx);
  check("reload 恢复 strict", h3.active().sort().join(",") === "ask_user_question,herdr_loop,rex_loop,subagent,subagent_workflow", h3.active().join(","));
  await orchestratorCommand(h3)("off", s3.ctx);
  check("命令可再 off", h3.active().includes("bash"), h3.active().join(","));
  await orchestratorCommand(h3)("strict", s3.ctx);
  check("命令可再进 strict", h3.active().sort().join(",") === "ask_user_question,herdr_loop,rex_loop,subagent,subagent_workflow", h3.active().join(","));
  await orchestratorCommand(h3)("off", s3.ctx);
  check(
    "二次 off 仍精确恢复",
    h3.active().sort().join(",") === [...BASE_TOOLS, ...LOOP_TOOLS].sort().join(","),
    h3.active().join(","),
  );
  clearDelegationEnv();
}

// 18. 单侧后端：模式行不复述后端用法，细则只由后端 routing 行注入
{
  clearDelegationEnv();
  process.env.REX_BLOCK = "block:abc";
  const rex = await boot([...BASE_TOOLS, "rex_loop"]);
  const opts: any = { promptGuidelines: [], selectedTools: [...rex.active()] };
  await runBefore(rex, opts);
  const modeLine = opts.promptGuidelines.find((l: string) => l.startsWith("pi-orchestrator[mode] ")) ?? "";
  check("rex 模式行点名 rex_loop", modeLine.includes("rex_loop"), modeLine);
  check("rex 模式行不复述后端用法", !/Rex 侧用 rex_loop|machine='local'|layout 把/.test(modeLine), modeLine);
  check("rex 模式行声明用法在后端规则行", modeLine.includes("用法见后端规则行"), modeLine);
  clearDelegationEnv();
  process.env.HC_TERMINAL_ID = "t7g";
  const herdr = await boot([...BASE_TOOLS, "herdr_loop"]);
  const hopts: any = { promptGuidelines: [], selectedTools: [...herdr.active()] };
  await runBefore(herdr, hopts);
  const herdrMode = hopts.promptGuidelines.find((l: string) => l.startsWith("pi-orchestrator[mode] ")) ?? "";
  check("herdr 模式行点名 herdr_loop", herdrMode.includes("herdr_loop"), herdrMode);
  check("herdr 模式行不复述后端用法", !/Herdr 侧用 herdr_loop|context 核坐标/.test(herdrMode), herdrMode);
  clearDelegationEnv();
}

// 19. Herdr 技能固定段：仍在、受限、命名细则不重复 AGENTS.md
{
  const skill = readFileSync(resolve(HERE, "../../../skills/herdr-loop/SKILL.md"), "utf8");
  const begin = skill.indexOf("<!-- pi-orchestrator:herdr-routing:begin -->");
  const end = skill.indexOf("<!-- pi-orchestrator:herdr-routing:end -->");
  const section = begin >= 0 && end > begin ? skill.slice(begin, end) : "";
  check("herdr 固定段存在", section.length > 0, String(section.length));
  check("herdr 固定段常驻字符受限（<= 1000）", section.length <= 1000, String(section.length));
  check(
    "herdr 固定段保留关键边界",
    ["context", "dispatch", "peer", "--force"].every((key) => section.includes(key)),
    section,
  );
  check("herdr 固定段指向 AGENTS 命名规则而非复述", section.includes("全局 AGENTS") && !section.includes("emoji + 简短任务概要"), section);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length > 0) {
  console.log("失败项：");
  for (const f of failed) console.log(`- ${f.name}${f.detail ? `: ${f.detail}` : ""}`);
  process.exit(1);
}
