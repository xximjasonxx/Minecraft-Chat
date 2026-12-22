const { createPublicKey } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { validateOrigin } = require("../electron/cloud.cjs");

async function publicKey() {
  const file = process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE;
  if (!file) throw new Error("BLOCKTALK_UPDATE_PUBLIC_KEY_FILE is required for Linux packaging.");
  const pem = await readFile(file, "utf8");
  if (pem.length > 16384 || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(pem)) {
    throw new Error("The Linux update key must be an Ed25519 public key in SPKI PEM format.");
  }
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("The Linux update key must be Ed25519.");
  return key.export({ type: "spki", format: "pem" });
}

function trustedOrigin() {
  try {
    if (!process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN) throw new Error();
    return validateOrigin(process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN);
  } catch {
    throw new Error("BLOCKTALK_TRUSTED_BACKEND_ORIGIN must be a trusted HTTPS origin for Linux packaging.");
  }
}

function downloadOrigin() {
  try {
    if (!process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN) throw new Error();
    return validateOrigin(process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN);
  } catch {
    throw new Error("BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN must be a trusted HTTPS origin for Linux packaging.");
  }
}

exports.beforePack = async (context) => {
  if (context.electronPlatformName === "linux") {
    await publicKey();
    trustedOrigin();
    downloadOrigin();
  }
};

exports.afterPack = async (context) => {
  if (context.electronPlatformName === "linux") {
    await writeFile(join(context.appOutDir, "resources", "blocktalk-update-public-key.pem"), await publicKey());
    await writeFile(join(context.appOutDir, "resources", "blocktalk-update-config.json"),
      JSON.stringify({ origin: trustedOrigin(), downloadOrigin: downloadOrigin() }));
  }
};
