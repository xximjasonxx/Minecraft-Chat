const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { constants } = require("node:fs");
const { lstat, mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

const validName = /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,180}\.jar(?:\.disabled)?$/i;
const atomicRename = `
import ctypes, errno, os, stat, sys
try:
    fd = 3
    src, dst = sys.argv[1:3]
    source = os.stat(src, dir_fd=fd, follow_symlinks=False)
    if not stat.S_ISREG(source.st_mode):
        sys.exit(11)
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(fd, os.fsencode(src), fd, os.fsencode(dst), 1) != 0:
        sys.exit(10 if ctypes.get_errno() == errno.EEXIST else 12)
except (OSError, AttributeError):
    sys.exit(12)
`;

function runRename(directoryFd, source, target) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", "-S", "-c", atomicRename, source, target], {
      stdio: ["ignore", "ignore", "ignore", directoryFd],
      env: {},
    });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error("The mod operation timed out; check the folder before trying again."));
    }, 5000);
    child.once("error", () => finish(new Error("The local mod operation is unavailable (Python 3 is required).")));
    child.once("close", (code) => finish(code === 0 ? null
      : new Error(code === 10 ? "A file with the destination name already exists; nothing was overwritten."
        : "The mod could not be changed safely. Check the folder and permissions.")));
  });
}

function createModActions({ folderStore, approvalFile, confirm, platform = process.platform, renameMod = runRename }) {
  let sessionFolder = null;
  let busy = false;
  let generation = 0;

  async function savedFolder() {
    try {
      const info = await stat(approvalFile);
      if (!info.isFile() || info.size > 4096) throw new Error();
      const value = JSON.parse(await readFile(approvalFile, "utf8"));
      if (!value || value.version !== 1 || typeof value.folder !== "string") throw new Error();
      return value.folder;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error("Mod action approval settings could not be read; approval is disabled.");
    }
  }

  async function scopeFor(path) {
    if (await savedFolder() === path) return "app";
    return sessionFolder === path ? "session" : "ask";
  }

  async function scope() {
    const folder = await folderStore.load();
    if (!folder?.available) return "ask";
    return scopeFor(folder.path);
  }

  async function revoke() {
    if (busy) throw new Error("Wait for the current mod action to finish before revoking approval.");
    busy = true;
    try {
      generation++;
      sessionFolder = null;
      try {
        await unlink(approvalFile);
      } catch (error) {
        if (error.code !== "ENOENT") throw new Error("Mod action approval could not be revoked.");
      }
    } finally {
      busy = false;
    }
  }

  async function saveApproval(folder) {
    await mkdir(dirname(approvalFile), { recursive: true, mode: 0o700 });
    const temporary = `${approvalFile}.${randomBytes(12).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, folder }), { mode: 0o600, flag: "wx" });
      await rename(temporary, approvalFile);
    } catch {
      await unlink(temporary).catch(() => {});
      throw new Error("Mod action approval could not be saved.");
    }
  }

  async function change(action, name) {
    if (platform !== "linux") throw new Error("Mod actions are available on Linux desktop only.");
    if (!["enable", "disable"].includes(action) || typeof name !== "string" || !validName.test(name)
      || (action === "enable") !== name.toLowerCase().endsWith(".jar.disabled")) {
      throw new Error("Invalid mod action or filename.");
    }
    if (busy) throw new Error("A mod action is already in progress.");
    busy = true;
    const requestGeneration = generation;
    let root;
    let mods;
    try {
      const folder = await folderStore.load();
      if (!folder?.available) throw new Error("Select an available Minecraft instance folder in Settings.");
      root = await open(folder.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const rootFd = `/proc/self/fd/${root.fd}`;
      if (await realpath(rootFd) !== folder.path) throw new Error("The selected Minecraft folder changed.");
      mods = await open(`${rootFd}/mods`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const source = `/proc/self/fd/${mods.fd}/${name}`;
      const original = await lstat(source);
      if (!original.isFile()) throw new Error("Only regular mod files can be changed.");
      let selectedScope = await scopeFor(folder.path);
      if (selectedScope === "ask") selectedScope = await confirm({ action, name, folder: folder.path });
      if (selectedScope === "cancel") return { status: "cancelled" };
      if (!["once", "session", "app"].includes(selectedScope)) throw new Error("Invalid mod action approval.");
      if (generation !== requestGeneration) throw new Error("Mod action approval was revoked.");
      if (selectedScope === "app" && await savedFolder() !== folder.path) await saveApproval(folder.path);
      if (selectedScope === "session") sessionFolder = folder.path;
      const currentFolder = await folderStore.load();
      const current = await lstat(source);
      if (generation !== requestGeneration || !currentFolder?.available || currentFolder.path !== folder.path
        || !current.isFile() || current.dev !== original.dev || current.ino !== original.ino) {
        throw new Error("The mod or selected folder changed; nothing was modified.");
      }
      const target = action === "disable" ? `${name}.disabled` : name.slice(0, -".disabled".length);
      await renameMod(mods.fd, name, target);
      return { status: "changed", name: target };
    } catch (error) {
      if (error.code) throw new Error("The Minecraft mods folder or selected mod is unavailable.");
      throw error;
    } finally {
      if (mods) await mods.close();
      if (root) await root.close();
      busy = false;
    }
  }

  return { change, scope, revoke };
}

module.exports = { createModActions, runRename, validName };
