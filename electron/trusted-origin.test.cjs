const assert = require("node:assert/strict");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { getTrustedOrigin } = require("./trusted-origin.cjs");

test("packaged Linux pins the baked origin and fails closed; development keeps its launcher", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blocktalk-origin-test-"));
  const options = { isPackaged: true, platform: "linux", resourcesPath: dir, environmentOrigin: "https://override.test" };
  try {
    assert.throws(() => getTrustedOrigin(options), /missing or invalid/);
    await writeFile(join(dir, "blocktalk-update-config.json"), JSON.stringify({ origin: "https://trusted.test/" }));
    assert.equal(getTrustedOrigin(options), "https://trusted.test");
    assert.equal(getTrustedOrigin({ ...options, isPackaged: false }), "https://override.test");
    assert.equal(getTrustedOrigin({ ...options, platform: "darwin" }), "https://override.test");
    await writeFile(join(dir, "blocktalk-update-config.json"), JSON.stringify({ origin: "http://bad.test" }));
    assert.throws(() => getTrustedOrigin(options), /missing or invalid/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
