import test from "node:test";
import assert from "node:assert/strict";
import { deploymentArguments, deployInfrastructure, readLivePrerequisites } from "./deploy-infrastructure.mjs";

const env = {
  GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: "a".repeat(40),
  GITHUB_RUN_ID: "123", GITHUB_TOKEN: "token", INFRA_IMAGE_DIGEST: `sha256:${"b".repeat(64)}`,
  INFRA_REVISION_SUFFIX: "safe-revision", INFRA_ACTION: "preview",
  AZURE_SUBSCRIPTION_ID: "12345678-1234-1234-1234-123456789abc",
};
const fetchMain = async () => new Response(JSON.stringify({ object: { sha: env.GITHUB_SHA } }));
const live = { rolloutStage: "public", minimumVersion: "1.2.0" };
const appState = () => ({
  ingress: { external: true, allowInsecure: false }, minReplicas: 1,
  image: `crblocktalkstg6170.azurecr.io/blocktalk@${env.INFRA_IMAGE_DIGEST}`,
  env: [
    { name: "UPDATE_BLOB_ENDPOINT", value: "https://stblocktalkupdates6170.blob.core.windows.net/" },
    { name: "UPDATE_BLOB_CONTAINER", value: "app-versions" },
    { name: "MIN_SUPPORTED_CLIENT_VERSION", value: "1.2.0" },
  ],
});
function fakeAzure({ app = appState(), vault = { purge: true, rbac: true }, secrets = [{ enabled: true, id: "https://kv-blocktalk-stg-6170.vault.azure.net/secrets/blocktalk-device-key" }], calls = [] } = {}) {
  return (_command, args) => {
    calls.push(args);
    if (args[0] === "resource") return JSON.stringify(app);
    if (args[0] === "keyvault" && args[1] === "show") return JSON.stringify(vault);
    if (args[0] === "keyvault" && args[1] === "secret") return JSON.stringify(secrets);
    if (args[0] === "deployment") return "";
    throw new Error("Unexpected Azure command");
  };
}

test("deployment preserves verified runtime settings and uses explicit approved image", () => {
  const args = deploymentArguments(env, live);
  for (const value of ["@infra/main.parameters.json", "rolloutStage=public", `containerImage=${env.INFRA_IMAGE_DIGEST}`,
    "appRevisionSuffix=safe-revision", "vaultPurgeProtectionVerified=true", "deviceSecretReady=true",
    "deployerObjectId=", "minimumSupportedClientVersion=1.2.0"]) {
    assert.ok(args.includes(value), value);
  }
  for (const invalid of [
    { GITHUB_REF: "refs/heads/feature" }, { GITHUB_SHA: "main" },
    { INFRA_IMAGE_DIGEST: "sha256:bad" }, { INFRA_REVISION_SUFFIX: "bad;touch /tmp/x" },
  ]) assert.throws(() => deploymentArguments({ ...env, ...invalid }, live));
  assert.throws(() => deploymentArguments(env, { ...live, minimumVersion: "1.x.0" }), /minimum/);
});

test("preview runs what-if and cannot apply without explicit opt-in", async () => {
  const calls = [];
  const execute = fakeAzure({ calls });
  await deployInfrastructure({ mode: "preview", env, fetchImpl: fetchMain, execute });
  assert.deepEqual(calls.at(-1).slice(0, 3), ["deployment", "sub", "what-if"]);
  const before = calls.length;
  for (const values of [
    {}, { INFRA_ACTION: "deploy", INFRA_CONFIRMATION: "DEPLOY" },
    { ENABLE_INFRA_DEPLOYMENT: "true", INFRA_ACTION: "deploy" },
    { ENABLE_INFRA_DEPLOYMENT: "true", INFRA_CONFIRMATION: "DEPLOY" },
  ]) {
    await assert.rejects(deployInfrastructure({ mode: "apply", env: { ...env, ...values }, fetchImpl: fetchMain, execute }), /requires/);
  }
  assert.equal(calls.length, before);
  await deployInfrastructure({
    mode: "apply", env: { ...env, INFRA_ACTION: "deploy", INFRA_CONFIRMATION: "DEPLOY", ENABLE_INFRA_DEPLOYMENT: "true" },
    fetchImpl: fetchMain, execute,
  });
  assert.deepEqual(calls.at(-1).slice(0, 3), ["deployment", "sub", "create"]);
});

test("deployment refuses stale main, failed verification, and invalid input before Azure execution", async () => {
  let called = false;
  const execute = () => { called = true; };
  await assert.rejects(deployInfrastructure({ mode: "preview", env, execute, fetchImpl: async () => new Response(JSON.stringify({ object: { sha: "c".repeat(40) } })) }), /Main advanced/);
  await assert.rejects(deployInfrastructure({ mode: "preview", env, execute, fetchImpl: async () => new Response(null, { status: 403 }) }), /HTTP 403/);
  await assert.rejects(deployInfrastructure({ mode: "preview", env: { ...env, INFRA_IMAGE_DIGEST: "bad" }, execute, fetchImpl: fetchMain }), /digest/);
  assert.equal(called, false);
});

test("preflight preserves private ingress and rejects unsafe live state", () => {
  assert.deepEqual(readLivePrerequisites(env, fakeAzure()), live);
  const privateApp = { ...appState(), ingress: null };
  assert.equal(readLivePrerequisites(env, fakeAzure({ app: privateApp })).rolloutStage, "privateSmoke");
  const withUnknown = appState();
  withUnknown.env.push({ name: "UNSUPPORTED_SETTING", value: "x" });
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ app: withUnknown })), /unsupported/);
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ vault: { purge: false, rbac: true } })), /Vault/);
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ secrets: [] })), /Vault/);
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ secrets: [{ enabled: true, id: "https://kv-blocktalk-stg-6170.vault.azure.net/secrets/blocktalk-device-key", expires: "2000-01-01T00:00:00Z" }] })), /validity period/);
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ app: { ...appState(), image: "different" } })), /digest/);
  const differentFeed = appState();
  differentFeed.env[0].value = "https://different.blob.core.windows.net/";
  assert.throws(() => readLivePrerequisites(env, fakeAzure({ app: differentFeed })), /update-feed/);
});
