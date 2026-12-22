# Apply Rex Windows-client appearance settings migrated from Windows Terminal.
#
# Prerequisite: in the Rex app, enable "Client: Remote Control" in Settings.
# client.setting.* actions are rejected while it is off, and there is no
# server-side or CLI way to turn it on (the toggle itself is a client action).
# This script does not edit config.ini.
#
# Usage: pwsh -ExecutionPolicy Bypass -File win\rex\apply-client-settings.ps1
# Optional: -Client PANPC (default), -RexExe rex

param(
    [string]$Client = "PANPC",
    [string]$RexExe = "rex"
)

$ErrorActionPreference = "Stop"

function Set-RexSetting {
    param([string]$Action, [string]$ArgsJson)
    Write-Host "-> $Action $ArgsJson"
    & $RexExe -C $Client do $Action --args $ArgsJson
    if ($LASTEXITCODE -ne 0) {
        throw "Failed: $Action (is Client Remote Control enabled in Rex Settings?)"
    }
}

# Font: WT default profile "OMP TUI" (Maple Mono NF CN, 14)
Set-RexSetting "client.setting.font_family" '{"value":"Maple Mono NF CN"}'
Set-RexSetting "client.setting.font_size" '{"value":14}'

# Theme: Catppuccin Mocha (Ghostty theme file next to this script), dark mode
$themePath = Join-Path $PSScriptRoot "themes\catppuccin-mocha"
Set-RexSetting "client.theme.import" ('{"path":"' + ($themePath -replace '\\', '/') + '"}')
Set-RexSetting "client.setting.theme" '{"value":"dark"}'
Set-RexSetting "client.setting.terminal.selection.background" '{"value":"theme"}'
Set-RexSetting "client.setting.terminal.selection.foreground" '{"value":"theme"}'

# Cursor: WT cursorShape=bar. Color comes from the theme (#F5E0DC), not the
# WT profile's EyeCare cursorColor #A3C493.
Set-RexSetting "client.setting.cursor_style" '{"value":"caret"}'

# Copy behavior: WT copyOnSelect=false
Set-RexSetting "client.setting.copy_on_select" '{"value":false}'

# Opacity: WT opacity=100, useAcrylic=false -> opaque, no transparency
Set-RexSetting "client.setting.use_transparent_background" '{"value":false}'
Set-RexSetting "client.setting.use_transparent_terminal_background" '{"value":false}'
Set-RexSetting "client.setting.background_opacity" '{"value":1}'

# Default shell: WT defaultProfile "OMP TUI" = scoop pwsh.exe
Set-RexSetting "client.setting.default_shell" '{"value":"C:/Users/smart/scoop/apps/pwsh/current/pwsh.exe"}'

# New-session folder: WT startingDirectory=%USERPROFILE%
Set-RexSetting "client.setting.terminal.new_sessions.default_folder" '{"value":"C:/Users/smart"}'

Write-Host "Rex client settings applied to client '$Client'."
