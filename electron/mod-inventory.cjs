const { constants } = require("node:fs");
const { open, opendir, realpath } = require("node:fs/promises");

const MAX_ENTRIES = 10000;
const MAX_MODS = 500;

async function listLocalMods(folderStore, platform = process.platform) {
  if (platform !== "linux") return { status: "unsupported" };
  let folder;
  try {
    folder = await folderStore.load();
  } catch {
    return { status: "settings-error" };
  }
  if (!folder) return { status: "not-configured" };
  if (!folder.available) return { status: "folder-unavailable" };

  let root;
  let mods;
  let directory;
  try {
    root = await open(folder.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    // Anchor the second open to the selected directory, even if a pathname changes.
    const rootFd = `/proc/self/fd/${root.fd}`;
    if (await realpath(rootFd) !== folder.path) return { status: "folder-unavailable" };
    try {
      mods = await open(`${rootFd}/mods`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if (error.code === "ENOENT") return { status: "mods-missing" };
      return { status: "mods-inaccessible" };
    }
    directory = await opendir(`/proc/self/fd/${mods.fd}`);
    const names = [];
    let partial = false;
    let seen = 0;
    try {
      for await (const entry of directory) {
        if (++seen > MAX_ENTRIES) {
          partial = true;
          break;
        }
        if (!/\.jar(?:\.disabled)?$/i.test(entry.name)) continue;
        if (!entry.isFile()) {
          partial = true;
          continue;
        }
        if (names.length >= MAX_MODS) {
          partial = true;
          continue;
        }
        let name = entry.name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "\ufffd");
        if (name.length > 200) name = `${name.slice(0, 200)}…`;
        if (name !== entry.name || name.includes("\ufffd")) partial = true;
        names.push(name);
      }
    } catch {
      partial = true;
    }
    directory = null;
    names.sort((a, b) => a.localeCompare(b));
    return { status: "ok", names, partial };
  } catch {
    return { status: root && mods ? "mods-inaccessible" : "folder-unavailable" };
  } finally {
    if (directory) await directory.close().catch(() => {});
    if (mods) await mods.close();
    if (root) await root.close();
  }
}

module.exports = { listLocalMods };
