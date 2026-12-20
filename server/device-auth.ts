import { timingSafeEqual } from "node:crypto";
import { managedIdentityToken } from "./identity.ts";

const cache = new Map<string, { value: string; expiresAt: number }>();
const credentialTtlMs = 30_000;

export function validDeviceCredential(value: string): boolean {
  if (!/^[A-Za-z0-9+/]{48}$/.test(value)) return false;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(decoded.toString("utf8"));
}

export function validateDeviceSecretUri(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^[a-z0-9-]+\.vault\.azure\.net$/i.test(url.hostname)
    || url.username || url.password || url.port || url.search || url.hash
    || !/^\/secrets\/[a-z0-9-]+(?:\/[a-f0-9]{32})?$/i.test(url.pathname)) {
    throw new Error("AUTH_DEVICE_SECRET_URI must identify a secret in an Azure Key Vault.");
  }
  return url.toString();
}

async function loadCredential(uri: string): Promise<string> {
  const cached = cache.get(uri);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const url = new URL(uri);
  url.searchParams.set("api-version", "2025-07-01");
  const token = await managedIdentityToken("https://vault.azure.net");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Key Vault credential request failed (${response.status}).`);
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !("value" in body)
    || typeof body.value !== "string" || !validDeviceCredential(body.value)) {
    throw new Error("Key Vault returned an invalid device credential.");
  }
  cache.set(uri, { value: body.value, expiresAt: Date.now() + credentialTtlMs });
  return body.value;
}

export async function verifyDeviceCredential(value: string, uri: string): Promise<boolean> {
  if (!validDeviceCredential(value)) return false;
  const expected = await loadCredential(uri);
  return timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}
