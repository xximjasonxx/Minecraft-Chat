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

- Settings lets each profile choose a nickname and a light or dark theme. The nickname is used in the app's interface.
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

To test the local process connection without selecting a Minecraft folder, enter `Run the Blocktalk local command test.` in the desktop chat and confirm. This runs the bundled read-only companion, not Copilot CLI or a mod installer.

### Linux desktop updates

For an optional Ubuntu 22.04 amd64 `.deb` and in-app system-package updates, see [Ubuntu Debian package updates](docs/ubuntu-deb.md). That public signed APT channel requires separate operator setup and is disabled by default; it does not replace the private AppImage feed.

The update feed is for the Linux AppImage only; there is no macOS update channel. The workflow builds on an x86-64 Ubuntu runner, so confirm the Linux computer is compatible. Previously installed builds do not contain the updater and cannot update themselves: a trusted adult must manually install an independently verified updater-enabled AppImage once as a bridge. Retain the protected OS keyring and saved Blocktalk data. Do not copy a signing private key to the desktop.

After enrollment, an updater-enabled AppImage checks for updates at startup. When a newer version is available, Blocktalk downloads and verifies it before opening the main window, then installs and relaunches. The app also provides a manual update check. If lookup, download, verification, or installation fails, Blocktalk warns and opens the existing version; the backend may still deny online actions when that version is below its configured minimum. A reachable backend and the saved device credential are required for checks. The update signing trust root must be protected and verified independently when distributing the bridge build. A published bridge must be independently verified and tested on Linux before relying on it.

**Staging setup and remaining operator steps:**

