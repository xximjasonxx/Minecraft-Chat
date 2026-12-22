export function isDesktopReleaseInput(path) {
  return !(path.startsWith("docs/") || path.startsWith("infra/")
    || [".github/workflows/deploy-infrastructure.yml", ".github/workflows/publish-public-website.yml",
      "scripts/render-public-page.mjs",
      "README.md", ".env.example", ".gitignore"].includes(path));
}
