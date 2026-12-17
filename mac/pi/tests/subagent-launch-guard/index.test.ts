/**
 * subagent-launch-guard 回归（Bun，离线）。
 * 只测纯决策函数与进程判定，不启动 Pi、不派发真实子代理。
 * 运行：bun mac/pi/tests/subagent-launch-guard/index.test.ts
 */

import { join } from "node:path";

const HERE = new URL(".", import.meta.url).pathname;
const EXT = join(HERE, "../../agent/extensions/subagent-launch-guard.ts");

const { evaluateSubagentLaunch, requestsForegroundLaunch, isChildLikeProcess, SUBAGENT_LAUNCH_TOOL } =
  await import(EXT);

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    pass++;
    console.log(`ok - ${name}`);
  } else {
    fail++;
    console.error(`FAIL - ${name}`);
  }
}

// ---- requestsForegroundLaunch ----
check("async:false 判为前台", requestsForegroundLaunch({ async: false }) === true);
check("clarify:true 判为前台", requestsForegroundLaunch({ clarify: true }) === true);
check("foregroundOnly:true 判为前台", requestsForegroundLaunch({ foregroundOnly: true }) === true);
check("async:true 不是前台", requestsForegroundLaunch({ async: true }) === false);
check("省略 async 不是前台（后台默认/workflowAwaitAsync）", requestsForegroundLaunch({ key: "a" }) === false);
check("options 里的 async:false 不算（顶层 only，同原门）", requestsForegroundLaunch({ options: { async: false } }) === false);
check("非对象输入安全返回 false", requestsForegroundLaunch(null) === false && requestsForegroundLaunch("x") === false);

// ---- evaluateSubagentLaunch：fail-closed（权限未就绪）----
for (const evidence of ["absent", "unverified"] as const) {
  check(`${evidence} 时连后台也拒`, typeof evaluateSubagentLaunch({ async: true }, evidence) === "string");
  check(`${evidence} 时前台也拒`, typeof evaluateSubagentLaunch({ async: false }, evidence) === "string");
}

// ---- evaluateSubagentLaunch：ready 下只拦前台 ----
check("ready + 省略 async 放行（workflow 正常路径）", evaluateSubagentLaunch({ key: "a", task: "t" }, "ready") === undefined);
check("ready + async:true 放行", evaluateSubagentLaunch({ key: "a", async: true }, "ready") === undefined);
check("ready + async:false 拒", typeof evaluateSubagentLaunch({ key: "a", async: false }, "ready") === "string");
check("ready + clarify:true 拒", typeof evaluateSubagentLaunch({ key: "a", clarify: true }, "ready") === "string");
check("ready + foregroundOnly:true 拒", typeof evaluateSubagentLaunch({ key: "a", foregroundOnly: true }, "ready") === "string");
check("拒绝理由提到改法（async:true / workflowAwaitAsync）", (evaluateSubagentLaunch({ async: false }, "ready") ?? "").includes("workflowAwaitAsync"));

// ---- 常规工具不受影响：决策函数只对 subagent_launch 被调用由 handler 保证，这里锁常量 ----
check("hook 只认 subagent_launch 一个工具名", SUBAGENT_LAUNCH_TOOL === "subagent_launch");

// ---- 子进程判定 ----
check("PI_SUBAGENT_CHILD=1 视为子进程不装 hook", isChildLikeProcess({ PI_SUBAGENT_CHILD: "1" }) === true);
check("PI_LOOP_ROLE=peer 视为子进程", isChildLikeProcess({ PI_LOOP_ROLE: "peer" }) === true);
check("放置桥子进程视为子进程", isChildLikeProcess({ PI_SUBAGENTS_HERDR_BRIDGE: "1" }) === true);
check("普通父进程不跳过", isChildLikeProcess({}) === false);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
