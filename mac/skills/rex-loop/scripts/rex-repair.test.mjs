import { test, expect, describe } from 'bun:test';
import { planRepair, ratiosFor, parseRatios, repairLayout, shapeKey, spineTarget, targetTree, visualLeaves } from './rex-repair.mjs';
import { MAX_REPORT_PATH, reportPath } from './rex-report.mjs';
import { buildCommand, dispatch, defaultReport, shQuote, taskBrief } from './rex-dispatch.mjs';
import { checkFinalLayout, checkLayout } from './rex-worktab.mjs';
import { plan } from './rex-layout.mjs';

// ---------- fixtures ----------
const leaf = id => ({ block_id: id });
const h = (r, b, a) => ({ split: { direction: 'horizontal', ratio: r, before: b, after: a } });
const v = (r, b, a) => ({ split: { direction: 'vertical', ratio: r, before: b, after: a } });
const main2 = () => h(0.5, leaf('m'), leaf('p1'));
const main3 = () => h(0.5, leaf('m'), v(0.5, leaf('p1'), leaf('p2')));
const main4 = () => h(0.42, leaf('m'), v(1 / 3, leaf('p1'), v(0.5, leaf('p2'), leaf('p3'))));

const targetOf = ids => spineTarget(ids, ratiosFor(ids.length, []));
const shapeOnly = node => (node?.split ? `${node.split.direction[0]}(${shapeOnly(node.split.before)},${shapeOnly(node.split.after)})` : '#');

// ---------- pure: ratios and target ----------
describe('目标比例', () => {
  test('默认比例保持现有形态：2 位 0.5；3 位 0.5+0.5；4 位 0.42+1/3+0.5', () => {
    expect(ratiosFor(1)).toEqual([]);
    expect(ratiosFor(2)).toEqual([0.5]);
    expect(ratiosFor(3)).toEqual([0.5, 0.5]);
    expect(ratiosFor(4)).toEqual([0.42, 1 / 3, 0.5]);
  });

  test('自定义比例按层覆盖，缺项用默认', () => {
    expect(ratiosFor(4, [0.6])).toEqual([0.6, 1 / 3, 0.5]);
    expect(ratiosFor(2, [0.65])).toEqual([0.65]);
    expect(ratiosFor(3, [0.55, 0.45])).toEqual([0.55, 0.45]);
  });

  test('--ratios 解析：合法列表、空项与越界都拒绝', () => {
    expect(parseRatios('0.42,0.34,0.5')).toEqual([0.42, 0.34, 0.5]);
    expect(parseRatios(undefined)).toEqual([]);
    expect(() => parseRatios('0.5,,0.5')).toThrow(/空项/);
    for (const bad of ['0', '1', '1.2', '-0.2', 'x']) expect(() => parseRatios(bad)).toThrow(/0 与 1/);
  });

  test('spine 目标：首层水平、其后垂直，比例逐层对应', () => {
    expect(targetOf(['m'])).toEqual([]);
    const t = targetOf(['m', 'p1', 'p2', 'p3']);
    expect(t.map(s => s.direction)).toEqual(['horizontal', 'vertical', 'vertical']);
    expect(t.map(s => s.after)).toEqual(['p1', 'p2', 'p3']);
    expect(t[0].before).toBe('m');
  });

  test('目标树与现有主 tab / 工作 tab 形态逐字一致', () => {
    expect(targetTree(['m', 'p1'], ratiosFor(2))).toEqual(main2());
    expect(targetTree(['m', 'p1', 'p2'], ratiosFor(3))).toEqual(main3());
    expect(targetTree(['m', 'p1', 'p2', 'p3'], ratiosFor(4))).toEqual(main4());
    // 工作 tab 与主 tab 同形，只是 pane 不同
    expect(shapeOnly(targetTree(['a1', 'a2', 'a3', 'a4'], ratiosFor(4)))).toBe(shapeOnly(main4()));
  });

  test('自定义比例被 plan / checkLayout / checkFinalLayout 接受', () => {
    const custom3 = h(0.6, leaf('m'), v(0.4, leaf('p1'), leaf('p2')));
    expect(() => plan(custom3, 'm', ['p1', 'p2'], [])).toThrow(/比例/);
    expect(plan(custom3, 'm', ['p1', 'p2'], [0.6, 0.4]).rebalance).toEqual([
      { before_block_id: 'p1', after_block_id: 'p2', direction: 'vertical', ratio: 0.4 },
      { before_block_id: 'm', after_block_id: 'p1', direction: 'horizontal', ratio: 0.6 },
    ]);
    const two = h(0.6, leaf('a1'), leaf('a2'));
    expect(() => checkLayout(two, 'a2', ['a1'], [0.6])).not.toThrow();
    expect(() => checkLayout(two, 'a2', ['a1'], [])).toThrow(/比例|50\/50/);
    const four = h(0.6, leaf('a1'), v(1 / 3, leaf('a2'), v(0.5, leaf('a3'), leaf('a4'))));
    expect(() => checkFinalLayout(four, 'a3', ['a1', 'a2'], 'a4', [0.6])).not.toThrow();
  });
});

