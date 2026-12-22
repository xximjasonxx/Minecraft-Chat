import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { blobStore, compareVersions, hasCurrentDesktopInputs, keysFromEnv, readManifest, releaseFromRun, signedEnvelope } from "./publish-linux-update.mjs";

function releaseFromEnvelope(bytes, key) {
  if (bytes.length > 64 * 1024) throw new Error("Release manifest is too large.");
  const release = readManifest(bytes, key);
  if (!/^Blocktalk-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-attempt-[1-9]\d*\.AppImage$/.test(release.artifact)
    || !release.artifact.startsWith(`Blocktalk-${release.version}-attempt-`)
    || !Number.isSafeInteger(release.size) || release.size <= 0 || release.size > 2 * 1024 ** 3
    || typeof release.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(release.sha256)) {
    throw new Error("Invalid release metadata.");
  }
  return release;
}

function debFromEnvelope(bytes, key, release) {
  if (!bytes || bytes.length > 64 * 1024) throw new Error("Ubuntu package manifest is missing or too large.");
  const descriptor = readManifest(bytes, key);
  const deb = descriptor.deb;
  const name = `blocktalk-v${release.version.replace(/\.0$/, "")}.deb`;
  if (descriptor.version !== release.version || descriptor.artifact !== release.artifact
      || !release.version.endsWith(".0") || !deb || deb.artifact !== name
      || !Number.isSafeInteger(deb.size) || deb.size <= 0 || deb.size > 2 * 1024 ** 3
      || typeof deb.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(deb.sha256)) {
    throw new Error("Ubuntu package manifest does not match the release.");
  }
  return deb;
}

export async function stageDeb({ store, release, deb, file, privateKey, publicKey, directory, isCurrent }) {
  const bytes = signedEnvelope({ version: release.version, channel: "stable", platform: "linux", artifact: release.artifact, deb }, privateKey);
  debFromEnvelope(bytes, publicKey, release);
  if (!await isCurrent()) throw new Error("Main no longer matches the built desktop inputs.");
  const prefix = `stable/linux/deb/${release.artifact}/`;
  const manifestFile = join(directory, "deb-manifest.json");
  await writeFile(manifestFile, bytes, { mode: 0o600 });
  await store.putArtifact(prefix + deb.artifact, file, deb.size, deb.sha256);
  await store.putArtifact(prefix + "manifest.json", manifestFile, bytes.length, createHash("sha256").update(bytes).digest("hex"));
  if (!await isCurrent()) throw new Error("Main changed while staging the Ubuntu package.");
}

