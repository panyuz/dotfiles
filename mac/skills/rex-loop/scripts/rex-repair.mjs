#!/usr/bin/env bun
// rex-repair.mjs — put a drifted agent tab back on its target layout.
//
// Purpose: a user drag (border or pane) must not block the next dispatch. The
// target is one deterministic "spine" tree: the first pane sits beside every
// later pane, so the tree is fixed by the pane list and one ratio per level.
//
// Safety rails, all checked against a fresh `session inspect`:
//   * one tiled layer only, no zoom, same window for every registered pane;
//   * live pane set must equal the registered set (no unknown pane, none lost);
//   * no creation, no close, no cross-window move, no retry;
//   * any doubt stops the run and returns the actual tree.
// Ratios are computed here so `rex-layout.mjs` and `rex-worktab.mjs` share one
// definition and tests can inject a custom target.

export const RATIO_TOL = 0.02;
export const MAX_STEPS = 12;

const norm = id => String(id ?? '').replace(/^(session|window|block|layer|split|client):/, '');

function own(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  e.exit = 1;
  Object.assign(e, extra);
  return e;
}

// Ratio for each level of the spine, outermost first.
// Defaults keep the shapes the skill already deploys:
//   2 panes  → [0.5]
//   3 panes  → [0.5, 0.5]
//   4 panes  → [0.42, 1/3, 0.5]
// `override` is applied by level index; missing entries keep the default.
export function ratiosFor(n, override = []) {
  const levels = Math.max(0, n - 1);
  const base = [];
  for (let i = 0; i < levels; i++) {
    if (i === 0) base.push(n >= 4 ? 0.42 : 0.5);
    else base.push(i === levels - 1 ? 0.5 : 1 / 3);
  }
  return base.map((r, i) => (Number.isFinite(override?.[i]) ? override[i] : r));
}

// Parse --ratios "0.42,0.33,0.5". Values must be 0 < r < 1.
export function parseRatios(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  const parts = String(raw).split(',').map(s => s.trim());
  if (parts.some(s => s === '')) throw own('usage', `--ratios 有空项：${raw}`);
  return parts.map(s => {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0 || n >= 1) throw own('usage', `--ratios 每项必须是 0 与 1 之间的数：${s}`);
    return n;
  });
}

// One stage per level: where the next pane is attached and at what ratio.
export function spineTarget(leaves, ratios) {
  if (!Array.isArray(leaves) || leaves.length < 2) return [];
  const out = [];
  for (let i = 0; i < leaves.length - 1; i++) {
    out.push({
      index: i,
      // Level 0 puts the first pane on the left; every later level stacks.
      direction: i === 0 ? 'horizontal' : 'vertical',
      ratio: ratios[i],
      before: leaves[i],
      after: leaves[i + 1],
    });
  }
  return out;
}

// Target tree in the same shape `session inspect` reports.
export function targetTree(leaves, ratios) {
  const stages = spineTarget(leaves, ratios);
  if (!stages.length) return { block_id: leaves?.[0] ?? null };
  // Spine: every split keeps one pane before and the rest after.
  const build = i => ({
    split: {
      direction: stages[i].direction,
      ratio: stages[i].ratio,
      before: { block_id: leaves[i] },
      after: i + 1 >= stages.length ? { block_id: leaves[i + 1] } : build(i + 1),
    },
  });
  return build(0);
}

// Canonical structure string: direction order plus pane IDs, no ratios.
export function shapeKey(node) {
  if (!node) return '∅';
  if (node.split) return `${node.split.direction[0]}(${shapeKey(node.split.before)},${shapeKey(node.split.after)})`;
  return `#${norm(node.block_id)}`;
}

export function visualLeaves(layout) {
  if (!layout) return [];
  if (layout.split) return [...visualLeaves(layout.split.before), ...visualLeaves(layout.split.after)];
  return layout.block_id ? [layout.block_id] : [];
}

// Pure decision. Returns mode 'none' | 'ratio' | 'shape' with the exact calls.
// 'ratio' only resizes borders; 'shape' rebuilds the tree first.
export function planRepair(layout, stages, { tolerance = RATIO_TOL } = {}) {
  if (!stages?.length) return { mode: 'none', moves: [], resizes: [], mismatched: [] };
  const leaves = [stages[0].before, ...stages.map(s => s.after)];
  const expected = targetTree(leaves, stages.map(s => s.ratio));
  const moves = stages.map(s => ({ block: s.after, anchor: s.before, direction: s.direction, side: 'after' }));
  const allResizes = [...stages].reverse().map(s => ({ direction: s.direction, before_block_id: s.before, after_block_id: s.after, ratio: s.ratio }));
  if (shapeKey(layout) !== shapeKey(expected)) {
    if (moves.length + allResizes.length > MAX_STEPS) {
      throw own('layout-repair-refused', `修复需要 ${moves.length + allResizes.length} 步，超出预算 ${MAX_STEPS}；拒绝修复`, { steps_needed: moves.length + allResizes.length });
    }
    return { mode: 'shape', moves, resizes: allResizes, mismatched: stages.map(s => s.index) };
  }
  const actual = [];
  let node = layout;
  for (let i = 0; i < stages.length; i++) {
    actual.push(node.split.ratio);
    node = node.split.after;
  }
  const bad = stages.filter((s, i) => !(Number.isFinite(actual[i]) && Math.abs(actual[i] - s.ratio) <= tolerance));
  if (!bad.length) return { mode: 'none', moves: [], resizes: [], mismatched: [] };
  const badSet = new Set(bad.map(s => s.index));
  const resizes = [...stages].reverse().filter(s => badSet.has(s.index))
    .map(s => ({ direction: s.direction, before_block_id: s.before, after_block_id: s.after, ratio: s.ratio }));
  return { mode: 'ratio', moves: [], resizes, mismatched: bad.map(s => s.index), actual_ratios: actual };
}

