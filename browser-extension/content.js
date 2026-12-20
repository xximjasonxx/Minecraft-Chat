const APP_ORIGIN = "http://127.0.0.1:5173";
const PAGE_CHANNEL = "blocktalk-companion";
const HOST_NAME = "com.blocktalk.minecraft_guardian";
const MAX_PENDING_REQUESTS = 1;
const pendingRequests = new Set();

function unavailableResult() {
  return {
    connected: false,
    version: "unknown",
    read_only: true,
    capabilities: [],
    installation_enabled: false,
    disabled_reason: "Only the read-only status check is configured.",
  };
}

function safeStatus(message) {
  if (!message || message.connected !== true || message.read_only !== true
    || message.installation_enabled !== false || !Array.isArray(message.capabilities)
    || message.capabilities.length !== 1 || message.capabilities[0] !== "status"
    || typeof message.version !== "string") return unavailableResult();
  return {
    connected: true,
    version: message.version.slice(0, 40),
    read_only: true,
    capabilities: ["status"],
    installation_enabled: false,
    disabled_reason: "Installation is disabled until all trust, confinement, and recovery controls are verified.",
  };
}

window.addEventListener("message", (event) => {
  if (
    event.source !== window
    || event.origin !== APP_ORIGIN
    || event.data?.channel !== PAGE_CHANNEL
    || event.data?.action !== "status"
    || typeof event.data?.requestId !== "string"
    || !/^[0-9a-f-]{36}$/i.test(event.data.requestId)
    || pendingRequests.has(event.data.requestId)
    || pendingRequests.size >= MAX_PENDING_REQUESTS
  ) return;

  const requestId = event.data.requestId;
  pendingRequests.add(requestId);
  let port;
  let timeout;
  let replied = false;
  const reply = (result) => {
    if (replied) return;
    replied = true;
    clearTimeout(timeout);
    pendingRequests.delete(requestId);
    window.postMessage({ channel: PAGE_CHANNEL, requestId, result }, APP_ORIGIN);
    try { port?.disconnect(); } catch { /* The host may already have disconnected. */ }
  };

  try {
    port = chrome.runtime.connectNative(HOST_NAME);
    timeout = setTimeout(() => reply(unavailableResult()), 2500);
    port.onMessage.addListener((message) => reply(safeStatus(message)));
    port.onDisconnect.addListener(() => reply(unavailableResult()));
    port.postMessage({ action: "status" });
  } catch {
    reply(unavailableResult());
  }
});
