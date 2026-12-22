const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { validateOrigin } = require("./cloud.cjs");

function getTrustedOrigin({ isPackaged, platform, resourcesPath, environmentOrigin = "" }) {
  if (!isPackaged || platform !== "linux") return environmentOrigin;
  try {
    const config = JSON.parse(readFileSync(join(resourcesPath, "blocktalk-update-config.json"), "utf8"));
    return validateOrigin(config.origin);
  } catch {
    throw new Error("The packaged trusted backend configuration is missing or invalid.");
  }
}

function getTrustedDownloadOrigin({ resourcesPath }) {
  try {
    const config = JSON.parse(readFileSync(join(resourcesPath, "blocktalk-update-config.json"), "utf8"));
    return validateOrigin(config.downloadOrigin);
  } catch {
    throw new Error("The packaged trusted download configuration is missing or invalid.");
  }
}

module.exports = { getTrustedOrigin, getTrustedDownloadOrigin };
