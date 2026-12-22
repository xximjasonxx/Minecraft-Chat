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
  "scripts/apt-*.mjs",
  "scripts/desktop-release-inputs.mjs",
  "scripts/electron-*.cjs",
  "scripts/publish-apt-repository.mjs",
  "scripts/publish-linux-update.mjs",
];

export function isDesktopReleaseInput(path) {
  return desktopReleaseInputs.some((pattern) => {
    if (pattern.endsWith("/**")) return path.startsWith(pattern.slice(0, -2));
    if (pattern === "scripts/electron-*.cjs") {
      return path.startsWith("scripts/electron-") && path.endsWith(".cjs")
        && !path.slice("scripts/".length).includes("/");
    }
    if (pattern === "scripts/apt-*.mjs") {
      return path.startsWith("scripts/apt-") && path.endsWith(".mjs")
        && !path.slice("scripts/".length).includes("/");
    }
    return path === pattern;
  });
}
