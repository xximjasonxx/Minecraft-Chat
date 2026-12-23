const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, realpath, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createLocalCli, executeCommand, validCommand } = require("./local-cli.cjs");

test("approved commands start in the selected folder and output requires separate approval", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-")));
  const selected = join(root, "selected");
  const approvalFile = join(root, "settings", "cli.json");
  let commandAnswer = "cancel";
  let disclosureAnswer = "cancel";
  let commandPrompts = 0;
  let disclosurePrompts = 0;
  const options = {
    folderStore: { load: async () => ({ path: selected, available: true }) },
    approvalFile,
    confirmCommand: async () => { commandPrompts++; return commandAnswer; },
    confirmDisclosure: async () => { disclosurePrompts++; return disclosureAnswer; },
  };
  try {
    await mkdir(selected);
    let cli = createLocalCli(options);
    assert.deepEqual(await cli.run("printf test > file", "test"), { status: "cancelled" });
    await assert.rejects(readFile(join(selected, "file")), { code: "ENOENT" });
    commandAnswer = "session";
    const first = await cli.run("printf test > file; cat file", "test");
    assert.equal(first.status, "completed");
    assert.equal(first.output, "test");
    assert.equal(first.exitCode, 0);
    assert.equal(await readFile(join(selected, "file"), "utf8"), "test");
    assert.equal(await cli.scope("command"), "session");
    assert.equal(await cli.disclose(first.id), null);
    assert.equal(await cli.scope("disclosure"), "ask");
    disclosureAnswer = "app";
    assert.equal((await cli.disclose(first.id)).output, "test");
    await assert.rejects(cli.disclose(first.id), /no longer available/);
    const second = await cli.run("printf another", "test");
    assert.equal(commandPrompts, 2);
    assert.equal((await cli.disclose(second.id)).output, "another");
    assert.equal(disclosurePrompts, 2);
    cli = createLocalCli(options);
    assert.equal(await cli.scope("command"), "ask");
    assert.equal(await cli.scope("disclosure"), "app");
    commandAnswer = "app";
    await cli.run("printf final", "test");
    cli = createLocalCli(options);
    assert.equal(await cli.scope("command"), "app");
    await cli.revoke("command");
    assert.equal(await cli.scope("command"), "ask");
    assert.equal(await cli.scope("disclosure"), "app");
    await cli.revoke("disclosure");
    assert.equal(await cli.scope("disclosure"), "ask");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("commands cannot run after the selected folder changes during approval", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-switch-")));
  const first = join(root, "first");
  const second = join(root, "second");
  let selected = first;
  try {
    await mkdir(first);
    await mkdir(second);
    const cli = createLocalCli({
      folderStore: { load: async () => ({ path: selected, available: true }) },
      approvalFile: join(root, "approval.json"),
      confirmCommand: async () => { selected = second; return "once"; },
      confirmDisclosure: async () => "cancel",
    });
    await assert.rejects(cli.run("printf test > file", "test"), /folder changed/);
    await assert.rejects(readFile(join(first, "file")), { code: "ENOENT" });
    await assert.rejects(readFile(join(second, "file")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("commands and captured output are bounded and invalid control characters are rejected", async () => {
  assert.equal(validCommand(""), false);
  assert.equal(validCommand("printf \u001btest"), false);
  assert.equal(validCommand("printf \u202etest"), false);
  assert.equal(validCommand("x".repeat(1025)), false);
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-output-")));
  try {
    const cli = createLocalCli({
      folderStore: { load: async () => ({ path: root, available: true }) },
      approvalFile: join(root, "approval.json"),
      confirmCommand: async () => "once",
      confirmDisclosure: async () => "once",
    });

    const result = await cli.run("head -c 9000 /dev/zero", "bounded output");
    assert.equal(Buffer.byteLength(result.output), 2048);
    assert.equal(result.truncated, true);
    assert.equal((await cli.disclose(result.id)).output, "\ufffd".repeat(2048) + "\n[Output truncated.]");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("timed out commands return instead of waiting indefinitely", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-cli-timeout-")));
  try {
    const result = await executeCommand("sleep 2", root, 50);
    assert.equal(result.timedOut, true);
    assert.equal(result.signal, "SIGKILL");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
