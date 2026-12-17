# macOS Pi 恢复

以 Pi 1.10.0 为验证基线。在可信的 dotfiles 仓库根目录执行。先备份已有的 Pi 用户目录。

1. 使用 `bash install.sh` 部署全套 dotfiles。此步骤也会更新 shell 等其他配置。只恢复 Pi 时，按脚本中的 Pi 段链接 AGENTS.md、扩展、recorder 和技能。
2. 运行 `bun mac/pi/restore.mjs` 预览。加 `--apply` 后仅新建缺失的 JSON 文件。可用 `--target <目录>` 指定隔离目录。已有文件和软链接都会保留。检查保留项与 templates 的差异，尤其是已有的 settings.json 和 models.json。
3. 在 Magpie 中启用 Pi，让它生成 magpie.ts 和聊天模型。检查 `pi --list-models` 中的 Magpie 默认模型及项目模型。BigModel 使用环境变量 `BIGMODEL_API_KEY`。若 Magpie 已生成 models.json，仅手工合并缺少的 bigmodel 条目。
4. 在本机私有目录准备 local.json。运行 `bun mac/pi/restore.mjs --local /绝对路径/local.json --apply`。未提供完整参数时，相应的 MCP 或搜索配置会跳过。凭据只用本机信任的取密命令或环境变量引用。不要提交 local.json。
5. 启动 Pi。检查 `pi list` 的 9 个扩展是否齐全，启动时 Pi 会尝试安装缺失的包。需要时用 `pi update --extensions`。包版本跟随安装源。核对权限、工具、模型和搜索，再开始工作。需要登录的服务各自重新认证。

## 本机参数

local.json 是扁平的 JSON 对象。键名对应模板中的 @@ 标记。可以从旧机器的可信配置中取值。换机后更新路径和地址。

| 参数 | 从原配置取值 |
|---|---|
| tavilyApiKey、firecrawlApiKey、firecrawlBaseUrl、anysearchApiKey、exaApiKey、crawl4aiBaseUrl、crawl4aiApiToken | web-search.json 的同名字段 |
| doubaoKey | customSearchProviders.doubao.apiKey |
| allowRanges | ssrf.allowRanges 数组。核对新机器网络，按需授权，默认可用空数组 |
| anysearchAuth | mcpServers.anysearch.headers.Authorization |
| doubaoEnv | mcpServers.doubao-search.env.ASK_ECHO_SEARCH_INFINITY_API_KEY |
| openwebuiUrl、openwebuiAuth | mcpServers.openwebui 的 url 和 headers.Authorization |

授权头命令需要返回接口要求的完整头值。确认 KeePassXC、uvx、局域网服务和本机辅助命令可用。模板不会复制认证库、设备 ID、历史会话、本机权限例外或 Magpie 的动态模型列表。

## 日常维护

可写 JSON 保存在本机。模板代表恢复基线，更新后手工核对脱敏字段。Pi 版安装守卫从 2026-09-13 的 OMP 版本迁入。当前 Pi 使用 mac/pi/agent/extensions/guard-system-install.ts。历史 OMP 和 Paseo 副本保留原状。
