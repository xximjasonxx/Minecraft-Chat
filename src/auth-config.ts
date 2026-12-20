export type AppAuthConfig =
  | { mode: "local-mock" }
  | {
    mode: "azure";
    authority: string;
    clientId: string;
    redirectUri: string;
    apiScope: string;
  };

const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAppAuthConfig(value: unknown, appOrigin: string): AppAuthConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The sign-in configuration is invalid.");
  }
  const config = value as Record<string, unknown>;
  if (config.mode === "local-mock") return { mode: "local-mock" };
  if (config.mode === "azure" && config.method === "device") {
    throw new Error("Cloud device access requires the Electron app and local enrollment.");
  }
  if (config.mode !== "azure" || typeof config.authority !== "string"
    || typeof config.clientId !== "string" || typeof config.redirectUri !== "string"
    || typeof config.apiScope !== "string") {
    throw new Error("Production sign-in is not fully configured.");
  }

  const authority = new URL(config.authority);
  const tenantId = authority.pathname.replace(/^\/|\/$/g, "");
  if (authority.protocol !== "https:" || authority.hostname !== "login.microsoftonline.com"
    || !guidPattern.test(tenantId) || authority.username || authority.password || authority.search || authority.hash) {
    throw new Error("The configured Entra authority is not a single-tenant public-cloud authority.");
  }
  if (!guidPattern.test(config.clientId)) throw new Error("The Entra client ID is invalid.");
  if (!/^api:\/\/[^/\s]+\/[A-Za-z0-9._-]+$/.test(config.apiScope)) {
    throw new Error("The API delegated scope is invalid.");
  }

  const redirectUri = new URL(config.redirectUri);
  const currentOrigin = new URL(appOrigin);
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(currentOrigin.hostname);
  const secureCurrentOrigin = currentOrigin.protocol === "https:" || (isLoopback && currentOrigin.protocol === "http:");
  if (!secureCurrentOrigin || redirectUri.origin !== currentOrigin.origin
    || redirectUri.username || redirectUri.password || redirectUri.search || redirectUri.hash) {
    throw new Error("The OIDC redirect URI must match this app's secure origin.");
  }

  return {
    mode: "azure",
    authority: authority.toString().replace(/\/$/, ""),
    clientId: config.clientId,
    redirectUri: redirectUri.toString(),
    apiScope: config.apiScope,
  };
}
