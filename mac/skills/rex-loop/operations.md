# Rex 同屏操作

## 独立窗格

在 Rex 主终端运行以下命令。数字为同一 tab 的总窗格数。省略选项仅显示帮助。

```sh
bun ~/.pi/agent/skills/rex-loop/scripts/rex-layout.mjs --help
bun ~/.pi/agent/skills/rex-loop/scripts/rex-layout.mjs --plan 4
bun ~/.pi/agent/skills/rex-loop/scripts/rex-layout.mjs --panes 4
```

按需选择 2、3 或 4。两个窗格左右等宽。三个窗格平分右侧高度。四个窗格主窗格占 42%，右侧三个等高。工具只增加空终端，保留焦点。已有布局必须符合上述形状和比例。结果不明时先检查，不重复创建。

用户在独立终端自行运行 `pi` 或 `agy`。用户需要在该 Pi 会话自动批准 ask 时，可手动运行 `pi --auto-approve`。该开关也覆盖该会话收到的转发请求。deny 仍生效。用 `/permission-system:auto-approve status` 查看该会话状态。独立终端不继承主代理审批，也没有 pi-subagents 的回报和暂停接口。

## 2.1 原生可见代理

仅供用户明确要求主代理管理可见任务时使用。同屏准入默认关闭：先调 `rex_loop({action:"enable"})` 开启**当前 tab**（成功回报“同屏已启用”；状态绑定当前 Rex session+window+主 block 与本 Pi 会话，每个 tab 单独启用，新 tab 默认关闭，`disable` 只关本 tab）。未启用时带 `options: { machine: "local" }` 的派发会在派发前被拒绝，不启动任何子代理。

启用后先核对 Rex 坐标。通过 `subagent` 指定角色、目标、工作目录、简短 label、`async: true` 和 `options: { machine: "local" }`；workflow 用 `subagent_workflow` 的 `options.machine`。工作目录必须存在。项目指定模型时按项目要求传入。原生放置负责新 tab、桥接和自动命名。保留手动命名，不改共享主 tab。不用同屏时 `rex_loop({action:"disable"})` 关闭，回报“同屏已关闭”。

只在用户明确要求并排时，用本会话原生启动返回的 run ID 调一次 `rex_loop({action:"layout",run:id})`。布局按总 pane 数：总 2 pane 主副各 50%；总 3 或 4 pane 主 40%、右侧 60% 且右侧子 pane 上下等分；总数最多 4。不传 `ratio` 时按此几何，显式 `ratio` 仅兼容旧调用。不能用 block ID 或独立终端代替。放置失败就报告。布局失败保留原生 tab，不调用独立布局脚本兜底。

完成靠原生通知。需要时用工具的 status、steer、interrupt、resume、stop。暂停后可恢复，终止后不可恢复。不能假设可见代理自带自动批准。不要模拟键入或用独立终端代替原生派发。

## 坐标与恢复

`rex-context.mjs` 供 pi-rex 读取当前坐标。服务不可达不代表资源已消失。主代理不得关闭用户已有窗格、终端或服务。检查既有资源时先核对当前会话和 tab。独立会话间仅按用户指定目标与内容，通过宿主许可通道留言。
