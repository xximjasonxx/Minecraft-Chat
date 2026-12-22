function createUpdateController({ dialog, checker, getCloudState, openDownloadPage, getWindow = () => null }) {
  let running = false;
  let notifiedVersion;

  async function show(options) {
    const parent = getWindow();
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  }

  async function message(type, text, detail) {
    try {
      await show({ type, title: "Blocktalk updates", message: text, detail });
    } catch {
      try {
        dialog.showErrorBox("Blocktalk updates", `${text}\n${detail}`);
      } catch {
        console.error("Could not display the Blocktalk update message.");
      }
    }
  }

  return async function checkForUpdates(automatic) {
    if (running) {
      if (!automatic) await message("info", "An update check is already running.", "Please wait for it to finish.");
      return;
    }
    const { credentials, error } = getCloudState();
    if (!credentials) {
      if (!automatic || error) {
        await message("warning", "Could not check for updates.",
          error ? "Cloud access could not be loaded. Check your connection and cloud settings." : "Set up cloud access before checking for updates.");
      }
      return;
    }
    running = true;
    try {
      const release = await checker.check(credentials);
      if (release && (!automatic || notifiedVersion !== release.version)) {
        const answer = await show({
          type: "info", title: "Blocktalk update available",
          message: `Blocktalk ${release.version} is available.`,
          detail: "Open the download page to download and install it yourself. A new release may take a little time to appear on the page.",
          buttons: ["Later", "Open download page"], defaultId: 0, cancelId: 0, noLink: true,
        });
        notifiedVersion = release.version;
        if (answer.response === 1) {
          try {
            await openDownloadPage();
          } catch {
            await message("warning", "Could not open the download page.", "Check your browser settings and try again.");
          }
        }
      } else if (error) {
        await message("warning", "Could not load cloud access.", "Check your connection and cloud settings.");
      } else if (!automatic) {
        await message("info", "Blocktalk is up to date.", "No newer stable release is available.");
      }
    } catch {
      await message("warning", "Could not check for updates.",
        "Blocktalk will continue using the current version. Check your connection and cloud access, then try again.");
    } finally {
      running = false;
    }
  };
}

module.exports = { createUpdateController };
