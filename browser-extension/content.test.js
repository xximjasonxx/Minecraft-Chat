import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./content.js", import.meta.url), "utf8");
const appOrigin = "http://127.0.0.1:5173";

function createBridge() {
  const listeners = new Map();
  const posted = [];
  const nativeMessages = [];
  let connectionCount = 0;
  let nativeMessageListener;
  const port = {
    onMessage: { addListener(listener) { nativeMessageListener = listener; } },
    onDisconnect: { addListener() {} },
    postMessage(message) { nativeMessages.push(message); },
    disconnect() {},
  };
  const window = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    postMessage(message, origin) { posted.push({ message, origin }); },
  };
  vm.runInNewContext(source, {
    window,
    chrome: { runtime: { connectNative() { connectionCount += 1; return port; } } },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  return {
    window,
    posted,
    nativeMessages,
    get connectionCount() { return connectionCount; },
    send(data, origin = appOrigin, sourceWindow = window) {
      listeners.get("message")({ source: sourceWindow, origin, data });
    },
    reply(message) { nativeMessageListener(message); },
  };
}

test("native bridge accepts only exact-origin status requests", () => {
  const bridge = createBridge();
  bridge.send({ channel: "blocktalk-companion", action: "install", requestId: "12345678-1234-1234-1234-123456789012" });
  bridge.send({ channel: "blocktalk-companion", action: "status", requestId: "12345678-1234-1234-1234-123456789012" }, "https://attacker.example");
  assert.equal(bridge.connectionCount, 0);

  bridge.send({ channel: "blocktalk-companion", action: "status", requestId: "invalid" });
  assert.equal(bridge.connectionCount, 0);
});

test("native bridge reports only read-only status capability", () => {
  const bridge = createBridge();
  const requestId = "12345678-1234-1234-1234-123456789012";
  bridge.send({
    channel: "blocktalk-companion",
    action: "status",
    requestId,
    path: "/home/player/.minecraft",
    url: "https://example.invalid/mod.jar",
  });
  assert.equal(bridge.connectionCount, 1);
  assert.equal(bridge.nativeMessages.length, 1);
  assert.equal(bridge.nativeMessages[0].action, "status");
  assert.deepEqual(Object.keys(bridge.nativeMessages[0]), ["action"]);

  bridge.reply({
    connected: true,
    version: "0.1.0",
    read_only: true,
    capabilities: ["status"],
    installation_enabled: false,
  });
  assert.equal(bridge.posted[0].origin, appOrigin);
  assert.equal(bridge.posted[0].message.result.installation_enabled, false);
  assert.deepEqual(Array.from(bridge.posted[0].message.result.capabilities), ["status"]);
});

test("native bridge rejects hosts claiming installation capability and limits pending requests", () => {
  const bridge = createBridge();
  const requestId = "12345678-1234-1234-1234-123456789012";
  bridge.send({ channel: "blocktalk-companion", action: "status", requestId });
  bridge.send({ channel: "blocktalk-companion", action: "status", requestId: "abcdefab-cdef-abcd-efab-cdefabcdefab" });
  assert.equal(bridge.connectionCount, 1);

  bridge.reply({
    connected: true,
    version: "0.1.0",
    read_only: true,
    capabilities: ["status", "install"],
    installation_enabled: true,
  });
  assert.equal(bridge.posted[0].message.result.connected, false);
  assert.equal(bridge.posted[0].message.result.installation_enabled, false);
});
