# Deployment workflows

**Publish Linux AppImage** is the release coordinator. It runs on every main
push and compares that revision with the most recent earlier successful main
push of this workflow. If there is no usable baseline, it builds the desktop
release. Documentation, infrastructure, and the website workflow alone are
excluded from desktop inputs; unknown paths conservatively count as desktop
inputs. A change to the website workflow or `scripts/render-public-page.mjs`
alone reconciles the site without a desktop build. Shared publishing and
verification scripts are desktop inputs. Other changes
that are explicitly excluded do not publish anything.

- The reusable desktop flow tests and builds
  both the AppImage and Ubuntu `.deb`, signs their release metadata and publishes the private, versioned
  feed. Build dependencies run in a
  separate job without OIDC or signing secrets; a clean publisher job checks
  out current main, checks the build's inputs before accessing secrets, and
  receives the artifacts through integrity-checked workflow artifacts. The
  Debian artifact and its signed descriptor are staged before the private
  AppImage   feed advances. Keep the coordinator workflow file and identity: its run
  number determines the release version. A commit
  can publish after an unrelated main change only while its desktop inputs
  still match main at the pre-promotion check. GitHub and Blob Storage cannot
  be updated atomically: a new commit can land after that check, so an older
  build may briefly publish until the newer run succeeds. Older versions cannot
  replace a newer signed manifest. Already-uploaded private artifacts are
  accepted only if their full contents match.
  The publisher compares the transferred build-time public-key configuration
  with its signing key; it does not inspect the key embedded in the AppImage.
  Uncoordinated key changes fail closed and require a new build. Artifact
  integrity checks protect transfer, not against compromised build dependencies.
  A stale or already-published version fails the run.
- The reusable website flow runs after a successful desktop flow, or alone for
  website-only changes. It never follows a failed or cancelled desktop flow.
  It uses the coordinator revision, verifies that it is still current main,
  and reconciles the public site from the latest verified private release.
  Missing or invalid signed manifests fail the job. It requires both signed
  artifacts and publishes `blocktalk-vX.Y.deb` alongside the AppImage. A failed
  website job does not roll back the private feed.
- **Deploy infrastructure** is manual only. It previews the subscription-scope
  Bicep deployment and applies only if explicitly selected and confirmed.

The coordinator serializes both flows with a queue of up to 100 pending runs.
Failed or cancelled pushes are not baselines: a later push compares all changes
since the last successful push, so it carries unfinished work forward.
GitHub can cancel additional runs when the queue is full; if no later push
recovers them, dispatch a new desktop run. Main may advance between the final
revision check and publication because GitHub and Blob Storage are not atomic.
Published versions advance monotonically and may have gaps. Website
reconciliation verifies the complete public and private artifacts.

For recovery, dispatch **Publish Linux AppImage** on current main with
`desktop` to create a fresh release and then reconcile the website, or
`website` to repair the site from an already complete signed private release.
The latter does not build or prove that the private release contains pending
desktop changes. Manual runs do not become automatic routing baselines. Do not
re-run old coordinator jobs: dispatch a fresh run instead. After enabling
publication following an opt-out, dispatch `desktop` to establish a release.
Before switching to the coordinator, let any old publisher runs finish or
cancel them; old and new workflow concurrency groups do not coordinate.

## Required configuration

