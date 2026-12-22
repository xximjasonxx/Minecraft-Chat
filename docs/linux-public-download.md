# Public Linux download

The Azure Storage static website provides anonymous downloads of the current
Linux x86-64 AppImage and Ubuntu 22.04 amd64 `blocktalk-vX.Y.deb`. The update
feed and its `app-versions` container remain private. The public website uses
the special `$web` container; the storage account's anonymous Blob access and
shared-key access remain disabled.

The desktop workflow stages the Debian package and its signed descriptor in
private storage before advancing the signed AppImage feed. The website workflow
verifies both signed descriptors and artifacts, creates immutable public copies
of each, then conditionally updates `index.html`. If publication fails after the
private release succeeds, rerun or manually dispatch the website workflow to
reconcile the existing signed release without rebuilding the app, provided both
private artifacts and descriptors are present and valid. It cannot restore a
missing private package. An AppImage-only private release cannot advance the
page; an existing valid AppImage-only public page is upgraded after a complete
new release. Until reconciliation succeeds, the site may show an older version.
Concurrent runs cannot overwrite a newer public page. Immutable object conflicts
require investigation, not replacement.

The workflow fails closed if the current public page lacks a valid embedded
manifest. Investigate unexpected changes before any manual recovery; do not
blindly delete or replace the page. A different page template is repaired on
the next successful run when its embedded manifest is valid.

Signing-key rotation requires a coordinated migration: existing clients and
the previous private and public manifests trust the old key. Simply changing
the GitHub public-key variable will stop publication rather than trust the
old feed. A transition release must remain signed by the old key while clients
gain support for trusting the new key; the current single-key updater does not
provide that transition. Design and test client, feed and public-site migration
before rotating.

The website identity needs Storage Blob Data Reader scoped to `app-versions`
and Storage Blob Data Contributor scoped to `$web`. It uses Azure OIDC and
never needs an account key. See [workflow configuration](workflows.md).
Static website service properties and the `$web`
role assignment are configured separately from the current Bicep deployment.
Recheck those settings after storage infrastructure changes.

This makes the binary itself public, not the private update feed. Anyone with
the URL can download or redistribute it. Storage, requests and bandwidth incur
usage charges; there is no download cap, and repeated downloads can increase
cost. Set up monitoring or an Azure budget separately if desired. Old public
release files accumulate and require a separately approved retention policy.

The page's hash and signing-key fingerprint are not independently trusted:
the same site delivers both. Before running an installer, obtain its expected
hash or the signing key from the Blocktalk maintainer through a separate
trusted channel.

### Verify a Debian download

Obtain the release's expected version and the existing Ed25519 SPKI public key
(`blocktalk-public.pem`) from the maintainer through a separate trusted channel.
Download the `.deb` and its `.deb.manifest.json` from the site to the same
directory. With `jq`, `openssl`, and standard Ubuntu command-line tools installed,
replace both the example version and filename with the independently confirmed
release:

```bash
set -euo pipefail
VERSION=1.42.0
DEB=blocktalk-v1.42.deb
jq -er .payload "$DEB.manifest.json" | base64 -d > payload.json
jq -er .signature "$DEB.manifest.json" | base64 -d > signature.bin
openssl pkeyutl -verify -pubin -inkey blocktalk-public.pem -rawin -in payload.json -sigfile signature.bin
jq -e --arg version "$VERSION" --arg deb "$DEB" \
  '.version == $version and .channel == "stable" and .platform == "linux" and .deb.artifact == $deb' payload.json
test "$(stat -c %s "$DEB")" = "$(jq -er .deb.size payload.json)"
printf '%s  %s\n' "$(jq -er .deb.sha256 payload.json)" "$DEB" | sha256sum --check
```

Proceed only if every command succeeds. A valid signature alone does not prove
the release is the latest. Alternatively, compare `sha256sum "$DEB"` with a
hash obtained independently for the expected version.
