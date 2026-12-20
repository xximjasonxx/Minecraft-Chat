const { spawn } = require("node:child_process");

const MAX_BYTES = 16 * 1024;

function decodeStatus(data) {
  if (data.length < 4) throw new Error("Companion response is incomplete.");
  const length = data.readUInt32LE(0);
  if (length === 0 || length > MAX_BYTES || data.length !== length + 4) {
    throw new Error("Companion response has an invalid length.");
  }
  const response = JSON.parse(data.subarray(4).toString("utf8"));
  if (response.connected !== true || response.read_only !== true
    || response.installation_enabled !== false || !Array.isArray(response.capabilities)
    || response.capabilities.length !== 1 || response.capabilities[0] !== "status"
    || typeof response.version !== "string") {
    throw new Error("Companion reported an unexpected capability.");
  }
  return { connected: true, read_only: true, version: response.version };
}

function getCompanionStatus(executable) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    let size = 0;
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill();
        reject(error);
      } else {
        resolve(value);
      }
    };
    const timer = setTimeout(() => finish(new Error("Companion status timed out.")), 3000);
    child.once("error", (error) => finish(error));
    child.stdin.once("error", (error) => finish(error));
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES + 4) {
        finish(new Error("Companion response is too large."));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(0, 1000); });
    child.once("close", (code) => {
      if (code !== 0) {
        finish(new Error(`Companion exited with code ${code}${stderr ? `: ${stderr}` : ""}`));
        return;
      }
      try {
        finish(null, decodeStatus(Buffer.concat(chunks)));
      } catch (error) {
        finish(error);
      }
    });
    const payload = Buffer.from('{"action":"status"}');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    child.stdin.end(Buffer.concat([header, payload]));
  });
}

module.exports = { decodeStatus, getCompanionStatus };
