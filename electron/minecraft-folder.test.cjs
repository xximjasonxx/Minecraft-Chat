const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, readdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createMinecraftFolderStore } = require("./minecraft-folder.cjs");

test("folder picker saves locally, preserves selections on cancel and never changes the game directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "blocktalk-folder-"));
  const game = join(root, "Minecraft");
  const file = join(root, "settings", "minecraft-folder.json");
  await mkdir(game);
  await writeFile(join(game, "save-marker"), "unchanged");
  const store = createMinecraftFolderStore(file);
  try {
    assert.equal(await store.load(), null);
    assert.equal(await store.choose(async () => ({ canceled: true, filePaths: [] })), null);
    const saved = await store.choose(async () => ({ canceled: false, filePaths: [game] }));
    assert.equal(saved.available, true);
    assert.equal(saved.path, await require("node:fs/promises").realpath(game));
    assert.deepEqual(await store.load(), saved);
    assert.deepEqual(await store.choose(async () => ({ canceled: true, filePaths: [] })), saved);
    assert.deepEqual(await readdir(game), ["save-marker"]);
    assert.equal(await readFile(join(game, "save-marker"), "utf8"), "unchanged");
    await assert.rejects(store.choose(async () => ({ canceled: false, filePaths: ["relative"] })), /Choose one/);
    assert.deepEqual(await store.load(), saved);
    await rm(game, { recursive: true });
    assert.deepEqual(await store.load(), { ...saved, available: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid saved folder settings fail explicitly", async () => {
  const root = await mkdtemp(join(tmpdir(), "blocktalk-folder-invalid-"));
  const file = join(root, "minecraft-folder.json");
  try {
    await writeFile(file, JSON.stringify({ path: "../not-absolute" }));
    await assert.rejects(createMinecraftFolderStore(file).load(), /settings are invalid/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
