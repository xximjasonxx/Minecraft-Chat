const { createHash, createPublicKey, randomBytes, verify } = require("node:crypto");
const { lstat, open, readFile, rename, unlink } = require("node:fs/promises");
const { basename, dirname, isAbsolute, join } = require("node:path");

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseVersion(value) {
  const match = typeof value === "string" && value.length <= 128 && SEMVER.exec(value);
  if (!match) throw new Error("Invalid update version.");
  return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split(".") };
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] > right.core[i] ? 1 : -1;
  }
  if (!left.pre || !right.pre) return left.pre ? -1 : right.pre ? 1 : 0;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i], y = right.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return BigInt(x) > BigInt(y) ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function decodeBase64(value) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Invalid update envelope.");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("Invalid update envelope.");
  return bytes;
}

function verifyManifest(envelopeBytes, publicKey, currentVersion) {
  let envelope, payload;
  try {
    envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(envelopeBytes));
    const bytes = decodeBase64(envelope.payload);
    const signature = decodeBase64(envelope.signature);
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== "ed25519" || signature.length !== 64 || !verify(null, bytes, key, signature)) throw new Error();
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Update manifest signature or encoding is invalid.");
  }
  if (!payload || payload.channel !== "stable" || payload.platform !== "linux"
    || typeof payload.artifact !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.AppImage$/.test(payload.artifact)
    || payload.artifact.includes("..")
    || !Number.isSafeInteger(payload.size) || payload.size <= 0 || payload.size > MAX_ARTIFACT_BYTES
    || typeof payload.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(payload.sha256)) {
    throw new Error("Invalid update manifest metadata.");
  }
  parseVersion(currentVersion);
  parseVersion(payload.version);
  parseVersion(payload.minimumVersion);
  if (compareVersions(payload.version, currentVersion) <= 0) return null;
  if (compareVersions(currentVersion, payload.minimumVersion) < 0) {
    throw new Error("This version is too old for the available update.");
  }
  return payload;
}

async function readManifest(response) {
  if (!response.body) throw new Error("Update manifest is empty.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_MANIFEST_BYTES) throw new Error("Update manifest is too large.");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function installArtifact(response, manifest, appImage, fs = { lstat, open, rename, unlink }) {
  if (!isAbsolute(appImage)) throw new Error("Invalid AppImage path.");
  const original = await fs.lstat(appImage);
  if (!original.isFile() || !(original.mode & 0o111)) throw new Error("The current AppImage is not an executable regular file.");
  const temporary = join(dirname(appImage), `.${basename(appImage)}.${randomBytes(16).toString("hex")}.tmp`);
  let file;
  let created = false;
  let reader;
  try {
    file = await fs.open(temporary, "wx", 0o600);
    created = true;
    if (!response.body) throw new Error("Update artifact is empty.");
    reader = response.body.getReader();
    const hash = createHash("sha256");
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > manifest.size) throw new Error("Update artifact size does not match.");
      hash.update(value);
      await file.writeFile(value);
    }
    if (size !== manifest.size || hash.digest("hex") !== manifest.sha256) throw new Error("Update artifact verification failed.");
    await file.chmod(original.mode & 0o777);
    await file.sync();
    await file.close();
    file = null;
    const current = await fs.lstat(appImage);
    if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error("The current AppImage changed during the update.");
    }
    await fs.rename(temporary, appImage);
    created = false;
  } finally {
    if (reader) await reader.cancel().catch(() => {});
    if (file) await file.close().catch(() => {});
    if (created) await fs.unlink(temporary).catch(() => {});
  }
}

function createLinuxUpdater({ cloudStore, publicKeyPath, appImage, version }) {
  return {
    async checkAndInstall(credentials) {
      const key = await readFile(publicKeyPath);
      const envelope = await readManifest(await cloudStore.updateRequest(credentials));
      const manifest = verifyManifest(envelope, key, version);
      if (!manifest) return false;
      const artifact = await cloudStore.updateRequest(credentials, manifest.artifact);
      try {
        await installArtifact(artifact, manifest, appImage);
      } finally {
        if (artifact.body && !artifact.body.locked) await artifact.body.cancel().catch(() => {});
      }
      return true;
    },
  };
}

module.exports = { compareVersions, verifyManifest, readManifest, installArtifact, createLinuxUpdater };
