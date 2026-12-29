// rex-geometry.mjs — 同屏布局几何（纯函数，无 exec、无 fs、无副作用）
//
// 目标布局（用户明确要求）：总 2 pane 时主副各 50%；总 3 或 4 pane 时主 pane 占 40%，
// 右侧区域占 60%、右侧子 pane 上下等分。右侧最多 3 个同屏 pane（总数最多 4）。所有比例常量只出现在本文件：
//   - rex-layout.mjs（独立空终端 --panes）与 pi-rex 扩展（原生同屏）共用这一份几何；
//   - 两处都不允许再写自己的比例常量或布局算法。
//
// 与 Rex CLI 对齐的约定（证据：`rex move --help`、`rex api describe session.resize_pane`、
// rex-layout.mjs 既有实现）：
//   - `rex move <pane> <right|left|above|below> <anchor> --ratio PCT`：PCT（1–99 整数）
//     分给移动的 pane。
//   - split 节点形如 `{ split: { direction, ratio, before, after } }`，叶子形如
//     `{ block_id }`；`ratio` 是 before 侧份额（0–1 小数）。
//   - `session.resize_pane { before_block_id, after_block_id, direction, ratio }`：
//     before/after 取该 split 两侧的首个叶子 block，ratio 是 before 侧份额（0–1 小数）。

export const MAIN_SHARE = 0.4; // 总 3/4 pane 时主 pane 份额（右侧合计 0.6）
export const MAIN_SHARE_TWO = 0.5; // 总 2 pane 时主 pane 份额（主副各半）
export const RIGHT_MAX = 3; // 右侧同屏 pane 上限
export const TOLERANCE = 0.02; // 比例判定容差，与既有 inspect 一致
export const CHILD_SHARE_PCT = Math.round((1 - MAIN_SHARE) * 100); // 60：总 3/4 pane 时右列整体份额
export const CHILD_SHARE_PCT_TWO = 50; // 总 2 pane 时右侧子 pane 份额
export const STACK_SHARE_PCT = 50; // 新子 pane 插入右列时先 50/50，等分交给 resize

/** 总 pane 数 → 主 pane 份额（显式 ratio 是调用方覆盖，见 resizePlan/verifyRatios 的 mainShare 参数）。 */
export function mainShareForCount(total) {
  if (!Number.isInteger(total) || total < 1 || total > 1 + RIGHT_MAX) return null;
  return total === 2 ? MAIN_SHARE_TWO : MAIN_SHARE;
}

/** 总 pane 数 → 目标 split 比例序列（[0]=主|右横分的主份额，其余为右列纵分）。 */
export function panesForCount(total) {
  if (!Number.isInteger(total) || total < 1 || total > 1 + RIGHT_MAX) return null;
  if (total === 1) return [];
  if (total === 2) return [MAIN_SHARE_TWO];
  if (total === 3) return [MAIN_SHARE, 0.5];
  return [MAIN_SHARE, 1 / 3, 0.5];
}

/**
 * 解析布局树：叶子 `{ block_id }`，split `{ split: { direction, ratio, before, after } }`。
 * 返回叶子顺序与 split 清单（每个 split 带自己的叶子跨度与两侧叶子）。
 */
export function parseLayoutTree(node) {
  const fail = (reason) => ({ ok: false, reason });
  if (!node || typeof node !== 'object') return fail('layout-missing');
  if (typeof node.block_id === 'string' && node.block_id) {
    return { ok: true, leaves: [node.block_id], splits: [] };
  }
  const split = node.split;
  if (!split || typeof split.direction !== 'string' || !Number.isFinite(split.ratio)) {
    return fail('layout-shape');
  }
  const before = parseLayoutTree(split.before);
  const after = parseLayoutTree(split.after);
  if (!before.ok || !after.ok) return fail(before.ok ? after.reason : before.reason);
  const leaves = [...before.leaves, ...after.leaves];
  return {
    ok: true,
    leaves,
    splits: [
      ...before.splits,
      ...after.splits,
      {
        direction: split.direction,
        ratio: split.ratio,
        span: leaves,
        beforeLeaves: before.leaves,
        afterLeaves: after.leaves,
      },
    ],
  };
}

/**
 * 目标形状核验：恰有一个横分把「单独的主 pane」和右列分开；其余 split 全是纵分且不跨主 pane。
 * 通过时给出右列叶子顺序（左→右 / 上→下）；不通过时给出原因，调用方如实报告，不猜。
 */
