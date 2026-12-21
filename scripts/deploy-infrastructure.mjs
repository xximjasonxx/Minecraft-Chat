import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const knownSettings = new Set([
  "APP_MODE", "AUTH_DEVICE_SECRET_URI", "AUTH_METHOD", "AZURE_RESOURCE_GROUP", "COSMOS_CONTAINER",
  "COSMOS_DATABASE", "COSMOS_ENDPOINT", "FOUNDRY_DEPLOYMENT", "FOUNDRY_ENDPOINT", "GAME_VERSION",
  "MODRINTH_ENABLED", "MOD_LOADER", "NODE_ENV", "PORT", "UPDATE_BLOB_CONTAINER", "UPDATE_BLOB_ENDPOINT",
  "MIN_SUPPORTED_CLIENT_VERSION",
]);

export function deploymentArguments(env, live) {
  if (env.GITHUB_REF !== "refs/heads/main" || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || "")
      || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || "") || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID || "")) {
    throw new Error("Infrastructure deployment requires a valid main-branch run.");
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(env.INFRA_IMAGE_DIGEST || "")) throw new Error("A canonical image digest is required.");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(env.INFRA_REVISION_SUFFIX || "")) {
    throw new Error("A lowercase alphanumeric revision suffix is required.");
  }
  if (!live || !["public", "privateSmoke"].includes(live.rolloutStage)
      || (live.minimumVersion !== "" && !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(live.minimumVersion))) {
    throw new Error("A verified live rollout stage and minimum version are required.");
  }
  return [
    "--name", `blocktalk-infra-${env.GITHUB_RUN_ID}`, "--location", "southcentralus",
    "--template-file", "infra/main.bicep", "--parameters", "@infra/main.parameters.json",
    "--parameters", `rolloutStage=${live.rolloutStage}`,
    "--parameters", `containerImage=${env.INFRA_IMAGE_DIGEST}`,
    "--parameters", `appRevisionSuffix=${env.INFRA_REVISION_SUFFIX}`,
    "--parameters", "vaultPurgeProtectionVerified=true",
    "--parameters", "deviceSecretReady=true",
    "--parameters", "deployerObjectId=",
    "--parameters", `minimumSupportedClientVersion=${live.minimumVersion}`,
  ];
}

