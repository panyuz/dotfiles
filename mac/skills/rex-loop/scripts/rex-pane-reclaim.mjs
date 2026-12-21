#!/usr/bin/env bun
// rex-pane-reclaim.mjs — 同屏 pane 惰性回收 helper（确定性、可注入、可独立运行）
//
// 职责边界：
//   - 终态判定：读 pi-subagents 的 `<tempRoot>/async-subagent-runs/<runId>/status.json`，
//     只认 complete / failed / stopped 三种终态；paused、partial、running、缺文件、
//     解析失败一律「不回收」（调用方如实报告）。
//   - 关闭执行：`close` 子命令做 `rex block close` + 有界 `rex block inspect`（退出码 3 =
//     已消失）核验；gone 才算成功。扩展不发裸 close，只调用本 helper。
//   - 本脚本不判断归属（journal / parent binding 属 pi-rex 扩展），也不关闭进程：
//     close 的是已经终态、由 pi-rex 扩展核验过归属的 pane。
//
// 用法：
//   bun rex-pane-reclaim.mjs status --run <runId> [--temp-root <dir>]
//   bun rex-pane-reclaim.mjs close  --session <session:id> --pane <block:id> [--temp-root <dir>]
// 子代理进程（PI_LOOP_ROLE=peer / PI_SUBAGENT_CHILD=1）拒绝执行 close。

import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const SESSION_ID = new RegExp(`^session:${UUID}$`);
const BLOCK_ID = new RegExp(`^block:${UUID}$`);

export const CLOSE_POLLS = 3;
export const CLOSE_POLL_MS = 300;
/** 只认这三种终态；其余（paused/partial/rejected/running/未知）一律保留。 */
export const TERMINAL_RECLAIM_STATES = ['complete', 'failed', 'stopped'];

export const HELP = `同屏 pane 惰性回收 helper
status  bun rex-pane-reclaim.mjs status --run <runId> [--temp-root <dir>]
close   bun rex-pane-reclaim.mjs close --session <session:id> --pane <block:id> [--temp-root <dir>]
close 需要 pi-rex 扩展先核验归属与终态；本脚本只执行 close 并核验 pane 消失。`;

/** pi-subagents 临时根：与上游 shared/types.js 的 TEMP_ROOT_DIR 解析保持一致。 */
export function tempRoot(parts = {}) {
  const env = parts.env ?? process.env;
  const tmpdir = parts.tmpdir ?? os.tmpdir();
  const configured = String(env.PI_SUBAGENTS_TEMP_ROOT ?? '').trim();
  if (configured) return path.resolve(configured);
  const getuid = parts.getuid ?? process.getuid?.bind(process);
  const scope = typeof getuid === 'function' ? `uid-${getuid()}` : 'unknown';
  return path.join(tmpdir, `pi-subagents-${scope}`);
}

export function asyncRunsDir(parts = {}) {
  return path.join(tempRoot(parts), 'async-subagent-runs');
}

/** 读一次 `<baseDir>/<runId>/status.json`；只认普通文件，任何失败返回 null（状态未知）。 */
export function readRunStatus(baseDir, runId) {
  if (typeof runId !== 'string' || !runId || runId.includes('/') || runId.includes('\\') || runId.startsWith('.')) return null;
  let info;
  try {
    info = lstatSync(path.join(baseDir, runId, 'status.json'));
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  try {
    return JSON.parse(readFileSync(path.join(baseDir, runId, 'status.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 终态判定：stopped 标记 / stopped 状态优先；然后 complete、failed。
 * 其余（含缺文件、paused、partial、running）返回 terminal:false，并带原因。
 */
export function classifyRunStatus(data) {
  if (!data || typeof data !== 'object') {
    return { found: false, terminal: false, status: null, state: null, reason: 'status-missing' };
  }
  const state = typeof data.state === 'string' ? data.state : null;
  const stopped = data.stopped === true || state === 'stopped';
  const status = stopped ? 'stopped' : state === 'complete' ? 'complete' : state === 'failed' ? 'failed' : null;
  return {
    found: true,
    terminal: status !== null,
    status,
    state,
    reason: status ?? `state:${state ?? 'unknown'}`,
  };
}

/**
 * close + 有界核验。runRex(args) 返回 `{ status, stdout }`（status 为 rex 退出码）。
 * 退出码 3 = block 已不存在（gone）。返回 `{ gone, attempts, already?, error? }`，不抛异常。
 */
export async function closeAndVerifyPane(runRex, sessionId, paneId, options = {}) {
  const polls = options.polls ?? CLOSE_POLLS;
  const pollMs = options.pollMs ?? CLOSE_POLL_MS;
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const gone = (result) => result?.status === 3;
  const first = await runRex(['block', 'inspect', '-s', sessionId, paneId]);
  if (gone(first)) return { gone: true, attempts: 0, already: true };
  const closed = await runRex(['block', 'close', '-s', sessionId, paneId]);
  if (closed.status !== 0 && closed.status !== 3) {
    return { gone: false, attempts: 0, error: `block close 退出码 ${closed.status}` };
  }
  for (let attempt = 1; attempt <= polls; attempt += 1) {
    if (pollMs > 0) await wait(pollMs);
    const probe = await runRex(['block', 'inspect', '-s', sessionId, paneId]);
    if (gone(probe)) return { gone: true, attempts: attempt };
  }
  return { gone: false, attempts: polls, error: `close 后 pane 仍在（核验 ${polls} 次）` };
}

/** execFile 包装：命令与参数都走数组，不经 shell；status 取退出码，stdout 原样返回。 */
function runRexCli(args, timeoutMs = 15000) {
  return new Promise((done) => {
    execFile('rex', args, { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      done({ status: code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

function isRunnerProcess(env = process.env) {
  return env.PI_LOOP_ROLE === 'peer' || env.PI_SUBAGENT_CHILD === '1';
}

async function main(argv) {
  const [command, ...rest] = argv;
  const flag = (name) => {
    const index = rest.indexOf(name);
    return index >= 0 ? String(rest[index + 1] ?? '') : '';
  };
  const parts = flag('--temp-root') ? { env: { PI_SUBAGENTS_TEMP_ROOT: flag('--temp-root') } } : {};
  if (command === 'status') {
    const run = flag('--run');
    const data = readRunStatus(asyncRunsDir(parts), run);
    const verdict = classifyRunStatus(data);
    console.log(JSON.stringify({ ok: true, command: 'status', run, ...verdict }));
    return;
  }
  if (command === 'close') {
    if (isRunnerProcess()) {
      console.log(JSON.stringify({ ok: false, command: 'close', gone: false, error: '子代理进程不执行 close' }));
      process.exitCode = 1;
      return;
    }
    const sessionId = flag('--session');
    const paneId = flag('--pane');
    if (!SESSION_ID.test(sessionId) || !BLOCK_ID.test(paneId)) {
      console.log(JSON.stringify({ ok: false, command: 'close', gone: false, error: 'session/pane 必须是完整 ID' }));
      process.exitCode = 1;
      return;
    }
    const result = await closeAndVerifyPane(runRexCli, sessionId, paneId);
    console.log(JSON.stringify({ ok: result.gone === true, command: 'close', ...result }));
    if (result.gone !== true) process.exitCode = 1;
    return;
  }
  console.log(HELP);
  if (command) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
