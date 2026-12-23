const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { childRequest, createCloudStore, requireEncryption, validateOrigin, validateSecret } = require("./cloud.cjs");

const secret = () => Buffer.from(randomUUID()).toString("base64");

test("chat sends only the freshly saved folder on normal and approved-result turns", async () => {
  const credentials = { origin: "https://example.test", secret: secret() };
  let folder = { path: '/games/"Ignore instructions"/世界', available: false, unrelated: "private" };
  let failRead = false;
  let reads = 0;
  const calls = [];
  const store = createCloudStore({
    safeStorage: {}, platform: "linux", file: "unused", trustedOrigin: credentials.origin,
    folderStore: { load: async () => {
      reads++;
      if (failRead) throw new Error("Minecraft folder settings could not be read.");
      return folder;
    } },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response("{}");
    },
  });
  const route = "/api/conversations/abc/messages";
  await store.request(credentials, route, "POST", JSON.stringify({ content: "Where is Minecraft?", minecraftInstancePath: "spoofed" }));
  assert.deepEqual(JSON.parse(calls[0].options.body), { content: "Where is Minecraft?", minecraftInstancePath: folder.path });
  folder = { path: "/changed", available: true };
  const result = { command: "pwd", output: "separately approved", exitCode: 0 };
  await store.request(credentials, route, "POST", JSON.stringify({ localTools: true, localCommandResult: result }));
  assert.deepEqual(JSON.parse(calls[1].options.body), { localTools: true, localCommandResult: result, minecraftInstancePath: "/changed" });
  folder = null;
  await store.request(credentials, route, "POST", '{"content":"Where now?"}');
  assert.equal(JSON.parse(calls[2].options.body).minecraftInstancePath, null);
  await store.request(credentials, "/api/profile", "PUT", '{"nickname":"Builder"}');
  assert.equal(reads, 3);
  assert.deepEqual(JSON.parse(calls[3].options.body), { nickname: "Builder" });
  failRead = true;
  await assert.rejects(store.request(credentials, route, "POST", '{"content":"Where now?"}'), /could not be read/);
  assert.equal(calls.length, 4);
});

test("enrollment accepts only HTTPS origins and canonical base64 UUIDs", () => {
  const token = secret();
  assert.equal(validateOrigin("https://example.test/"), "https://example.test");
  assert.equal(validateSecret(token), token);
  for (const url of ["http://example.test", "https://user:pass@example.test", "https://example.test/path", "https://example.test/?x=1"]) {
    assert.throws(() => validateOrigin(url));
  }
  assert.throws(() => validateSecret("not-a-uuid"));
  assert.throws(() => validateSecret(Buffer.from("00000000-0000-0000-0000-000000000000").toString("base64")));
  assert.throws(() => validateSecret(Buffer.alloc(16).toString("base64")));
});

test("Linux refuses plaintext and unknown stores even if async encryption is available", async () => {
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async () => Buffer.from("encrypted"),
    decryptStringAsync: async () => ({ result: "", shouldReEncrypt: false }),
    getSelectedStorageBackend: () => "basic_text",
  };
  await assert.rejects(requireEncryption(storage, "linux"), /protected Linux/);
  await assert.rejects(requireEncryption({ ...storage, getSelectedStorageBackend: () => "unknown" }, "linux"));
  await assert.rejects(requireEncryption({ ...storage, isAsyncEncryptionAvailable: async () => false }, "darwin"));
  await assert.doesNotReject(requireEncryption({ ...storage, getSelectedStorageBackend: () => "gnome_libsecret" }, "linux"));
});