The website flow requires `AZURE_WEBSITE_CLIENT_ID` and `AZURE_TENANT_ID`
secrets. The website client ID is configured as an environment secret; the
tenant ID is a repository secret. Configure a separate GitHub OIDC identity
with Storage Blob Data Reader on `app-versions` and Storage Blob Data
Contributor on `$web`. Configure the
`blocktalk-public-website` environment with a main-only branch policy and
federate the website identity only to that environment. Do not require manual
reviewers on this environment if website reconciliation should remain automatic.
This repository uses immutable OIDC subjects; its website trust subject is
`repo:xximjasonxx@287220/Minecraft-Chat@1504769386:environment:blocktalk-public-website`.
The environment and identity have been configured, but require an authorized
workflow run to verify end-to-end access before removing the old website role.
The current desktop identity continues using `AZURE_CLIENT_ID`
and its existing private-container publisher role. Both flows use
`ENABLE_LINUX_APPIMAGE_PUBLISH`, the storage account/container variables and
the existing public signing key. Until the website identity is configured, its
enabled workflow fails instead of silently publishing with broader access.
The existing desktop identity still has `$web` write access from the previous
workflow; until that role assignment is removed, a compromised desktop
publisher can modify the public website. Remove the assignment after the new
identity and workflow have been verified.