// ---------- pure: planRepair ----------
describe('planRepair 决策', () => {
  test('目标形态与比例都正确 → none（幂等，无调用）', () => {
    for (const n of [2, 3, 4]) {
      const ids = ['m', 'p1', 'p2', 'p3'].slice(0, n);
      const layout = targetTree(ids, ratiosFor(n));
      expect(planRepair(layout, targetOf(ids))).toEqual({ mode: 'none', moves: [], resizes: [], mismatched: [] });
    }
  });

  test('仅比例偏 0.6 → 只 resize 偏差层，不动结构', () => {
    const outer = h(0.6, leaf('m'), v(1 / 3, leaf('p1'), v(0.5, leaf('p2'), leaf('p3'))));
    const r = planRepair(outer, targetOf(['m', 'p1', 'p2', 'p3']));
    expect(r.mode).toBe('ratio');
    expect(r.moves).toEqual([]);
    expect(r.resizes).toEqual([{ direction: 'horizontal', before_block_id: 'm', after_block_id: 'p1', ratio: 0.42 }]);
    // 多层同时偏：从内到外复位
    const inner = h(0.42, leaf('m'), v(0.4, leaf('p1'), v(0.7, leaf('p2'), leaf('p3'))));
    const r2 = planRepair(inner, targetOf(['m', 'p1', 'p2', 'p3']));
    expect(r2.mode).toBe('ratio');
    expect(r2.resizes.map(x => x.ratio)).toEqual([0.5, 1 / 3]);
    expect(r2.resizes.map(x => x.after_block_id)).toEqual(['p3', 'p2']);
  });

  test('主 pane 被拖到右下 → shape，先重建结构再设比例', () => {
    const dragged = v(0.5, leaf('p1'), h(0.5, leaf('p2'), v(0.5, leaf('m'), leaf('p3'))));
    const r = planRepair(dragged, targetOf(['m', 'p1', 'p2', 'p3']));
    expect(r.mode).toBe('shape');
    expect(r.moves.map(m => [m.block, m.anchor])).toEqual([['p1', 'm'], ['p2', 'p1'], ['p3', 'p2']]);
    expect(r.resizes.map(x => x.direction)).toEqual(['vertical', 'vertical', 'horizontal']);
    expect(r.moves.length + r.resizes.length).toBe(6);
  });

  test('整棵树被转成竖向 → shape（方向不等于比例问题）', () => {
    const sideways = v(0.5, leaf('m'), v(0.5, leaf('p1'), leaf('p2')));
    expect(planRepair(sideways, targetOf(['m', 'p1', 'p2'])).mode).toBe('shape');
  });

  test('视觉叶子与实况一致，不改登记顺序', () => {
    const layout = h(0.5, leaf('m'), v(0.5, leaf('p2'), leaf('p1')));
    expect(visualLeaves(layout)).toEqual(['m', 'p2', 'p1']);
    // 目标按实况视觉序；只有结构问题，不重排 ID
    const r = planRepair(layout, targetOf(['m', 'p2', 'p1']));
    expect(r.mode).toBe('none');
  });
});

