import { createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { validateDeviceSecretUri, verifyDeviceCredential } from "./device-auth.ts";
import type { AuthContext, Role } from "./types.ts";

export type AuthConfig = {
  mode: "local-mock" | "azure";
  method?: "oidc" | "device";
  deviceSecretUri?: string;
  issuer?: string;
  audience?: string;
  jwksUrl?: string;
  tenantId?: string;
  authority?: string;
  clientId?: string;
  redirectUri?: string;
  apiScope?: string;
  localParentToken?: string;
};

type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string; key_ops?: string[] };
type JwksCacheEntry = { expiresAt: number; keys: Jwk[] };
const jwksByUrl = new Map<string, JwksCacheEntry>();

async function loadJwks(url: string, refresh = false): Promise<Jwk[]> {
  const cached = jwksByUrl.get(url);
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached.keys;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    headers: { Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error(`JWKS endpoint returned ${response.status}.`);
  const body = await response.json() as { keys?: unknown };
  if (!Array.isArray(body.keys) || body.keys.length === 0 || body.keys.length > 100) {
    throw new Error("JWKS response has no usable key set.");
  }
  const keys = body.keys.filter((key): key is Jwk =>
    typeof key === "object" && key !== null && typeof (key as Jwk).kid === "string",
  );
  if (keys.length === 0) throw new Error("JWKS response has no keyed signing keys.");
  jwksByUrl.set(url, { keys, expiresAt: Date.now() + 10 * 60 * 1000 });
  return keys;
}

function decodeJsonSegment<T>(segment: string): T {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
}

export async function verifyAccessToken(
  token: string,
  config: AuthConfig,
  keyLoader: (url: string, refresh?: boolean) => Promise<Jwk[]> = loadJwks,
): Promise<Record<string, unknown> | null> {
  if (token.length > 16_384 || !config.issuer || !config.audience || !config.jwksUrl) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  try {
    const header = decodeJsonSegment<{ alg?: string; kid?: string }>(parts[0]);
    if ((header.alg !== "RS256" && header.alg !== "ES256") || typeof header.kid !== "string") return null;
    let keys = await keyLoader(config.jwksUrl);
    let jwk = keys.find((key) => key.kid === header.kid && (!key.use || key.use === "sig")
      && (!key.alg || key.alg === header.alg) && (!key.key_ops || key.key_ops.includes("verify")));
    if (!jwk) {
      keys = await keyLoader(config.jwksUrl, true);
      jwk = keys.find((key) => key.kid === header.kid && (!key.use || key.use === "sig")
        && (!key.alg || key.alg === header.alg) && (!key.key_ops || key.key_ops.includes("verify")));
    }
    if (!jwk) return null;
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8");
    const signature = Buffer.from(parts[2], "base64url");
    const validSignature = header.alg === "RS256"
      ? verifySignature("RSA-SHA256", signingInput, key, signature)
      : verifySignature("sha256", signingInput, { key, dsaEncoding: "ieee-p1363" }, signature);
    if (!validSignature) return null;

    const payload = decodeJsonSegment<Record<string, unknown>>(parts[1]);
    const now = Math.floor(Date.now() / 1000);
    const audience = payload.aud;
    const audienceMatches = audience === config.audience
      || (Array.isArray(audience) && audience.includes(config.audience));
    if (payload.iss !== config.issuer || !audienceMatches
      || typeof payload.exp !== "number" || payload.exp <= now
      || (typeof payload.nbf === "number" && payload.nbf > now + 30)
      || (typeof payload.iat === "number" && payload.iat > now + 30)) return null;
    return payload;
  } catch {
    return null;
  }
}

function bearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1] ?? null;
}

export async function authenticate(request: IncomingMessage, config: AuthConfig): Promise<AuthContext | null> {
  if (config.mode === "local-mock") {
    const requestedRole = request.headers["x-local-user"] === "parent" ? "parent" : "child";
    const suppliedToken = request.headers["x-local-parent-token"];
    const tokenMatches = typeof suppliedToken === "string" && config.localParentToken
      && Buffer.byteLength(suppliedToken) === Buffer.byteLength(config.localParentToken)
      && timingSafeEqual(Buffer.from(suppliedToken), Buffer.from(config.localParentToken));
    const role = requestedRole === "parent" && tokenMatches ? "parent" : "child";
    return {
      userId: `local-${role}`,
      familyId: "local-family",
      role,
      displayName: role === "parent" ? "Parent" : "Jamie",
      local: true,
    };
  }

  const token = bearerToken(request);
  if (config.method === "device") {
    if (!token || !config.deviceSecretUri || !await verifyDeviceCredential(token, config.deviceSecretUri)) return null;
    return { userId: "family-child", familyId: "family", role: "child", displayName: "Explorer", local: false };
  }
  if (!token || !config.issuer || !config.audience || !config.jwksUrl) return null;

  const payload = await verifyAccessToken(token, config);
  if (!payload) return null;
  return authContextFromClaims(payload, config);
}

