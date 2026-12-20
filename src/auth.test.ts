import assert from "node:assert/strict";
import { test } from "node:test";
import { apiFetch, initializeAuth } from "./auth.ts";

test("desktop with a missing key never falls back to local mock APIs", async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  let requests = 0;
  let localRequests = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      blocktalkCloud: {
        status: async () => ({ mode: "needs-key" }),
        request: async () => { requests++; throw new Error("Cloud access is unavailable."); },
      },
    },
  });
  globalThis.fetch = async () => {
    localRequests++;
    throw new Error("Must not call local APIs.");
  };
  try {
    assert.deepEqual(await initializeAuth(), { mode: "device", signedIn: false });
    await assert.rejects(apiFetch("/api/bootstrap", "child"), /Cloud access is unavailable/);
    await assert.rejects(apiFetch("/api/conversations/example/messages", "child", {
      method: "POST", body: JSON.stringify({ content: "Build a castle" }),
    }), /Cloud access is unavailable/);
    assert.equal(requests, 2);
    assert.equal(localRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
