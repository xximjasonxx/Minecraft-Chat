import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, copyFile, mkdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import cloud from "../electron/cloud.cjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const shortcutName = (isCloud) => isCloud ? "Blocktalk" : "Blocktalk Preview";
const node = execFileSync("which", ["node"], { encoding: "utf8" }).trim() || process.execPath;
const command = `${shellQuote(node)} --experimental-strip-types ${shellQuote(join(root, "scripts", "desktop.mjs"))}`;
const electronExecutable = (platform) => join(root, "node_modules", "electron", "dist",
  platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron");

export function launcherFor(platform, origin) {
  const cloudSetting = origin === undefined
    ? ""
    : `export BLOCKTALK_TRUSTED_BACKEND_ORIGIN=${shellQuote(cloud.validateOrigin(origin))}\n`;
  const target = origin === undefined
    ? command
    : `${shellQuote(electronExecutable(platform))} .`;
  const launch = platform === "darwin" && origin === undefined ? `${target} &` : `exec ${target}`;
  return `#!/bin/sh\ncd ${shellQuote(root)} || exit 1\n${cloudSetting}${launch}\n`;
}

async function desktopDirectory() {
  if (process.platform === "linux") {
    try {
      const path = execFileSync("xdg-user-dir", ["DESKTOP"], { encoding: "utf8" }).trim();
      if (path && path !== homedir() && (await stat(path)).isDirectory()) return path;
    } catch (error) {
      console.error(`Could not use XDG desktop directory: ${error.message}`);
    }
  }
  const path = join(homedir(), "Desktop");
  if (!(await stat(path)).isDirectory()) throw new Error("Desktop directory is not available.");
  return path;
}

export async function installMac(desktop, launcherText = launcherFor("darwin"), isCloud = false) {
  const name = shortcutName(isCloud);
  const app = join(desktop, `${name}.app`);
  await mkdir(app);
  try {
    const contents = join(app, "Contents");
    const executable = join(contents, "MacOS", "Blocktalk");
    const resources = join(contents, "Resources");
    await mkdir(dirname(executable), { recursive: true });
    await writeFile(executable, launcherText, { mode: 0o755, flag: "wx" });
    await mkdir(resources);
    await copyFile(join(root, "assets", "blocktalk.icns"), join(resources, "blocktalk.icns"), constants.COPYFILE_EXCL);
    await writeFile(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>local.blocktalk.desktop${isCloud ? ".cloud" : ""}</string>
<key>CFBundleExecutable</key><string>Blocktalk</string>
<key>CFBundleIconFile</key><string>blocktalk.icns</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`, { flag: "wx" });
    return app;
  } catch (error) {
    try {
      await rm(app, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Could not create or clean up ${app}`);
    }
    throw error;
  }
}

export async function installLinux(desktop, projectRoot = root, launcherText = launcherFor("linux"), isCloud = false) {
  const name = shortcutName(isCloud);
  const shortcut = join(desktop, `${name}.desktop`);
  const wrapper = join(projectRoot, ".local-data", isCloud ? "desktop-cloud-launch.sh" : "desktop-launch.sh");
  await mkdir(dirname(wrapper), { recursive: true, mode: 0o700 });
  await writeFile(wrapper, launcherText, { mode: 0o755, flag: "wx" });
  const execPath = wrapper.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("`", "\\`").replaceAll("$", "\\$");
  try {
    await writeFile(shortcut, `[Desktop Entry]
Type=Application
Name=${name}
Comment=${isCloud ? "Open Blocktalk with the configured cloud backend" : "Open the local Minecraft chat preview"}
Exec="${execPath}"
Icon=${join(projectRoot, "assets", "blocktalk.png")}
Terminal=false
Categories=Education;
`, { mode: 0o755, flag: "wx" });
  } catch (error) {
    await unlink(wrapper);
    throw error;
  }
  await chmod(shortcut, 0o755);
  return shortcut;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.platform !== "darwin" && process.platform !== "linux") {
      throw new Error("Desktop shortcuts are supported on macOS and Ubuntu.");
    }
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== "--backend-origin")) {
      throw new Error("Usage: npm run install:desktop -- [--backend-origin https://your-backend]");
    }
    const isCloud = args.length === 2;
    const launcher = launcherFor(process.platform, args[1]);
    if (isCloud) {
      try {
        await Promise.all([
          access(electronExecutable(process.platform), constants.X_OK),
          access(join(root, "desktop-build", "server.mjs")),
          access(join(root, "dist", "index.html")),
        ]);
      } catch {
        throw new Error("Run npm run electron:prepare before installing the cloud shortcut.");
      }
    }
    const desktop = await desktopDirectory();
    const shortcut = process.platform === "darwin"
      ? await installMac(desktop, launcher, isCloud)
      : await installLinux(desktop, root, launcher, isCloud);
    console.log(`Created ${shortcut}`);
  } catch (error) {
    console.error(`Could not install Blocktalk shortcut: ${error.message}`);
    process.exitCode = 1;
  }
}