// ---------- fake Rex with a real layout engine ----------
export function fakeRex({ windows, revision = 100, active = windows[0].window_id, ignoreSplitRatio = false } = {}) {
  const state = { windows: structuredClone(windows), revision, calls: [], seq: 0, failAt: null, ignoreSplitRatio };
  const win = id => state.windows.find(w => w.window_id === id);

  const contains = (node, id) => !!node && (node.block_id === id || (node.split && (contains(node.split.before, id) || contains(node.split.after, id))));
  const detach = (node, id) => {
    if (!node) return [node, false];
    if (node.block_id === id) return [null, true];
    if (!node.split) return [node, false];
    const [b, fb] = detach(node.split.before, id);
    if (fb) return [b === null ? node.split.after : { split: { ...node.split, before: b } }, true];
    const [a, fa] = detach(node.split.after, id);
    if (fa) return [a === null ? node.split.before : { split: { ...node.split, after: a } }, true];
    return [node, false];
  };
  const attach = (node, id, replacement) => {
    if (!node) return [node, false];
    if (node.block_id === id) return [replacement, true];
    if (!node.split) return [node, false];
    const [b, fb] = attach(node.split.before, id, replacement);
    if (fb) return [{ split: { ...node.split, before: b } }, true];
    const [a, fa] = attach(node.split.after, id, replacement);
    if (fa) return [{ split: { ...node.split, after: a } }, true];
    return [node, false];
  };
  const resizeIn = (node, direction, beforeId, afterId, ratio) => {
    if (!node?.split) return false;
    if (resizeIn(node.split.before, direction, beforeId, afterId, ratio)) return true;
    if (resizeIn(node.split.after, direction, beforeId, afterId, ratio)) return true;
    if (node.split.direction === direction && contains(node.split.before, beforeId) && contains(node.split.after, afterId)) {
      node.split.ratio = ratio;
      return true;
    }
    return false;
  };
  const refresh = w => {
    const layer = w.layers[0];
    const ids = visualLeaves(layer.layout);
    layer.blocks = ids.map(id => ({ block_id: id }));
  };
  const bump = () => { state.revision += 1; return state.revision; };

  state.call = async a => {
    state.calls.push(a);
    if (state.failAt && state.failAt(a)) {
      const e = Error('conflict'); e.stderr = 'conflict'; e.code = 1; throw e;
    }
    if (a[0] === 'session') return { session_id: 'session:s', active_window_id: active, revision: state.revision, windows: state.windows };
    if (a[0] === 'block') {
      const id = a[4];
      for (const w of state.windows) if ((w.layers ?? []).some(l => (l.blocks ?? []).some(b => b.block_id === id))) return { block: { block_id: id, window_id: w.window_id } };
      const e = Error('block not found'); e.stderr = 'not found'; e.code = 3; throw e;
    }
    if (a[0] === 'api' && a[1] === 'describe') return { name: a[2], input_schema: { required: ['session_id', 'direction', 'before_block_id', 'after_block_id', 'ratio'], properties: { ratio: { type: 'number' }, direction: { enum: ['vertical', 'horizontal'] } } } };
    if (a[0] === 'api' && a[1] === 'call') {
      const method = a[4];
      const payload = JSON.parse(a[5]);
      if (method === 'session.move_block') {
        const w = state.windows.find(x => (x.layers[0].blocks ?? []).some(b => b.block_id === payload.block_id));
        const anchorWin = state.windows.find(x => (x.layers[0].blocks ?? []).some(b => b.block_id === payload.anchor_block_id));
        if (!w || !anchorWin || w.window_id !== anchorWin.window_id) { const e = Error('cross window'); e.code = 1; throw e; }
        const [without, found] = detach(w.layers[0].layout, payload.block_id);
        if (!found) { const e = Error('not found'); e.code = 3; throw e; }
        const ratio = payload.ratio ?? 0.5;
        const split = {
          split: {
            direction: payload.direction ?? 'horizontal',
            ratio: payload.side === 'before' ? 1 - ratio : ratio,
            before: payload.side === 'before' ? leaf(payload.block_id) : leaf(payload.anchor_block_id),
            after: payload.side === 'before' ? leaf(payload.anchor_block_id) : leaf(payload.block_id),
          },
        };
        const [root, ok] = attach(without, payload.anchor_block_id, split);
        if (!ok) { const e = Error('anchor lost'); e.code = 1; throw e; }
        w.layers[0].layout = root;
        refresh(w);
        return { created_split_id: 'split:new', revision: bump() };
      }
      if (method === 'session.resize_pane') {
        const w = state.windows.find(x => (x.layers[0].blocks ?? []).some(b => b.block_id === payload.before_block_id));
        if (!w || !resizeIn(w.layers[0].layout, payload.direction, payload.before_block_id, payload.after_block_id, payload.ratio)) {
          const e = Error('no split'); e.code = 1; throw e;
        }
        return { revision: bump() };
      }
      if (method === 'session.zoom_block') {
        const w = win(payload.window_id);
        if (!w) { const e = Error('no window'); e.code = 3; throw e; }
        if (payload.zoom === false) delete w.tiled_zoomed_block_id;
        else w.tiled_zoomed_block_id = payload.block_id;
        return { revision: bump() };
      }
      throw Error('unexpected api ' + method);
    }
    if (a[0] === 'split') {
      const session = a[a.indexOf('-s') + 1];
      const anchor = a[a.indexOf('-b') + 1];
      const dir = a.find(x => String(x).startsWith('--split=')).split('=')[1];
      const pct = Number(a[a.indexOf('--ratio') + 1]);
      const label = a[a.indexOf('--label') + 1];
      const w = state.windows.find(x => (x.layers[0].blocks ?? []).some(b => b.block_id === anchor));
      if (!w) { const e = Error('anchor not found'); e.code = 3; throw e; }
      state.seq += 1;
      const id = `n${state.seq}`;
      const horizontal = dir === 'right' || dir === 'left';
      const before = dir === 'right' || dir === 'below' ? anchor : id;
      const after = before === anchor ? id : anchor;
      // `rex split --ratio PCT` gives the NEW block PCT percent. When the new
      // block sits after the anchor, the anchor (before) gets 100 - PCT.
      // `ignoreSplitRatio` models a server that drops the flag.
      const share = state.ignoreSplitRatio ? 50 : pct;
      const beforeShare = before === anchor ? 100 - share : share;
      const split = { split: { direction: horizontal ? 'horizontal' : 'vertical', ratio: beforeShare / 100, before: leaf(before), after: leaf(after) } };
      const [root, ok] = attach(w.layers[0].layout, anchor, split);
      if (!ok) throw Error('anchor lost');
      w.layers[0].layout = root;
      refresh(w);
      bump();
      return { block_ids: [id], window_id: w.window_id, label, session };
    }
    if (a[0] === 'window') {
      state.seq += 1;
      const id = `n${state.seq}`;
      const label = a[2];
      state.windows.push({ window_id: 'wn', label, focused_block_id: id, layers: [{ kind: 'tiled', blocks: [{ block_id: id }], layout: leaf(id) }] });
      bump();
      return { window_id: 'wn' };
    }
    throw Error('unexpected call ' + a[0]);
  };
  state.win = win;
  state.bump = bump;
  return state;
}