const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

// Read + assert the preconditions. Throws layout-repair-refused on any doubt.
async function readState(call, session, windowKey, leaves) {
  const view = await call(['session', 'inspect', session, '--json']);
  const w = (view.windows ?? []).find(x => norm(x.window_id) === norm(windowKey));
  if (!w) throw own('layout-repair-refused', '目标 tab 已不存在；停止，不重试', { window_id: windowKey });
  const layers = w.layers ?? [];
  if (layers.length !== 1 || layers[0].kind !== 'tiled') {
    throw own('layout-repair-refused', '目标 tab 不再是单一 tiled 层；停止，不重试', { window_id: windowKey });
  }
  if (w.tiled_zoomed_block_id) {
    throw own('layout-repair-refused', '目标 tab 处于缩放态；停止，不重试', { window_id: windowKey, zoomed_block_id: w.tiled_zoomed_block_id });
  }
  const live = (layers[0].blocks ?? []).map(b => b.block_id);
  // A block belongs to one window, so set equality also proves that every
  // registered pane is still in this window. No separate window check is needed.
  if (!sameSet(live.map(norm), leaves.map(norm))) {
    throw own('layout-repair-refused', '实况 pane 集合与登记不符；停止，不重试', { live, leaves });
  }
  return { view, window: w, layer: layers[0] };
}

// Execute the plan. Mutating steps only; never creates or closes a block.
export async function repairLayout({ session, window, stages, leaves, call, plan, budget = MAX_STEPS }) {
  if (!session || !window || !stages?.length) throw own('usage', '修复缺少 session、window、stages 或 leaves');
  const keys = leaves ?? [stages[0].before, ...stages.map(s => s.after)];
  const first = await readState(call, session, window, keys);
  const p = plan ?? planRepair(first.layer.layout, stages);
  if (p.mode === 'none') {
    return { ok: true, mode: 'none', window_id: first.window.window_id, moves: [], resizes: [], revision_before: first.view.revision, revision_after: first.view.revision };
  }
  const need = p.moves.length + p.resizes.length;
  if (need > budget) throw own('layout-repair-refused', `修复需要 ${need} 步，超出预算 ${budget}；拒绝修复`, { steps_needed: need });

  const steps = [];
  const revisionBefore = first.view.revision;
  // The API requires the full `session:` ID even when the CLI accepts a suffix.
  const sid = first.view.session_id ?? session;
  try {
    for (const m of p.moves) {
      // Re-check before every step: the user may be dragging right now.
      await readState(call, session, window, keys);
      const out = await call(['api', 'call', '-s', session, 'session.move_block', JSON.stringify({
        session_id: sid, block_id: m.block, anchor_block_id: m.anchor,
        direction: m.direction, side: m.side, ratio: 0.5,
      })]);
      if (!out?.created_split_id) {
        throw own('layout-repair-incomplete', `移动 ${m.block} 未产生新 split；停止，不重试`, { step: 'move', block: m.block });
      }
      steps.push({ op: 'move', block: m.block, anchor: m.anchor, direction: m.direction });
      await readState(call, session, window, keys);
    }
    for (const r of p.resizes) {
      await readState(call, session, window, keys);
      await call(['api', 'call', '-s', session, 'session.resize_pane', JSON.stringify({
        session_id: sid, direction: r.direction,
        before_block_id: r.before_block_id, after_block_id: r.after_block_id, ratio: r.ratio,
      })]);
      steps.push({ op: 'resize', direction: r.direction, before_block_id: r.before_block_id, after_block_id: r.after_block_id, ratio: r.ratio });
      await readState(call, session, window, keys);
    }
    const after = await readState(call, session, window, keys);
    const check = planRepair(after.layer.layout, stages);
    if (check.mode !== 'none') {
      throw own('layout-repair-incomplete', '修复后布局仍与目标不符；停止，不重试', {
        window_id: window, mode: check.mode, mismatched: check.mismatched, actual_shape: shapeKey(after.layer.layout),
      });
    }
    return {
      ok: true, mode: p.mode, window_id: after.window.window_id,
      moves: p.moves, resizes: p.resizes, steps,
      revision_before: revisionBefore, revision_after: after.view.revision,
    };
  } catch (e) {
    if (e.code === 'layout-repair-refused' || e.code === 'layout-repair-incomplete') {
      throw Object.assign(e, { steps, revision_before: revisionBefore });
    }
    throw own('layout-repair-incomplete', `修复中断（${e.code ?? 'unknown'}）：${e.message}；停止，不重试`, {
      cause: e.message, steps, revision_before: revisionBefore,
    });
  }
}
