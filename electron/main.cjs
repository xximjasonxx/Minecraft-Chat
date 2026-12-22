const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session } = require("electron");
const { randomBytes } = require("node:crypto");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { getCompanionStatus } = require("./companion.cjs");
const { createMinecraftFolderStore } = require("./minecraft-folder.cjs");
const { createCloudStore } = require("./cloud.cjs");
const { createLinuxUpdater } = require("./linux-updater.cjs");
const { createUpdateController } = require("./update-controller.cjs");
const { createDebUpdater, installedPackage, isUbuntu2204 } = require("./packagekit-updater.cjs");
const { getTrustedOrigin } = require("./trusted-origin.cjs");
const { proposedFixtureWrite, runFixtureWrite } = require("./fixture.cjs");
const { createLocalDiagnostic } = require("./local-diagnostic.cjs");

let server;
let window;
let origin;
let cloudStore;
let cloudCredentials;
let cloudError;
let changingCloudAccess = false;
let fixtureProposed = false;
let latestChatRequest = null;
let fixtureRunning = false;
let selectingMinecraftFolder = false;
let trustedOrigin;
let packagedConfigError;
let debUpdater;
let debDetectionError;
let updateCloseNotice = false;
let debUpdateConfirming = false;
let debUpdateTimer;
try {
  trustedOrigin = getTrustedOrigin({
    isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath,
    environmentOrigin: process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN,
  });
} catch (error) {
  trustedOrigin = "";
  packagedConfigError = error;
}
const cloudAccessBusy = "A cloud access change is already in progress. Wait for it to finish, then try again.";

function isMainRequest(event) {
  try {
    return Boolean(window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
      && new URL(event.senderFrame.url).origin === origin);
  } catch {
    return false;
  }
}

function preventQuitDuringUpdate(event) {
  if (!debUpdater?.isInstalling()) return;
  event.preventDefault();
  if (updateCloseNotice) return;
  updateCloseNotice = true;
  void dialog.showMessageBox(window, {
    type: "info", title: "System update in progress",
    message: "Wait for the update to finish or request cancellation before closing Blocktalk.",
    detail: "Cancellation may not be immediate. If the connection is lost, the system transaction may continue.",
  }).catch(() => {}).finally(() => { updateCloseNotice = false; });
}

async function loadCloud() {
  fixtureProposed = false;
  latestChatRequest = null;
  cloudCredentials = null;
  cloudError = null;
  try {
    const credentials = await cloudStore.load();
    if (credentials) {
      cloudCredentials = credentials;
      await cloudStore.checkBackend(credentials.origin);
    }
  } catch (error) {
    cloudError = error instanceof Error ? error.message : "Cloud setup could not be loaded.";
  }
}

