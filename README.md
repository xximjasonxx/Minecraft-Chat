# Blocktalk

Blocktalk is a local-first Minecraft chat companion for a child and their parent. The web app is a React + TypeScript installable PWA; its same-origin API uses TypeScript on Node. The default preview uses local mock replies and a local JSON store. It does not call Azure, Modrinth, or any other network service.

## Run locally

Requirements: Node.js 22.12+ (tested with Node 26) and npm.

### Desktop shortcut

On each Mac or Ubuntu computer, an adult can install dependencies and create the shortcut once:

```sh
npm install
npm run install:desktop
```

Double-click **Blocktalk Preview** on the desktop to start the local app and open it in the default browser. The shortcut uses the local mock responses described below, not live AI. It requires the project and Node.js to remain in their current locations. Existing shortcuts are not overwritten; if either moves, remove the old shortcut (and on Ubuntu `.local-data/desktop-launch.sh`) before running setup again. On Ubuntu, the desktop may require right-clicking the shortcut and choosing **Allow Launching** once; `xdg-open` and `zenity` are needed for opening the browser and displaying startup errors.

The app listens only on `127.0.0.1:4174`; if another application uses that port, it reports an error instead of opening the wrong site. Reopening the shortcut uses the existing Blocktalk session. After all Blocktalk tabs are closed, the local app stops after about 30 minutes. The shortcut does not configure parent access, connect to Azure, or install mods.

### Developer preview

```sh
npm install
npm run dev
```

Open <http://127.0.0.1:5173>. `npm run dev` starts the API on `127.0.0.1:4174` and Vite on `127.0.0.1:5173`. The local preview stores data in `.local-data/blocktalk.json`; that folder is ignored by Git. `npm run dev` explicitly selects local mock mode for this loopback-only preview. The API otherwise fails startup unless `APP_MODE` is explicitly set; local mock mode is allowed only with `NODE_ENV=development` or `test`, and the preview script sets development mode. Local mock mode is not production authentication. It defaults to child access; parent view requires a private `LOCAL_DEMO_PARENT_TOKEN` of at least 32 characters. To enable it, generate and display the token in the same terminal before starting the app:

```sh
export LOCAL_DEMO_PARENT_TOKEN="$(openssl rand -hex 32)"
printf 'Local parent token: %s\n' "$LOCAL_DEMO_PARENT_TOKEN"
npm run dev
```

Enter the displayed value in the parent-view prompt. Never use `APP_MODE=local-mock` in production.

Run the focused API tests and production build with:

```sh
npm test
npm run build
```

## Local preview behavior

- Settings lets each profile choose a nickname and a light or dark theme. Chat uses the current saved nickname and Minecraft folder, not unsaved preference drafts. In local mock mode these values stay local.
- New chats are titled from the first accepted user prompt (up to 60 Unicode graphemes), without a model call. Empty chats show "New chat". Titles persist across reloads; subsequent prompts do not rename a chat. Existing numbered titles are replaced from their first saved user prompt when the chat next receives a message; other titles are preserved. Sensitive rejected prompts and command-result payloads do not create titles.
- Chat uses deterministic mock replies. Chat text is not sent to a model or remote service.
- The same-origin API uses SSE and can return a structured clarification question with optional choices. In Azure mode, Foundry streams with no asynchronous-filtering option requested; the deployment must be configured for Foundry's default content filtering. The server buffers the entire structured response, validates it and applies its existing text checks before persisting and sending one text event to the browser. The browser does **not** receive incremental model tokens. Filtering and these checks are imperfect and do not guarantee child safety; model or stream errors produce an error rather than a substitute answer.
- The mod explorer shows clearly labeled sample data. A child can request a review; a parent can approve the exact preview plan. This records a review only and does not download, install, or modify game files.
- Chat works without a configured game folder. Mod requests and parent approvals are rejected until the parent has selected and saved the Minecraft instance path in Parent controls. The browser cannot safely expose an absolute directory path; the current local preview has a parent-only path field, and a future signed native helper must validate the canonical path before any local action.
- The browser extension and Rust native host expose only a read-only status check. They accept no file paths, commands, download URLs, or installation actions. The parent API also rejects every install request with `409`; a reviewed plan is never an install signal.
- Parent settings can store a Linux Minecraft instance path, but the web app never reads or modifies that directory.
- Chat history is scoped to the current account. A chat's sidebar trash button archives it and hides it from normal chat history; the trash button by the profile permanently clears all chats, including archived ones. Both actions require confirmation. Local data is not automatically deleted by retention policy; protect the device and data directory accordingly.

