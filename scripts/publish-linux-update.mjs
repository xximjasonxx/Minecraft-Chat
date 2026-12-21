import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDesktopReleaseInput } from "./desktop-release-inputs.mjs";

const manifestPath = "stable/linux/manifest.json";
const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const artifactPattern = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,190}\.AppImage$/;

export function releaseFromRun(runNumber, runAttempt) {
  const positiveInteger = (value) => {
    if (typeof value !== "string" || value.length > 128 || !/^[1-9]\d*$/.test(value)) {
      throw new Error("GitHub run number and attempt must be canonical positive integers.");
    }
    const parsed = BigInt(value);
    if (parsed.toString() !== value) {
      throw new Error("GitHub run number and attempt must be canonical positive integers.");
    }
    return parsed;
  };
  const minor = positiveInteger(runNumber) - 1n;
  positiveInteger(runAttempt);
  // npm's semver implementation rejects components above Number.MAX_SAFE_INTEGER.
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("GitHub run number exceeds the supported semver range.");
  }
  const version = `1.${minor}.0`;
  return { version, artifact: `Blocktalk-${version}-attempt-${runAttempt}.AppImage` };
}

export function validateBackendOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Trusted backend origin must be a canonical HTTPS origin.");
  }
  if (url.protocol !== "https:" || url.origin !== value || url.username || url.password) {
    throw new Error("Trusted backend origin must be a canonical HTTPS origin.");
  }
}

export function compareVersions(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length > 128 || right.length > 128 || left.trim() !== left || right.trim() !== right || !semverPattern.test(left) || !semverPattern.test(right)) {
    throw new Error("Versions must be canonical three-component numeric semver.");
  }
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

export function publicKeyFromEnv(env) {
  if (typeof env.BLOCKTALK_UPDATE_PUBLIC_KEY !== "string" || env.BLOCKTALK_UPDATE_PUBLIC_KEY.length > 16384
      || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(env.BLOCKTALK_UPDATE_PUBLIC_KEY)) {
    throw new Error("Update public key must be an SPKI PEM public key.");
  }
  const publicKey = createPublicKey(env.BLOCKTALK_UPDATE_PUBLIC_KEY);
  if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("Update public key must be Ed25519.");
  return publicKey;
}

export function keysFromEnv(env) {
  if (!env.BLOCKTALK_UPDATE_PRIVATE_KEY || !env.BLOCKTALK_UPDATE_PUBLIC_KEY) {
    throw new Error("Both Ed25519 signing keys are required for publishing.");
  }
  const publicKey = publicKeyFromEnv(env);
  const privateKey = createPrivateKey(env.BLOCKTALK_UPDATE_PRIVATE_KEY);
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Update signing keys must be Ed25519.");
  }
  const derived = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const supplied = publicKey.export({ type: "spki", format: "der" });
  if (!derived.equals(supplied)) throw new Error("Update signing keys do not match.");
  return { privateKey, publicKey };
}

export function signedEnvelope(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload), "utf8");
  return Buffer.from(JSON.stringify({
    payload: bytes.toString("base64"),
    signature: sign(null, bytes, privateKey).toString("base64"),
  }), "utf8");
}

function decodeBase64(value) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("Invalid manifest base64.");
  }
  return Buffer.from(value, "base64");
}

export function readManifest(bytes, publicKey) {
  const envelope = JSON.parse(bytes.toString("utf8"));
  const payload = decodeBase64(envelope.payload);
  const signature = decodeBase64(envelope.signature);
  if (!verify(null, payload, publicKey, signature)) throw new Error("Existing manifest signature is invalid.");
  const parsed = JSON.parse(payload.toString("utf8"));
  if (parsed.channel !== "stable" || parsed.platform !== "linux") {
    throw new Error("Existing manifest has an unexpected channel or platform.");
  }
  compareVersions(parsed.version, parsed.version);
  if (typeof parsed.artifact !== "string" || !artifactPattern.test(parsed.artifact)) {
    throw new Error("Existing manifest has an invalid artifact name.");
  }
  return parsed;
}

export async function publish({ store, payload, privateKey, publicKey, artifactPath, isCurrent = async () => true }) {
  compareVersions(payload.version, payload.version);
  if (typeof payload.artifact !== "string" || !artifactPattern.test(payload.artifact)
      || !payload.artifact.startsWith(`Blocktalk-${payload.version}-attempt-`)
      || !/^[1-9]\d*\.AppImage$/.test(payload.artifact.slice(`Blocktalk-${payload.version}-attempt-`.length))) {
    throw new Error("Artifact does not match the release version and attempt.");
  }
  const envelope = signedEnvelope(payload, privateKey);
  let uploaded = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (!await isCurrent()) return "stale";
    const current = await store.getManifest();
    if (current) {
      const previous = readManifest(current.bytes, publicKey);
      if (compareVersions(payload.version, previous.version) <= 0) return "stale";
      await store.putHistory(previous.version, previous.artifact, current.bytes);
    }
    if (!uploaded) {
      await store.putArtifact(`stable/linux/${payload.version}/artifacts/${payload.artifact}`, artifactPath, payload.size, payload.sha256);
      await store.putArtifact(`stable/linux/artifacts/${payload.artifact}`, artifactPath, payload.size, payload.sha256);
      await store.putHistory(payload.version, payload.artifact, envelope);
      uploaded = true;
    }
    if (!await isCurrent()) return "stale";
    if (await store.putManifest(envelope, current?.etag)) return "published";
  }
  throw new Error("Manifest changed repeatedly; refusing to publish without a successful conditional write.");
}

