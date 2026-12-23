const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { createModInstaller, publishMod, resolveMod, searchModrinth } = require("./mod-install.cjs");

const projectId = "AANobbMI";
const versionId = "P6SEPTir";
const content = Buffer.from("sample jar bytes");
const file = {
  primary: true,
  filename: "example.jar",
  size: content.length,
  hashes: { sha512: createHash("sha512").update(content).digest("hex") },
  url: `https://cdn.modrinth.com/data/${projectId}/versions/${versionId}/example.jar`,
};
const version = {
  id: versionId, project_id: projectId, version_type: "release", version_number: "1.0",
  game_versions: ["1.21.1"], loaders: ["fabric"], dependencies: [], files: [file],
};

function mockFetch(options = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url) === `https://api.modrinth.com/v2/project/${projectId}`) {
      return Response.json({ id: projectId, title: "Example Mod", project_type: "mod", client_side: "required" });
    }
    if (String(url).startsWith(`https://api.modrinth.com/v2/project/${projectId}/version?`)) {
      return Response.json([options.version ?? version]);
    }
    if (String(url) === file.url) return new Response(options.content ?? content);
    throw new Error("Unexpected network request");
  };
  return { calls, fetchImpl };
}

test("desktop discovery queries only Modrinth and accepts compatible mod results", async () => {
  let called = false;
  const search = async (url, init) => {
    called = true;
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://api.modrinth.com");
    assert.equal(parsed.pathname, "/v2/search");
    assert.equal(parsed.searchParams.get("query"), "sodium");
    assert.equal(init.redirect, "error");
    return Response.json({ hits: [
      { project_id: projectId, project_type: "mod", title: "Sodium", categories: ["fabric"], versions: ["1.21.1"], downloads: 123 },
      { project_id: "../bad", project_type: "mod", title: "Bad", categories: ["fabric"], versions: ["1.21.1"] },
      { project_id: projectId, project_type: "modpack", title: "Pack", categories: ["fabric"], versions: ["1.21.1"] },
    ] });
  };
  const found = await searchModrinth("sodium", "fabric", "1.21.1", search);
  assert.equal(called, true);
  assert.deepEqual(found.map((item) => item.projectId), [projectId]);
  await assert.rejects(searchModrinth("sodium", "invalid", "1.21.1", search));
  await assert.rejects(searchModrinth("bad\nquery", "fabric", "1.21.1", search));
});

test("Modrinth resolution accepts only a compatible, dependency-safe, trusted primary JAR", async () => {
  const request = mockFetch();
  const plan = await resolveMod(projectId, "fabric", "1.21.1", request.fetchImpl);
  assert.equal(plan.filename, "example.jar");
  assert.equal(request.calls.length, 2);
  assert.ok(request.calls.every((call) => call.init.redirect === "error"));
  for (const bad of [
    { ...version, dependencies: [{ dependency_type: "required" }] },
    { ...version, dependencies: [{ dependency_type: "incompatible" }] },
    { ...version, files: [{ ...file, filename: "../escape.jar" }] },
    { ...version, files: [{ ...file, url: "https://example.com/evil.jar" }] },
    { ...version, files: [{ ...file, size: 100 * 1024 * 1024 }] },
    { ...version, files: [{ ...file, hashes: { sha512: "invalid" } }] },
    { ...version, project_id: "xxxxxxxx" },
  ]) {
    await assert.rejects(resolveMod(projectId, "fabric", "1.21.1", mockFetch({ version: bad }).fetchImpl));
  }
  await assert.rejects(resolveMod("../bad", "fabric", "1.21.1", request.fetchImpl));
});

test("Linux installation is approved, verified, confined, and never overwrites", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-install-")));
  const game = join(root, "game");
  const mods = join(game, "mods");
  const approvalFile = join(root, "config", "install.json");
  let answer = "cancel";
  let selected = game;
  const folderStore = { load: async () => ({ path: selected, available: true }) };
  const network = mockFetch();
  const make = () => createModInstaller({ folderStore, approvalFile, fetchImpl: network.fetchImpl, confirm: async () => answer });
  let installer = make();
  try {
    await mkdir(game);
    assert.deepEqual(await installer.install(projectId, "fabric", "1.21.1"), { status: "cancelled" });
    assert.deepEqual(await readdir(game), []);
    assert.equal(network.calls.length, 2);
    answer = "once";
    assert.deepEqual(await installer.install(projectId, "fabric", "1.21.1"), { status: "installed", name: "example.jar" });
    assert.deepEqual(await readFile(join(mods, "example.jar")), content);
    assert.equal(await installer.scope(), "ask");
    await assert.rejects(installer.install(projectId, "fabric", "1.21.1"), /already exists/);
    assert.deepEqual(await readdir(mods), ["example.jar"]);
    assert.deepEqual(await readFile(join(mods, "example.jar")), content);
    await rm(join(mods, "example.jar"));
    answer = "app";
    await installer.install(projectId, "fabric", "1.21.1");
    installer = make();
    assert.equal(await installer.scope(), "app");
    const other = join(root, "other");
    await mkdir(other);
    selected = other;
    assert.equal(await installer.scope(), "ask");
    selected = game;
    const revocation = installer.revoke();
    await assert.rejects(installer.install(projectId, "fabric", "1.21.1"), /already in progress/);
    await revocation;
    assert.equal(await installer.scope(), "ask");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Linux installation rejects changed bytes and symlinked mods without writing outside the instance", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-install-invalid-")));
  const game = join(root, "game");
  const outside = join(root, "outside");
  const folderStore = { load: async () => ({ path: game, available: true }) };
  try {
    await mkdir(game);
    await mkdir(outside);
    const installer = createModInstaller({
      folderStore, approvalFile: join(root, "approval.json"), confirm: async () => "once",
      fetchImpl: mockFetch({ content: Buffer.from("bad") }).fetchImpl,
    });

    await assert.rejects(installer.install(projectId, "fabric", "1.21.1"), /verification/);
    assert.deepEqual(await readdir(join(game, "mods")), []);
    await rm(join(game, "mods"), { recursive: true });
    await symlink(outside, join(game, "mods"));
    await assert.rejects(installer.install(projectId, "fabric", "1.21.1"));
    assert.deepEqual(await readdir(outside), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Linux publication uses the verified open file even if its temporary name is replaced", { skip: process.platform !== "linux" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-install-race-")));
  const game = join(root, "game");
  const mods = join(game, "mods");
  try {
    await mkdir(mods, { recursive: true });
    const installer = createModInstaller({
      folderStore: { load: async () => ({ path: game, available: true }) },
      approvalFile: join(root, "approval.json"), confirm: async () => "once",
      fetchImpl: mockFetch().fetchImpl,
      publish: async (directoryFd, stagedFd, target) => {
        const [stage] = await readdir(mods);
        await rename(join(mods, stage), join(mods, "retained.part"));
        await writeFile(join(mods, stage), "replacement");
        await publishMod(directoryFd, stagedFd, target);
      },
    });
    await installer.install(projectId, "fabric", "1.21.1");
    assert.deepEqual(await readFile(join(mods, "example.jar")), content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
