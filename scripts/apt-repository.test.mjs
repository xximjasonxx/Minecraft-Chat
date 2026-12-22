import test from "node:test";
import assert from "node:assert/strict";
import { debArtifactName, digest, packageIndex, publishRepository, refreshRepository, repositoryRelease, signedReleaseVersion } from "./apt-repository.mjs";

const control = "Package: blocktalk-desktop\nVersion: 1.3.0\nArchitecture: amd64\nMaintainer: Blocktalk\nDescription: Blocktalk\n A longer description.\n";
const artifact = Buffer.from("test Debian artifact");
const publicKeyring = Buffer.from("public keyring fixture");
const args = {
  control,
  version: "1.3.0",
  attempt: "1",
  filename: "pool/main/b/blocktalk-desktop/1.3.0/attempt-1/blocktalk-v1.3.deb",
  size: artifact.length,
  sha256: digest(artifact),
};

test("APT metadata binds the package identity, artifact hash and immutable index", () => {
  assert.equal(debArtifactName("1.3.0"), "blocktalk-v1.3.deb");
  assert.throws(() => debArtifactName("1.3.1"), /zero patch/);
  const index = packageIndex(args);
  assert.match(index.toString(), new RegExp(`SHA256: ${digest(artifact)}\\n`));
  const release = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  assert.match(release.toString(), new RegExp(`${digest(index)} ${index.length} main/binary-amd64/Packages`));
  assert.match(release.toString(), /Acquire-By-Hash: yes/);
  assert.match(release.toString(), /Valid-Until: Thu, 15 Jan 2026 00:00:00 GMT/);
  assert.equal(signedReleaseVersion(release.toString()), args.version);
});

test("rejects package identity mismatches and injected repository fields", () => {
  for (const bad of [
    { control: control.replace("blocktalk-desktop", "unrelated") },
    { control: control.replace("amd64", "arm64") },
    { control: control + "SHA256: injected\n" },
    { control: control + "Version: 9.0.0\n" },
    { filename: "../other.deb" },
    { sha256: "wrong" },
  ]) {
    assert.throws(() => packageIndex({ ...args, ...bad }));
  }
  assert.throws(() => signedReleaseVersion("X-Blocktalk-Version: 1.3.0\nX-Blocktalk-Version: 1.2.0\n"));
});

test("publishes immutable content before conditional signed metadata promotion", async () => {
  const index = packageIndex(args);
  const release = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  const writes = [];
  const store = {
    getRelease: async () => null,
    putPublicKey: async () => writes.push("key"),
    putArtifact: async () => writes.push("deb"),
    putIndexByHash: async (hash) => writes.push(`by-hash:${hash}`),
    putIndex: async () => writes.push("index"),
    putRelease: async (_signed, etag) => { assert.equal(etag, undefined); writes.push("release"); return true; },
  };
  assert.equal(await publishRepository({
    store, artifact: args, index, release, version: args.version, publicKeyring, allowBootstrap: true,
    sign: async (bytes) => bytes, verify: async (bytes) => bytes.toString(), isCurrent: async () => true,
  }), "published");
  assert.deepEqual(writes, ["key", "deb", `by-hash:${digest(index)}`, "index", "release"]);
});

test("does not roll back or publish after a failed signature check", async () => {
  const index = packageIndex(args);
  const release = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  let writes = 0;
  const store = {
    getRelease: async () => ({ bytes: Buffer.from("X-Blocktalk-Version: 1.4.0\n"), etag: "v1" }),
    putArtifact: async () => { writes++; },
  };
  const options = { store, artifact: args, index, release, version: args.version, publicKeyring,
    sign: async (bytes) => bytes, verify: async (bytes) => bytes.toString(), isCurrent: async () => true };
  assert.equal(await publishRepository(options), "stale");
  assert.equal(writes, 0);
  await assert.rejects(() => publishRepository({ ...options, verify: async () => { throw new Error("bad signature"); } }), /bad signature/);
  assert.equal(writes, 0);
});

test("a missing high-water mark cannot silently reset the repository", async () => {
  const index = packageIndex(args);
  const release = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  let writes = 0;
  const store = { getRelease: async () => null, putPublicKey: async () => { writes++; } };
  await assert.rejects(() => publishRepository({ store, artifact: args, index, release,
    version: args.version, publicKeyring, sign: async (bytes) => bytes, verify: async (bytes) => bytes.toString(),
    isCurrent: async () => true }), /bootstrap/);
  assert.equal(writes, 0);
});

test("refuses promotion when a newer release wins the conditional write race", async () => {
  const index = packageIndex(args);
  const release = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  let reads = 0;
  let promotions = 0;
  const store = {
    getRelease: async () => ++reads === 1 ? null : { bytes: Buffer.from("X-Blocktalk-Version: 1.4.0\n"), etag: "new" },
    putPublicKey: async () => {},
    putArtifact: async () => {},
    putIndexByHash: async () => {},
    putIndex: async () => {},
    putRelease: async () => { promotions++; return false; },
  };
  assert.equal(await publishRepository({
    store, artifact: args, index, release, version: args.version, publicKeyring, allowBootstrap: true,
    sign: async (bytes) => bytes, verify: async (bytes) => bytes.toString(), isCurrent: async () => true,
  }), "stale");
  assert.equal(promotions, 1);
});

test("refreshes only verified, available metadata without changing its version or index", async () => {
  const index = packageIndex(args);
  const old = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  let saved;
  const store = {
    getRelease: async () => ({ bytes: old, etag: '"old"' }),
    verifyIndexByHash: async (hash, size) => { assert.equal(hash, digest(index)); assert.equal(size, index.length); },
    putRelease: async (bytes, etag) => { assert.equal(etag, '"old"'); saved = bytes; return true; },
  };
  assert.equal(await refreshRepository({ store, verify: async (bytes) => bytes.toString(), sign: async (bytes) => bytes,
    currentVersion: async () => args.version,
    now: new Date("2026-01-08T00:00:00Z") }), "refreshed");
  assert.match(saved.toString(), /Valid-Until: Thu, 22 Jan 2026 00:00:00 GMT/);
  assert.equal(signedReleaseVersion(saved.toString()), args.version);
  await assert.rejects(() => refreshRepository({ store, verify: async () => { throw new Error("bad signature"); },
    sign: async (bytes) => bytes, currentVersion: async () => args.version,
    now: new Date("2026-01-08T00:00:00Z") }), /bad signature/);
});

test("never renews expired or replayed metadata", async () => {
  const index = packageIndex(args);
  const old = repositoryRelease({ version: args.version, index, now: new Date("2026-01-01T00:00:00Z") });
  let writes = 0;
  const store = {
    getRelease: async () => ({ bytes: old, etag: '"old"' }),
    verifyIndexByHash: async () => {},
    putRelease: async () => { writes++; return true; },
  };
  const options = { store, verify: async (bytes) => bytes.toString(), sign: async (bytes) => bytes };
  await assert.rejects(() => refreshRepository({ ...options, currentVersion: async () => args.version,
    now: new Date("2026-01-15T00:00:00Z") }), /expired/);
  await assert.rejects(() => refreshRepository({ ...options, currentVersion: async () => "1.4.0",
    now: new Date("2026-01-08T00:00:00Z") }), /current private release/);
  let checks = 0;
  await assert.rejects(() => refreshRepository({ ...options, currentVersion: async () => ++checks === 1 ? args.version : "1.4.0",
    now: new Date("2026-01-08T00:00:00Z") }), /changed before/);
  assert.equal(writes, 0);
});
