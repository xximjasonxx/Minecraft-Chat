import { spawn } from "node:child_process";

const children = [
  spawn(process.execPath, ["--experimental-strip-types", "server/index.ts"], {
    stdio: "inherit",
    env: {
      ...process.env,
      APP_MODE: process.env.APP_MODE ?? "local-mock",
      NODE_ENV: process.env.NODE_ENV ?? "development",
    },
  }),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5173"], {
    stdio: "inherit",
  }),
];

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}

for (const child of children) {
  child.on("exit", (code) => {
    if (!stopping) stop(code ?? 1);
  });
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
