import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import updater from "../electron/linux-updater.cjs";
import {
  blobStore, compareVersions, hasCurrentDesktopInputs, keysFromEnv, publish, readManifest, releaseFromRun, signedEnvelope, validateBackendOrigin,
} from "./publish-linux-update.mjs";

const keys = generateKeyPairSync("ed25519");
const payload = (version, attempt = "1") => ({
  version, channel: "stable", platform: "linux", artifact: `Blocktalk-${version}-attempt-${attempt}.AppImage`,
  size: 12, sha256: "a".repeat(64), minimumVersion: "0.1.0",
});

test("release eligibility requires unchanged desktop inputs and an ancestor of main", async () => {
  const sha = "a".repeat(40);
  const head = "b".repeat(40);
  const entry = (path, hash) => ({ path, sha: hash, mode: "100644", type: "blob" });
  const built = [entry("src/App.tsx", "old"), entry("infra/main.bicep", "one")];
  const get = ({ status = "ahead", latest = built, truncated = false } = {}) => async (url) => {
    if (url.endsWith("/git/ref/heads/main")) return Response.json({ object: { sha: head } });
    if (url.includes("/compare/")) return Response.json({ status });
    if (url.includes(`/git/trees/${sha}?`)) return Response.json({ tree: built, truncated: false });
    if (url.includes(`/git/trees/${head}?`)) return Response.json({ tree: latest, truncated });
    throw new Error(`Unexpected ${url}`);
  };
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ latest: [entry("src/App.tsx", "old"), entry("infra/main.bicep", "two")] })), true);
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ latest: [entry("src/App.tsx", "reverted")] })), false);
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ latest: [...built, entry("server/.hidden.ts", "new")] })), false);
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ latest: [] })), false);
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ status: "diverged" })), false);
  assert.equal(await hasCurrentDesktopInputs("owner/repo", sha, "token", get({ status: "behind" })), false);
  await assert.rejects(hasCurrentDesktopInputs("owner/repo", sha, "token", get({ truncated: true })), /incomplete/);
  await assert.rejects(hasCurrentDesktopInputs("owner/repo", sha, "token", get({ status: "unknown" })), /invalid comparison/);
  await assert.rejects(hasCurrentDesktopInputs("owner/repo", sha, "token", async () => new Response(null, { status: 404 })), /HTTP 404/);
});

test("envelope signs exactly the decoded payload bytes", () => {
  const envelope = JSON.parse(signedEnvelope(payload("1.0.0"), keys.privateKey));
  const bytes = Buffer.from(envelope.payload, "base64");
  assert.equal(verify(null, bytes, keys.publicKey, Buffer.from(envelope.signature, "base64")), true);
  assert.deepEqual(readManifest(Buffer.from(JSON.stringify(envelope)), keys.publicKey), payload("1.0.0"));
  envelope.signature = sign(null, Buffer.from("other"), keys.privateKey).toString("base64");
  assert.throws(() => readManifest(Buffer.from(JSON.stringify(envelope)), keys.publicKey), /signature/);
});

test("publisher manifest is accepted by the desktop updater", () => {
  const release = payload("1.0.0");
  const publicKey = keys.publicKey.export({ format: "pem", type: "spki" });
  assert.deepEqual(updater.verifyManifest(signedEnvelope(release, keys.privateKey), publicKey, "0.1.0"), release);
  assert.equal(updater.verifyManifest(signedEnvelope(release, keys.privateKey), publicKey, "1.0.0"), null);
});

