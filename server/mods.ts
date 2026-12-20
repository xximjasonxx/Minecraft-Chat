import type { ModRequest } from "./types.ts";

type ModProject = {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string;
  loaders: string[];
  gameVersions: string[];
  url: string;
  downloads: number;
};

const fixtures: ModProject[] = [
  {
    projectId: "sample-friendly-critters",
    slug: "friendly-critters",
    title: "Friendly Critters",
    description: "A local preview sample with extra gentle animals and tiny habitat ideas.",
    loaders: ["fabric", "forge", "neoforge"],
    gameVersions: ["1.21.1", "1.21"],
    url: "https://modrinth.com/mod/friendly-critters",
    downloads: 12840,
  },
  {
    projectId: "sample-cozy-blocks",
    slug: "cozy-blocks",
    title: "Cozy Blocks",
    description: "Sample building blocks and warm little decorations for creative builds.",
    loaders: ["fabric", "neoforge"],
    gameVersions: ["1.21.1"],
    url: "https://modrinth.com/mod/cozy-blocks",
    downloads: 7240,
  },
  {
    projectId: "sample-sky-maps",
    slug: "sky-maps",
    title: "Sky Maps",
    description: "A pretend map pack for exploring floating islands and peaceful skies.",
    loaders: ["fabric", "forge"],
    gameVersions: ["1.21.1", "1.20.1"],
    url: "https://modrinth.com/mod/sky-maps",
    downloads: 5190,
  },
];

const allowedLoaders = new Set(["fabric", "forge", "neoforge"]);
const allowedVersions = new Set(["1.21.1", "1.21", "1.20.1"]);

export function liveModSearchEnabled(): boolean {
  return process.env.APP_MODE === "azure" && process.env.MODRINTH_ENABLED === "true";
}

export async function searchMods(query: string, loader: string, gameVersion: string, signal?: AbortSignal): Promise<ModProject[]> {
  if (!allowedLoaders.has(loader)) throw new Error("Choose a supported mod loader.");
  if (!allowedVersions.has(gameVersion)) throw new Error("Choose a supported Minecraft version.");
  const search = query.trim().slice(0, 80).toLocaleLowerCase();

  if (!liveModSearchEnabled()) {
    return fixtures.filter((item) =>
      item.loaders.includes(loader)
      && item.gameVersions.includes(gameVersion)
      && (!search || `${item.title} ${item.description}`.toLocaleLowerCase().includes(search)),
    );
  }

  const facets = JSON.stringify([["project_type:mod"], [`versions:${gameVersion}`], [`categories:${loader}`]]);
  const url = new URL("https://api.modrinth.com/v2/search");
  url.searchParams.set("query", search);
  url.searchParams.set("facets", facets);
  url.searchParams.set("limit", "12");
  url.searchParams.set("index", "relevance");
  url.searchParams.set("fields", "project_id,slug,title,description,icon_url,downloads,versions,categories,project_type");
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Blocktalk/0.1.0 (parent-guided Minecraft mod discovery)",
      Accept: "application/json",
    },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error(`Modrinth search failed (${response.status}).`);
  const result = await response.json() as { hits?: Array<Record<string, unknown>> };
  return (result.hits ?? []).flatMap((hit) => {
    if (hit.project_type !== "mod" || !Array.isArray(hit.categories) || !hit.categories.includes(loader)
      || !Array.isArray(hit.versions) || !hit.versions.includes(gameVersion)
      || typeof hit.project_id !== "string" || typeof hit.slug !== "string" || typeof hit.title !== "string") return [];
    const description = typeof hit.description === "string" ? hit.description.slice(0, 400) : "";
    const iconUrl = typeof hit.icon_url === "string" && hit.icon_url.startsWith("https://cdn.modrinth.com/")
      ? hit.icon_url
      : undefined;
    return [{
      projectId: hit.project_id,
      slug: hit.slug,
      title: hit.title.slice(0, 80),
      description,
      iconUrl,
      loaders: [loader],
      gameVersions: [gameVersion],
      url: `https://modrinth.com/mod/${encodeURIComponent(hit.slug)}`,
      downloads: typeof hit.downloads === "number" ? Math.max(0, hit.downloads) : 0,
    }];
  });
}

