const { createHash, randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { constants } = require("node:fs");
const { lstat, mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

const projectPattern = /^[A-Za-z0-9]{8}$/;
const filePattern = /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,180}\.jar$/i;
const loaders = new Set(["fabric", "forge", "neoforge"]);
const versions = new Set(["1.21.1", "1.21", "1.20.1"]);
const maxMetadata = 512 * 1024;
const maxArtifact = 64 * 1024 * 1024;
const publishVerified = `
import ctypes, errno, os, sys
try:
    libc = ctypes.CDLL(None, use_errno=True)
    link = libc.linkat
    link.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
    link.restype = ctypes.c_int
    if link(-100, b"/proc/self/fd/4", 3, os.fsencode(sys.argv[1]), 0x400) != 0:
        sys.exit(10 if ctypes.get_errno() == errno.EEXIST else 12)
except (OSError, AttributeError):
    sys.exit(12)
`;

function publishMod(directoryFd, stagedFd, target) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", "-S", "-c", publishVerified, target], {
      stdio: ["ignore", "ignore", "ignore", directoryFd, stagedFd], env: {},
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
      finish(new Error("The mod installation timed out; check the folder before trying again."));
    }, 5000);
    child.once("error", () => finish(new Error("The local mod installation is unavailable (Python 3 is required).")));
    child.once("close", (code) => finish(code === 0 ? null
      : new Error(code === 10 ? "A file with the destination name already exists; nothing was overwritten."
        : "The mod could not be installed safely. Check the folder and permissions.")));
  });
}

async function boundedResponse(url, fetchImpl, limit) {
  const response = await fetchImpl(url, {
    redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "User-Agent": "Blocktalk/0.1 (Minecraft mod installation)", Accept: "application/json" },
  });
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel();
    throw new Error("Modrinth metadata is unavailable.");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new Error("Modrinth metadata is too large.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Modrinth returned invalid metadata.");
  }
}

async function searchModrinth(query, loader, gameVersion, fetchImpl = fetch) {
  if (typeof query !== "string" || query.length > 80 || /[\u0000-\u001f\u007f]/.test(query)
    || !loaders.has(loader) || !versions.has(gameVersion)) {
    throw new Error("Choose a supported loader and Minecraft version and enter a mod search of at most 80 characters.");
  }
  const url = new URL("https://api.modrinth.com/v2/search");
  url.searchParams.set("query", query.trim());
  url.searchParams.set("facets", JSON.stringify([["project_type:mod"], [`versions:${gameVersion}`], [`categories:${loader}`]]));
  url.searchParams.set("limit", "12");
  const result = await boundedResponse(url.href, fetchImpl, maxMetadata);
  if (!Array.isArray(result?.hits)) throw new Error("Modrinth returned invalid search results.");
  return result.hits.slice(0, 12).flatMap((hit) => {
    if (!hit || hit.project_type !== "mod" || !projectPattern.test(hit.project_id || "")
      || typeof hit.title !== "string" || !hit.title.trim()
      || !Array.isArray(hit.categories) || !hit.categories.includes(loader)
      || !Array.isArray(hit.versions) || !hit.versions.includes(gameVersion)) return [];
    return [{
      projectId: hit.project_id,
      slug: typeof hit.slug === "string" ? hit.slug.slice(0, 80) : "",
      title: hit.title.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 80),
      description: typeof hit.description === "string" ? hit.description.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 400) : "",
      loaders: [loader], gameVersions: [gameVersion],
      url: `https://modrinth.com/mod/${hit.project_id}`,
      downloads: typeof hit.downloads === "number" && Number.isFinite(hit.downloads) ? Math.max(0, hit.downloads) : 0,
    }];
  });
}

