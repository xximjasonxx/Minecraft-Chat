import assert from "node:assert/strict";
import { test } from "node:test";
import { isModInventoryPrompt, localModInventoryReply } from "./mod-inventory.ts";

test("recognizes local inventory requests without treating installation or other questions as inventory", () => {
  for (const prompt of ["list out my sons mods", "Can you list my son's mods?", "What mods do I have installed?", "show me my installed Minecraft mods", "what mods are installed?", "list the mods I have installed for minecraft", "List the mods I have installed in Minecraft.", "Can you show me all my mods for Minecraft?", "Which mods do I have installed on Minecraft Java?", "Can you tell me what mods I have installed?"]) {
    assert.equal(isModInventoryPrompt(prompt), true, prompt);
  }
  for (const prompt of ["find mods", "install my mods", "list my mods and delete them", "list my mods and delete them for minecraft", "what mods should I install?", "list my worlds"]) {
    assert.equal(isModInventoryPrompt(prompt), false, prompt);
  }
});

test("inventory reply invokes only the local bridge and distinguishes empty, partial and unavailable results", async () => {
  let calls = 0;
  const result = await localModInventoryReply({ listLocalMods: async () => {
    calls++;
    return { status: "ok", names: ["example.jar"], partial: true };
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result.names, ["example.jar"]);
  assert.match(result.message, /incomplete.*stays on this device/);
  assert.match((await localModInventoryReply({ listLocalMods: async () => ({ status: "ok", names: [], partial: false }) })).message, /No regular mod JAR/);
  for (const status of ["not-configured", "folder-unavailable", "mods-missing", "mods-inaccessible", "settings-error", "unsupported"] as const) {
    assert.doesNotMatch((await localModInventoryReply({ listLocalMods: async () => ({ status }) })).message, /No regular mod JAR/);
  }
  assert.match((await localModInventoryReply(undefined)).message, /desktop app/);
});
