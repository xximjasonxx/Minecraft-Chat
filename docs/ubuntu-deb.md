# Ubuntu Debian package updates

The optional Ubuntu channel builds an amd64 Debian package named `blocktalk-vX.Y.deb` (for example, `blocktalk-v1.3.deb`). Its Debian version is `1.3.0`, matching the AppImage release. It publishes the actual package and a separately OpenPGP-signed public APT repository to the storage account's static website; the authenticated AppImage feed and device credentials remain private. The channels are promoted independently and can briefly have different latest versions.

This channel is disabled until explicitly configured. It targets Ubuntu 22.04 amd64 only. The first release, actual Ubuntu desktop authorization, and the target computer's version and architecture must be verified before relying on it. Existing installations without this updater require a one-time installation by a trusted adult.

## Initial installation

A trusted adult must obtain the public keyring path from the release operator and independently verify its OpenPGP primary-key fingerprint through a separate trusted channel. The workflow logs the content-addressed public keyring path under `apt/keys/`; the website and its keyring alone are not independent proof of authenticity.

After downloading the keyring, inspect it with `gpg --show-keys --with-fingerprint <downloaded-keyring.gpg>` and compare **every** primary fingerprint with the operator's independently supplied fingerprints. Only if they match, install the keyring:

```sh
sudo install -m 0644 <downloaded-keyring.gpg> /usr/share/keyrings/blocktalk-archive-keyring.gpg
sudoedit /etc/apt/sources.list.d/blocktalk.list
```

In the editor, add the following line, replacing the placeholder with the storage account's HTTPS static website origin (not its private Blob API endpoint):

```text
deb [arch=amd64 signed-by=/usr/share/keyrings/blocktalk-archive-keyring.gpg] https://<public-static-website>/apt stable main
```

Then run `sudo apt-get update` and `sudo apt-get install blocktalk-desktop`. APT authenticates the signed metadata and package hash before installing the `.deb`. A browser-downloaded `.deb` does not automatically receive that repository verification; do not install it based only on a hash displayed on the same website.

Blocktalk checks the system's existing package metadata and shows **Update** for a newer available version. The package depends on PackageKit because clicking **Update** requests a PackageKit transaction and may require an administrator's authorization. Blocktalk asks to be closed and reopened after a verified install; it does not replace system files itself. Ubuntu normally refreshes APT metadata separately; if an update is not visible, an adult can refresh software sources using Ubuntu's software updater or `sudo apt-get update`.

The source's `Signed-By` confines which key can authenticate this repository. It does **not** make package names exclusive: any other APT repository already trusted by the administrator can supply the same `blocktalk-desktop` package and version. That normal system-wide APT trust boundary is accepted for this design.

## Release operator setup

Do not enable the channel until signing and a test environment are ready. No keys or cloud settings are created by this repository.

1. Keep the OpenPGP primary/recovery secret key offline. Create and back up a dedicated signing subkey through the approved key-custody process; export only the subkey and an offline-primary stub to the protected release environment. The APT key is separate from the AppImage Ed25519 key. Protect the subkey with a passphrase; never put private key material in source, a desktop build, or the public website.
2. Configure a protected GitHub environment named `blocktalk-apt-release` and a dedicated Azure OIDC identity restricted to that environment. Give the identity Blob Data Contributor on the static website's `$web` container and Blob Data Reader on the private `app-versions` container. Configure the environment's `AZURE_APT_CLIENT_ID`, `AZURE_TENANT_ID`, `BLOCKTALK_APT_SIGNING_KEY`, and `BLOCKTALK_APT_SIGNING_PASSPHRASE` secrets. Configure `BLOCKTALK_APT_PUBLIC_KEY` (armored public key bundle), `BLOCKTALK_APT_TRUSTED_FINGERPRINTS` (comma-separated uppercase primary fingerprints), and `BLOCKTALK_APT_SIGNING_SUBKEY_FINGERPRINT` (uppercase signing-subkey fingerprint) variables. Existing `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_CONTAINER`, and `BLOCKTALK_UPDATE_PUBLIC_KEY` must also be available. Restrict changes to the environment, variables, workflows, and `main`.
3. Configure `ENABLE_UBUNTU_DEB_PUBLISH=true` as a **repository** variable only after reviewing and testing those settings. An unset or different value skips the Debian build, publication, and refresh. For the very first release only, set `BLOCKTALK_APT_ALLOW_BOOTSTRAP=true`; remove it immediately after verifying that release. A missing `InRelease` otherwise fails closed instead of silently resetting the version high-water mark. Missing signing material fails before any APT blobs are written. The GitHub environment's approval rules must also permit the scheduled refreshes.
4. On an authorized release, confirm that the package object named `blocktalk-vX.Y.deb`, its by-hash index, the public keyring, and the final signed `InRelease` exist, then test the installation and a later update on an isolated Ubuntu 22.04 amd64 desktop. Do not rely on a passing unit test or a headless PackageKit transaction as proof of the graphical authorization flow.

The publisher uploads immutable package/key/index objects before conditionally promoting `InRelease`; a stale release cannot overwrite a newer signed release. A separate scheduled workflow renews unexpired, verified metadata twice weekly without rebuilding or changing the package version, but only when its version matches the signed private AppImage feed. If the channels differ, renewal pauses until publication catches up. The identity used for APT publishing must have **read-only** access to that private feed; an account able to overwrite both feeds could replay both together. The check is point-in-time, not cross-channel atomicity.

`Valid-Until` is 14 days. Monitor refresh failures and independently alert when expiry is less than seven days away; GitHub schedules can be delayed or disabled. Refresh refuses expired metadata, so recover an expired repository by publishing and verifying a newer release rather than re-signing old metadata. Retain old by-hash indexes and packages for clients using older signed metadata. A public-storage writer can replay an older signed release during its remaining validity, but cannot extend it unless it also controls the private feed. Administrators with broader storage access can cause an outage or defeat that separation. Preserve the APT latest metadata and workflow numbering to prevent accidental rollback after deletion.

For key rotation, distribute and independently verify a keyring containing both old and new trusted primary keys on **every** client before changing the release signer. Configure the matching trusted fingerprint set, publish a release signed by the new subkey, and verify clients update successfully before removing old trust. A compromised key requires promptly removing its trust on every client and recovering using the offline key-custody procedure; do not assume public revocation alone immediately removes installed APT trust.
