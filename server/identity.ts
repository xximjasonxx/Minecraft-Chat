export async function managedIdentityToken(resource: string, options: { systemAssigned?: boolean } = {}): Promise<string> {
  const endpoint = process.env.IDENTITY_ENDPOINT;
  const identityHeader = process.env.IDENTITY_HEADER;
  if (!endpoint || !identityHeader) throw new Error("Azure Container Apps managed identity is unavailable.");
  const url = new URL(endpoint);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Managed identity endpoint must be the local Azure Container Apps endpoint.");
  }
  url.searchParams.set("api-version", "2019-08-01");
  url.searchParams.set("resource", resource);
  if (options.systemAssigned) url.searchParams.delete("client_id");
  if (!options.systemAssigned && process.env.AZURE_CLIENT_ID) url.searchParams.set("client_id", process.env.AZURE_CLIENT_ID);
  const response = await fetch(url, {
    headers: { "X-IDENTITY-HEADER": identityHeader },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Managed identity token request failed (${response.status}).`);
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error("Managed identity returned no access token.");
  return body.access_token;
}
