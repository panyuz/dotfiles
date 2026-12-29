import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * subagent-models: 在主 Pi 界面显示子代理实际命中的模型。
 *
 * 真实模型只取子 session.jsonl 中 assistant 消息的 responseModel；
 * status/details 里的 model 只是路由组名（如 magpie/group/agent-scout:high），
 * 拿不到实测值时显示「等待实测 / 未知」，绝不把组名当实际模型。
 * 只读当前会话自己的子记录，只订阅事件、按需读 RPC status，不轮询、不写文件。
 */

const WIDGET = "subagent-models";
const MAX_RECORDS = 24;
const SHOW_LINES = 12; // widgetLine 再按行宽从最旧开始丢
const TAIL_BYTES = 256 * 1024;
const RPC_DEBOUNCE_MS = 250;
const RPC_TIMEOUT_MS = 3000;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._\-+/]*$/;
// paused/partial/detached 不是终态：显示等待实测（审查 F3 修正）。
const TERMINAL = new Set(["completed", "complete", "failed", "stopped", "error", "rejected", "aborted"]);
/** 无实测值时的延迟上屏（ms），可用 PI_SUBAGENT_MODELS_DELAY_MS 覆盖（测试用）。 */
const SHOW_DELAY_MS = Math.min(60000, Math.max(0, Number.parseInt(process.env.PI_SUBAGENT_MODELS_DELAY_MS ?? "10000", 10) || 0));
const WIDGET_MAX = 140;
/** 无任何文件途径（无 sessionFile 无 actual）的运行中行超过此时长从 widget 移除，防永挂 ⏳。 */
const ORPHAN_MS = Math.min(300000, Math.max(0, Number.parseInt(process.env.PI_SUBAGENT_MODELS_ORPHAN_MS ?? "60000", 10) || 0));
const POWERLINE_KEY = "route-models";

type Rec = {
	key: string;
	alt?: string[];
	childRunId?: string;
	agent?: string;
	group?: string;
	thinking?: string;
	sessionFile?: string;
	actual?: string;
	status?: string;
	order: number;
	born: number;
};

function clean(v: unknown, max = 64): string | undefined {
	if (typeof v !== "string") return undefined;
	const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
	return s || undefined;
}

/** magpie/group/agent-scout:high -> {group:"agent-scout", effort:"high"} */
export function parseGroupModel(model: unknown, thinking?: unknown): { group?: string; effort?: string } {
	const effort0 = clean(thinking, 16);
	const raw = clean(model, 256);
	if (!raw) return { effort: effort0 };
	let base = raw;
	let effort = effort0;
	const m = /:([a-z]+)$/.exec(raw);
	if (m && !effort) {
		effort = m[1];
		base = raw.slice(0, -m[0].length);
	}
	const seg = base.split("/").pop() ?? base;
	return { group: clean(seg, 64), effort };
}

/** 短模型名：取最后一个 / 后部分，再截断到首个 '-'（muse-ember-1.1→muse，glm-5.3-flash→glm）。 */
export function shortActual(a: string): string {
	const last = a.includes("/") ? (a.split("/").pop() ?? a) : a;
	const dash = last.indexOf("-");
	return dash > 0 ? last.slice(0, dash) : last;
}

function entryModel(r: Rec): string {
	return r.actual ? shortActual(r.actual) : r.status && TERMINAL.has(r.status) ? "?" : "⏳";
}

/** 单条紧凑格式（不含 thinking）：agent→短模型名，组名不显示。 */
export function formatEntry(r: Rec): string {
	return `${r.agent ?? "subagent"}→${entryModel(r)}`;
}

/** recent 用：紧凑格式 + 逐条 thinking。 */
export function formatRecord(r: Rec): string {
	const base = formatEntry(r);
	return r.thinking ? `${base} · ${r.thinking}` : base;
}

/**
 * widget/powerline 单行：多行以 ' / ' 连接；同 agent 同模型同 thinking 多 run 合并为 agent×N→muse，
 * 不同状态（实测/⏳）分开；thinking 全一致时只在行尾附加一次 · high，不一致才逐条标注；
 * 超长时从最旧开始丢，保留最新。
 */
