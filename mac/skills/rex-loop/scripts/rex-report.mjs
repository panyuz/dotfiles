#!/usr/bin/env bun
// rex-report.mjs — send one four-field report and submit it, in one command.
//
// Why this exists: two separate commands (`rex send`, then `rex send-key enter`)
// leave the text sitting in the input box whenever the second one is skipped.
// This script always runs them in order, and only presses enter after `rex send`
// succeeded. A failure stops the sequence, reports "unknown", and never retries
// or presses enter blindly.
//
// What it cannot check: the Pi input box content and permission dialogs are
// drawn inside the terminal. Read them with `rex capture` and stop when the box
// holds user text or a prompt is open; the preflight here is mechanical only.
import { execFile } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const exec = promisify(execFile);

export const EXIT = { ok: 0, usage: 1, preflight: 1, 'send-failed': 2, 'enter-failed': 3, 'wait-timeout': 4 };

// The report line uses one status word per state; the message keeps Chinese.
export const STATUS = {
  完成: 'reported',
  受阻: 'blocked',
  失败: 'failed',
  reported: 'reported',
  blocked: 'blocked',
  failed: 'failed',
};
export const STATUS_WORD = { reported: '完成', blocked: '受阻', failed: '失败' };
export const MAX_SUMMARY = 200;
export const SEP = '｜';

function own(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  e.exit = EXIT[code] ?? 1;
  Object.assign(e, extra);
  return e;
}

// Keep the message on one terminal line: no control characters, no newlines.
export function oneLine(value, max = MAX_SUMMARY) {
  const flat = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const MAX_REPORT_PATH = 300;
export const APP_ALIASES = { agy: 'antigravity' };

/**
 * Normalize target program name used in Rex OSC 7501 program_status records.
 */
export function normalizeApp(value = 'pi') {
  const raw = String(value ?? '').trim();
  if (!raw) return 'pi';
  return APP_ALIASES[raw] ?? raw;
}

// One rule for both scripts: the dispatcher checks it before any pane exists,
// the reporter checks it again at send time. The path is never truncated: a
// shortened path is a different file.
export function reportPath(value) {
  const path = String(value ?? '');
  if (!path.startsWith('/')) throw own('usage', '--report 必须是绝对路径');
  if (path.length > MAX_REPORT_PATH) {
    throw own('usage', `--report 过长（${path.length} 字符，上限 ${MAX_REPORT_PATH}）：不截断，请用更短路径`);
  }
  if (path.includes(SEP)) throw own('usage', `--report 不可包含 ${SEP}；报文用它分隔四项`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) throw own('usage', '--report 不可包含控制字符或换行');
  return path;
}

export function buildMessage({ taskId, status, summary, report }) {
  const id = oneLine(taskId, 80);
  const word = STATUS_WORD[STATUS[status] ?? ''];
  if (!id) throw own('usage', '缺少 --task-id');
  if (!word) {
    throw own('usage', `--status 不在允许集合（完成/受阻/失败，或 reported/blocked/failed）：${String(status ?? '')}`);
  }
  if (id.includes(SEP)) throw own('usage', `--task-id 不可包含 ${SEP}`);
  const path = reportPath(report);
  const text = oneLine(summary);
  if (!text) throw own('usage', '缺少 --summary（一句摘要）');
  if (text.includes(SEP)) throw own('usage', `--summary 不可包含 ${SEP}；报文用它分隔四项`);
  return `子代理回报${SEP}${id}${SEP}${word}${SEP}${text}${SEP}${path}`;
}

export function validateReceiptPath(value) {
  const path = String(value ?? '');
  if (!path.startsWith('/')) throw own('usage', '--receipt 必须是绝对路径');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) throw own('usage', '--receipt 不可包含控制字符或换行');
  return path;
}

/**
 * Atomically write a receipt JSON file matching receipt-protocol.mjs requirements.
 */
export function writeReceiptAtomic({ receiptPath, taskId, attemptId = 'A1', status, reportPath: rptPath }) {
  const target = validateReceiptPath(receiptPath);
  const rpt = reportPath(rptPath);
  const id = oneLine(taskId, 80);
  const attempt = oneLine(attemptId || 'A1', 40);
  const normalizedStatus = STATUS[status];
  if (!id) throw own('usage', '缺少 --task-id');
  if (!attempt) throw own('usage', '--attempt-id 不能为空');
  if (!normalizedStatus) {
    throw own('usage', `--status 不在允许集合（完成/受阻/失败，或 reported/blocked/failed）：${String(status ?? '')}`);
  }
  const payload = JSON.stringify({ taskId: id, attemptId: attempt, status: normalizedStatus, reportPath: rpt }, null, 2) + '\n';
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, payload, 'utf8');
  renameSync(tmp, target);
  return { path: target, taskId: id, attemptId: attempt, status: normalizedStatus, reportPath: rpt };
}

