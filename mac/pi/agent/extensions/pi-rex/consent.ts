// consent.ts — 同屏准入状态（rex_loop enable/disable，默认关闭，按 tab 隔离）
//
// 目标：pi-subagents 的 `machine: "local"` 会把子代理放到本 Pi 所在终端的可见 pane。
// 该路径默认关闭：只有用户明确要求同屏、主代理在本 tab 调用 `rex_loop({action:"enable"})`
// 后才放行；`disable` 只关闭本 tab。多个 Rex tab 可并行同屏，互不影响。
//
// 状态键（复合身份，不是全局开关）：
//   Pi session id + Rex session + Rex window + 主 block。Pi 扩展实例天然按进程/Pi session
//   隔离，但仍要用 Rex identity 复核：同一进程服务多个窗口、或 whoami 坐标变化时不会串状态。
//   任一分量缺失 → 键为空 → 一律按未启用处理（fail-closed）。
//
// 边界：
//   - 只有本扩展自己的 enable/disable 动作写状态；普通文本、技能加载、context/status、
//     子代理调用一律不改（不自动推断）。enable/disable 都经 `identity()`（whoami 与
//     REX_BLOCK 逐字核验）取当前 tab 身份，不接受调用方传入的坐标。
//   - peer 进程根本不加载本扩展（入口早退）；enable/disable 动作内再做角色兜底拒绝。
//   - 这里只管准入状态，不操作窗口布局；layout 仍走 rex.ts 现有归属核验。

/** 从扩展 ctx 读当前 Pi session id；读不到返回 ""（调用方按 fail-closed 处理）。 */
export function readSessionId(ctx: unknown): string {
  const sm = (ctx as { sessionManager?: Record<string, unknown> } | undefined)?.sessionManager;
  if (!sm || typeof sm.getSessionId !== "function") return "";
  try {
    return String((sm.getSessionId as () => unknown)() ?? "").trim();
  } catch {
    return "";
  }
}

/** 复合身份的四个分量。 */
export type ConsentIdentity = {
  piSessionId: string;
  rexSessionId: string;
  rexWindowId: string;
  rexBlockId: string;
};

/**
 * 准入状态的复合键。任一分量为空 → ""（不可绑定，fail-closed）。
 * 分量都来自核验过的完整 ID（rex.ts `identity()` 已核验 whoami 与 REX_BLOCK 一致、
 * ID 完整形式），这里再用 \u0000 连接避免拼接歧义。
 */
export function consentKey(identity: ConsentIdentity): string {
  const parts = [identity.piSessionId, identity.rexSessionId, identity.rexWindowId, identity.rexBlockId];
  if (parts.some((part) => !part || part.includes("\u0000"))) return "";
  return parts.join("\u0000");
}

export type ConsentStore = {
  /** 该 tab（复合键）是否已显式 enable。空键一律 false。 */
  enabled(key: string): boolean;
  /** 显式启用本 tab；空键拒绝（没有绑定对象的准入不生效）。 */
  enable(key: string): boolean;
  /** 显式关闭本 tab（删除键，回到默认关闭）；空键无操作。 */
  disable(key: string): boolean;
  /** 是否存在任何已启用的 tab（guard 的零 exec 快速拒绝路径用）。 */
  anyEnabled(): boolean;
};

export function createConsentStore(): ConsentStore {
  const state = new Map<string, boolean>();
  return {
    enabled(key: string): boolean {
      return Boolean(key) && state.get(key) === true;
    },
    enable(key: string): boolean {
      if (!key) return false;
      state.set(key, true);
      return true;
    },
    disable(key: string): boolean {
      if (!key) return false;
      state.delete(key);
      return true;
    },
    anyEnabled(): boolean {
      return state.size > 0;
    },
  };
}

/** 准入门的拒绝理由：说明为什么拦、怎么开、后台怎么走。所有拒绝场景共用这一份。 */
export function consentGateReason(): string {
  return (
    "pi-rex: 同屏未启用：machine:\"local\" 的可见放置被拒绝，本次没有启动任何子代理。" +
    "用户明确要求同屏时，先调用 rex_loop({action:\"enable\"})（状态绑定当前 Rex session+window+主 block 与本 Pi 会话，" +
    "每个 tab 单独启用，默认关闭），enable 成功后再重新派发；普通后台派发去掉 options.machine 即可，不受影响。" +
    "subagent_workflow 的 options.machine:\"local\" 同样受此门控。"
  );
}