test("validates Ed25519 key pairs and canonical trusted origins", () => {
  const env = {
    BLOCKTALK_UPDATE_PRIVATE_KEY: keys.privateKey.export({ format: "pem", type: "pkcs8" }),
    BLOCKTALK_UPDATE_PUBLIC_KEY: keys.publicKey.export({ format: "pem", type: "spki" }),
  };
  assert.equal(keysFromEnv(env).publicKey.asymmetricKeyType, "ed25519");
  const other = generateKeyPairSync("ed25519");
  assert.throws(() => keysFromEnv({ ...env, BLOCKTALK_UPDATE_PUBLIC_KEY: other.publicKey.export({ format: "pem", type: "spki" }) }), /do not match/);
  assert.throws(() => keysFromEnv({ ...env, BLOCKTALK_UPDATE_PUBLIC_KEY: env.BLOCKTALK_UPDATE_PRIVATE_KEY }), /SPKI PEM public key/);
  assert.throws(() => keysFromEnv({}), /required/);
  validateBackendOrigin("https://backend.example:8443");
  for (const bad of [undefined, "http://example.com", "https://example.com/", "https://example.com/path", "https://user@example.com", "https://example.com?x=1"]) {
    assert.throws(() => validateBackendOrigin(bad), /canonical HTTPS/);
  }
});

