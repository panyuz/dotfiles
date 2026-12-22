# Rex（Windows 客户端）配置真源

从 Windows Terminal 稳定版 `settings.json` 迁移（2026-12-22 核实）。WT Preview 版未动。

## 文件

| 文件 | 作用 | 部署目标 |
| --- | --- | --- |
| `init.lua` | 服务器端键位（`rex.bind`） | `%APPDATA%\rex\init.lua`，由根目录 `install.ps1` 的 `Link-Config` 部署（无开发者模式/管理员时按骨架设计降级为复制，改完真源需重跑 `install.ps1` 同步） |
| `themes/catppuccin-mocha` | Catppuccin Mocha 配色（Ghostty 主题格式） | 随仓库存放；经 `client.theme.import` 导入客户端 |
| `apply-client-settings.ps1` | 客户端外观设置（字体/主题/默认 shell 等） | 手动执行，见下 |

## 键位映射（WT → Rex，已写入 `init.lua` 并经 `rex keymap` 验证）

| WT 键位 | WT action | Rex action | 说明 |
| --- | --- | --- | --- |
| `ctrl+c` | copy | `pane.copy` | Rex 客户端默认亦有 `ctrl+c`（terminal_copy），此处显式绑定，不依赖客户端默认 |
| `ctrl+v` | paste | `pane.paste` | Rex 默认仅 `ctrl+shift+v`/`shift+insert`，新增 `ctrl+v`；代价：`ctrl+v` 不再直达终端程序 |
| `ctrl+shift+f` | find | `client.find.open` | 与 Rex 默认 terminal_find 相同，显式绑定 |
| `alt+shift+d` | splitPane auto/duplicate | `pane.split.auto` | 覆盖 Rex 默认的 `alt+shift+d` = 向下分屏，改为自动方向 |

## 客户端外观（`client.setting.*`，值见 `apply-client-settings.ps1`）

- `font_family` = Maple Mono NF CN，`font_size` = 14（WT OMP TUI）
- 主题：Catppuccin Mocha（`client.theme.import` 导入 `themes/catppuccin-mocha`），`theme` = dark
- `cursor_style` = caret（WT `cursorShape: bar`）；光标色用主题自带的 `#F5E0DC`，不叠加 WT profile 的 EyeCare 色 `#A3C493`
- `copy_on_select` = false（WT `copyOnSelect: false`）
- 不透明：`use_transparent_background` / `use_transparent_terminal_background` = false，`background_opacity` = 1（WT `opacity: 100, useAcrylic: false`）
- `default_shell` = `C:/Users/smart/scoop/apps/pwsh/current/pwsh.exe`（WT defaultProfile OMP TUI）
- `terminal.new_sessions.default_folder` = `C:/Users/smart`（WT `startingDirectory: %USERPROFILE%`）

前提：Rex 应用设置里开启 **Client: Remote Control**，否则 `client.setting.*` 与
`client.theme.import` 等客户端 action 全部被拒（连开启 Remote Control 本身也是
客户端 action，无法用 CLI 远程打开）。开启后运行：

```powershell
pwsh -ExecutionPolicy Bypass -File win\rex\apply-client-settings.ps1
```

脚本不手改 `%LOCALAPPDATA%\Superlogical\Rex\config.ini`（官方标注将废弃）。

## PowerShell profile 兼容性（2026-12-22 实测）

在 Rex 终端里以 `rex run` 两种方式启动 pwsh（`--shell=none` 直启、默认登录 shell），
PS7 profile 均被加载：别名 `cat=bat`、`find=fd`，函数 `ls/ll/lt/y/yy` 与
`zoxide/eza/bat/fd` 命令均可用。无需改 profile。
注意 `rex run` 默认走登录环境、不读交互配置，但 pwsh 作为子进程仍会加载自身
profile；Rex 客户端新建标签的交互式 pwsh 同理（无 `-NoProfile`）。
若日后客户端默认 shell 变成 PS5.1，将加载的是 PS5.1 的另一份 profile（44 行版）。

## 未迁移 / 无法映射

- EyeCare Moss 配色：按决定不迁，仅迁 Catppuccin Mocha。
- WT `copyFormatting: none`：Rex 无对应设置项（客户端设置表里无复制格式项）。
- WT profile 的 `cursorColor #A3C493`：属 EyeCare Moss，Catppuccin 主题自带 cursor 色，按主题协调不覆盖。
- WT 其余 profile（Windows PowerShell、命令提示符、PowerShell (scoop)、Azure 等）不建档；Rex 自带 cmd/powershell/wsl 等 shell 定义保留。
- `padding`、`historySize`、`antialiasingMode`、`elevate` 等：Rex 无直接对应项，未硬塞。
- acrylic（背景模糊）：以“不透明”落地（见上），无单独的终端 acrylic 开关可映射。

## 生效命令

```powershell
rex config check
rex config reload
rex keymap
```
