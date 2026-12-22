import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { blobStore, compareVersions, hasCurrentDesktopInputs, keysFromEnv, readManifest, releaseFromRun, signedEnvelope } from "./publish-linux-update.mjs";

const require = createRequire(import.meta.url);

function releaseFromEnvelope(bytes, key) {
  if (bytes.length > 64 * 1024) throw new Error("Release manifest is too large.");
  const release = readManifest(bytes, key);
  if (!/^Blocktalk-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-attempt-[1-9]\d*\.AppImage$/.test(release.artifact)
    || !release.artifact.startsWith(`Blocktalk-${release.version}-attempt-`)
    || !Number.isSafeInteger(release.size) || release.size <= 0 || release.size > 2 * 1024 ** 3
    || typeof release.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(release.sha256)) {
    throw new Error("Invalid release metadata.");
  }
  return release;
}

function debFromEnvelope(bytes, key, release) {
  if (!bytes || bytes.length > 64 * 1024) throw new Error("Ubuntu package manifest is missing or too large.");
  const descriptor = readManifest(bytes, key);
  const deb = descriptor.deb;
  const name = `blocktalk-v${release.version.replace(/\.0$/, "")}.deb`;
  if (descriptor.version !== release.version || descriptor.artifact !== release.artifact
      || !release.version.endsWith(".0") || !deb || deb.artifact !== name
      || !Number.isSafeInteger(deb.size) || deb.size <= 0 || deb.size > 2 * 1024 ** 3
      || typeof deb.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(deb.sha256)) {
    throw new Error("Ubuntu package manifest does not match the release.");
  }
  return deb;
}

export async function stageDeb({ store, release, deb, file, privateKey, publicKey, directory, isCurrent }) {
  const bytes = signedEnvelope({ version: release.version, channel: "stable", platform: "linux", artifact: release.artifact, deb }, privateKey);
  debFromEnvelope(bytes, publicKey, release);
  if (!await isCurrent()) throw new Error("Main no longer matches the built desktop inputs.");
  const prefix = `stable/linux/deb/${release.artifact}/`;
  const manifestFile = join(directory, "deb-manifest.json");
  await writeFile(manifestFile, bytes, { mode: 0o600 });
  await store.putArtifact(prefix + deb.artifact, file, deb.size, deb.sha256);
  await store.putArtifact(prefix + "manifest.json", manifestFile, bytes.length, createHash("sha256").update(bytes).digest("hex"));
  if (!await isCurrent()) throw new Error("Main changed while staging the Ubuntu package.");
}

export function renderPage(envelope, key, debEnvelope) {
  const release = releaseFromEnvelope(envelope, key);
  const deb = debFromEnvelope(debEnvelope, key, release);
  // The signing job imports this module but must not execute website-only code.
  return require("./render-public-page.mjs").renderPublicPage(envelope, key, release, deb);
}

export async function publishPublic({ privateStore, publicStore, publicKey, directory }) {
  let downloadedEnvelope;
  let downloadedDebEnvelope;
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await privateStore.getManifest();
    if (!current) throw new Error("Private release manifest is missing.");
    const release = releaseFromEnvelope(current.bytes, publicKey);
    const previous = await publicStore.getIndex();
    let alreadyCurrent = false;
    if (previous) {
      const match = /^<!doctype html>\n<!-- signed-release:([A-Za-z0-9+/]+={0,2}) -->\n/.exec(previous.bytes.toString("utf8"));
      if (!match) throw new Error("Existing public page is not a trusted release page.");
      const previousEnvelope = Buffer.from(match[1], "base64");
      if (previousEnvelope.toString("base64") !== match[1]) throw new Error("Invalid public page metadata.");
      const previousRelease = releaseFromEnvelope(previousEnvelope, publicKey);
      const order = compareVersions(release.version, previousRelease.version);
      if (order < 0) return "stale";
      if (order === 0) {
        if (!current.bytes.equals(previousEnvelope)) throw new Error("Public release conflicts with the private release at the same version.");
        alreadyCurrent = true;
      }
    }
    const debEnvelope = await privateStore.getDebManifest(release);
    const deb = debFromEnvelope(debEnvelope, publicKey, release);
    const page = renderPage(current.bytes, publicKey, debEnvelope);
    const file = join(directory, release.artifact);
    const debFile = join(directory, deb.artifact);
    if (!downloadedEnvelope?.equals(current.bytes)) {
      await privateStore.downloadArtifact(release, file);
      downloadedEnvelope = current.bytes;
    }
    if (!downloadedDebEnvelope?.equals(debEnvelope)) {
      await privateStore.downloadDeb(release, deb, debFile);
      downloadedDebEnvelope = debEnvelope;
    }
    await publicStore.putEnvelope(release, current.bytes);
    await publicStore.putEnvelope(deb, debEnvelope);
    await publicStore.putArtifact(release, file);
    await publicStore.putArtifact(deb, debFile);
    const refreshed = await privateStore.getManifest();
    if (!refreshed || !refreshed.bytes.equals(current.bytes)) continue;
    const refreshedDeb = await privateStore.getDebManifest(release);
    if (!refreshedDeb || !refreshedDeb.equals(debEnvelope)) throw new Error("Ubuntu package manifest changed during publication.");
    if (alreadyCurrent && previous.bytes.equals(page)) return "current";
    if (await publicStore.putIndex(page, previous?.etag)) return "published";
  }
  throw new Error("Release changed repeatedly; public website was not promoted.");
}

