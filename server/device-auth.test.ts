import assert from "node:assert/strict";
import { test } from "node:test";
import { getAuthConfig } from "./auth.ts";
import { validDeviceCredential, validateDeviceSecretUri, verifyDeviceCredential } from "./device-auth.ts";

const credential = Buffer.from("12345678-1234-4234-8234-123456789abc").toString("base64");
const otherCredential = Buffer.from("12345678-1234-4234-8234-123456789abd").toString("base64");

test("device credentials must be canonical base64-encoded random UUIDs", () => {
  assert.equal(validDeviceCredential(credential), true);
  assert.equal(validDeviceCredential("not-a-credential"), false);
  assert.equal(validDeviceCredential(Buffer.from("12345678-1234-1234-8234-123456789abc").toString("base64")), false);
  assert.equal(validDeviceCredential(Buffer.from("12345678-1234-4234-8234-123456789ABC").toString("base64")), false);
});

test("device authentication requires a valid Key Vault secret URI", () => {
  const keys = ["APP_MODE", "AUTH_METHOD", "AUTH_DEVICE_SECRET_URI"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.APP_MODE = "azure";
    process.env.AUTH_METHOD = "device";
    delete process.env.AUTH_DEVICE_SECRET_URI;
    assert.throws(() => getAuthConfig(), /AUTH_DEVICE_SECRET_URI/);
    process.env.AUTH_DEVICE_SECRET_URI = "https://example.test/secrets/credential";
    assert.throws(() => getAuthConfig(), /Azure Key Vault/);
    process.env.AUTH_DEVICE_SECRET_URI = "https://example.vault.azure.net/secrets/credential";
    assert.equal(getAuthConfig().method, "device");
    assert.throws(() => validateDeviceSecretUri("https://user@example.vault.azure.net/secrets/credential"), /Azure Key Vault/);
    assert.throws(() => validateDeviceSecretUri("https://example.vault.azure.net/secrets/credential?x=y"), /Azure Key Vault/);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("device authentication obtains the credential with managed identity and fails closed", async () => {
  const previousFetch = globalThis.fetch;
  const oldEndpoint = process.env.IDENTITY_ENDPOINT;
  const oldHeader = process.env.IDENTITY_HEADER;
  process.env.IDENTITY_ENDPOINT = "http://127.0.0.1:12345/msi/token";
  process.env.IDENTITY_HEADER = "test-header";
  let identityRequests = 0;
  let vaultRequests = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.port === "12345") {
      identityRequests++;
      assert.equal(url.searchParams.get("resource"), "https://vault.azure.net");
      assert.equal(new Headers(init?.headers).get("x-identity-header"), "test-header");
      return Response.json({ access_token: "test-identity-token" });
    }
    assert.equal(url.hostname, "example.vault.azure.net");
    assert.equal(url.searchParams.get("api-version"), "2025-07-01");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-identity-token");
    vaultRequests++;
    return url.pathname.endsWith("/failed")
      ? new Response("", { status: 403 })
      : Response.json({ value: credential });
  };
  try {
    const uri = "https://example.vault.azure.net/secrets/credential";
    assert.equal(await verifyDeviceCredential("invalid", uri), false);
    assert.equal(identityRequests, 0);
    assert.equal(await verifyDeviceCredential(credential, uri), true);
    assert.equal(await verifyDeviceCredential(otherCredential, uri), false);
    assert.equal(vaultRequests, 1);
    await assert.rejects(verifyDeviceCredential(credential, "https://example.vault.azure.net/secrets/failed"), /Key Vault credential request failed/);
  } finally {
    globalThis.fetch = previousFetch;
    if (oldEndpoint === undefined) delete process.env.IDENTITY_ENDPOINT;
    else process.env.IDENTITY_ENDPOINT = oldEndpoint;
    if (oldHeader === undefined) delete process.env.IDENTITY_HEADER;
    else process.env.IDENTITY_HEADER = oldHeader;
  }
});