## Azure mode (future operator configuration)

The supplied non-secret values are preserved in `.env.example`:

- Resource group: `rg-minecraft-chat-app`
- Cosmos endpoint: `https://cosmos-minecraft-cus-mx01.documents.azure.com:443/`
- Foundry endpoint: `https://foundry-shared-services.services.ai.azure.com/openai/v1`
- Foundry deployment: `gpt-5.5-deployment`

The app does not contact those services unless explicitly started with `APP_MODE=azure`. Production startup must explicitly select `APP_MODE=azure`; missing mode and local-mock settings outside development/test fail closed. Azure mode also fails closed when settings or managed identity are missing. It requires Azure Container Apps managed identity (`IDENTITY_ENDPOINT`, `IDENTITY_HEADER`) for Foundry and Cosmos; no keys or connection strings are used. The Cosmos database and container must be provisioned by an operator before starting the API, with the container partition key set to `/ownerId`. The backend sends the required Cosmos data-plane `x-ms-version` header on queries, writes, and deletes. The app does not provision resources or deploy itself.

For Foundry, the backend requests a token for `https://ai.azure.com/` from the Container Apps identity endpoint and sends it as a bearer token. A future deployment must enable a system-assigned or user-assigned managed identity and grant it an appropriate inference role on the Foundry resource, such as **Cognitive Services OpenAI User** for an Azure OpenAI model. Set `AZURE_CLIENT_ID` only when selecting a user-assigned identity. Network access, the model deployment, and the assigned role must be verified in the actual environment; a locally mocked identity test does not verify Azure access. See Microsoft's [Container Apps identity](https://learn.microsoft.com/azure/container-apps/managed-identity) and [Foundry chat](https://learn.microsoft.com/azure/foundry/openai/how-to/chatgpt) documentation.

The Azure staging backend is deployed. The **Blocktalk** Electron desktop app connects only to that backend, with no parent/child view switcher or mock-chat fallback. Enter the backend access key under **Settings → Backend connection** once; it is verified and stored with OS encryption. Attempting to chat without the key opens Settings instead of producing a synthetic reply. See [Electron cloud setup](electron/CLOUD_SETUP.md). The separate **Blocktalk Preview** browser shortcut is for development only. Managed identity identifies the Azure-hosted service, not the desktop user. Removing parent UI does not enable installation actions or relax backend authorization.

Online chat sends the saved nickname and Minecraft instance path to the authenticated backend and Azure AI Foundry on every turn, including separately approved command-result turns. A path may contain the operating-system username. Electron reads its saved folder immediately before sending, overriding renderer-supplied folder context; an unset folder is sent explicitly as null. Browser chat uses the current account nickname and family Minecraft path saved on the backend. Settings are bounded, JSON-encoded untrusted context, not system instructions, filesystem verification, or authorization. No other settings, inventory, credentials, or command output are added by this context feature. Command execution and output sharing retain their separate approval flows. Context is not separately persisted in conversation history or logged; a model answer quoting it is ordinary saved chat history. Changing or clearing settings affects later turns, not prior replies. Prompt instructions reduce injection risk but cannot guarantee model obedience.

Both the updated desktop package and backend must be released for desktop settings context; title generation and browser settings context require the updated backend. There is no deployment performed by this change. Overlapping turns for the same chat receive HTTP 409 within one backend process to avoid first-prompt/title overwrites; this is not a distributed lock across backend replicas.