export function publicStores(account, container, token) {
  const privateStore = blobStore(account, container, token);
  const base = `https://${account}.blob.core.windows.net/`;
  const request = (containerName, path, options = {}) => fetch(base + [containerName, ...path.split("/")].map(encodeURIComponent).join("/"), {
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
  async function download(path, release, file) {
    const response = await request(container, path);
    if (!response.ok || !response.body) throw new Error(`Private artifact read failed: HTTP ${response.status}.`);
    const hash = createHash("sha256");
    let size = 0;
    const source = Readable.fromWeb(response.body);
    source.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
      if (size > release.size) source.destroy(new Error("Private artifact exceeds its signed size."));
    });
    await pipeline(source, createWriteStream(file, { flags: "w", mode: 0o600 }));
    if (size !== release.size || hash.digest("hex") !== release.sha256) throw new Error("Private artifact integrity verification failed.");
  }
  return {
    privateStore: {
      getManifest: privateStore.getManifest,
      async downloadArtifact(release, file) {
        await download(`stable/linux/artifacts/${release.artifact}`, release, file);
      },
      async getDebManifest(release) {
        const response = await request(container, `stable/linux/deb/${release.artifact}/manifest.json`);
        if (!response.ok || !response.body) throw new Error(`Ubuntu package manifest read failed: HTTP ${response.status}.`);
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 64 * 1024) throw new Error("Ubuntu package manifest is too large.");
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      },
      async downloadDeb(release, deb, file) {
        await download(`stable/linux/deb/${release.artifact}/${deb.artifact}`, deb, file);
      },
    },
    publicStore: {
      async getIndex() {
        const response = await request("$web", "index.html");
        if (response.status === 404 && response.headers.get("x-ms-error-code") === "BlobNotFound") return null;
        if (!response.ok) throw new Error(`Public index read failed: HTTP ${response.status}.`);
        const etag = response.headers.get("etag");
        if (!etag) throw new Error("Public index lacks an ETag.");
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 128 * 1024) throw new Error("Public index is too large.");
        return { bytes, etag };
      },
      async putArtifact(release, file) {
        const { createReadStream } = await import("node:fs");
        const response = await request("$web", `releases/${release.artifact}`, {
          method: "PUT", duplex: "half",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "application/octet-stream",
            "content-length": String((await stat(file)).size), "if-none-match": "*",
          },
          body: createReadStream(file),
        });
        if (response.ok) return;
        if (response.status !== 409 && response.status !== 412) throw new Error(`Public artifact write failed: HTTP ${response.status}.`);
        const existing = await request("$web", `releases/${release.artifact}`);
        if (!existing.ok || !existing.body) throw new Error("Existing public artifact could not be verified.");
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of existing.body) {
          size += chunk.length;
          if (size > release.size) throw new Error("Existing public artifact is too large.");
          hash.update(chunk);
        }
        if (size !== release.size || hash.digest("hex") !== release.sha256) throw new Error("Existing public artifact conflicts with signed metadata.");
      },
      async putEnvelope(release, bytes) {
        const path = `releases/${release.artifact}.manifest.json`;
        const response = await request("$web", path, {
          method: "PUT",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "application/json",
            "content-length": String(bytes.length), "if-none-match": "*",
          },
          body: bytes,
        });
        if (response.ok) return;
        if (response.status !== 409 && response.status !== 412) throw new Error(`Public manifest write failed: HTTP ${response.status}.`);
        const existing = await request("$web", path);
        if (!existing.ok || !Buffer.from(await existing.arrayBuffer()).equals(bytes)) throw new Error("Existing public manifest conflicts with signed metadata.");
      },
      async putIndex(bytes, etag) {
        const response = await request("$web", "index.html", {
          method: "PUT",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store", "content-length": String(bytes.length),
            ...(etag ? { "if-match": etag } : { "if-none-match": "*" }),
          },
          body: bytes,
        });
        if (response.status === 409 || response.status === 412) return false;
        if (!response.ok) throw new Error(`Public index write failed: HTTP ${response.status}.`);
        return true;
      },
    },
  };
}