export function canonicalShape(parsed, mainBlockId) {
  if (!parsed?.ok) return { ok: false, reason: parsed?.reason ?? 'layout-missing' };
  const { leaves, splits } = parsed;
  if (leaves.length === 1) {
    if (leaves[0] !== mainBlockId) return { ok: false, reason: 'main-missing' };
    return { ok: true, mainBlockId, rightLeaves: [], horizontal: null, verticals: [] };
  }
  const spanners = splits.filter((s) => s.span.includes(mainBlockId));
  if (spanners.length !== 1) return { ok: false, reason: 'main-split-ambiguous' };
  const horizontal = spanners[0];
  if (horizontal.direction !== 'horizontal') return { ok: false, reason: 'main-not-horizontal' };
  const beforeHas = horizontal.beforeLeaves.includes(mainBlockId);
  const mainSide = beforeHas ? horizontal.beforeLeaves : horizontal.afterLeaves;
  const rightLeaves = beforeHas ? horizontal.afterLeaves : horizontal.beforeLeaves;
  if (mainSide.length !== 1 || mainSide[0] !== mainBlockId) return { ok: false, reason: 'main-side-grouped' };
  if (horizontal.span.length !== leaves.length) return { ok: false, reason: 'main-split-not-root' };
  if (rightLeaves.length === 0 || rightLeaves.length > RIGHT_MAX) return { ok: false, reason: 'right-count' };
  for (const s of splits) {
    if (s === horizontal) continue;
    if (s.span.includes(mainBlockId)) return { ok: false, reason: 'main-in-vertical' };
    if (s.direction !== 'vertical') return { ok: false, reason: 'right-not-vertical' };
  }
  return { ok: true, mainBlockId, rightLeaves, horizontal, verticals: splits.filter((s) => s !== horizontal) };
}

/** 一个 split 的目标 ratio：横分 = 主份额（未给 mainShare 时按总 pane 数）；右列纵分 = before 叶子数 / 跨度叶子数（等分通式）。 */
function desiredRatio(split, shape, mainShare) {
  if (split === shape.horizontal) {
    const share = mainShare ?? mainShareForCount(shape.rightLeaves.length + 1);
    return shape.horizontal.beforeLeaves.includes(shape.mainBlockId) ? share : 1 - share;
  }
  return split.beforeLeaves.length / split.span.length;
}

/**
 * 等分调整计划：只对偏离超过容差的 split 出 resize 调用（先深后浅）。
 * 形状不合预期时返回 `shape: "unexpected"`，调用方如实报告，不用 resize 硬拗。
 */
export function resizePlan(parsed, mainBlockId, mainShare) {
  const shape = canonicalShape(parsed, mainBlockId);
  if (!shape.ok) return { shape: 'unexpected', reason: shape.reason, resizes: [], rightLeaves: [] };
  const resizes = [];
  const all = [...shape.verticals, ...(shape.horizontal ? [shape.horizontal] : [])].sort((a, b) => a.span.length - b.span.length);
  for (const s of all) {
    const desired = desiredRatio(s, shape, mainShare);
    if (Math.abs(s.ratio - desired) <= TOLERANCE) continue;
    resizes.push({
      direction: s.direction,
      before_block_id: s.beforeLeaves[0],
      after_block_id: s.afterLeaves[0],
      ratio: Math.round(desired * 10000) / 10000,
      from: s.ratio,
      to: desired,
    });
  }
  return { shape: 'canonical', reason: null, rightLeaves: shape.rightLeaves, resizes };
}

/** 终验：形状 + 全部 split 比例都在容差内。 */
export function verifyRatios(parsed, mainBlockId, mainShare) {
  const shape = canonicalShape(parsed, mainBlockId);
  if (!shape.ok) return { ok: false, reason: shape.reason, deviations: [] };
  const deviations = [];
  for (const s of [...shape.verticals, ...(shape.horizontal ? [shape.horizontal] : [])]) {
    const desired = desiredRatio(s, shape, mainShare);
    if (Math.abs(s.ratio - desired) > TOLERANCE) {
      deviations.push({ direction: s.direction, before: s.beforeLeaves[0], after: s.afterLeaves[0], actual: s.ratio, desired });
    }
  }
  return { ok: deviations.length === 0, reason: deviations.length ? 'ratios-off' : null, deviations };
}

/** 叶子占整窗份额（递归 ratio 乘积）；用于测试与报告，不做判定。 */
export function leafFractions(node, fraction = 1, out = new Map()) {
  if (!node || typeof node !== 'object' || !Number.isFinite(fraction) || fraction <= 0) return out;
  if (typeof node.block_id === 'string' && node.block_id) {
    out.set(node.block_id, (out.get(node.block_id) ?? 0) + fraction);
    return out;
  }
  const split = node.split;
  if (!split || !Number.isFinite(split.ratio)) return out;
  leafFractions(split.before, fraction * split.ratio, out);
  leafFractions(split.after, fraction * (1 - split.ratio), out);
  return out;
}

/**
 * 下一步 move 计划：右列空 → `right` 主 pane（比例 = 子 pane 份额）；右列非空 →
 * `below` 右列最后一个叶子（先 50/50，等分交给 resize）。
 * 形状不合预期返回 null，由调用方拒绝或走保守路径。
 */
export function planNextMove(parsed, mainBlockId, childSharePct) {
  const shape = canonicalShape(parsed, mainBlockId);
  if (!shape.ok) return null;
  if (shape.rightLeaves.length === 0) {
    // 结果是总 2 pane：子份额默认 50（主副各半）；显式 childSharePct 仍可覆盖。
    return { direction: 'right', anchor: mainBlockId, ratioPct: childSharePct ?? CHILD_SHARE_PCT_TWO };
  }
  return { direction: 'below', anchor: shape.rightLeaves[shape.rightLeaves.length - 1], ratioPct: STACK_SHARE_PCT };
}