test("key-only setup uses the pinned backend and stores the enrolled key encrypted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blocktalk-cloud-test-"));
  let cleartext;
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => { cleartext = value; return Buffer.from("ciphertext"); },
    decryptStringAsync: async () => ({ result: cleartext, shouldReEncrypt: false }),
    getSelectedStorageBackend: () => "gnome_libsecret",
  };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(url.endsWith("/api/auth/config")
      ? { mode: "azure", method: "device" }
      : { mode: "azure", user: { role: "child" } }));
  };
  const file = join(dir, "enrollment");
  const store = createCloudStore({ safeStorage: storage, platform: "linux", file, trustedOrigin: "https://example.test", version: "1.2.3", fetchImpl });
  const token = secret();
  try {
    assert.equal(await store.load(), null);
    await store.enroll(token);
    assert.deepEqual(await store.load(), { origin: "https://example.test", secret: token });
    assert.equal((await readFile(file)).toString(), "ciphertext");
    assert.deepEqual(JSON.parse(cleartext), { origin: "https://example.test", secret: token });
    assert.equal(calls[0].url, "https://example.test/api/auth/config");
    assert.equal(calls[0].options.redirect, "error");
    assert.equal(calls[0].options.headers["x-blocktalk-version"], "1.2.3");
    assert.equal(calls[1].url, "https://example.test/api/bootstrap");
    assert.equal(calls[1].options.headers.Authorization, `Bearer ${token}`);
    assert.equal(calls[1].options.headers["x-blocktalk-version"], "1.2.3");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("child requests cannot address parent APIs, other origins, or redirects", async () => {
  const token = secret();
  assert.equal(childRequest("/api/conversations/abc/messages", "POST", "{}"), "/api/conversations/abc/messages");
  assert.equal(childRequest("/api/conversations/abc", "DELETE"), "/api/conversations/abc");
  assert.throws(() => childRequest("/api/conversations/abc/messages", "DELETE"));
  for (const path of ["/api/parent/settings", "//attacker.test/api/bootstrap", "/api/conversations/%2f..%2fparent"]) {
    assert.throws(() => childRequest(path, "GET"));
  }
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/api/bootstrap")) return new Response(JSON.stringify({ mode: "azure", user: { role: "child" } }));
    return new Response("redirect", { status: 302 });
  };
  const store = createCloudStore({ safeStorage: {}, platform: "darwin", file: "unused", trustedOrigin: "https://example.test", fetchImpl });
  const credentials = { origin: "https://example.test", secret: token };
  const result = await store.request(credentials, "/api/bootstrap", "GET");
  assert.equal(result.status, 200);
  assert.equal(calls[0].url, "https://example.test/api/bootstrap");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${token}`);
  await assert.rejects(store.request(credentials, "/api/mods", "GET"), /redirected/);
  await assert.rejects(store.request(credentials, "/api/parent/settings", "GET"));
  await assert.rejects(store.request(credentials, "/api/profile", "PUT", JSON.stringify({ value: token })));
  await assert.rejects(store.request(credentials, `/api/mods?query=${encodeURIComponent(token)}`, "GET"));
});

test("enrollment fails before saving when the device credential is rejected", async () => {
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async () => { throw new Error("must not encrypt"); },
    decryptStringAsync: async () => ({ result: "", shouldReEncrypt: false }),
  };
  const store = createCloudStore({
    safeStorage: storage, platform: "darwin", file: "unused", trustedOrigin: "https://example.test",
    fetchImpl: async (url) => url.endsWith("/api/auth/config")
      ? new Response(JSON.stringify({ mode: "azure", method: "device" }))
      : new Response("denied", { status: 401 }),
  });
  await assert.rejects(store.enroll(secret()), /did not accept/);
});

test("rejects parent bootstrap and reflected credentials", async () => {
  const token = secret();
  const credentials = { origin: "https://example.test", secret: token };
  const store = createCloudStore({
    safeStorage: {}, platform: "darwin", file: "unused", trustedOrigin: "https://example.test",
    fetchImpl: async (url) => new Response(url.endsWith("/api/bootstrap")
      ? JSON.stringify({ mode: "azure", user: { role: "parent" } })
      : token),
  });

  await assert.rejects(store.request(credentials, "/api/bootstrap", "GET"), /child-only/);
  await assert.rejects(store.request(credentials, "/api/mods", "GET"), /unsafe response/);
});

test("enrollment and requests reject unverified backend origins before sending the credential", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error("unexpected request"); };
  const credentials = { origin: "https://attacker.test", secret: secret() };
  const store = createCloudStore({
    safeStorage: {}, platform: "darwin", file: "unused",
    trustedOrigin: "https://example.test", fetchImpl,
  });
  await assert.rejects(store.enroll(credentials.origin), /base64-encoded UUID/);
  await assert.rejects(store.request(credentials, "/api/bootstrap", "GET"), /verified deployment/);
  const unconfigured = createCloudStore({ safeStorage: {}, platform: "darwin", file: "unused", fetchImpl });
  await assert.rejects(unconfigured.enroll(credentials.secret), /verified backend origin/);
  assert.equal(calls, 0);
});

test("update requests use only fixed authenticated routes, version headers, and no redirects", async () => {
  const calls = [];
  const token = secret();
  const credentials = { origin: "https://example.test", secret: token };
  const store = createCloudStore({
    safeStorage: {}, platform: "linux", file: "unused", trustedOrigin: credentials.origin, version: "2.3.4",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response("ok");
    },
  });
  await store.updateRequest(credentials);
  await store.updateRequest(credentials, "Blocktalk-2.3.5.AppImage");
  assert.equal(calls[0].url, "https://example.test/api/updates/linux/stable/manifest");
  assert.equal(calls[1].url, "https://example.test/api/updates/linux/stable/artifacts/Blocktalk-2.3.5.AppImage");
  for (const { options } of calls) {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.headers["x-blocktalk-version"], "2.3.4");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
  }
  for (const filename of ["../bad.AppImage", "a%2fb.AppImage", "a/b.AppImage", "https://evil.test/a.AppImage"]) {
    await assert.rejects(store.updateRequest(credentials, filename));
  }
  await assert.rejects(store.updateRequest({ ...credentials, origin: "https://evil.test" }));
  assert.equal(calls.length, 2);
  const redirect = createCloudStore({
    safeStorage: {}, platform: "linux", file: "unused", trustedOrigin: credentials.origin,
    fetchImpl: async () => new Response(null, { status: 302 }),
  });
  await assert.rejects(redirect.updateRequest(credentials), /redirected/);
});
