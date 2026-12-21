import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { blobStore, compareVersions, readManifest } from "./publish-linux-update.mjs";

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

export function renderPage(envelope, key) {
  const release = releaseFromEnvelope(envelope, key);
  return Buffer.from(`<!doctype html>
<!-- signed-release:${envelope.toString("base64")} -->
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Download Blocktalk</title></head>
<body><main><h1>Download Blocktalk for Linux</h1>
<p>Version ${release.version} - Linux x86-64 AppImage</p>
<p><a href="releases/${release.artifact}">Download ${release.artifact}</a> (${release.size} bytes)</p>
<p><a href="releases/${release.artifact}.manifest.json">Download the signed release manifest</a>.</p>
<ol><li>Download the AppImage.</li><li>Compare <code>sha256sum ${release.artifact}</code> against a trusted hash obtained through a separate channel.</li><li>Make the file executable using Properties or <code>chmod +x ${release.artifact}</code>, then open it.</li></ol>
<p>SHA-256 reported by this page: <code>${release.sha256}</code></p>
<p>Release signing key SPKI SHA-256 fingerprint: <code>${createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex")}</code></p>
<p>A hash or key fingerprint from this page detects accidental corruption but is not independent proof of authenticity. Obtain the expected hash or signing key from the Blocktalk maintainer through a separate trusted channel before running the file.</p>
</main></body></html>
`, "utf8");
}

export async function publishPublic({ privateStore, publicStore, publicKey, directory }) {
  let downloadedEnvelope;
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await privateStore.getManifest();
    if (!current) throw new Error("Private release manifest is missing.");
    const release = releaseFromEnvelope(current.bytes, publicKey);
    const page = renderPage(current.bytes, publicKey);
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
    const file = join(directory, release.artifact);
    if (!downloadedEnvelope?.equals(current.bytes)) {
      await privateStore.downloadArtifact(release, file);
      downloadedEnvelope = current.bytes;
    }
    await publicStore.putArtifact(release, file);
    await publicStore.putEnvelope(release, current.bytes);
    const refreshed = await privateStore.getManifest();
    if (!refreshed || !refreshed.bytes.equals(current.bytes)) continue;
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
  return {
    privateStore: {
      getManifest: privateStore.getManifest,
      async downloadArtifact(release, file) {
        const response = await request(container, `stable/linux/artifacts/${release.artifact}`);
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