export function widgetLine(recs: Rec[], max = WIDGET_MAX): string {
	const groups: { agent: string; model: string; thinking?: string; count: number }[] = [];
	const byKey = new Map<string, (typeof groups)[number]>();
	for (const r of recs) {
		const agent = r.agent ?? "subagent";
		const model = entryModel(r);
		const key = `${agent}|${model}|${r.thinking ?? ""}`;
		const g = byKey.get(key);
		if (g) g.count++;
		else { const ng = { agent, model, thinking: r.thinking, count: 1 }; byKey.set(key, ng); groups.push(ng); }
	}
	const thinks = groups.map(g => g.thinking ?? "");
	const consistent = thinks.length > 0 && thinks[0] !== "" && thinks.every(t => t === thinks[0]);
	const suffix = consistent ? ` · ${thinks[0]}` : "";
	const parts = groups.map(g => {
		const base = `${g.agent}${g.count > 1 ? `×${g.count}` : ""}→${g.model}`;
		return consistent || !g.thinking ? base : `${base} · ${g.thinking}`;
	});
	const budget = Math.max(10, max - suffix.length);
	const kept: string[] = [];
	for (let i = parts.length - 1; i >= 0; i--) {
		const cand = kept.length ? `${parts[i]} / ${kept.join(" / ")}` : parts[i];
		if (cand.length > budget && kept.length) break;
		kept.unshift(parts[i]);
		if (cand.length > budget) break;
	}
	let line = kept.join(" / ");
	if (line.length > budget) line = "…" + line.slice(-(budget - 1));
	return line + suffix;
}

/** 有界尾读：最后一条带合法 responseModel 的 assistant 消息。半行/畸形行跳过。 */
export function readActualModel(file: string): string | undefined {
	let fd: number | undefined;
	try {
		const st = fs.statSync(file);
		if (!st.isFile() || st.size === 0) return undefined;
		const start = Math.max(0, st.size - TAIL_BYTES);
		const len = st.size - start;
		fd = fs.openSync(file, "r");
		const buf = Buffer.alloc(len);
		fs.readSync(fd, buf, 0, len, start);
		const lines = buf.toString("utf8").split("\n");
		for (let i = lines.length - 1; i >= 0; i--) {
			const line = lines[i];
			if (!line || line[0] !== "{") continue;
			let e: any;
			try { e = JSON.parse(line); } catch { continue; }
			if (e?.type !== "message" || e?.message?.role !== "assistant") continue;
			const rm = e.message.responseModel;
			if (typeof rm === "string" && rm.length <= 128 && SAFE_MODEL.test(rm)) return rm;
			// 有 assistant 消息但无合法 responseModel：不猜，继续看更早行（通常也没有）。
		}
		return undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
	}
}

/** asyncDir/status.json 的 steps[]：{agent,status,runId,sessionFile,workflowKey}（审查 F2）。 */
export function readStatusSteps(file: string): any[] {
	try {
		const st = fs.statSync(file);
		if (!st.isFile() || st.size === 0 || st.size > 512 * 1024) return [];
		const d = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!Array.isArray(d?.steps)) return [];
		const steps = d.steps.slice(0, 128);
		// 单任务 status.json 的 steps[0] 无 runId、顶层有 runId：回退并补 sessionFile，
		// 使该行同时拿到 c: 与 f: 两键（多步工作流顶层是父 runId，不回退）。
		if (steps.length === 1 && (d.mode === "single" || steps[0]?.runId === undefined)) {
			const only = steps[0];
			if (only && typeof only === "object") {
				if (!only.runId && typeof d.runId === "string") only.runId = d.runId;
				if (!only.sessionFile && typeof d.sessionFile === "string") only.sessionFile = d.sessionFile;
			}
		}
		return steps;
	} catch { return []; }
}

