const { randomBytes } = require("node:crypto");
const { mkdir, readFile, realpath, rename, stat, unlink, writeFile } = require("node:fs/promises");
const { dirname, isAbsolute } = require("node:path");

function createMinecraftFolderStore(file) {
  async function load() {
    let data;
    try {
      const metadata = await stat(file);
      if (!metadata.isFile() || metadata.size > 4096) throw new Error("Invalid Minecraft folder settings.");
      data = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error("Minecraft folder settings could not be read.");
    }
    if (!data || typeof data.path !== "string" || !isAbsolute(data.path) || data.path.includes("\0") || data.path.length > 3000) {
      throw new Error("Minecraft folder settings are invalid.");
    }
    try {
      return { path: data.path, available: (await stat(data.path)).isDirectory() };
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return { path: data.path, available: false };
      throw new Error("The selected Minecraft folder could not be checked.");
    }
  }

  async function choose(showDialog) {
    const result = await showDialog();
    if (result.canceled) return load();
    if (!Array.isArray(result.filePaths) || result.filePaths.length !== 1
      || typeof result.filePaths[0] !== "string" || !isAbsolute(result.filePaths[0])) {
      throw new Error("Choose one Minecraft folder.");
    }
    let path;
    try {
      path = await realpath(result.filePaths[0]);
      if (path.length > 3000 || !(await stat(path)).isDirectory()) throw new Error();
    } catch {
      throw new Error("Choose an existing Minecraft folder.");
    }
    const contents = JSON.stringify({ path });
    if (Buffer.byteLength(contents) > 4096) throw new Error("The Minecraft folder path is too long to save.");
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, contents, { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw new Error("The Minecraft folder could not be saved.", { cause: error });
    }
    return { path, available: true };
  }

  return { load, choose };
}

module.exports = { createMinecraftFolderStore };