export function blobStore(account, container, token) {
  if (!/^[a-z0-9]{3,24}$/.test(account) || !/^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(container)) {
    throw new Error("Invalid Storage account or container name.");
  }
  const base = `https://${account}.blob.core.windows.net/${container}/`;
  const request = (path, options = {}) => fetch(base + path.split("/").map(encodeURIComponent).join("/"), {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(30 * 60 * 1000),
    headers: {
      authorization: `Bearer ${token}`,
      "x-ms-version": "2026-10-06",
      "x-ms-date": new Date().toUTCString(),
      ...options.headers,
    },
  });
  return {
    async getManifest() {
      const response = await request(manifestPath);
      if (response.status === 404 && response.headers.get("x-ms-error-code") === "BlobNotFound") return null;
      if (!response.ok) throw new Error(`Manifest read failed: HTTP ${response.status}.`);
      const etag = response.headers.get("etag");
      if (!etag) throw new Error("Manifest response lacks an ETag.");
      return { bytes: Buffer.from(await response.arrayBuffer()), etag };
    },
    async putArtifact(path, file, size, expectedHash) {
      const response = await request(path, {
        method: "PUT",
        headers: {
          "x-ms-blob-type": "BlockBlob",
          "content-type": "application/octet-stream",
          "content-length": String(size),
          "if-none-match": "*",
        },
        body: createReadStream(file),
        duplex: "half",
      });
      if (response.ok) return;
      if (response.status !== 412 && response.status !== 409) throw new Error(`Immutable artifact upload failed: HTTP ${response.status}.`);
      if (!Number.isSafeInteger(size) || size <= 0 || !/^[a-f0-9]{64}$/.test(expectedHash || "")) {
        throw new Error("Cannot verify existing artifact without its expected size and hash.");
      }
      const existing = await request(path);
      if (!existing.ok || !existing.body) throw new Error(`Existing artifact read failed: HTTP ${existing.status}.`);
      const hash = createHash("sha256");
      let actualSize = 0;
      for await (const chunk of existing.body) {
        actualSize += chunk.length;
        if (actualSize > size) throw new Error("Immutable artifact conflicts with the build.");
        hash.update(chunk);
      }
      if (actualSize !== size || hash.digest("hex") !== expectedHash) throw new Error("Immutable artifact conflicts with the build.");
    },
    async putHistory(version, artifact, bytes) {
      compareVersions(version, version);
      if (!artifactPattern.test(artifact)) throw new Error("Invalid history artifact name.");
      const path = `stable/linux/${version}/manifest-${artifact}.json`;
      const response = await request(path, {
        method: "PUT",
        headers: {
          "x-ms-blob-type": "BlockBlob",
          "content-type": "application/json",
          "cache-control": "no-store",
          "content-length": String(bytes.length),
          "if-none-match": "*",
        },
        body: bytes,
      });
      if (response.ok) return;
      if (response.status !== 412 && response.status !== 409) {
        throw new Error(`History write failed: HTTP ${response.status}.`);
      }
      const existing = await request(path);
      if (!existing.ok) throw new Error(`History read failed: HTTP ${existing.status}.`);
      const saved = Buffer.from(await existing.arrayBuffer());
      if (!saved.equals(bytes)) throw new Error("Immutable history conflicts with the signed manifest.");
    },
    async putManifest(bytes, etag) {
      const response = await request(manifestPath, {
        method: "PUT",
        headers: {
          "x-ms-blob-type": "BlockBlob",
          "content-type": "application/json",
          "cache-control": "no-store",
          "content-length": String(bytes.length),
          ...(etag ? { "if-match": etag } : { "if-none-match": "*" }),
        },
        body: bytes,
      });
      if (response.status === 412 || response.status === 409) return false;
      if (!response.ok) throw new Error(`Manifest write failed: HTTP ${response.status}.`);
      return true;
    },
  };
}