const winOf = (id, blocks, layout, label = 'main') => ({ window_id: id, label, focused_block_id: blocks[0], layers: [{ kind: 'tiled', blocks: blocks.map(b => ({ block_id: b })), layout }] });

const opts = (extra = {}) => ({ session: 's', main: 'm', taskDir: '/task', label: '🐙sub｜新代理', task: '首任务原文', panes: [], worktabs: new Map(), args: [], command: [], ...extra });

// ---------- repairLayout execution ----------
describe('repairLayout 执行（假 rex，真布局引擎）', () => {
  test('比例偏差：只调边界，最终比例与目标一致，不关闭/不新建', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.62, leaf('m'), leaf('p1')))] });
    const ids = ['m', 'p1'];
    const out = await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(ids), leaves: ids, call: w.call });
    expect(out.ok).toBe(true);
    expect(out.moves).toEqual([]);
    expect(out.resizes.length).toBe(1);
    expect(w.win('w0').layers[0].layout.split.ratio).toBeCloseTo(0.5);
    expect(w.calls.some(a => a[0] === 'split' || a[0] === 'close')).toBe(false);
    expect(w.win('w0').layers[0].blocks).toHaveLength(2);
  });

  test('结构偏差：主 pane 挪到右下后重排回目标树', async () => {
    const dragged = v(0.5, leaf('p1'), h(0.5, leaf('p2'), v(0.5, leaf('m'), leaf('p3'))));
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1', 'p2', 'p3'], dragged)] });
    const ids = ['m', 'p1', 'p2', 'p3'];
    const out = await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(ids), leaves: ids, call: w.call });
    expect(out.ok).toBe(true);
    expect(out.mode).toBe('shape');
    expect(shapeKey(w.win('w0').layers[0].layout)).toBe(shapeKey(main4()));
    expect(planRepair(w.win('w0').layers[0].layout, targetOf(ids)).mode).toBe('none');
    // 不跨窗口移动：所有 api call 都带同一 session，move 只在 w0 内
    const moves = w.calls.filter(a => a[0] === 'api' && a[4] === 'session.move_block');
    expect(moves).toHaveLength(3);
    expect(moves.every(a => a[a.indexOf('-s') + 1] === 'session:s')).toBe(true);
  });

  test('move 未产生 split → incomplete，停在失败点，不继续 resize', async () => {
    const dragged = v(0.5, leaf('p1'), leaf('m'));
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], dragged)] });
    w.failAt = a => a[0] === 'api' && a[4] === 'session.move_block' && JSON.parse(a[5]).block_id === 'p1';
    const ids = ['m', 'p1'];
    let err;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(ids), leaves: ids, call: w.call }); } catch (e) { err = e; }
    expect(err.code).toBe('layout-repair-incomplete');
    expect(err.steps).toEqual([]);
    expect(w.calls.filter(a => a[0] === 'api' && a[4] === 'session.resize_pane')).toHaveLength(0);
  });

  test('并发变化（用户中途多出一个 pane）→ refused，不再发任何修改调用', async () => {
    const dragged = h(0.7, leaf('m'), leaf('p1'));
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], dragged)] });
    let mutated = false;
    const call = async a => {
      const out = await w.call(a);
      if (!mutated && a[0] === 'session') {
        mutated = true;
        const win = w.win('w0');
        win.layers[0].blocks.push({ block_id: 'intruder' });
        win.layers[0].layout = h(0.7, leaf('m'), v(0.5, leaf('p1'), leaf('intruder')));
      }
      return out;
    };
    const ids = ['m', 'p1'];
    let err;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(ids), leaves: ids, call }); } catch (e) { err = e; }
    expect(err.code).toBe('layout-repair-refused');
    expect(err.live).toContain('intruder');
    expect(w.calls.some(a => a[0] === 'api' && a[1] === 'call' && a[4] === 'session.resize_pane')).toBe(false);
  });

  test('缩放态、floating 层、跨窗口都拒绝修复', async () => {
    const zoomed = winOf('w0', ['m', 'p1'], h(0.6, leaf('m'), leaf('p1')));
    zoomed.tiled_zoomed_block_id = 'block:p1';
    const w = fakeRex({ windows: [zoomed] });
    let e1;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(['m', 'p1']), leaves: ['m', 'p1'], call: w.call }); } catch (e) { e1 = e; }
    expect(e1.code).toBe('layout-repair-refused');

    const floating = winOf('w0', ['m', 'p1'], h(0.6, leaf('m'), leaf('p1')));
    floating.layers.push({ kind: 'floating', blocks: [] });
    const w2 = fakeRex({ windows: [floating] });
    let e2;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(['m', 'p1']), leaves: ['m', 'p1'], call: w2.call }); } catch (e) { e2 = e; }
    expect(e2.code).toBe('layout-repair-refused');

    const w3 = fakeRex({ windows: [winOf('w0', ['m'], leaf('m')), winOf('w1', ['p1'], leaf('p1'))] });
    let e3;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(['m', 'p1']), leaves: ['m', 'p1'], call: w3.call }); } catch (e) { e3 = e; }
    expect(e3.code).toBe('layout-repair-refused');
    expect(w3.calls.some(a => a[0] === 'api' && a[1] === 'call')).toBe(false);
  });

  test('步数预算：需求大于预算时拒绝，零调用', async () => {
    const dragged = v(0.5, leaf('p1'), h(0.5, leaf('p2'), v(0.5, leaf('m'), leaf('p3'))));
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1', 'p2', 'p3'], dragged)] });
    const ids = ['m', 'p1', 'p2', 'p3'];
    let err;
    try { await repairLayout({ session: 'session:s', window: 'w0', stages: targetOf(ids), leaves: ids, call: w.call, budget: 2 }); } catch (e) { err = e; }
    expect(err.code).toBe('layout-repair-refused');
    expect(w.calls.filter(a => a[0] === 'api' && a[1] === 'call')).toHaveLength(0);
  });
});

