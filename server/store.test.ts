import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test("archived local conversations remain stored but cannot be read or updated", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-delete-"));
  const conversation = {
    id: "chat", ownerId: "child", title: "Chat", updatedAt: "2026-01-01",
    messages: [{ id: "message", role: "user" as const, content: "Hello", createdAt: "2026-01-01" }],
  };
  try {
    const store = new LocalStore(directory);
    await store.createConversation(conversation);
    await store.createConversation({ ...conversation, id: "other", ownerId: "other-child" });
    assert.equal(await store.archiveConversation("other-child", "chat"), false);
    assert.equal(await store.archiveConversation("child", "chat"), true);
    assert.equal(await store.archiveConversation("child", "chat"), false);
    await assert.rejects(store.saveConversation(conversation), /no longer exists/);
    assert.equal(await store.getConversation("child", "chat"), null);
    assert.deepEqual(await store.listConversations("child"), []);
    let data = JSON.parse(await readFile(join(directory, "blocktalk.json"), "utf8"));
    assert.equal(data.conversations.chat.archived, true);
    assert.deepEqual(data.conversations.chat.messages, conversation.messages);
    await store.deleteConversations("child");
    data = JSON.parse(await readFile(join(directory, "blocktalk.json"), "utf8"));
    assert.equal(data.conversations.chat, undefined);
    assert.equal(data.conversations.other.ownerId, "other-child");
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
  const conversations = new Map(["first", "second"].map((id) => [id, {
    id, ownerId: "test-child", title: id, updatedAt: "2026-01-01T00:00:00.000Z", messages: [], archived: false,
  }]));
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
    if (init?.method === "PATCH") {
      const id = url.pathname.split("/").at(-1)!;
      const body = JSON.parse(String(init.body)) as { condition: string; operations: Array<{ op: string; path: string; value: unknown }> };
      assert.equal(headers.get("content-type"), "application/json_patch+json");
      assert.match(body.condition, /c\.kind = "conversation"/);
      assert.match(body.condition, /c\.data\.archived != true/);
      const current = conversations.get(id);
      if (!current) return new Response(null, { status: 404 });
      if (current.archived) return new Response(null, { status: 412 });
      if (body.operations[0].path === "/data/archived") {
        assert.deepEqual(body.operations[0], { op: "set", path: "/data/archived", value: true });
        current.archived = true;
      } else {
        assert.equal(body.operations[0].op, "replace");
        assert.equal(body.operations[0].path, "/data");
        conversations.set(id, body.operations[0].value as typeof current);
      }
      return Response.json({});
    }
    assert.equal(init?.method, "POST");
    queries++;
    const continuation = headers.get("x-ms-continuation");
    if (continuation && failSecondPage) return new Response(null, { status: 503 });
    const id = continuation ? "second" : "first";
    return Response.json({
      Documents: [{ id, ownerId: "test-child", kind: "conversation", data: {
        ...conversations.get(id), ownerId: badOwner ? "different-child" : "test-child",
      } }],
    }, { headers: !continuation || repeatContinuation ? { "x-ms-continuation": "next-page" } : {} });
  };
  try {
    const store = new CosmosStore();
    assert.deepEqual((await store.listConversations("test-child")).map((item) => item.id), ["first", "second"]);
    assert.equal(queries, 2);
    await store.saveConversation({ ...conversations.get("first")!, title: "Updated" });
    assert.equal((await store.getConversation("test-child", "first"))?.title, "Updated");
    failSecondPage = true;
    await assert.rejects(store.deleteConversations("test-child"), /Cosmos request failed/);
    assert.deepEqual(deleted, []);
    failSecondPage = false;
    assert.equal(await store.archiveConversation("test-child", "missing"), false);
    assert.deepEqual(deleted, []);
    assert.equal(await store.archiveConversation("test-child", "second"), true);
    assert.equal(await store.archiveConversation("test-child", "second"), false);
    assert.deepEqual(deleted, []);
    assert.equal(await store.getConversation("test-child", "second"), null);
    assert.deepEqual((await store.listConversations("test-child")).map((item) => item.id), ["first"]);
    await assert.rejects(store.saveConversation({
      id: "second", ownerId: "test-child", title: "second", updatedAt: "2026-01-01", messages: [],
    }), /no longer exists/);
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
