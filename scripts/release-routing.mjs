import { execFileSync, spawnSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { isDesktopReleaseInput } from "./desktop-release-inputs.mjs";

const shaPattern = /^[a-f0-9]{40}$/;

export function classifyChanges(paths) {
  const desktop = paths.some(isDesktopReleaseInput);
  return {
    desktop,
    website: desktop || paths.some((path) => [
      ".github/workflows/publish-public-website.yml", "scripts/render-public-page.mjs",
    ].includes(path)),
  };
}

export async function previousSuccessfulPush(env, fetchImpl = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || "")
      || !/^[1-9]\d*$/.test(env.GITHUB_RUN_NUMBER || "") || !env.GITHUB_TOKEN) {
    throw new Error("Missing or invalid workflow identity.");
  }
  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/publish-linux-appimage.yml/runs?branch=main&event=push&status=success&per_page=100&page=${page}`;
    const response = await fetchImpl(url, {
      redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "blocktalk-release-router" },
    });
    if (!response.ok) throw new Error(`Could not read previous workflow runs: HTTP ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data.workflow_runs)) throw new Error("Invalid workflow runs response.");
    for (const run of data.workflow_runs) {
      if (!Number.isSafeInteger(run.run_number) || run.run_number < 1 || !shaPattern.test(run.head_sha || "")
          || run.event !== "push" || run.head_branch !== "main" || run.conclusion !== "success") {
        throw new Error("Invalid successful workflow run.");
      }
      if (BigInt(run.run_number) < BigInt(env.GITHUB_RUN_NUMBER)) return run.head_sha;
    }
    if (data.workflow_runs.length < 100) return null;
  }
  throw new Error("Could not find a previous successful push within 1000 workflow runs.");
}

export async function checkMain(env, fetchImpl = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || "") || !shaPattern.test(env.GITHUB_SHA || "") || !env.GITHUB_TOKEN) {
    throw new Error("Missing or invalid workflow identity.");
  }
  const response = await fetchImpl(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/git/ref/heads/main`, {
    redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "blocktalk-release-router" },
  });
  if (!response.ok) throw new Error(`Could not verify current main: HTTP ${response.status}.`);
  const main = (await response.json()).object?.sha;
  if (!shaPattern.test(main || "")) throw new Error("GitHub returned an invalid main commit.");
  if (main !== env.GITHUB_SHA) throw new Error("Main advanced; dispatch a new coordinator run on current main if needed.");
}

export function changedSince(base, head, cwd) {
  if (!shaPattern.test(base || "") || !shaPattern.test(head || "")) throw new Error("Invalid comparison revision.");
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", base, head], { cwd });
  if (ancestor.status === 1) return null;
  if (ancestor.status !== 0) throw new Error("Could not verify previous successful revision.");
  return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", base, head], { encoding: "utf8", cwd })
    .split("\0").filter(Boolean);
}

async function main() {
  const env = process.env;
  if (process.argv[2] === "check-main") return checkMain(env);
  if (process.argv[2]) throw new Error("Unexpected routing command.");
  if (!env.GITHUB_OUTPUT || !shaPattern.test(env.GITHUB_SHA || "")) throw new Error("Missing workflow output or revision.");
  if (env.GITHUB_RUN_ATTEMPT !== "1") throw new Error("Dispatch a new run on current main instead of re-running an older coordinator.");
  let result;
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    await checkMain(env);
    if (!["desktop", "website"].includes(env.RECOVERY)) throw new Error("Invalid recovery action.");
    result = { desktop: env.RECOVERY === "desktop", website: true };
  } else if (env.GITHUB_EVENT_NAME === "push") {
    const base = await previousSuccessfulPush(env);
    const paths = base && changedSince(base, env.GITHUB_SHA);
    result = paths ? classifyChanges(paths) : { desktop: true, website: true };
  } else {
    throw new Error("Unsupported release event.");
  }
  await appendFile(env.GITHUB_OUTPUT, `desktop=${result.desktop}\nwebsite=${result.website}\n`);
  console.log(`Release routing: desktop=${result.desktop}, website=${result.website}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
