import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { aptBlobStore } from "./apt-blob-store.mjs";
import { withAptSigner } from "./apt-openpgp.mjs";
import { debArtifactName, packageIndex, publishRepository, refreshRepository, repositoryRelease } from "./apt-repository.mjs";
import { blobStore, hasCurrentDesktopInputs, publicKeyFromEnv, readManifest, releaseFromRun } from "./publish-linux-update.mjs";

function childEnv(env) {
  const clean = { ...env };
  delete clean.BLOCKTALK_APT_SIGNING_KEY;
  delete clean.BLOCKTALK_APT_SIGNING_PASSPHRASE;
  delete clean.GITHUB_TOKEN;
  return clean;
}

function storageToken(env) {
  const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/",
    "--query", "accessToken", "--output", "tsv"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: childEnv(env),
  }).trim();
  if (!token) throw new Error("Azure CLI did not return a Storage token.");
  return token;
}

async function buildInputs(env) {
  const { version } = releaseFromRun(env.GITHUB_RUN_NUMBER, env.BUILD_RUN_ATTEMPT);
  if (env.RELEASE_VERSION !== version) throw new Error("APT version does not match the AppImage build.");
  const name = debArtifactName(version);
  const path = join("release", name);
  const info = await stat(path);
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > 2 * 1024 ** 3) {
    throw new Error("Invalid Debian artifact.");
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const control = execFileSync("dpkg-deb", ["--field", path], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 65536, env: childEnv(env),
  });
  const filename = `pool/main/b/blocktalk-desktop/${version}/attempt-${env.BUILD_RUN_ATTEMPT}/${name}`;
  const artifact = { path, filename, size: info.size, sha256: hash.digest("hex") };
  const index = packageIndex({ ...artifact, control, version, attempt: env.BUILD_RUN_ATTEMPT });
  return { version, artifact, index, release: repositoryRelease({ version, index, now: new Date() }) };
}

export async function main(env, operation) {
  if (env.ENABLE_UBUNTU_DEB_PUBLISH !== "true") throw new Error("Ubuntu package publication is not enabled.");
  if (!/^[a-z0-9]{3,24}$/.test(env.AZURE_STORAGE_ACCOUNT || "")) throw new Error("Invalid APT storage account.");
  if (!["publish", "refresh"].includes(operation)) throw new Error("Expected publish or refresh.");
  const inputs = operation === "publish" ? await buildInputs(env) : null;
  const publicKey = publicKeyFromEnv(env);
  await withAptSigner(env, async ({ sign, verify, publicKeyring }) => {
    const token = storageToken(env);
    const store = aptBlobStore(env.AZURE_STORAGE_ACCOUNT, token);
    const privateStore = blobStore(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token);
    const currentVersion = async () => {
      const current = await privateStore.getManifest();
      if (!current) throw new Error("Private AppImage release is missing.");
      return readManifest(current.bytes, publicKey).version;
    };
    if (operation === "refresh") {
      await refreshRepository({ store, sign, verify, currentVersion, now: new Date() });
      console.log("Refreshed signed APT metadata.");
      return;
    }
    const isCurrent = async () => {
      if (!await hasCurrentDesktopInputs(env.GITHUB_REPOSITORY, env.GITHUB_SHA, env.GITHUB_TOKEN)) return false;
      return await currentVersion() === inputs.version;
    };
    const result = await publishRepository({ ...inputs, store, sign, verify, publicKeyring, isCurrent,
      allowBootstrap: env.BLOCKTALK_APT_ALLOW_BOOTSTRAP === "true" });
    console.log(result === "published" ? `Published Ubuntu package ${inputs.version}; public keyring: apt/keys/${createHash("sha256").update(publicKeyring).digest("hex")}.gpg` : "Skipped stale Ubuntu package release.");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
