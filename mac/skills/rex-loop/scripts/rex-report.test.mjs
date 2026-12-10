import { test, expect, describe } from 'bun:test';
import { mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMessage, oneLine, parseArgs, preflight, report, writeReceiptAtomic, inspectCaptureSafety, MAX_SUMMARY, USAGE } from './rex-report.mjs';
import { inspectReceipt } from './receipt-protocol.mjs';
import { taskBrief } from './rex-dispatch.mjs';

// ---------- fake Rex ----------
function fakeRex({ blocks = ['block:main'], pi = true, app = 'pi', sendFails = false, enterFails = false, captures = ['> '] } = {}) {
  const state = { calls: [], sends: 0, enters: 0, captures: 0 };
  state.call = async args => {
    state.calls.push(args);
    if (args[0] === 'session') {
      return { session_id: 'session:s', windows: [{ window_id: 'w0', layers: [{ kind: 'tiled', blocks: blocks.map(b => ({ block_id: b })) }] }] };
    }
    if (args[0] === 'api' && args[1] === 'call') {
      return { records: pi ? [{ state: 'done', app, effective_app: app, msg: '🛠️ 任务' }] : [{ id: 'subagents/x', app: 'pi-subagents' }] };
    }
    if (args[0] === 'capture') {
      const idx = Math.min(state.captures, captures.length - 1);
      state.captures += 1;
      return { ok: true, raw: captures[idx] };
    }
    if (args[0] === 'send') { state.sends += 1; if (sendFails) { const e = Error('socket closed'); e.code = 4; throw e; } return { ok: true }; }
    if (args[0] === 'send-key') { state.enters += 1; if (enterFails) { const e = Error('timeout'); e.killed = true; throw e; } return { ok: true }; }
    throw Error('unexpected call ' + args[0]);
  };
  return state;
}

const base = () => ({
  session: 'session:s', block: 'block:main', taskId: 'impl-1',
  status: '完成', summary: '实现完成', report: '/task/report-impl-1.md',
});

// ---------- message ----------
describe('报文构造', () => {
  test('四项顺序固定，状态词归一', () => {
    expect(buildMessage(base())).toBe('子代理回报｜impl-1｜完成｜实现完成｜/task/report-impl-1.md');
    expect(buildMessage({ ...base(), status: '受阻' })).toContain('｜受阻｜');
    expect(buildMessage({ ...base(), status: '失败' })).toContain('｜失败｜');
    expect(buildMessage({ ...base(), status: 'blocked' })).toContain('｜受阻｜');
  });

  test('摘要压成单行、去控制字符、超长截断', () => {
    expect(oneLine('  a\n\nb\tc  ')).toBe('a b c');
    expect(oneLine('x'.repeat(MAX_SUMMARY + 50)).endsWith('…')).toBe(true);
    expect(buildMessage({ ...base(), summary: '一\n二' })).toBe('子代理回报｜impl-1｜完成｜一 二｜/task/report-impl-1.md');
  });

  test('分隔符与路径错误直接拒绝，不拼出坏报文', () => {
    expect(() => buildMessage({ ...base(), summary: '报｜价' })).toThrow(/不可包含/);
    expect(() => buildMessage({ ...base(), taskId: 'a｜b' })).toThrow(/不可包含/);
    expect(() => buildMessage({ ...base(), report: 'report.md' })).toThrow(/绝对路径/);
    expect(() => buildMessage({ ...base(), status: '完成吧' })).toThrow(/允许集合/);
    expect(() => buildMessage({ ...base(), summary: '   ' })).toThrow(/一句摘要/);
  });
});

