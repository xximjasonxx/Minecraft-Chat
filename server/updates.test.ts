import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { checkClientVersion } from "./client-version.ts";
import { createAppServer } from "./index.ts";
import { LocalStore } from "./store.ts";
import type { UpdateDependencies } from "./updates.ts";

const keys = ["MIN_SUPPORTED_CLIENT_VERSION", "UPDATE_BLOB_ENDPOINT", "UPDATE_BLOB_CONTAINER"] as const;
const previous = keys.map((key) => process.env[key]);
const manifestPath = "/api/updates/linux/stable/manifest";
const artifactPath = "/api/updates/linux/stable/artifacts/Blocktalk-1.2.3.AppImage";
const historyPath = "/api/updates/linux/stable/history/Blocktalk-1.2.3-attempt-1.AppImage.json";
const envelope = '{ "payload": "eyJ2ZXJzaW9uIjoiMS4yLjMifQ==", "signature": "c2ln" }\n';
let directory: string;
let origin: string;
let server: ReturnType<typeof createAppServer>;
let requests: Array<{ url: URL; init?: RequestInit }>;
let reply: (url: URL, init?: RequestInit) => Promise<Response>;
let tokenResources: string[];

const dependencies: UpdateDependencies = {
  token: async (resource) => {
    tokenResources.push(resource);
    return "test-storage-token";
  },
  fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    requests.push({ url, init });
    return reply(url, init);
  },
};

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "blocktalk-updates-"));
  process.env.UPDATE_BLOB_ENDPOINT = "https://testaccount.blob.core.windows.net";
  process.env.UPDATE_BLOB_CONTAINER = "private-updates";
  process.env.MIN_SUPPORTED_CLIENT_VERSION = "1.2.3";
  requests = [];
  tokenResources = [];
  reply = async () => new Response(envelope);
  server = createAppServer({
    mode: "azure",
    authConfig: { mode: "local-mock" },
    store: new LocalStore(directory),
    updateDependencies: dependencies,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true });
  keys.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key];
    else process.env[key] = previous[index];
  });
});

test("numeric versions compare without precision loss and reject non-stable or malformed versions", () => {
  assert.equal(checkClientVersion(undefined, undefined), "allowed");
  for (const invalid of ["", "1.2", "01.2.3", "1.2.3-beta", "1.2.3+build", " 1.2.3", "1.2.3,1.2.3"]) {
    assert.equal(checkClientVersion("1.2.3", invalid), "update", invalid);
    assert.equal(checkClientVersion(invalid, "1.2.3"), "unavailable", invalid);
  }
  assert.equal(checkClientVersion("1.2.3", "1.2.2"), "update");
  assert.equal(checkClientVersion("1.2.3", "1.2.3"), "allowed");
  assert.equal(checkClientVersion("1.2.3", "1.10.0"), "allowed");
  assert.equal(checkClientVersion("9007199254740993.0.0", "9007199254740992.0.0"), "update");
});

test("cloud policy gates reads and writes but not recovery; invalid policy fails closed", async () => {
  const headerSets: HeadersInit[] = [{}, { "x-blocktalk-version": "bogus" }, { "x-blocktalk-version": "1.2.2" }];
  for (const headers of headerSets) {
    assert.equal((await fetch(`${origin}/api/bootstrap`, { headers })).status, 426);
    assert.equal((await fetch(`${origin}/api/conversations`, { method: "POST", headers, body: "{}" })).status, 426);
  }
  assert.equal((await fetch(`${origin}/api/bootstrap`, { headers: { "x-blocktalk-version": "1.2.3" } })).status, 200);
  assert.equal((await fetch(`${origin}/api/health`)).status, 200);
  const authConfig = await (await fetch(`${origin}/api/auth/config`)).json();
  assert.deepEqual(authConfig, { mode: "azure" });
  process.env.MIN_SUPPORTED_CLIENT_VERSION = "";
  assert.equal((await fetch(`${origin}/api/bootstrap`, { headers: { "x-blocktalk-version": "99.0.0" } })).status, 503);
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 200);
  delete process.env.MIN_SUPPORTED_CLIENT_VERSION;
  assert.equal((await fetch(`${origin}/api/bootstrap`)).status, 200);
  process.env.MIN_SUPPORTED_CLIENT_VERSION = "1.2.3";
});

