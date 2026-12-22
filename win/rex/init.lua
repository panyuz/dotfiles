-- Rex server config, migrated from Windows Terminal (stable) settings.json.
-- Source of truth in dotfiles: win/rex/init.lua (this file is deployed from there).
-- Client appearance (font/theme/shell) is NOT set here: it lives in
-- client.setting.* actions, see win/rex/apply-client-settings.ps1.

-- Windows Terminal keybindings -> Rex client actions
-- (action names verified via `rex -C PANPC actions --json`):
--
--   WT ctrl+c         copy (singleLine=false) -> pane.copy
--     Rex client already ships ctrl+c for terminal_copy; bound here explicitly
--     so the mapping does not depend on client defaults.
--   WT ctrl+v         paste                  -> pane.paste
--     Rex default is ctrl+shift+v / shift+insert; ctrl+v added per WT.
--     Trade-off: ctrl+v no longer reaches the terminal program literally.
--   WT ctrl+shift+f   find                   -> client.find.open
--     Already the Rex client default (terminal_find); bound explicitly.
--   WT alt+shift+d    splitPane auto/duplicate -> pane.split.auto
--     Overrides the Rex client default alt+shift+d = split down, matching
--     WT's auto-direction duplicate split.

rex.bind("ctrl+c", "pane.copy")
rex.bind("ctrl+v", "pane.paste")
rex.bind("ctrl+shift+f", "client.find.open")
rex.bind("alt+shift+d", "pane.split.auto")
