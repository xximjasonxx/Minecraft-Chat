const assert = require("node:assert/strict");
const { mkdtemp, mkdir, realpath, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { listLocalMods } = require("./mod-inventory.cjs");

test("inventory reports missing setup, settings errors and unsupported platforms", async () => {
  assert.equal((await listLocalMods({}, "darwin")).status, "unsupported");
  assert.equal((await listLocalMods({ load: async () => null }, "linux")).status, "not-configured");
  assert.equal((await listLocalMods({ load: async () => { throw new Error("bad settings"); } }, "linux")).status, "settings-error");
  assert.equal((await listLocalMods({ load: async () => ({ path: "/missing", available: false }) }, "linux")).status, "folder-unavailable");
});

test("Linux inventory is confined to regular mod JAR filenames and reports partial results", { skip: process.platform !== "linux" }, async () => {
  const base = await mkdtemp(join(tmpdir(), "blocktalk-inventory-"));
  const root = await realpath(base);
  const mods = join(root, "mods");
  const store = { load: async () => ({ path: root, available: true }) };
  try {
    assert.equal((await listLocalMods(store)).status, "mods-missing");
    await mkdir(mods);
    assert.deepEqual(await listLocalMods(store), { status: "ok", names: [], partial: false });
    await writeFile(join(mods, "friendly.jar"), "not read");
    await writeFile(join(mods, "bad\nname.jar"), "not read");
    await writeFile(join(mods, "ignored.txt"), "not read");
    await writeFile(join(root, "outside.jar"), "not read");
    await symlink(join(root, "outside.jar"), join(mods, "link.jar"));
    const result = await listLocalMods(store);
    assert.equal(result.status, "ok");
    assert.equal(result.partial, true);
    assert.deepEqual(new Set(result.names), new Set(["friendly.jar", "bad�name.jar"]));
    await rm(mods, { recursive: true });
    await symlink(root, mods);
    assert.equal((await listLocalMods(store)).status, "mods-inaccessible");
    assert.equal(await require("node:fs/promises").readFile(join(root, "outside.jar"), "utf8"), "not read");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Linux inventory reports truncation instead of claiming a complete list", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-inventory-limit-")));
  const mods = join(root, "mods");
  try {
    await mkdir(mods);
    await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(mods, `${i}.jar`), "")));
    const result = await listLocalMods({ load: async () => ({ path: root, available: true }) });
    assert.equal(result.status, "ok");
    assert.equal(result.names.length, 500);
    assert.equal(result.partial, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
