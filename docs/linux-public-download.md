# Public Linux download

The Azure Storage static website provides an anonymous download of the current
Linux x86-64 AppImage. The updater feed and its `app-versions` container remain
private. The public website uses the special `$web` container; the storage
account's anonymous Blob access and shared-key access remain disabled.

The release workflow verifies the private signed latest manifest and its
artifact, creates immutable public copies of the AppImage and signed manifest,
then conditionally updates `index.html`. If publication fails after the
private release succeeds, rerun the failed workflow to reconcile the public
site from the existing signed release. A rerun builds a new attempt but leaves
the already-published private version unchanged. Until public reconciliation
succeeds, the site may show an older version. Concurrent runs cannot overwrite
a newer public page.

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

The workflow identity needs Storage Blob Data Contributor scoped to `$web`,
in addition to its existing access to `app-versions`. It uses Azure OIDC and
never needs an account key. Static website service properties and the `$web`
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
