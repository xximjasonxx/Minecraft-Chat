import {
  BrowserCacheLocation,
  InteractionRequiredAuthError,
  LogLevel,
  PublicClientApplication,
} from "@azure/msal-browser";
import { parseAppAuthConfig, type AppAuthConfig } from "./auth-config.ts";
import type { Role } from "./types";

type AuthState = { mode: "local-mock" | "azure" | "device"; signedIn: boolean; error?: string };

let authConfig: AppAuthConfig | null = null;
let client: PublicClientApplication | null = null;
let initialization: Promise<AuthState> | null = null;
let deviceMode = false;

async function initialize(): Promise<AuthState> {
  if (window.blocktalkCloud) {
    deviceMode = true;
    const status = await window.blocktalkCloud.status();
    return {
      mode: "device",
      signedIn: status.mode === "device",
      ...(status.mode === "error" ? { error: status.message } : {}),
    };
  }
  const response = await fetch("/api/auth/config", { cache: "no-store", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Sign-in configuration could not be loaded.");
  authConfig = parseAppAuthConfig(await response.json(), window.location.origin);
  if (authConfig.mode === "local-mock") return { mode: "local-mock", signedIn: true };
  client = new PublicClientApplication({
    auth: {
      clientId: authConfig.clientId,
      authority: authConfig.authority,
      redirectUri: authConfig.redirectUri,
      postLogoutRedirectUri: authConfig.redirectUri,
    },
    cache: { cacheLocation: BrowserCacheLocation.SessionStorage },
    system: { loggerOptions: { logLevel: LogLevel.Error, piiLoggingEnabled: false, loggerCallback: () => {} } },
  });
  await client.initialize();
  const redirectResult = await client.handleRedirectPromise();
  if (redirectResult?.account) client.setActiveAccount(redirectResult.account);

  const active = client.getActiveAccount();
  const accounts = client.getAllAccounts();
  const account = active ?? (accounts.length === 1 ? accounts[0] : null);
  if (account) client.setActiveAccount(account);
  return { mode: "azure", signedIn: Boolean(account) };
}

export function initializeAuth(): Promise<AuthState> {
  initialization ??= initialize();
  return initialization;
}

function requireAzureClient(): { client: PublicClientApplication; config: Extract<AppAuthConfig, { mode: "azure" }> } {
  if (!client || !authConfig || authConfig.mode !== "azure") {
    throw new Error("Production sign-in is not initialized.");
  }
  return { client, config: authConfig };
}

export async function beginSignIn(): Promise<void> {
  const { client: msal, config } = requireAzureClient();
  await msal.loginRedirect({
    scopes: [config.apiScope],
    redirectUri: config.redirectUri,
    prompt: "select_account",
  });
}

export async function signOut(): Promise<void> {
  const { client: msal, config } = requireAzureClient();
  const account = msal.getActiveAccount();
  await msal.logoutRedirect({ account: account ?? undefined, postLogoutRedirectUri: config.redirectUri });
}

export async function apiHeaders(localRole: Role): Promise<Record<string, string>> {
  if (!authConfig) throw new Error("Sign-in configuration is not initialized.");
  if (authConfig.mode === "local-mock") {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-local-user": localRole,
    };
    if (localRole === "parent") {
      const token = sessionStorage.getItem("blocktalk-local-parent-token");
      if (token) headers["x-local-parent-token"] = token;
    }
    return headers;
  }

  const { client: msal, config } = requireAzureClient();
  const account = msal.getActiveAccount();
  if (!account) throw new Error("Sign in with your family account to continue.");
  try {
    const result = await msal.acquireTokenSilent({ account, scopes: [config.apiScope] });
    if (!result.accessToken) throw new Error("The identity provider returned no API access token.");
    return { "content-type": "application/json", Authorization: `Bearer ${result.accessToken}` };
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError) {
      await msal.acquireTokenRedirect({ account, scopes: [config.apiScope], redirectUri: config.redirectUri });
      throw new Error("Redirecting to sign in again.");
    }
    throw error;
  }
}

export async function apiFetch(path: string, role: Role, init: RequestInit = {}): Promise<Response> {
  if (deviceMode) {
    if (role !== "child" || !window.blocktalkCloud || (init.body != null && typeof init.body !== "string")) {
      throw new Error("Only child cloud requests are available.");
    }
    const result = await window.blocktalkCloud.request(path, init.method || "GET", init.body ?? undefined);
    const body = [204, 205, 304].includes(result.status) ? null : result.body;
    return new Response(body, { status: result.status, headers: { "content-type": result.contentType } });
  }
  const headers = new Headers(await apiHeaders(role));
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  return fetch(path, { ...init, headers });
}
