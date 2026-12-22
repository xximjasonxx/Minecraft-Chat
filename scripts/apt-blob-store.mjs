import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { digest } from "./apt-repository.mjs";

const root = "apt/";
const indexPath = `${root}dists/stable/main/binary-amd64/Packages`;
const releasePath = `${root}dists/stable/InRelease`;

export function aptBlobStore(account, token, fetchImpl = fetch) {
  if (!/^[a-z0-9]{3,24}$/.test(account || "") || typeof token !== "string" || !token) {
    throw new Error("Invalid APT storage account or authorization.");
  }
  const request = (path, options = {}) => fetchImpl(
    `https://${account}.blob.core.windows.net/$web/${path.split("/").map(encodeURIComponent).join("/")}`,
    {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(30 * 60 * 1000),
      headers: {
        authorization: `Bearer ${token}`,
        "x-ms-version": "2026-10-06",
        "x-ms-date": new Date().toUTCString(),
        ...options.headers,
      },
    },
  );
  async function immutable(path, body, size, hash) {
    const response = await request(path, {
      method: "PUT",
      headers: {
        "x-ms-blob-type": "BlockBlob",
        "content-type": "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
        "content-length": String(size),
        "if-none-match": "*",
      },
      body,
      ...(Buffer.isBuffer(body) ? {} : { duplex: "half" }),
    });
    if (response.ok) return;
    if (response.status !== 409 && response.status !== 412) {
      throw new Error(`APT immutable upload failed: HTTP ${response.status}.`);
    }
    const existing = await request(path);
    if (!existing.ok || !existing.body) throw new Error(`APT immutable read failed: HTTP ${existing.status}.`);
    const sha = createHash("sha256");
    let length = 0;
    for await (const chunk of existing.body) {
      length += chunk.length;
      if (length > size) throw new Error("APT immutable object conflicts with the release.");
      sha.update(chunk);
    }
    if (length !== size || sha.digest("hex") !== hash) throw new Error("APT immutable object conflicts with the release.");
  }
  async function putMutable(path, bytes, headers = {}) {
    return request(path, {
      method: "PUT",
      headers: {
        "x-ms-blob-type": "BlockBlob",
        "content-type": "application/octet-stream",
        "cache-control": "no-store",
        "content-length": String(bytes.length),
        ...headers,
      },
      body: bytes,
    });
  }
  return {
    async putPublicKey(hash, publicKeyring) {
      if (!Buffer.isBuffer(publicKeyring) || publicKeyring.length > 262144 || hash !== digest(publicKeyring)) {
        throw new Error("Invalid APT public keyring.");
      }
      await immutable(`${root}keys/${hash}.gpg`, publicKeyring, publicKeyring.length, hash);
    },
    async getRelease() {
      const response = await request(releasePath);
      if (response.status === 404 && response.headers.get("x-ms-error-code") === "BlobNotFound") return null;
      if (!response.ok || !response.body) throw new Error(`APT release read failed: HTTP ${response.status}.`);
      const etag = response.headers.get("etag");
      if (!etag) throw new Error("APT release is missing an ETag.");
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) throw new Error("APT release is too large.");
        chunks.push(chunk);
      }
      return { bytes: Buffer.concat(chunks), etag };
    },
    async putArtifact({ filename, path, size, sha256 }) {
      if (typeof filename !== "string" || !/^pool\/main\/b\/blocktalk-desktop\/(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0\/attempt-[1-9]\d*\/blocktalk-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.deb$/.test(filename)
          || typeof path !== "string" || !Number.isSafeInteger(size) || size <= 0
          || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
        throw new Error("Invalid APT artifact.");
      }
      await immutable(root + filename, createReadStream(path), size, sha256);
    },
    async putIndexByHash(hash, index) {
      if (!Buffer.isBuffer(index) || hash !== digest(index)) throw new Error("Invalid APT index hash.");
      await immutable(`${indexPath.slice(0, -"Packages".length)}by-hash/SHA256/${hash}`, index, index.length, hash);
    },
    async verifyIndexByHash(hash, size) {
      if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(size) || size <= 0 || size > 1024 * 1024) {
        throw new Error("Invalid APT index reference.");
      }
      const response = await request(`${indexPath.slice(0, -"Packages".length)}by-hash/SHA256/${hash}`);
      if (!response.ok || !response.body) throw new Error(`APT by-hash index read failed: HTTP ${response.status}.`);
      const sha = createHash("sha256");
      let actual = 0;
      for await (const chunk of response.body) {
        actual += chunk.length;
        if (actual > size) throw new Error("APT by-hash index differs from signed metadata.");
        sha.update(chunk);
      }
      if (actual !== size || sha.digest("hex") !== hash) throw new Error("APT by-hash index differs from signed metadata.");
    },
    async putIndex(index) {
      const response = await putMutable(indexPath, index);
      if (!response.ok) throw new Error(`APT index upload failed: HTTP ${response.status}.`);
    },
    async putRelease(bytes, etag) {
      const response = await putMutable(releasePath, bytes, etag ? { "if-match": etag } : { "if-none-match": "*" });
      if (response.status === 409 || response.status === 412) return false;
      if (!response.ok) throw new Error(`APT release promotion failed: HTTP ${response.status}.`);
      return true;
    },
  };
}