1. Storage account `stblocktalkupdates6170` and private container `app-versions` are provisioned in `rg-minecraft-chat-app`. HTTPS is public but anonymous Blob access and shared keys are disabled. The container-scoped Blob Data Reader role is assigned to the staging Container App's system identity. The updated backend is deployed to the existing Container App and retains its hostname, ingress, traffic, and scale settings. Minimum-version enforcement remains disabled until the bridge is installed.
2. The staging publisher has a dedicated Entra application with container-scoped Blob Data Contributor and no static Azure credential. Its GitHub OIDC credential restricts the issuer to `https://token.actions.githubusercontent.com`, audience to `api://AzureADTokenExchange`, and immutable subject to `repo:xximjasonxx@287220/Minecraft-Chat@1504769386:ref:refs/heads/main`. Protect `main`: this subject authorizes qualifying jobs on that branch, not only the publishing workflow. To provision a publisher role through Bicep in another environment, supply its service principal **object ID** as `updatePublisherPrincipalId`. Clearing that parameter later does not revoke an existing role assignment.
3. GitHub Actions has the staging signing key, OIDC identifiers, storage configuration, minimum version and trusted backend origin configured, and publishing is enabled. The private Ed25519 key belongs only in the `BLOCKTALK_UPDATE_PRIVATE_KEY` secret; the matching public SPKI PEM is in `BLOCKTALK_UPDATE_PUBLIC_KEY`. Independently verify the public-key fingerprint before distributing a bridge, and establish an approved key backup and rotation procedure. Required secrets are `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `BLOCKTALK_UPDATE_PRIVATE_KEY`; required variables are `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_CONTAINER`, `UPDATE_MINIMUM_VERSION`, `BLOCKTALK_TRUSTED_BACKEND_ORIGIN`, `BLOCKTALK_UPDATE_PUBLIC_KEY`, and `ENABLE_LINUX_APPIMAGE_PUBLISH`. Without opt-in and cloud identifiers the workflow skips; missing or mismatched signing keys fail before uploading.
4. Once the changes are on `main`, the workflow builds and publishes the signed AppImage and manifest. Versions are `1.<GitHub run number minus 1>.0`: successive runs advance the minor number, and retries keep the same version while using distinct artifact filenames. Skipped or failed runs can leave gaps; recreating the workflow can reset numbering and block publication. Preserve the workflow's numbering and signing key. `UPDATE_MINIMUM_VERSION` is the oldest updater version compatible with the published update, not the backend's minimum; setting it above an installed updater prevents that updater from installing the release. Keep `configureUpdateAppSettings` enabled and leave `minimumSupportedClientVersion` empty until the bridge is installed. Setting a minimum starts rejecting older clients that lack a version header, including the existing browser client, so coordinate the bridge install and expected interruption before enabling it. Raising the minimum later can block older enrolled desktop clients until they update. The client-reported version is not an anti-tampering guarantee.
5. On the Linux computer, a trusted adult manually installs the independently verified updater-enabled AppImage once, retains or re-enrolls its protected device credential, and confirms an update check. Test a complete update and failure recovery on Linux before relying on enforcement.

Each release is stored under `stable/linux/<version>/`: its AppImage is in `artifacts/`, and its signed envelope is `manifest-<artifact filename>.json`. Attempt-specific filenames let retries coexist without overwriting each other. The publisher also writes a second create-only AppImage at `stable/linux/artifacts/<artifact filename>` so existing deployed backends and clients continue to work, at the cost of storing the artifact twice. The signed latest feed remains `stable/linux/manifest.json` and is conditionally replaced only after both AppImage copies and the versioned envelope are uploaded. An empty container is supported. If an older latest manifest exists, its signed bytes are archived in its version folder before latest advances; this does not restore deleted artifacts or reconstruct earlier overwritten manifests.

A failed or superseded attempt can leave files that were never latest, so version folders are not a ledger of successful promotions. GitHub reruns use new attempt filenames; repeating an upload with the same filename fails rather than overwriting it. A conflicting existing versioned manifest also stops publication. The branch-tip check and Blob promotion are not atomic across GitHub and Azure: the branch can advance immediately after the final check. Create-only publisher writes do not prevent an authorized storage administrator from changing or deleting blobs: use appropriate Azure retention and access controls if stronger immutability is required. Deleting the latest manifest also removes the publisher's stored version high-water mark; preserve workflow numbering to prevent accidental reuse or regression.

An authorized operator can browse the private version folders with Azure Blob data access. For a known standard artifact filename, an enrolled client can retrieve its signed envelope at `GET /api/updates/linux/stable/history/<artifact filename>.json` after the updated backend is deployed; the existing authenticated artifact route and latest updater do not require that deployment. Verify the envelope signature, the signed channel, platform and artifact filename, and the artifact's size and SHA-256 before use. This endpoint provides no history listing and the updater does not install older releases.

In the alternative Entra authentication mode, the browser uses the Microsoft Authentication Library (MSAL) public-client flow (authorization code with PKCE) and stores its token cache in session storage. It obtains only the configured delegated API scope and sends the resulting access token to the same-origin API. That mode requires all the exact Entra settings shown in `.env.example`; it refuses startup if any are missing or inconsistent. The API validates token signature, single-tenant issuer, audience, tenant, expiry, and algorithm; it also requires the authorized party to match the configured SPA client, the `scp` claim to include the configured API scope, exactly one assigned `child` or `parent` app role, and a `family_id` claim. Missing roles never default to child. The unauthenticated `/api/auth/config` response contains public settings only; all data APIs remain bearer-token protected.

An organization must still create and configure the Entra registrations: a single-tenant SPA redirect URI matching the app origin, an API registration exposing the delegated scope, consent for the SPA, `child` and `parent` app roles assigned to the correct users, and a consistent `family_id` claim for each family. Set `AUTH_AUDIENCE` to the exact access-token audience emitted for the API, plus the tenant-specific issuer and signing-key URL. No client secret is used or accepted. No app registration or cloud resources were created, and interactive Entra sign-in could not be exercised without the organization's real tenant configuration and network access. Do not start Azure mode for users until these values are supplied and the identity setup is reviewed.

`MODRINTH_ENABLED=true` is an explicit opt-in for server-side Modrinth discovery. Only mod projects and selected loader/game-version matches are returned. Text is rendered as text, not HTML; links are canonical Modrinth pages. Modrinth metadata is untrusted. A compatible version’s primary SHA-512 is pinned into a parent review request. Required dependencies are detected; approval is refused until they can be independently pinned. The Modrinth API and game-version allowlist need operator maintenance.

When that flag is enabled in Azure mode, the model can also propose a read-only search from child chat. For example: “Can you find Sodium for Minecraft 1.21.1 with Fabric?” Only the validated search phrase, loader, and version are sent to Modrinth. The chat reports matching mod names; it does not download or install them. The separate temporary install diagnostic is not a general installer.

## Safety and integration boundaries

- In Azure Entra mode, child and parent APIs require separate verified identities. Device-auth mode grants a shared child identity only and cannot access parent APIs. Conversation/profile records are partitioned by subject; parents do not inherit access to child chats. Parent-only settings and family mod requests are separate records and require the verified parent role.
- Child messages are length-limited, rate-limited, and screened for common personal-information disclosures before being saved. Model instructions and a response check add safeguards, but no keyword screen or model can guarantee child safety; use age-appropriate supervision.
- Model output and mod descriptions are untrusted. The interface does not render HTML from either source and never accepts model-generated commands or paths.
- The native helper and extension are deliberately status-only. The install API is fail-closed and always refuses installation. Device-bound parent authorization, a provisioned/pinned signing trust root, verified artifact downloads and dependency hashes, race-resistant canonical path confinement, game-closed coordination, transactional backup/recovery/rollback, and executable-content review still need implementation and testing on Ubuntu. Hashes establish file integrity, not that a mod is safe.
- The extension allows exactly `http://127.0.0.1:5173` in its content script. Its host manifest requires the exact extension ID; replace the example placeholder only after selecting and signing the extension. Production origin allowlisting and signing/distribution are not configured. Do not install the placeholder manifest.
- Linux AppImage updates require a configured authenticated feed and a trusted signing key. An artifact hash alone is not a trusted signature. Signed manifests do not prove freshness: replaying an older valid manifest can suppress updates, though the client will not install a downgrade. Version enforcement prevents ordinary old clients from using online APIs, but a client-supplied version is not a tamper-resistant device identity.
- No telemetry or message-body logging is implemented. Configure Cosmos TTL/retention, deletion behavior, backups, network isolation, TLS, and least-privilege managed-identity RBAC before production use.

The checked-in native manifest retains a placeholder extension ID and path; it is not installable. Production requires a real extension origin/ID allowlist and independent Ubuntu security testing before native helper file-changing actions can be enabled.

The UI stylesheet is bundled locally and makes no runtime font or stylesheet requests. Tailwind could not be installed from the available local package cache in this offline environment, so this build uses the app's self-contained CSS instead.
