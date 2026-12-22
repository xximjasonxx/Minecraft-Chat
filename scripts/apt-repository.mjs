import { createHash } from "node:crypto";
import { compareVersions } from "./publish-linux-update.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function debArtifactName(version) {
  compareVersions(version, version);
  if (!version.endsWith(".0")) throw new Error("Ubuntu releases require a zero patch version.");
  return `blocktalk-v${version.slice(0, -2)}.deb`;
}

// Only fields produced by dpkg-deb are accepted; repository fields are added here.
export function packageIndex({ control, version, attempt, filename, size, sha256 }) {
  compareVersions(version, version);
  if (typeof control !== "string" || control.length > 65536 || !control.endsWith("\n")
      || /\r|\0/.test(control) || /\n\n/.test(control)) {
    throw new Error("Invalid Debian control metadata.");
  }
  const fields = new Map();
  for (const line of control.trimEnd().split("\n")) {
    if (/^[ \t]/.test(line)) {
      if (!fields.size) throw new Error("Invalid Debian control continuation.");
      continue;
    }
    const match = /^([A-Za-z0-9][A-Za-z0-9-]*):[ \t]*(.*)$/.exec(line);
    if (!match || fields.has(match[1].toLowerCase())) throw new Error("Invalid or duplicate Debian control field.");
    fields.set(match[1].toLowerCase(), match[2]);
  }
  if (fields.get("package") !== "blocktalk-desktop" || fields.get("version") !== version
      || fields.get("architecture") !== "amd64" || !fields.get("maintainer") || !fields.get("description")
      || ["filename", "size", "sha256", "sha1", "md5sum"].some((name) => fields.has(name))) {
    throw new Error("Debian package identity or control metadata is invalid.");
  }
  if (typeof attempt !== "string" || !/^[1-9]\d*$/.test(attempt) || attempt.length > 32
      || filename !== `pool/main/b/blocktalk-desktop/${version}/attempt-${attempt}/${debArtifactName(version)}`
      || !Number.isSafeInteger(size) || size <= 0 || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid Debian artifact metadata.");
  }
  return Buffer.from(`${control}Filename: ${filename}\nSize: ${size}\nSHA256: ${sha256}\n\n`);
}

export function repositoryRelease({ version, index, now }) {
  compareVersions(version, version);
  if (!Buffer.isBuffer(index) || index.length === 0 || index.length > 1024 * 1024
      || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error("Invalid APT release inputs.");
  }
  const expires = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
  return Buffer.from([
    "Origin: Blocktalk",
    "Label: Blocktalk",
    "Suite: stable",
    "Codename: stable",
    "Architectures: amd64",
    "Components: main",
    "Acquire-By-Hash: yes",
    `Date: ${now.toUTCString()}`,
    `Valid-Until: ${expires.toUTCString()}`,
    `X-Blocktalk-Version: ${version}`,
    "SHA256:",
    ` ${digest(index)} ${index.length} main/binary-amd64/Packages`,
    "",
  ].join("\n"));
}

export function signedReleaseVersion(release) {
  if (typeof release !== "string" || release.length > 1024 * 1024 || /\r|\0/.test(release)) {
    throw new Error("Invalid verified APT release.");
  }
  const versions = [...release.matchAll(/^X-Blocktalk-Version: (.+)$/gm)];
  if (versions.length !== 1) throw new Error("Verified APT release lacks a unique version.");
  compareVersions(versions[0][1], versions[0][1]);
  return versions[0][1];
}

export async function publishRepository({ store, artifact, index, release, version, publicKeyring, verify, sign, isCurrent, allowBootstrap = false }) {
  compareVersions(version, version);
  if (!Buffer.isBuffer(index) || !Buffer.isBuffer(release) || !Buffer.isBuffer(publicKeyring) || !publicKeyring.length
      || signedReleaseVersion(release.toString("utf8")) !== version
      || !release.toString("utf8").includes(` ${digest(index)} ${index.length} main/binary-amd64/Packages\n`)) {
    throw new Error("APT metadata version does not match the release.");
  }
  const signed = await sign(release);
  const verified = await verify(signed);
  if (verified !== release.toString("utf8")) throw new Error("APT release signature did not verify.");

  let uploaded = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    if (!await isCurrent()) return "stale";
    const current = await store.getRelease();
    if (current) {
      const previousVersion = signedReleaseVersion(await verify(current.bytes));
      if (compareVersions(version, previousVersion) <= 0) return "stale";
    } else if (!allowBootstrap) {
      throw new Error("APT release is missing; explicit one-time bootstrap authorization is required.");
    }
    if (!uploaded) {
      await store.putPublicKey(digest(publicKeyring), publicKeyring);
      await store.putArtifact(artifact);
      await store.putIndexByHash(digest(index), index);
      uploaded = true;
    }
    await store.putIndex(index);
    if (!await isCurrent()) return "stale";
    if (await store.putRelease(signed, current?.etag)) return "published";
  }
  throw new Error("APT release changed repeatedly; refusing an unconditional promotion.");
}

export async function refreshRepository({ store, verify, sign, currentVersion, now }) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("Invalid APT refresh time.");
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await store.getRelease();
    if (!current) throw new Error("Cannot refresh a missing APT repository.");
    const plaintext = await verify(current.bytes);
    const version = signedReleaseVersion(plaintext);
    const date = [...plaintext.matchAll(/^Date: (.+)$/gm)];
    const expires = [...plaintext.matchAll(/^Valid-Until: (.+)$/gm)];
    const indexes = [...plaintext.matchAll(/^ ([a-f0-9]{64}) ([1-9]\d*) main\/binary-amd64\/Packages$/gm)];
    if (date.length !== 1 || expires.length !== 1 || indexes.length !== 1
        || !Number.isFinite(Date.parse(date[0][1])) || Date.parse(date[0][1]) > now.getTime()
        || !Number.isFinite(Date.parse(expires[0][1])) || Date.parse(expires[0][1]) <= now.getTime()
        || Date.parse(expires[0][1]) <= Date.parse(date[0][1])
        || Date.parse(expires[0][1]) > Date.parse(date[0][1]) + 14 * 24 * 60 * 60 * 1000) {
      throw new Error("Verified APT metadata is invalid, expired or has a future date.");
    }
    if (await currentVersion() !== version) throw new Error("APT metadata does not match the current private release.");
    const size = Number(indexes[0][2]);
    if (!Number.isSafeInteger(size) || size > 1024 * 1024) throw new Error("Invalid APT index size.");
    await store.verifyIndexByHash(indexes[0][1], size);
    const next = plaintext.replace(/^Date: .+$/m, `Date: ${now.toUTCString()}`)
      .replace(/^Valid-Until: .+$/m, `Valid-Until: ${new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toUTCString()}`);
    const signed = await sign(Buffer.from(next));
    if (await verify(signed) !== next) throw new Error("Refreshed APT release signature did not verify.");
    if (await currentVersion() !== version) throw new Error("Private release changed before APT refresh.");
    if (await store.putRelease(signed, current.etag)) return "refreshed";
  }
  throw new Error("APT release changed repeatedly; refusing an unconditional refresh.");
}

export { digest };
