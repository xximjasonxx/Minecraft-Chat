export const desktopReleaseInputs = [
  ".github/workflows/publish-linux-appimage.yml",
  ".cargo/**",
  ".npmrc",
  "assets/**",
  "browser-extension/**",
  "electron/**",
  "native-host/**",
  "public/**",
  "server/**",
  "src/**",
  "index.html",
  "package.json",
  "package-lock.json",
  "rust-toolchain.toml",
  "tsconfig.json",
  "vite.config.ts",
  "scripts/build-electron.mjs",
  "scripts/desktop-release-inputs.mjs",
  "scripts/electron-*.cjs",
  "scripts/publish-public-linux.mjs",
  "scripts/publish-linux-update.mjs",
];

export function isDesktopReleaseInput(path) {
  return desktopReleaseInputs.some((pattern) => {
    if (pattern.endsWith("/**")) return path.startsWith(pattern.slice(0, -2));
    if (pattern === "scripts/electron-*.cjs") {
      return path.startsWith("scripts/electron-") && path.endsWith(".cjs")
        && !path.slice("scripts/".length).includes("/");
    }
    return path === pattern;
  });
}