export function authContextFromClaims(payload: Record<string, unknown>, config: AuthConfig): AuthContext | null {
  if (!config.tenantId || typeof payload.tid !== "string"
    || payload.tid.toLowerCase() !== config.tenantId.toLowerCase()) return null;
  if (!config.clientId || typeof payload.azp !== "string"
    || payload.azp.toLowerCase() !== config.clientId.toLowerCase() || !config.apiScope) return null;
  const requiredScope = config.apiScope.split("/").at(-1);
  const grantedScopes = typeof payload.scp === "string" ? payload.scp.split(/\s+/) : [];
  if (!requiredScope || !grantedScopes.includes(requiredScope)) return null;
  if (typeof payload.sub !== "string" || payload.sub.length === 0) return null;
  const roleValues = Array.isArray(payload.roles) ? payload.roles : [];
  const isParent = roleValues.includes("parent");
  const isChild = roleValues.includes("child");
  if (isParent === isChild) return null;
  const role: Role = isParent ? "parent" : "child";
  if (typeof payload.family_id !== "string" || !/^[\w.-]{1,128}$/.test(payload.family_id)) return null;
  const familyId = payload.family_id;
  const displayName = typeof payload.preferred_username === "string"
    ? payload.preferred_username.slice(0, 40)
    : role === "parent" ? "Parent" : "Explorer";
  return { userId: payload.sub, familyId, role, displayName, local: false };
}

export function getAuthConfig(): AuthConfig {
  const mode = process.env.APP_MODE;
  if (!mode) throw new Error("APP_MODE must be explicitly set to local-mock or azure.");
  if (mode !== "local-mock" && mode !== "azure") throw new Error("APP_MODE must be local-mock or azure.");
  if (mode === "local-mock" && process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") {
    throw new Error("APP_MODE=local-mock requires NODE_ENV=development or test.");
  }
  const authMethod = process.env.AUTH_METHOD ?? "oidc";
  if (mode === "azure" && authMethod !== "oidc" && authMethod !== "device") {
    throw new Error("AUTH_METHOD must be oidc or device.");
  }
  const config: AuthConfig = {
    mode,
    method: mode === "azure" ? (authMethod === "device" ? "device" : "oidc") : undefined,
    issuer: process.env.AUTH_ISSUER,
    audience: process.env.AUTH_AUDIENCE,
    jwksUrl: process.env.AUTH_JWKS_URL,
    tenantId: process.env.AUTH_TENANT_ID,
    authority: process.env.AUTH_AUTHORITY,
    clientId: process.env.AUTH_CLIENT_ID,
    redirectUri: process.env.AUTH_REDIRECT_URI,
    apiScope: process.env.AUTH_API_SCOPE,
    localParentToken: mode === "local-mock" ? process.env.LOCAL_DEMO_PARENT_TOKEN : undefined,
  };
  if (mode === "azure" && config.method === "device") {
    if (!process.env.AUTH_DEVICE_SECRET_URI) throw new Error("AUTH_DEVICE_SECRET_URI is required for device authentication.");
    config.deviceSecretUri = validateDeviceSecretUri(process.env.AUTH_DEVICE_SECRET_URI);
    return config;
  }
  if (mode === "azure" && (!config.issuer || !config.audience || !config.jwksUrl || !config.tenantId
    || !config.authority || !config.clientId || !config.redirectUri || !config.apiScope)) {
    throw new Error("Azure mode requires all AUTH_* OIDC, API audience, and client settings.");
  }
  if (config.localParentToken && config.localParentToken.length < 32) {
    throw new Error("LOCAL_DEMO_PARENT_TOKEN must be at least 32 characters.");
  }
  if (config.jwksUrl) {
    const url = new URL(config.jwksUrl);
    if (url.protocol !== "https:") throw new Error("AUTH_JWKS_URL must use HTTPS.");
    if (config.issuer && url.hostname !== new URL(config.issuer).hostname) {
      throw new Error("AUTH_JWKS_URL must share the configured issuer host.");
    }
  }
  if (config.issuer && new URL(config.issuer).protocol !== "https:") {
    throw new Error("AUTH_ISSUER must use HTTPS.");
  }
  if (mode === "azure") {
    const tenantId = config.tenantId!.toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
      throw new Error("AUTH_TENANT_ID must be a tenant GUID.");
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.clientId!)) {
      throw new Error("AUTH_CLIENT_ID must be an application GUID.");
    }
    const authority = new URL(config.authority!);
    if (authority.protocol !== "https:" || authority.hostname !== "login.microsoftonline.com"
      || authority.pathname.replace(/\/+$/, "").toLowerCase() !== `/${tenantId}` || authority.username || authority.password || authority.port || authority.search || authority.hash) {
      throw new Error("AUTH_AUTHORITY must be the configured single-tenant Microsoft Entra authority.");
    }
    if (config.issuer !== `https://login.microsoftonline.com/${tenantId}/v2.0`) {
      throw new Error("AUTH_ISSUER must be the v2.0 issuer for AUTH_TENANT_ID.");
    }
    const jwks = new URL(config.jwksUrl!);
    if (jwks.pathname.toLowerCase() !== `/${tenantId}/discovery/v2.0/keys`
      || jwks.search || jwks.hash || jwks.username || jwks.password || jwks.port) {
      throw new Error("AUTH_JWKS_URL must be the v2.0 signing-keys endpoint for AUTH_TENANT_ID.");
    }
    if (!/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|api:\/\/[A-Za-z0-9._-]+)$/i.test(config.audience!)) {
      throw new Error("AUTH_AUDIENCE must be the registered API audience identifier.");
    }
    if (!/^api:\/\/[^/\s]+\/[A-Za-z0-9._-]+$/.test(config.apiScope!)) {
      throw new Error("AUTH_API_SCOPE must be one delegated api:// scope.");
    }
    const redirect = new URL(config.redirectUri!);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname);
    if ((redirect.protocol !== "https:" && !(loopback && redirect.protocol === "http:"))
      || redirect.username || redirect.password || redirect.search || redirect.hash) {
      throw new Error("AUTH_REDIRECT_URI must be HTTPS, or HTTP loopback for local development.");
    }
  }
  return config;
}
