// peer-launch.mjs — Windows 固定 peer 启动器（herdr_loop dispatch 专用）。
//
// 为什么存在：hc 0.1.23 的 `hc run` 没有 `--env`（只有 `hc exec` 有），Windows 也没有
// /usr/bin/env。peer 进程必须以 PI_LOOP_ROLE=peer 启动，所以由一个固定启动器设置该变量，
// 再原样转交 argv。启动器不解释、不拼接任何调用方文本，也从不经过 shell。
//
// 调用形态（由 herdr.ts 的固定 argv 生成，值全部校验过）：
//   node.exe peer-launch.mjs <pi 启动器的绝对路径> <Pi 参数…>
//
// 行为：stdio 直接继承；退出码透传；收到结束信号时转给子进程。

import { spawn } from "node:child_process";

const [, , launcher, ...args] = process.argv;

// 只接受绝对 Windows 路径，拒绝相对路径与含控制字符的值（防御部署错误）。
if (
  typeof launcher !== "string" ||
  !/^[A-Za-z]:[\\/]/.test(launcher) ||
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f]/.test(launcher)
) {
  console.error("peer-launch: 缺少 Pi 启动器绝对路径（形如 C:\\…\\pi-launcher.js）");
  process.exit(64);
}

const child = spawn(process.execPath, [launcher, ...args], {
  stdio: "inherit",
  env: { ...process.env, PI_LOOP_ROLE: "peer" },
});

child.on("error", (error) => {
  console.error(`peer-launch: 无法启动 Pi：${error.message}`);
  process.exit(70);
});
child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 70));
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    try {
      child.kill(signal);
    } catch {
      // 子进程已结束：忽略。
    }
  });
}
