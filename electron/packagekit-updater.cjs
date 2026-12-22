const { execFile } = require("node:child_process");
const { open, realpath } = require("node:fs/promises");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const PACKAGE = "blocktalk-desktop";
const SERVICE = "org.freedesktop.PackageKit";
const ROOT = "/org/freedesktop/PackageKit";
const TRANSACTION = `${SERVICE}.Transaction`;
const DBUS = "org.freedesktop.DBus";
const DBUS_PATH = "/org/freedesktop/DBus";
const ONLY_TRUSTED = 2n;
const FILTER_NONE = 2n;
const CALL_TIMEOUT = 30_000;
const AUTH_TIMEOUT = 180_000;
const TRANSACTION_TIMEOUT = 20 * 60_000;

function parseUbuntu2204(text) {
  const lines = text.split(/\r?\n/);
  const ids = lines.filter((line) => line.startsWith("ID="));
  const versions = lines.filter((line) => line.startsWith("VERSION_ID="));
  return ids.length === 1 && /^ID=(?:ubuntu|"ubuntu")$/.test(ids[0])
    && versions.length === 1 && /^VERSION_ID=(?:22\.04|"22\.04")$/.test(versions[0]);
}

async function isUbuntu2204() {
  const file = await open("/etc/os-release", "r");
  try {
    const bytes = Buffer.alloc(8193);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead === bytes.length) return false;
    return parseUbuntu2204(bytes.subarray(0, bytesRead).toString("utf8"));
  } finally {
    await file.close();
  }
}

