const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createModActions, runRename } = require("./mod-actions.cjs");
const { listLocalMods } = require("./mod-inventory.cjs");

test("Linux mod actions respect approval scope, reject traversal and do not overwrite", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-action-")));
  const instance = join(root, "instance");
  const mods = join(instance, "mods");
  const approvalFile = join(root, "settings", "approval.json");
  let selected = instance;
  let answer = "cancel";
  let prompts = 0;
  const folderStore = { load: async () => ({ path: selected, available: true }) };
  const make = () => createModActions({ folderStore, approvalFile, confirm: async () => { prompts++; return answer; } });
  let actions = make();
  try {
    await mkdir(mods, { recursive: true });
    await writeFile(join(mods, "friendly.jar"), "original");
    await assert.rejects(actions.change("disable", "../friendly.jar"), /Invalid/);
    await assert.rejects(actions.change("enable", "friendly.jar"), /Invalid/);
    assert.deepEqual(await actions.change("disable", "friendly.jar"), { status: "cancelled" });
    assert.equal(await readFile(join(mods, "friendly.jar"), "utf8"), "original");
    answer = "once";
    await actions.change("disable", "friendly.jar");
    assert.equal(await actions.scope(), "ask");
    await actions.change("enable", "friendly.jar.disabled");
    answer = "session";
    assert.equal((await actions.change("disable", "friendly.jar")).status, "changed");
    assert.equal(await readFile(join(mods, "friendly.jar.disabled"), "utf8"), "original");
    const inventory = await listLocalMods(folderStore);
    assert.deepEqual(inventory.names, ["friendly.jar.disabled"]);
    assert.equal(await actions.scope(), "session");
    assert.equal((await actions.change("enable", "friendly.jar.disabled")).status, "changed");
    assert.equal(prompts, 4);
    actions = make();
    assert.equal(await actions.scope(), "ask");
    answer = "app";
    await actions.change("disable", "friendly.jar");
    actions = make();
    assert.equal(await actions.scope(), "app");
    const different = join(root, "different");
    await mkdir(different);
    selected = different;
    assert.equal(await actions.scope(), "ask");
    selected = instance;
    assert.equal(await actions.scope(), "app");
    await writeFile(join(mods, "friendly.jar"), "do not overwrite");
    await assert.rejects(actions.change("enable", "friendly.jar.disabled"), /already exists/);
    assert.equal(await readFile(join(mods, "friendly.jar"), "utf8"), "do not overwrite");
    assert.equal(await readFile(join(mods, "friendly.jar.disabled"), "utf8"), "original");
    const revocation = actions.revoke();
    await assert.rejects(actions.change("enable", "friendly.jar.disabled"), /already in progress/);
    await revocation;
    assert.equal(await actions.scope(), "ask");
    await rm(join(mods, "friendly.jar"));
    await symlink(join(mods, "friendly.jar.disabled"), join(mods, "friendly.jar"));
    await assert.rejects(actions.change("disable", "friendly.jar"), /regular mod/);
    const outside = join(root, "outside.jar");
    await writeFile(outside, "outside");
    await symlink(outside, join(mods, "external.jar"));
    await assert.rejects(actions.change("disable", "external.jar"), /regular mod/);
    await writeFile(join(mods, "collision.jar"), "inside");
    await symlink(outside, join(mods, "collision.jar.disabled"));
    answer = "once";
    await assert.rejects(actions.change("disable", "collision.jar"), /already exists/);
    assert.equal(await readFile(outside, "utf8"), "outside");
    assert.equal(await readFile(join(mods, "collision.jar"), "utf8"), "inside");
    selected = different;
    assert.equal(await actions.scope(), "ask");
    await symlink(mods, join(different, "mods"));
    await assert.rejects(actions.change("disable", "collision.jar"), /unavailable/);
    assert.equal(await readFile(join(mods, "collision.jar"), "utf8"), "inside");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("mod actions cannot be used on unsupported platforms or arbitrary names", async () => {
  const actions = createModActions({ folderStore: {}, approvalFile: "", confirm: async () => "app", platform: "darwin" });
  await assert.rejects(actions.change("disable", "test.jar"), /Linux desktop/);
});

test("a changed mod and overlapping action are rejected before execution", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-action-race-")));
  const mods = join(root, "mods");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const prompted = new Promise((resolve) => { entered = resolve; });
  const actions = createModActions({
    folderStore: { load: async () => ({ path: root, available: true }) },
    approvalFile: join(root, "approval.json"),
    confirm: async () => { entered(); await gate; return "once"; },
  });

  try {
    await mkdir(mods);
    await writeFile(join(mods, "test.jar"), "original");
    const pending = actions.change("disable", "test.jar");
    await prompted;
    await assert.rejects(actions.change("disable", "test.jar"), /already in progress/);
    await assert.rejects(actions.revoke(), /current mod action/);
    await renameFixture();
    release();
    await assert.rejects(pending, /changed/);
    assert.equal(await readFile(join(mods, "test.jar"), "utf8"), "replacement");
  } finally {
    release();
    await rm(root, { recursive: true, force: true });
  }
  async function renameFixture() {
    await require("node:fs/promises").rename(join(mods, "test.jar"), join(mods, "original"));
    await writeFile(join(mods, "test.jar"), "replacement");
  }
});

test("the rename helper rejects a swapped symlink and late destination collision", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-action-boundary-")));
  const mods = join(root, "mods");
  const outside = join(root, "outside.jar");
  let swap = "symlink";
  const actions = createModActions({
    folderStore: { load: async () => ({ path: root, available: true }) },
    approvalFile: join(root, "approval.json"), confirm: async () => "once",
    renameMod: async (fd, source, target) => {
      if (swap === "symlink") {
        await require("node:fs/promises").rename(join(mods, source), join(mods, "original"));
        await symlink(outside, join(mods, source));
      } else {
        await writeFile(join(mods, target), "existing");
      }
      await runRename(fd, source, target);
    },
  });
  try {
    await mkdir(mods);
    await writeFile(outside, "outside");
    await writeFile(join(mods, "test.jar"), "original");
    await assert.rejects(actions.change("disable", "test.jar"), /could not be changed safely/);
    assert.equal(await readFile(outside, "utf8"), "outside");
    await rm(join(mods, "test.jar"));
    await require("node:fs/promises").rename(join(mods, "original"), join(mods, "test.jar"));
    swap = "collision";
    await assert.rejects(actions.change("disable", "test.jar"), /already exists/);
    assert.equal(await readFile(join(mods, "test.jar.disabled"), "utf8"), "existing");
    assert.equal(await readFile(join(mods, "test.jar"), "utf8"), "original");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
