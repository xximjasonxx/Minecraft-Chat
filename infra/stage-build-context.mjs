import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bundle = await readdir(join(root, "dist/assets"));
if (bundle.length !== 2 || !bundle.some((entry) => /^index-[\w-]+\.js$/.test(entry))
  || !bundle.some((entry) => /^index-[\w-]+\.css$/.test(entry))) {
  throw new Error("Expected the Blocktalk JS and CSS bundles. Rebuild the web app before staging.");
}

const serverFiles = ["auth", "chat-context", "client-version", "device-auth", "identity", "index", "mods", "store", "types", "updates"];
const files = [
  ["infra/Dockerfile", "Dockerfile"],
  ["infra/.dockerignore", ".dockerignore"],
  ...serverFiles.map((name) => [`server/${name}.ts`, `server/${name}.ts`]),
  ...["index.html", "icon.svg", "manifest.webmanifest", "sw.js", ...bundle.map((name) => `assets/${name}`)]
    .map((name) => [`dist/${name}`, `dist/${name}`]),
];

const context = await mkdtemp(join(tmpdir(), "blocktalk-acr-"));
try {
  for (const [source, destination] of files) {
    const sourcePath = join(root, source);
    for (let parent = dirname(sourcePath); ; parent = dirname(parent)) {
      if (!(await lstat(parent)).isDirectory()) throw new Error(`Not a regular source directory: ${parent}`);
      if (parent === root) break;
    }
    if (!(await lstat(sourcePath)).isFile()) throw new Error(`Not a regular source file: ${source}`);
    const target = join(context, destination);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(sourcePath, target);
  }
  await writeFile(join(context, "package.json"), '{"private":true,"type":"module"}\n');
} catch (error) {
  await rm(context, { recursive: true, force: true });
  throw error;
}

console.log(context);