test("minimum cloud version does not affect a local mock server", async () => {
  const local = createAppServer({
    mode: "local-mock",
    authConfig: { mode: "local-mock" },
    store: new LocalStore(directory),
  }).listen(0, "127.0.0.1");
  await once(local, "listening");
  const address = local.address();
  assert(address && typeof address === "object");
  try {
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/bootstrap`)).status, 200);
  } finally {
    await new Promise<void>((resolve, reject) => local.close((error) => error ? reject(error) : resolve()));
  }
});

test("recovery endpoints require existing Azure authentication before touching storage", async () => {
  const secured = createAppServer({
    mode: "azure",
    authConfig: { mode: "azure", method: "oidc" },
    store: new LocalStore(directory),
    updateDependencies: dependencies,
  }).listen(0, "127.0.0.1");
  await once(secured, "listening");
  const address = secured.address();
  assert(address && typeof address === "object");
  const count = requests.length;
  try {
    for (const path of [manifestPath, artifactPath, historyPath, "/api/bootstrap"]) {
      assert.equal((await fetch(`http://127.0.0.1:${address.port}${path}`)).status, 401);
    }
    assert.equal(requests.length, count);
  } finally {
    await new Promise<void>((resolve, reject) => secured.close((error) => error ? reject(error) : resolve()));
  }
});

test("historical signed manifests use the authenticated private feed", async () => {
  requests.length = 0;
  reply = async () => new Response(envelope);
  const response = await fetch(`${origin}${historyPath}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), envelope);
  assert.equal(requests[0].url.href, "https://testaccount.blob.core.windows.net/private-updates/stable/linux/1.2.3/manifest-Blocktalk-1.2.3-attempt-1.AppImage.json");
});

test("manifest is returned byte-for-byte from a fixed private Blob path", async () => {
  requests.length = 0;
  tokenResources.length = 0;
  reply = async () => new Response(envelope);
  const result = await fetch(`${origin}${manifestPath}`);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.match(result.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(await result.text(), envelope);
  assert.deepEqual(tokenResources, ["https://storage.azure.com/"]);
  assert.equal(requests[0].url.href, "https://testaccount.blob.core.windows.net/private-updates/stable/linux/manifest.json");
  assert.equal(new Headers(requests[0].init?.headers).get("authorization"), "Bearer test-storage-token");
  assert.equal(new Headers(requests[0].init?.headers).get("x-ms-version"), "2026-10-06");
  assert.equal(requests[0].init?.redirect, "error");
});

test("the default update feed uses system-assigned identity even when a client ID is configured", async () => {
  const savedFetch = globalThis.fetch;
  const identityRequests: URL[] = [];
  const blobVersions: Array<string | null> = [];
  process.env.IDENTITY_ENDPOINT = "http://127.0.0.1:12345/token?client_id=ignored";
  process.env.IDENTITY_HEADER = "test-header";
  process.env.AZURE_CLIENT_ID = "test-user-assigned-id";
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.port === "12345") {
      identityRequests.push(url);
      return Response.json({ access_token: "test-storage-token" });
    }
    if (url.hostname === "testaccount.blob.core.windows.net") {
      blobVersions.push(new Headers(init?.headers).get("x-ms-version"));
      return new Response(envelope);
    }
    throw new Error("Unexpected request.");
  };
  const app = createAppServer({
    mode: "azure",
    authConfig: { mode: "local-mock" },
    store: new LocalStore(directory),
  }).listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  assert(address && typeof address === "object");
  try {
    for (const path of [manifestPath, artifactPath]) {
      const response: Response = await savedFetch(`http://127.0.0.1:${address.port}${path}`);
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    assert.equal(identityRequests.length, 2);
    for (const url of identityRequests) {
      assert.equal(url.searchParams.get("resource"), "https://storage.azure.com/");
      assert.equal(url.searchParams.has("client_id"), false);
    }
    assert.deepEqual(blobVersions, ["2026-10-06", "2026-10-06"]);
  } finally {
    await new Promise<void>((resolve, reject) => app.close((error) => error ? reject(error) : resolve()));
    globalThis.fetch = savedFetch;
    delete process.env.IDENTITY_ENDPOINT;
    delete process.env.IDENTITY_HEADER;
    delete process.env.AZURE_CLIENT_ID;
  }
});