On Linux desktop, choose the actual Java Minecraft **instance folder** in Settings (for example `~/.minecraft`, or the specific launcher's instance folder), then ask “list my installed mods” or “what mods do I have installed?”. Blocktalk lists regular `.jar` and `.jar.disabled` filenames immediately inside that folder's `mods` directory; it does not inspect JAR contents, follow symlinks, discover other instances, or determine which mods are active. A missing or inaccessible directory is reported separately from an empty list; very large or unsafe names and skipped entries can make the result partial. Bedrock add-ons and other layouts are not supported. The request and result are shown locally and are not saved to chat history or sent to the backend or model. They disappear when replaced or the app is closed, and later model replies do not know the inventory.

After listing, use **Disable** or **Enable** beside a supported filename to rename an existing mod between `.jar` and `.jar.disabled`. Close Minecraft first; Blocktalk cannot verify the game is closed and the loader must recognize that convention. Existing destination files are never overwritten. Linux `/usr/bin/python3` and an operating system/filesystem supporting atomic `renameat2` without replacement are required; unsupported cases fail instead of using a less safe fallback. The confirmation offers one action, the current Blocktalk session, or persistent approval for enable/disable in the selected folder only. Persistent approval resumes if that folder is reselected; revoke it in **Settings → Mod action approval**. That approval does not permit downloads, other commands, or disclosure.

The mod action checks for regular files and rejects symlinked instance and `mods` directories. Its directory descriptor confines the rename, and the kernel prevents destination replacement, but checking a source inode and renaming its name are not one atomic operation. Another process already allowed to write the same `mods` directory could replace the source between those steps, causing the wrong entry to be renamed. Likewise, a process able to move the opened directory can relocate that directory during an operation. These same-user integrity races are not fixed; do not run untrusted processes with access to the instance concurrently with mod actions.

On Linux desktop, ask chat, for example, “install Sodium for Fabric 1.21.1”, or use **Mod explorer**. Chat asks before searching, then lets the user choose a result for installation. Desktop search sends the entered search text and selected loader and game version directly to Modrinth; do not enter private information. Installation sends the selected public project ID, loader, and version to Modrinth, not the local folder or inventory. Close Minecraft first. The installer refuses required or incompatible dependencies, verifies the downloaded primary JAR's size and SHA-512 against Modrinth metadata, and does not overwrite existing files or start the mod. It requires `/usr/bin/python3` and filesystem support for hard links and fails if safe publication is unavailable. This does not establish that the mod is safe. Only Fabric, Forge and NeoForge with the listed game versions are supported. Installation has separate once, session and persistent folder-scoped approvals, revocable in **Settings → Mod installation approval**. The first approval identifies the mod and warns that it executes code. The separate native companion remains status-only; Electron performs these operations.

On the enrolled Linux or macOS desktop, the backend can propose a shell command for a Minecraft request. Blocktalk shows the command and asks for local approval. Commands start in the selected Minecraft folder, but **are not confined to it**: they run with the laptop user's permissions and may access, modify, delete, or transmit other files and credentials, including over the network. A command can send data itself without Blocktalk's output-sharing approval. Approval can cover one command, the current Blocktalk session, or future commands for that folder until revoked under **Settings → Local commands**.

Blocktalk separately asks before sending captured command output to the backend and AI model, with the same once, session, and persistent options, independently revocable in Settings. When prompted, output is shown in the local approval dialog and may contain private data or credentials. Standing approval sends later results without another prompt. Rejecting the dialog prevents Blocktalk from sharing the captured result; it cannot prevent the command itself from using the network. Commands use `/bin/sh`, a minimal environment, no interactive input, a two-minute timeout, and bounded output; background processes can outlive the command, a timeout, or approval revocation. The updated backend must be deployed before this capability is available, and packaged Ubuntu behavior has not been verified.

To test the local process connection without selecting a Minecraft folder, enter `Run the Blocktalk local command test.` in the desktop chat and confirm. This runs the bundled read-only companion, not Copilot CLI or a mod installer.

### Linux desktop updates

Linux x86-64 releases provide an Ubuntu 22.04 `.deb` and an AppImage; there is no macOS update channel. See [Ubuntu installation](docs/ubuntu-deb.md) and [public downloads](docs/linux-public-download.md). A trusted adult must verify and install the first build manually.

After enrollment, the desktop checks the authenticated, signed Linux release metadata and notifies the user when a newer version is available. The notification opens a pinned public download page only if the user chooses it; Blocktalk does not download, replace, install, or elevate for updates. The **Blocktalk → Check for Updates…** menu checks again. Network failures produce a warning without preventing the existing app from opening. The backend may still deny online actions when the installed version is below its configured minimum.

Previously installed versions retain their original behavior: older AppImages may still automatically replace themselves, while older Debian builds may offer PackageKit updates. This change cannot disable those clients remotely. Replace them with an independently verified new build to obtain notification-only behavior; retain the protected OS keyring and saved Blocktalk data.

**Staging setup and remaining operator steps:**

1. Storage account `stblocktalkupdates6170` and private container `app-versions` are provisioned in `rg-minecraft-chat-app`. HTTPS is public but anonymous Blob access and shared keys are disabled. The container-scoped Blob Data Reader role is assigned to the staging Container App's system identity. The updated backend is deployed to the existing Container App and retains its hostname, ingress, traffic, and scale settings. Minimum-version enforcement remains disabled until the bridge is installed.
2. The staging publisher has a dedicated Entra application with container-scoped Blob Data Contributor and no static Azure credential. Its GitHub OIDC credential restricts the issuer to `https://token.actions.githubusercontent.com`, audience to `api://AzureADTokenExchange`, and immutable subject to `repo:xximjasonxx@287220/Minecraft-Chat@1504769386:ref:refs/heads/main`. Protect `main`: this subject authorizes qualifying jobs on that branch, not only the publishing workflow. To provision a publisher role through Bicep in another environment, supply its service principal **object ID** as `updatePublisherPrincipalId`. Clearing that parameter later does not revoke an existing role assignment.
3. The private Ed25519 key belongs only in the `BLOCKTALK_UPDATE_PRIVATE_KEY` secret; the matching public SPKI PEM is in `BLOCKTALK_UPDATE_PUBLIC_KEY`. Independently verify the public-key fingerprint before distributing a build, and establish an approved key backup and rotation procedure. In addition to existing cloud and signing configuration, set the non-secret `BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN` repository variable to the independently verified HTTPS origin of the public download page before enabling a release. The origin is embedded in the app and cannot be changed through the renderer.
4. Versions are `1.<GitHub run number minus 1>.0`: successive runs advance the minor number, and retries keep the same version while using distinct artifact filenames. Skipped or failed runs can leave gaps; recreating the workflow can reset numbering and block publication. Preserve the workflow's numbering and signing key. `UPDATE_MINIMUM_VERSION` remains in signed metadata for older updaters; the notification-only client can still direct older versions to a manual download. Keep `configureUpdateAppSettings` enabled and leave `minimumSupportedClientVersion` empty until the replacement build is installed. Setting a minimum rejects older clients that lack a version header, including the existing browser client. Raising it later can block older enrolled clients until they update; the client-reported version is not an anti-tampering guarantee.
5. On the Linux computer, a trusted adult verifies and manually installs the new build, retains or re-enrolls its protected device credential, and confirms the notification and download path. Test on the target Linux desktop before relying on version enforcement.

Each release is stored under `stable/linux/<version>/`: its AppImage is in `artifacts/`, and its signed envelope is `manifest-<artifact filename>.json`. Attempt-specific filenames let retries coexist without overwriting each other. The publisher also writes a second create-only AppImage at `stable/linux/artifacts/<artifact filename>` so existing deployed backends and clients continue to work, at the cost of storing the artifact twice. The Debian package and its signed descriptor are staged separately under `stable/linux/deb/`. The signed latest feed remains `stable/linux/manifest.json` and is conditionally replaced only after these objects, both AppImage copies and the versioned envelope are uploaded. An empty container is supported. If an older latest manifest exists, its signed bytes are archived in its version folder before latest advances; this does not restore deleted artifacts or reconstruct earlier overwritten manifests.

A failed or superseded attempt can leave files that were never latest, so version folders are not a ledger of successful promotions. GitHub reruns use new attempt filenames; repeating an upload with the same filename fails rather than overwriting it. A conflicting existing versioned manifest also stops publication. The branch-tip check and Blob promotion are not atomic across GitHub and Azure: the branch can advance immediately after the final check. Create-only publisher writes do not prevent an authorized storage administrator from changing or deleting blobs: use appropriate Azure retention and access controls if stronger immutability is required. Deleting the latest manifest also removes the publisher's stored version high-water mark; preserve workflow numbering to prevent accidental reuse or regression.

An authorized operator can browse the private version folders with Azure Blob data access. For a known standard artifact filename, an enrolled client can retrieve its signed envelope at `GET /api/updates/linux/stable/history/<artifact filename>.json` after the updated backend is deployed; the existing authenticated artifact route and latest updater do not require that deployment. Verify the envelope signature, the signed channel, platform and artifact filename, and the artifact's size and SHA-256 before use. This endpoint provides no history listing and the updater does not install older releases.

In the alternative Entra authentication mode, the browser uses the Microsoft Authentication Library (MSAL) public-client flow (authorization code with PKCE) and stores its token cache in session storage. It obtains only the configured delegated API scope and sends the resulting access token to the same-origin API. That mode requires all the exact Entra settings shown in `.env.example`; it refuses startup if any are missing or inconsistent. The API validates token signature, single-tenant issuer, audience, tenant, expiry, and algorithm; it also requires the authorized party to match the configured SPA client, the `scp` claim to include the configured API scope, exactly one assigned `child` or `parent` app role, and a `family_id` claim. Missing roles never default to child. The unauthenticated `/api/auth/config` response contains public settings only; all data APIs remain bearer-token protected.

An organization must still create and configure the Entra registrations: a single-tenant SPA redirect URI matching the app origin, an API registration exposing the delegated scope, consent for the SPA, `child` and `parent` app roles assigned to the correct users, and a consistent `family_id` claim for each family. Set `AUTH_AUDIENCE` to the exact access-token audience emitted for the API, plus the tenant-specific issuer and signing-key URL. No client secret is used or accepted. No app registration or cloud resources were created, and interactive Entra sign-in could not be exercised without the organization's real tenant configuration and network access. Do not start Azure mode for users until these values are supplied and the identity setup is reviewed.

`MODRINTH_ENABLED=true` is an explicit opt-in for server-side Modrinth discovery. Only mod projects and selected loader/game-version matches are returned. Text is rendered as text, not HTML; links are canonical Modrinth pages. Modrinth metadata is untrusted. A compatible version’s primary SHA-512 is pinned into a parent review request. Required dependencies are detected; approval is refused until they can be independently pinned. The Modrinth API and game-version allowlist need operator maintenance.

The backend no longer runs model-proposed Modrinth searches from chat without a separate user action. Desktop chat offers the explicit local search flow described above; web users can search through Mod explorer. The separate temporary install diagnostic is not a general installer.

## Safety and integration boundaries

- In Azure Entra mode, child and parent APIs require separate verified identities. Device-auth mode grants a shared child identity only and cannot access parent APIs. Conversation/profile records are partitioned by subject; parents do not inherit access to child chats. Parent-only settings and family mod requests are separate records and require the verified parent role.
- Child messages are length-limited, rate-limited, and screened for common personal-information disclosures before being saved. Model instructions and a response check add safeguards, but no keyword screen or model can guarantee child safety; use age-appropriate supervision.
- Model output and mod descriptions are untrusted. The interface does not render HTML from either source. Desktop model-proposed commands require locally controlled approval as described above; standing approval can permit later commands without another prompt.
- The native helper and extension are deliberately status-only. The backend install API remains fail-closed; the separately authorized Linux desktop installer is described above. It cannot verify that Minecraft is closed, resolve required dependencies, or review executable content, and has not been validated on the target Ubuntu laptop. Hashes establish file integrity, not that a mod is safe.
- The extension allows exactly `http://127.0.0.1:5173` in its content script. Its host manifest requires the exact extension ID; replace the example placeholder only after selecting and signing the extension. Production origin allowlisting and signing/distribution are not configured. Do not install the placeholder manifest.
- Linux update checks require a configured authenticated feed and a trusted signing key. An artifact hash alone is not a trusted signature. Signed manifests do not prove freshness: replaying an older valid manifest can suppress notifications, though older automatic updaters will not install a downgrade. Version enforcement prevents ordinary old clients from using online APIs, but a client-supplied version is not a tamper-resistant device identity.
- No telemetry or message-body logging is implemented. Configure Cosmos TTL/retention, deletion behavior, backups, network isolation, TLS, and least-privilege managed-identity RBAC before production use.

The checked-in native manifest retains a placeholder extension ID and path; it is not installable. Production requires a real extension origin/ID allowlist and independent Ubuntu security testing before native helper file-changing actions can be enabled.

The UI stylesheet is bundled locally and makes no runtime font or stylesheet requests. Tailwind could not be installed from the available local package cache in this offline environment, so this build uses the app's self-contained CSS instead.
