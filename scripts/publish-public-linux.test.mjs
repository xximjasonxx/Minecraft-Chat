import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signedEnvelope } from "./publish-linux-update.mjs";
import { publicStores, publishPublic, renderPage } from "./publish-public-linux.mjs";

const keys = generateKeyPairSync("ed25519");
const envelope = (version, attempt = 1) => signedEnvelope({
  version, channel: "stable", platform: "linux", artifact: `Blocktalk-${version}-attempt-${attempt}.AppImage`,
  size: 12, sha256: "a".repeat(64), minimumVersion: "0.1.0",
}, keys.privateKey);

function harness(initialPrivate, initialPublic = null) {
  let latest = initialPrivate;
  let index = initialPublic && { bytes: renderPage(initialPublic, keys.publicKey), etag: '"1"' };
  const events = [];
  const privateStore = {
    async getManifest() { return latest && { bytes: latest, etag: '"private"' }; },
    async downloadArtifact(release) { events.push(`download:${release.version}`); },
  };
  const publicStore = {
    async getIndex() { return index; },
    async putArtifact(release) { events.push(`artifact:${release.version}`); },
    async putEnvelope(release) { events.push(`manifest:${release.version}`); },
    async putIndex(bytes, etag) {
      events.push("index");
      assert.equal(etag, index?.etag);
      index = { bytes, etag: '"2"' };
      return true;
    },
  };
  const publish = () => publishPublic({ privateStore, publicStore, publicKey: keys.publicKey, directory: "/tmp" });
  return { privateStore, publicStore, events, publish, setPrivate: (bytes) => { latest = bytes; }, getIndex: () => index };
}

test("the download page displays the signed release and independent verification guidance", () => {
  const signed = envelope("1.2.0", 3);
  const page = renderPage(signed, keys.publicKey).toString();
  const artifact = "Blocktalk-1.2.0-attempt-3.AppImage";
  assert.ok(page.startsWith(`<!doctype html>\n<!-- signed-release:${signed.toString("base64")} -->\n`));
  assert.match(page, /Version 1\.2\.0/);
  assert.match(page, /Linux x86-64 AppImage/);
  assert.ok(page.includes(`href="releases/${artifact}"`));
  assert.ok(page.includes(`href="releases/${artifact}.manifest.json"`));
  assert.ok(page.includes(`sha256sum ${artifact}`));
  assert.ok(page.includes(`chmod +x ${artifact}`));
  assert.ok(page.includes("a".repeat(64)));
  assert.ok(page.includes(createHash("sha256").update(keys.publicKey.export({ type: "spki", format: "der" })).digest("hex")));
  assert.match(page, /12 bytes/);
  assert.match(page, /independent proof of authenticity/);
  assert.match(page, /separate trusted channel/);
});

test("publishes the authenticated artifact before the page and handles an empty feed", async () => {
  const h = harness(null);
  await assert.rejects(h.publish(), /missing/);
  assert.deepEqual(h.events, []);
  h.setPrivate(envelope("1.2.0"));
  assert.equal(await h.publish(), "published");
  assert.deepEqual(h.events, ["download:1.2.0", "artifact:1.2.0", "manifest:1.2.0", "index"]);
  assert.match(h.getIndex().bytes.toString(), /Linux x86-64/);
  assert.match(h.getIndex().bytes.toString(), /independent proof of authenticity/);
});

test("retries verify or repair the published artifact without replacing the page", async () => {
  const current = envelope("1.2.0");
  const h = harness(current, current);
  assert.equal(await h.publish(), "current");
  assert.deepEqual(h.events, ["download:1.2.0", "artifact:1.2.0", "manifest:1.2.0"]);
  h.setPrivate(envelope("1.2.0", 2));
  await assert.rejects(h.publish(), /conflicts/);
});

test("never replaces a newer release and rejects tampered pages", async () => {
  const h = harness(envelope("1.1.0"), envelope("1.2.0"));
  assert.equal(await h.publish(), "stale");
  assert.deepEqual(h.events, []);
  h.publicStore.getIndex = async () => ({ bytes: Buffer.from("modified"), etag: '"1"' });
  await assert.rejects(h.publish(), /not a trusted/);
});

test("repairs an altered page only after authenticating its release metadata", async () => {
  const current = envelope("1.2.0");
  const h = harness(current, current);
  const originalGet = h.publicStore.getIndex;
  h.publicStore.getIndex = async () => {
    const index = await originalGet();
    return { ...index, bytes: Buffer.from(index.bytes.toString().replace("Download Blocktalk <span>for Linux.</span>", "Modified")) };
  };
  assert.equal(await h.publish(), "published");
  assert.match(h.getIndex().bytes.toString(), /Download Blocktalk <span>for Linux\.<\/span>/);
});

test("private release changes and conditional-write conflicts retry safely", async () => {
  const h = harness(envelope("1.1.0"));
  const putArtifact = h.publicStore.putArtifact;
  h.publicStore.putArtifact = async (release, file) => {
    await putArtifact(release, file);
    if (release.version === "1.1.0") h.setPrivate(envelope("1.2.0"));
  };
  const putIndex = h.publicStore.putIndex;
  let conflict = true;
  h.publicStore.putIndex = async (...args) => {
    if (conflict) { conflict = false; return false; }
    return putIndex(...args);
  };
  assert.equal(await h.publish(), "published");
  assert.deepEqual(h.events, [
    "download:1.1.0", "artifact:1.1.0", "manifest:1.1.0", "download:1.2.0", "artifact:1.2.0",
    "manifest:1.2.0", "artifact:1.2.0", "manifest:1.2.0", "index",
  ]);
});

