// rename-current-session.ts — 模型可调用的会话改名工具。
//
// 保留理由（非重复造上游）：Pi 1.10.0 只有用户侧 `/name <名称>` 与扩展 API `pi.setSessionName()`，
// 没有同名的内置模型工具；delegate / strict 主会话没有 bash，模型无法自行改名。
// 本扩展只包一层 `setSessionName`：单文件、无状态、不读写文件、不发外部命令。
// 与 rex/herdr 的 `rename` 动作不重叠：那两个是 tab/pane 命名与 Rex/Herdr 坐标同步，只在对应环境注册。
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "rename_current_session",
    label: "Rename current session",
    description: "Set the display name of this Pi session. Use when the user requests a name or a task workflow requires one.",
    parameters: Type.Object({
      name: Type.String({ description: "Session name, such as 🧪 Rex Loop 测试", minLength: 1, maxLength: 120 }),
    }),
    async execute(_id, { name }) {
      const trimmed = name.trim();
      if (!trimmed || /[\r\n\x00-\x1f\x7f]/.test(trimmed)) throw new Error("Name must be a non-empty single line.");
      pi.setSessionName(trimmed);
      return { content: [{ type: "text", text: `Session name set: ${pi.getSessionName()}` }], details: {} };
    },
  });
}
