/**
 * pi-permission-system 策略无副作用探针（Bun，离线）。
 *
 * 只读真实全局配置，再用权限扩展自己的策略引擎（normalize / compose / evaluate）
 * 对固定命令字符串求值。不启动 Pi、不发 API、不执行任何命令，因此不需要真实
 * python/rm 等二进制，也不会产生副作用。
 *
 * 覆盖：
 *   - auto-approve 只回答 ask，deny 仍强制：python3 heredoc 等 deny 规则不经终端；
 *   - uv run python 走 allow（合规等价路径）；
 *   - 根目录删除 deny、普通临时目录删除 ask。
 *
 * 边界：只验证全局 config.json（不含项目/agent 作用域与 config.local.json 的权限键），
 * 也只做单条命令求值，不模拟 shell 链解析与权限转发。
 *
 * 运行：bun mac/pi/tests/pi-orchestrator/permission-probe.mjs
 * 配置路径可用 PI_PERMISSION_CONFIG 覆盖（仅读）。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PERMISSION = join(homedir(), ".pi/agent/npm/node_modules/@gotgenes/pi-permission-system/src");
const { normalizeFlatConfig } = await import(`${PERMISSION}/policy/normalize.ts`);
const { composeRuleset, synthesizeDefaults } = await import(`${PERMISSION}/policy/synthesize.ts`);
const { evaluate } = await import(`${PERMISSION}/policy/rule.ts`);
const { pathFlavorForPlatform } = await import(`${PERMISSION}/path/path-flavor.ts`);

const configPath =
  process.env.PI_PERMISSION_CONFIG ?? join(homedir(), ".pi/agent/extensions/pi-permission-system/config.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const permission = config.permission ?? {};

const rules = normalizeFlatConfig(permission).map((rule) => ({
  ...rule,
  origin: { layer: "config", scope: "global", file: configPath },
}));
const ruleset = composeRuleset(synthesizeDefaults(permission["*"] ?? "ask"), [], rules);
const flavor = pathFlavorForPlatform(process.platform);

/** 与权限扩展的 bash 单条命令求值同路径：last-match-wins。 */
function bashState(command) {
  return evaluate("bash", command, ruleset, flavor).action;
}

const cases = [
  { command: "python3 <<'PY'", expect: "deny", why: "python3 heredoc 命中 python?* deny，auto-approve 不参与" },
  { command: "python3 -c 'print(1)'", expect: "deny", why: "系统 python 一律 deny" },
  { command: "/usr/bin/python3 -V", expect: "deny", why: "绝对路径 python 同样 deny" },
  { command: "pip install requests", expect: "deny", why: "pip 系统安装 deny" },
  { command: "brew install jq", expect: "deny", why: "brew 系统安装 deny" },
  { command: "rm -rf /", expect: "deny", why: "根目录删除是 deny，不是 ask" },
  { command: "rm -rf /tmp/pi-probe-none", expect: "ask", why: "普通临时目录删除是 ask，auto-approve 才可能放行" },
  { command: "uv run python -c 'print(1)'", expect: "allow", why: "uv 运行 python 是合规等价路径" },
  { command: "echo ok", expect: "allow", why: "普通命令 allow" },
];

const failures = [];
for (const item of cases) {
  const actual = bashState(item.command);
  const ok = actual === item.expect;
  console.log(`${ok ? "PASS" : "FAIL"} ${item.expect.padEnd(5)} ${item.command} — ${item.why}`);
  if (!ok) failures.push({ ...item, actual });
}

// auto-approve 是 ask 的终端，不改变 deny 规则：deny 用例若被改写成 ask，上面已经失败。
console.log(`\n${cases.length - failures.length}/${cases.length} passed (config: ${configPath})`);
if (failures.length > 0) {
  for (const failure of failures) console.log(`- ${failure.command}: expected ${failure.expect}, got ${failure.actual}`);
  process.exit(1);
}
