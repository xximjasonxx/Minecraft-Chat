import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createAppServer } from "../server/index.ts";
import { resolve } from "node:path";

const port = 4174;
const url = `http://127.0.0.1:${port}/?desktop=1`;
const sessionPath = resolve(".local-data", "desktop-session.json");
const idleTimeout = 30 * 60 * 1000;

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolvePromise() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function showError(message) {
  console.error(`Blocktalk: ${message}`);
  if (process.platform === "darwin") {
    await run("/usr/bin/osascript", [
      "-e", "on run argv\n display dialog (item 1 of argv) buttons {\"OK\"} default button \"OK\" with icon stop\nend run",
      message,
    ]);
  } else if (process.platform === "linux") {
    await run("zenity", ["--error", "--title=Blocktalk", `--text=${message}`]);
  }
}

async function openBrowser() {
  await run(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url]);
}

async function existingDesktop() {
  try {
    const saved = JSON.parse(await readFile(sessionPath, "utf8"));
    if (typeof saved.instanceId !== "string") return false;
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
    const health = await response.json();
    return response.ok && health.mode === "local-mock" && health.desktopInstanceId === saved.instanceId;
  } catch {
    return false;
  }
}

async function main() {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("The desktop shortcut supports macOS and Linux only.");
  }
  process.env.APP_MODE = "local-mock";
  process.env.NODE_ENV = "development";
  delete process.env.LOCAL_DEMO_PARENT_TOKEN;
  const instanceId = randomUUID();
  const server = createAppServer({ desktopInstanceId: instanceId });
  let lastActivity = Date.now();
  server.on("request", () => { lastActivity = Date.now(); });

  try {
    await new Promise((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolvePromise);
    });
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (await existingDesktop()) {
        await openBrowser();
        return;
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
    }
    throw new Error("Blocktalk could not start because port 4174 is already in use. Close the other app using that port and try again.");
  }

  try {
    await mkdir(resolve(".local-data"), { recursive: true, mode: 0o700 });
    await writeFile(sessionPath, JSON.stringify({ instanceId }), { mode: 0o600 });
    await openBrowser();
  } catch (error) {
    server.close();
    throw error;
  }

  const timer = setInterval(() => {
    if (Date.now() - lastActivity >= idleTimeout) {
      clearInterval(timer);
      server.close();
    }
  }, 30_000);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      clearInterval(timer);
      server.close();
    });
  }
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : "The app could not start.";
  await showError(message).catch((dialogError) => console.error(`Could not show error dialog: ${dialogError.message}`));
  process.exitCode = 1;
});
