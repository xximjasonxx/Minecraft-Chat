const assert = require("node:assert/strict");
const { test } = require("node:test");
const { decodeStatus, getCompanionStatus } = require("./companion.cjs");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdtempSync, readdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const helper = resolve("native-host/target/release/blocktalk-minecraft-guardian");

function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

test("companion status accepts only the read-only capability", () => {
  const status = { connected: true, read_only: true, installation_enabled: false, capabilities: ["status"], version: "0.1.0" };
  assert.deepEqual(decodeStatus(frame(status)), { connected: true, read_only: true, version: "0.1.0" });
  assert.throws(() => decodeStatus(frame({ ...status, capabilities: ["status", "install"] })), /unexpected capability/);
  assert.throws(() => decodeStatus(frame({ ...status, installation_enabled: true })), /unexpected capability/);
  assert.throws(() => decodeStatus(Buffer.from([1, 0, 0, 0])), /invalid length/);
});

test("packaged companion status works when the native binary is built", { skip: !existsSync(helper) }, async () => {
  const status = await getCompanionStatus(helper);
  assert.equal(status.connected, true);
  assert.equal(status.read_only, true);
});

test("the real companion declines a file-changing request and leaves a fixture directory untouched", { skip: !existsSync(helper) }, () => {
  const instance = mkdtempSync(join(tmpdir(), "blocktalk-instance-"));
  try {
    const output = execFileSync(helper, [], {
      cwd: instance,
      input: frame({ action: "install" }),
      timeout: 3_000,
      maxBuffer: 16 * 1024,
    });
    assert.equal(output.readUInt32LE(), output.length - 4);
    const response = JSON.parse(output.subarray(4).toString("utf8"));
    assert.equal(response.connected, false);
    assert.equal(response.installation_enabled, false);
    assert.deepEqual(readdirSync(instance), []);
  } finally {
    rmSync(instance, { recursive: true, force: true });
  }
});
