const { createHash } = require("node:crypto");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const release = Object.freeze({
  project: "AANobbMI",
  version: "P6SEPTir",
  loader: "fabric",
  game: "1.21.1",
  filename: "sodium-fabric-0.8.15+mc1.21.1.jar",
  size: 1578370,
  sha512: "76c151defafcee9aedcdfaee142bc9ca426bd2b2cccd15994e10c5a4ed8d7e0c3e2b38466cd3b4810d125908a091576f6e5e9908be016dc62fb6c23843e4f8a0",
});
const checksum = (bytes) => createHash("sha512").update(bytes).digest("hex");

function proposedFixtureWrite(requestBody, response) {
  if (typeof requestBody !== "string" || response.status !== 200 || response.contentType !== "text/event-stream") return false;
  const last = response.body.trimEnd().split(/\r?\n\r?\n/).at(-1);
  if (!last?.startsWith("data: ")) return false;
  try {
    const request = JSON.parse(requestBody);
    if (request?.content !== "Run the Blocktalk Minecraft mod install test.") return false;
    const event = JSON.parse(last.slice(6));
    return event?.type === "done" && event.fixtureWriteProposed === true;
  } catch {
    return false;
  }
}

async function fetchBytes(url, limit, fetchImpl) {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { "User-Agent": "Blocktalk/0.1 (Modrinth fixture verification)" },
  });
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel();
    throw new Error(`The Modrinth fixture download failed (${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error("The Modrinth response exceeded its expected size.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

async function runFixtureWrite(confirm, fetchImpl = fetch, folderStore) {
  const folder = await folderStore?.load();
  if (!folder?.available) {
    throw new Error("Select an available Minecraft folder in Settings before running a local file action.");
  }
  if (!await confirm()) return false;
  const metadata = JSON.parse((await fetchBytes(
    `https://api.modrinth.com/v2/version/${release.version}`, 128 * 1024, fetchImpl,
  )).toString("utf8"));
  const download = `https://cdn.modrinth.com/data/${release.project}/versions/${release.version}/${encodeURIComponent(release.filename)}`;
  const primary = Array.isArray(metadata?.files) ? metadata.files.filter((file) => file?.primary === true) : [];
  if (metadata?.id !== release.version || metadata.project_id !== release.project || metadata.version_type !== "release"
    || !Array.isArray(metadata.loaders) || !metadata.loaders.includes(release.loader)
    || !Array.isArray(metadata.game_versions) || !metadata.game_versions.includes(release.game)
    || !Array.isArray(metadata.dependencies) || metadata.dependencies.length !== 0 || primary.length !== 1
    || primary[0].url !== download || primary[0].filename !== release.filename
    || primary[0].size !== release.size || primary[0].hashes?.sha512 !== release.sha512) {
    throw new Error("Modrinth metadata did not match the pinned Minecraft fixture release.");
  }
  const artifact = await fetchBytes(download, release.size, fetchImpl);
  if (artifact.length !== release.size || checksum(artifact) !== release.sha512) {
    throw new Error("The mod download failed SHA-512 verification.");
  }
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-minecraft-fixture-"));
  try {
    const mods = join(directory, "mods");
    await mkdir(mods, { mode: 0o700 });
    const path = join(mods, release.filename);
    await writeFile(path, artifact, { flag: "wx", mode: 0o600 });
    if (checksum(await readFile(path)) !== release.sha512) {
      throw new Error("The installed fixture mod could not be verified.");
    }
  } finally {
    await rm(directory, { recursive: true });
  }
  return true;
}

module.exports = { proposedFixtureWrite, runFixtureWrite };