async function resolveMod(projectId, loader, gameVersion, fetchImpl) {
  if (!projectPattern.test(projectId) || !loaders.has(loader) || !versions.has(gameVersion)) {
    throw new Error("Choose a supported Modrinth mod, loader, and Minecraft version.");
  }
  const project = await boundedResponse(`https://api.modrinth.com/v2/project/${projectId}`, fetchImpl, maxMetadata);
  if (project?.id !== projectId || project.project_type !== "mod" || project.client_side === "unsupported"
    || typeof project.title !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N} ()'&+_.-]{0,79}$/u.test(project.title)) {
    throw new Error("Modrinth did not identify a supported client mod.");
  }
  const url = new URL(`https://api.modrinth.com/v2/project/${projectId}/version`);
  url.searchParams.set("loaders", JSON.stringify([loader]));
  url.searchParams.set("game_versions", JSON.stringify([gameVersion]));
  const found = await boundedResponse(url.href, fetchImpl, maxMetadata);
  if (!Array.isArray(found)) throw new Error("Modrinth returned invalid version information.");
  const version = found.find((item) => item?.version_type === "release"
    && Array.isArray(item.loaders) && item.loaders.includes(loader)
    && Array.isArray(item.game_versions) && item.game_versions.includes(gameVersion));
  if (!version || version.project_id !== projectId || !projectPattern.test(version.id || "")) {
    throw new Error("No compatible stable release was found for that loader and Minecraft version.");
  }
  if (!Array.isArray(version.dependencies) || version.dependencies.some((dependency) =>
    !dependency || !["optional", "embedded"].includes(dependency.dependency_type))) {
    throw new Error("This mod has required or incompatible dependencies that Blocktalk cannot safely resolve yet.");
  }
  const files = Array.isArray(version.files) ? version.files.filter((file) => file?.primary === true) : [];
  const file = files[0];
  if (files.length !== 1 || !filePattern.test(file?.filename || "")
    || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > maxArtifact
    || typeof file.hashes?.sha512 !== "string" || !/^[a-f0-9]{128}$/i.test(file.hashes.sha512)
    || file.url !== `https://cdn.modrinth.com/data/${projectId}/versions/${version.id}/${encodeURIComponent(file.filename)}`) {
    throw new Error("The mod release does not provide one safe, verifiable primary JAR.");
  }
  if (typeof version.version_number !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+ -]{0,79}$/.test(version.version_number)) {
    throw new Error("The mod release version is invalid.");
  }
  return {
    title: project.title, projectId, versionId: version.id, versionNumber: version.version_number,
    filename: file.filename, size: file.size, sha512: file.hashes.sha512.toLowerCase(), url: file.url,
    loader, gameVersion,
  };
}

