function createUpdateController({ app, dialog, updater, getCloudState, appImage, args }) {
  let running = false;
  async function message(type, text, detail) {
    try {
      await dialog.showMessageBox({ type, title: "Blocktalk updates", message: text, detail });
    } catch {
      try {
        dialog.showErrorBox("Blocktalk updates", `${text}\n${detail}`);
      } catch {
        console.error("Could not display the Blocktalk update message.");
      }
    }
  }
  return async function checkForUpdates(startup) {
    if (running) {
      if (!startup) await message("info", "An update check is already running.", "Please wait for it to finish.");
      return false;
    }
    const { credentials, error } = getCloudState();
    if (!credentials) {
      if (!startup || error) {
        await message("warning", "Could not check for updates.",
          error ? "Cloud access could not be loaded. Check your connection and cloud settings." : "Set up cloud access before checking for updates.");
      }
      return false;
    }
    running = true;
    try {
      if (await updater.checkAndInstall(credentials)) {
        app.relaunch({ execPath: appImage, args });
        app.exit(0);
        return true;
      }
      if (error) {
        await message("warning", "Could not load cloud access.",
          "Check your connection and cloud settings.");
      } else if (!startup) {
        await message("info", "Blocktalk is up to date.", "No newer compatible stable release is available.");
      }
    } catch {
      await message("warning", "Could not install or check for updates.",
        "Blocktalk will continue using the current version. Check your connection, permissions, and cloud access, then try again.");
    } finally {
      running = false;
    }
    return false;
  };
}

module.exports = { createUpdateController };
