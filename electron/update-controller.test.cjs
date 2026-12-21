const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createUpdateController } = require("./update-controller.cjs");

test("startup skips initial enrollment, warns on cloud errors, and handles dialog rejection", async () => {
  let state = {};
  const messages = [];
  const controller = createUpdateController({
    app: {}, updater: { checkAndInstall: async () => { throw new Error("offline"); } },
    getCloudState: () => state,
    dialog: { showMessageBox: async () => { throw new Error("dialog"); }, showErrorBox: (...args) => messages.push(args) },
  });
  assert.equal(await controller(true), false);
  assert.equal(messages.length, 0);
  await controller(false);
  assert.match(messages.pop()[1], /Set up cloud access/);
  state = { error: "offline" };
  await controller(true);
  assert.match(messages.pop()[1], /could not be loaded/);
  state = { credentials: {} };
  assert.equal(await controller(true), false);
  assert.match(messages.pop()[1], /continue using the current version/);
});

test("successful update relaunches and exits; concurrent checks do not overlap", async () => {
  let complete;
  const calls = [], messages = [];
  const controller = createUpdateController({
    app: { relaunch: (options) => calls.push(options), exit: (code) => calls.push(code) },
    dialog: { showMessageBox: async (options) => messages.push(options) },
    updater: { checkAndInstall: () => new Promise((resolve) => { complete = resolve; }) },
    getCloudState: () => ({ credentials: {} }), appImage: "/app.AppImage", args: ["--example"],
  });
  const pending = controller(true);
  assert.equal(await controller(false), false);
  assert.match(messages[0].message, /already running/);
  complete(true);
  assert.equal(await pending, true);
  assert.deepEqual(calls, [{ execPath: "/app.AppImage", args: ["--example"] }, 0]);
});

test("runtime check reports when already current", async () => {
  const messages = [];
  const controller = createUpdateController({
    app: {}, dialog: { showMessageBox: async (options) => messages.push(options) },
    updater: { checkAndInstall: async () => false }, getCloudState: () => ({ credentials: {} }),
  });
  assert.equal(await controller(false), false);
  assert.match(messages[0].message, /up to date/);
});

test("stored credentials can still update when the backend configuration check fails", async () => {
  const credentials = {}, calls = [];
  const controller = createUpdateController({
    app: {},
    dialog: { showMessageBox: async (options) => calls.push(options.type) },
    updater: { checkAndInstall: async (value) => { calls.push(value); return false; } },
    getCloudState: () => ({ credentials, error: "backend unavailable" }),
  });
  assert.equal(await controller(true), false);
  assert.deepEqual(calls, [credentials, "warning"]);
});
