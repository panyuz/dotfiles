# 来源与维护

- 上游：https://github.com/magpie-community/plugins/tree/main/skills/magpie-setup （目录内只有 `SKILL.md`，无脚本与其它依赖文件）
- 取用 commit：`b17732970d21c835ad887221418bc895521c0a79`（2026-12-28）· 取用日期：2026-12-29
- 用户所称 `setup` 即上游 `magpie-setup`。上游无名为 `setup` 的目录；本机保留上游名，调用为 `/skill:magpie-setup`。
- 只作拷贝安装（不用 `npx skills add`；按全局规则 copy 到真源再 symlink 部署）。

## 本机改动（与上游的差异；升级时重做）

1. **frontmatter 改为仅手动调用**：`description` 改短为面向人的摘要，去掉上游的触发词清单；新增 `disable-model-invocation: true`。Pi 侧该字段有实证：`formatSkillsForPrompt` 过滤掉 `disableModelInvocation` 的技能，技能不进系统提示，只能用 `/skill:magpie-setup` 显式调用（pi 1.12 `dist/core/skills.js`）。
2. **标题下加本机说明**：一行指明默认不自动调用、只能显式调用，并指向本文件。
3. **正文其余部分与上游一致**，未改命令与规则。

## 依赖与落点

- 本技能无文件依赖。运行期需要本机已装 magpie app 及其 `magpie` 命令（技能正文第 1 步自查：`magpie --version`）。
- 部署落点：真源 `mac/skills/magpie-setup/`；`install.sh` 自动建目录级 symlink 到 `~/.pi/agent/skills/magpie-setup` 与 `~/.gemini/antigravity-cli/skills/magpie-setup`。改真源即改部署位，不要直改 symlink 目标之外的位置。
- 注意：agy 只认 `name`/`description`，不认 `disable-model-invocation`，该字段在 agy 侧不强制手动调用；本机靠无触发词清单的短 description 自律，正文不含触发词清单。

## 升级方式

```bash
# 重新取上游原文（commit 以当时的 main HEAD 为准）
curl -fsSL "https://raw.githubusercontent.com/magpie-community/plugins/<sha>/skills/magpie-setup/SKILL.md" \
  -o ~/Documents/github/dotfiles/mac/skills/magpie-setup/SKILL.md
# 重做上面第 1–2 条本机改动，再部署
~/Documents/github/dotfiles/install.sh
readlink ~/.pi/agent/skills/magpie-setup
```

验证：`readlink` 指向仓库内真源；重启 Pi 会话后 `/skill:magpie-setup` 可解析，且技能不出现在新会话的系统提示技能清单中。
