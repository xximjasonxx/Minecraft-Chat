import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { desktopReleaseInputs, isDesktopReleaseInput } from "./desktop-release-inputs.mjs";

const read = (file) => readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
const desktop = read("publish-linux-appimage.yml");
const website = read("publish-public-website.yml");
const infrastructure = read("deploy-infrastructure.yml");
const aptRefresh = read("refresh-apt-repository.yml");
function pushPaths(workflow) {
  const section = /(?:^|\n)  push:\n([\s\S]*?)(?=\n  [a-z_]+:|\n\S)/.exec(workflow)?.[1];
  assert.ok(section);
  return [...section.matchAll(/^      - '([^']+)'$/gm)].map((match) => match[1]);
}
const matches = (patterns, path) => patterns.some((pattern) => matchesGlob(path, pattern));

test("packaged app and companion paths trigger desktop releases; infrastructure and website alone do not", () => {
  const paths = pushPaths(desktop);
  assert.deepEqual(paths, desktopReleaseInputs);
  for (const file of ["electron/main.cjs", "native-host/src/main.rs", "browser-extension/content.js", "src/App.tsx", "server/index.ts",
    "public/sw.js", "assets/blocktalk.png", "scripts/build-electron.mjs", "scripts/electron-before-pack.cjs",
    "scripts/publish-linux-update.mjs", "package.json", "package-lock.json", "index.html"]) {
    assert.ok(matches(paths, file), file);
  }
  for (const file of ["infra/main.bicep", ".github/workflows/deploy-infrastructure.yml",
    "scripts/publish-public-linux.mjs", ".github/workflows/publish-public-website.yml", "docs/linux-public-download.md"]) {
    assert.equal(matches(paths, file), false, file);
  }
  assert.match(desktop, /group: linux-appimage-stable/);
  assert.doesNotMatch(desktop, /node scripts\/publish-public-linux\.mjs/);
  assert.match(desktop, /npm test/);
  assert.match(desktop, /cargo test --locked --manifest-path native-host\/Cargo\.toml/);
  const build = desktop.split("\n  build:\n")[1]?.split("\n  publish:\n")[0];
  assert.ok(build);
  assert.doesNotMatch(build, /id-token: write|BLOCKTALK_UPDATE_PRIVATE_KEY|azure\/login/);
  assert.match(desktop, /needs: build/);
  assert.match(desktop, /actions\/upload-artifact@/);
  assert.match(desktop, /actions\/download-artifact@/);
  assert.match(desktop, /node scripts\/publish-linux-update\.mjs check/);
  const publisher = desktop.split("\n  publish:\n")[1];
  assert.ok(publisher.indexOf("node scripts/publish-linux-update.mjs check") < publisher.indexOf("azure/login@"));
  assert.ok(publisher.indexOf("node scripts/publish-linux-update.mjs check") < publisher.indexOf("BLOCKTALK_UPDATE_PRIVATE_KEY:"));
  const checkStep = publisher.split("- name: Verify release inputs against current main")[1].split("- name:")[0];
  assert.doesNotMatch(checkStep, /^\s*(?:if|continue-on-error):/m);
  assert.match(publisher, /BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: release\/blocktalk-update-public\.pem/);
  assert.ok(isDesktopReleaseInput("server/.hidden.ts"));
  assert.ok(isDesktopReleaseInput(".npmrc"));
});

test("website source and shared release logic trigger website updates, and desktop completions reconcile the feed", () => {
  const paths = pushPaths(website);
  assert.ok(matches(paths, "scripts/publish-public-linux.mjs"));
  assert.ok(matches(paths, "scripts/publish-linux-update.mjs"));
  assert.equal(matches(paths, "infra/main.bicep"), false);
  assert.match(website, /workflows: \['Publish Linux AppImage'\]/);
  assert.match(website, /types: \[completed\]/);
  assert.match(website, /workflow_run\.event == 'push'/);
  assert.match(website, /workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(website, /workflow_dispatch:/);
  assert.match(website, /ref: main/);
  assert.match(website, /group: linux-public-website/);
  assert.match(website, /environment: blocktalk-public-website/);
  assert.match(website, /node scripts\/publish-public-linux\.mjs/);
});

test("infrastructure changes never automatically apply", () => {
  assert.match(infrastructure, /workflow_dispatch:/);
  assert.doesNotMatch(infrastructure, /^  (?:push|workflow_run|schedule):/m);
  assert.match(infrastructure, /environment: blocktalk-infrastructure/);
  assert.match(infrastructure, /needs: preview/);
  assert.match(infrastructure, /inputs\.action == 'deploy' && inputs\.confirmation == 'DEPLOY'/);
  assert.match(infrastructure, /group: blocktalk-infrastructure/);
});

test("Ubuntu publishing and expiry renewal are opt-in and isolate release signing", () => {
  const build = desktop.split("\n  build:\n")[1]?.split("\n  build-deb:\n")[0];
  const debBuild = desktop.split("\n  build-deb:\n")[1]?.split("\n  publish:\n")[0];
  const debPublisher = desktop.split("\n  publish-deb:\n")[1];
  assert.ok(build && debBuild && debPublisher);
  assert.match(debBuild, /vars\.ENABLE_UBUNTU_DEB_PUBLISH == 'true'/);
  assert.match(debBuild, /-c\.deb\.packageName=blocktalk-desktop/);
  assert.match(debBuild, /blocktalk-v\$\{RELEASE_VERSION%\.0\}\.deb/);
  assert.match(debBuild, /needs\.build\.outputs\.version/);
  assert.match(debBuild, /docker run --rm --network none[\s\S]*ubuntu:22\.04@sha256:[0-9a-f]{64} \/guardian <\/dev\/null/);
  assert.match(debBuild, /cmp - native-host\/target\/release\/blocktalk-minecraft-guardian/);
  const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const dependencies = packageJson.build.deb.depends;
  for (const dependency of ["libgbm1", "libasound2t64 | libasound2", "packagekit"]) {
    assert.ok(dependencies.includes(dependency), dependency);
  }
  assert.doesNotMatch(build + debBuild, /BLOCKTALK_APT_SIGNING_KEY|BLOCKTALK_APT_SIGNING_PASSPHRASE/);
  assert.match(debPublisher, /vars\.ENABLE_UBUNTU_DEB_PUBLISH == 'true'/);
  assert.match(debPublisher, /needs: \[build, build-deb, publish\]/);
  assert.ok(debPublisher.indexOf("Check APT release configuration") < debPublisher.indexOf("azure/login@"));
  assert.match(debPublisher, /environment: blocktalk-apt-release/);
  assert.match(aptRefresh, /vars\.ENABLE_UBUNTU_DEB_PUBLISH == 'true'/);
  assert.match(aptRefresh, /group: linux-apt-stable/);
  assert.ok(aptRefresh.indexOf("Check APT release configuration") < aptRefresh.indexOf("azure/login@"));
});
