import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { desktopReleaseInputs, isDesktopReleaseInput } from "./desktop-release-inputs.mjs";

const read = (file) => readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
const desktop = read("publish-linux-appimage.yml");
const website = read("publish-public-website.yml");
const infrastructure = read("deploy-infrastructure.yml");
function pushSection(workflow) {
  const section = /(?:^|\n)  push:\n([\s\S]*?)(?=\n  [a-z_]+:|\n\S)/.exec(workflow)?.[1];
  assert.ok(section);
  return section;
}
const pushPaths = (workflow) => [...pushSection(workflow).matchAll(/^      - '([^']+)'$/gm)].map((match) => match[1]);
const matches = (patterns, path) => patterns.some((pattern) => matchesGlob(path, pattern));

test("every main push triggers the desktop workflow without path filters", () => {
  assert.match(pushSection(desktop), /^\s*branches: \[main\]\s*$/);
  assert.doesNotMatch(pushSection(desktop), /^\s*paths(?:-ignore)?:/m);
  assert.match(desktop, /group: linux-appimage-stable/);
  assert.match(desktop, /node scripts\/publish-public-linux\.mjs stage-deb/);
  assert.match(desktop, /npm test/);
  assert.match(desktop, /cargo test --locked --manifest-path native-host\/Cargo\.toml/);
  const build = desktop.split("\n  build:\n")[1]?.split("\n  publish:\n")[0];
  assert.ok(build);
  assert.doesNotMatch(build, /id-token: write|BLOCKTALK_UPDATE_PRIVATE_KEY|azure\/login/);
  assert.match(desktop, /needs: \[build, build-deb\]/);
  assert.match(desktop, /actions\/upload-artifact@/);
  assert.match(desktop, /actions\/download-artifact@/);
  assert.match(desktop, /node scripts\/publish-linux-update\.mjs check/);
  const publisher = desktop.split("\n  publish:\n")[1];
  assert.ok(publisher.indexOf("node scripts/publish-linux-update.mjs check") < publisher.indexOf("azure/login@"));
  assert.ok(publisher.indexOf("node scripts/publish-linux-update.mjs check") < publisher.indexOf("BLOCKTALK_UPDATE_PRIVATE_KEY:"));
  const checkStep = publisher.split("- name: Verify release inputs against current main")[1].split("- name:")[0];
  assert.doesNotMatch(checkStep, /^\s*(?:if|continue-on-error):/m);
  assert.match(publisher, /BLOCKTALK_UPDATE_PUBLIC_KEY_FILE: release\/blocktalk-update-public\.pem/);
});

test("stale-input checks distinguish desktop inputs from unrelated main changes", () => {
  for (const file of ["electron/main.cjs", "native-host/src/main.rs", "browser-extension/content.js", "src/App.tsx", "server/index.ts",
    "public/sw.js", "assets/blocktalk.png", "scripts/build-electron.mjs", "scripts/electron-before-pack.cjs",
    "scripts/publish-linux-update.mjs", "scripts/publish-public-linux.mjs", "package.json", "package-lock.json", "index.html"]) {
    assert.ok(isDesktopReleaseInput(file), file);
    assert.ok(matches(desktopReleaseInputs, file), file);
  }
  for (const file of ["infra/main.bicep", ".github/workflows/deploy-infrastructure.yml",
    ".github/workflows/publish-public-website.yml", "docs/linux-public-download.md"]) {
    assert.equal(isDesktopReleaseInput(file), false, file);
  }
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

test("both packages are required before isolated signing and private feed promotion", () => {
  const build = desktop.split("\n  build:\n")[1]?.split("\n  build-deb:\n")[0];
  const debBuild = desktop.split("\n  build-deb:\n")[1]?.split("\n  publish:\n")[0];
  const publisher = desktop.split("\n  publish:\n")[1];
  assert.ok(build && debBuild && publisher);
  assert.doesNotMatch(desktop, /ENABLE_UBUNTU_DEB_PUBLISH|BLOCKTALK_APT_|AZURE_APT_/);
  assert.match(debBuild, /-c\.deb\.packageName=blocktalk-desktop/);
  assert.match(debBuild, /blocktalk-v\$\{RELEASE_VERSION%\.0\}\.deb/);
  assert.match(debBuild, /needs\.build\.outputs\.version/);
  assert.match(debBuild, /docker run --rm --network none[\s\S]*ubuntu:22\.04@sha256:[0-9a-f]{64} \/guardian <\/dev\/null/);
  assert.match(debBuild, /cmp - native-host\/target\/release\/blocktalk-minecraft-guardian/);
  assert.doesNotMatch(build + debBuild, /BLOCKTALK_UPDATE_PRIVATE_KEY|id-token: write|azure\/login/);
  assert.match(build, /BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN: \$\{\{ vars\.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN \}\}/);
  assert.match(debBuild, /BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN: \$\{\{ needs\.build\.outputs\.download_origin \}\}/);
  assert.match(build, /"BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN"/);
  assert.match(build, /u\.protocol !== "https:" \|\| u\.origin !== e\.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN/);
  assert.ok(publisher.indexOf("node scripts/publish-public-linux.mjs stage-deb") < publisher.indexOf("node scripts/publish-linux-update.mjs publish"));
  assert.match(publisher, /client-id: \$\{\{ secrets\.AZURE_CLIENT_ID \}\}/);
  assert.match(publisher, /name: linux-deb-\$\{\{ needs\.build\.outputs\.attempt \}\}/);
});
