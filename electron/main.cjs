const { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } = require("electron");
const { randomBytes } = require("node:crypto");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { getCompanionStatus } = require("./companion.cjs");
const { createMinecraftFolderStore } = require("./minecraft-folder.cjs");
const { childRequest, createCloudStore } = require("./cloud.cjs");
const { createLinuxUpdateChecker } = require("./linux-updater.cjs");
const { createUpdateController } = require("./update-controller.cjs");
const { getTrustedOrigin, getTrustedDownloadOrigin } = require("./trusted-origin.cjs");
const { proposedFixtureWrite, runFixtureWrite } = require("./fixture.cjs");
const { createLocalDiagnostic } = require("./local-diagnostic.cjs");
const { listLocalMods } = require("./mod-inventory.cjs");
const { createModActions } = require("./mod-actions.cjs");
const { createModInstaller, searchModrinth } = require("./mod-install.cjs");
const { createLocalCli } = require("./local-cli.cjs");
const { createLocalCliAgent } = require("./local-cli-agent.cjs");

let server;
let window;
let origin;
let cloudStore;
let cloudCredentials;
let cloudError;
let changingCloudAccess = false;
let fixtureProposed = false;
let latestChatRequest = null;
let localCliAgent;
let fixtureRunning = false;
let selectingMinecraftFolder = false;
let trustedOrigin;
let trustedDownloadOrigin;
let packagedConfigError;
let updateTimer;
try {
  trustedOrigin = getTrustedOrigin({
    isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath,
    environmentOrigin: process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN,
  });
  if (app.isPackaged && process.platform === "linux") {
    trustedDownloadOrigin = getTrustedDownloadOrigin({ resourcesPath: process.resourcesPath });
  }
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

async function loadCloud() {
  fixtureProposed = false;
  latestChatRequest = null;
  localCliAgent?.clear();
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
  const modActions = createModActions({
    folderStore: minecraftFolder,
    approvalFile: join(app.getPath("userData"), "mod-action-approval.json"),
    confirm: async ({ action, name, folder }) => {
      const answer = await dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Cancel", "Approve once", "Allow for this session", "Always allow for this folder"],
        defaultId: 0,
        cancelId: 0,
        message: `${action === "disable" ? "Disable" : "Enable"} ${name}?`,
        detail: `Close Minecraft first. In ${JSON.stringify(folder)}, rename ${name} to ${action === "disable" ? `${name}.disabled` : name.slice(0, -".disabled".length)}. Session approval ends when Blocktalk closes. Always allow persists until revoked in Settings and applies only while this folder is selected. Approval covers only enabling and disabling existing mods, not other commands.`,
      });
      return ["cancel", "once", "session", "app"][answer.response] ?? "cancel";
    },
  });
  const modInstaller = createModInstaller({
    folderStore: minecraftFolder,
    approvalFile: join(app.getPath("userData"), "mod-install-approval.json"),
    confirm: async (plan) => {
      const answer = await dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Cancel", "Approve once", "Allow for this session", "Always allow for this folder"],
        defaultId: 0,
        cancelId: 0,
        message: `Install ${plan.title} ${plan.versionNumber}?`,
        detail: `Close Minecraft first. Download ${plan.filename} from Modrinth for ${plan.loader}, Minecraft ${plan.gameVersion}, and place it in ${JSON.stringify(plan.folder)}/mods. Mods contain executable code when Minecraft loads them; a checksum does not prove safety. Session approval ends when Blocktalk closes. Always allow persists until revoked and applies only to Modrinth installations for this folder. It does not allow commands or sharing local files.`,
      });
      return ["cancel", "once", "session", "app"][answer.response] ?? "cancel";
    },
  });
  const localCli = createLocalCli({
    folderStore: minecraftFolder,
    approvalFile: join(app.getPath("userData"), "local-cli-approval.json"),
    confirmCommand: async ({ command, explanation, folder }) => {
      const answer = await dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Cancel", "Approve once", "Allow for this session", "Always allow for this folder"],
        defaultId: 0,
        cancelId: 0,
        message: "Run this local command?",
        detail: `Starts in ${JSON.stringify(folder)}. This folder is NOT a security boundary: commands have your laptop user's permissions and can read, change, delete, or send other files over the network. A command may disclose data independently of Blocktalk's output-sharing approval. Background processes may keep running after the command finishes or approval is revoked.\n\nCommand: ${JSON.stringify(command)}\nReason: ${explanation}\n\nSession approval ends when Blocktalk closes. Always allow permits future proposed commands for this folder until revoked in Settings.`,
      });
      return ["cancel", "once", "session", "app"][answer.response] ?? "cancel";
    },
    confirmDisclosure: async ({ command, sharedOutput, exitCode, truncated, timedOut }) => {
      const answer = await dialog.showMessageBox(window, {
        type: "warning",
        buttons: ["Do not share", "Share once", "Allow for this session", "Always allow for this folder"],
        defaultId: 0,
        cancelId: 0,
        message: "Send this command result to the backend and AI model?",
        detail: `Output can contain private files, credentials, or other sensitive information. This permission only controls what Blocktalk sends; commands themselves can use the network without it.\n\nCommand: ${JSON.stringify(command)}\nExit code: ${exitCode ?? "not available"}${truncated ? "\nOutput was truncated." : ""}${timedOut ? "\nCommand timed out." : ""}\n\nData to send:\n${JSON.stringify(sharedOutput)}\n\nSession approval ends when Blocktalk closes. Always allow applies to future command results for this folder until revoked in Settings.`,
      });
      return ["cancel", "once", "session", "app"][answer.response] ?? "cancel";
    },
  });
  localCliAgent = createLocalCliAgent({
    cli: localCli,
    request: (path, method, body) => {
      if (!cloudCredentials || cloudError) throw new Error("Cloud access is unavailable.");
      return cloudStore.request(cloudCredentials, path, method, body);
    },
  });
  cloudStore = createCloudStore({
    folderStore: minecraftFolder,
    safeStorage, platform: process.platform, file: cloudFile,
    trustedOrigin, version: app.getVersion(),
  });
  await loadCloud();
  const checker = app.isPackaged && process.platform === "linux"
    ? createLinuxUpdateChecker({
      cloudStore, publicKeyPath: join(process.resourcesPath, "blocktalk-update-public-key.pem"),
      version: app.getVersion(),
    })
    : null;
  const checkForUpdates = checker && createUpdateController({
    dialog, checker, getCloudState: () => ({ credentials: cloudCredentials, error: cloudError }),
    getWindow: () => window && !window.isDestroyed() ? window : null,
    openDownloadPage: () => shell.openExternal(`${trustedDownloadOrigin}/`),
  });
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
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!/^https?:\/\//i.test(url) || /[\u0000-\u0020\u007f]/.test(url) || !URL.canParse(url)) return { action: "deny" };
    const link = new URL(url);
    if (link.username || link.password) return { action: "deny" };
    void dialog.showMessageBox(window, {
      type: "question", buttons: ["Cancel", "Open link"], defaultId: 0, cancelId: 0,
      message: "Open this link in your browser?",
      detail: `AI responses can contain incorrect or unsafe links. Check the address before continuing.\n\n${link.href}`,
    }).then(({ response }) => {
      if (response === 1) return shell.openExternal(link.href);
    }).catch(() => {
      dialog.showErrorBox("Could not open link", "The link could not be opened in your browser.");
    });
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.once("ready-to-show", () => {
    window.show();
    if (checkForUpdates) void checkForUpdates(true);
  });
  window.on("closed", () => { window = null; });
  if (checkForUpdates) {
    updateTimer = setInterval(() => { void checkForUpdates(true); }, 4 * 60 * 60 * 1000);
    updateTimer.unref();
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
  ipcMain.handle("companion:local-diagnostic", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid companion request.");
    return runLocalDiagnostic();
  });
  ipcMain.handle("minecraft:folder", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft folder request.");
    return minecraftFolder.load();
  });
  ipcMain.handle("minecraft:list-mods", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft inventory request.");
    return listLocalMods(minecraftFolder);
  });
  ipcMain.handle("minecraft:mod-action", async (event, action, name) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod action request.");
    return modActions.change(action, name);
  });
  ipcMain.handle("minecraft:mod-action-scope", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod action request.");
    return modActions.scope();
  });
  ipcMain.handle("minecraft:revoke-mod-actions", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod action request.");
    return modActions.revoke();
  });
  ipcMain.handle("minecraft:install-mod", async (event, projectId, loader, version) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod installation request.");
    return modInstaller.install(projectId, loader, version);
  });
  ipcMain.handle("minecraft:search-mods", async (event, query, loader, version) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod search request.");
    return searchModrinth(query, loader, version);
  });
  ipcMain.handle("minecraft:mod-install-scope", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod installation request.");
    return modInstaller.scope();
  });
  ipcMain.handle("minecraft:revoke-mod-install", async (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid Minecraft mod installation request.");
    return modInstaller.revoke();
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
  ipcMain.handle("local-cli:scope", async (event, kind) => {
    if (!isMainRequest(event)) throw new Error("Invalid local command request.");
    return localCli.scope(kind);
  });
  ipcMain.handle("local-cli:revoke", async (event, kind) => {
    if (!isMainRequest(event)) throw new Error("Invalid local command request.");
    return localCli.revoke(kind);
  });
  ipcMain.handle("local-cli:run", async (event, conversationId) => {
    if (!isMainRequest(event)) throw new Error("Invalid local command request.");
    return localCliAgent.run(conversationId);
  });
  ipcMain.handle("local-cli:share", async (event, conversationId, id) => {
    if (!isMainRequest(event)) throw new Error("Invalid local command request.");
    return localCliAgent.share(conversationId, id);
  });
  ipcMain.handle("cloud:status", (event) => {
    if (!isMainRequest(event)) throw new Error("Invalid cloud request.");
    if (cloudError) return { mode: "error", message: cloudError };
    return { mode: cloudCredentials ? "device" : "needs-key" };
  });
  ipcMain.handle("cloud:request", async (event, path, method, body) => {
    if (!isMainRequest(event) || !cloudCredentials || cloudError) throw new Error("Cloud access is unavailable.");
    const route = childRequest(path, method, body);
    const isChat = method === "POST" && /^\/api\/conversations\/[a-f0-9-]{36}\/messages$/i.test(route);
    const changesConversation = (route === "/api/conversations" && ["POST", "DELETE"].includes(method))
      || (/^\/api\/conversations\/[a-f0-9-]{36}$/i.test(route) && ["GET", "DELETE"].includes(method));
    if (changesConversation) {
      latestChatRequest = null;
      fixtureProposed = false;
      localCliAgent.clear();
    }
    const chatRequest = isChat ? Symbol("chat request") : null;
    if (chatRequest) {
      if (typeof body !== "string") throw new Error("Invalid chat request.");
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new Error("Invalid chat request.");
      }
      if (payload && Object.hasOwn(payload, "localCommandResult")) {
        throw new Error("Local command output requires separate local approval.");
      }
      latestChatRequest = chatRequest;
      fixtureProposed = false;
      localCliAgent.clear();
    }
    const response = await cloudStore.request(cloudCredentials, route, method, body);
    if (chatRequest && chatRequest === latestChatRequest && isMainRequest(event)) {
      fixtureProposed = proposedFixtureWrite(body, response);
      localCliAgent.register(route.split("/")[3], body, response);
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
      if (checkForUpdates) void checkForUpdates(true);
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
      ...(checkForUpdates ? [{ label: "Check for Updates…", click: () => { void checkForUpdates(false); } }] : []),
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
  app.on("before-quit", () => {
    if (updateTimer) clearInterval(updateTimer);
    if (server) {
      server.close();
      server.closeAllConnections();
    }
  });
}