async function downloadToFile(plan, file, fetchImpl) {
  const response = await fetchImpl(plan.url, {
    redirect: "error", signal: AbortSignal.timeout(60000),
    headers: { "User-Agent": "Blocktalk/0.1 (Minecraft mod installation)", Accept: "application/java-archive" },
  });
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel();
    throw new Error("The mod download failed.");
  }
  const reader = response.body.getReader();
  const hash = createHash("sha512");
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > plan.size) throw new Error("The mod download exceeded its expected size.");
      hash.update(value);
      await file.writeFile(value);
    }
    if (size !== plan.size || hash.digest("hex") !== plan.sha512) throw new Error("The mod download failed verification.");
    await file.sync();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createModInstaller({ folderStore, approvalFile, confirm, fetchImpl = fetch, platform = process.platform, publish = publishMod }) {
  let busy = false;
  let sessionFolder = null;

  async function savedFolder() {
    try {
      const info = await stat(approvalFile);
      if (!info.isFile() || info.size > 4096) throw new Error();
      const value = JSON.parse(await readFile(approvalFile, "utf8"));
      if (!value || value.version !== 1 || typeof value.folder !== "string") throw new Error();
      return value.folder;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error("Mod installation approval settings could not be read.");
    }
  }

  async function scopeFor(path) {
    if (await savedFolder() === path) return "app";
    return sessionFolder === path ? "session" : "ask";
  }

  async function scope() {
    const folder = await folderStore.load();
    return folder?.available ? scopeFor(folder.path) : "ask";
  }

  async function revoke() {
    if (busy) throw new Error("Wait for the current mod installation to finish before revoking approval.");
    busy = true;
    try {
      sessionFolder = null;
      try {
        await unlink(approvalFile);
      } catch (error) {
        if (error.code !== "ENOENT") throw new Error("Mod installation approval could not be revoked.");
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
      throw new Error("Mod installation approval could not be saved.");
    }
  }

  async function install(projectId, loader, gameVersion) {
    if (platform !== "linux") throw new Error("Mod installation is available on Linux desktop only.");
    if (typeof projectId !== "string" || typeof loader !== "string" || typeof gameVersion !== "string"
      || !projectPattern.test(projectId) || !loaders.has(loader) || !versions.has(gameVersion)) {
      throw new Error("Choose a supported Modrinth mod, loader, and Minecraft version.");
    }
    if (busy) throw new Error("A mod installation is already in progress.");
    busy = true;
    let root;
    let mods;
    let staged;
    let stageName;
    try {
      const folder = await folderStore.load();
      if (!folder?.available) throw new Error("Select an available Minecraft instance folder in Settings.");
      root = await open(folder.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const rootPath = `/proc/self/fd/${root.fd}`;
      if (await realpath(rootPath) !== folder.path) throw new Error("The selected Minecraft folder changed.");
      const plan = await resolveMod(projectId, loader, gameVersion, fetchImpl);
      let approval = await scopeFor(folder.path);
      if (approval === "ask") approval = await confirm({ ...plan, folder: folder.path });
      if (approval === "cancel") return { status: "cancelled" };
      if (!["once", "session", "app"].includes(approval)) throw new Error("Invalid mod installation approval.");
      if (approval === "app" && await savedFolder() !== folder.path) await saveApproval(folder.path);
      if (approval === "session") sessionFolder = folder.path;
      const currentFolder = await folderStore.load();
      if (!currentFolder?.available || currentFolder.path !== folder.path || await realpath(rootPath) !== folder.path) {
        throw new Error("The selected Minecraft folder changed; nothing was installed.");
      }
      try {
        await mkdir(`${rootPath}/mods`, { mode: 0o755 });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      mods = await open(`${rootPath}/mods`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const modsPath = `/proc/self/fd/${mods.fd}`;
      const candidate = `.blocktalk-${randomBytes(16).toString("hex")}.part`;
      staged = await open(`${modsPath}/${candidate}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      stageName = candidate;
      await downloadToFile(plan, staged, fetchImpl);
      const current = await folderStore.load();
      const [opened, live] = await Promise.all([mods.stat(), lstat(`${rootPath}/mods`)]);
      if (!current?.available || current.path !== folder.path || await realpath(rootPath) !== folder.path
        || !live.isDirectory() || opened.dev !== live.dev || opened.ino !== live.ino) {
        throw new Error("The selected Minecraft folder changed; nothing was installed.");
      }
      await publish(mods.fd, staged.fd, plan.filename);
      return { status: "installed", name: plan.filename };
    } catch (error) {
      if (error.code) throw new Error("The Minecraft folder or mod installation is unavailable.");
      throw error;
    } finally {
      let cleanupFailed = false;
      try {
        if (staged) await staged.close().catch(() => { cleanupFailed = true; });
        if (mods && stageName) await unlink(`/proc/self/fd/${mods.fd}/${stageName}`).catch((error) => {
          if (error.code !== "ENOENT") cleanupFailed = true;
        });
        if (mods) await mods.close().catch(() => { cleanupFailed = true; });
        if (root) await root.close().catch(() => { cleanupFailed = true; });
      } finally {
        busy = false;
      }
      if (cleanupFailed) throw new Error("A temporary mod download or file handle could not be cleaned up; check the selected folder.");
    }
  }

  return { install, scope, revoke };
}

module.exports = { createModInstaller, publishMod, resolveMod, searchModrinth };
