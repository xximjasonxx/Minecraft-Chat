import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDesktopReleaseInput } from "./desktop-release-inputs.mjs";
import { changedSince, checkMain, classifyChanges, previousSuccessfulPush } from "./release-routing.mjs";

const read = (file) => readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
const coordinator = read("publish-linux-appimage.yml");
const desktop = read("reusable-linux-appimage.yml");
const website = read("publish-public-website.yml");
const infrastructure = read("deploy-infrastructure.yml");

test("coordinator serializes all main pushes and orders reusable publishers", () => {
  assert.match(coordinator, /push:\n    branches: \[main\]/);
  assert.doesNotMatch(coordinator, /paths(?:-ignore)?:/);
  assert.match(coordinator, /queue: max/);
  assert.match(coordinator, /workflow_dispatch:/);
  assert.match(coordinator, /needs: \[route, desktop\]/);
  assert.match(coordinator, /always\(\) && !cancelled\(\)/);
  assert.match(coordinator, /needs\.desktop\.result == 'success'/);
  assert.match(coordinator, /needs\.route\.outputs\.desktop == 'false' && needs\.desktop\.result == 'skipped'/);
  assert.doesNotMatch(desktop + website, /^  (?:push|workflow_run|workflow_dispatch):/m);
  assert.match(desktop, /workflow_call:/);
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
  }
  for (const file of ["infra/main.bicep", ".github/workflows/deploy-infrastructure.yml",
    ".github/workflows/publish-public-website.yml", "scripts/render-public-page.mjs", "docs/linux-public-download.md"]) {
    assert.equal(isDesktopReleaseInput(file), false, file);
  }
  assert.ok(isDesktopReleaseInput("server/.hidden.ts"));
  assert.ok(isDesktopReleaseInput(".npmrc"));
  assert.ok(isDesktopReleaseInput("new-build-config.toml"));
  assert.ok(isDesktopReleaseInput("scripts/new-build-script.mjs"));
});

test("route desktop, website-only, combined and irrelevant changes", () => {
  assert.deepEqual(classifyChanges(["src/App.tsx"]), { desktop: true, website: true });
  assert.deepEqual(classifyChanges([".github/workflows/publish-public-website.yml"]), { desktop: false, website: true });
  assert.deepEqual(classifyChanges(["scripts/render-public-page.mjs"]), { desktop: false, website: true });
  assert.deepEqual(classifyChanges(["src/App.tsx", ".github/workflows/publish-public-website.yml"]), { desktop: true, website: true });
  assert.deepEqual(classifyChanges(["docs/workflows.md", "infra/main.bicep"]), { desktop: false, website: false });
  assert.match(website, /workflow_call:/);
  assert.match(website, /environment: blocktalk-public-website/);
  assert.match(website, /node scripts\/release-routing\.mjs check-main/);
  assert.match(website, /node scripts\/publish-public-linux\.mjs/);
  assert.match(website, /client-id: \$\{\{ secrets\.AZURE_WEBSITE_CLIENT_ID \}\}/);
  assert.doesNotMatch(coordinator, /secrets: inherit/);
});

test("website caller explicitly forwards its environment secret without desktop credentials", () => {
  const caller = coordinator.split("\n  website:\n")[1];
  assert.ok(caller);
  assert.match(caller, /AZURE_WEBSITE_CLIENT_ID: \$\{\{ secrets\.AZURE_WEBSITE_CLIENT_ID \}\}/);
  assert.match(caller, /AZURE_TENANT_ID: \$\{\{ secrets\.AZURE_TENANT_ID \}\}/);
  assert.doesNotMatch(caller, /secrets: inherit|BLOCKTALK_UPDATE_PRIVATE_KEY|secrets\.AZURE_CLIENT_ID/);
  const contract = website.split("\njobs:\n")[0];
  assert.match(contract, /AZURE_WEBSITE_CLIENT_ID:\n        required: true/);
  assert.match(website, /environment: blocktalk-public-website/);
  assert.match(website, /WEBSITE_CLIENT_ID: \$\{\{ secrets\.AZURE_WEBSITE_CLIENT_ID \}\}/);
  assert.match(website, /client-id: \$\{\{ secrets\.AZURE_WEBSITE_CLIENT_ID \}\}/);
  assert.match(website, /id-token: write/);
  assert.match(website, /if \(!e\[key\]\) throw new Error/);
});

test("routing uses the last successful earlier push and fails on API errors", async () => {
  const env = { GITHUB_REPOSITORY: "owner/repo", GITHUB_RUN_NUMBER: "9", GITHUB_TOKEN: "token" };
  const run = (number, sha) => ({ run_number: number, head_sha: sha, event: "push", head_branch: "main", conclusion: "success" });
  let url;
  const fetch = async (requested) => {
    url = requested;
    return Response.json({ workflow_runs: [run(10, "a".repeat(40)), run(7, "b".repeat(40))] });
  };
  assert.equal(await previousSuccessfulPush(env, fetch), "b".repeat(40));
  assert.match(url, /event=push&status=success/);
  assert.equal(await previousSuccessfulPush(env, async () => Response.json({ workflow_runs: [] })), null);
  let pages = 0;
  assert.equal(await previousSuccessfulPush(env, async () => {
    pages++;
    return Response.json({ workflow_runs: Array.from({ length: 100 }, () => run(10, "a".repeat(40))) });
  }), null);
  assert.equal(pages, 10);
  await assert.rejects(previousSuccessfulPush(env, async () => new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(previousSuccessfulPush(env, async () => Response.json({ workflow_runs: [{}] })), /Invalid/);
});

test("website revision must still be main", async () => {
  const env = { GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: "a".repeat(40), GITHUB_TOKEN: "token" };
  await checkMain(env, async () => Response.json({ object: { sha: env.GITHUB_SHA } }));
  await assert.rejects(checkMain(env, async () => Response.json({ object: { sha: "b".repeat(40) } })), /Main advanced/);
  await assert.rejects(checkMain(env, async () => new Response(null, { status: 500 })), /HTTP 500/);
});

test("routing includes changes across failed intermediate pushes, including deletes", () => {
  const directory = mkdtempSync(join(tmpdir(), "blocktalk-route-"));
  const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(directory, "README.md"), "one");
    writeFileSync(join(directory, "desktop.txt"), "one");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    git("rm", "-q", "desktop.txt");
    git("commit", "-qm", "failed desktop push");
    writeFileSync(join(directory, "README.md"), "two");
    git("add", ".");
    git("commit", "-qm", "later documentation push");
    const head = git("rev-parse", "HEAD");
    assert.deepEqual(classifyChanges(changedSince(base, head, directory)), { desktop: true, website: true });
    assert.equal(changedSince(head, base, directory), null);
    assert.deepEqual(changedSince(head, head, directory), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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
