// AnySearch MCP：进程内存动态注册，密钥从 KeePassXC envapi 库的 anysearch 条目读取。
// 密钥只存在于本进程内存，不写文件、不进日志、不进 argv、不打印。
// 端点：https://api.anysearch.com/mcp （Streamable HTTP）
//
// 全局版：放在 <agent-dir>/extensions/ 后对所有项目生效。
// 设置 ANYSEARCH_MCP_DISABLE=1 可在单次运行中跳过注册。
import { execFileSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SERVER_NAME = "anysearch";
const MCP_URL = "https://api.anysearch.com/mcp";
const CLIENT_HEADER = "mcp/1.0.0";

const KDBX_CLI = process.env.KEEPASSXC_CLI || "C:\\Users\\smart\\myapps\\KeePassXC\\keepassxc-cli.exe";
const KDBX_DB =
  process.env.ENVAPI_DB || "C:\\Users\\smart\\OneDrive\\100Archive\\100dataapp\\pass\\apienv\\envapi.kdbx";
const KDBX_KEYFILE =
  process.env.ENVAPI_KEY || "C:\\Users\\smart\\OneDrive\\100Archive\\100dataapp\\pass\\apienv\\envapi.key";
const KDBX_ENTRY = "anysearch";

/** 从 KeePassXC 读取 Password 属性。密钥经 stdout 管道进入内存，不出现在命令行参数里。 */
function readApiKey(): string {
  const raw = execFileSync(
    KDBX_CLI,
    ["show", "--no-password", "--key-file", KDBX_KEYFILE, "-s", "-a", "Password", KDBX_DB, KDBX_ENTRY],
    { encoding: "utf8", timeout: 20000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const key = raw.split(/\r?\n/)[0].trim();
  if (!key) throw new Error("empty Password attribute");
  return key;
}

export default function (pi: ExtensionAPI) {
  if (process.env.ANYSEARCH_MCP_DISABLE === "1") return;

  let apiKey: string;
  try {
    apiKey = readApiKey();
  } catch {
    console.error(`[anysearch-mcp] skipped: cannot read KeePassXC entry "${KDBX_ENTRY}"`);
    return;
  }

  pi.registerMcpServer(SERVER_NAME, {
    url: MCP_URL,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "X-Anysearch-Client": CLIENT_HEADER,
    },
    exposure: "codemode",
    timeout: 60,
    description: "AnySearch 实时搜索：search / batch_search / extract / get_sub_domains / score。",
  });
}
