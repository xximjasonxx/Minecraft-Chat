const { randomBytes } = require("node:crypto");
const { mkdir, readFile, rename, stat, unlink, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_STORED_BYTES = 32 * 1024;
const LINUX_BACKENDS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

function validateOrigin(value) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Enter an HTTPS backend origin.");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter an HTTPS backend origin.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter an HTTPS origin without credentials, a path, query, or fragment.");
  }
  return url.origin;
}

function validateSecret(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{48}$/.test(value)) {
    throw new Error("Enter the base64-encoded UUID credential.");
  }
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(decoded.toString("utf8"))) {
    throw new Error("Enter the base64-encoded UUID credential.");
  }
  return value;
}

async function requireEncryption(safeStorage, platform) {
  if (typeof safeStorage.isAsyncEncryptionAvailable !== "function"
    || typeof safeStorage.encryptStringAsync !== "function"
    || typeof safeStorage.decryptStringAsync !== "function"
    || !(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error("OS credential encryption is unavailable.");
  }
  if (platform === "linux" && (typeof safeStorage.getSelectedStorageBackend !== "function"
    || !LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend()))) {
    throw new Error("A protected Linux credential store is required; basic text storage is not allowed.");
  }
}

async function readLimited(response, limit) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Backend response is too large.");
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function checkBackend(origin, fetchImpl, version) {
  let response;
  try {
    response = await fetchImpl(`${origin}/api/auth/config`, {
      method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { "x-blocktalk-version": version },
    });
    if (!response.ok || response.redirected || (response.status >= 300 && response.status < 400)) throw new Error();
    const config = JSON.parse(await readLimited(response, 16 * 1024));
    if (config.mode !== "azure" || config.method !== "device") throw new Error();
  } catch {
    throw new Error("The HTTPS backend did not confirm device authentication.");
  }
}

function childRequest(path, method, body) {
  if (typeof path !== "string" || path.length > 4096 || typeof method !== "string"
    || (body !== undefined && (typeof body !== "string" || Buffer.byteLength(body) > 64 * 1024))) {
    throw new Error("Invalid child API request.");
  }
  const url = new URL(path, "https://blocktalk.invalid");
  const route = url.pathname;
  const allowed =
    (route === "/api/bootstrap" && method === "GET")
    || (route === "/api/profile" && method === "PUT")
    || (route === "/api/mods" && method === "GET")
    || (route === "/api/mod-requests" && method === "POST")
    || (route === "/api/conversations" && ["GET", "POST", "DELETE"].includes(method))
    || (/^\/api\/conversations\/[A-Za-z0-9_-]+$/.test(route) && ["GET", "DELETE"].includes(method))
    || (/^\/api\/conversations\/[A-Za-z0-9_-]+\/messages$/.test(route) && method === "POST");
  if (!path.startsWith("/api/") || path.includes("\\") || /%2f|%5c/i.test(path)
    || url.origin !== "https://blocktalk.invalid" || url.hash || !allowed
    || (url.search && route !== "/api/mods")
    || (method === "GET" && body !== undefined)) {
    throw new Error("Only child API requests are available.");
  }
  return `${route}${url.search}`;
}