const BLOCK_PROMPT_RE = /Allow once|Allow always|授予文件访问权限|Do you want to|Press Enter to continue|Enter passphrase|Password:|\[y\/N\]|\(y\/n\)|\[Y\/n\]/i;
const PLACEHOLDER_RE = /^(?:Ask anything|Type a message|Send a message|Message|\.\.\.|\s*)$/i;
const DRAFT_PROMPT_RE = /^[❯›>]\s+(.+)$/;

/**
 * Inspect the tail of a terminal capture for permission dialogs or unsent user draft text.
 */
export function inspectCaptureSafety(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .filter(l => l.trim() !== '')
    .slice(-15);
  for (const line of lines) {
    if (BLOCK_PROMPT_RE.test(line)) {
      return { safe: false, reason: `检测到交互或权限提示：${line.trim().slice(0, 80)}` };
    }
  }
  for (const line of lines.slice(-5)) {
    const m = line.trim().match(DRAFT_PROMPT_RE);
    if (m && !PLACEHOLDER_RE.test(m[1].trim())) {
      return { safe: false, reason: `检测到输入框存在未提交内容：${m[1].trim().slice(0, 80)}` };
    }
  }
  return { safe: true, reason: null };
}

// Mechanical preflight: the block is in the session, and the target program
// reports status there. The visual checks stay with the caller.
export async function preflight({ session, block, call, force = false, app = 'pi' }) {
  const expectedApp = normalizeApp(app);
  const view = await call(['session', 'inspect', session, '--json']);
  const inSession = (view.windows ?? []).some(w => (w.layers ?? []).some(l => (l.blocks ?? []).some(b => b.block_id === block)));
  if (!inSession) throw own('preflight', `目标 block 不在该会话中：${block}`, { block, session_id: view.session_id });
  if (force) return { session_id: view.session_id, app: expectedApp, pi: null, program: null, forced: true };
  let records = null;
  try {
    records = (await call(['api', 'call', '-s', session, 'com.superlogical.terminal.program_status', JSON.stringify({ block_id: block })]))?.records;
  } catch {
    records = null;
  }
  const matched = (records ?? []).find(r => !r.id && (r.app === expectedApp || r.effective_app === expectedApp));
  if (!matched) {
    const errorMsg = expectedApp === 'pi'
      ? '目标 pane 没有 Pi 运行状态：无法确认它仍是 Pi 交互会话'
      : `目标 pane 没有 ${expectedApp} 运行状态：无法确认它仍是 ${expectedApp} 交互会话`;
    throw own('preflight', errorMsg, { block, expected_app: expectedApp, records_seen: Array.isArray(records) ? records.length : null });
  }
  const program = { app: matched.app ?? matched.effective_app ?? expectedApp, state: matched.state, msg: matched.msg };
  return {
    session_id: view.session_id,
    app: expectedApp,
    pi: expectedApp === 'pi' ? { state: matched.state, msg: matched.msg } : null,
    program,
    forced: false,
  };
}

async function rex(args) {
  const { stdout } = await exec('rex', args, { timeout: 12000, maxBuffer: 4 * 1024 * 1024 });
  const text = stdout.trim();
  if (text === '') return { ok: true };
  try {
    return JSON.parse(text);
  } catch {
    // `rex send` prints nothing on success; anything else is kept as text.
    return { ok: true, raw: text };
  }
}

const defaultSleep = ms => new Promise(r => setTimeout(r, ms));

function captureText(res) {
  if (typeof res === 'string') return res;
  if (res && typeof res === 'object') return String(res.raw ?? res.text ?? res.output ?? '');
  return '';
}

