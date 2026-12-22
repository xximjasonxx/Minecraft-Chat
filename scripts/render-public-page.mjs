import { createHash } from "node:crypto";

export function renderPublicPage(envelope, key, release, deb) {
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
