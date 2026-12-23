const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { mkdtemp, mkdir, readFile, realpath, rm, writeFile } = require("node:fs/promises");
const Module = require("node:module");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { childRequest, validateOrigin } = require("./cloud.cjs");

test("desktop IPC binds chat proposals and requires separate disclosure for actual local command output", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "blocktalk-main-cli-")));
  const selected = join(root, "selected");
  const handlers = new Map();
  const requests = [];
  const openedLinks = [];
  const linkErrors = [];
  let browserUnavailable = false;
  const dialogs = [];
  const answers = [1, 0, 1];
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false, dock: { setIcon() {} },
    getPath: () => root, getAppPath: () => root, getVersion: () => "0.0.0",
    requestSingleInstanceLock: () => true, whenReady: async () => {}, quit() {},
  });
  let ready;
  const loaded = new Promise((resolve) => { ready = resolve; });
  let window;
  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: "" };
      this.webContents.setWindowOpenHandler = (handler) => { this.openLink = handler; };
    }
    async loadURL(url) { this.webContents.mainFrame.url = url; ready(); }
    show() {}
  }
  const fakeElectron = {
    app, BrowserWindow: FakeWindow,
    dialog: {
      showMessageBox: async (_window, options) => { dialogs.push(options); return { response: answers.shift() }; },
      showErrorBox: (title, message) => { linkErrors.push({ title, message }); },
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    Menu: { setApplicationMenu() {}, buildFromTemplate: (template) => template },
    safeStorage: {},
    session: { fromPartition: () => ({
      webRequest: { onBeforeSendHeaders() {} },
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {},
    }) },
    shell: { openExternal: async (url) => {
      if (browserUnavailable) throw new Error("No default browser");
      openedLinks.push(url);
    } },
  };
  const fakeCloud = {
    childRequest, validateOrigin,
    createCloudStore: ({ folderStore }) => {
      assert.equal(typeof folderStore.load, "function");
      return ({
      load: async () => ({ origin: "https://example.test", secret: "test-secret" }),
      checkBackend: async () => {},
      request: async (credentials, path, method, body) => {
        const parsed = body ? JSON.parse(body) : undefined;
        requests.push({ path, method, body: parsed });
        const proposal = parsed?.content
          ? { command: "printf hello > result.txt; cat result.txt", explanation: "Create and read a file." }
          : undefined;
        return { status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ type: "done", localCommandProposed: proposal })}\n\n` };
      },
      });
    },
  };
  const originalLoad = Module._load;
  try {
    await mkdir(selected);
    await mkdir(join(root, "desktop-build"));
    await writeFile(join(root, "desktop-build", "server.mjs"), `
      import { createServer } from "node:http";
      export function createAppServer() { return createServer((_req, res) => res.end("test")); }
    `);
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return fakeElectron;
      if (request === "./cloud.cjs") return fakeCloud;
      if (request === "./minecraft-folder.cjs") return {
        createMinecraftFolderStore: () => ({ load: async () => ({ path: selected, available: true }) }),
      };
      return originalLoad.call(this, request, parent, isMain);
    };
    require("./main.cjs");
    await loaded;
    Module._load = originalLoad;
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const id = "00000000-0000-4000-8000-000000000001";
    const route = `/api/conversations/${id}/messages`;
    const payload = JSON.stringify({ content: "Create and read a file", localTools: true });
    await handlers.get("cloud:request")(event, route, "POST", payload);
    await handlers.get("cloud:request")(event, `/api/conversations/${id}`, "DELETE");
    await assert.rejects(handlers.get("local-cli:run")(event, id), /No current/);
    await handlers.get("cloud:request")(event, route, "POST", payload);
    const result = await handlers.get("local-cli:run")(event, id);
    assert.equal(result.status, "completed");
    assert.equal(Object.hasOwn(result, "output"), false);
    assert.equal(await readFile(join(selected, "result.txt"), "utf8"), "hello");
    assert.deepEqual(await handlers.get("local-cli:share")(event, id, result.id), { status: "cancelled" });
    assert.equal(requests.length, 3);
    assert.match(dialogs[1].detail, /hello/);
    assert.equal((await handlers.get("local-cli:share")(event, id, result.id)).status, "shared");
    assert.equal(requests[3].body.localCommandResult.output, "hello");
    await assert.rejects(handlers.get("cloud:request")(event, `/api/x/../../api/conversations/${id}/messages`, "POST",
      JSON.stringify({ localTools: true, localCommandResult: { command: "x", output: "secret", exitCode: 0 } })),
    /separate local approval/);
    await handlers.get("local-cli:revoke")(event, "command");
    await handlers.get("local-cli:revoke")(event, "disclosure");
    assert.equal(await handlers.get("local-cli:scope")(event, "command"), "ask");
    const dialogCount = dialogs.length;
    for (const url of ["javascript:alert(1)", "file:///tmp/test", "data:text/html,test", "minecraft://test", "//example.test", "https://user:password@example.test/", "https://", "https://example.test/\n"]) {
      assert.deepEqual(window.openLink({ url }), { action: "deny" });
    }
    assert.equal(dialogs.length, dialogCount);
    for (const response of [0, 1]) {
      answers.push(response);
      assert.deepEqual(window.openLink({ url: "https://example.test/guide" }), { action: "deny" });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(dialogs.at(-1).defaultId, 0);
      assert.match(dialogs.at(-1).detail, /https:\/\/example.test\/guide/);
      assert.equal(openedLinks.length, response);
    }
    assert.deepEqual(openedLinks, ["https://example.test/guide"]);
    browserUnavailable = true;
    answers.push(1);
    assert.deepEqual(window.openLink({ url: "https://example.test/guide" }), { action: "deny" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(linkErrors, [{ title: "Could not open link", message: "The link could not be opened in your browser." }]);
  } finally {
    Module._load = originalLoad;
    app.emit("before-quit");
    await rm(root, { recursive: true, force: true });
  }
});
