import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocalCommandRequest, parseChatModInstall } from "./chat-mod-install.ts";

test("chat installation requires an explicit name, loader, and supported game version", () => {
  assert.deepEqual(parseChatModInstall("Please install Sodium mod for Fabric 1.21.1."), {
    query: "Sodium", loader: "fabric", gameVersion: "1.21.1",
  });

  assert.deepEqual(parseChatModInstall("download and install Sodium Extra with NeoForge Minecraft 1.20.1"), {
    query: "Sodium Extra", loader: "neoforge", gameVersion: "1.20.1",
  });
  assert.deepEqual(parseChatModInstall("please can you install Sodium for Fabric 1.21.1"), {
    query: "Sodium", loader: "fabric", gameVersion: "1.21.1",
  });
  assert.deepEqual(parseChatModInstall("please can you find Sodium on Fabric for Minecraft 1.21.1"), {
    query: "Sodium", loader: "fabric", gameVersion: "1.21.1",
  });
  assert.deepEqual(parseChatModInstall("find Sodium\non Fabric for Minecraft 1.21.1"), {
    query: "Sodium", loader: "fabric", gameVersion: "1.21.1",
  });
  for (const prompt of ["install Sodium", "install Sodium for Fabric 1.22", "install Sodium for Fabric 1.21.1 and delete my mods", "install ../secrets for Fabric 1.21.1"]) {
    assert.equal(parseChatModInstall(prompt), "details-needed");
  }
  for (const prompt of ["list the mods I have installed for minecraft", "what mods should I install?", "tell me about Sodium", "find diamonds"]) {
    assert.equal(parseChatModInstall(prompt), null);
  }
});

test("explicit general command requests are identified without intercepting unrelated Minecraft chat", () => {
  for (const prompt of ["run a shell command", "Could you execute the local command ls?", "use terminal", "run ls", "run `ls -l`"]) {
    assert.equal(isLocalCommandRequest(prompt), true);
  }
  assert.equal(isLocalCommandRequest("how do I run faster in Minecraft?"), false);
});