export function renderPage(envelope, key, debEnvelope) {
  const release = releaseFromEnvelope(envelope, key);
  const deb = debFromEnvelope(debEnvelope, key, release);
  return Buffer.from(`<!doctype html>
<!-- signed-release:${envelope.toString("base64")} -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Download Blocktalk for Linux</title>
<style>
  :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #10191b; color: #f4f4e9; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #10191b; }
  a { color: #b7ee99; text-underline-offset: .2em; }
  a:focus-visible { outline: 3px solid #fff3a7; outline-offset: 4px; }
  .wrap { width: min(1120px, calc(100% - 48px)); margin: 0 auto; }
  .topbar { min-height: 82px; display: flex; align-items: center; justify-content: space-between; gap: 20px; }
  .brand { display: flex; align-items: center; gap: 12px; color: #fff; font-weight: 850; font-size: 1.15rem; letter-spacing: -.04em; }
  .brand-mark { width: 35px; height: 35px; display: grid; place-items: center; background: #b4ed94; color: #163024; border: 3px solid #e3ffd3; box-shadow: 4px 4px 0 #355d42; font-size: 1.1rem; }
  .top-label, .eyebrow, .section-kicker { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-weight: 700; font-size: .73rem; letter-spacing: .13em; text-transform: uppercase; }
  .top-label { color: #b2c2b9; }
  .hero { border: 1px solid #446157; background: #182b29; box-shadow: 8px 8px 0 #080f10; display: grid; grid-template-columns: 1.05fr .95fr; overflow: hidden; }
  .hero-copy { padding: clamp(32px, 5vw, 64px); position: relative; z-index: 1; }
  .eyebrow { color: #b7ee99; display: flex; align-items: center; gap: 9px; }
  .eyebrow::before { content: ""; width: 9px; height: 9px; background: #b7ee99; box-shadow: 0 0 0 3px #385443; }
  h1 { font-size: clamp(2.7rem, 5vw, 4.7rem); line-height: .98; letter-spacing: -.065em; margin: 25px 0 18px; max-width: 10ch; }
  h1 span { display: block; color: #b7ee99; }
  .lead { max-width: 40ch; color: #d3dfd4; line-height: 1.65; margin: 0 0 28px; }
  .download { display: inline-flex; align-items: center; justify-content: center; gap: 14px; padding: 16px 22px; background: #b7ee99; border: 2px solid #d6ffbf; box-shadow: 5px 5px 0 #426a45; color: #142a1b; text-decoration: none; font-weight: 850; }
  .download:hover { background: #d0f9ba; }
  .download-arrow { font-size: 1.2rem; line-height: 1; }
  .release-meta { color: #c6d6c9; font-size: .87rem; line-height: 1.6; margin: 19px 0 0; }
  .release-meta strong { color: #fff; }
  .scene { position: relative; min-height: 430px; overflow: hidden; background: linear-gradient(#365c60 0%, #719486 67%, #aec698 100%); }
  .scene::before, .scene::after { content: ""; position: absolute; width: 82px; height: 16px; background: #d8e8d1; box-shadow: 16px -16px 0 #d8e8d1, 48px -16px 0 #d8e8d1, 80px 0 0 #d8e8d1; opacity: .8; }
  .scene::before { top: 17%; left: 12%; }
  .scene::after { top: 31%; right: 3%; transform: scale(.65); }
  .sun { position: absolute; right: 17%; top: 13%; width: 66px; height: 66px; background: #f7e8a9; box-shadow: 0 0 0 9px #f7e8a929; }
  .ridge { position: absolute; inset: auto -5% 0; height: 53%; background: #466d58; clip-path: polygon(0 41%, 12% 41%, 12% 29%, 24% 29%, 24% 42%, 36% 42%, 36% 17%, 48% 17%, 48% 30%, 59% 30%, 59% 42%, 69% 42%, 69% 24%, 82% 24%, 82% 38%, 100% 38%, 100% 100%, 0 100%); }
  .ground { position: absolute; inset: auto 0 0; height: 24%; background: #355340; border-top: 16px solid #83b77b; }
  .ground::after { content: ""; position: absolute; top: 25px; left: 15%; width: 22px; height: 12px; background: #587859; box-shadow: 87px 26px 0 #587859, 195px 2px 0 #587859, 320px 36px 0 #587859; }
  .cube { position: absolute; width: 170px; height: 170px; left: 50%; top: 42%; transform: translate(-50%, -22%); filter: drop-shadow(12px 16px 0 #1b302c66); }
  .cube-top, .cube-left, .cube-right { position: absolute; inset: 0; }
  .cube-top { background: #d4efad; clip-path: polygon(50% 0, 100% 25%, 50% 50%, 0 25%); }
  .cube-left { background: #6ea86c; clip-path: polygon(0 25%, 50% 50%, 50% 100%, 0 75%); }
  .cube-right { background: #4a8059; clip-path: polygon(50% 50%, 100% 25%, 100% 75%, 50% 100%); }
  .scene-note { position: absolute; right: 20px; bottom: 20px; color: #e4f2dc; font: 700 .68rem ui-monospace, monospace; letter-spacing: .12em; }
  .content { padding: 76px 0 88px; }
  .section-kicker { color: #a7dc91; margin: 0 0 10px; }
  h2 { font-size: clamp(1.8rem, 3vw, 2.5rem); letter-spacing: -.04em; margin: 0; }
  .section-intro { color: #b8c9bd; line-height: 1.6; margin: 10px 0 28px; }
  .steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; list-style: none; padding: 0; margin: 0; counter-reset: step; }
  .steps li { counter-increment: step; background: #1b2928; border: 1px solid #3b5049; padding: 24px; min-width: 0; }
  .steps li::before { content: "0" counter(step); color: #b7ee99; font: 700 .8rem ui-monospace, monospace; }
  .steps h3 { font-size: 1.08rem; margin: 20px 0 9px; }
  .steps p { color: #c6d5ca; line-height: 1.6; margin: 0; font-size: .92rem; }
  code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
  .steps code { color: #e8f8dd; }
  .verify { margin-top: 48px; display: grid; grid-template-columns: .8fr 1.2fr; gap: 30px; border-top: 1px solid #43584e; padding-top: 36px; }
  .verify-copy { color: #c6d5ca; line-height: 1.6; font-size: .92rem; }
  .verify-copy p:first-child { margin-top: 0; }
  .fingerprints { display: grid; gap: 16px; margin: 0; }
  .fingerprints dt { color: #a7dc91; font: 700 .7rem ui-monospace, monospace; text-transform: uppercase; letter-spacing: .1em; margin-bottom: 6px; }
  .fingerprints dd { margin: 0; color: #e6eee5; font-size: .83rem; line-height: 1.6; }
  footer { border-top: 1px solid #34463e; color: #9fb3a5; font-size: .8rem; padding: 22px 0 30px; }
  footer .wrap { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  @media (max-width: 740px) { .wrap { width: min(100% - 32px, 560px); } .hero { grid-template-columns: 1fr; } .hero-copy { padding: 32px 26px 38px; } .scene { min-height: 280px; } .cube { width: 135px; height: 135px; } .steps, .verify { grid-template-columns: 1fr; } .content { padding: 56px 0 64px; } .steps li { padding: 20px; } .steps h3 { margin-top: 12px; } .verify { gap: 18px; } }
  @media (max-width: 360px) { .top-label { display: none; } h1 { font-size: 2.45rem; } .download { width: 100%; } }
</style>
</head>
<body>
<header class="wrap topbar"><div class="brand"><span class="brand-mark" aria-hidden="true">B</span> blocktalk</div><span class="top-label">A little more connected</span></header>
<main class="wrap">
  <section class="hero" aria-labelledby="download-title">
    <div class="hero-copy">
      <p class="eyebrow">Built for your next adventure</p>
      <h1 id="download-title">Download Blocktalk <span>for Linux.</span></h1>
      <p class="lead">Bring the conversation along. Download the Linux app and get ready to connect, one block at a time.</p>
      <a class="download" href="/releases/${deb.artifact}"><span class="download-arrow" aria-hidden="true">↓</span> Download for Ubuntu (.deb)</a>
      <p class="release-meta"><strong>Version ${release.version}</strong> &nbsp;·&nbsp; Linux x86-64<br>${deb.size.toLocaleString("en-US")} bytes &nbsp;·&nbsp; <a href="/releases/${release.artifact}">Download AppImage instead</a></p>
    </div>
    <div class="scene" aria-hidden="true"><div class="sun"></div><div class="ridge"></div><div class="ground"></div><div class="cube"><div class="cube-top"></div><div class="cube-left"></div><div class="cube-right"></div></div><div class="scene-note">A WORLD OF CONVERSATION</div></div>
  </section>
  <section class="content" aria-labelledby="steps-title">
    <p class="section-kicker">01 / Getting started</p>
    <h2 id="steps-title">Three steps to get going.</h2>
    <p class="section-intro">Download, verify, and install the package.</p>
    <ol class="steps">
      <li><h3>Download the app</h3><p>Save the Ubuntu x86-64 package to your computer.</p></li>
      <li><h3>Verify your download</h3><p>Verify the signed manifest as described below, then compare <code>sha256sum ${deb.artifact}</code> with its signed hash.</p></li>
      <li><h3>Install</h3><p>Open the verified package in your software installer, or run <code>sudo apt install ./${deb.artifact}</code>.</p></li>
    </ol>
    <div class="verify">
      <div><p class="section-kicker">02 / Verify before opening</p><h2>Trust, then launch.</h2></div>
      <div class="verify-copy">
        <p>Obtain the release Ed25519 public key from the Blocktalk maintainer through a separate trusted channel. Neither the hashes nor the key fingerprint on this page is independent proof of authenticity. With that trusted key saved as <code>blocktalk-public.pem</code>, download the signed package manifest and run:</p>
        <p><code>jq -r .payload ${deb.artifact}.manifest.json | base64 -d &gt; payload.json<br>jq -r .signature ${deb.artifact}.manifest.json | base64 -d &gt; signature.bin<br>openssl pkeyutl -verify -pubin -inkey blocktalk-public.pem -rawin -in payload.json -sigfile signature.bin<br>jq '{version, deb}' payload.json<br>wc -c &lt; ${deb.artifact}<br>sha256sum ${deb.artifact}</code></p>
        <p>For the AppImage, download its signed manifest and verify it with the same independently obtained key. You can also compare its SHA-256 with a hash obtained from the maintainer through a separate trusted channel:</p>
        <p><code>jq -r .payload ${release.artifact}.manifest.json | base64 -d &gt; payload.json<br>jq -r .signature ${release.artifact}.manifest.json | base64 -d &gt; signature.bin<br>openssl pkeyutl -verify -pubin -inkey blocktalk-public.pem -rawin -in payload.json -sigfile signature.bin<br>jq '{version, artifact, size, sha256}' payload.json<br>wc -c &lt; ${release.artifact}<br>sha256sum ${release.artifact}</code></p>
        <p>For either download, proceed only if OpenSSL reports a successful signature and the signed artifact name, size and SHA-256 match your download. A valid signature alone does not establish that a release is current; check the version through a separate trusted channel.</p>
        <p>After verifying the Ubuntu package, install it using your software installer or <code>sudo apt install ./${deb.artifact}</code>.</p>
        <p>After verifying the AppImage, run <code>chmod +x ${release.artifact}</code> to make it executable, then open it.</p>
        <dl class="fingerprints">
          <div><dt>Ubuntu package SHA-256 reported by this page</dt><dd><code>${deb.sha256}</code></dd></div>
          <div><dt>AppImage SHA-256 reported by this page</dt><dd><code>${release.sha256}</code></dd></div>
          <div><dt>Release signing key SPKI SHA-256 fingerprint</dt><dd><code>${createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex")}</code></dd></div>
        </dl>
        <p><a href="/releases/${deb.artifact}.manifest.json">Download signed package manifest</a> · <a href="/releases/${release.artifact}.manifest.json">Download signed AppImage manifest</a></p>
      </div>
    </div>
  </section>
</main>
<footer><div class="wrap"><span>BLOCKTALK &nbsp; / &nbsp; LINUX DOWNLOAD</span><span>Made for conversations worth keeping.</span></div></footer>
</body>
</html>
`, "utf8");
}