// ---------- dispatch integration ----------
describe('派发时自动修复（不挪动用户 tab）', () => {
  test('拖动比例 0.6 → 先修复再创建，创建后比例回到目标', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.62, leaf('m'), leaf('p1')))] });
    const out = await dispatch(opts({ panes: ['p1'] }), w.call);
    expect(out.ok).toBe(true);
    expect(out.repaired.layout.mode).toBe('ratio');
    expect(out.repaired.layout.resizes.length).toBe(1);
    expect(out.anchor).toBe('p1');
    const layer = w.win('w0').layers[0];
    expect(layer.blocks.map(b => b.block_id)).toEqual(['m', 'p1', 'n1']);
    expect(layer.layout.split.ratio).toBeCloseTo(0.5);
    expect(layer.layout.split.after.split.ratio).toBeCloseTo(0.5);
  });

  test('pane 位置被拖乱 → 修复结构后再追加，登记顺序不变', async () => {
    const shuffled = v(0.5, leaf('a2'), h(0.5, leaf('a1'), leaf('a3')));
    const main = winOf('w0', ['m', 'p1', 'p2', 'p3'], main4());
    const wt = winOf('w1', ['a1', 'a2', 'a3'], shuffled, '🐙sub｜旧');
    const w = fakeRex({ windows: [main, wt] });
    const out = await dispatch(opts({ panes: ['p1', 'p2', 'p3'], worktabs: new Map([['w1', new Set(['a1', 'a2', 'a3'])]]) }), w.call);
    expect(out.ok).toBe(true);
    expect(out.mode).toBe('worktab-add');
    expect(out.repaired.layout.mode).toBe('shape');
    expect(shapeKey(w.win('w0').layers[0].layout)).toBe(shapeKey(main4()));
    expect(w.win('w1').layers[0].blocks).toHaveLength(4);
  });

  test('工作 tab 比例漂移 → 修 tab 内的边界，主 tab 不动', async () => {
    const wt = winOf('w1', ['a1', 'a2'], h(0.7, leaf('a1'), leaf('a2')), '🐙sub｜旧');
    const main = winOf('w0', ['m', 'p1', 'p2', 'p3'], main4());
    const w = fakeRex({ windows: [main, wt] });
    const out = await dispatch(opts({ panes: ['p1', 'p2', 'p3'], worktabs: new Map([['w1', new Set(['a1', 'a2'])]]) }), w.call);
    expect(out.ok).toBe(true);
    expect(out.window_id).toBe('w1');
    expect(out.repaired.layout.window_id).toBe('w1');
    expect(shapeKey(w.win('w0').layers[0].layout)).toBe(shapeKey(main4()));
    expect(w.win('w1').layers[0].blocks).toHaveLength(3);
  });

  test('修复被拒 → 不创建资源，返回可核对字段', async () => {
    const zoomed = winOf('w0', ['m', 'p1'], h(0.6, leaf('m'), leaf('p1')));
    zoomed.tiled_zoomed_block_id = 'block:p1';
    const w = fakeRex({ windows: [zoomed] });
    const out = await dispatch(opts({ panes: ['p1'], unzoom: false }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('layout-mismatch');
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);
    expect(out.created).toEqual([]);
  });

  test('缩放态默认先还原，再修复再创建；记录 zoom 还原', async () => {
    const zoomed = winOf('w0', ['m', 'p1'], h(0.6, leaf('m'), leaf('p1')));
    zoomed.tiled_zoomed_block_id = 'block:p1';
    const w = fakeRex({ windows: [zoomed] });
    const out = await dispatch(opts({ panes: ['p1'] }), w.call);
    expect(out.ok).toBe(true);
    expect(out.repaired.zoom).toEqual({ window_id: 'w0', block_id: 'block:p1', restored: true });
    expect(w.win('w0').tiled_zoomed_block_id).toBeUndefined();
    expect(w.win('w0').layers[0].blocks).toHaveLength(3);
  });

  test('修复中断 → layout-repair-incomplete，不重试、不创建', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.7, leaf('m'), leaf('p1')))] });
    w.failAt = a => a[0] === 'api' && a[4] === 'session.resize_pane';
    const out = await dispatch(opts({ panes: ['p1'] }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('layout-repair-incomplete');
    expect(w.calls.filter(a => a[0] === 'api' && a[4] === 'session.resize_pane')).toHaveLength(1);
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);
  });

  test('--repair=none 保持旧行为；--repair=ratio 不重建结构', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.6, leaf('m'), leaf('p1')))] });
    const out = await dispatch(opts({ panes: ['p1'], repair: 'none' }), w.call);
    expect(out.code).toBe('layout-mismatch');
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);

    const dragged = v(0.5, leaf('p1'), leaf('m'));
    const w2 = fakeRex({ windows: [winOf('w0', ['m', 'p1'], dragged)] });
    const out2 = await dispatch(opts({ panes: ['p1'], repair: 'ratio' }), w2.call);
    expect(out2.code).toBe('layout-repair-refused');
    expect(w2.calls.some(a => a[0] === 'split')).toBe(false);
  });

  test('自定义 --ratios 同时用于修复与创建后的核对', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.5, leaf('m'), leaf('p1')))] });
    const out = await dispatch(opts({ panes: ['p1'], ratios: [0.6, 0.5] }), w.call);
    expect(out.ok).toBe(true);
    expect(w.win('w0').layers[0].layout.split.ratio).toBeCloseTo(0.6);
    // 默认目标下同一布局会被判为比例不符
    const w2 = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.5, leaf('m'), leaf('p1')))] });
    const out2 = await dispatch(opts({ panes: ['p1'] }), w2.call);
    expect(out2.ok).toBe(true);
    expect(w2.win('w0').layers[0].layout.split.ratio).toBeCloseTo(0.5);
  });
});