test("only clean AppImage filenames and exact routes reach Blob", async () => {
  requests.length = 0;
  for (const path of [
    "/api/updates/linux/stable/artifacts/file.zip",
    "/api/updates/linux/stable/artifacts/.AppImage",
    "/api/updates/linux/stable/artifacts/a..b.AppImage",
    "/api/updates/linux/stable/artifacts/a%2Fb.AppImage",
    "/api/updates/linux/stable/artifacts/other/file.AppImage",
    "/api/updates/linux/stable/history/a..b.AppImage.json",
    "/api/updates/linux/stable/history/a%2Fb.AppImage.json",
    "/api/updates/linux/stable/history/other/file.AppImage.json",
    "/api/updates/linux/stable/history/file.AppImage",
    "/api/updates/linux/beta/manifest",
  ]) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path);
  }
  assert.equal((await fetch(`${origin}${manifestPath}`, { method: "POST" })).status, 404);
  const rawStatus = await new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(`${origin}`, { path: "/api/updates/linux/stable/artifacts/dir/../file.AppImage" }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(rawStatus, 404);
  assert.equal(requests.length, 0);
});

test("invalid storage configuration, upstream failures and oversized or invalid manifests fail closed", async () => {
  requests.length = 0;
  for (const endpoint of [
    "http://testaccount.blob.core.windows.net",
    "https://example.com",
    "https://testaccount.blob.core.windows.net.evil.example",
    "https://testaccount.blob.core.windows.net/other",
    "https://user@testaccount.blob.core.windows.net",
    "https://testaccount.blob.core.windows.net?other=1",
  ]) {
    process.env.UPDATE_BLOB_ENDPOINT = endpoint;
    assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502, endpoint);
  }
  process.env.UPDATE_BLOB_ENDPOINT = "https://testaccount.blob.core.windows.net";
  process.env.UPDATE_BLOB_CONTAINER = "../other";
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502);
  process.env.UPDATE_BLOB_CONTAINER = "private-updates";
  assert.equal(requests.length, 0);
  reply = async () => new Response("missing", { status: 404 });
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 404);
  reply = async () => new Response("redirect", { status: 302, headers: { location: "https://evil.example/" } });
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502);
  reply = async () => new Response(envelope, { status: 206 });
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502);
  reply = async () => new Response(JSON.stringify({ payload: "x".repeat(256 * 1024), signature: "x" }));
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502);
  reply = async () => new Response('{"payload":1,"signature":"x"}');
  assert.equal((await fetch(`${origin}${manifestPath}`)).status, 502);
});

test("artifact is streamed and a disconnected client aborts the upstream request", async () => {
  requests.length = 0;
  reply = async () => new Response(new Uint8Array([0, 1, 2, 255]));
  const artifact = await fetch(`${origin}${artifactPath}`);
  assert.equal(artifact.status, 200);
  assert.equal(artifact.headers.get("cache-control"), "no-store");
  assert.deepEqual(new Uint8Array(await artifact.arrayBuffer()), new Uint8Array([0, 1, 2, 255]));
  assert.equal(requests[0].url.pathname, "/private-updates/stable/linux/artifacts/Blocktalk-1.2.3.AppImage");

  let markAborted!: () => void;
  const aborted = new Promise<void>((resolve) => { markAborted = resolve; });
  reply = async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      init?.signal?.addEventListener("abort", () => {
        markAborted();
        controller.error(new Error("aborted"));
      }, { once: true });
    },
  }));
  const stream = await fetch(`${origin}${artifactPath}`);
  const reader = stream.body!.getReader();
  assert.deepEqual((await reader.read()).value, new Uint8Array([1, 2, 3]));
  // Cancelling the response closes the client connection while the upstream is still open.
  await reader.cancel();
  await Promise.race([aborted, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("upstream was not aborted")), 2000))]);
});
