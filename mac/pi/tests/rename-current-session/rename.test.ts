/**
 * rename-current-session 离线回归（Bun，零外部依赖）。
 * 只 mock ExtensionAPI：不启动 Pi、不发 API、不碰终端与已部署目录。
 * 运行：bun mac/pi/tests/rename-current-session/rename.test.ts
 *
 * 覆盖「上游没有同名模型工具」这个保留理由所依赖的行为：工具名、参数校验、
 * 写入 setSessionName 并回报新名字。
 */

import register from "../../agent/extensions/rename-current-session.ts";

let passed = 0;
const failures: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    return;
  }
  failures.push(`${name}${detail ? `: ${detail}` : ""}`);
}

let sessionName: string | undefined;
type Tool = {
  name: string;
  description: string;
  parameters: unknown;
  execute: (id: string, params: { name: string }) => Promise<any>;
};
const tools: Tool[] = [];

register({
  registerTool(tool: Tool) {
    tools.push(tool);
  },
  setSessionName(name: string) {
    sessionName = name;
  },
  getSessionName() {
    return sessionName;
  },
} as any);

// 1. 注册形态：只有模型能调用的那一个工具，不注册命令、不改工具集
check("注册一个工具", tools.length === 1, String(tools.length));
check("工具名与门控白名单一致", tools[0]?.name === "rename_current_session", tools[0]?.name);
check("描述说明用途", /rename|name/i.test(tools[0]?.description ?? ""), tools[0]?.description);

// 2. 正常路径：去空白后写入
{
  const result = await tools[0].execute("call-1", { name: "  🧪 Rex Loop 测试  " });
  check("设置会话名", sessionName === "🧪 Rex Loop 测试", String(sessionName));
  check("回报新名字", String(result?.content?.[0]?.text).includes("🧪 Rex Loop 测试"), JSON.stringify(result));
}

// 3. 非法输入：空、纯空白、换行、控制字符都不写
for (const bad of ["", "   ", "a\nb", "a\u0000b", "a\u007fb"]) {
  const before = sessionName;
  let threw = false;
  try {
    await tools[0].execute("call-2", { name: bad });
  } catch {
    threw = true;
  }
  check(`拒绝非法名称 ${JSON.stringify(bad)}`, threw && sessionName === before, String(sessionName));
}

// 4. 参数 schema 与上游 `/name` 对齐：单行、1–120 字符
{
  const params = tools[0]?.parameters as any;
  check("参数声明 name 字段", Boolean(params?.properties?.name), JSON.stringify(params));
  check("参数上限 120", params?.properties?.name?.maxLength === 120, String(params?.properties?.name?.maxLength));
  check("参数下限 1", params?.properties?.name?.minLength === 1, String(params?.properties?.name?.minLength));
}

const total = passed + failures.length;
console.log(`\n${passed}/${total} passed`);
if (failures.length > 0) {
  console.log("失败项：");
  for (const f of failures) console.log(`- ${f}`);
  process.exit(1);
}