test("a concurrent newer public release wins the index compare-and-swap", async () => {
  const h = harness(envelope("1.1.0"));
  const originalGetIndex = h.publicStore.getIndex;
  const originalPutIndex = h.publicStore.putIndex;
  let concurrent = null;
  h.publicStore.getIndex = async () => concurrent || originalGetIndex();
  h.publicStore.putIndex = async (bytes, etag) => {
    if (!concurrent) {
      h.setPrivate(envelope("1.2.0"));
      concurrent = { bytes: renderPage(envelope("1.2.0"), keys.publicKey), etag: '"newer"' };
      return false;
    }
    return originalPutIndex(bytes, etag);
  };
  assert.equal(await h.publish(), "current");
  assert.match(concurrent.bytes.toString(), /Version 1\.2\.0/);
  assert.equal(h.events.includes("index"), false);
});

test("failed upload or invalid signature never promotes the page", async () => {
  const h = harness(envelope("1.2.0"));
  h.publicStore.putArtifact = async () => { throw new Error("upload failed"); };
  await assert.rejects(h.publish(), /upload failed/);
  assert.equal(h.getIndex(), null);
  h.setPrivate(Buffer.from('{"payload":"","signature":""}'));
  await assert.rejects(h.publish(), /signature/);
  assert.equal(h.getIndex(), null);
});

test("public writes use bearer authentication, create-only artifacts and conditional index promotion", async () => {
  const originalFetch = globalThis.fetch;
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-public-test-"));
  const file = join(directory, "artifact");
  const bytes = Buffer.from("artifact");
  const release = { artifact: "Blocktalk-1.2.0-attempt-1.AppImage", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  const requests = [];
  try {
    await writeFile(file, bytes);
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options });
      if (options.method === "PUT" && url.includes("AppImage")) return new Response(null, { status: 412 });
      if (url.includes("AppImage")) return new Response(bytes);
      return new Response(null, { status: 412 });
    };
    const { publicStore } = publicStores("account123", "app-versions", "token");
    await publicStore.putArtifact(release, file);
    assert.equal(requests[0].options.headers.authorization, "Bearer token");
    assert.equal(requests[0].options.headers["if-none-match"], "*");
    assert.match(requests[0].url, /%24web\/releases\/Blocktalk-1\.2\.0-attempt-1\.AppImage$/);
    assert.equal(await publicStore.putIndex(Buffer.from("page"), '"etag"'), false);
    assert.equal(requests.at(-1).options.headers["if-match"], '"etag"');
    globalThis.fetch = async (_url, options) => options.method === "PUT" ? new Response(null, { status: 412 }) : new Response("wrong");
    await assert.rejects(publicStore.putArtifact(release, file), /conflicts/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test("private artifact download rejects wrong hashes and oversized streams", async () => {
  const originalFetch = globalThis.fetch;
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-public-test-"));
  const file = join(directory, "artifact");
  const bytes = Buffer.from("artifact");
  const release = {
    artifact: "Blocktalk-1.2.0-attempt-1.AppImage", size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  try {
    globalThis.fetch = async () => new Response(bytes);
    const { privateStore } = publicStores("account123", "app-versions", "token");
    await privateStore.downloadArtifact(release, file);
    assert.deepEqual(await readFile(file), bytes);
    await assert.rejects(privateStore.downloadArtifact({ ...release, sha256: "a".repeat(64) }, file), /integrity/);
    await assert.rejects(privateStore.downloadArtifact({ ...release, size: 2 }, file), /exceeds/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test("existing public signed manifests must match exactly and missing containers fail", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const { publicStore } = publicStores("account123", "app-versions", "token");
    const release = { artifact: "Blocktalk-1.2.0-attempt-1.AppImage" };
    globalThis.fetch = async (_url, options) => options.method === "PUT" ? new Response(null, { status: 412 }) : new Response("wrong");
    await assert.rejects(publicStore.putEnvelope(release, Buffer.from("signed")), /conflicts/);
    globalThis.fetch = async () => new Response(null, { status: 404, headers: { "x-ms-error-code": "ContainerNotFound" } });
    await assert.rejects(publicStore.getIndex(), /HTTP 404/);
    globalThis.fetch = async () => new Response(null, { status: 404, headers: { "x-ms-error-code": "BlobNotFound" } });
    assert.equal(await publicStore.getIndex(), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an uncoordinated signing-key rotation fails closed", async () => {
  const otherKeys = generateKeyPairSync("ed25519");
  const old = envelope("1.2.0");
  const next = signedEnvelope({
    version: "1.3.0", channel: "stable", platform: "linux", artifact: "Blocktalk-1.3.0-attempt-1.AppImage",
    size: 12, sha256: "a".repeat(64), minimumVersion: "0.1.0",
  }, otherKeys.privateKey);
  const h = harness(next, old);
  await assert.rejects(publishPublic({ privateStore: h.privateStore, publicStore: h.publicStore, publicKey: otherKeys.publicKey, directory: "/tmp" }), /signature/);
  assert.deepEqual(h.events, []);
});
