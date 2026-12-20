# Ubuntu native-messaging helper (read-only preview)

This helper uses Chromium's length-prefixed native-messaging protocol. Its only supported capability is `status`; it does not inspect Minecraft folders, launch commands, download files, or change files. Requests with unknown fields are rejected, and every installation-related action is intentionally refused.

The status response advertises `capabilities: ["status"]` and `installation_enabled: false`. The extension independently validates that response and never forwards page-supplied paths, URLs, commands, approval tokens, or installation actions to the host. The server's parent install endpoint also always returns `409` without modifying the reviewed plan.

The Rust source includes unit tests for bounded message lengths, strict request fields, and the disabled installation capability. Run `cargo test` and `cargo build --release` on the supported Ubuntu target before registering a helper; these checks have not been run on this macOS host.

## Manual preview setup on Ubuntu

This section is an operator procedure, not an installer; no registration script is run automatically.

1. Install Rust/Cargo from a trusted Ubuntu package source, then run `cargo build --release` from this directory.
2. Copy `target/release/blocktalk-minecraft-guardian` to a parent-owned location such as `~/.local/bin/` and restrict write access to the parent account.
3. Load `browser-extension/` as an unpacked extension in Chromium and record its exact extension ID.
4. Copy `manifest.example.json` to Chromium's per-user native host directory (`~/.config/google-chrome/NativeMessagingHosts/com.blocktalk.minecraft_guardian.json`), replace the binary path and exact extension ID, and make the manifest and helper writable only by the parent account.
5. Keep the extension's exact allowed web origin aligned with the actual Blocktalk origin. The checked-in bridge only allows `http://127.0.0.1:5173`; it is not suitable for a deployed site.

The host manifest's `allowed_origins` check binds native messaging to one extension ID. The extension separately checks the exact page origin, limits concurrent messages, and accepts only the read-only status action. Do not replace these checks with wildcards.

No Ubuntu build or Chromium registration has been verified from the current macOS host. No signed release key, production extension ID, device-bound parent authorization key, verified artifact downloader/dependency resolver, race-resistant folder confinement, game-closed check, transactional file writer, backup/rollback path, or safe-update trust root is configured. Do not enable mod installation until those components have been independently implemented, reviewed, and tested on Ubuntu.