async function main() {
  const env = process.env;
  if (process.argv[2] === "stage-deb") {
    const keys = keysFromEnv(env);
    if (!env.BUILD_RUN_ATTEMPT) throw new Error("Successful build attempt is required.");
    const release = releaseFromRun(env.GITHUB_RUN_NUMBER, env.BUILD_RUN_ATTEMPT);
    if (BigInt(env.BUILD_RUN_ATTEMPT) > BigInt(env.GITHUB_RUN_ATTEMPT)
        || env.RELEASE_VERSION !== release.version || env.ARTIFACT_FILENAME !== release.artifact) {
      throw new Error("Ubuntu package release does not match the build.");
    }
    const buildKey = createPublicKey(await readFile("release/blocktalk-deb-update-public.pem"));
    if (!buildKey.export({ type: "spki", format: "der" }).equals(keys.publicKey.export({ type: "spki", format: "der" }))) {
      throw new Error("Ubuntu build public key does not match the signing key.");
    }
    const artifact = `blocktalk-v${release.version.replace(/\.0$/, "")}.deb`;
    const files = (await readdir("release")).filter((name) => name.endsWith(".deb"));
    if (files.length !== 1 || files[0] !== artifact) throw new Error("Expected exactly the versioned Ubuntu package.");
    const file = join("release", artifact);
    const info = await stat(file);
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > 2 * 1024 ** 3) throw new Error("Invalid Ubuntu package.");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const cleanEnv = { ...env };
    delete cleanEnv.BLOCKTALK_UPDATE_PRIVATE_KEY;
    delete cleanEnv.GITHUB_TOKEN;
    const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/", "--query", "accessToken", "--output", "tsv"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: cleanEnv }).trim();
    if (!token) throw new Error("Azure CLI did not return a Storage token.");
    const directory = await mkdtemp(join(tmpdir(), "blocktalk-deb-stage-"));
    try {
      await stageDeb({ store: blobStore(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token), release,
        deb: { artifact, size: info.size, sha256: hash.digest("hex") }, file, ...keys, directory,
        isCurrent: () => hasCurrentDesktopInputs(env.GITHUB_REPOSITORY, env.GITHUB_SHA, env.GITHUB_TOKEN) });
      console.log(`Staged signed Ubuntu package ${release.version}.`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    return;
  }
  if (process.argv[2]) throw new Error("Expected stage-deb or no argument.");
  if (!env.BLOCKTALK_UPDATE_PUBLIC_KEY || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(env.BLOCKTALK_UPDATE_PUBLIC_KEY)) {
    throw new Error("Release public key is required.");
  }
  const publicKey = createPublicKey(env.BLOCKTALK_UPDATE_PUBLIC_KEY);
  if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("Invalid release public key.");
  const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/", "--query", "accessToken", "--output", "tsv"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (!token) throw new Error("Azure CLI did not return a Storage token.");
  const stores = publicStores(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token);
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-public-release-"));
  try {
    const result = await publishPublic({ ...stores, publicKey, directory });
    console.log(`Public website: ${result}.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
