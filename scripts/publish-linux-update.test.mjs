import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import updater from "../electron/linux-updater.cjs";
import {
  blobStore, compareVersions, keysFromEnv, publish, readManifest, releaseFromRun, signedEnvelope, validateBackendOrigin,
} from "./publish-linux-update.mjs";

const keys = generateKeyPairSync("ed25519");
const payload = (version, attempt = "1") => ({
  version, channel: "stable", platform: "linux", artifact: `Blocktalk-${version}-attempt-${attempt}.AppImage`,
  size: 12, sha256: "a".repeat(64), minimumVersion: "0.1.0",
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

test("prepare and publish fail before upload when either signing key is absent", () => {
  const script = fileURLToPath(new URL("./publish-linux-update.mjs", import.meta.url));
  const privateKey = keys.privateKey.export({ format: "pem", type: "pkcs8" });
  const publicKey = keys.publicKey.export({ format: "pem", type: "spki" });
  for (const command of ["prepare", "publish"]) {
    for (const env of [
      { BLOCKTALK_UPDATE_PUBLIC_KEY: publicKey },
      { BLOCKTALK_UPDATE_PRIVATE_KEY: privateKey },
    ]) {
      const result = spawnSync(process.execPath, [script, command], { encoding: "utf8", env });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Both Ed25519 signing keys are required/);
    }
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
      UPDATE_MINIMUM_VERSION: "0.1.0",
    };
    writeFileSync(output, "");
    const prepare = spawnSync(process.execPath, [script, "prepare"], { cwd: dir, env, encoding: "utf8" });
    assert.equal(prepare.status, 0, prepare.stderr);
    const result = readFileSync(output, "utf8");
    assert.equal(result, "version=1.10.0\nartifact=Blocktalk-1.10.0-attempt-3.AppImage\n");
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uploads the artifact before publishing the initial manifest", async () => {
  const events = [];
  const store = {
    async getManifest() { events.push("get"); return null; },
    async putArtifact(path) { events.push(path); },
    async putManifest(bytes, etag) {
      events.push("manifest");
      assert.equal(etag, undefined);
      assert.deepEqual(readManifest(bytes, keys.publicKey), payload("1.0.0"));
      return true;
    },
  };
  assert.equal(await publish({ store, payload: payload("1.0.0"), ...keys }), "published");
  assert.deepEqual(events, ["get", "stable/linux/artifacts/Blocktalk-1.0.0-attempt-1.AppImage", "manifest"]);
});

test("a retry after artifact upload uses a new immutable blob at the same version", async () => {
  const blobs = new Set();
  let manifest = null;
  let failWrite = true;
  const store = {
    async getManifest() { return manifest; },
    async putArtifact(path) {
      assert.equal(blobs.has(path), false, "must never overwrite an artifact");
      blobs.add(path);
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
  assert.equal(blobs.size, 2);
  assert.deepEqual(readManifest(manifest.bytes, keys.publicKey), payload("1.2.0", "2"));
  assert.equal(await publish({ store, payload: payload("1.2.0", "3"), ...keys }), "stale");
  assert.equal(blobs.size, 2, "a published version must not be replaced by a retry");
});

test("concurrent attempts cannot replace a manifest at the same version", async () => {
  let reads = 0;
  let writes = 0;
  const store = {
    async getManifest() {
      return ++reads === 1 ? null : { bytes: signedEnvelope(payload("1.2.0", "1"), keys.privateKey), etag: '"winner"' };
    },
    async putArtifact() {},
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
    async putManifest() { writes++; return false; },
  };
  assert.equal(await publish({ store, payload: payload("1.8.0", "2"), ...keys }), "stale");
  assert.deepEqual({ reads, artifacts, writes }, { reads: 2, artifacts: 1, writes: 1 });
});

test("a newer version can advance only from a verified older manifest", async () => {
  const previous = signedEnvelope(payload("1.8.0"), keys.privateKey);
  let writes = 0;
  const store = {
    async getManifest() { return { bytes: previous, etag: '"old"' }; },
    async putArtifact() {},
    async putManifest(bytes, etag) { writes++; assert.equal(etag, '"old"'); return true; },
  };
  assert.equal(await publish({ store, payload: payload("1.9.0"), ...keys }), "published");
  assert.equal(await publish({ store, payload: payload("1.7.99"), ...keys }), "stale");
  assert.equal(writes, 1);
  const wrongKey = generateKeyPairSync("ed25519");
  await assert.rejects(publish({ store, payload: payload("1.9.0"), ...wrongKey }), /signature/);
});

test("branch advancing during upload prevents the manifest write", async () => {
  let checks = 0;
  const store = {
    async getManifest() { return null; },
    async putArtifact() {},
    async putManifest() { assert.fail("must not publish"); },
  };
  assert.equal(await publish({ store, payload: payload("1.8.0"), ...keys, isCurrent: async () => ++checks === 1 }), "stale");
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
    await assert.rejects(store.putArtifact("stable/linux/artifacts/conflict.AppImage", fileURLToPath(import.meta.url), 1), /HTTP 412/);
    for (const request of requests) assert.equal(request.options.headers["x-ms-version"], "2026-10-06");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
