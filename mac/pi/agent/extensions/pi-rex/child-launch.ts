// child-launch.ts — Rex 同屏原生子代理的 --auto-approve 注入（纯函数，零依赖）。
//
// 背景：pi-subagents 0.90.0 的 Rex 原生放置（machine:local + Rex 后端）用
// `getPiSpawnCommand()`（src/runs/shared/pi-spawn.js）解析 pi 可执行文件，
// 优先读环境变量 PI_SUBAGENT_PI_BINARY；子进程 argv 只含
// --no-skills/--no-context-files/--model（herdr-placed-run.js serializeHerdrPiLaunch），
// 任务提示词经 rex send 发送，不在 argv。把 PI_SUBAGENT_PI_BINARY 指向
// bin/pi-rex-child（非 print 模式前置 --auto-approve）即可让该子进程
// 自动批准 ask；deny 仍拒绝。普通后台子代理走 in-process SDK，不经过
// 该解析；Herdr 子代理由 herdr daemon 启动，同样不经过。
//
// 本模块只做判定与赋值，不探测 Rex 状态、不改文件：
//   - 开关 PI_REX_CHILD_AUTO_APPROVE=off/0/false 时不设（回滚用）
//   - PI_SUBAGENT_PI_BINARY 已有非空值时不覆盖（用户自己的指向优先）
//   - wrapper 文件不存在时不设（安装残缺时退回上游默认行为）
// 幂等：/reload 重跑结果一致。

import { existsSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME ?? "";

/** pi-subagents 解析原生 pi 可执行文件用的环境变量（上游常量）。 */
export const CHILD_LAUNCHER_ENV = "PI_SUBAGENT_PI_BINARY";
/** 本模块的回滚开关。 */
export const SWITCH_ENV = "PI_REX_CHILD_AUTO_APPROVE";

/** wrapper 安装位置；HOME 缺失时为空串（视为未安装）。 */
export const LAUNCHER_PATH = join(HOME, ".pi/agent/bin/pi-rex-child");

/** 关闭值判定：off / 0 / false（大小写与首尾空白不敏感）。 */
export function isSwitchOff(value: string | undefined): boolean {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "off" || v === "0" || v === "false";
}

export type LauncherResult =
  | { ok: true; applied: boolean; launcher?: string; skip?: "already-set" | "switch-off" | "missing" }
  | { ok: false };

/** 只判定不赋值；env 缺 HOME 或 wrapper 不存在时返回不命中。 */
export function resolveRexChildLauncher(env: NodeJS.ProcessEnv = process.env): LauncherResult {
  if (isSwitchOff(env[SWITCH_ENV])) return { ok: true, applied: false, skip: "switch-off" };
  const existing = String(env[CHILD_LAUNCHER_ENV] ?? "").trim();
  if (existing) return { ok: true, applied: false, skip: "already-set" };
  if (!LAUNCHER_PATH || !existsSync(LAUNCHER_PATH)) return { ok: true, applied: false, skip: "missing" };
  return { ok: true, applied: false, launcher: LAUNCHER_PATH };
}

/** 判定并写回本进程 env；返回 wrapper 路径（未设则 undefined）与跳过原因。 */
export function applyRexChildLauncher(env: NodeJS.ProcessEnv = process.env): LauncherResult {
  const resolved = resolveRexChildLauncher(env);
  if (resolved.ok && resolved.launcher) {
    env[CHILD_LAUNCHER_ENV] = resolved.launcher;
    return { ok: true, applied: true, launcher: resolved.launcher };
  }
  return resolved;
}
