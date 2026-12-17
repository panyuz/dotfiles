// routing.ts — 可信技能「固定标记段」的通用读取器（编排基础设施，不含任何后端规则）。
//
// 每个 loop 实现自己定义来源文件、标记文本与规则正文；本模块只做三件事：
//   1. 按一对标记切出唯一一段（重复标记、缺标记、空段、超长都判失败）
//   2. 按行裁剪到有上限的纯文本行
//   3. 按 mtime+size 缓存，文件改了才重读
//
// 失败一律返回原因字符串，由调用方降级（不注入规则）并把原因写进状态，绝不猜内容。

import { readFileSync, statSync } from "node:fs";

export type SectionOk = { ok: true; text: string };
export type SectionFail = { ok: false; reason: string };
export type Section = SectionOk | SectionFail;

/** 从一段文本里切出唯一标记段。重复标记说明来源有歧义，直接失败。 */
export function extractSection(raw: string, begin: string, end: string, maxChars: number): Section {
  if (!raw) return { ok: false, reason: "empty-source" };
  const first = raw.indexOf(begin);
  if (first < 0) return { ok: false, reason: "no-begin-marker" };
  if (raw.indexOf(begin, first + begin.length) >= 0) return { ok: false, reason: "duplicate-begin-marker" };
  const stop = raw.indexOf(end, first + begin.length);
  if (stop < 0) return { ok: false, reason: "no-end-marker" };
  if (raw.indexOf(end, stop + end.length) >= 0) return { ok: false, reason: "duplicate-end-marker" };
  const text = raw.slice(first + begin.length, stop).trim();
  if (!text) return { ok: false, reason: "empty-section" };
  if (text.length > maxChars) return { ok: false, reason: `oversize(${text.length}>${maxChars})` };
  return { ok: true, text };
}

/** 段内文本 → 一行一条的规则行；空行与纯标记行丢弃。 */
export function sectionLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("<!--"));
}

export type SectionRead = (SectionOk & { source: string; mtimeMs: number; chars: number }) | (SectionFail & { source: string });

type CacheEntry = { mtimeMs: number; size: number; result: SectionRead };
const cache = new Map<string, CacheEntry>();

/** 清空缓存（测试与 /reload 用）。 */
export function clearSectionCache(): void {
  cache.clear();
}

/**
 * 读文件并切段；同 mtime+size 命中缓存。
 * 只读取一个固定路径，不跟随调用方给的任意路径。
 */
export function readSection(
  path: string,
  begin: string,
  end: string,
  maxChars: number,
  deps: { readFile?: (p: string) => string; stat?: (p: string) => { mtimeMs: number; size: number } } = {},
): SectionRead {
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  const stat = deps.stat ?? ((p: string) => statSync(p));
  let info: { mtimeMs: number; size: number };
  try {
    info = stat(path);
  } catch {
    // 文件缺失：不缓存失败，下次重新判断。
    cache.delete(path);
    return { ok: false, reason: "source-missing", source: path };
  }
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit.result;

  let raw: string;
  try {
    raw = readFile(path);
  } catch {
    cache.delete(path);
    return { ok: false, reason: "source-unreadable", source: path };
  }
  const section = extractSection(raw, begin, end, maxChars);
  const result: SectionRead = section.ok
    ? { ok: true, text: section.text, source: path, mtimeMs: info.mtimeMs, chars: section.text.length }
    : { ok: false, reason: section.reason, source: path };
  cache.set(path, { mtimeMs: info.mtimeMs, size: info.size, result });
  return result;
}