async function command(file, args) {
  return execFileAsync(file, args, { timeout: 5000, maxBuffer: 64 * 1024, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
}

async function installedPackage(executable, { resolvePath = realpath, run = command } = {}) {
  const path = await resolvePath(executable);
  let owner;
  try {
    ({ stdout: owner } = await run("/usr/bin/dpkg-query", ["--search", "--", path]));
  } catch (error) {
    if (error.code === 1 && !error.signal && !error.killed) return null;
    throw error;
  }
  if (owner.trim() !== `${PACKAGE}: ${path}` && owner.trim() !== `${PACKAGE}:amd64: ${path}`) return null;
  const { stdout } = await run("/usr/bin/dpkg-query", [
    "--show", "--showformat=${db:Status-Status}|${Version}|${Architecture}", PACKAGE,
  ]);
  const [status, version, arch, extra] = stdout.split("|");
  if (status !== "installed" || arch !== "amd64" || !version || extra !== undefined) return null;
  return version;
}

async function versionAtLeast(left, relation, right) {
  try {
    await command("/usr/bin/dpkg", ["--compare-versions", left, relation, right]);
    return true;
  } catch (error) {
    if (error.code === 1 && !error.signal && !error.killed) return false;
    throw error;
  }
}

function packageId(id) {
  if (typeof id !== "string" || id.length > 1024) return null;
  const parts = id.split(";");
  if (parts.length !== 4 || parts[0] !== PACKAGE || parts[2] !== "amd64"
    || !/^[0-9][A-Za-z0-9.+:~\-]*$/.test(parts[1]) || !parts[3]) return null;
  return { id, version: parts[1] };
}

function createTransactionClient({ createBus = () => require("dbus-native").createClient({
  busAddress: "unix:path=/var/run/dbus/system_bus_socket", timeout: CALL_TIMEOUT,
}), timeout = TRANSACTION_TIMEOUT, expectedOwnerUid = 0 } = {}) {
  let active;
  async function run(method, body, signature, { onPackage = () => {}, onProgress = () => {} } = {}) {
    if (active) throw new Error("A package transaction is already running.");
    const bus = createBus();
    const state = { bus, path: null, owner: null, started: false, finished: false };
    active = state;
    let timer;
    let settle;
    const completion = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    // Handle a disconnect even while setup or authorization is in progress.
    const fail = () => {
      state.lost = true;
      settle.reject(new Error("PackageKit connection was lost; the transaction outcome is unknown."));
    };
    bus.connection.on("error", fail);
    bus.connection.on("close", fail);
    const call = (destination, path, iface, member, args = [], sig = "", options = {}) => bus.invoke({
      destination, path, interface: iface, member, signature: sig, body: args,
    }, { timeout: options.timeout || CALL_TIMEOUT });
    const onMessage = (message) => {
      if (message.type !== 4) return;
      if (message.sender === DBUS && message.interface === DBUS && message.member === "NameOwnerChanged"
        && message.body?.[0] === SERVICE && message.body?.[1] === state.owner && message.body?.[2] !== state.owner) {
        fail();
      }
      if (!state.owner || message.sender !== state.owner || message.path !== state.path) return;
      if (message.interface === TRANSACTION && message.member === "Package" && message.signature === "uss") {
        onPackage(message.body[0], message.body[1]);
      } else if (message.interface === TRANSACTION && message.member === "ErrorCode" && message.signature === "us") {
        state.error = true;
      } else if (message.interface === TRANSACTION && message.member === "Finished" && message.signature === "uu") {
        state.finished = true;
        if (message.body[0] === 1 && !state.error) settle.resolve();
        else if (message.body[0] === 3 || message.body[0] === 9) {
          settle.reject(Object.assign(new Error("Package update cancelled."), { outcome: "cancelled" }));
        } else {
          settle.reject(Object.assign(new Error("PackageKit reported that the transaction failed."), { outcome: "failed" }));
        }
      } else if (message.interface === "org.freedesktop.DBus.Properties" && message.member === "PropertiesChanged"
        && message.signature === "sa{sv}as" && message.body?.[0] === TRANSACTION) {
        const props = message.body[1];
        onProgress({ percentage: Number.isInteger(props?.Percentage) && props.Percentage <= 100 ? props.Percentage : null,
          allowCancel: props?.AllowCancel === true });
      }
    };
    bus.connection.on("message", onMessage);
    // Attach a rejection handler immediately, including while setup is awaiting replies.
    completion.catch(() => {});
    timer = setTimeout(() => {
      state.lost = true;
      settle.reject(new Error("PackageKit timed out; the transaction outcome is unknown."));
    }, timeout);
    try {
      await call(DBUS, DBUS_PATH, DBUS, "AddMatch", [`type='signal',sender='${DBUS}',interface='${DBUS}',member='NameOwnerChanged',arg0='${SERVICE}'`], "s");
      await call(DBUS, DBUS_PATH, DBUS, "StartServiceByName", [SERVICE, 0], "su");
      state.owner = await call(DBUS, DBUS_PATH, DBUS, "GetNameOwner", [SERVICE], "s");
      if (typeof state.owner !== "string" || !/^:\d+\.\d+$/.test(state.owner)) throw new Error("Invalid PackageKit owner.");
      const ownerUid = await call(DBUS, DBUS_PATH, DBUS, "GetConnectionUnixUser", [state.owner], "s");
      if (ownerUid !== expectedOwnerUid) throw new Error("PackageKit is not owned by the system administrator.");
      state.path = await call(state.owner, ROOT, SERVICE, "CreateTransaction");
      // PackageKit 1.2.5 generates a root-level /<counter>_<8 hex> object path.
      if (typeof state.path !== "string" || !/^\/\d+_[a-f0-9]{8}$/.test(state.path)) {
        throw new Error("Invalid PackageKit transaction.");
      }
      await call(DBUS, DBUS_PATH, DBUS, "AddMatch", [`type='signal',sender='${state.owner}',path='${state.path}'`], "s");
      await call(state.owner, state.path, TRANSACTION, "SetHints", [["interactive=true"]], "as");
      if (state.lost) throw new Error("PackageKit connection was lost before the transaction started.");
      state.started = true;
      Promise.resolve(call(state.owner, state.path, TRANSACTION, method, body, signature, {
        timeout: method === "UpdatePackages" ? AUTH_TIMEOUT : CALL_TIMEOUT,
      })).catch((error) => settle.reject(error));
      await completion;
    } catch (error) {
      if (state.started && !state.finished) error.outcome = "unknown";
      throw error;
    } finally {
      clearTimeout(timer);
      if (state.started && !state.finished) {
        try { await call(state.owner, state.path, TRANSACTION, "Cancel", [], "", { timeout: 5000 }); } catch { /* Outcome remains unknown. */ }
      }
      bus.connection.removeListener("message", onMessage);
      // All calls have settled; do not let an unresponsive peer keep the socket alive.
      void bus.close().catch(() => {});
      bus.connection.stream?.destroy();
      active = null;
    }
  }
  async function cancel() {
    if (!active?.started || active.finished) throw new Error("No cancellable transaction is running.");
    await active.bus.invoke({ destination: active.owner, path: active.path, interface: TRANSACTION, member: "Cancel",
      signature: "", body: [] }, { timeout: 5000 });
  }
  return { run, cancel };
}

function createDebUpdater({ executable, client = createTransactionClient(), getInstalled = installedPackage,
  compare = versionAtLeast } = {}) {
  let state = { phase: "checking" };
  let candidate;
  let busy = false;
  let locked = false;
  const status = () => ({ ...state });
  async function findUpdate() {
    const installed = await getInstalled(executable);
    if (!installed) return null;
    let update = null;
    let ambiguous = false;
    await client.run("GetUpdates", [FILTER_NONE], "t", {
      onPackage(info, id) {
        const found = packageId(id);
        // Ubuntu 22.04 PackageKit update severities; ignore blocked and affected packages.
        if (found && ([3, 4, 5, 6, 7, 8, 26].includes(info))) {
          if (update && update.version !== found.version) ambiguous = true;
          else if (!update) update = found;
        }
      },
    });
    if (ambiguous) throw new Error("Ambiguous update candidates.");
    if (!update || !(await compare(update.version, "gt", installed))) return null;
    return { ...update, installed };
  }
  async function check() {
    if (busy || locked) return status();
    busy = true;
    state = { phase: "checking" };
    try {
      candidate = await findUpdate();
      state = { phase: candidate ? "available" : "current" };
    } catch {
      candidate = null;
      state = { phase: "unavailable", message: "Could not check system updates. Check PackageKit and your software sources." };
    } finally {
      busy = false;
    }
    return status();
  }
  async function install() {
    if (busy || locked || state.phase !== "available" || !candidate) throw new Error("No package update is available.");
    busy = true;
    state = { phase: "installing", message: "Checking the update…" };
    try {
      const current = await findUpdate();
      if (!current) {
        candidate = null;
        state = { phase: "current", message: "The update is no longer available." };
        return status();
      }
      state = { phase: "installing", message: "Waiting for system authorization or the package manager…" };
      await client.run("UpdatePackages", [ONLY_TRUSTED, [current.id]], "tas", {
        onProgress(progress) {
          state = { phase: state.phase === "cancelling" ? "cancelling" : "installing",
            message: "Installing the system update…", ...progress };
        },
      });
      let verified = false;
      try {
        const installed = await getInstalled(executable);
        verified = Boolean(installed && await compare(installed, "ge", current.version)
          && await compare(installed, "gt", current.installed));
      } catch {
        // A successful transaction is not proof of the installed version.
      }
      if (!verified) {
        locked = true;
        state = { phase: "unknown", message: "PackageKit finished, but the installed version could not be verified. Check system updates before retrying." };
      } else {
        candidate = null;
        state = { phase: "installed", message: "Update installed and verified. Close and reopen Blocktalk when ready." };
      }
    } catch (error) {
      candidate = null;
      if (error.outcome === "unknown") {
        locked = true;
        state = { phase: "unknown", message: "The update result is unknown and may still be running. Check system updates before retrying." };
      } else {
        state = { phase: "failed", message: error.outcome === "cancelled" ? "Update cancelled." : "Update failed. Check system updates before trying again." };
      }
    } finally {
      busy = false;
    }
    return status();
  }
  async function cancel() {
    if (state.phase !== "installing") throw new Error("No update is running.");
    state = { phase: "cancelling", message: "Requesting cancellation; the system may need time to stop." };
    try {
      await client.cancel();
    } catch {
      if (busy && state.phase === "cancelling") {
        state = { phase: "installing", message: "Cancellation was not accepted. The update may still be running." };
      }
    }
    return status();
  }
  return { check, install, cancel, status, isInstalling: () => busy && ["installing", "cancelling"].includes(state.phase) };
}

module.exports = { createTransactionClient, createDebUpdater, installedPackage, isUbuntu2204, parseUbuntu2204, versionAtLeast, packageId, ONLY_TRUSTED, FILTER_NONE };