async function start() {
  if (packagedConfigError) throw packagedConfigError;
  process.env.APP_MODE = "local-mock";
  process.env.NODE_ENV = "development";
  delete process.env.LOCAL_DEMO_PARENT_TOKEN;
  process.env.LOCAL_DATA_DIR = join(app.getPath("userData"), "data");
  const accessToken = randomBytes(32).toString("hex");
  const root = app.getAppPath();
  const icon = join(root, "assets", "blocktalk.png");
  if (!app.isPackaged) app.dock?.setIcon(icon);
  const cloudFile = join(app.getPath("userData"), "cloud-device.bin");
  const minecraftFolder = createMinecraftFolderStore(join(app.getPath("userData"), "minecraft-folder.json"));
  cloudStore = createCloudStore({
    safeStorage, platform: process.platform, file: cloudFile,
    trustedOrigin, version: app.getVersion(),
  });
  await loadCloud();
  const updater = app.isPackaged && process.platform === "linux" && process.env.APPIMAGE
    ? createLinuxUpdater({
      cloudStore, publicKeyPath: join(process.resourcesPath, "blocktalk-update-public-key.pem"),
      appImage: process.env.APPIMAGE, version: app.getVersion(),
    })
    : null;
  const checkForUpdates = updater && createUpdateController({
    app, dialog, updater, getCloudState: () => ({ credentials: cloudCredentials, error: cloudError }),
    appImage: process.env.APPIMAGE, args: process.argv.slice(1),
  });
  if (checkForUpdates && await checkForUpdates(true)) return;
  const { createAppServer } = await import(pathToFileURL(join(root, "desktop-build", "server.mjs")).href);
  server = createAppServer({
    authConfig: { mode: "local-mock" },
    mode: "local-mock",
    assetsDirectory: join(root, "dist"),
    desktopAccessToken: accessToken,
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not start the local chat service.");
  origin = `http://127.0.0.1:${address.port}`;

  const appSession = session.fromPartition("blocktalk-local");
  appSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, "x-blocktalk-desktop-token": accessToken } });
  });
  appSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  appSession.setPermissionCheckHandler(() => false);
  appSession.on("will-download", (event) => event.preventDefault());

  window = new BrowserWindow({
    title: "Blocktalk",
    icon,
    width: 1200,
    height: 800,
    minWidth: 700,
    minHeight: 500,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      session: appSession,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  window.on("close", preventQuitDuringUpdate);
  window.on("closed", () => { window = null; });

  if (app.isPackaged && process.platform === "linux" && process.arch === "x64" && !process.env.APPIMAGE) {
    void (async () => {
      if (!await isUbuntu2204() || !await installedPackage(process.execPath) || !window || window.isDestroyed()) return;
      debUpdater = createDebUpdater({ executable: process.execPath });
      void debUpdater.check();
      // PackageKit reads the system's existing APT metadata; it does not refresh sources here.
      debUpdateTimer = setInterval(() => { void debUpdater.check(); }, 4 * 60 * 60 * 1000);
      debUpdateTimer.unref();
    })().catch((error) => {
      console.error("Could not detect Ubuntu package updates:", error.message);
      debDetectionError = "Could not check system update support. Check PackageKit and your software sources.";
    });
  }

  const companionExecutable = () => app.isPackaged
    ? join(process.resourcesPath, "bin", "blocktalk-minecraft-guardian")
    : join(root, "native-host", "target", "release", "blocktalk-minecraft-guardian");
  const runLocalDiagnostic = createLocalDiagnostic({
    confirm: async () => {
      const answer = await dialog.showMessageBox(window, {
        type: "question", buttons: ["Cancel", "Run test"], defaultId: 0, cancelId: 0,
        message: "Run the local command test?",
        detail: "Blocktalk will launch its read-only companion and check its response. This does not install mods or access your Minecraft folder.",
      });
      return answer.response === 1;
    },
    run: () => getCompanionStatus(companionExecutable()),
  });

  ipcMain.handle("companion:status", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid companion request.");
    return getCompanionStatus(companionExecutable());
  });
  ipcMain.handle("deb-update:status", (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid update request.");
    return debUpdater?.status() ?? (debDetectionError
      ? { phase: "unavailable", message: debDetectionError } : { phase: "unsupported" });
  });
  ipcMain.handle("deb-update:install", async (event) => {
    if (!isMainRequest(event) || !debUpdater) throw new Error("Invalid update request.");
    if (debUpdateConfirming || debUpdater.status().phase !== "available") throw new Error("No package update is available.");
    debUpdateConfirming = true;
    try {
      const answer = await dialog.showMessageBox(window, {
        type: "question", buttons: ["Cancel", "Update"], defaultId: 0, cancelId: 0,
        title: "Update Blocktalk", message: "Ask an adult to approve the Blocktalk system update.",
        detail: "Your system may request administrator authorization. Updates use your configured trusted software sources.",
      });
      if (answer.response !== 1) return debUpdater.status();
      if (!isMainRequest(event)) throw new Error("Invalid update request.");
      return await debUpdater.install();
    } finally {
      debUpdateConfirming = false;
    }
  });
  ipcMain.handle("deb-update:cancel", async (event) => {
    if (!isMainRequest(event) || !debUpdater) throw new Error("Invalid update request.");
    return debUpdater.cancel();
  });
  ipcMain.handle("companion:local-diagnostic", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid companion request.");
    return runLocalDiagnostic();
  });
  ipcMain.handle("minecraft:folder", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft folder request.");
    return minecraftFolder.load();
  });
  ipcMain.handle("minecraft:choose-folder", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft folder request.");
    if (selectingMinecraftFolder) throw new Error("The Minecraft folder picker is already open.");
    selectingMinecraftFolder = true;
    try {
      return await minecraftFolder.choose(() => dialog.showOpenDialog(window, {
        title: "Choose your Minecraft folder",
        properties: ["openDirectory"],
        buttonLabel: "Choose folder",
      }));
    } finally {
      selectingMinecraftFolder = false;
    }
  });
  ipcMain.handle("cloud:status", (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid cloud request.");
    if (cloudError) return { mode: "error", message: cloudError };
    return { mode: cloudCredentials ? "device" : "needs-key" };
  });
  ipcMain.handle("cloud:request", async (event, path, method, body) => {
    if (!isMainRequest(event) || !cloudCredentials || cloudError) throw new Error("Cloud access is unavailable.");
    const isChat = method === "POST" && typeof path === "string" && /^\/api\/conversations\/[a-f0-9-]{36}\/messages$/i.test(path);
    const chatRequest = isChat ? Symbol("chat request") : null;
    if (chatRequest) {
      latestChatRequest = chatRequest;
      fixtureProposed = false;
    }
    const response = await cloudStore.request(cloudCredentials, path, method, body);
    if (chatRequest && chatRequest === latestChatRequest && isMainRequest(event)) {
      fixtureProposed = proposedFixtureWrite(body, response);
    }
    return response;
  });
  ipcMain.handle("fixture:write", async (event) => {
    if (!isMainRequest(event) || !cloudCredentials || cloudError || !fixtureProposed || fixtureRunning) {
      throw new Error("No active local fixture proposal.");
    }
    fixtureProposed = false;
    fixtureRunning = true;
    try {
      return await runFixtureWrite(async () => {
        const answer = await dialog.showMessageBox(window, {
          type: "question", buttons: ["Cancel", "Run mod install test"], defaultId: 0, cancelId: 0,
          message: "Download and install Sodium for Fabric 1.21.1 in a temporary Minecraft test fixture?",
          detail: "Blocktalk verifies the pinned Modrinth download, checks the installed JAR, and removes the fixture. It does not run the JAR or modify your Minecraft installation, saves, or settings.",
        }, fetch, minecraftFolder);
        return answer.response === 1;
      });
    } finally {
      fixtureRunning = false;
    }
  });
  ipcMain.handle("cloud:save-key", async (event, secret) => {
    if (!isMainRequest(event)) {
      return { ok: false, error: "Invalid setup request." };
    }
    if (changingCloudAccess) return { ok: false, error: cloudAccessBusy };
    changingCloudAccess = true;
    try {
      await cloudStore.enroll(secret);
      await loadCloud();
      if (cloudError) {
        return { ok: false, error: cloudError };
      }
      return { ok: true };
    } catch (error) {
      const allowed = new Set([
        "Enter an HTTPS backend origin.",
        "Enter an HTTPS origin without credentials, a path, query, or fragment.",
        "Enter the base64-encoded UUID credential.",
        "A verified backend origin must be configured before cloud access.",
        "The backend origin does not match the verified deployment.",
        "OS credential encryption is unavailable.",
        "A protected Linux credential store is required; basic text storage is not allowed.",
        "The HTTPS backend did not confirm device authentication.",
        "The backend did not accept the child credential.",
        "Could not encrypt cloud configuration.",
        "Could not save encrypted cloud configuration.",
      ]);
      return { ok: false, error: error instanceof Error && allowed.has(error.message) ? error.message : "Cloud setup failed." };
    } finally {
      changingCloudAccess = false;
    }
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { label: "Blocktalk", submenu: [
      ...(updater ? [{ label: "Check for Updates…", click: () => { void checkForUpdates(false); } }] : []),
      { role: "quit" },
    ] },
    ...(process.platform === "darwin" ? [{ role: "editMenu" }] : []),
  ]));
  await window.loadURL(origin);
}

if (!app.requestSingleInstanceLock({ trustedOrigin })) {
  app.quit();
} else {
  app.on("second-instance", (_event, _argv, _directory, launch) => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      if (typeof launch?.trustedOrigin === "string" && launch.trustedOrigin !== trustedOrigin) {
        dialog.showErrorBox("Blocktalk is already running",
          "Close this Blocktalk window, then reopen the shortcut to use its configured backend.");
      }
    }
  });
  app.whenReady().then(start).catch((error) => {
    console.error("Blocktalk could not start:", error);
    dialog.showErrorBox("Blocktalk could not start", error instanceof Error ? error.message : "Unexpected error.");
    app.quit();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (debUpdater?.isInstalling()) {
      preventQuitDuringUpdate(event);
      return;
    }
    if (debUpdateTimer) clearInterval(debUpdateTimer);
    if (server) {
      server.close();
      server.closeAllConnections();
    }
  });
}
