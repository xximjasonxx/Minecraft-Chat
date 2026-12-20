import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installLinux, installMac, launcherFor } from "./install-desktop.mjs";

test("macOS shortcut is executable and does not overwrite an existing app", async () => {
  const desktop = await mkdtemp(join(tmpdir(), "blocktalk-mac-"));
  try {
    const app = await installMac(desktop, "#!/bin/sh\nexit 0\n");
    assert.equal(app, join(desktop, "Blocktalk Preview.app"));
    const executable = join(app, "Contents", "MacOS", "Blocktalk");
    assert.ok((await stat(executable)).mode & 0o111);
    await assert.rejects(installMac(desktop), { code: "EEXIST" });
    assert.equal(await readFile(executable, "utf8"), "#!/bin/sh\nexit 0\n");
  } finally {
    await rm(desktop, { recursive: true, force: true });
  }
});

test("an unsuccessful macOS install removes its incomplete bundle", async () => {
  const desktop = await mkdtemp(join(tmpdir(), "blocktalk-mac-fail-"));
  try {
    await assert.rejects(installMac(desktop, null));
    await assert.rejects(access(join(desktop, "Blocktalk Preview.app")), { code: "ENOENT" });
    await installMac(desktop, "#!/bin/sh\nexit 0\n");
  } finally {
    await rm(desktop, { recursive: true, force: true });
  }
});

test("Ubuntu shortcut supports spaces and never overwrites an existing shortcut", async () => {
  const root = await mkdtemp(join(tmpdir(), "blocktalk linux "));
  const desktop = join(root, "Desktop");
  const project = join(root, "Project name");
  await mkdir(desktop);
  await mkdir(project);
  try {
    const shortcut = await installLinux(desktop, project, "#!/bin/sh\nexit 0\n");
    assert.equal(shortcut, join(desktop, "Blocktalk Preview.desktop"));
    const contents = await readFile(shortcut, "utf8");
    assert.match(contents, /^Exec=".*Project name.*desktop-launch\.sh"$/m);
    assert.ok((await stat(shortcut)).mode & 0o111);
    await assert.rejects(installLinux(desktop, project), { code: "EEXIST" });
    assert.equal(await readFile(shortcut, "utf8"), contents);

    const otherProject = join(root, "Other project");
    await mkdir(otherProject);
    await writeFile(shortcut, "existing");
    await assert.rejects(installLinux(desktop, otherProject), { code: "EEXIST" });
    await assert.rejects(access(join(otherProject, ".local-data", "desktop-launch.sh")), { code: "ENOENT" });
    assert.equal(await readFile(shortcut, "utf8"), "existing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cloud shortcuts coexist with the browser preview and launch Electron with only an exact HTTPS origin", async () => {
  const root = await mkdtemp(join(tmpdir(), "blocktalk-cloud-"));
  const origin = "https://blocktalk.example.test";
  try {
    const preview = await installMac(root);
    const mac = await installMac(root, launcherFor("darwin", `${origin}/`), true);
    assert.equal(mac, join(root, "Blocktalk.app"));
    const plist = await readFile(join(mac, "Contents", "Info.plist"), "utf8");
    assert.match(plist, /<key>CFBundleName<\/key><string>Blocktalk<\/string>/);
    assert.match(plist, /<key>CFBundleIconFile<\/key><string>blocktalk\.icns<\/string>/);
    const icon = await readFile(join(mac, "Contents", "Resources", "blocktalk.icns"));
    assert.equal(icon.toString("ascii", 0, 4), "icns");
    const script = await readFile(join(mac, "Contents", "MacOS", "Blocktalk"), "utf8");
    assert.match(script, /^export BLOCKTALK_TRUSTED_BACKEND_ORIGIN='https:\/\/blocktalk\.example\.test'$/m);
    assert.match(script, /^exec '.*\/electron\/dist\/Electron\.app\/Contents\/MacOS\/Electron' \.$/m);
    assert.doesNotMatch(script, /desktop\.mjs/);
    assert.match(await readFile(join(preview, "Contents", "MacOS", "Blocktalk"), "utf8"), /desktop\.mjs/);
    const linux = await installLinux(root, root, launcherFor("linux", origin), true);
    assert.equal(linux, join(root, "Blocktalk.desktop"));
    const desktopEntry = await readFile(linux, "utf8");
    assert.match(desktopEntry, /desktop-cloud-launch\.sh/);
    assert.match(desktopEntry, /^Icon=.*\/assets\/blocktalk\.png$/m);
    assert.match(await readFile(join(root, ".local-data", "desktop-cloud-launch.sh"), "utf8"), /^exec '.*\/electron\/dist\/electron' \.$/m);
    for (const bad of ["http://blocktalk.example.test", `${origin}/api`, `${origin}?x=y`, "https://user:pass@example.test"]) {
      assert.throws(() => launcherFor("linux", bad), /HTTPS/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