// ---------- first-task brief ----------
describe('首任务附带 Rex 命令', () => {
  const ctx = { session: 'session:abc', main: 'block:def', taskId: 'impl-1', report: '/task/report-impl-1.md' };

  test('注入的是单条回报脚本命令，ID 与报告路径逐字一致', () => {
    const brief = taskBrief(ctx);
    expect(brief).toContain('rex-report.mjs');
    expect(brief).toContain(`--session 'session:abc'`);
    expect(brief).toContain(`--block 'block:def'`);
    expect(brief).toContain(`--report '/task/report-impl-1.md'`);
    expect(brief).toContain('脚本先 rex send，成功后才按一次 enter');
    expect(brief).toContain('不要在脚本后面再手按 enter');
    expect(brief).toContain('输入框没有用户文字');
    expect(brief).toContain('$REX_BLOCK');
  });

  test('任务文本保留原文，命令块追加在后，位置参数用 -- 分隔', () => {
    const argv = buildCommand({ task: '做甲事' }, '🐙sub｜A', ctx);
    expect(argv.slice(0, 6)).toEqual(['pi', '--name', '🐙sub｜A', '--auto-approve', '--model', 'magpie/auto/deepseek-flash']);
    expect(argv[argv.length - 2]).toBe('--');
    const text = argv[argv.length - 1];
    expect(text.startsWith('做甲事\n\n—— Rex 常用命令')).toBe(true);
    expect(text).toContain('rex send-key');
    expect(requestedFlagsSafe(argv)).toEqual({ model: 'magpie/auto/deepseek-flash', thinking: 'low' });
  });

  test('以 - 开头的任务不再被当旗标；--no-brief 关闭注入', () => {
    const argv = buildCommand({ task: '--model evil' }, 'L', ctx);
    expect(argv[argv.length - 2]).toBe('--');
    expect(argv[argv.length - 1].startsWith('--model evil')).toBe(true);
    const plain = buildCommand({ task: 'T', brief: false }, 'L', ctx);
    expect(plain[plain.length - 1]).toBe('T');
  });

  test('以 @ 开头的任务明确拒绝，不静默丢任务', () => {
    expect(() => buildCommand({ task: '@/etc/passwd' }, 'L', ctx)).toThrow(/@/);
  });

  test('非 pi 程序：不加 --name、不加 --、不附命令块，拒绝以 - 开头的任务', () => {
    const argv = buildCommand({ proc: 'bash', task: 'T' }, 'L', ctx);
    expect(argv).toEqual(['bash', 'T']);
    expect(argv).not.toContain('--name');
    expect(() => buildCommand({ proc: 'bash', task: '-x' }, 'L', ctx)).toThrow(/-/);
  });

  test('报文参数用单引号包裹，内部引号安全转义', () => {
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
    const brief = taskBrief({ ...ctx, taskId: "it's" });
    expect(brief).toContain(`--task-id 'it'\\''s'`);
  });

  test('默认报告路径按任务编号生成，且拒绝非绝对 --report', () => {
    expect(defaultReport('/task/', 'impl 1')).toBe('/task/report-impl-1.md');
    const argv = buildCommand({ task: 'T' }, 'L', { ...ctx, report: defaultReport('/task', 'a/b') });
    expect(argv[argv.length - 1]).toContain('/task/report-a-b.md');
  });
});

