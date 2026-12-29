// rex-geometry.test.mjs — 同屏布局几何纯函数测试（零依赖）
// 运行：node --test mac/pi/tests/pi-rex/rex-geometry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHILD_SHARE_PCT,
  MAIN_SHARE,
  MAIN_SHARE_TWO,
  RIGHT_MAX,
  canonicalShape,
  leafFractions,
  mainShareForCount,
  panesForCount,
  parseLayoutTree,
  planNextMove,
  resizePlan,
  verifyRatios,
} from "../../../skills/rex-loop/scripts/rex-geometry.mjs";

const MAIN = "block:01a2736d-1dcf-7449-93d0-a6e8cc8930f7";
const R1 = "block:01a2747f-f996-7f1a-b775-bcf35efd9f52";
const R2 = "block:01a275aa-0000-7000-8000-000000000002";
const R3 = "block:01a275bb-0000-7000-8000-000000000003";

const leaf = (id) => ({ block_id: id });
const hsplit = (ratio, before, after) => ({ split: { direction: "horizontal", ratio, before, after } });
const vsplit = (ratio, before, after) => ({ split: { direction: "vertical", ratio, before, after } });

test("常量：总2 pane 主副各半、总3/4 pane 主40%、右列最多3个", () => {
  assert.equal(MAIN_SHARE, 0.4);
  assert.equal(MAIN_SHARE_TWO, 0.5);
  assert.equal(RIGHT_MAX, 3);
  assert.equal(CHILD_SHARE_PCT, 60);
  assert.equal(mainShareForCount(1), MAIN_SHARE);
  assert.equal(mainShareForCount(2), 0.5);
  assert.equal(mainShareForCount(3), 0.4);
  assert.equal(mainShareForCount(4), 0.4);
  assert.equal(mainShareForCount(5), null);
  assert.deepEqual(panesForCount(1), []);
  assert.deepEqual(panesForCount(2), [0.5]);
  assert.ok(Math.abs(panesForCount(3)[0] - 0.4) < 1e-9);
  assert.equal(panesForCount(3)[1], 0.5);
  const four = panesForCount(4);
  assert.ok(Math.abs(four[0] - 0.4) < 1e-9 && Math.abs(four[1] - 1 / 3) < 1e-9 && four[2] === 0.5);
  assert.equal(panesForCount(5), null);
});

test("0→1→3：parse/canonical/plan 的渐进形状", () => {
  // 0：单主 pane
  const p0 = parseLayoutTree(leaf(MAIN));
  const c0 = canonicalShape(p0, MAIN);
  assert.equal(c0.ok, true);
  assert.deepEqual(c0.rightLeaves, []);
  assert.deepEqual(planNextMove(p0, MAIN), { direction: "right", anchor: MAIN, ratioPct: 50 });
  // 显式 childSharePct 仍可覆盖（旧调用兼容）
  assert.deepEqual(planNextMove(p0, MAIN, 60), { direction: "right", anchor: MAIN, ratioPct: 60 });

  // 1：主|子 横分（总 2 pane → 主副各半 0.5）
  const p1 = parseLayoutTree(hsplit(0.5, leaf(MAIN), leaf(R1)));
  const c1 = canonicalShape(p1, MAIN);
  assert.equal(c1.ok, true);
  assert.deepEqual(c1.rightLeaves, [R1]);
  assert.deepEqual(planNextMove(p1, MAIN), { direction: "below", anchor: R1, ratioPct: 50 });
  assert.equal(verifyRatios(p1, MAIN).ok, true);

  // 2：右列上下 50/50
  const p2 = parseLayoutTree(hsplit(0.4, leaf(MAIN), vsplit(0.5, leaf(R1), leaf(R2))));
  assert.equal(canonicalShape(p2, MAIN).ok, true);
  assert.deepEqual(canonicalShape(p2, MAIN).rightLeaves, [R1, R2]);
  assert.equal(verifyRatios(p2, MAIN).ok, true);

  // 3：右列三分（1/3、1/2 嵌套）
  const p3 = parseLayoutTree(hsplit(0.4, leaf(MAIN), vsplit(1 / 3, leaf(R1), vsplit(0.5, leaf(R2), leaf(R3)))));
  assert.equal(canonicalShape(p3, MAIN).ok, true);
  const fractions = leafFractions(rebuild(p3));
  for (const id of [R1, R2, R3]) assert.ok(Math.abs(fractions.get(id) - 0.2) < 1e-9, `${id}=${fractions.get(id)}`);
  assert.ok(Math.abs(fractions.get(MAIN) - 0.4) < 1e-9);
  assert.equal(verifyRatios(p3, MAIN).ok, true);
});

function rebuild(parsed) {
  const nodes = [...parsed.splits];
  const build = (span) => {
    if (span.length === 1) return leaf(span[0]);
    const inside = nodes.filter((s) => s.span.length === span.length && s.span.every((id, i) => id === span[i]));
    const split = inside[inside.length - 1] ?? nodes.find((s) => s.span.length === span.length);
    const beforeSpan = span.slice(0, split.beforeLeaves.length);
    const afterSpan = span.slice(split.beforeLeaves.length);
    return { split: { direction: split.direction, ratio: split.ratio, before: build(beforeSpan), after: build(afterSpan) } };
  };
  return build(parsed.leaves);
}

