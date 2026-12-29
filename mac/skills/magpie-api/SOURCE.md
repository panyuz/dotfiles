# 来源与维护

- 上游：https://github.com/magpie-community/plugins/tree/main/skills/magpie-api （目录内只有 `SKILL.md`，无脚本与其它依赖文件）
- 取用 commit：`b17732970d21c835ad887221418bc895521c0a79`（2026-12-28）· 取用日期：2026-12-29
- 只作拷贝安装（不用 `npx skills add`；按全局规则 copy 到真源再 symlink 部署）。

## 本机改动（与上游的差异；升级时重做）

1. **frontmatter 改为仅手动调用**：`description` 改短为面向人的摘要，去掉上游的 `Use when...` 触发词清单；新增 `disable-model-invocation: true`。Pi 侧该字段有实证：`formatSkillsForPrompt` 过滤掉 `disableModelInvocation` 的技能，技能不进系统提示，只能用 `/skill:magpie-api` 显式调用（pi 1.12 `dist/core/skills.js`）。
2. **标题下加本机说明**：一行指明默认不自动调用、只能显式调用，并指向本文件。
3. **正文其余部分与上游一致**，未改端点与字段说明。例外见下条依赖说明。

## 依赖与落点

- 本技能无文件依赖。运行期读本机或远端 magpie 网关的 HTTP API（正文「Find the gateway and key」节自查地址与密钥）；网关密钥不写文件、不打印。
- 部署落点：真源 `mac/skills/magpie-api/`；`install.sh` 自动建目录级 symlink 到 `~/.pi/agent/skills/magpie-api` 与 `~/.gemini/antigravity-cli/skills/magpie-api`。改真源即改部署位。
- 注意：agy 只认 `name`/`description`，不认 `disable-model-invocation`，该字段在 agy 侧不强制手动调用；本机靠无触发词的短 description 自律。
- **悬空引用（按用户范围不安装）**：正文末尾提到 `magpie quota wait <provider>`（the magpie-quota skill）。本次只获准安装 `magpie-setup` 与 `magpie-api`，未装 `magpie-quota`；该命令本身是 `magpie` CLI 子命令，引用不影响本技能其余内容。需要时再单独获准安装。

## 升级方式

```bash
# 重新取上游原文（commit 以当时的 main HEAD 为准）
curl -fsSL "https://raw.githubusercontent.com/magpie-community/plugins/<sha>/skills/magpie-api/SKILL.md" \
  -o ~/Documents/github/dotfiles/mac/skills/magpie-api/SKILL.md
# 重做上面第 1–2 条本机改动，再部署
~/Documents/github/dotfiles/install.sh
readlink ~/.pi/agent/skills/magpie-api
```

验证：`readlink` 指向仓库内真源；重启 Pi 会话后 `/skill:magpie-api` 可解析，且技能不出现在新会话的系统提示技能清单中。