export async function hasCurrentDesktopInputs(repository, sha, token, fetchImpl = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || "") || !/^[a-f0-9]{40}$/.test(sha || "") || !token) {
    throw new Error("Missing or invalid GitHub run identity.");
  }
  const get = async (path) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/${path}`, {
      redirect: "error", signal: AbortSignal.timeout(30 * 1000),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "blocktalk-linux-publisher" },
    });
    if (!response.ok) throw new Error(`Could not verify main release inputs: HTTP ${response.status}.`);
    return response.json();
  };
  const main = (await get("git/ref/heads/main")).object?.sha;
  if (!/^[a-f0-9]{40}$/.test(main || "")) throw new Error("GitHub returned an invalid main commit.");
  if (main === sha) return true;
  const comparison = await get(`compare/${sha}...${main}`);
  if (!["ahead", "identical", "behind", "diverged"].includes(comparison.status)) {
    throw new Error("GitHub returned an invalid comparison status.");
  }
  if (comparison.status !== "ahead" && comparison.status !== "identical") return false;
  const [builtTree, mainTree] = await Promise.all([get(`git/trees/${sha}?recursive=1`), get(`git/trees/${main}?recursive=1`)]);
  function inputs(tree) {
    if (tree.truncated !== false || !Array.isArray(tree.tree)) throw new Error("GitHub returned an incomplete source tree.");
    const result = new Map();
    for (const entry of tree.tree) {
      if (typeof entry.path !== "string" || !["blob", "tree", "commit"].includes(entry.type)
          || typeof entry.sha !== "string" || typeof entry.mode !== "string") {
        throw new Error("GitHub returned an invalid source tree entry.");
      }
      if (entry.type !== "tree" && isDesktopReleaseInput(entry.path)) result.set(entry.path, `${entry.mode}:${entry.sha}`);
    }
    return result;
  }
  const built = inputs(builtTree);
  const latest = inputs(mainTree);
  return built.size === latest.size && [...built].every(([path, value]) => latest.get(path) === value);
}

async function main() {
  const env = process.env;
  if (process.argv[2] === "check") {
    if (!await hasCurrentDesktopInputs(env.GITHUB_REPOSITORY, env.GITHUB_SHA, env.GITHUB_TOKEN)) {
      throw new Error("Main no longer matches the built desktop inputs.");
    }
    return;
  }
  const publicKey = publicKeyFromEnv(env);
  validateBackendOrigin(env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN);
  if (!env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE) throw new Error("Public key file path is required.");
  if (process.argv[2] === "publish" && !env.BUILD_RUN_ATTEMPT) throw new Error("Successful build attempt is required.");
  releaseFromRun(env.GITHUB_RUN_NUMBER, env.GITHUB_RUN_ATTEMPT);
  const buildAttempt = env.BUILD_RUN_ATTEMPT || env.GITHUB_RUN_ATTEMPT;
  const { version, artifact: expectedArtifact } = releaseFromRun(env.GITHUB_RUN_NUMBER, buildAttempt);
  if (BigInt(buildAttempt) > BigInt(env.GITHUB_RUN_ATTEMPT)) throw new Error("Build attempt exceeds the current run attempt.");
  const minimumVersion = env.UPDATE_MINIMUM_VERSION;
  if (compareVersions(version, minimumVersion) < 0) throw new Error("Minimum version exceeds release version.");
  if (process.argv[2] === "prepare") {
    if (!env.GITHUB_OUTPUT) throw new Error("GitHub step output path is required.");
    await writeFile(env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE, publicKey.export({ type: "spki", format: "pem" }), { mode: 0o600 });
    await appendFile(env.GITHUB_OUTPUT, `version=${version}\nartifact=${expectedArtifact}\nattempt=${buildAttempt}\n`);
    return;
  }
  if (process.argv[2] !== "publish") throw new Error("Expected prepare or publish.");
  const keys = keysFromEnv(env);
  if (env.RELEASE_VERSION !== version) throw new Error("Build version does not match the GitHub run version.");
  if (env.ARTIFACT_FILENAME !== expectedArtifact) throw new Error("Build artifact does not match the GitHub run attempt.");
  const buildKey = createPublicKey(await readFile(env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE));
  if (!buildKey.export({ type: "spki", format: "der" }).equals(keys.publicKey.export({ type: "spki", format: "der" }))) {
    throw new Error("Build public key does not match the signing key.");
  }
  const files = (await readdir("release")).filter((name) => name.endsWith(".AppImage"));
  if (files.length !== 1) throw new Error("Expected exactly one AppImage in release/.");
  const artifact = files[0];
  if (basename(artifact) !== artifact || artifact !== expectedArtifact || artifact.length > 200) {
    throw new Error("AppImage filename must match its immutable release version and attempt.");
  }
  const artifactPath = join("release", artifact);
  const info = await stat(artifactPath);
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > 2 * 1024 ** 3) throw new Error("Invalid AppImage.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(artifactPath)) hash.update(chunk);
  const payload = { version, channel: "stable", platform: "linux", artifact, size: info.size, sha256: hash.digest("hex"), minimumVersion };
  const azureEnv = { ...env };
  delete azureEnv.BLOCKTALK_UPDATE_PRIVATE_KEY;
  delete azureEnv.GITHUB_TOKEN;
  const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/", "--query", "accessToken", "--output", "tsv"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: azureEnv }).trim();
  if (!token) throw new Error("Azure CLI did not return a Storage token.");
  const isCurrent = () => hasCurrentDesktopInputs(env.GITHUB_REPOSITORY, env.GITHUB_SHA, env.GITHUB_TOKEN);
  const result = await publish({ store: blobStore(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token), payload, ...keys, artifactPath, isCurrent });
  if (result === "published") {
    console.log(`Published ${version}.`);
  } else {
    const message = `Skipped release ${version}; main changed its desktop inputs or this version or a newer version is already published.`;
    console.log(`::warning::${message}`);
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${message}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