export async function publishPublic({ privateStore, publicStore, publicKey, directory }) {
  let downloadedEnvelope;
  let downloadedDebEnvelope;
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await privateStore.getManifest();
    if (!current) throw new Error("Private release manifest is missing.");
    const release = releaseFromEnvelope(current.bytes, publicKey);
    const previous = await publicStore.getIndex();
    let alreadyCurrent = false;
    if (previous) {
      const match = /^<!doctype html>\n<!-- signed-release:([A-Za-z0-9+/]+={0,2}) -->\n/.exec(previous.bytes.toString("utf8"));
      if (!match) throw new Error("Existing public page is not a trusted release page.");
      const previousEnvelope = Buffer.from(match[1], "base64");
      if (previousEnvelope.toString("base64") !== match[1]) throw new Error("Invalid public page metadata.");
      const previousRelease = releaseFromEnvelope(previousEnvelope, publicKey);
      const order = compareVersions(release.version, previousRelease.version);
      if (order < 0) return "stale";
      if (order === 0) {
        if (!current.bytes.equals(previousEnvelope)) throw new Error("Public release conflicts with the private release at the same version.");
        alreadyCurrent = true;
      }
    }
    const debEnvelope = await privateStore.getDebManifest(release);
    const deb = debFromEnvelope(debEnvelope, publicKey, release);
    const page = renderPage(current.bytes, publicKey, debEnvelope);
    const file = join(directory, release.artifact);
    const debFile = join(directory, deb.artifact);
    if (!downloadedEnvelope?.equals(current.bytes)) {
      await privateStore.downloadArtifact(release, file);
      downloadedEnvelope = current.bytes;
    }
    if (!downloadedDebEnvelope?.equals(debEnvelope)) {
      await privateStore.downloadDeb(release, deb, debFile);
      downloadedDebEnvelope = debEnvelope;
    }
    await publicStore.putEnvelope(release, current.bytes);
    await publicStore.putEnvelope(deb, debEnvelope);
    await publicStore.putArtifact(release, file);
    await publicStore.putArtifact(deb, debFile);
    const refreshed = await privateStore.getManifest();
    if (!refreshed || !refreshed.bytes.equals(current.bytes)) continue;
    const refreshedDeb = await privateStore.getDebManifest(release);
    if (!refreshedDeb || !refreshedDeb.equals(debEnvelope)) throw new Error("Ubuntu package manifest changed during publication.");
    if (alreadyCurrent && previous.bytes.equals(page)) return "current";
    if (await publicStore.putIndex(page, previous?.etag)) return "published";
  }
  throw new Error("Release changed repeatedly; public website was not promoted.");
}