The coordinator must explicitly forward `AZURE_WEBSITE_CLIENT_ID` by name,
even though it exists only in `blocktalk-public-website`. GitHub resolves its
value in the called job's environment; declaring it under `workflow_call`
alone does not make it available. The reusable contract requires the mapping,
and the configuration gate still rejects an empty value before Azure login.
Do not move this secret to repository scope, inherit all secrets, or substitute
the desktop identity to fix a missing mapping. See
[GitHub's environment-secret forwarding rules](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow).

Linux publishing and site reconciliation require the repository variable
`ENABLE_LINUX_APPIMAGE_PUBLISH` to equal `true`. The build also needs
`BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN`, the canonical HTTPS origin of the actual
public website, with no trailing slash, path, credentials, query, or fragment.
It is embedded in the app; changing it requires a new trusted build. Configure
the existing `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_CONTAINER`,
`UPDATE_MINIMUM_VERSION`, `BLOCKTALK_TRUSTED_BACKEND_ORIGIN`, and
`BLOCKTALK_UPDATE_PUBLIC_KEY` variables, together with the existing
`BLOCKTALK_UPDATE_PRIVATE_KEY` signing secret and OIDC secrets. Both packages
are mandatory when publishing is enabled; `ENABLE_UBUNTU_DEB_PUBLISH` is no
longer used. No APT signing key or APT publishing identity is needed.

For infrastructure, configure `blocktalk-infrastructure-preview` and
`blocktalk-infrastructure` GitHub environments with required reviewers and
main-only deployment branch policies before use. Configure separate
`AZURE_INFRA_PREVIEW_CLIENT_ID` and `AZURE_INFRA_CLIENT_ID` secrets,
`AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, and environment-specific OIDC
federated credentials. Scope each identity to the permissions required for
the subscription-scope template and its resources in both resource groups,
including Key Vault secret metadata listing. Azure what-if may require the
same resource permissions as deployment; the preview identity is not assumed
to be read-only. Apply additionally requires the environment variable
`ENABLE_INFRA_DEPLOYMENT=true`, the `deploy` action and the exact confirmation
`DEPLOY`. GitHub does not enforce reviewers unless the environments have
actually been configured.

Dispatch requires the currently deployed image digest and an approved revision
suffix. Read-only preflight checks preserve the current ingress stage, updater
configuration and minimum client version, verify vault protections and device
secret metadata, and reject unknown app environment settings. The workflow
uses the existing parameter file and no temporary deployer role. It cannot
change the app image or intentionally expose private ingress. Review the
complete what-if output before approving apply: this template can change other
infrastructure and app settings, and Azure state may change after preview.
A main-branch change invalidates the run, but state can still change after the
final check. No infrastructure deployment occurs on push or as part of tests.
The separate, unmerged app-hosted installer introduces an
`UPDATE_SIGNING_PUBLIC_KEY` setting; this workflow will refuse to apply while
that unsupported setting is present until its infrastructure changes are
integrated.

## Staging backend image rollout

This is an application-only rollout for `ca-blocktalk-stg-6170` in
`rg-minecraft-chat-app`. It does not run Bicep, change permissions or runtime
settings, or publish desktop downloads. It has no schema migration. Use the
existing approved Azure subscription, Entra sign-in, and image-push/app-update
permissions; stop if any are missing. Allow for a brief interruption if a new
revision cannot become ready. Coordinate with the release owner so no other
operator pushes this release tag or updates the app during the rollout.

1. **Approve and verify the source.** Use a clean checkout at the reviewed,
   merged `main` SHA and confirm it against GitHub immediately before building
   and again before rollout. Compare the candidate to the last deployed
   source from the release record; stop on unexpected changes or missing
   provenance. Run `npm ci`, `npm test`, `npm run build`, then
   `node --test infra/stage-build-context.test.mjs` with working Linux/amd64
   Docker support. This last test builds the allowlisted image and verifies
   Azure-mode startup and unauthenticated access denial without network access.
2. **Capture the baseline.** Verify the subscription and app resource ID with
   `az account show` and `az containerapp show`. Record the current healthy
   revision, immutable image reference, hostname and health baseline. Confirm
   Single revision mode and 100% latest-revision traffic, and that
   `crblocktalkstg6170.azurecr.io` is the app's existing registry. Securely
   compare the before/after app configuration, identity and template, excluding
   the container image and revision suffix; do not print environment or secret
   values. Keep the current image digest available in ACR for rollback.
3. **Build and push only the approved image.** Run
   `az acr repository show --name crblocktalkstg6170 --image "blocktalk:<full-main-sha>"`.
   Proceed only if ACR explicitly reports the image is not found; permission
   or network errors are not evidence of an unused tag. Authenticate with
   `az acr login --name crblocktalkstg6170` (no registry admin credentials).
   From the verified checkout, build using the same staged input and pinned
   Dockerfile tested above:

   ```sh
   commit="$(git rev-parse HEAD)"
   context="$(node infra/stage-build-context.mjs)"
   tag="crblocktalkstg6170.azurecr.io/blocktalk:$commit"
   docker build --platform linux/amd64 --label "org.opencontainers.image.revision=$commit" \
     --tag "$tag" "$context"
   docker push "$tag"
   az acr repository show --name crblocktalkstg6170 --image "blocktalk:$commit" \
     --query digest --output tsv
   ```

   Remove the isolated temporary context after the build. Verify the digest
   reported by ACR matches the push and record it with the Git SHA and tag.
   Never deploy the mutable tag. Stop if the tag already exists, the digest
   cannot be verified, or staging changed since preflight.
4. **Roll only the image.** With the exact verified ACR digest in `digest`
   and a unique lowercase revision suffix in `suffix`, run:

   ```sh
   az containerapp update --resource-group rg-minecraft-chat-app \
     --name ca-blocktalk-stg-6170 --container-name blocktalk \
     --image "crblocktalkstg6170.azurecr.io/blocktalk@$digest" \
     --revision-suffix "$suffix" --query properties.latestRevisionName --output tsv
   ```

   Do not supply env, registry, secrets, identity, ingress, traffic, or scale
   flags. Do not retry blindly on an uncertain response; inspect revisions.
5. **Verify and monitor.** Confirm the new revision is healthy, latest-ready,
   and serving 100% at the same HTTPS hostname with the expected digest.
   Compare the saved configuration, verify `/api/health`, `/api/auth/config`,
   and unauthenticated `/api/bootstrap` (401). If an approved test identity
   is available, check first-prompt title persistence and synthetic folder
   context without sending real paths or command output. Check error rates,
   restarts and latency against baseline for at least 15 minutes. Record the
   release SHA, digest, serving and rollback revisions, and results.

**Rollback:** If readiness, health, configuration or post-rollout checks fail,
inspect traffic and the last ready revision first; in Single mode the prior
revision continues serving until the new one is ready. If rollback is needed,
repeat the image-only update with the recorded prior digest and a fresh
rollback suffix. Do not change revision mode or recreate the app. Verify the
rollback revision serves the prior image, the original hostname and health
are restored, and settings are unchanged. Report the reason and outcome to
the release owner.
