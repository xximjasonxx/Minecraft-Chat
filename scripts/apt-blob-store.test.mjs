import test from "node:test";
import assert from "node:assert/strict";
import { aptBlobStore } from "./apt-blob-store.mjs";
import { digest } from "./apt-repository.mjs";

test("writes by-hash indexes immutably and promotes releases conditionally", async () => {
  const calls = [];
  const store = aptBlobStore("exampleaccount", "token", async (url, options) => {
    calls.push({ url, options });
    return new Response(null, { status: 201 });
  });
  const index = Buffer.from("index");
  await store.putIndexByHash(digest(index), index);
  assert.equal(await store.putRelease(Buffer.from("release"), '"etag"'), true);
  assert.match(calls[0].url, new RegExp(`/apt/dists/stable/main/binary-amd64/by-hash/SHA256/${digest(index)}$`));
  assert.equal(calls[0].options.headers["if-none-match"], "*");
  assert.equal(calls[1].options.headers["if-match"], '"etag"');
  assert.match(calls[1].url, /\/apt\/dists\/stable\/InRelease$/);
});

test("accepts an immutable conflict only if the existing bytes match", async () => {
  const index = Buffer.from("index");
  let count = 0;
  const store = aptBlobStore("exampleaccount", "token", async () => ++count === 1
    ? new Response(null, { status: 412 })
    : new Response("wrong", { status: 200 }));
  await assert.rejects(() => store.putIndexByHash(digest(index), index), /conflicts/);
});

test("rejects unsuccessful reads and treats conditional promotion conflicts as races", async () => {
  const store = aptBlobStore("exampleaccount", "token", async (_url, options) =>
    new Response(null, { status: options.method === "PUT" ? 412 : 403 }));
  await assert.rejects(() => store.getRelease(), /HTTP 403/);
  assert.equal(await store.putRelease(Buffer.from("release"), undefined), false);
});