export function readLivePrerequisites(env, execute = execFileSync, readFile = readFileSync) {
  if (!/^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/.test(env.AZURE_SUBSCRIPTION_ID || "")) {
    throw new Error("A valid Azure subscription ID is required.");
  }
  const parameters = JSON.parse(readFile("infra/main.parameters.json", "utf8")).parameters;
  const getParameter = (name) => parameters?.[name]?.value;
  const group = getParameter("appResourceGroupName");
  const app = getParameter("containerAppName");
  const vault = getParameter("vaultName");
  const registry = getParameter("registryName");
  const updateAccount = getParameter("updateStorageAccountName");
  const updateContainer = getParameter("updateBlobContainerName");
  if (group !== "rg-minecraft-chat-app" || vault !== "kv-blocktalk-stg-6170"
      || !/^[a-z0-9-]{1,63}$/.test(app || "") || !/^[a-z0-9]{5,50}$/.test(registry || "")
      || !/^[a-z0-9]{3,24}$/.test(updateAccount || "") || !/^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(updateContainer || "")
      || getParameter("enableUpdateStorage") !== true || getParameter("configureUpdateAppSettings") !== true) {
    throw new Error("Infrastructure parameters do not match the supported deployment.");
  }
  const azureEnv = { ...env };
  delete azureEnv.GITHUB_TOKEN;
  const json = (args) => JSON.parse(execute("az", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: azureEnv }));
  const appId = `/subscriptions/${env.AZURE_SUBSCRIPTION_ID}/resourceGroups/${group}/providers/Microsoft.App/containerApps/${app}`;
  const appState = json(["resource", "show", "--ids", appId, "--api-version", "2026-07-01", "--query",
    "{ingress:properties.configuration.ingress,minReplicas:properties.template.scale.minReplicas,image:properties.template.containers[0].image,env:properties.template.containers[0].env}", "--output", "json"]);
  const vaultState = json(["keyvault", "show", "--name", vault, "--query",
    "{purge:properties.enablePurgeProtection,rbac:properties.enableRbacAuthorization}", "--output", "json"]);
  const secrets = json(["keyvault", "secret", "list", "--vault-name", vault, "--query",
    "[?ends_with(id, '/blocktalk-device-key')].{id:id,enabled:attributes.enabled,expires:attributes.expires,notBefore:attributes.notBefore}", "--output", "json"]);
  if (vaultState.purge !== true || vaultState.rbac !== true || !Array.isArray(secrets)
      || secrets.length !== 1 || secrets[0].enabled !== true
      || secrets[0].id !== `https://${vault}.vault.azure.net/secrets/blocktalk-device-key`) {
    throw new Error("Vault protection, RBAC or device-secret readiness could not be verified.");
  }
  for (const [field, valid] of [
    ["expires", (time) => time > Date.now()],
    ["notBefore", (time) => time <= Date.now()],
  ]) {
    const value = secrets[0][field];
    if (value != null && (!Number.isFinite(Date.parse(value)) || !valid(Date.parse(value)))) {
      throw new Error("Device-secret validity period is not usable.");
    }
  }
  if (appState.image !== `${registry}.azurecr.io/blocktalk@${env.INFRA_IMAGE_DIGEST}`) {
    throw new Error("Approved digest must match the currently deployed image.");
  }
  let rolloutStage;
  if (appState.ingress?.external === true && appState.ingress.allowInsecure === false) rolloutStage = "public";
  else if (appState.ingress == null && appState.minReplicas === 1) rolloutStage = "privateSmoke";
  else throw new Error("Current ingress cannot be preserved safely.");
  if (!Array.isArray(appState.env)) throw new Error("Current app environment is unavailable.");
  const settings = new Map();
  for (const setting of appState.env) {
    if (!knownSettings.has(setting.name) || settings.has(setting.name) || typeof setting.value !== "string") {
      throw new Error("Current app has an unsupported environment setting; refusing to remove it.");
    }
    settings.set(setting.name, setting.value);
  }
  if (settings.get("UPDATE_BLOB_ENDPOINT") !== `https://${updateAccount}.blob.core.windows.net/`
      || settings.get("UPDATE_BLOB_CONTAINER") !== updateContainer) {
    throw new Error("Current update-feed settings cannot be preserved safely.");
  }
  return { rolloutStage, minimumVersion: settings.get("MIN_SUPPORTED_CLIENT_VERSION") || "" };
}

export async function deployInfrastructure({ mode, env, fetchImpl = fetch, execute = execFileSync }) {
  if (!["preview", "apply"].includes(mode)) throw new Error("Expected preview or apply.");
  deploymentArguments(env, { rolloutStage: "public", minimumVersion: "" });
  if (!env.GITHUB_TOKEN) throw new Error("GitHub token is required.");
  if (env.INFRA_ACTION === "deploy" && env.INFRA_CONFIRMATION !== "DEPLOY") {
    throw new Error("Infrastructure deploy requires DEPLOY confirmation.");
  }
  if (mode === "apply" && (env.ENABLE_INFRA_DEPLOYMENT !== "true" || env.INFRA_ACTION !== "deploy" || env.INFRA_CONFIRMATION !== "DEPLOY")) {
    throw new Error("Infrastructure apply requires explicit opt-in and DEPLOY confirmation.");
  }
  const response = await fetchImpl(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/git/ref/heads/main`, {
    redirect: "error", signal: AbortSignal.timeout(30 * 1000),
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "blocktalk-infrastructure" },
  });
  if (!response.ok) throw new Error(`Could not verify main branch: HTTP ${response.status}.`);
  const ref = await response.json();
  if (ref.object?.sha !== env.GITHUB_SHA) throw new Error("Main advanced; start a new infrastructure run.");
  const live = readLivePrerequisites(env, execute);
  const args = deploymentArguments(env, live);
  const azureEnv = { ...env };
  delete azureEnv.GITHUB_TOKEN;
  execute("az", ["deployment", "sub", mode === "preview" ? "what-if" : "create", ...args], { stdio: "inherit", env: azureEnv });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deployInfrastructure({ mode: process.argv[2], env: process.env }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
