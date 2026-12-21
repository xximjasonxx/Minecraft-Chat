import assert from "node:assert/strict";
import { test } from "node:test";
import { managedIdentityToken } from "./identity.ts";

test("system-assigned identity ignores any configured client ID", async () => {
  const savedFetch = globalThis.fetch;
  process.env.IDENTITY_ENDPOINT = "http://127.0.0.1:12345/token?client_id=ignored";
  process.env.IDENTITY_HEADER = "test-header";
  process.env.AZURE_CLIENT_ID = "test-user-assigned-id";
  const urls: URL[] = [];
  globalThis.fetch = async (input) => {
    urls.push(new URL(input instanceof Request ? input.url : input.toString()));
    return Response.json({ access_token: "test-token" });
  };
  try {
    assert.equal(await managedIdentityToken("https://storage.azure.com/", { systemAssigned: true }), "test-token");
    assert.equal(urls[0].searchParams.has("client_id"), false);
    assert.equal(urls[0].searchParams.get("resource"), "https://storage.azure.com/");
    assert.equal(await managedIdentityToken("https://cosmos.azure.com/"), "test-token");
    assert.equal(urls[1].searchParams.get("client_id"), "test-user-assigned-id");
  } finally {
    globalThis.fetch = savedFetch;
    delete process.env.IDENTITY_ENDPOINT;
    delete process.env.IDENTITY_HEADER;
    delete process.env.AZURE_CLIENT_ID;
  }
});