// Write receipt (when requested), preflight, optionally wait-safe, then send and press enter.
export async function report(o, call = rex, deps = {}) {
  let message;
  try {
    message = buildMessage(o);
    if (o.receipt !== undefined) validateReceiptPath(o.receipt);
  } catch (e) {
    return { ok: false, code: e.code ?? 'usage', exit: e.exit ?? 1, stage: 'validate', error: e.message, sent: false, pressed_enter: false };
  }
  const send = ['send', '-s', o.session, '-b', o.block, message];
  const enter = ['send-key', '-s', o.session, '-b', o.block, 'enter'];
  if (o.dryRun) {
    return {
      ok: true,
      code: 'ok',
      dry_run: true,
      message,
      commands: [send, enter],
      ...(o.receipt ? { receipt: { path: o.receipt, attemptId: o.attemptId ?? 'A1', status: STATUS[o.status] } } : {}),
      ...(o.waitSafe ? { wait_safe: true } : {}),
    };
  }

  let receiptMeta = null;
  if (o.receipt !== undefined) {
    try {
      const writeReceipt = deps.writeReceipt ?? writeReceiptAtomic;
      receiptMeta = writeReceipt({
        receiptPath: o.receipt,
        taskId: o.taskId,
        attemptId: o.attemptId ?? 'A1',
        status: o.status,
        reportPath: o.report,
      });
    } catch (e) {
      return {
        ok: false,
        code: e.code ?? 'usage',
        exit: e.exit ?? 1,
        stage: 'receipt',
        error: e.message,
        sent: false,
        pressed_enter: false,
        receipt_written: false,
      };
    }
  }

  let pf = null;
  try {
    pf = await preflight({ session: o.session, block: o.block, call, force: o.force, app: o.app });
  } catch (e) {
    return {
      ok: false, code: 'preflight', exit: EXIT.preflight, stage: 'preflight',
      error: e.message, sent: false, pressed_enter: false,
      ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
      instruction: '未发送。核对目标 block 与会话状态后再决定，不盲目重试',
    };
  }

  let waitRounds = 0;
  if (o.waitSafe) {
    const now = deps.now ?? Date.now;
    const sleep = deps.sleep ?? defaultSleep;
    const intervalMs = o.waitIntervalMs ?? 60000;
    const timeoutMs = o.waitTimeoutMs ?? 600000;
    const start = now();
    while (true) {
      if (waitRounds > 0) {
        try {
          pf = await preflight({ session: o.session, block: o.block, call, force: o.force, app: o.app });
        } catch (e) {
          return {
            ok: false,
            code: 'preflight',
            exit: EXIT.preflight,
            stage: 'wait-safe',
            error: `安全等待期间目标失效：${e.message}`,
            sent: false,
            pressed_enter: false,
            wait_rounds: waitRounds,
            ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
            instruction: '目标 block 或会话状态已失效，停止等待；回执已保留',
          };
        }
      }
      const cap = await call(['capture', '-s', o.session, '-b', o.block, '--trim']);
      const safety = inspectCaptureSafety(captureText(cap));
      if (safety.safe) break;
      const elapsed = now() - start;
      if (elapsed >= timeoutMs) {
        return {
          ok: false,
          code: 'wait-timeout',
          exit: EXIT['wait-timeout'],
          stage: 'wait-safe',
          status: 'blocked',
          error: `安全等待超时（${timeoutMs} ms）：${safety.reason}`,
          reason: safety.reason,
          wait_rounds: waitRounds,
          sent: false,
          pressed_enter: false,
          ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
          instruction: '目标持续受阻超时未发送；回执已保留，请人工或补收核对',
        };
      }
      waitRounds += 1;
      await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - elapsed)));
    }
  }

  try {
    await call(send);
  } catch (e) {
    return {
      ok: false, code: 'send-failed', exit: EXIT['send-failed'], stage: 'send', status: 'unknown',
      error: String(e.message ?? e), sent: false, pressed_enter: false,
      target: { session: o.session, block: o.block }, message, preflight: pf,
      ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
      instruction: 'send 失败：未按 enter。状态未知，先 rex capture 核对输入框，再决定是否重发；不要连发 enter',
    };
  }

  try {
    await call(enter);
  } catch (e) {
    return {
      ok: false, code: 'enter-failed', exit: EXIT['enter-failed'], stage: 'enter', status: 'unknown',
      error: String(e.message ?? e), sent: true, enter_attempted: true, pressed_enter: false,
      target: { session: o.session, block: o.block }, message, preflight: pf,
      ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
      instruction: '文本已送进终端但 enter 未确认。先 rex capture：文本还在输入框就只补一次 enter；文本已提交就不要重发',
    };
  }

  return {
    ok: true, code: 'ok', exit: EXIT.ok, status: 'sent',
    sent: true, pressed_enter: true,
    target: { session: o.session, block: o.block }, message,
    preflight: pf,
    ...(o.waitSafe ? { wait_safe: true, wait_rounds: waitRounds } : {}),
    ...(receiptMeta ? { receipt_written: true, receipt: receiptMeta } : {}),
    note: 'send 与 enter 都已返回成功；这只证明终端收到输入，不证明主代理已处理',
  };
}

