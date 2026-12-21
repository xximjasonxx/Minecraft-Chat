import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { managedIdentityToken } from "./identity.ts";

const MANIFEST_LIMIT = 256 * 1024;
const ARTIFACT_NAME = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,190}\.AppImage$/;
const RELEASE_ARTIFACT = /^Blocktalk-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-attempt-[1-9]\d*\.AppImage$/;
const STORAGE_RESOURCE = "https://storage.azure.com/";

export interface UpdateDependencies {
  token: (resource: string) => Promise<string>;
  fetch: typeof fetch;
}

function blobUrl(path: string): URL {
  const endpoint = process.env.UPDATE_BLOB_ENDPOINT;
  const container = process.env.UPDATE_BLOB_CONTAINER;
  if (!endpoint || !container || !/^(?=.{3,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(container)) {
    throw new Error("Update storage is not configured.");
  }
  const origin = new URL(endpoint);
  if (origin.protocol !== "https:" || !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(origin.hostname)
    || origin.port || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("Update storage origin is invalid.");
  }
  return new URL(`/${container}/stable/linux/${path}`, origin);
}

async function readManifest(body: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MANIFEST_LIMIT) throw new Error("Update manifest is too large.");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const raw = Buffer.concat(chunks);
  const envelope: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)
    || typeof (envelope as Record<string, unknown>).payload !== "string"
    || typeof (envelope as Record<string, unknown>).signature !== "string") {
    throw new Error("Update manifest is invalid.");
  }
  return raw;
}

export async function serveUpdate(
  pathname: string,
  method: string | undefined,
  response: ServerResponse,
  dependencies: UpdateDependencies = { token: (resource) => managedIdentityToken(resource, { systemAssigned: true }), fetch },
): Promise<void> {
  const latest = pathname === "/api/updates/linux/stable/manifest";
  const prefix = "/api/updates/linux/stable/artifacts/";
  const filename = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
  const historyPrefix = "/api/updates/linux/stable/history/";
  const historyName = pathname.startsWith(historyPrefix) && pathname.endsWith(".json")
    ? pathname.slice(historyPrefix.length, -".json".length) : "";
  const historyVersion = ARTIFACT_NAME.test(historyName) ? RELEASE_ARTIFACT.exec(historyName)?.[1] : undefined;
  const history = !!historyVersion && historyVersion.length <= 128;
  const manifest = latest || history;
  if (method !== "GET" || (!manifest && !ARTIFACT_NAME.test(filename))) {
    response.writeHead(404, { "Cache-Control": "no-store" }).end();
    return;
  }

  const controller = new AbortController();
  const onClose = () => controller.abort();
  response.once("close", onClose);
  let upstream: Response | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const url = blobUrl(latest ? "manifest.json" : history ? `${historyVersion}/manifest-${historyName}.json` : `artifacts/${filename}`);
    const token = await dependencies.token(STORAGE_RESOURCE);
    controller.signal.throwIfAborted();
    timeout = setTimeout(() => controller.abort(), 15_000);
    upstream = await dependencies.fetch(url, {
      headers: { Authorization: `Bearer ${token}`, "x-ms-version": "2026-10-06" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!manifest) {
      clearTimeout(timeout);
      timeout = undefined;
    }
    if (upstream.status !== 200 || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      response.writeHead(upstream.status === 404 ? 404 : 502, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (manifest) {
      const raw = await readManifest(upstream.body);
      if (response.destroyed) return;
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(raw);
      return;
    }
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeline(Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]), response, { signal: controller.signal });
  } catch {
    if (!response.destroyed) {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { "Cache-Control": "no-store" }).end();
    }
  } finally {
    if (timeout) clearTimeout(timeout);
    controller.abort();
    response.removeListener("close", onClose);
  }
}
