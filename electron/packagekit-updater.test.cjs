const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { createTransactionClient, createDebUpdater, installedPackage, packageId, parseUbuntu2204, ONLY_TRUSTED } = require("./packagekit-updater.cjs");

const OWNER = ":1.42";
const PATH = "/12_1234abcd";
const TRANSACTION = "org.freedesktop.PackageKit.Transaction";
const ID = "blocktalk-desktop;2.0.0-1;amd64;repo";

function fakeBus(onCall = () => {}) {
  const connection = new EventEmitter();
  const calls = [];
  const bus = {
    connection, calls, closed: false,
    async invoke(message) {
      calls.push(message);
      if (message.member === "GetNameOwner") return OWNER;
      if (message.member === "GetConnectionUnixUser") return 0;
      if (message.member === "CreateTransaction") return PATH;
      return onCall(message, bus);
    },
    async close() { bus.closed = true; },
    signal(member, signature, body, sender = OWNER) {
      connection.emit("message", { type: 4, sender, path: PATH, interface: TRANSACTION, member, signature, body });
    },
  };
  return bus;
}

test("PackageKit checks sender and finishes only on a verified success signal", async () => {
  const packages = [];
  const bus = fakeBus((message, target) => {
    if (message.member === "GetUpdates") {
      setImmediate(() => {
        target.signal("Package", "uss", [5, ID, ""], ":1.999");
        target.signal("Finished", "uu", [1, 0], ":1.999");
        target.signal("Package", "uss", [5, ID, ""]);
        target.signal("Finished", "uu", [1, 0]);
      });
    }
  });
  const client = createTransactionClient({ createBus: () => bus, timeout: 1000 });
  await client.run("GetUpdates", [2n], "t", { onPackage: (...args) => packages.push(args) });
  assert.deepEqual(packages, [[5, ID]]);
  assert.equal(bus.closed, true);
  assert.equal(bus.calls.find((call) => call.member === "SetHints").body[0][0], "interactive=true");
  assert.equal(bus.calls.find((call) => call.member === "GetUpdates").destination, OWNER);
  assert.ok(bus.calls.some((call) => call.member === "AddMatch" && call.body[0].includes(`sender='${OWNER}'`)));
});

test("error signals, cancellation and timeout are not success", async () => {
  for (const [mode, expected] of [["error", "failed"], ["cancel", "cancelled"], ["timeout", "unknown"]]) {
    const bus = fakeBus((message, target) => {
      if (message.member !== "UpdatePackages" || mode === "timeout") return;
      setImmediate(() => {
        if (mode === "error") target.signal("ErrorCode", "us", [1, "failed"]);
        target.signal("Finished", "uu", [mode === "cancel" ? 3 : 1, 0]);
      });
    });
    const client = createTransactionClient({ createBus: () => bus, timeout: 30 });
    await assert.rejects(client.run("UpdatePackages", [ONLY_TRUSTED, [ID]], "tas"), (error) => error.outcome === expected);
    assert.equal(bus.closed, true);
    if (mode === "timeout") assert.ok(bus.calls.some((call) => call.member === "Cancel"));
  }
});

test("controller updates only the fixed package and verifies installed version", async () => {
  let version = "1.0.0";
  const calls = [];
  const client = {
    async run(method, body, _signature, options) {
      calls.push({ method, body });
      if (method === "GetUpdates") {
        options.onPackage(5, "other;2.0.0;amd64;repo");
        options.onPackage(5, ID);
      } else {
        version = "2.0.0-1";
      }
    },
  };
  const compare = async (left, relation, right) => relation === "ge" ? left >= right : left > right;
  const updater = createDebUpdater({ client, getInstalled: async () => version, compare, executable: "/app" });
  assert.equal((await updater.check()).phase, "available");
  assert.equal((await updater.install()).phase, "installed");
  assert.deepEqual(calls.at(-1), { method: "UpdatePackages", body: [2n, [ID]] });
  assert.equal(updater.isInstalling(), false);
  await assert.rejects(updater.install(), /No package update/);
});

test("unverified installation locks retries; blocked and equal versions do not advertise updates", async () => {
  let info = 9;
  const client = {
    async run(method, _body, _signature, options) {
      if (method === "GetUpdates") options.onPackage(info, ID);
    },
  };
  let version = "1.0.0";
  const updater = createDebUpdater({ client, getInstalled: async () => version,
    compare: async (a, op, b) => op === "gt" ? a > b : a >= b });
  assert.equal((await updater.check()).phase, "current");
  info = 5;
  version = "2.0.0-1";
  assert.equal((await updater.check()).phase, "current");
  version = "1.0.0";
  assert.equal((await updater.check()).phase, "available");
  assert.equal((await updater.install()).phase, "unknown");
  assert.equal((await updater.check()).phase, "unknown");
  await assert.rejects(updater.install(), /No package update/);
});

test("missing PackageKit and non-installed packages never produce an update", async () => {
  let called = false;
  const missing = { async run() { called = true; throw new Error("PackageKit missing"); } };
  const notInstalled = createDebUpdater({ client: missing, getInstalled: async () => null });
  assert.equal((await notInstalled.check()).phase, "current");
  assert.equal(called, false);
  const installed = createDebUpdater({ client: missing, getInstalled: async () => "1.0" });
  assert.equal((await installed.check()).phase, "unavailable");
  await assert.rejects(installed.install(), /No package update/);
});

test("package ownership distinguishes an unowned executable from a failed dpkg query", async () => {
  const resolvePath = async () => "/opt/Blocktalk/blocktalk";
  assert.equal(await installedPackage("/app", { resolvePath, run: async () => {
    throw Object.assign(new Error("not found"), { code: 1 });
  } }), null);
  await assert.rejects(() => installedPackage("/app", { resolvePath, run: async () => {
    throw Object.assign(new Error("dpkg failed"), { code: 2 });
  } }), /dpkg failed/);
});