test("prepare needs only the public key; publishing still requires the private key", () => {
  const dir = mkdtempSync(join(tmpdir(), "blocktalk-release-test-"));
  const script = fileURLToPath(new URL("./publish-linux-update.mjs", import.meta.url));
  try {
    const env = {
      BLOCKTALK_UPDATE_PUBLIC_KEY: keys.publicKey.export({ format: "pem", type: "spki" }),
      BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: join(dir, "public.pem"), BLOCKTALK_TRUSTED_BACKEND_ORIGIN: "https://backend.example",
      GITHUB_OUTPUT: join(dir, "output"), GITHUB_RUN_NUMBER: "3", GITHUB_RUN_ATTEMPT: "1", BUILD_RUN_ATTEMPT: "1",
      UPDATE_MINIMUM_VERSION: "0.1.0",
    };
    const prepare = spawnSync(process.execPath, [script, "prepare"], { encoding: "utf8", env });
    assert.equal(prepare.status, 0, prepare.stderr);
    const publish = spawnSync(process.execPath, [script, "publish"], { encoding: "utf8", env });
    assert.equal(publish.status, 1);
    assert.match(publish.stderr, /Both Ed25519 signing keys are required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run numbers advance minor and retries keep the version with distinct artifact names", () => {
  assert.deepEqual(releaseFromRun("1", "1"), { version: "1.0.0", artifact: "Blocktalk-1.0.0-attempt-1.AppImage" });
  assert.equal(releaseFromRun("2", "1").version, "1.1.0");
  assert.deepEqual(releaseFromRun("3", "2"), { version: "1.2.0", artifact: "Blocktalk-1.2.0-attempt-2.AppImage" });
  assert.equal(releaseFromRun("9007199254740992", "9007199254740992").version, "1.9007199254740991.0");
  assert.equal(compareVersions(releaseFromRun("11", "1").version, releaseFromRun("10", "99").version), 1);
  assert.equal(compareVersions(releaseFromRun("10", "2").version, releaseFromRun("10", "1").version), 0);
  assert.notEqual(releaseFromRun("10", "2").artifact, releaseFromRun("10", "1").artifact);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
  for (const bad of [undefined, "", "0", "01", "-1", "+1", "1.0", "1e2", " 1", "1\n", 1, "9".repeat(129)]) {
    assert.throws(() => releaseFromRun(bad, "1"), /canonical/);
    assert.throws(() => releaseFromRun("1", bad), /canonical/);
  }
  assert.throws(() => releaseFromRun("9007199254740993", "1"), /supported semver range/);
  assert.throws(() => compareVersions("1.01.1", "1.1.1"), /canonical/);
  assert.throws(() => compareVersions("1.1.0", undefined), /canonical/);
});

test("prepared build version must match the publisher's run version", () => {
  const dir = mkdtempSync(join(tmpdir(), "blocktalk-release-test-"));
  try {
    const script = fileURLToPath(new URL("./publish-linux-update.mjs", import.meta.url));
    const output = join(dir, "output");
    const env = {
      BLOCKTALK_UPDATE_PRIVATE_KEY: keys.privateKey.export({ format: "pem", type: "pkcs8" }),
      BLOCKTALK_UPDATE_PUBLIC_KEY: keys.publicKey.export({ format: "pem", type: "spki" }),
      BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: join(dir, "public.pem"),
      BLOCKTALK_TRUSTED_BACKEND_ORIGIN: "https://backend.example",
      GITHUB_OUTPUT: output,
      GITHUB_RUN_NUMBER: "11",
      GITHUB_RUN_ATTEMPT: "3",
      BUILD_RUN_ATTEMPT: "3",
      UPDATE_MINIMUM_VERSION: "0.1.0",
    };
    writeFileSync(output, "");
    const prepare = spawnSync(process.execPath, [script, "prepare"], { cwd: dir, env, encoding: "utf8" });
    assert.equal(prepare.status, 0, prepare.stderr);
    const result = readFileSync(output, "utf8");
    assert.equal(result, "version=1.10.0\nartifact=Blocktalk-1.10.0-attempt-3.AppImage\nattempt=3\n");
    const outputs = Object.fromEntries(result.trim().split("\n").map((line) => line.split("=")));
    const version = outputs.version;
    const metadata = readManifest(signedEnvelope(payload(version, "3"), keys.privateKey), keys.publicKey);
    assert.equal(metadata.version, version);
    assert.equal(metadata.artifact, outputs.artifact);
    const missing = spawnSync(process.execPath, [script, "publish"], { cwd: dir, env, encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Build version does not match/);
    const mismatch = spawnSync(process.execPath, [script, "publish"], {
      cwd: dir, env: { ...env, RELEASE_VERSION: "1.10.1" }, encoding: "utf8",
    });
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /Build version does not match/);
    const wrongArtifact = spawnSync(process.execPath, [script, "publish"], {
      cwd: dir, env: { ...env, RELEASE_VERSION: version, ARTIFACT_FILENAME: "Blocktalk-1.10.0-attempt-2.AppImage" }, encoding: "utf8",
    });
    assert.equal(wrongArtifact.status, 1);
    assert.match(wrongArtifact.stderr, /Build artifact does not match/);
    const matching = spawnSync(process.execPath, [script, "publish"], {
      cwd: dir, env: { ...env, RELEASE_VERSION: version, ARTIFACT_FILENAME: outputs.artifact }, encoding: "utf8",
    });
    assert.equal(matching.status, 1);
    assert.match(matching.stderr, /ENOENT.*release/);
    const differentKey = join(dir, "different-public.pem");
    writeFileSync(differentKey, generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }));
    const rotated = spawnSync(process.execPath, [script, "publish"], {
      cwd: dir, env: { ...env, RELEASE_VERSION: version, ARTIFACT_FILENAME: outputs.artifact, BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: differentKey }, encoding: "utf8",
    });
    assert.equal(rotated.status, 1);
    assert.match(rotated.stderr, /Build public key does not match/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a publisher retry can use the prior successful build attempt but not a future attempt", () => {
  const dir = mkdtempSync(join(tmpdir(), "blocktalk-release-test-"));
  try {
    const script = fileURLToPath(new URL("./publish-linux-update.mjs", import.meta.url));
    const publicKey = keys.publicKey.export({ format: "pem", type: "spki" });
    const keyFile = join(dir, "public.pem");
    writeFileSync(keyFile, publicKey);
    const env = {
      BLOCKTALK_UPDATE_PRIVATE_KEY: keys.privateKey.export({ format: "pem", type: "pkcs8" }),
      BLOCKTALK_UPDATE_PUBLIC_KEY: publicKey, BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: keyFile,
      BLOCKTALK_TRUSTED_BACKEND_ORIGIN: "https://backend.example", GITHUB_RUN_NUMBER: "3", GITHUB_RUN_ATTEMPT: "2",
      BUILD_RUN_ATTEMPT: "1", UPDATE_MINIMUM_VERSION: "0.1.0", RELEASE_VERSION: "1.2.0",
      ARTIFACT_FILENAME: "Blocktalk-1.2.0-attempt-1.AppImage",
    };
    const retry = spawnSync(process.execPath, [script, "publish"], { cwd: dir, env, encoding: "utf8" });
    assert.equal(retry.status, 1);
    assert.match(retry.stderr, /ENOENT.*release/);
    const future = spawnSync(process.execPath, [script, "publish"], { cwd: dir, env: { ...env, BUILD_RUN_ATTEMPT: "3" }, encoding: "utf8" });
    assert.equal(future.status, 1);
    assert.match(future.stderr, /Build attempt exceeds/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("uploads the artifact before publishing the initial manifest", async () => {
  const events = [];
  const store = {
    async getManifest() { events.push("get"); return null; },
    async putArtifact(path) { events.push(path); },
    async putHistory(version, artifact, bytes) {
      events.push(`${version}/manifest-${artifact}.json`);
      assert.deepEqual(readManifest(bytes, keys.publicKey), payload("1.0.0"));
    },
    async putManifest(bytes, etag) {
      events.push("manifest");
      assert.equal(etag, undefined);
      assert.deepEqual(readManifest(bytes, keys.publicKey), payload("1.0.0"));
      return true;
    },
  };
  assert.equal(await publish({ store, payload: payload("1.0.0"), ...keys }), "published");
  assert.deepEqual(events, ["get", "stable/linux/1.0.0/artifacts/Blocktalk-1.0.0-attempt-1.AppImage", "stable/linux/artifacts/Blocktalk-1.0.0-attempt-1.AppImage", "1.0.0/manifest-Blocktalk-1.0.0-attempt-1.AppImage.json", "manifest"]);
});

test("a retry after artifact upload uses a new immutable blob at the same version", async () => {
  const blobs = new Set();
  const history = new Map();
  let manifest = null;
  let failWrite = true;
  const store = {
    async getManifest() { return manifest; },
    async putArtifact(path) {
      assert.equal(blobs.has(path), false, "must never overwrite an artifact");
      blobs.add(path);
    },
    async putHistory(version, artifact, bytes) {
      const path = `${version}/manifest-${artifact}.json`;
      assert.equal(history.has(path), false, "must never overwrite a signed manifest");
      history.set(path, bytes);
    },
    async putManifest(bytes, etag) {
      assert.equal(etag, undefined);
      if (failWrite) {
        failWrite = false;
        throw new Error("simulated manifest upload failure");
      }
      manifest = { bytes, etag: '"published"' };
      return true;
    },
  };
  await assert.rejects(publish({ store, payload: payload("1.2.0", "1"), ...keys }), /simulated/);
  assert.equal(manifest, null);
  assert.equal(await publish({ store, payload: payload("1.2.0", "2"), ...keys }), "published");
  assert.equal(blobs.size, 4);
  assert.deepEqual([...history.keys()], [
    "1.2.0/manifest-Blocktalk-1.2.0-attempt-1.AppImage.json",
    "1.2.0/manifest-Blocktalk-1.2.0-attempt-2.AppImage.json",
  ]);
  assert.deepEqual([...history.values()].map((bytes) => readManifest(bytes, keys.publicKey).artifact),
    [payload("1.2.0", "1").artifact, payload("1.2.0", "2").artifact]);
  assert.deepEqual(readManifest(manifest.bytes, keys.publicKey), payload("1.2.0", "2"));
  assert.equal(await publish({ store, payload: payload("1.2.0", "3"), ...keys }), "stale");
  assert.equal(blobs.size, 4, "a published version must not be replaced by a retry");
});

test("failure to upload the compatibility copy prevents a latest manifest", async () => {
  const paths = [];
  const store = {
    async getManifest() { return null; },
    async putArtifact(path) {
      paths.push(path);
      if (path.startsWith("stable/linux/artifacts/")) throw new Error("compatibility upload failed");
    },
    async putHistory() { assert.fail("must not archive an incomplete candidate"); },
    async putManifest() { assert.fail("must not promote an incomplete candidate"); },
  };
  await assert.rejects(publish({ store, payload: payload("1.2.0"), ...keys }), /compatibility upload failed/);
  assert.deepEqual(paths, [
    "stable/linux/1.2.0/artifacts/Blocktalk-1.2.0-attempt-1.AppImage",
    "stable/linux/artifacts/Blocktalk-1.2.0-attempt-1.AppImage",
  ]);
});

test("concurrent attempts cannot replace a manifest at the same version", async () => {
  let reads = 0;
  let writes = 0;
  const store = {
    async getManifest() {
      return ++reads === 1 ? null : { bytes: signedEnvelope(payload("1.2.0", "1"), keys.privateKey), etag: '"winner"' };
    },
    async putArtifact() {},
    async putHistory() {},
    async putManifest() { writes++; return false; },
  };
  assert.equal(await publish({ store, payload: payload("1.2.0", "2"), ...keys }), "stale");
  assert.equal(writes, 1);
  assert.equal(reads, 2);
});

test("missing signing material fails before any storage access", async () => {
  const store = {
    async getManifest() { assert.fail("must not access storage"); },
    async putArtifact() { assert.fail("must not upload"); },
    async putHistory() { assert.fail("must not write history"); },
    async putManifest() { assert.fail("must not publish"); },
  };
  await assert.rejects(publish({ store, payload: payload("1.2.0"), publicKey: keys.publicKey }));
});

test("a concurrent newer release wins after a conditional-write conflict", async () => {
  let reads = 0;
  let artifacts = 0;
  let writes = 0;
  const store = {
    async getManifest() {
      reads++;
      return reads === 1 ? null : { bytes: signedEnvelope(payload("1.9.0"), keys.privateKey), etag: '"new"' };
    },
    async putArtifact() { artifacts++; },
    async putHistory() {},
    async putManifest() { writes++; return false; },
  };
  assert.equal(await publish({ store, payload: payload("1.8.0", "2"), ...keys }), "stale");
  assert.deepEqual({ reads, artifacts, writes }, { reads: 2, artifacts: 2, writes: 1 });
});

test("a newer version can advance only from a verified older manifest", async () => {
  const previous = signedEnvelope(payload("1.8.0"), keys.privateKey);
  let writes = 0;
  const history = [];
  const store = {
    async getManifest() { return { bytes: previous, etag: '"old"' }; },
    async putArtifact() {},
    async putHistory(version, artifact, bytes) { history.push({ version, artifact, bytes }); },
    async putManifest(bytes, etag) { writes++; assert.equal(etag, '"old"'); return true; },
  };
  assert.equal(await publish({ store, payload: payload("1.9.0"), ...keys }), "published");
  assert.equal(await publish({ store, payload: payload("1.7.99"), ...keys }), "stale");
  assert.equal(writes, 1);
  assert.deepEqual(history.map(({ artifact }) => artifact), [payload("1.8.0").artifact, payload("1.9.0").artifact]);
  assert.deepEqual(history.map(({ version }) => version), ["1.8.0", "1.9.0"]);
  assert.deepEqual(history[0].bytes, previous);
  const wrongKey = generateKeyPairSync("ed25519");
  await assert.rejects(publish({ store, payload: payload("1.9.0"), ...wrongKey }), /signature/);
});

test("branch advancing during upload prevents the manifest write", async () => {
  let checks = 0;
  const store = {
    async getManifest() { return null; },
    async putArtifact() {},
    async putHistory() {},
    async putManifest() { assert.fail("must not publish"); },
  };
  assert.equal(await publish({ store, payload: payload("1.8.0"), ...keys, isCurrent: async () => ++checks === 1 }), "stale");
});

test("history failure prevents latest promotion and newer races preserve the old latest", async () => {
  const old = signedEnvelope(payload("1.8.0"), keys.privateKey);
  const candidate = payload("1.9.0");
  let latestWrites = 0;
  const store = {
    async getManifest() { return { bytes: old, etag: '"old"' }; },
    async putArtifact() {},
    async putHistory(_version, artifact) {
      if (artifact === candidate.artifact) throw new Error("history unavailable");
    },
    async putManifest() { latestWrites++; return true; },
  };
  await assert.rejects(publish({ store, payload: candidate, ...keys }), /history unavailable/);
  assert.equal(latestWrites, 0);
});

test("failure to archive the previous 1.1.0 release prevents artifact upload and promotion", async () => {
  const previous = signedEnvelope(payload("1.1.0"), keys.privateKey);
  const events = [];
  const store = {
    async getManifest() { return { bytes: previous, etag: '"1"' }; },
    async putHistory(version, artifact, bytes) {
      assert.equal(version, "1.1.0");
      events.push(artifact);
      assert.deepEqual(bytes, previous);
      throw new Error("previous history conflict");
    },
    async putArtifact() { assert.fail("artifact must not be uploaded"); },
    async putManifest() { assert.fail("latest must not be promoted"); },
  };
  await assert.rejects(publish({ store, payload: payload("1.2.0"), ...keys }), /previous history conflict/);
  assert.deepEqual(events, [payload("1.1.0").artifact]);
});

test("concurrent releases archive 1.1.0 before conditional promotion and keep the newer latest", { timeout: 3000 }, async () => {
  let latest = { bytes: signedEnvelope(payload("1.1.0"), keys.privateKey), etag: '"1"' };
  const history = new Map();
  let releaseOlder;
  const newerPromoted = new Promise((resolve) => { releaseOlder = resolve; });
  let reads = 0;
  let releaseReads;
  const bothRead = new Promise((resolve) => { releaseReads = resolve; });
  const store = {
    async getManifest() {
      const current = latest;
      if (++reads <= 2) {
        if (reads === 2) releaseReads();
        await bothRead;
      }
      return current;
    },
    async putArtifact() {},
    async putHistory(_version, artifact, bytes) {
      if (history.has(artifact)) assert.deepEqual(history.get(artifact), bytes);
      else history.set(artifact, bytes);
    },
    async putManifest(bytes, etag) {
      const version = readManifest(bytes, keys.publicKey).version;
      if (version === "1.2.0") await newerPromoted;
      assert.deepEqual(history.get(payload("1.1.0").artifact), signedEnvelope(payload("1.1.0"), keys.privateKey));
      assert.deepEqual(history.get(payload(version).artifact), bytes);
      if (etag !== latest.etag) return false;
      latest = { bytes, etag: '"2"' };
      if (version === "1.3.0") releaseOlder();
      return true;
    },
  };
  const results = await Promise.all(["1.2.0", "1.3.0"].map((version) => publish({ store, payload: payload(version), ...keys })));
  assert.deepEqual(results, ["stale", "published"]);
  assert.equal(readManifest(latest.bytes, keys.publicKey).version, "1.3.0");
  assert.deepEqual([...history.values()].map((bytes) => readManifest(bytes, keys.publicKey).version).sort(), ["1.1.0", "1.2.0", "1.3.0"]);
});

test("successive releases retain signed history and cannot be rolled back by an older run", async () => {
  let latest = { bytes: signedEnvelope(payload("1.1.0"), keys.privateKey), etag: '"1"' };
  const history = new Map();
  const artifacts = new Set([`stable/linux/artifacts/${payload("1.1.0").artifact}`]);
  const store = {
    async getManifest() { return latest; },
    async putArtifact(path) {
      assert.equal(artifacts.has(path), false);
      artifacts.add(path);
    },
    async putHistory(_version, artifact, bytes) {
      if (history.has(artifact)) assert.deepEqual(history.get(artifact), bytes);
      else history.set(artifact, bytes);
    },
    async putManifest(bytes, etag) {
      assert.equal(etag, latest.etag);
      latest = { bytes, etag: `"${Number(latest.etag.slice(1, -1)) + 1}"` };
      return true;
    },
  };
  assert.equal(await publish({ store, payload: payload("1.2.0"), ...keys }), "published");
  assert.equal(await publish({ store, payload: payload("1.3.0"), ...keys }), "published");
  assert.equal(await publish({ store, payload: payload("1.2.0"), ...keys }), "stale");
  assert.equal(readManifest(latest.bytes, keys.publicKey).version, "1.3.0");
  assert.deepEqual([...history.values()].map((bytes) => readManifest(bytes, keys.publicKey).version), ["1.1.0", "1.2.0", "1.3.0"]);
  assert.equal(artifacts.size, 5);
});

test("history writes are create-only and accept only byte-identical retries", async () => {
  const originalFetch = globalThis.fetch;
  const bytes = signedEnvelope(payload("1.2.0"), keys.privateKey);
  const calls = [];
  let existing = bytes;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return options.method === "PUT"
      ? new Response(null, { status: 412 })
      : new Response(existing);
  };
  try {
    const store = blobStore("examplestorage", "updates", "test-token");
    await store.putHistory("1.2.0", payload("1.2.0").artifact, bytes);
    assert.equal(calls[0].options.headers["if-none-match"], "*");
    assert.match(calls[0].url, /\/stable\/linux\/1\.2\.0\/manifest-Blocktalk-1\.2\.0-attempt-1\.AppImage\.json$/);
    existing = Buffer.from("different");
    await assert.rejects(store.putHistory("1.2.0", payload("1.2.0").artifact, bytes), /conflicts/);
    await assert.rejects(store.putHistory("../unsafe", payload("1.2.0").artifact, bytes), /canonical/);
    await assert.rejects(store.putHistory("1.2.0", "../unsafe.AppImage", bytes), /Invalid history/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("immutable artifact retries accept only a byte-identical existing blob", async () => {
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "blocktalk-artifact-test-"));
  const file = join(dir, "app.AppImage");
  const bytes = Buffer.from("sample AppImage");
  const hash = createHash("sha256").update(bytes).digest("hex");
  let existing = bytes;
  writeFileSync(file, bytes);
  globalThis.fetch = async (_url, options) => {
    if (options.method === "PUT") {
      for await (const _chunk of options.body) { /* Consume the attempted upload. */ }
      return new Response(null, { status: 412 });
    }
    return new Response(existing);
  };
  try {
    const store = blobStore("examplestorage", "updates", "test-token");
    await store.putArtifact("stable/linux/1.2.0/artifacts/app.AppImage", file, bytes.length, hash);
    existing = Buffer.from("different data!");
    await assert.rejects(store.putArtifact("stable/linux/1.2.0/artifacts/app.AppImage", file, bytes.length, hash), /conflicts/);
    existing = Buffer.concat([bytes, bytes]);
    await assert.rejects(store.putArtifact("stable/linux/1.2.0/artifacts/app.AppImage", file, bytes.length, hash), /conflicts/);
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("empty Blob feed safely retries partial uploads before promoting the manifest", async () => {
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "blocktalk-blob-test-"));
  const data = Buffer.from("sample AppImage");
  const file = join(dir, "app.AppImage");
  writeFileSync(file, data);
  const blobs = new Map();
  let generation = 0;
  let failPromotion = true;
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname.replace("/updates/", "");
    const existing = blobs.get(path);
    if (options.method !== "PUT") {
      return existing
        ? new Response(existing.bytes, { headers: { etag: existing.etag } })
        : new Response(null, { status: 404, headers: { "x-ms-error-code": "BlobNotFound" } });
    }
    if (path === "stable/linux/manifest.json" && failPromotion) {
      failPromotion = false;
      return new Response(null, { status: 503 });
    }
    if ((options.headers["if-none-match"] === "*" && existing)
        || (options.headers["if-match"] && options.headers["if-match"] !== existing?.etag)) {
      if (options.body && typeof options.body.pipe === "function") {
        for await (const _chunk of options.body) { /* Drain the rejected upload. */ }
      }
      return new Response(null, { status: 412 });
    }
    let bytes;
    if (options.body && typeof options.body.pipe === "function") {
      const chunks = [];
      for await (const chunk of options.body) chunks.push(chunk);
      bytes = Buffer.concat(chunks);
    } else {
      bytes = Buffer.from(options.body);
    }
    blobs.set(path, { bytes, etag: `"${++generation}"` });
    return new Response(null, { status: 201 });
  };
  try {
    const store = blobStore("examplestorage", "updates", "test-token");
    const release = { ...payload("1.2.0"), size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    await assert.rejects(publish({ store, payload: release, ...keys, artifactPath: file }), /HTTP 503/);
    assert.equal(blobs.has("stable/linux/manifest.json"), false);
    assert.ok(blobs.has(`stable/linux/1.2.0/artifacts/${release.artifact}`));
    assert.ok(blobs.has(`stable/linux/1.2.0/manifest-${release.artifact}.json`));
    assert.equal(await publish({ store, payload: release, ...keys, artifactPath: file }), "published");
    const artifact = release.artifact;
    assert.deepEqual(blobs.get(`stable/linux/1.2.0/artifacts/${artifact}`).bytes, data);
    assert.deepEqual(blobs.get(`stable/linux/artifacts/${artifact}`).bytes, data);
    const saved = blobs.get(`stable/linux/1.2.0/manifest-${artifact}.json`).bytes;
    assert.deepEqual(readManifest(saved, keys.publicKey), release);
    assert.deepEqual(blobs.get("stable/linux/manifest.json").bytes, saved);
    assert.deepEqual(updater.verifyManifest(saved, keys.publicKey.export({ format: "pem", type: "spki" }), "1.1.0"), release);
    assert.equal(await publish({ store, payload: payload("1.1.0"), ...keys, artifactPath: file }), "stale");
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("blob requests use bearer auth and conditional manifest writes", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (options.body && typeof options.body.pipe === "function") {
      for await (const _chunk of options.body) { /* Consume the local test file. */ }
      return new Response(null, { status: url.endsWith("/conflict.AppImage") ? 412 : 201 });
    }
    if (options.method === "PUT") return new Response(null, { status: 412 });
    return new Response("manifest", { status: 200, headers: { etag: '"v1"' } });
  };
  try {
    const store = blobStore("examplestorage", "updates", "test-token");
    const current = await store.getManifest();
    assert.equal(current.etag, '"v1"');
    assert.equal(current.bytes.toString(), "manifest");
    assert.equal(await store.putManifest(Buffer.from("{}"), current.etag), false);
    assert.equal(requests[0].url, "https://examplestorage.blob.core.windows.net/updates/stable/linux/manifest.json");
    assert.equal(requests[0].options.headers.authorization, "Bearer test-token");
    assert.equal(requests[1].options.headers["if-match"], '"v1"');
    assert.equal(requests[1].options.headers["x-ms-blob-type"], "BlockBlob");
    assert.equal(requests[1].options.redirect, "error");
    await store.putManifest(Buffer.from("{}"));
    assert.equal(requests[2].options.headers["if-none-match"], "*");
    await store.putArtifact("stable/linux/artifacts/test.AppImage", fileURLToPath(import.meta.url), 1);
    assert.equal(requests[3].options.headers["if-none-match"], "*");
    await assert.rejects(store.putArtifact("stable/linux/artifacts/conflict.AppImage", fileURLToPath(import.meta.url), 1), /expected size and hash/);
    for (const request of requests) assert.equal(request.options.headers["x-ms-version"], "2026-10-06");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