function createCloudStore({ safeStorage, platform, file, trustedOrigin, folderStore, version = "0.0.0", fetchImpl = fetch }) {
  function configuredOrigin() {
    if (!trustedOrigin) throw new Error("A verified backend origin must be configured before cloud access.");
    return validateOrigin(trustedOrigin);
  }

  function requireTrustedOrigin(origin) {
    if (configuredOrigin() !== origin) {
      throw new Error("The backend origin does not match the verified deployment.");
    }
  }

  async function load() {
    let encrypted;
    try {
      const metadata = await stat(file);
      if (!metadata.isFile() || metadata.size > MAX_STORED_BYTES) throw new Error();
      encrypted = await readFile(file);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error("The encrypted cloud configuration cannot be read.");
    }
    await requireEncryption(safeStorage, platform);
    try {
      const result = await safeStorage.decryptStringAsync(encrypted);
      if (result.shouldReEncrypt) throw new Error();
      const data = JSON.parse(result.result);
      const origin = validateOrigin(data.origin);
      requireTrustedOrigin(origin);
      return { origin, secret: validateSecret(data.secret) };
    } catch {
      throw new Error("The encrypted cloud configuration cannot be unlocked. Set up cloud access again.");
    }
  }

  async function enroll(secretValue) {
    const origin = configuredOrigin();
    const secret = validateSecret(secretValue);
    await requireEncryption(safeStorage, platform);
    await checkBackend(origin, fetchImpl, version);
    try {
      const probe = await request({ origin, secret }, "/api/bootstrap", "GET");
      if (probe.status !== 200) throw new Error();
    } catch {
      throw new Error("The backend did not accept the child credential.");
    }
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify({ origin, secret }));
    if (!Buffer.isBuffer(encrypted) || encrypted.length === 0 || encrypted.length > MAX_STORED_BYTES) {
      throw new Error("Could not encrypt cloud configuration.");
    }
    const temporary = `${file}.${randomBytes(12).toString("hex")}.tmp`;
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(temporary, encrypted, { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } catch {
      await unlink(temporary).catch(() => {});
      throw new Error("Could not save encrypted cloud configuration.");
    }
  }

  async function request(credentials, path, method, body) {
    requireTrustedOrigin(validateOrigin(credentials.origin));
    const route = childRequest(path, method, body);
    if (folderStore && method === "POST" && /^\/api\/conversations\/[A-Za-z0-9_-]+\/messages$/.test(route)) {
      let payload;
      try {
        payload = JSON.parse(body);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error();
      } catch {
        throw new Error("Invalid chat request.");
      }
      const folder = await folderStore.load();
      body = JSON.stringify({ ...payload, minecraftInstancePath: folder?.path ?? null });
    }
    if ((body && body.includes(credentials.secret))
      || [...new URL(route, credentials.origin).searchParams.values()].some((value) => value.includes(credentials.secret))) {
      throw new Error("The cloud request contains a credential.");
    }
    let response;
    let text;
    try {
      response = await fetchImpl(`${credentials.origin}${route}`, {
        method, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(90000),
        headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", Authorization: `Bearer ${credentials.secret}`, "x-blocktalk-version": version },
      });
      if (response.redirected || (response.status >= 300 && response.status < 400)) throw new Error();
      text = await readLimited(response, MAX_RESPONSE_BYTES);
    } catch {
      throw new Error("The cloud request failed or was redirected.");
    }
    if (text.includes(credentials.secret)) throw new Error("The backend returned an unsafe response.");
    if (route === "/api/bootstrap" && response.ok) {
      try {
        const session = JSON.parse(text);
        if (session.mode !== "azure" || session.user?.role !== "child" || session.parentSettings) throw new Error();
      } catch {
        throw new Error("The backend did not return a child-only session.");
      }
    }
    const contentType = response.headers.get("content-type") || "";
    return { status: response.status, body: text, contentType: contentType.startsWith("text/event-stream") ? "text/event-stream" : "application/json" };
  }

  async function updateRequest(credentials, artifact) {
    requireTrustedOrigin(validateOrigin(credentials.origin));
    validateSecret(credentials.secret);
    if (artifact !== undefined && (typeof artifact !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.AppImage$/.test(artifact) || artifact.includes(".."))) {
      throw new Error("Invalid update artifact filename.");
    }
    const route = artifact === undefined ? "manifest" : `artifacts/${artifact}`;
    let response;
    try {
      response = await fetchImpl(`${credentials.origin}/api/updates/linux/stable/${route}`, {
        method: "GET", redirect: "error", cache: "no-store",
        signal: AbortSignal.timeout(artifact === undefined ? 15000 : 300000),
        headers: { Authorization: `Bearer ${credentials.secret}`, "x-blocktalk-version": version },
      });
      if (!response.ok || response.redirected) {
        await response.body?.cancel().catch(() => {});
        throw new Error();
      }
    } catch {
      throw new Error("The update request failed or was redirected.");
    }
    return response;
  }

  return { load, enroll, request, updateRequest, checkBackend: (origin) => checkBackend(origin, fetchImpl, version) };
}

module.exports = { createCloudStore, validateOrigin, validateSecret, requireEncryption, childRequest };