const requestedFlagsSafe = argv => {
  const r = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') break;
    if (argv[i] === '--model') r.model = argv[i + 1];
    if (argv[i] === '--thinking') r.thinking = argv[i + 1];
  }
  return r;
};

describe('验收返工：主 tab 最内层比例与 --repair=shape（F11 / F3）', () => {
  test('四 pane 创建后核对最内层比例：服务端吞掉 --ratio 时报 status-unknown', async () => {
    const three = winOf('w0', ['m', 'p1', 'p2'], h(0.5, leaf('m'), v(0.5, leaf('p1'), leaf('p2'))));
    const w = fakeRex({ windows: [three], ignoreSplitRatio: true });
    const out = await dispatch(opts({ panes: ['p1', 'p2'], ratios: [0.42, 1 / 3, 0.7] }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('status-unknown');
    expect(out.stage).toBe('post_create');
    expect(out.block_id).toBe('n1');
    expect(out.instruction).toContain('不要重复创建');
    // 默认比例下同一假引擎能通过：证明失败只来自新加的最内层核对。
    const w2 = fakeRex({ windows: [structuredClone(three)], ignoreSplitRatio: true });
    const out2 = await dispatch(opts({ panes: ['p1', 'p2'] }), w2.call);
    expect(out2.ok).toBe(true);
  });

  test('最内层比例正确时四 pane 创建成功并写入目标比例', async () => {
    const three = winOf('w0', ['m', 'p1', 'p2'], h(0.5, leaf('m'), v(0.5, leaf('p1'), leaf('p2'))));
    const w = fakeRex({ windows: [three] });
    const out = await dispatch(opts({ panes: ['p1', 'p2'], ratios: [0.42, 1 / 3, 0.7] }), w.call);
    expect(out.ok).toBe(true);
    const layer = w.win('w0').layers[0];
    expect(layer.layout.split.ratio).toBeCloseTo(0.42);
    expect(layer.layout.split.after.split.ratio).toBeCloseTo(1 / 3);
    expect(layer.layout.split.after.split.after.split.ratio).toBeCloseTo(0.7);
  });

  test('--repair=shape 遇纯比例漂移只改比例（与正文一致）', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.65, leaf('m'), leaf('p1')))] });
    const out = await dispatch(opts({ panes: ['p1'], repair: 'shape' }), w.call);
    expect(out.ok).toBe(true);
    expect(out.repaired.layout.mode).toBe('ratio');
    expect(out.repaired.layout.moves).toEqual([]);
  });
});