test("等分通式：任意右列嵌套都收敛到等分", () => {
  // ((r1|r2)|r3) 形状（新 pane 依次插在中间也可能形成）：2/3、1/2 → 三等分
  const tree = hsplit(0.4, leaf(MAIN), vsplit(2 / 3, vsplit(0.5, leaf(R1), leaf(R2)), leaf(R3)));
  const parsed = parseLayoutTree(tree);
  assert.equal(canonicalShape(parsed, MAIN).ok, true);
  assert.equal(verifyRatios(parsed, MAIN).ok, true);
  const fractions = leafFractions(tree);
  for (const id of [R1, R2, R3]) assert.ok(Math.abs(fractions.get(id) - 0.2) < 1e-9);
});

test("resizePlan：只对偏离超容差的 split 出调用，先深后浅", () => {
  // 三个右侧但第一个 split 还是 1/2（未等分）、横向偏离明显：应调 (r1,rest)→1/3 与横向 0.45→0.4
  const tree = hsplit(0.45, leaf(MAIN), vsplit(0.5, leaf(R1), vsplit(0.5, leaf(R2), leaf(R3))));
  const plan = resizePlan(parseLayoutTree(tree), MAIN);
  assert.equal(plan.shape, "canonical");
  const calls = plan.resizes.map((r) => `${r.direction}:${r.before_block_id.slice(-4)}→${r.after_block_id.slice(-4)}=${r.ratio}`);
  // 内层 (r2,r3) 已是 0.5 不动；外层 → 1/3；横向 → 0.4
  assert.deepEqual(calls, [`vertical:${R1.slice(-4)}→${R2.slice(-4)}=${Math.round((1 / 3) * 10000) / 10000}`, `horizontal:${MAIN.slice(-4)}→${R1.slice(-4)}=0.4`]);
});

test("resizePlan：容差内的比例不出调用（幂等）", () => {
  const tree = hsplit(0.4 + 0.015, leaf(MAIN), vsplit(1 / 3 + 0.01, leaf(R1), vsplit(0.5, leaf(R2), leaf(R3))));
  const plan = resizePlan(parseLayoutTree(tree), MAIN);
  assert.equal(plan.shape, "canonical");
  assert.deepEqual(plan.resizes, []);
});

test("canonicalShape：形状不合预期给出原因，不猜", () => {
  // 主 pane 不在单独一侧（(主|子1)|子2 双横分）
  const bad = parseLayoutTree(hsplit(0.5, hsplit(0.4, leaf(MAIN), leaf(R1)), leaf(R2)));
  assert.equal(canonicalShape(bad, MAIN).ok, false);
  // 右列出现横分
  const mixed = parseLayoutTree(hsplit(0.4, leaf(MAIN), hsplit(0.5, leaf(R1), leaf(R2))));
  const shape = canonicalShape(mixed, MAIN);
  assert.equal(shape.ok, false);
  assert.equal(shape.reason, "right-not-vertical");
  // 右列超过上限
  const four = vsplit(0.5, leaf(R1), vsplit(0.5, leaf(R2), vsplit(0.5, leaf(R3), leaf("block:01a275cc-0000-7000-8000-000000000004"))));
  assert.equal(canonicalShape(parseLayoutTree(hsplit(0.4, leaf(MAIN), four)), MAIN).reason, "right-count");
  // 缺 layout
  assert.equal(parseLayoutTree(null).ok, false);
  assert.equal(canonicalShape({ ok: false, reason: "layout-missing" }, MAIN).reason, "layout-missing");
});

test("单 pane：verifyRatios/resizePlan 不崩溃，天然通过且零 resize", () => {
  const p0 = parseLayoutTree(leaf(MAIN));
  assert.equal(verifyRatios(p0, MAIN).ok, true);
  assert.deepEqual(resizePlan(p0, MAIN).resizes, []);
  assert.equal(resizePlan(p0, MAIN).shape, "canonical");
});

test("总2 pane 偏比例：向 0.5 收敛而非 0.4", () => {
  const tree = hsplit(0.4, leaf(MAIN), leaf(R1));
  const parsed = parseLayoutTree(tree);
  assert.equal(verifyRatios(parsed, MAIN).ok, false);
  assert.deepEqual(resizePlan(parsed, MAIN).resizes.map((r) => r.ratio), [0.5]);
  // 显式 mainShare 仍覆盖按数取份额（rex.ts 显式 ratio 兼容路径）
  assert.equal(verifyRatios(parsed, MAIN, 0.4).ok, true);
});

test("planNextMove：形状不可解析返回 null", () => {
  assert.equal(planNextMove(parseLayoutTree({ split: { direction: "vertical", ratio: 0.5, before: leaf(MAIN), after: leaf(R1) } }), MAIN), null);
});
