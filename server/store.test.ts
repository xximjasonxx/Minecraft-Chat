import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CosmosStore, LocalStore } from "./store.ts";

test("new profiles default to Ethan while saved nicknames remain unchanged", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-profile-"));
  try {
    const store = new LocalStore(directory);
    const profile = await store.getProfile("new-user");
    assert.equal(profile.nickname, "Ethan");
    await store.saveProfile("new-user", { ...profile, nickname: "Alex" });
    assert.equal((await store.getProfile("new-user")).nickname, "Alex");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("updating a deleted conversation cannot recreate it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-delete-"));
  const conversation = { id: "chat", ownerId: "child", title: "Chat", updatedAt: "2026-01-01", messages: [] };
  try {
    const store = new LocalStore(directory);
    await store.createConversation(conversation);
    assert.equal(await store.deleteConversation("child", "chat"), true);
    await assert.rejects(store.saveConversation(conversation), /no longer exists/);
    assert.equal(await store.getConversation("child", "chat"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Cosmos history listing and deletion follow continuation tokens", async () => {
  const originalFetch = globalThis.fetch;
  const keys = ["COSMOS_ENDPOINT", "IDENTITY_ENDPOINT", "IDENTITY_HEADER"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.COSMOS_ENDPOINT = "https://cosmos-minecraft-cus-mx01.documents.azure.com:443/";
  process.env.IDENTITY_ENDPOINT = "http://127.0.0.1:12345/msi/token";
  process.env.IDENTITY_HEADER = "test-header";
  const deleted: string[] = [];
  let queries = 0;
  let failSecondPage = false;
  let repeatContinuation = false;
  let badOwner = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.port === "12345") return Response.json({ access_token: "test-token" });
    const headers = new Headers(init?.headers);
    if (headers.get("x-ms-version") !== "2020-07-15") return new Response(null, { status: 400 });
    assert.equal(headers.get("x-ms-documentdb-partitionkey"), JSON.stringify(["test-child"]));
    if (init?.method === "DELETE") {
      deleted.push(url.pathname.split("/").at(-1)!);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "PUT") {
      assert.equal(url.pathname.split("/").at(-1), "second");
      assert.equal(headers.get("x-ms-documentdb-is-upsert"), null);
      return new Response(null, { status: 404 });
    }
    assert.equal(init?.method, "POST");
    queries++;
    const continuation = headers.get("x-ms-continuation");
    if (continuation && failSecondPage) return new Response(null, { status: 503 });
    const id = continuation ? "second" : "first";
    return Response.json({
      Documents: [{ id, ownerId: "test-child", kind: "conversation", data: {
        id, ownerId: badOwner ? "different-child" : "test-child", title: id, updatedAt: "2026-01-01T00:00:00.000Z", messages: [],
      } }],
    }, { headers: !continuation || repeatContinuation ? { "x-ms-continuation": "next-page" } : {} });
  };
  try {
    const store = new CosmosStore();
    assert.deepEqual((await store.listConversations("test-child")).map((item) => item.id), ["first", "second"]);
    assert.equal(queries, 2);
    failSecondPage = true;
    await assert.rejects(store.deleteConversations("test-child"), /Cosmos request failed/);
    assert.deepEqual(deleted, []);
    failSecondPage = false;
    assert.equal(await store.deleteConversation("test-child", "missing"), false);
    assert.deepEqual(deleted, []);
    assert.equal(await store.deleteConversation("test-child", "second"), true);
    assert.deepEqual(deleted, ["second"]);
    await assert.rejects(store.saveConversation({
      id: "second", ownerId: "test-child", title: "second", updatedAt: "2026-01-01", messages: [],
    }), /not found/);
    deleted.length = 0;
    await store.deleteConversations("test-child");
    assert.deepEqual(deleted, ["first", "second"]);
    repeatContinuation = true;
    await assert.rejects(store.listConversations("test-child"), /pagination did not complete/);
    repeatContinuation = false;
    badOwner = true;
    await assert.rejects(store.deleteConversations("test-child"), /invalid conversation/);
    assert.deepEqual(deleted, ["first", "second"]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