export function publicStores(account, container, token) {
  const privateStore = blobStore(account, container, token);
  const base = `https://${account}.blob.core.windows.net/`;
  const request = (containerName, path, options = {}) => fetch(base + [containerName, ...path.split("/")].map(encodeURIComponent).join("/"), {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(30 * 60 * 1000),
    headers: {
      authorization: `Bearer ${token}`,
      "x-ms-version": "2026-10-06",
      "x-ms-date": new Date().toUTCString(),
      ...options.headers,
    },
  });
  async function download(path, release, file) {
    const response = await request(container, path);
    if (!response.ok || !response.body) throw new Error(`Private artifact read failed: HTTP ${response.status}.`);
    const hash = createHash("sha256");
    let size = 0;
    const source = Readable.fromWeb(response.body);
    source.on("data", (chunk) => {
      size += chunk.length;
      hash.update(chunk);
      if (size > release.size) source.destroy(new Error("Private artifact exceeds its signed size."));
    });
    await pipeline(source, createWriteStream(file, { flags: "w", mode: 0o600 }));
    if (size !== release.size || hash.digest("hex") !== release.sha256) throw new Error("Private artifact integrity verification failed.");
  }
  return {
    privateStore: {
      getManifest: privateStore.getManifest,
      async downloadArtifact(release, file) {
        await download(`stable/linux/artifacts/${release.artifact}`, release, file);
      },
      async getDebManifest(release) {
        const response = await request(container, `stable/linux/deb/${release.artifact}/manifest.json`);
        if (!response.ok || !response.body) throw new Error(`Ubuntu package manifest read failed: HTTP ${response.status}.`);
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 64 * 1024) throw new Error("Ubuntu package manifest is too large.");
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      },
      async downloadDeb(release, deb, file) {
        await download(`stable/linux/deb/${release.artifact}/${deb.artifact}`, deb, file);
      },
    },
    publicStore: {
      async getIndex() {
        const response = await request("$web", "index.html");
        if (response.status === 404 && response.headers.get("x-ms-error-code") === "BlobNotFound") return null;
        if (!response.ok) throw new Error(`Public index read failed: HTTP ${response.status}.`);
        const etag = response.headers.get("etag");
        if (!etag) throw new Error("Public index lacks an ETag.");
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 128 * 1024) throw new Error("Public index is too large.");
        return { bytes, etag };
      },
      async putArtifact(release, file) {
        const { createReadStream } = await import("node:fs");
        const response = await request("$web", `releases/${release.artifact}`, {
          method: "PUT", duplex: "half",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "application/octet-stream",
            "content-length": String((await stat(file)).size), "if-none-match": "*",
          },
          body: createReadStream(file),
        });
        if (response.ok) return;
        if (response.status !== 409 && response.status !== 412) throw new Error(`Public artifact write failed: HTTP ${response.status}.`);
        const existing = await request("$web", `releases/${release.artifact}`);
        if (!existing.ok || !existing.body) throw new Error("Existing public artifact could not be verified.");
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of existing.body) {
          size += chunk.length;
          if (size > release.size) throw new Error("Existing public artifact is too large.");
          hash.update(chunk);
        }
        if (size !== release.size || hash.digest("hex") !== release.sha256) throw new Error("Existing public artifact conflicts with signed metadata.");
      },
      async putEnvelope(release, bytes) {
        const path = `releases/${release.artifact}.manifest.json`;
        const response = await request("$web", path, {
          method: "PUT",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "application/json",
            "content-length": String(bytes.length), "if-none-match": "*",
          },
          body: bytes,
        });
        if (response.ok) return;
        if (response.status !== 409 && response.status !== 412) throw new Error(`Public manifest write failed: HTTP ${response.status}.`);
        const existing = await request("$web", path);
        if (!existing.ok || !Buffer.from(await existing.arrayBuffer()).equals(bytes)) throw new Error("Existing public manifest conflicts with signed metadata.");
      },
      async putIndex(bytes, etag) {
        const response = await request("$web", "index.html", {
          method: "PUT",
          headers: {
            "x-ms-blob-type": "BlockBlob", "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store", "content-length": String(bytes.length),
            ...(etag ? { "if-match": etag } : { "if-none-match": "*" }),
          },
          body: bytes,
        });
        if (response.status === 409 || response.status === 412) return false;
        if (!response.ok) throw new Error(`Public index write failed: HTTP ${response.status}.`);
        return true;
      },
    },
  };
}

