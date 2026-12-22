const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createUpdateController } = require("./update-controller.cjs");

test("startup skips initial enrollment and lookup errors do not stop the app", async () => {
  let state = {};
  const messages = [];
  const controller = createUpdateController({
    checker: { check: async () => { throw new Error("offline"); } },
    getCloudState: () => state,
    openDownloadPage: async () => { throw new Error("unexpected browser"); },
    dialog: { showMessageBox: async () => { throw new Error("dialog"); }, showErrorBox: (...args) => messages.push(args) },
  });
  await controller(true);
  assert.equal(messages.length, 0);
  await controller(false);
  assert.match(messages.pop()[1], /Set up cloud access/);
  state = { error: "offline" };
  await controller(true);
  assert.match(messages.pop()[1], /could not be loaded/);
  state = { credentials: {} };
  await controller(true);
  assert.match(messages.pop()[1], /continue using the current version/);
});

test("notifies for a newer version and opens the page only when the user chooses it", async () => {
  const messages = [], credentials = {}, opened = [];
  let choice = 0;
  const controller = createUpdateController({
    dialog: { showMessageBox: async (options) => { messages.push(options); return { response: choice }; } },
    checker: { check: async (value) => { assert.equal(value, credentials); return { version: "1.5.0" }; } },
    getCloudState: () => ({ credentials }),
    openDownloadPage: async () => { opened.push(true); },
  });
  await controller(true);
  assert.match(messages[0].message, /1\.5\.0/);
  assert.deepEqual(messages[0].buttons, ["Later", "Open download page"]);
  assert.equal(opened.length, 0);
  await controller(true);
  assert.equal(messages.length, 1);
  choice = 1;
  await controller(false);
  assert.equal(opened.length, 1);
});

test("does not overlap checks and reports manual up-to-date status", async () => {
  let complete;
  const messages = [];
  const controller = createUpdateController({
    dialog: { showMessageBox: async (options) => { messages.push(options); return { response: 0 }; } },
    checker: { check: () => new Promise((resolve) => { complete = resolve; }) },
    getCloudState: () => ({ credentials: {} }),
    openDownloadPage: async () => { throw new Error("unexpected browser"); },
  });
  const pending = controller(true);
  await controller(false);
  assert.match(messages[0].message, /already running/);
  complete(null);
  await pending;
  const current = controller(false);
  complete(null);
  await current;
  assert.match(messages[1].message, /up to date/);
});

test("uses stored credentials despite a backend configuration error and reports browser failures", async () => {
  const credentials = {}, messages = [];
  const controller = createUpdateController({
    dialog: { showMessageBox: async (options) => { messages.push(options); return { response: 1 }; } },
    checker: { check: async (value) => { assert.equal(value, credentials); return { version: "1.5.0" }; } },
    getCloudState: () => ({ credentials, error: "backend unavailable" }),
    openDownloadPage: async () => { throw new Error("no browser"); },
  });
  await controller(true);
  assert.match(messages[0].message, /available/);
  assert.match(messages[1].message, /Could not open/);
});
