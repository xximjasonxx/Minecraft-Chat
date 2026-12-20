import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAppAuthConfig } from "./auth-config.ts";

const tenantId = "11111111-2222-3333-4444-555555555555";
const config = {
  mode: "azure",
  authority: `https://login.microsoftonline.com/${tenantId}`,
  clientId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff",
  redirectUri: "https://blocktalk.example/",
  apiScope: "api://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/access_as_user",
};

test("local auth configuration requires no identity-provider connection", () => {
  assert.deepEqual(parseAppAuthConfig({ mode: "local-mock" }, "http://127.0.0.1:5173"), { mode: "local-mock" });
});

test("device configuration fails closed outside the enrolled Electron app", () => {
  assert.throws(() => parseAppAuthConfig({ mode: "azure", method: "device" }, "https://blocktalk.example"), /Electron app/);
});

test("Entra SPA configuration accepts one secure tenant and same-origin redirect", () => {
  assert.equal(parseAppAuthConfig(config, "https://blocktalk.example").mode, "azure");
  assert.equal(parseAppAuthConfig({
    ...config,
    redirectUri: "http://127.0.0.1:5173/",
  }, "http://127.0.0.1:5173").mode, "azure");
});

test("OIDC client rejects tenant ambiguity and redirect-origin changes", () => {
  assert.throws(() => parseAppAuthConfig({
    ...config,
    authority: "https://login.microsoftonline.com/common",
  }, "https://blocktalk.example"), /single-tenant/);
  assert.throws(() => parseAppAuthConfig({
    ...config,
    redirectUri: "https://attacker.example/",
  }, "https://blocktalk.example"), /match this app/);
  assert.throws(() => parseAppAuthConfig(config, "http://blocktalk.example"), /secure origin/);
  assert.throws(() => parseAppAuthConfig({ ...config, apiScope: "https://graph.microsoft.com/User.Read" }, "https://blocktalk.example"), /delegated scope/);
});
