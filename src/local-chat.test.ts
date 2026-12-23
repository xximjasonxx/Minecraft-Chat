import assert from "node:assert/strict";
import { test } from "node:test";
import { localChatIntent } from "./local-chat.ts";
import { localModInventoryReply } from "./mod-inventory.ts";

test("the reported chat request dispatches to the local inventory bridge", async () => {
  const intent = localChatIntent("list the mods I have installed for minecraft");
  assert.deepEqual(intent, { kind: "inventory" });
  let calls = 0;
  const result = await localModInventoryReply({ listLocalMods: async () => {
    calls++;
    return { status: "ok", names: ["example.jar"], partial: false };
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result.names, ["example.jar"]);
  assert.match((await localModInventoryReply({ listLocalMods: async () => ({ status: "not-configured" }) })).message, /No Minecraft folder is selected/);
});

test("chat installation and explicit command requests stay on local routes", () => {
  assert.deepEqual(localChatIntent("install Sodium for Fabric 1.21.1"), {
    kind: "install", request: { query: "Sodium", loader: "fabric", gameVersion: "1.21.1" },
  });
  assert.deepEqual(localChatIntent("run ls"), { kind: "command-unavailable" });
  assert.deepEqual(localChatIntent("please can you find Sodium on Fabric for Minecraft 1.21.1"), {
    kind: "install", request: { query: "Sodium", loader: "fabric", gameVersion: "1.21.1" },
  });
  assert.equal(localChatIntent("what should I build?"), null);
});
