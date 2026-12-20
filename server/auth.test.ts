import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { authContextFromClaims, getAuthConfig, verifyAccessToken, type AuthConfig } from "./auth.ts";

const config: AuthConfig = {
  mode: "azure",
  issuer: "https://login.example.test/",
  audience: "api://blocktalk",
  jwksUrl: "https://login.example.test/keys",
  tenantId: "11111111-2222-3333-4444-555555555555",
  clientId: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff",
  apiScope: "api://blocktalk/access_as_user",
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "local-test-key", use: "sig", alg: "RS256" };
const loadKeys = async () => [jwk];

function token(claims: Record<string, unknown>, algorithm = "RS256"): string {
  const header = Buffer.from(JSON.stringify({ alg: algorithm, kid: "local-test-key" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  return `${signingInput}.${signer.sign(privateKey).toString("base64url")}`;
}

test("Azure bearer token checks signature, issuer, audience, and expiry", async () => {
  const now = Math.floor(Date.now() / 1000);
  const good = token({ sub: "child-1", iss: config.issuer, aud: config.audience, exp: now + 60, iat: now });
  assert.equal((await verifyAccessToken(good, config, loadKeys))?.sub, "child-1");

  const wrongAudience = token({ sub: "child-1", iss: config.issuer, aud: "api://other", exp: now + 60 });
  assert.equal(await verifyAccessToken(wrongAudience, config, loadKeys), null);

  const expired = token({ sub: "child-1", iss: config.issuer, aud: config.audience, exp: now - 1 });
  assert.equal(await verifyAccessToken(expired, config, loadKeys), null);

  assert.equal(await verifyAccessToken(good, { ...config, issuer: "https://other.example.test/" }, loadKeys), null);
});

test("unsupported JWT algorithms and modified signatures are rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "child-1", iss: config.issuer, aud: config.audience, exp: now + 60 };
  assert.equal(await verifyAccessToken(token(claims, "none"), config, loadKeys), null);
  const signed = token(claims);
  const parts = signed.split(".");
  parts[1] = Buffer.from(JSON.stringify({ ...claims, sub: "attacker" })).toString("base64url");
  assert.equal(await verifyAccessToken(parts.join("."), config, loadKeys), null);
});

test("Azure identity requires one assigned app role and a family claim", () => {
  const base = {
    sub: "subject-1",
    tid: config.tenantId,
    family_id: "family-1",
    azp: config.clientId,
    scp: "access_as_user profile",
  };
  assert.equal(authContextFromClaims({ ...base, roles: ["child"] }, config)?.role, "child");
  assert.equal(authContextFromClaims({ ...base, roles: ["parent"] }, config)?.role, "parent");
  assert.equal(authContextFromClaims({ ...base, scp: "other_scope", roles: ["parent"] }, config), null);
  assert.equal(authContextFromClaims({ ...base, scp: "access_as_user_extra", roles: ["parent"] }, config), null);
  assert.equal(authContextFromClaims({ ...base, azp: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", roles: ["parent"] }, config), null);
  assert.equal(authContextFromClaims({ ...base, roles: [] }, config), null);
  assert.equal(authContextFromClaims({ ...base, roles: ["child", "parent"] }, config), null);
  assert.equal(authContextFromClaims({ ...base, tid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", roles: ["parent"] }, config), null);
  assert.equal(authContextFromClaims({ sub: base.sub, tid: base.tid, roles: ["parent"] }, config), null);
});

test("Azure configuration is single-tenant and requires complete SPA settings", () => {
  const keys = [
    "APP_MODE", "AUTH_ISSUER", "AUTH_AUDIENCE", "AUTH_JWKS_URL", "AUTH_TENANT_ID",
    "AUTH_AUTHORITY", "AUTH_CLIENT_ID", "AUTH_REDIRECT_URI", "AUTH_API_SCOPE",
  ] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const tenantId = "11111111-2222-3333-4444-555555555555";
  try {
    Object.assign(process.env, {
      APP_MODE: "azure",
      AUTH_ISSUER: `https://login.microsoftonline.com/${tenantId}/v2.0`,
      AUTH_AUDIENCE: "api://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      AUTH_JWKS_URL: `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`,
      AUTH_TENANT_ID: tenantId,
      AUTH_AUTHORITY: `https://login.microsoftonline.com/${tenantId}`,
      AUTH_CLIENT_ID: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff",
      AUTH_REDIRECT_URI: "https://blocktalk.example/",
      AUTH_API_SCOPE: "api://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/access_as_user",
    });
    assert.equal(getAuthConfig().tenantId, tenantId);

    process.env.AUTH_AUTHORITY = "https://login.microsoftonline.com/common";
    assert.throws(() => getAuthConfig(), /single-tenant/);

    process.env.AUTH_AUTHORITY = `https://login.microsoftonline.com/${tenantId}`;
    process.env.AUTH_JWKS_URL = `https://user:pass@login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
    assert.throws(() => getAuthConfig(), /signing-keys endpoint/);

    process.env.AUTH_JWKS_URL = `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
    delete process.env.AUTH_CLIENT_ID;
    assert.throws(() => getAuthConfig(), /AUTH_\* OIDC/);
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("authentication mode must be explicitly configured", () => {
  const previousMode = process.env.APP_MODE;
  try {
    delete process.env.APP_MODE;
    assert.throws(() => getAuthConfig(), /APP_MODE must be explicitly set/);
  } finally {
    if (previousMode === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = previousMode;
  }
});

test("local mock mode is restricted to development and tests", () => {
  const previousMode = process.env.APP_MODE;
  const previousNodeEnv = process.env.NODE_ENV;
  try {
    process.env.APP_MODE = "local-mock";
    delete process.env.NODE_ENV;
    assert.throws(() => getAuthConfig(), /NODE_ENV=development or test/);

    process.env.NODE_ENV = "staging";
    assert.throws(() => getAuthConfig(), /NODE_ENV=development or test/);

    process.env.NODE_ENV = "development";
    assert.equal(getAuthConfig().mode, "local-mock");
    process.env.NODE_ENV = "test";
    assert.equal(getAuthConfig().mode, "local-mock");
  } finally {
    if (previousMode === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = previousMode;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