describe('报告路径在派发阶段就校验（N2）', () => {
  const deep = '/' + 'a'.repeat(MAX_REPORT_PATH);

  test('超过上限的 --report：usage 停下，零创建、零修复调用', async () => {
    // 布局有比例漂移：若校验晚于修复，这里会先看到 resize 调用。
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1'], h(0.62, leaf('m'), leaf('p1')))] });
    const out = await dispatch(opts({ panes: ['p1'], report: deep }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('usage');
    expect(out.created).toEqual([]);
    expect(w.calls.some(a => a[0] === 'split' || a[0] === 'window')).toBe(false);
    expect(w.calls.some(a => a[0] === 'api' && a[1] === 'call')).toBe(false);
    expect(out.error).toContain('上限');
  });

  test('含全角竖线或控制字符的 --report：usage 停下，零创建', async () => {
    for (const bad of ['/task/a｜b.md', '/task/a\u0000b.md', '/task/a\nb.md', 'task/rel.md']) {
      const w = fakeRex({ windows: [winOf('w0', ['m'], leaf('m'))] });
      const out = await dispatch(opts({ report: bad }), w.call);
      expect(out.ok).toBe(false);
      expect(out.code).toBe('usage');
      expect(w.calls.some(a => a[0] === 'split' || a[0] === 'window')).toBe(false);
    }
  });

  test('默认报告路径过长（深任务目录）：usage 并提示改用 --report', async () => {
    const longDir = '/' + 'd'.repeat(MAX_REPORT_PATH);
    const w = fakeRex({ windows: [winOf('w0', ['m'], leaf('m'))] });
    const out = await dispatch(opts({ taskDir: longDir }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('usage');
    expect(out.error).toContain('--report');
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);
  });

  test('边界：恰好等于上限的路径可用，派发照常创建', async () => {
    const w = fakeRex({ windows: [winOf('w0', ['m'], leaf('m'))] });
    const out = await dispatch(opts({ report: deep.slice(0, MAX_REPORT_PATH - 3) + '.md' }), w.call);
    expect(deep.slice(0, MAX_REPORT_PATH - 3).length + 3).toBe(MAX_REPORT_PATH);
    expect(out.ok).toBe(true);
    expect(w.calls.some(a => a[0] === 'split')).toBe(true);
  });

  test('两个脚本共用同一条规则与同一个上限', () => {
    expect(MAX_REPORT_PATH).toBe(300);
    expect(reportPath('/' + 'a'.repeat(MAX_REPORT_PATH - 1))).toHaveLength(MAX_REPORT_PATH);
    expect(() => reportPath('/' + 'a'.repeat(MAX_REPORT_PATH))).toThrow(/过长/);
    expect(() => reportPath('/a｜b')).toThrow(/不可包含/);
    expect(() => reportPath('/a\u0000b')).toThrow(/控制字符/);
    expect(() => reportPath('rel/path.md')).toThrow(/绝对路径/);
  });
});

describe('--repair=none 的实际出路（N1）', () => {
  test('主 tab 满 4 pane 且形态不合规：形态不参与判定，可在工作 tab 派发', async () => {
    const drifted = v(0.5, leaf('m'), h(0.5, leaf('p1'), v(0.5, leaf('p2'), leaf('p3'))));
    const main = winOf('w0', ['m', 'p1', 'p2', 'p3'], drifted);
    const w = fakeRex({ windows: [main, winOf('w1', ['a1'], leaf('a1'), '🐙sub｜旧')] });
    const out = await dispatch(opts({ panes: ['p1', 'p2', 'p3'], worktabs: new Map([['w1', new Set(['a1'])]]) , repair: 'none' }), w.call);
    expect(out.ok).toBe(true);
    expect(out.mode).toBe('worktab-add');
    expect(out.anchor).toBe('a1');
    // 主 tab 一点没动（不修、不关）
    expect(shapeKey(w.win('w0').layers[0].layout)).toBe(shapeKey(drifted));
    expect(w.win('w0').layers[0].blocks).toHaveLength(4);
  });

  test('主 tab 未满且形态不合规：整体停止，不顺位到已登记工作 tab', async () => {
    const drifted = v(0.5, leaf('m'), v(0.5, leaf('p1'), leaf('p2')));
    const w = fakeRex({ windows: [winOf('w0', ['m', 'p1', 'p2'], drifted), winOf('w1', ['a1'], leaf('a1'), '🐙sub｜旧')] });
    const out = await dispatch(opts({ panes: ['p1', 'p2'], worktabs: new Map([['w1', new Set(['a1'])]]) , repair: 'none' }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('layout-mismatch');
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);
    expect(w.win('w1').layers[0].blocks).toHaveLength(1);
  });

  test('工作 tab 不合规：停止，不顺位到下一个工作 tab', async () => {
    const main = winOf('w0', ['m', 'p1', 'p2', 'p3'], main4());
    const bad = winOf('w1', ['a1', 'a2'], v(0.5, leaf('a1'), leaf('a2')), '🐙sub｜坏');
    const good = winOf('w2', ['b1'], leaf('b1'), '🐙sub｜好');
    const w = fakeRex({ windows: [main, bad, good] });
    const out = await dispatch(opts({
      panes: ['p1', 'p2', 'p3'],
      worktabs: new Map([['w1', new Set(['a1', 'a2'])], ['w2', new Set(['b1'])]]),
      repair: 'none',
    }), w.call);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('layout-mismatch');
    expect(out.window_id).toBe('w1');
    expect(w.calls.some(a => a[0] === 'split')).toBe(false);
    expect(w.win('w2').layers[0].blocks).toHaveLength(1);
  });
});
