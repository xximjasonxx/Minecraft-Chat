import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import hooks from "./electron-update-key.cjs";

test("Linux packaging requires and embeds the public key and trusted HTTPS origins", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blocktalk-build-test-"));
  const oldKey = process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE;
  const oldOrigin = process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN;
  const oldDownloadOrigin = process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN;
  try {
    delete process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE;
    delete process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN;
    delete process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN;
    await hooks.beforePack({ electronPlatformName: "darwin" });
    await assert.rejects(hooks.beforePack({ electronPlatformName: "linux" }), /PUBLIC_KEY_FILE/);
    const pair = generateKeyPairSync("ed25519");
    const file = join(dir, "public.pem");
    await writeFile(file, pair.publicKey.export({ type: "spki", format: "pem" }));
    process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE = file;
    await assert.rejects(hooks.beforePack({ electronPlatformName: "linux" }), /TRUSTED_BACKEND_ORIGIN/);
    process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN = "http://example.test";
    await assert.rejects(hooks.beforePack({ electronPlatformName: "linux" }), /HTTPS origin/);
    process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN = "https://example.test/";
    await assert.rejects(hooks.beforePack({ electronPlatformName: "linux" }), /PUBLIC_DOWNLOAD_ORIGIN/);
    process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN = "https://downloads.test/path";
    await assert.rejects(hooks.beforePack({ electronPlatformName: "linux" }), /PUBLIC_DOWNLOAD_ORIGIN/);
    process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN = "https://downloads.test/";
    await mkdir(join(dir, "resources"));
    const context = { electronPlatformName: "linux", appOutDir: dir };
    await hooks.beforePack(context);
    await hooks.afterPack(context);
    assert.match(await readFile(join(dir, "resources", "blocktalk-update-public-key.pem"), "utf8"), /BEGIN PUBLIC KEY/);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "resources", "blocktalk-update-config.json"), "utf8")),
      { origin: "https://example.test", downloadOrigin: "https://downloads.test" });
    await writeFile(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }));
    await assert.rejects(hooks.beforePack(context), /public key/);
  } finally {
    if (oldKey === undefined) delete process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE; else process.env.BLOCKTALK_UPDATE_PUBLIC_KEY_FILE = oldKey;
    if (oldOrigin === undefined) delete process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN; else process.env.BLOCKTALK_TRUSTED_BACKEND_ORIGIN = oldOrigin;
    if (oldDownloadOrigin === undefined) delete process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN; else process.env.BLOCKTALK_PUBLIC_DOWNLOAD_ORIGIN = oldDownloadOrigin;
    await rm(dir, { recursive: true, force: true });
  }
});
