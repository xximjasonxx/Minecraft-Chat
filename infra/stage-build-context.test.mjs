import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

test("the staged Linux image starts in Azure mode without cloud credentials", async () => {
  const image = `blocktalk-staged-test:${randomUUID()}`;
  const context = execFileSync(process.execPath, [
    fileURLToPath(new URL("./stage-build-context.mjs", import.meta.url)),
  ], { encoding: "utf8" }).trim();
  const docker = (args, timeout = 15_000) =>
    execFileSync("docker", args, { encoding: "utf8", timeout }).trim();
  const logs = () => {
    const result = spawnSync("docker", ["logs", container], { encoding: "utf8", timeout: 15_000 });
    return `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  };
  let container;
  let built = false;
  try {
    docker(["build", "--quiet", "--platform", "linux/amd64", "--tag", image, context], 180_000);
    built = true;
    container = docker([
      "run", "--detach", "--platform", "linux/amd64", "--network", "none",
      "--env", "AUTH_METHOD=device",
      "--env", "AUTH_DEVICE_SECRET_URI=https://blocktalk-smoke.vault.azure.net/secrets/smoke",
      "--env", "COSMOS_ENDPOINT=https://cosmos-minecraft-cus-mx01.documents.azure.com/",
      image,
    ]);
    const probe = `
      const base = "http://127.0.0.1:4174";
      const health = await fetch(base + "/api/health", { signal: AbortSignal.timeout(1000) });
      if (!health.ok) throw new Error("Health check failed");
      const denied = await fetch(base + "/api/bootstrap", { signal: AbortSignal.timeout(1000) });
      console.log(JSON.stringify({ health: await health.json(), unauthenticated: denied.status }));
    `;
    let result;
    let probeError;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (docker(["inspect", "--format", "{{.State.Running}}", container]) !== "true") {
        assert.fail(`Staged container exited:\n${logs()}`);
      }
      const check = spawnSync("docker", ["exec", container, "node", "--input-type=module", "-e", probe],
        { encoding: "utf8", timeout: 5000 });
      if (check.status === 0) {
        result = check.stdout;
        break;
      }
      probeError = check.error?.message ?? check.stderr;
      await sleep(500);
    }
    if (!result) assert.fail(`Staged container did not respond:\n${probeError}\n${logs()}`);
    assert.deepEqual(JSON.parse(result), { health: { ok: true, mode: "azure" }, unauthenticated: 401 });
  } finally {
    try {
      if (container) docker(["rm", "--force", container]);
    } finally {
      try {
        if (built) docker(["image", "rm", image]);
      } finally {
        rmSync(context, { recursive: true, force: true });
      }
    }
  }
});
