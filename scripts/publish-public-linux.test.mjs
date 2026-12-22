import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readManifest, signedEnvelope } from "./publish-linux-update.mjs";
import { publicStores, publishPublic, renderPage, stageDeb } from "./publish-public-linux.mjs";

const keys = generateKeyPairSync("ed25519");
test("the signing module does not load website-only code on import", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { createRequire } from "node:module";
    await import("./scripts/publish-public-linux.mjs");
    const require = createRequire(import.meta.url);
    if (require.cache[require.resolve("./scripts/render-public-page.mjs")]) process.exit(1);
  `], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

const envelope = (version, attempt = 1) => signedEnvelope({
  version, channel: "stable", platform: "linux", artifact: `Blocktalk-${version}-attempt-${attempt}.AppImage`,
  size: 12, sha256: "a".repeat(64), minimumVersion: "0.1.0",
}, keys.privateKey);
const debEnvelope = (version, attempt = 1, overrides = {}) => signedEnvelope({
  version, channel: "stable", platform: "linux", artifact: `Blocktalk-${version}-attempt-${attempt}.AppImage`,
  deb: { artifact: `blocktalk-v${version.replace(/\.0$/, "")}.deb`, size: 15, sha256: "b".repeat(64), ...overrides },
}, keys.privateKey);
const pageFor = (bytes) => {
  const release = readManifest(bytes, keys.publicKey);
  const attempt = Number(/attempt-(\d+)\.AppImage$/.exec(release.artifact)[1]);
  return renderPage(bytes, keys.publicKey, debEnvelope(release.version, attempt));
};

function harness(initialPrivate, initialPublic = null) {
  let latest = initialPrivate;
  let index = initialPublic && { bytes: pageFor(initialPublic), etag: '"1"' };
  const events = [];
  const privateStore = {
    async getManifest() { return latest && { bytes: latest, etag: '"private"' }; },
    async downloadArtifact(release) { events.push(`download:${release.version}`); },
    async getDebManifest(release) { return debEnvelope(release.version, Number(/attempt-(\d+)\.AppImage$/.exec(release.artifact)[1])); },
    async downloadDeb(release) { events.push(`download-deb:${release.version}`); },
  };
  const publicStore = {
    async getIndex() { return index; },
    async putArtifact(release) { events.push(`artifact:${release.artifact}`); },
    async putEnvelope(release) { events.push(`manifest:${release.artifact}`); },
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
  const page = renderPage(signed, keys.publicKey, debEnvelope("1.2.0", 3)).toString();
  const artifact = "Blocktalk-1.2.0-attempt-3.AppImage";
  assert.ok(page.startsWith(`<!doctype html>\n<!-- signed-release:${signed.toString("base64")} -->\n`));
  assert.match(page, /Version 1\.2\.0/);
  assert.match(page, /Download for Ubuntu/);
  assert.ok(page.includes(`href="/releases/${artifact}"`));
  assert.ok(page.includes(`href="/releases/${artifact}.manifest.json"`));
  assert.ok(page.includes(`href="/releases/blocktalk-v1.2.deb"`));
  assert.ok(page.includes("href=\"/releases/blocktalk-v1.2.deb.manifest.json\""));
  assert.ok(page.includes("sha256sum blocktalk-v1.2.deb"));
  assert.ok(page.includes(`jq -r .payload ${artifact}.manifest.json`));
  assert.ok(page.includes(`jq -r .signature ${artifact}.manifest.json`));
  assert.ok(page.includes("jq '{version, artifact, size, sha256}' payload.json"));
  assert.ok(page.includes(`wc -c &lt; ${artifact}`));
  assert.ok(page.includes(`sha256sum ${artifact}`));
  assert.match(page, /hash obtained from the maintainer through a separate trusted channel/);
  assert.match(page, /openssl pkeyutl -verify/);
  assert.ok(page.includes("After verifying the Ubuntu package, install it using your software installer or <code>sudo apt install ./blocktalk-v1.2.deb</code>."));
  assert.ok(page.includes(`After verifying the AppImage, run <code>chmod +x ${artifact}</code> to make it executable, then open it.`));
  assert.ok(page.includes("a".repeat(64)));
  assert.ok(page.includes(createHash("sha256").update(keys.publicKey.export({ type: "spki", format: "der" })).digest("hex")));
  assert.match(page, /15 bytes/);
  assert.match(page, /independent proof of authenticity/);
  assert.match(page, /separate trusted channel/);
});

test("publishes the authenticated artifact before the page and handles an empty feed", async () => {
  const h = harness(null);
  await assert.rejects(h.publish(), /missing/);
  assert.deepEqual(h.events, []);
  h.setPrivate(envelope("1.2.0"));
  assert.equal(await h.publish(), "published");
  assert.deepEqual(h.events, ["download:1.2.0", "download-deb:1.2.0",
    "manifest:Blocktalk-1.2.0-attempt-1.AppImage", "manifest:blocktalk-v1.2.deb",
    "artifact:Blocktalk-1.2.0-attempt-1.AppImage", "artifact:blocktalk-v1.2.deb", "index"]);
  assert.match(h.getIndex().bytes.toString(), /Linux x86-64/);
  assert.match(h.getIndex().bytes.toString(), /independent proof of authenticity/);
});

test("retries verify or repair the published artifact without replacing the page", async () => {
  const current = envelope("1.2.0");
  const h = harness(current, current);
  assert.equal(await h.publish(), "current");
  assert.deepEqual(h.events, ["download:1.2.0", "download-deb:1.2.0",
    "manifest:Blocktalk-1.2.0-attempt-1.AppImage", "manifest:blocktalk-v1.2.deb",
    "artifact:Blocktalk-1.2.0-attempt-1.AppImage", "artifact:blocktalk-v1.2.deb"]);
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
  assert.equal(h.events.filter((event) => event === "download-deb:1.2.0").length, 1);
  assert.equal(h.events.at(-1), "index");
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
      concurrent = { bytes: pageFor(envelope("1.2.0")), etag: '"newer"' };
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

test("staging signs a release-bound package and uploads it before its immutable descriptor", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-stage-test-"));
  const bytes = Buffer.from("deb");
  const file = join(directory, "package.deb");
  const writes = [];
  const store = { async putArtifact(path, source, size, hash) {
    const data = await readFile(source);
    assert.equal(data.length, size);
    assert.equal(createHash("sha256").update(data).digest("hex"), hash);
    writes.push({ path, data });
  } };
  const release = { version: "1.2.0", artifact: "Blocktalk-1.2.0-attempt-3.AppImage" };
  const deb = { artifact: "blocktalk-v1.2.deb", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  try {
    await writeFile(file, bytes);
    await stageDeb({ store, release, deb, file, ...keys, directory, isCurrent: async () => true });
    assert.match(writes[0].path, /Blocktalk-1\.2\.0-attempt-3\.AppImage\/blocktalk-v1\.2\.deb$/);
    assert.match(writes[1].path, /\/manifest\.json$/);
    const descriptor = readManifest(writes[1].data, keys.publicKey);
    assert.deepEqual(descriptor.deb, deb);
    assert.equal(descriptor.artifact, release.artifact);
    writes.length = 0;
    await assert.rejects(stageDeb({ store, release, deb, file, ...keys, directory, isCurrent: async () => false }), /no longer matches/);
    assert.deepEqual(writes, []);
    let checks = 0;
    await assert.rejects(stageDeb({ store, release, deb, file, ...keys, directory, isCurrent: async () => ++checks === 1 }), /changed while staging/);
    assert.equal(writes.length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("missing, unsigned, mismatched and malformed package metadata never publishes", async () => {
  for (const bad of [null, Buffer.from('{"payload":"","signature":""}'),
    debEnvelope("1.2.0", 2), debEnvelope("1.2.0", 1, { artifact: "../evil.deb" }),
    debEnvelope("1.2.0", 1, { size: 0 }), debEnvelope("1.2.0", 1, { sha256: "wrong" })]) {
    const h = harness(envelope("1.2.0"));
    h.privateStore.getDebManifest = async () => bad;
    await assert.rejects(h.publish());
    assert.equal(h.getIndex(), null);
    assert.deepEqual(h.events, []);
  }
});

test("package upload or descriptor replacement prevents public page promotion", async () => {
  const h = harness(envelope("1.2.0"));
  const putArtifact = h.publicStore.putArtifact;
  h.publicStore.putArtifact = async (release, file) => {
    if (release.artifact.endsWith(".deb")) throw new Error("deb upload failed");
    await putArtifact(release, file);
  };
  await assert.rejects(h.publish(), /deb upload failed/);
  assert.equal(h.getIndex(), null);
  const h2 = harness(envelope("1.2.0"));
  let reads = 0;
  h2.privateStore.getDebManifest = async () => ++reads === 1 ? debEnvelope("1.2.0") : debEnvelope("1.2.0", 1, { sha256: "c".repeat(64) });
  await assert.rejects(h2.publish(), /manifest changed/);
  assert.equal(h2.getIndex(), null);
});

test("package download uses release-bound private paths and verifies its bytes", async () => {
  const originalFetch = globalThis.fetch;
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-deb-test-"));
  const file = join(directory, "deb");
  const bytes = Buffer.from("deb");
  const release = { artifact: "Blocktalk-1.2.0-attempt-1.AppImage" };
  const deb = { artifact: "blocktalk-v1.2.deb", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  try {
    const paths = [];
    globalThis.fetch = async (url) => { paths.push(url); return new Response(bytes); };
    const { privateStore } = publicStores("account123", "app-versions", "token");
    assert.deepEqual(await privateStore.getDebManifest(release), bytes);
    await privateStore.downloadDeb(release, deb, file);
    assert.deepEqual(await readFile(file), bytes);
    assert.match(paths[0], /stable\/linux\/deb\/Blocktalk-1\.2\.0-attempt-1\.AppImage\/manifest\.json$/);
    assert.match(paths[1], /stable\/linux\/deb\/Blocktalk-1\.2\.0-attempt-1\.AppImage\/blocktalk-v1\.2\.deb$/);
    await assert.rejects(privateStore.downloadDeb(release, { ...deb, sha256: "f".repeat(64) }, file), /integrity/);
    globalThis.fetch = async () => new Response(null, { status: 404 });
    await assert.rejects(privateStore.getDebManifest(release), /HTTP 404/);
    globalThis.fetch = async () => new Response(Buffer.alloc(64 * 1024 + 1));
    await assert.rejects(privateStore.getDebManifest(release), /too large/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(directory, { recursive: true, force: true });
  }
});

test("a legacy AppImage-only page is upgraded only after complete signed package staging", async () => {
  const signed = envelope("1.2.0");
  const h = harness(signed);
  let page = { bytes: Buffer.from(`<!doctype html>\n<!-- signed-release:${signed.toString("base64")} -->\nold page`), etag: '"old"' };
  h.publicStore.getIndex = async () => page;
  h.privateStore.getDebManifest = async () => null;
  await assert.rejects(h.publish(), /missing/);
  assert.match(page.bytes.toString(), /old page/);
  h.privateStore.getDebManifest = async () => debEnvelope("1.2.0");
  h.publicStore.putIndex = async (bytes, etag) => {
    assert.equal(etag, '"old"');
    page = { bytes, etag: '"new"' };
    return true;
  };
  assert.equal(await h.publish(), "published");
  assert.match(page.bytes.toString(), /Download for Ubuntu/);
});

test("documented OpenSSL verification accepts the exact signed package payload and rejects tampering", async (t) => {
  if (spawnSync("openssl", ["version"]).error) return t.skip("OpenSSL unavailable");
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-openssl-test-"));
  const { payload, signature } = JSON.parse(debEnvelope("1.2.0").toString());
  const keyFile = join(directory, "public.pem");
  const payloadFile = join(directory, "payload.json");
  const signatureFile = join(directory, "signature.bin");
  const verify = () => spawnSync("openssl", ["pkeyutl", "-verify", "-pubin", "-inkey", keyFile,
    "-rawin", "-in", payloadFile, "-sigfile", signatureFile]);
  try {
    await writeFile(keyFile, keys.publicKey.export({ type: "spki", format: "pem" }));
    await writeFile(payloadFile, Buffer.from(payload, "base64"));
    await writeFile(signatureFile, Buffer.from(signature, "base64"));
    assert.equal(verify().status, 0);
    await writeFile(payloadFile, Buffer.from("modified"));
    assert.notEqual(verify().status, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