// ---------- preflight ----------
describe('发送前机械核查', () => {
  test('block 不在会话 → 拒绝，不发送', async () => {
    const w = fakeRex({ blocks: ['block:other'] });
    const out = await report(base(), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('preflight');
    expect(out.sent).toBe(false);
    expect(out.pressed_enter).toBe(false);
    expect(w.sends).toBe(0);
    expect(w.enters).toBe(0);
  });

  test('目标 pane 没有 Pi 状态 → 拒绝，除非 --force', async () => {
    const w = fakeRex({ pi: false });
    const out = await report(base(), w.call);
    expect(out.code).toBe('preflight');
    expect(w.sends).toBe(0);

    const w2 = fakeRex({ pi: false });
    const out2 = await report({ ...base(), force: true }, w2.call);
    expect(out2.ok).toBe(true);
    expect(out2.preflight.forced).toBe(true);
    expect(w2.enters).toBe(1);
  });

  test('--force 仍要求 block 在会话中', async () => {
    const w = fakeRex({ blocks: ['block:other'] });
    const out = await report({ ...base(), force: true }, w.call);
    expect(out.code).toBe('preflight');
    expect(w.sends).toBe(0);
  });

  test('preflight 只读：核查阶段不发 send、不按 enter', async () => {
    const w = fakeRex({ pi: false });
    await preflight({ session: 'session:s', block: 'block:main', call: w.call }).catch(() => {});
    expect(w.calls.every(a => a[0] === 'session' || a[0] === 'api')).toBe(true);
  });

  test('--app antigravity 与别名 --app agy 可通过 AGY 窗格核查并回报', async () => {
    for (const appArg of ['antigravity', 'agy']) {
      const w = fakeRex({ app: 'antigravity' });
      const out = await report({ ...base(), app: appArg }, w.call);
      expect(out.ok).toBe(true);
      expect(out.preflight.app).toBe('antigravity');
      expect(out.preflight.program.app).toBe('antigravity');
      expect(out.preflight.pi).toBeNull();
      expect(w.sends).toBe(1);
      expect(w.enters).toBe(1);
    }
  });

  test('--app 不匹配时拒绝发送（pi 与 antigravity 不混用）', async () => {
    const agyPane = fakeRex({ app: 'antigravity' });
    const out1 = await report(base(), agyPane.call);
    expect(out1.code).toBe('preflight');
    expect(agyPane.sends).toBe(0);

    const piPane = fakeRex({ app: 'pi' });
    const out2 = await report({ ...base(), app: 'antigravity' }, piPane.call);
    expect(out2.code).toBe('preflight');
    expect(out2.error).toContain('antigravity');
    expect(piPane.sends).toBe(0);
  });
});

// ---------- order: send then enter ----------
describe('发送顺序', () => {
  test('成功路径：先 send，后 send-key enter，各一次', async () => {
    const w = fakeRex();
    const out = await report(base(), w.call);
    expect(out.ok).toBe(true);
    expect(out.sent).toBe(true);
    expect(out.pressed_enter).toBe(true);
    const ops = w.calls.filter(a => a[0] === 'send' || a[0] === 'send-key').map(a => a[0]);
    expect(ops).toEqual(['send', 'send-key']);
    const enter = w.calls.find(a => a[0] === 'send-key');
    expect(enter[enter.length - 1]).toBe('enter');
    expect(w.sends).toBe(1);
    expect(w.enters).toBe(1);
  });

  test('报文作为单个参数传递，不拆成多段、不经 shell', async () => {
    const w = fakeRex();
    await report({ ...base(), summary: '含 空格 与 $HOME 与 ;rm -rf' }, w.call);
    const send = w.calls.find(a => a[0] === 'send');
    expect(Array.isArray(send)).toBe(true);
    expect(send).toContain('子代理回报｜impl-1｜完成｜含 空格 与 $HOME 与 ;rm -rf｜/task/report-impl-1.md');
    expect(send[send.indexOf('-s') + 1]).toBe('session:s');
    expect(send[send.indexOf('-b') + 1]).toBe('block:main');
  });

  test('send 失败：不按 enter，状态未知，退出码 2', async () => {
    const w = fakeRex({ sendFails: true });
    const out = await report(base(), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('send-failed');
    expect(out.exit).toBe(2);
    expect(out.status).toBe('unknown');
    expect(out.pressed_enter).toBe(false);
    expect(out.sent).toBe(false);
    expect(w.sends).toBe(1);
    expect(w.enters).toBe(0);
    expect(w.calls.some(a => a[0] === 'send-key')).toBe(false);
    expect(out.instruction).toContain('不要连发 enter');
  });

  test('enter 失败：保留“文本已送出”事实，状态未知，退出码 3，不重发', async () => {
    const w = fakeRex({ enterFails: true });
    const out = await report(base(), w.call);
    expect(out.code).toBe('enter-failed');
    expect(out.exit).toBe(3);
    expect(out.status).toBe('unknown');
    expect(out.sent).toBe(true);
    expect(out.enter_attempted).toBe(true);
    expect(out.pressed_enter).toBe(false);
    expect(w.sends).toBe(1);
    expect(w.enters).toBe(1);
    expect(out.instruction).toContain('只补一次 enter');
  });

  test('失败路径都不自动重试：send/enter 各至多一次', async () => {
    for (const opts of [{ sendFails: true }, { enterFails: true }]) {
      const w = fakeRex(opts);
      await report(base(), w.call);
      expect(w.sends).toBeLessThanOrEqual(1);
      expect(w.enters).toBeLessThanOrEqual(1);
    }
  });
});

// ---------- dry run and CLI ----------
describe('dry-run 与参数', () => {
  test('--dry-run 打印两条命令且不发送', async () => {
    const w = fakeRex();
    const out = await report({ ...base(), dryRun: true }, w.call);
    expect(out.ok).toBe(true);
    expect(out.dry_run).toBe(true);
    expect(out.commands.map(c => c[0])).toEqual(['send', 'send-key']);
    expect(w.calls).toEqual([]);
  });

  test('参数解析：必填缺失、未知参数、--help', () => {
    expect(() => parseArgs(['--session', 's'])).toThrow(/缺少 --block/);
    expect(() => parseArgs(['--bogus', 'x'])).toThrow(/未知参数/);
    expect(() => parseArgs(['--session'])).toThrow(/缺少值/);
    expect(parseArgs(['--help']).help).toBe(true);
    const o = parseArgs(['--session', 's', '--block', 'b', '--task-id', 't', '--status', '完成', '--summary', 'x', '--report', '/r.md', '--app', 'agy', '--dry-run', '--force']);
    expect(o).toMatchObject({ session: 's', block: 'b', taskId: 't', status: '完成', summary: 'x', report: '/r.md', app: 'agy', dryRun: true, force: true });
    expect(parseArgs(['--session=s', '--block=b', '--task-id=t', '--status=完成', '--summary=x', '--report=/r.md', '--app=antigravity']).app).toBe('antigravity');
    expect(USAGE).toContain('--app');
    expect(USAGE).toContain('--dry-run');
    expect(USAGE).toContain('reported / blocked / failed');
    expect(USAGE).toContain('退出码');
  });
});

// ---------- brief points at the one-command script ----------
describe('首任务命令块', () => {
  const ctx = { session: 'session:abc', main: 'block:def', taskId: 'impl-1', report: '/task/report-impl-1.md', scriptDir: '/skill/scripts' };

  test('给出单条脚本命令，并带完整 session 与 block ID', () => {
    const brief = taskBrief(ctx);
    const cmd = `bun '/skill/scripts/rex-report.mjs' --session 'session:abc' --block 'block:def' --task-id 'impl-1' --status '<完成|受阻|失败>' --summary '<一句摘要>' --report '/task/report-impl-1.md'`;
    expect(brief).toContain(cmd);
    expect(brief).toContain('status 按本次实际结果填');
    expect(brief).toContain('不要照抄示例');
    expect(brief).toContain('不要在脚本后面再手按 enter');
  });

  test('保留手发退路，并写明 enter 不可省', () => {
    const brief = taskBrief(ctx);
    expect(brief).toContain('rex send-key');
    expect(brief).toContain('enter 不可省');
  });
});

describe('路径与参数边界（F9/F10/F12）', () => {
  test('--report 超长直接拒绝，不静默截断', () => {
    const long = '/' + 'a'.repeat(400) + '.md';
    expect(() => buildMessage({ ...base(), report: long })).toThrow(/不截断/);
    const edge = '/' + 'a'.repeat(297) + '.md';
    expect(edge.length).toBe(301);
    expect(() => buildMessage({ ...base(), report: edge })).toThrow(/过长/);
    const okPath = '/' + 'a'.repeat(296) + '.md';
    expect(okPath.length).toBe(300);
    expect(buildMessage({ ...base(), report: okPath }).endsWith(okPath)).toBe(true);
  });

  test('路径中的分隔符与控制字符一律拒绝，不清洗不截断', () => {
    expect(() => buildMessage({ ...base(), report: '/a｜b.md' })).toThrow(/不可包含/);
    expect(() => buildMessage({ ...base(), report: '/a\u0000b.md' })).toThrow(/控制字符/);
    expect(() => buildMessage({ ...base(), report: '/a\nb.md' })).toThrow(/控制字符/);
  });

  test('状态词兼容中文与英文，未知词报“允许集合”', () => {
    for (const [input, word] of [['完成', '完成'], ['reported', '完成'], ['受阻', '受阻'], ['blocked', '受阻'], ['failed', '失败']]) {
      expect(buildMessage({ ...base(), status: input })).toContain(`｜${word}｜`);
    }
    expect(() => buildMessage({ ...base(), status: 'done' })).toThrow(/允许集合/);
  });

  test('--key=value 写法可用（与 rex-dispatch 一致）', () => {
    const o = parseArgs(['--session=s', '--block=b', '--task-id=t', '--status=完成', '--summary=x', '--report=/r.md', '--dry-run']);
    expect(o).toMatchObject({ session: 's', block: 'b', taskId: 't', status: '完成', summary: 'x', report: '/r.md', dryRun: true });
  });
});

// ---------- receipt & wait-safe ----------
describe('原子回执与安全等待（--receipt / --wait-safe）', () => {
  const tmpRoot = process.env.RECEIPT_TEST_TMP || '/Users/panyu/Documents/github/comtools/tasks/2026-12-06-rex-loop-opt/tmp/receipt-fixtures';

  test('writeReceiptAtomic 写入的 JSON 符合 receipt-protocol 校验，send 失败仍保留', async () => {
    const dir = join(tmpRoot, `rr-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const receiptFile = join(dir, 'nested', 'T01-A2.json');
      const w = fakeRex({ sendFails: true });
      const out = await report({
        ...base(),
        status: '受阻',
        attemptId: 'A2',
        receipt: receiptFile,
      }, w.call);
      expect(out.ok).toBe(false);
      expect(out.code).toBe('send-failed');
      expect(out.receipt_written).toBe(true);
      expect(existsSync(receiptFile)).toBe(true);
      const parsed = JSON.parse(readFileSync(receiptFile, 'utf8'));
      expect(parsed).toEqual({
        taskId: 'impl-1',
        attemptId: 'A2',
        status: 'blocked',
        reportPath: '/task/report-impl-1.md',
      });
      const checked = inspectReceipt(receiptFile);
      expect(checked.kind).toBe('ok');
      expect(checked.status).toBe('blocked');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('writeReceiptAtomic 拒绝相对 --receipt 路径', () => {
    expect(() => writeReceiptAtomic({ receiptPath: 'rel.json', taskId: 'T1', status: '完成', reportPath: '/a.md' })).toThrow(/绝对路径/);
  });

  test('inspectCaptureSafety 识别权限弹窗、草稿文字与干净屏幕', () => {
    expect(inspectCaptureSafety('一切正常\n> \n').safe).toBe(true);
    expect(inspectCaptureSafety('❯ Ask anything').safe).toBe(true);
    expect(inspectCaptureSafety('Allow once / Deny').safe).toBe(false);
    expect(inspectCaptureSafety('授予文件访问权限').safe).toBe(false);
    expect(inspectCaptureSafety('❯ 用户正在输入一半还没发').safe).toBe(false);
  });

  test('--wait-safe 屏幕干净时直接发送，wait_rounds=0', async () => {
    const w = fakeRex({ captures: ['已完成上轮\n❯ '] });
    const out = await report({ ...base(), waitSafe: true }, w.call, { sleep: async () => {} });
    expect(out.ok).toBe(true);
    expect(out.wait_safe).toBe(true);
    expect(out.wait_rounds).toBe(0);
    expect(w.captures).toBe(1);
    expect(w.sends).toBe(1);
    expect(w.enters).toBe(1);
  });

  test('--wait-safe 遇到弹窗或草稿时等待重试，恢复干净后发送', async () => {
    let t = 0;
    const sleeps = [];
    const w = fakeRex({
      captures: [
        'Allow once? [y/N]',
        '❯ 用户正在打字',
        '处理完毕\n❯ ',
      ],
    });
    const out = await report(
      { ...base(), waitSafe: true, waitIntervalMs: 1000, waitTimeoutMs: 5000 },
      w.call,
      {
        now: () => t,
        sleep: async ms => { sleeps.push(ms); t += ms; },
      },
    );
    expect(out.ok).toBe(true);
    expect(out.wait_rounds).toBe(2);
    expect(sleeps).toEqual([1000, 1000]);
    expect(w.sends).toBe(1);
    expect(w.enters).toBe(1);
  });

  test('--wait-safe 持续受阻超时返回 wait-timeout（退出码 4），不发送且保留回执', async () => {
    let t = 0;
    const dir = join(tmpRoot, `wt-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const receiptFile = join(dir, 'T02-A1.json');
      const w = fakeRex({ captures: ['授予文件访问权限'] });
      const out = await report(
        { ...base(), receipt: receiptFile, waitSafe: true, waitIntervalMs: 1000, waitTimeoutMs: 2500 },
        w.call,
        {
          now: () => t,
          sleep: async ms => { t += ms; },
        },
      );
      expect(out.ok).toBe(false);
      expect(out.code).toBe('wait-timeout');
      expect(out.exit).toBe(4);
      expect(out.sent).toBe(false);
      expect(out.pressed_enter).toBe(false);
      expect(out.receipt_written).toBe(true);
      expect(w.sends).toBe(0);
      expect(w.enters).toBe(0);
      expect(inspectReceipt(receiptFile).kind).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--wait-safe 等待期间目标 block 消失立即停止等待', async () => {
    let t = 0;
    let round = 0;
    const call = async args => {
      if (args[0] === 'session') {
        const blocks = round === 0 ? ['block:main'] : [];
        return { session_id: 'session:s', windows: [{ window_id: 'w0', layers: [{ kind: 'tiled', blocks: blocks.map(b => ({ block_id: b })) }] }] };
      }
      if (args[0] === 'api') return { records: [{ state: 'done', app: 'pi', effective_app: 'pi' }] };
      if (args[0] === 'capture') return { ok: true, raw: '❯ 用户草稿' };
      throw Error('unexpected ' + args[0]);
    };
    const out = await report(
      { ...base(), waitSafe: true, waitIntervalMs: 1000, waitTimeoutMs: 5000 },
      call,
      {
        now: () => t,
        sleep: async ms => { t += ms; round += 1; },
      },
    );
    expect(out.ok).toBe(false);
    expect(out.code).toBe('preflight');
    expect(out.stage).toBe('wait-safe');
    expect(out.wait_rounds).toBe(1);
  });

  test('parseArgs 解析 --receipt / --attempt-id / --wait-safe / --wait-interval-ms / --wait-timeout-ms', () => {
    const o = parseArgs([
      '--session', 's', '--block', 'b', '--task-id', 't', '--status', '完成',
      '--summary', 'ok', '--report', '/r.md',
      '--receipt', '/rec.json', '--attempt-id', 'A3',
      '--wait-safe', '--wait-interval-ms', '5000', '--wait-timeout-ms', '20000',
    ]);
    expect(o).toMatchObject({
      receipt: '/rec.json',
      attemptId: 'A3',
      waitSafe: true,
      waitIntervalMs: 5000,
      waitTimeoutMs: 20000,
    });
    expect(USAGE).toContain('--receipt');
    expect(USAGE).toContain('--wait-safe');
    expect(USAGE).toContain('wait-safe 安全等待超时');
  });
});