export async function prepareModRequest(
  projectId: string,
  loader: string,
  gameVersion: string,
): Promise<Pick<ModRequest, "projectId" | "title" | "versionId" | "versionNumber" | "fileSha512" | "requiredDependencies" | "loader" | "gameVersion">> {
  if (!allowedLoaders.has(loader) || !allowedVersions.has(gameVersion)) {
    throw new Error("The requested loader or Minecraft version is not supported.");
  }

  if (process.env.APP_MODE !== "azure" || process.env.MODRINTH_ENABLED !== "true") {
    const project = fixtures.find((item) => item.projectId === projectId);
    if (!project || !project.loaders.includes(loader) || !project.gameVersions.includes(gameVersion)) {
      throw new Error("That sample mod does not match the selected game version and loader.");
    }
    return {
      projectId,
      title: project.title,
      versionId: `local-preview-${project.slug}-${gameVersion}`,
      versionNumber: `Local preview · ${gameVersion}`,
      requiredDependencies: [],
      loader,
      gameVersion,
    };
  }

  const url = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version`);
  url.searchParams.set("game_versions", JSON.stringify([gameVersion]));
  url.searchParams.set("loaders", JSON.stringify([loader]));
  const response = await fetch(url, {
    headers: { "User-Agent": "Blocktalk/0.1.0 (parent-guided Minecraft mod discovery)", Accept: "application/json" },
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error(`Modrinth version lookup failed (${response.status}).`);
  const versions = await response.json() as Array<{
    id?: string;
    name?: string;
    version_number?: string;
    game_versions?: string[];
    loaders?: string[];
    dependencies?: Array<{ dependency_type?: string; project_id?: string; version_id?: string }>;
    files?: Array<{ primary?: boolean; hashes?: { sha512?: string }; url?: string }>;
  }>;
  const version = versions.find((candidate) =>
    typeof candidate.id === "string"
    && candidate.game_versions?.includes(gameVersion)
    && candidate.loaders?.includes(loader),
  );
  const file = version?.files?.find((candidate) => candidate.primary);
  const sha512 = file?.hashes?.sha512;
  if (!version?.id || !file?.url || typeof sha512 !== "string" || !/^[a-f0-9]{128}$/i.test(sha512)) {
    throw new Error("No compatible file with a valid Modrinth SHA-512 checksum was found.");
  }
  const download = new URL(file.url);
  if (download.origin !== "https://cdn.modrinth.com" || download.username || download.password
    || download.search || download.hash) {
    throw new Error("The mod version did not provide an approved Modrinth download.");
  }
  const projectUrl = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}`);
  const projectResponse = await fetch(projectUrl, {
    headers: { "User-Agent": "Blocktalk/0.1.0 (parent-guided Minecraft mod discovery)", Accept: "application/json" },
    signal: AbortSignal.timeout(7000),
  });
  if (!projectResponse.ok) throw new Error(`Modrinth project lookup failed (${projectResponse.status}).`);
  const project = await projectResponse.json() as { id?: string; title?: string; project_type?: string };
  if (project.id !== projectId || project.project_type !== "mod" || typeof project.title !== "string") {
    throw new Error("The selected Modrinth project is not a mod.");
  }
  return {
    projectId,
    title: project.title.slice(0, 80),
    versionId: version.id,
    versionNumber: version.version_number?.slice(0, 60) ?? gameVersion,
    fileSha512: sha512.toLowerCase(),
    requiredDependencies: (version.dependencies ?? [])
      .filter((dependency) => dependency.dependency_type === "required")
      .map((dependency) => dependency.version_id ?? dependency.project_id ?? "")
      .filter(Boolean)
      .slice(0, 12),
    loader,
    gameVersion,
  };
}

export function isSupportedLoader(value: unknown): value is string {
  return typeof value === "string" && allowedLoaders.has(value);
}

export function isSupportedVersion(value: unknown): value is string {
  return typeof value === "string" && allowedVersions.has(value);
}