test("cancellation is requested on the owning connection and waits for Finished", async () => {
  let bus;
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  bus = fakeBus((message, target) => {
    if (message.member === "UpdatePackages") started();
    if (message.member === "Cancel") setImmediate(() => target.signal("Finished", "uu", [3, 0]));
  });
  const client = createTransactionClient({ createBus: () => bus, timeout: 1000 });
  const running = client.run("UpdatePackages", [ONLY_TRUSTED, [ID]], "tas");
  await ready;
  await client.cancel();
  await assert.rejects(running, (error) => error.outcome === "cancelled");
  const cancel = bus.calls.find((message) => message.member === "Cancel");
  assert.equal(cancel.destination, OWNER);
  assert.equal(cancel.path, PATH);
});

test("owner replacement leaves update outcome unknown and does not accept a spoofed completion", async () => {
  const bus = fakeBus((message, target) => {
    if (message.member !== "UpdatePackages") return;
    setImmediate(() => {
      target.signal("Finished", "uu", [1, 0], ":1.999");
      target.connection.emit("message", {
        type: 4, sender: "org.freedesktop.DBus", interface: "org.freedesktop.DBus",
        member: "NameOwnerChanged", body: ["org.freedesktop.PackageKit", OWNER, ":1.999"],
      });
    });
  });
  const client = createTransactionClient({ createBus: () => bus, timeout: 1000 });
  await assert.rejects(client.run("UpdatePackages", [ONLY_TRUSTED, [ID]], "tas"), (error) => error.outcome === "unknown");
});

test("refuses a PackageKit owner that is not root", async () => {
  const bus = fakeBus();
  const invoke = bus.invoke.bind(bus);
  bus.invoke = (message) => message.member === "GetConnectionUnixUser" ? Promise.resolve(1000) : invoke(message);
  const client = createTransactionClient({ createBus: () => bus, timeout: 1000 });
  await assert.rejects(client.run("GetUpdates", [2n], "t"), /not owned by the system administrator/);
  assert.equal(bus.calls.some((message) => message.member === "CreateTransaction"), false);
});

test("same-version candidates from multiple trusted sources are accepted", async () => {
  let selected;
  const client = {
    async run(method, body, _signature, options) {
      if (method === "GetUpdates") {
        options.onPackage(5, ID);
        options.onPackage(5, "blocktalk-desktop;2.0.0-1;amd64;other-trusted-repo");
      } else {
        selected = body[1];
        throw Object.assign(new Error("cancelled"), { outcome: "cancelled" });
      }
    },
  };
  const updater = createDebUpdater({ client, getInstalled: async () => "1.0.0", compare: async () => true });
  assert.equal((await updater.check()).phase, "available");
  assert.equal((await updater.install()).phase, "failed");
  assert.deepEqual(selected, [ID]);
});

test("package ID validation rejects other packages and architectures", () => {
  assert.equal(packageId("other;2.0;amd64;repo"), null);
  assert.equal(packageId("blocktalk-desktop;2.0;arm64;repo"), null);
  assert.equal(packageId("blocktalk-desktop;2.0;amd64;"), null);
  assert.deepEqual(packageId(ID), { id: ID, version: "2.0.0-1" });
});

test("distribution detection fails closed outside Ubuntu 22.04", () => {
  assert.equal(parseUbuntu2204('ID=ubuntu\nVERSION_ID="22.04"\n'), true);
  assert.equal(parseUbuntu2204('ID=ubuntu\nVERSION_ID="24.04"\n'), false);
  assert.equal(parseUbuntu2204('ID=debian\nVERSION_ID="22.04"\n'), false);
  assert.equal(parseUbuntu2204('ID=ubuntu\nID=debian\nVERSION_ID="22.04"\n'), false);
});

test("D-Bus wire round trip preserves transaction ownership, flags and completion", async () => {
  const dbus = require("dbus-native");
  const broker = dbus.createBroker();
  const address = await new Promise((resolve, reject) => broker.listen({ port: 0, host: "127.0.0.1" },
    (error, value) => error ? reject(error) : resolve(value)));
  const service = dbus.createClient({ busAddress: address, timeout: 1000 });
  service.connection.on("error", () => {});
  const transaction = new EventEmitter();
  let received;
  transaction.SetHints = () => null;
  transaction.UpdatePackages = (flags, ids) => {
    received = { flags, ids };
    setImmediate(() => transaction.emit("Finished", 1, 0));
    return null;
  };
  service.exportInterface({ CreateTransaction: () => PATH }, "/org/freedesktop/PackageKit", {
    name: "org.freedesktop.PackageKit", methods: { CreateTransaction: ["", "o"] },
  });
  service.exportInterface(transaction, PATH, {
    name: TRANSACTION, methods: { SetHints: ["as", ""], UpdatePackages: ["tas", ""] },
    signals: { Finished: ["uu"] },
  });
  try {
    await service.requestName("org.freedesktop.PackageKit", 0);
    const client = createTransactionClient({
      createBus() {
        const bus = dbus.createClient({ busAddress: address, timeout: 1000 });
        const invoke = bus.invoke.bind(bus);
        // The library's in-process broker deliberately has no service activation.
        bus.invoke = (message, options) => message.member === "StartServiceByName" ? Promise.resolve(2) : invoke(message, options);
        return bus;
      },
      timeout: 2000,
      expectedOwnerUid: process.getuid(),
    });
    await client.run("UpdatePackages", [ONLY_TRUSTED, [ID]], "tas");
    assert.deepEqual(received, { flags: 2n, ids: [ID] });
  } finally {
    await service.close();
    await new Promise((resolve) => broker.close(resolve));
  }
});