export default function (pi: ExtensionAPI) {
	// 仅当前父会话：子进程/ runner 内不注册，避免在子界面重复显示。
	if (process.env.PI_SUBAGENT_CHILD === "1") return;
	if (process.env.PI_SUBAGENT_RUNNER_PID && process.env.PI_SUBAGENT_RUNNER_PID === String(process.pid)) return;

	let enabled = false; // widget 默认关（编辑框下不常驻；/route-models widget on 可开）
	let powerlineOn = true; // 显示面默认改为 Powerline：自动发布同一单行（/route-models powerline off 可关）
	let lastStatusLine: string | null | undefined;
	let delayTimer: ReturnType<typeof setTimeout> | undefined;
	const debugOn = process.env.PI_SUBAGENT_MODELS_DEBUG === "1";
	let debugLines = -1;
	/** 调试：仅 PI_SUBAGENT_MODELS_DEBUG=1 时把事件名+关键键追加一行 JSON（不含正文），≤200 行滚动。 */
	function debugLog(name: string, payload: any) {
		if (!debugOn) return;
		try {
			const file = path.join(os.tmpdir(), "subagent-models-debug.jsonl");
			if (debugLines < 0) {
				try {
					const st = fs.statSync(file);
					if (st.size > 1024 * 1024) { fs.writeFileSync(file, ""); debugLines = 0; }
					else debugLines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length;
				} catch { debugLines = 0; }
			}
			const q = payload && typeof payload === "object" ? payload : {};
			const entry = {
				ts: Date.now(), event: name,
				id: typeof q.id === "string" ? q.id : undefined,
				runId: typeof q.runId === "string" ? q.runId : undefined,
				childRunId: typeof q.childRunId === "string" ? q.childRunId : undefined,
				agent: typeof q.agent === "string" ? q.agent : undefined,
				toolName: typeof q.toolName === "string" ? q.toolName : undefined,
				status: typeof (q.status ?? q.state) === "string" ? (q.status ?? q.state) : undefined,
				asyncDir: typeof q.asyncDir === "string" ? q.asyncDir : null,
				resultsLen: Array.isArray(q.results) ? q.results.length : undefined,
				hasSessionFile: typeof (q.sessionFile ?? q.sessionPath) === "string",
			};
			fs.appendFileSync(file, JSON.stringify(entry) + "\n");
			if (++debugLines > 200) {
				const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-200);
				fs.writeFileSync(file, lines.join("\n") + "\n");
				debugLines = lines.length;
			}
		} catch { /* 调试失败绝不影响扩展 */ }
	}
	let generation = 0;
	let orderSeq = 0;
	const records = new Map<string, Rec>();
	// 三套别名索引，任一命中即同一子记录：childRunId / 父run+childId / sessionFile
	const byChild = new Map<string, string>();
	const byFile = new Map<string, string>();
	let emptyRetried = false;
	const checked = new Map<string, string>(); // sessionFile -> size:mtimeMs
	const unsubs: Array<() => void> = [];
	let subscribed = false;
	let refreshTimer: ReturnType<typeof setTimeout> | undefined;
	let refreshPending = false;
	let refreshInFlight = false;
	let lastCtx: any;

	// 不按 payload.sessionId 过滤：其值可能是 sessionId、文件路径或 owner 别名，
	// 继承链下严格相等会误丢（审查 F3）。所有权由「进程内事件总线 + RPC 服务端
	// 当前会话作用域 + sessionFile 必须位于当前会话目录下」三重约束保证。

	function allowedRoot(ctx: any): string | undefined {
		try {
			const pf = ctx.sessionManager.getSessionFile?.();
			if (!pf) return undefined;
			return fs.realpathSync(path.dirname(pf));
		} catch { return undefined; }
	}

	/** 先 canonicalize（解析 /var→/private/var 等符号链接）再比对前缀（审查 F6）。 */
	function canonical(p: string): string | undefined {
		try {
			let cur = path.resolve(p);
			const rest: string[] = [];
			while (true) {
				try { return path.join(fs.realpathSync(cur), ...rest); }
				catch {
					const parent = path.dirname(cur);
					if (parent === cur) return undefined;
					rest.unshift(path.basename(cur));
					cur = parent;
				}
			}
		} catch { return undefined; }
	}

	function allowedPath(ctx: any, file: string): boolean {
		if (path.basename(file) !== "session.jsonl" || !path.isAbsolute(file)) return false;
		const root = allowedRoot(ctx);
		if (!root) return false;
		const real = canonical(file);
		return !!real && real.startsWith(root + path.sep);
	}

	function maybeReadActual(ctx: any, rec: Rec) {
		if (!rec.sessionFile || rec.actual) return;
		if (!allowedPath(ctx, rec.sessionFile)) return;
		try {
			const st = fs.statSync(rec.sessionFile);
			const sig = `${st.size}:${st.mtimeMs}`;
			if (checked.get(rec.sessionFile) === sig) return;
			checked.set(rec.sessionFile, sig);
			const actual = readActualModel(rec.sessionFile);
			if (actual) rec.actual = actual;
		} catch { /* 缺失/半写：下次事件再试 */ }
	}

	/**
	 * 推导式来源：有 childRunId、无 actual 的行，直接拼 <父会话目录>/<childRunId>/run-0/session.jsonl，
	 * 经 allowedPath 校验后读取 responseModel。不依赖 asyncDir/sessionFile 字段是否存在。
	 */
	function tryDerived(ctx: any, rec: Rec) {
		if (rec.actual || !rec.childRunId) return;
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rec.childRunId) || rec.childRunId === "." || rec.childRunId === "..") return;
		const root = allowedRoot(ctx);
		if (!root) return;
		// 子记录实际位于 <会话目录>/<会话文件去后缀>/<childRunId>/run-0/（如 .../2026-..._uuid/<run>/run-0/）
		const stem = path.basename(ctx.sessionManager.getSessionFile()).replace(/\.jsonl$/, "");
		const candidates = [path.join(root, stem, rec.childRunId, "run-0", "session.jsonl"), path.join(root, rec.childRunId, "run-0", "session.jsonl")];
		let file: string | undefined;
		for (const c of candidates) {
			if (!allowedPath(ctx, c)) continue;
			try { if (fs.statSync(c).isFile()) { file = c; break; } } catch { /* 下一候选 */ }
		}
		if (!file) return;
		if (!rec.sessionFile) { rec.sessionFile = file; byFile.set(file, rec.key); }
		maybeReadActual(ctx, rec);
	}

	function dropRec(key: string) {
		records.delete(key);
		for (const m of [byChild, byFile]) for (const [k, v] of m) if (v === key) m.delete(k);
	}

	function prune() {
		while (records.size > MAX_RECORDS) {
			let victim: string | undefined;
			for (const [k, r] of records) { if (r.status && TERMINAL.has(r.status)) { victim = k; break; } }
			victim ??= records.keys().next().value as string | undefined;
			if (!victim) break;
			dropRec(victim);
		}
	}

	type IngestOpts = { childRunId?: unknown };

	/**
	 * 统一入口：仅 c:childRunId 与 f:sessionFile 两键合并（验收 1：p: 别名两侧不一致已取消）。
	 * 无键行按同 agent+请求组复用最新行；键控行到达时清除同 agent 的弱行/未知行；
	 * 终态且从未取得 sessionFile/actual 的行不留（验收 2/3）。
	 */
	function ingest(ctx: any, row: any, opts: IngestOpts = {}) {
		if (!row || typeof row !== "object") return;
		const sessionFile = clean(row.sessionFile ?? row.sessionPath, 4096);
		if (sessionFile && !allowedPath(ctx, sessionFile)) return; // 路径越界：不读、不上屏
		const agent = clean(row.agent ?? row.currentAgent, 64);
		const { group, effort } = parseGroupModel(row.model ?? row.modelThinking, row.thinking);
		const statusRaw = clean(row.status ?? row.state, 32)?.toLowerCase();
		const childRunId = clean(opts.childRunId ?? row.childRunId, 256);
		if (!agent && !sessionFile && !group && !childRunId) return;

		const sameGroup = (r: Rec) => (r.group ?? "") === (group ?? "") || !r.group || !group;
		const hits = new Set<string>();
		if (childRunId && byChild.has(childRunId)) hits.add(byChild.get(childRunId)!);
		if (sessionFile && byFile.has(sessionFile)) hits.add(byFile.get(sessionFile)!);
		let rec: Rec | undefined;
		for (const hit of hits) {
			const r = records.get(hit);
			if (!r) continue;
			if (!rec) rec = r;
			else {
				rec.actual ??= r.actual; rec.agent ??= r.agent; rec.group ??= r.group;
				rec.thinking ??= r.thinking; rec.sessionFile ??= r.sessionFile; rec.childRunId ??= r.childRunId;
				rec.order = Math.min(rec.order, r.order);
				rec.born = Math.min(rec.born, r.born);
				dropRec(hit);
			}
		}
		if (!rec && agent && !childRunId && !sessionFile) {
			// 无键行：同 agent+请求组只保留最新一条，复用已有行（验收 2）
			// 已终态的同名行是上一 run 的历史，不得被新 run 的无键行复用
			rec = [...records.values()].filter(r => r.agent === agent && sameGroup(r) && (!r.status || !TERMINAL.has(r.status))).sort((x, y) => y.order - x.order)[0];
			if (rec) rec.order = ++orderSeq;
		}
		if (!rec && agent && (childRunId || sessionFile)) {
			// 键控行首次到达：收编同 agent+组的弱行（无 c:/f:），避免 scout 双行
			rec = [...records.values()].find(r => r.agent === agent && sameGroup(r) && !r.childRunId && !r.sessionFile);
		}
		if (!rec) { rec = { key: `r${++orderSeq}`, order: orderSeq, born: Date.now() }; records.set(rec.key, rec); }
		if (agent) rec.agent = agent;
		if (group) rec.group = group;
		if (effort) rec.thinking = effort;
		if (sessionFile) { rec.sessionFile = sessionFile; byFile.set(sessionFile, rec.key); }
		if (childRunId) { rec.childRunId = childRunId; byChild.set(childRunId, rec.key); }
		if (statusRaw) rec.status = statusRaw;
		maybeReadActual(ctx, rec);
		tryDerived(ctx, rec);
		// 清除同 agent 的弱行/未知行：实际值或键控行到达后，未知行/等待行不得残留（验收 3）
		// 必须在 actual 传播之前执行，否则被传播的行已带 actual 会逃过清除造成双行。
		if (agent) for (const other of [...records.values()]) {
			if (other === rec || other.agent !== agent || !sameGroup(other)) continue;
			const weak = !other.childRunId && !other.sessionFile;
			if (weak && (rec.childRunId || rec.sessionFile || rec.actual)) dropRec(other.key);
			else if (rec.actual && !other.actual && !other.sessionFile) dropRec(other.key);
			else if ((other.actual || other.sessionFile) && (!other.status || !TERMINAL.has(other.status)) && !rec.actual && !rec.sessionFile) { dropRec(rec.key); break; }
		}
		// 状态推进一致性：本行读到 actual 时，传播到同 agent+组所有无 actual 的非终态行，清其 ⏳
		if (rec.actual && agent && records.has(rec.key)) for (const other of records.values()) {
			if (other === rec || other.agent !== agent || other.actual || !sameGroup(other)) continue;
			if (!other.status || !TERMINAL.has(other.status)) other.actual = rec.actual;
		}
		// 终态且无实测、且 sessionFile 缺失或文件不存在：不留行（模型注册失败、文件不存在的失败 run 等）
		if (rec.status && TERMINAL.has(rec.status) && !rec.actual) {
			let fileOk = false;
			if (rec.sessionFile) { try { fileOk = fs.statSync(rec.sessionFile).isFile(); } catch { fileOk = false; } }
			if (!fileOk) dropRec(rec.key);
		}
		prune();
	}

	/** tool_result / progress details：递归找行，限定深度/数量。parentRunId 仅作别名键。 */
	function walkDetails(ctx: any, obj: any, depth: number, budget: { n: number }, parentRunId?: string) {
		if (!obj || typeof obj !== "object" || depth > 4 || budget.n-- <= 0) return;
		if (Array.isArray(obj)) { for (const v of obj) walkDetails(ctx, v, depth + 1, budget, parentRunId); return; }
		const pid = clean(obj.workflowRunId ?? obj.runId, 256) ?? parentRunId;
		const file = obj.sessionFile ?? obj.sessionPath;
		if (typeof file === "string" || (typeof obj.agent === "string" && obj.agent !== "workflow" && obj.model)) {
			ingest(ctx, obj, { childRunId: obj.runId ?? obj.childRunId });
		}
		for (const k of ["results", "progress", "children", "completions", "workflowChildren", "steps"]) {
			if (k in obj) walkDetails(ctx, obj[k], depth + 1, budget, pid);
		}
	}

	/** 真实 RPC 投影：runs[].children[]，子行只有 id/kind/label/state/agent/model/thinking/runId（审查 F1）。 */
	function ingestSnapshot(ctx: any, data: any) {
		const runs = data?.asyncSnapshot?.runs;
		if (!Array.isArray(runs)) return;
		const visit = (node: any, parentId: string | undefined, budget: { n: number }) => {
			if (!node || typeof node !== "object" || budget.n-- <= 0) return;
			const nodeId = clean(node.id, 256);
			const hasKids = Array.isArray(node.children) && node.children.length > 0;
			if (node.kind !== "host-step" && node.kind !== "workflow" && (node.kind === "step" || !hasKids)) {
				ingest(ctx, node, { childRunId: node.runId });
			}
			if (Array.isArray(node.children)) for (const c of node.children.slice(0, 64)) visit(c, nodeId ?? parentId, budget);
		};
		for (const run of runs.slice(0, 64)) visit(run, undefined, { n: 500 });
	}


	function ingestAsyncDir(ctx: any, asyncDir: unknown, parentRunId?: unknown) {
		const dir = clean(asyncDir, 4096);
		if (!dir || !path.isAbsolute(dir)) return;
		// 仅接受系统临时目录下的 async-subagent-runs/<id>/status.json，防任意路径读取。
		const realDir = canonical(dir);
		const tmp = canonical(path.join(os.tmpdir()));
		if (!realDir || !tmp || !realDir.startsWith(tmp + path.sep) || !realDir.split(path.sep).includes("async-subagent-runs")) return;
		for (const step of readStatusSteps(path.join(realDir, "status.json"))) {
			ingest(ctx, step, { childRunId: step?.runId });
		}
	}

	function armDelayTimer(ctx: any) {
		if (delayTimer) { clearTimeout(delayTimer); delayTimer = undefined; }
		const now = Date.now();
		let next: number | undefined;
		for (const r of records.values()) {
			if (r.actual || (r.status && TERMINAL.has(r.status))) continue;
			for (const at of [r.born + SHOW_DELAY_MS, !r.sessionFile ? r.born + ORPHAN_MS : -1]) {
				if (at > now && (next === undefined || at < next)) next = at;
			}
		}
		if (next !== undefined && lastCtx) {
			const gen = generation;
			delayTimer = setTimeout(() => { delayTimer = undefined; if (gen === generation && lastCtx) render(lastCtx); }, next - now);
		}
	}

	function render(ctx: any) {
		if (!ctx?.ui) return;
		for (const r of [...records.values()]) tryDerived(ctx, r);
		armDelayTimer(ctx);
		// 无文件途径的运行中行超过 ORPHAN_MS 仍无 actual：移除防永挂
		{
			const now0 = Date.now();
			for (const r of [...records.values()]) {
				if (!r.actual && !r.sessionFile && (!r.status || !TERMINAL.has(r.status)) && now0 - r.born > ORPHAN_MS) dropRec(r.key);
			}
		}
		const liveRecs = () => {
			const now = Date.now();
			return [...records.values()].sort((a, b) => a.order - b.order)
				.filter(r => (!r.status || !TERMINAL.has(r.status)) && (r.actual || (now - r.born >= SHOW_DELAY_MS && now - r.born <= ORPHAN_MS)));
		};
		if (ctx.hasUI && ctx.ui.setWidget) {
			try {
				const live = liveRecs();
				if (!enabled || live.length === 0) ctx.ui.setWidget(WIDGET, undefined);
				else ctx.ui.setWidget(WIDGET, [widgetLine(live.slice(-SHOW_LINES))]);
			} catch { /* ctx 已失效 */ }
		}
		// powerline 并列：仅开关开启时经 setStatus 发布同一单行，值变化才发，关闭时清除。
		// 真正提升为独立 segment 还需用户在 settings 的 powerline.customItems 加一条（本扩展不改配置）。
		if (typeof ctx.ui.setStatus === "function") {
			try {
				const line = powerlineOn ? widgetLine(liveRecs().slice(-SHOW_LINES)) : "";
				const value = line || undefined;
				if (value !== lastStatusLine) { lastStatusLine = value; ctx.ui.setStatus(POWERLINE_KEY, value); }
			} catch { /* ctx 已失效 */ }
		}
	}

	function noteAndRender(ctx: any) { lastCtx = ctx; render(ctx); }

	// ---- RPC status（文档推荐：订阅事件后按需读一次，合并突发） ----
	function requestStatus(): Promise<any> {
		return new Promise((resolve) => {
			const gen = generation;
			let done = false;
			let unsub: (() => void) | undefined;
			const finish = (v: any) => {
				if (done) return; done = true;
				try { unsub?.(); } catch { /* ignore */ }
				clearTimeout(timer);
				resolve(gen === generation ? v : undefined);
			};
			const timer = setTimeout(() => finish(undefined), RPC_TIMEOUT_MS);
			try {
				const requestId = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
				unsub = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (reply: any) => {
					finish(reply?.success === true ? reply.data : undefined);
				});
				pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status", params: {} });
			} catch { finish(undefined); }
		});
	}

	function scheduleRefresh(ctx: any) {
		lastCtx = ctx;
		if (refreshTimer || refreshInFlight) { refreshPending = true; return; }
		refreshTimer = setTimeout(async () => {
			refreshTimer = undefined;
			if (refreshInFlight) { refreshPending = true; return; }
			refreshInFlight = true;
			try {
				const data = await requestStatus();
				if (lastCtx) {
					const runs = data?.asyncSnapshot?.runs;
					if (Array.isArray(runs) && runs.length > 0) emptyRetried = false;
					if (data) { try { ingestSnapshot(lastCtx, data); } catch { /* 畸形快照忽略 */ } }
					render(lastCtx); // RPC 无 data 也 render 已知行（审查 F4）
					if ((!Array.isArray(runs) || runs.length === 0) && !emptyRetried && records.size === 0) { emptyRetried = true; scheduleRefresh(lastCtx); }
				}
			} finally {
				refreshInFlight = false;
				if (refreshPending) { refreshPending = false; scheduleRefresh(lastCtx); }
			}
		}, RPC_DEBOUNCE_MS);
	}

	function onEvent(name: string) {
		return (payload: any) => {
			debugLog(name, payload);
			const ctx = lastCtx;
			if (!ctx || !payload || typeof payload !== "object") return;
			if (name === "subagent:async-started") {
				// payload.id 是父 run，无 child runId/model：只作信号 + 读 asyncDir/status.json（F2）
				ingestAsyncDir(ctx, payload.asyncDir, payload.id);
				scheduleRefresh(ctx);
			} else if (name === "subagent:async-complete") {
				emptyRetried = false;
				const pid = payload.runId ?? payload.id;
				if (Array.isArray(payload.results)) for (const r of payload.results.slice(0, 64)) {
					ingest(ctx, r, { childRunId: r?.runId ?? r?.childRunId });
				}
				ingestAsyncDir(ctx, payload.asyncDir, pid);
				render(ctx);
				scheduleRefresh(ctx);
			} else if (name === "task:subagent:lifecycle") {
				// payload.id 本身即子 runId（独立命名空间，F5），非父 runId
				ingest(ctx, payload, { childRunId: payload.id });
				render(ctx);
			} else if (name === "subagent:child-status") {
				// 仅 started/stopping/stopped 提示，终态以 async-complete/status 为准
				ingestAsyncDir(ctx, payload.asyncDir, payload.runId);
				ingest(ctx, payload, { childRunId: payload.childRunId });
				render(ctx);
				scheduleRefresh(ctx);
			} else {
				scheduleRefresh(ctx); // jobs-changed / process-terminal: {version:1} 或 proof，仅作刷新信号
			}
		};
	}

	function subscribe() {
		if (subscribed) return;
		subscribed = true;
		try {
			for (const name of ["subagent:jobs-changed", "subagent:async-started", "subagent:async-complete", "subagent:process-terminal", "subagent:child-status", "task:subagent:lifecycle"]) {
				const u = pi.events?.on(name, onEvent(name));
				if (typeof u === "function") unsubs.push(u);
			}
		} catch { /* pi.events 不可用时仅靠 tool 事件 */ }
	}

	function reset(ctx: any) {
		generation++;
		records.clear(); byChild.clear(); byFile.clear(); checked.clear();
		refreshPending = false;
		if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = undefined; }
		if (delayTimer) { clearTimeout(delayTimer); delayTimer = undefined; }
		lastCtx = ctx;
		render(ctx);
	}

	pi.on("session_start", async (_e: any, ctx: any) => { debugLog("session_start", {}); reset(ctx); subscribe(); scheduleRefresh(ctx); });
	pi.on("session_shutdown", async (_e: any, ctx: any) => {
		debugLog("session_shutdown", {});
		generation++;
		if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = undefined; }
		if (delayTimer) { clearTimeout(delayTimer); delayTimer = undefined; }
		refreshPending = false; refreshInFlight = false;
		for (const u of unsubs.splice(0)) { try { u(); } catch { /* ignore */ } }
		subscribed = false;
		records.clear(); byChild.clear(); byFile.clear(); checked.clear();
		try { ctx?.ui?.setWidget?.(WIDGET, undefined); } catch { /* ignore */ }
		try { if (lastStatusLine) ctx?.ui?.setStatus?.(POWERLINE_KEY, undefined); } catch { /* ignore */ }
		lastStatusLine = undefined;
		lastCtx = undefined;
	});
	pi.on("agent_settled", async (_e: any, ctx: any) => { debugLog("agent_settled", {}); lastCtx = ctx; scheduleRefresh(ctx); });

	const toolHandler = async (event: any, ctx: any) => {
		debugLog(event?.toolName ?? "tool", { ...(event?.details ?? event?.partialResult?.details ?? {}), toolName: event?.toolName });
		if (typeof event?.toolName !== "string" || !event.toolName.startsWith("subagent")) return;
		lastCtx = ctx;
		const details = event.details ?? event.partialResult?.details ?? event.result?.details;
		if (details) {
			// async-started 缺 asyncDir 时的补救：从 details 里提取 asyncDir 读 status.json
			const dirs = new Set<string>();
			const findDirs = (o: any, d: number) => {
				if (!o || typeof o !== "object" || d > 3 || dirs.size >= 8) return;
				if (typeof o.asyncDir === "string") dirs.add(o.asyncDir);
				for (const v of Array.isArray(o) ? o : Object.values(o)) findDirs(v, d + 1);
			};
			findDirs(details, 0);
			for (const dir of dirs) ingestAsyncDir(ctx, dir, undefined);
			walkDetails(ctx, details, 0, { n: 300 });
		}
		render(ctx);
	};
	pi.on("tool_execution_update", toolHandler);
	pi.on("tool_result", toolHandler);
	pi.on("tool_execution_end", toolHandler);

	pi.registerCommand("route-models", {
		description: "子代理实际模型：默认 Powerline 显示；widget on/off 开关编辑框下行，powerline on/off 开关底部行，recent 查看最近，clear 清空",
		handler: async (args: string, ctx: any) => {
			lastCtx = ctx;
			const a = (args ?? "").trim().toLowerCase();
			if (a === "widget" || a === "widget on" || a === "widget off" || a === "widget toggle") {
				enabled = a === "widget on" ? true : a === "widget off" ? false : !enabled;
				render(ctx);
				ctx.ui.notify(enabled ? "编辑框下 widget 已开。" : "编辑框下 widget 已关（Powerline 显示面不受此开关影响）。", "info");
				return;
			}
			if (a === "powerline" || a === "powerline on" || a === "powerline off" || a === "powerline toggle") {
				powerlineOn = a === "powerline on" ? true : a === "powerline off" ? false : !powerlineOn;
				lastStatusLine = null; // 强制重发/清除（null 与 undefined 不相等，保证关闭时发出清除）
				render(ctx);
				ctx.ui.notify(powerlineOn ? "powerline 并列已开（需 settings.powerline.customItems 含 route-models 项才成独立段，否则在扩展状态聚合中显示）。" : "powerline 并列已关。", "info");
				return;
			}
			if (a === "recent") {
				const recs = [...records.values()].sort((x, y) => x.order - y.order).slice(-10);
				ctx.ui.notify(recs.length ? recs.map(formatRecord).join("\n") : "暂无子代理模型记录。", "info");
				return;
			}
			if (a === "clear") { records.clear(); byChild.clear(); byFile.clear(); checked.clear(); render(ctx); ctx.ui.notify("已清空子代理模型记录。", "info"); return; }
			if (a === "off" || a === "hide") enabled = false;
			else if (a === "on" || a === "show") enabled = true;
			else enabled = !enabled;
			render(ctx);
			ctx.ui.notify(enabled ? "编辑框下 widget 已开。" : "编辑框下 widget 已关（/route-models recent 仍可查看）。", "info");
		},
	});
}
