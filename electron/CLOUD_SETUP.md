# Child cloud setup

From the project directory, a trusted adult can prepare the Electron development build and install the **Blocktalk** desktop shortcut. Use only the exact HTTPS origin independently verified in Azure Portal:

```sh
npm run electron:prepare
node scripts/install-desktop.mjs --backend-origin https://YOUR-VERIFIED-BACKEND
```

The shortcut launches the installed Electron binary directly with the verified origin in `BLOCKTALK_TRUSTED_BACKEND_ORIGIN`, so it does not need Node on the desktop session's `PATH`. It stores no credential and does not replace an existing shortcut. If an older browser preview shortcut already uses the **Blocktalk** name, rename it **Blocktalk Preview** before installing. This does not remove saved cloud access. Close any Electron Blocktalk window launched with a different backend setting before using the shortcut. For a packaged build, supply the same non-secret setting through its trusted launcher. A same-user attacker can change these settings, so this is not a substitute for a signed installation or a separate protected operating-system account.

To replace an older cloud shortcut, move it off the desktop before reinstalling. On Ubuntu, also move `.local-data/desktop-cloud-launch.sh` out of the project so the installer can recreate it. Neither file holds the encrypted access key.

In the Electron app, open **Settings → Backend connection**, enter the Blocktalk access key (the base64-encoded UUID credential), and select **Save key and connect**. There is no username, account registration, backend URL, or parent/child view selector. If you try to chat without a configured key, Blocktalk opens Settings instead of producing a mock response. The desktop process uses the exact backend pinned by the shortcut, verifies device authentication and API access, then encrypts the saved key using OS-protected storage. Linux requires a supported protected keyring. Subsequent launches connect automatically.

Enrollment grants child access only; it does not enable parent controls. A compromised or shared operating-system account is not a security boundary: anyone with access to that account may be able to use or change the device enrollment.

In **Settings → Minecraft location**, use **Choose folder** to remember an instance directory on this device. Local file actions, including the disposable fixture diagnostic, are blocked until the selected folder is available. The diagnostic requires the selection but still writes only to a separate temporary folder, never the chosen folder. App settings and chat do not require a game folder. This selection only records the location; the companion remains status-only and cannot inspect, install, or modify files there. Future file operations require separate authorization and filesystem safety checks.

The desktop app has no local-preview chat mode and never falls back to mock responses when cloud access fails. **Blocktalk Preview**, if separately installed for development, is a different browser-based shortcut. Do not use that shortcut for real chat.

Long chats keep their complete original transcript. When the estimated model context exceeds Blocktalk's 6,000-token budget, the backend summarizes older Minecraft conversation turns and sends that private context note with the ten most recent messages. The summary is stored separately from, and does not replace or display in, chat history. This app-managed approach works with the configured `gpt-5.5-deployment` and existing Chat Completions endpoint; switching to Foundry's native Responses compaction would also require moving reply generation to the Responses API.

## Temporary write diagnostic

On a test backend explicitly configured with `BLOCKTALK_FIXTURE_TEST_ENABLED=true`, send `Run the Blocktalk Minecraft mod install test.` from the enrolled desktop chat. A valid Foundry proposal offers **Review temporary mod install test**. Confirm the native dialog to look up the pinned Sodium release for Fabric 1.21.1, download its JAR from Modrinth over HTTPS, verify its SHA-512 checksum, and install it into a disposable `mods` directory. Blocktalk reads the JAR back and then removes the fixture. The model and renderer cannot supply paths, URLs, or commands, and the JAR is never executed. This test is off on the existing staging deployment and cannot change a real installation.

The standalone diagnostic is disabled because it cannot verify the folder selected by the desktop app.
