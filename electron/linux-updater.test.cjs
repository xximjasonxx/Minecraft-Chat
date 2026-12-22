const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { compareVersions, verifyManifest, readManifest, createLinuxUpdateChecker } = require("./linux-updater.cjs");

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" });
const bytes = Buffer.from("verified appimage");
const metadata = {
  version: "1.1.0", minimumVersion: "1.0.0", channel: "stable", platform: "linux",
  artifact: "Blocktalk-1.1.0.AppImage", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
};
function envelope(data = metadata, privateKey = keys.privateKey) {
  const payload = Buffer.from(JSON.stringify(data));
  return Buffer.from(JSON.stringify({ payload: payload.toString("base64"), signature: sign(null, payload, privateKey).toString("base64") }));
}

test("verifies exact signed bytes, version ordering and metadata", () => {
  assert.deepEqual(verifyManifest(envelope(), publicKey, "1.0.0"), metadata);
  assert.equal(verifyManifest(envelope(), publicKey, "1.1.0"), null);
  assert.equal(compareVersions("1.0.0-rc.2", "1.0.0-rc.10"), -1);
  assert.equal(compareVersions("1.0.0+build", "1.0.0"), 0);
  const other = generateKeyPairSync("ed25519");
  assert.throws(() => verifyManifest(envelope(metadata, other.privateKey), publicKey, "1.0.0"), /signature/);
  const changed = JSON.parse(envelope());
  changed.payload = Buffer.from(JSON.stringify({ ...metadata, version: "9.0.0" })).toString("base64");
  assert.throws(() => verifyManifest(Buffer.from(JSON.stringify(changed)), publicKey, "1.0.0"), /signature/);
  changed.signature = "!!!";
  assert.throws(() => verifyManifest(Buffer.from(JSON.stringify(changed)), publicKey, "1.0.0"));
  const invalidUtf8 = Buffer.from([0xff]);
  assert.throws(() => verifyManifest(Buffer.from(JSON.stringify({
    payload: invalidUtf8.toString("base64"), signature: sign(null, invalidUtf8, keys.privateKey).toString("base64"),
  })), publicKey, "1.0.0"), /encoding/);
  for (const bad of [
    { artifact: "../bad.AppImage" }, { artifact: "foo%2fbar.AppImage" }, { artifact: ".AppImage" },
    { sha256: metadata.sha256.toUpperCase() }, { size: 0 }, { size: 2 ** 31 + 1 },
    { channel: "beta" }, { platform: "darwin" }, { version: "01.2.3" },
    { version: "1.1.0-01" }, { minimumVersion: "1.0" }, { size: 2.5 },
  ]) assert.throws(() => verifyManifest(envelope({ ...metadata, ...bad }), publicKey, "1.0.0"));
  assert.deepEqual(verifyManifest(envelope({ ...metadata, minimumVersion: "1.0.1" }), publicKey, "1.0.0"),
    { ...metadata, minimumVersion: "1.0.1" });
  assert.throws(() => verifyManifest(envelope({ ...metadata, minimumVersion: "1.2.0" }), publicKey, "1.0.0"), /metadata/);
});

test("bounds manifest streams", async () => {
  await assert.rejects(readManifest(new Response(Buffer.alloc(65537))), /too large/);
  assert.deepEqual(await readManifest(new Response("ok")), Buffer.from("ok"));
});

test("checks signed metadata without downloading or changing an artifact", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "blocktalk-update-test-"));
  try {
    const keyPath = join(dir, "key.pem"), appImage = join(dir, "app.AppImage");
    await fs.writeFile(keyPath, publicKey);
    await fs.writeFile(appImage, "old", { mode: 0o755 });
    const calls = [];
    const cloudStore = { updateRequest: async (_credentials, artifact) => {
      calls.push(artifact);
      return new Response(artifact ? bytes : envelope());
    } };
    const updater = createLinuxUpdateChecker({ cloudStore, publicKeyPath: keyPath, version: "1.0.0" });
    assert.deepEqual(await updater.check({}), metadata);
    assert.deepEqual(calls, [undefined]);
    assert.equal(await fs.readFile(appImage, "utf8"), "old");
    calls.length = 0;
    const current = createLinuxUpdateChecker({ cloudStore, publicKeyPath: keyPath, version: "1.1.0" });
    assert.equal(await current.check({}), null);
    assert.deepEqual(calls, [undefined]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