async function main() {
  const env = process.env;
  if (process.argv[2] === "stage-deb") {
    const keys = keysFromEnv(env);
    if (!env.BUILD_RUN_ATTEMPT) throw new Error("Successful build attempt is required.");
    const release = releaseFromRun(env.GITHUB_RUN_NUMBER, env.BUILD_RUN_ATTEMPT);
    if (BigInt(env.BUILD_RUN_ATTEMPT) > BigInt(env.GITHUB_RUN_ATTEMPT)
        || env.RELEASE_VERSION !== release.version || env.ARTIFACT_FILENAME !== release.artifact) {
      throw new Error("Ubuntu package release does not match the build.");
    }
    const buildKey = createPublicKey(await readFile("release/blocktalk-deb-update-public.pem"));
    if (!buildKey.export({ type: "spki", format: "der" }).equals(keys.publicKey.export({ type: "spki", format: "der" }))) {
      throw new Error("Ubuntu build public key does not match the signing key.");
    }
    const artifact = `blocktalk-v${release.version.replace(/\.0$/, "")}.deb`;
    const files = (await readdir("release")).filter((name) => name.endsWith(".deb"));
    if (files.length !== 1 || files[0] !== artifact) throw new Error("Expected exactly the versioned Ubuntu package.");
    const file = join("release", artifact);
    const info = await stat(file);
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > 2 * 1024 ** 3) throw new Error("Invalid Ubuntu package.");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const cleanEnv = { ...env };
    delete cleanEnv.BLOCKTALK_UPDATE_PRIVATE_KEY;
    delete cleanEnv.GITHUB_TOKEN;
    const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/", "--query", "accessToken", "--output", "tsv"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: cleanEnv }).trim();
    if (!token) throw new Error("Azure CLI did not return a Storage token.");
    const directory = await mkdtemp(join(tmpdir(), "blocktalk-deb-stage-"));
    try {
      await stageDeb({ store: blobStore(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token), release,
        deb: { artifact, size: info.size, sha256: hash.digest("hex") }, file, ...keys, directory,
        isCurrent: () => hasCurrentDesktopInputs(env.GITHUB_REPOSITORY, env.GITHUB_SHA, env.GITHUB_TOKEN) });
      console.log(`Staged signed Ubuntu package ${release.version}.`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    return;
  }
  if (process.argv[2]) throw new Error("Expected stage-deb or no argument.");
  if (!env.BLOCKTALK_UPDATE_PUBLIC_KEY || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(env.BLOCKTALK_UPDATE_PUBLIC_KEY)) {
    throw new Error("Release public key is required.");
  }
  const publicKey = createPublicKey(env.BLOCKTALK_UPDATE_PUBLIC_KEY);
  if (publicKey.asymmetricKeyType !== "ed25519") throw new Error("Invalid release public key.");
  const token = execFileSync("az", ["account", "get-access-token", "--resource", "https://storage.azure.com/", "--query", "accessToken", "--output", "tsv"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (!token) throw new Error("Azure CLI did not return a Storage token.");
  const stores = publicStores(env.AZURE_STORAGE_ACCOUNT, env.AZURE_STORAGE_CONTAINER, token);
  const directory = await mkdtemp(join(tmpdir(), "blocktalk-public-release-"));
  try {
    const result = await publishPublic({ ...stores, publicKey, directory });
    console.log(`Public website: ${result}.`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
