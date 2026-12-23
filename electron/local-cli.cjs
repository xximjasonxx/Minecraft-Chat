const { spawn } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { mkdir, readFile, rename, stat, unlink, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

const OUTPUT_LIMIT = 2048;
const TIMEOUT_MS = 120000;

function validCommand(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 1024
    && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function executeCommand(command, folder, timeoutMs = TIMEOUT_MS) {
  if (process.platform !== "linux" && process.platform !== "darwin") {
    throw new Error("Local commands are available only on Linux and macOS.");
  }
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], {
      cwd: folder,
      detached: true,
      env: { HOME: folder, PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C.UTF-8" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let length = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const append = (chunk) => {
      const data = Buffer.from(chunk);
      const count = Math.min(data.length, OUTPUT_LIMIT - length);
      if (count > 0) chunks.push(data.subarray(0, count));
      length += count;
      if (count < data.length) truncated = true;
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let timer;
    const finish = (error, code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(new Error("The local command could not be started."));
      else resolve({
        output: Buffer.concat(chunks).toString("utf8"),
        exitCode: code,
        signal,
        truncated,
        timedOut,
      });
    };
    child.once("error", (error) => finish(error));
    child.once("close", (code, signal) => finish(null, code, signal));
    timer = setTimeout(() => {
      timedOut = true;
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") child.kill("SIGKILL");
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, null, "SIGKILL");
    }, timeoutMs);
  });
}

function createLocalCli({ folderStore, approvalFile, confirmCommand, confirmDisclosure, execute = executeCommand }) {
  let busy = false;
  const session = { command: null, disclosure: null };
  let result = null;

  async function saved() {
    try {
      const metadata = await stat(approvalFile);
      if (!metadata.isFile() || metadata.size > 8192) throw new Error();
      const value = JSON.parse(await readFile(approvalFile, "utf8"));
      if (!value || value.version !== 1
        || !["command", "disclosure"].every((key) => value[key] === null || typeof value[key] === "string")) {
        throw new Error();
      }
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, command: null, disclosure: null };
      throw new Error("Local command approval settings could not be read; approval is disabled.");
    }
  }

  async function save(value) {
    await mkdir(dirname(approvalFile), { recursive: true, mode: 0o700 });
    const temporary = `${approvalFile}.${randomBytes(12).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await rename(temporary, approvalFile);
    } catch {
      await unlink(temporary).catch(() => {});
      throw new Error("Local command approval settings could not be saved.");
    }
  }

  async function selectedFolder() {
    const folder = await folderStore.load();
    if (!folder?.available) throw new Error("Select an available Minecraft folder in Settings.");
    const identity = await stat(folder.path);
    if (!identity.isDirectory()) throw new Error("The selected Minecraft folder is unavailable.");
    return { path: folder.path, dev: identity.dev, ino: identity.ino };
  }

  async function scopeFor(kind, folder) {
    if ((await saved())[kind] === folder) return "app";
    return session[kind] === folder ? "session" : "ask";
  }

  async function scope(kind) {
    if (kind !== "command" && kind !== "disclosure") throw new Error("Invalid local approval type.");
    const folder = await folderStore.load();
    return folder?.available ? scopeFor(kind, folder.path) : "ask";
  }

  async function approve(kind, folder, details, isCurrent) {
    let value = await scopeFor(kind, folder);
    if (value === "ask") value = await (kind === "command" ? confirmCommand : confirmDisclosure)(details);
    if (value === "cancel") return null;
    if (!["once", "session", "app"].includes(value)) throw new Error("Invalid local approval.");
    if (!isCurrent()) throw new Error("The conversation changed; the local action was canceled.");
    const previousSession = session[kind];
    let previousSettings;
    if (value === "session") session[kind] = folder;
    if (value === "app") {
      const settings = await saved();
      previousSettings = { ...settings };
      if (settings[kind] !== folder) {
        settings[kind] = folder;
        await save(settings);
      }
    }
    return {
      rollback: async () => {
        session[kind] = previousSession;
        if (previousSettings) await save(previousSettings);
      },
    };
  }

  async function revoke(kind) {
    if (kind !== "command" && kind !== "disclosure") throw new Error("Invalid local approval type.");
    if (busy) throw new Error("Wait for the current local action to finish before revoking approval.");
    busy = true;
    try {
      session[kind] = null;
      const settings = await saved();
      settings[kind] = null;
      if (settings.command === null && settings.disclosure === null) {
        try {
          await unlink(approvalFile);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      } else {
        await save(settings);
      }
    } finally {
      busy = false;
    }
  }

  async function run(command, explanation, isCurrent = () => true) {
    if (!validCommand(command) || typeof explanation !== "string" || !explanation.trim() || explanation.length > 300
      || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(explanation)) {
      throw new Error("The proposed local command is invalid.");
    }
    if (busy) throw new Error("A local action is already in progress.");
    busy = true;
    result = null;
    try {
      const folder = await selectedFolder();
      const approval = await approve("command", folder.path, { command, explanation, folder: folder.path }, isCurrent);
      if (!approval) {
        return { status: "cancelled" };
      }
      try {
        const current = await selectedFolder();
        if (!isCurrent() || current.path !== folder.path || current.dev !== folder.dev || current.ino !== folder.ino) {
          throw new Error("The conversation or selected Minecraft folder changed; the command was not run.");
        }
      } catch (error) {
        await approval.rollback();
        throw error;
      }
      const execution = await execute(command, folder.path);
      result = { id: randomUUID(), folder: folder.path, folderDev: folder.dev, folderIno: folder.ino, command, ...execution };
      return { status: "completed", ...result };
    } finally {
      busy = false;
    }
  }

  async function disclose(id, isCurrent = () => true) {
    if (busy) throw new Error("A local action is already in progress.");
    if (!result || result.id !== id) throw new Error("The local command result is no longer available.");
    busy = true;
    try {
      const current = await selectedFolder();
      if (current.path !== result.folder || current.dev !== result.folderDev || current.ino !== result.folderIno) {
        throw new Error("The selected Minecraft folder changed.");
      }
      const notice = [
        result.truncated ? "Output truncated." : "",
        result.timedOut ? "Command timed out; background processes may still be running." : "",
        result.signal ? `Command ended by signal ${result.signal}.` : "",
      ].filter(Boolean).join(" ");
      const output = result.output.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, "\ufffd")
        + (notice ? `\n[${notice}]` : "");
      const approved = { command: result.command, output, exitCode: result.exitCode ?? -1 };
      const approval = await approve("disclosure", result.folder, { ...result, sharedOutput: output }, isCurrent);
      if (!approval) return null;
      try {
        const latest = await selectedFolder();
        if (!isCurrent() || latest.path !== result.folder || latest.dev !== result.folderDev || latest.ino !== result.folderIno) {
          throw new Error("The conversation or selected Minecraft folder changed; the result was not sent.");
        }
      } catch (error) {
        await approval.rollback();
        throw error;
      }
      result = null;
      return approved;
    } finally {
      busy = false;
    }
  }

  return { run, disclose, scope, revoke };
}

module.exports = { createLocalCli, executeCommand, validCommand };
