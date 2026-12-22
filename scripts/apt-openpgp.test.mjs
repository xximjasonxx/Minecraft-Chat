import test from "node:test";
import assert from "node:assert/strict";
import { inspectKeyListing, withAptSigner } from "./apt-openpgp.mjs";

test("refuses to enter the publication callback without configured signing material", async () => {
  let called = false;
  await assert.rejects(() => withAptSigner({}, async () => { called = true; }), /must be configured/);
  assert.equal(called, false);
});

test("extracts fingerprints and offline-primary stubs from GnuPG listings", () => {
  const primary = "A".repeat(40);
  const subkey = "B".repeat(40);
  const listing = [
    "sec::::::::::::::#:",
    `fpr:::::::::${primary}:`,
    "ssb:::::::::::s::::",
    `fpr:::::::::${subkey}:`,
  ].join("\n");
  assert.deepEqual(inspectKeyListing(listing).map(({ type, fingerprint, token }) => ({ type, fingerprint, token })), [
    { type: "sec", fingerprint: primary, token: "#" },
    { type: "ssb", fingerprint: subkey, token: "" },
  ]);
  assert.throws(() => inspectKeyListing("sec::::::::::::::#:\nfpr:::::::::bad:\n"), /fingerprint/);
});
