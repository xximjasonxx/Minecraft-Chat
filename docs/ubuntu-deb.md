# Ubuntu Debian installation

The public download page offers an amd64 Debian installer named `blocktalk-vX.Y.deb` for Ubuntu 22.04. A trusted adult should confirm the target computer's Ubuntu version and architecture before installing. The app does not set up an APT repository or automatically install updates.

Obtain the expected package hash or release-signing public key and its fingerprint from the maintainer through a separate trusted channel. A hash or key displayed by the download website alone is not independent proof of authenticity. Verify the downloaded package before running it; see [public downloads](linux-public-download.md).

After verification, open the `.deb` with Ubuntu's software installer or run `sudo apt install ./blocktalk-vX.Y.deb` from its download directory. Ubuntu may request an administrator's authorization. Blocktalk itself does not request elevation or run an installer. Keep the existing protected keyring and saved Blocktalk data.

After enrollment, a newer signed release triggers a notification. Choose **Open download page** to visit the pinned public page, then verify, download and install the new package manually. Alternatively, use **Blocktalk → Check for Updates…**. The private AppImage update feed remains available for version checks and compatibility.

Older AppImage builds may still download and replace themselves, and older Debian builds may offer PackageKit updates. Installing this notification-only version does not retroactively change those copies. If an earlier experimental Blocktalk APT source was configured, an administrator must review and remove that source and its dedicated keyring separately; this release does not modify system software sources.