export const USAGE = `rex-report.mjs — 一次命令完成回报：rex send 后自动按 enter

用法：
  bun rex-report.mjs --session SESSION --block BLOCK --task-id ID \\
       --status 完成|受阻|失败 --summary TEXT --report PATH \\
       [--receipt PATH] [--attempt-id ID] [--wait-safe] \\
       [--wait-interval-ms MS] [--wait-timeout-ms MS] \\
       [--app APP] [--dry-run] [--force]

必填：
  --session SESSION    目标会话完整 ID（session:...）
  --block BLOCK        主代理回报 block 完整 ID（block:...）
  --task-id ID         任务编号，报文第一项
  --status WORD        完成 / 受阻 / 失败（也接受 reported / blocked / failed）
  --summary TEXT       一句摘要（单行，不写报告正文）
  --report PATH        报告绝对路径

可选：
  --receipt PATH       回执绝对路径（发送前原子写入 JSON，符合 receipt-protocol）
  --attempt-id ID      回执中的尝试 ID（搭配 --receipt，默认 A1）
  --wait-safe          发送前自动 rex capture 核对；遇提示或草稿时只读等待至安全
  --wait-interval-ms   --wait-safe 重检间隔毫秒数（默认 60000）
  --wait-timeout-ms    --wait-safe 超时毫秒数（默认 600000）
  --app APP            目标 pane 程序名，默认 pi；回报 AGY 主窗格传 antigravity（别名 agy）
  --dry-run            只打印两条命令，不发不按
  --force              跳过“目标 pane 有对应程序运行状态”的机械核查（block 必须在会话中）
  --help               显示本说明

参数也接受 --key=value 写法。--report 上限 300 字符，超长直接拒绝，不截断。

行为与顺序：
  1 若传 --receipt：先原子写回执 JSON。
  2 机械核查：block 在会话中；目标 pane 有 app 与 --app 一致的程序状态（默认 pi）。
  3 若传 --wait-safe：只读抓屏核对无弹窗且输入框无草稿，受阻时按间隔等待。
  4 rex send -s S -b B '<四项报文>'
  5 仅当第 4 步成功：rex send-key -s S -b B enter
未传 --wait-safe 时，发送前仍需自己 rex capture 核对：输入框没有用户文字、没有权限或密码提示。
send 失败不按 enter；enter 失败报状态未知。两种情况都不自动重试。

退出码：
  0 已发送并已按 enter
  1 参数错误、回执写入失败或机械核查未通过（未发送）
  2 send 失败（未按 enter，状态未知）
  3 enter 失败（文本已送出，提交未确认）
  4 --wait-safe 安全等待超时（未发送，回执已保留）
`;

function parsePositiveInt(val, flag) {
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) throw own('usage', `${flag} 需要正整数毫秒：${String(val)}`);
  return n;
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    let k = argv[i];
    if (k === '--help' || k === '-h') { o.help = true; i -= 1; continue; }
    if (k === '--dry-run') { o.dryRun = true; i -= 1; continue; }
    if (k === '--force') { o.force = true; i -= 1; continue; }
    if (k === '--wait-safe') { o.waitSafe = true; i -= 1; continue; }
    let v;
    const eq = String(k).startsWith('--') ? String(k).indexOf('=') : -1;
    if (eq > 2) { v = String(k).slice(eq + 1); k = String(k).slice(0, eq); i -= 1; }
    else {
      v = argv[i + 1];
      if (v === undefined) throw own('usage', `参数缺少值：${k}`);
    }
    if (k === '--session') o.session = v;
    else if (k === '--block') o.block = v;
    else if (k === '--task-id') o.taskId = v;
    else if (k === '--status') o.status = v;
    else if (k === '--summary') o.summary = v;
    else if (k === '--report') o.report = v;
    else if (k === '--receipt') o.receipt = v;
    else if (k === '--attempt-id') o.attemptId = v;
    else if (k === '--wait-interval-ms') o.waitIntervalMs = parsePositiveInt(v, k);
    else if (k === '--wait-timeout-ms') o.waitTimeoutMs = parsePositiveInt(v, k);
    else if (k === '--app') o.app = v;
    else throw own('usage', `未知参数：${k}`);
  }
  if (o.help) return o;
  for (const k of ['session', 'block', 'taskId', 'status', 'report']) {
    if (!o[k]) throw own('usage', `缺少 --${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`);
  }
  return o;
}

async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) {
    console.log(JSON.stringify({ ok: false, code: e.code ?? 'usage', error: e.message, usage: 'bun rex-report.mjs --help' }));
    process.exitCode = e.exit ?? 1; return;
  }
  if (o.help) { process.stdout.write(USAGE); process.exitCode = 0; return; }
  const out = await report(o);
  console.log(JSON.stringify(out));
  process.exitCode = out.exit ?? (out.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(e => {
    console.log(JSON.stringify({ ok: false, code: 'unknown-error', status: 'unknown', error: e.message, pressed_enter: false, instruction: '状态未知：先 rex capture 核对，不盲目重试' }));
    process.exitCode = 1;
  });
}
