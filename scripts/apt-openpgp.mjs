import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

function command(program, args, input, description) {
  const env = { ...process.env };
  delete env.BLOCKTALK_APT_SIGNING_KEY;
  delete env.BLOCKTALK_APT_SIGNING_PASSPHRASE;
  delete env.GITHUB_TOKEN;
  try {
    return execFileSync(program, args, { input, env, timeout: 60_000,
      stdio: ["pipe", "pipe", "pipe"], maxBuffer: 2 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`${description} failed${Number.isInteger(error.status) ? ` (exit ${error.status})` : ""}.`);
  }
}

export function inspectKeyListing(listing) {
  const keys = [];
  let pending;
  for (const line of listing.split("\n")) {
    const fields = line.split(":");
    if (["pub", "sub", "sec", "ssb"].includes(fields[0])) {
      pending = { type: fields[0], validity: fields[1], capabilities: fields[11], token: fields[14] };
      keys.push(pending);
    } else if (fields[0] === "fpr" && pending && !pending.fingerprint) {
      pending.fingerprint = fields[9];
    }
  }
  if (keys.some((key) => !/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(key.fingerprint || ""))) {
    throw new Error("OpenPGP key listing is missing a valid fingerprint.");
  }
  return keys;
}

export async function withAptSigner(env, callback) {
  const { BLOCKTALK_APT_PUBLIC_KEY: publicKey, BLOCKTALK_APT_SIGNING_KEY: signingKey,
    BLOCKTALK_APT_SIGNING_PASSPHRASE: passphrase, BLOCKTALK_APT_TRUSTED_FINGERPRINTS: trustedValue,
    BLOCKTALK_APT_SIGNING_SUBKEY_FINGERPRINT: subkeyFingerprint } = env;
  const trusted = typeof trustedValue === "string" ? trustedValue.split(",") : [];
  if (typeof publicKey !== "string" || !publicKey.startsWith("-----BEGIN PGP PUBLIC KEY BLOCK-----")
      || publicKey.length > 262144 || typeof signingKey !== "string"
      || !signingKey.startsWith("-----BEGIN PGP PRIVATE KEY BLOCK-----") || signingKey.length > 262144
      || typeof passphrase !== "string" || !passphrase || /[\r\n]/.test(passphrase)
      || !trusted.length || trusted.some((value) => !/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(value))
      || new Set(trusted).size !== trusted.length
      || !/^(?:[A-F0-9]{40}|[A-F0-9]{64})$/.test(subkeyFingerprint || "")) {
    throw new Error("APT public keys, trusted fingerprints, signing subkey and passphrase must be configured.");
  }

  const home = await mkdtemp(join(tmpdir(), "blocktalk-apt-sign-"));
  const gpg = ["--no-options", "--batch", "--no-tty", "--homedir", home];
  const run = (args, input, description) => command("gpg", [...gpg, ...args], input, description);
  try {
    run(["--import"], publicKey, "APT public key import");
    run(["--import"], signingKey, "APT signing subkey import");
    const publicListing = inspectKeyListing(run(["--with-colons", "--list-keys"], undefined, "APT public key inspection").toString("utf8"));
    const primaries = publicListing.filter((key) => key.type === "pub").map((key) => key.fingerprint);
    if (primaries.length !== trusted.length || primaries.some((fingerprint) => !trusted.includes(fingerprint))
        || publicListing.some((key) => ["r", "e", "d"].includes(key.validity))) {
      throw new Error("APT public key fingerprints do not match the configured trust set.");
    }
    const secretListing = inspectKeyListing(run(["--with-colons", "--list-secret-keys"], undefined, "APT secret key inspection").toString("utf8"));
    const secretPrimaries = secretListing.filter((key) => key.type === "sec");
    const secretSubkeys = secretListing.filter((key) => key.type === "ssb");
    if (secretPrimaries.length !== 1 || secretPrimaries[0].token !== "#" || !trusted.includes(secretPrimaries[0].fingerprint)
        || secretSubkeys.length !== 1 || secretSubkeys[0].fingerprint !== subkeyFingerprint
        || !secretSubkeys[0].capabilities.includes("s") || ["r", "e", "d"].includes(secretSubkeys[0].validity)) {
      throw new Error("APT signer must contain only an offline-primary stub and the configured usable signing subkey.");
    }
    const keyring = join(home, "trusted.gpg");
    const publicKeyring = run(["--export", ...trusted], undefined, "APT public key export");
    if (!publicKeyring.length) throw new Error("APT public key export was empty.");
    await writeFile(keyring, publicKeyring, { mode: 0o600 });
    const verify = async (bytes) => {
      const signedFile = join(home, "in-release");
      await writeFile(signedFile, bytes, { mode: 0o600 });
      return command("gpgv", ["--keyring", keyring, "--output", "-", signedFile], undefined, "APT release verification").toString("utf8");
    };
    const sign = async (bytes) => {
      const inputFile = join(home, "release");
      await writeFile(inputFile, bytes, { mode: 0o600 });
      return run(["--pinentry-mode", "loopback", "--passphrase-fd", "0", "--local-user", `${subkeyFingerprint}!`,
        "--armor", "--clearsign", "--output", "-", inputFile], `${passphrase}\n`, "APT release signing");
    };
    return await callback({ sign, verify, publicKeyring });
  } finally {
    const stopped = spawnSync("gpgconf", ["--homedir", home, "--kill", "gpg-agent"], { stdio: "ignore" });
    await rm(home, { recursive: true, force: true });
    if (stopped.error || stopped.status !== 0) throw new Error("Unable to stop the temporary APT signing agent.");
  }
}
