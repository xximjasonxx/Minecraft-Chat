import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { managedIdentityToken } from "./identity.ts";
import type {
  Conversation,
  ModRequest,
  ParentSettings,
  Profile,
  Store,
} from "./types.ts";

const defaultProfile: Profile = {
  nickname: "Ethan",
  theme: "dark",
  gameVersion: process.env.GAME_VERSION ?? "1.21.1",
  loader: (process.env.MOD_LOADER as Profile["loader"]) ?? "fabric",
};

function normalizeProfile(profile?: Profile): Profile {
  return { ...defaultProfile, ...profile, theme: profile?.theme === "light" ? "light" : "dark" };
}

const defaultParentSettings: ParentSettings = {
  minecraftInstancePath: "",
  allowedLoaders: ["fabric"],
  helperConnected: false,
};

type LocalData = {
  profiles: Record<string, Profile>;
  parentSettings: Record<string, ParentSettings>;
  conversations: Record<string, Conversation>;
  modRequests: Record<string, ModRequest>;
};

function emptyData(): LocalData {
  return { profiles: {}, parentSettings: {}, conversations: {}, modRequests: {} };
}

export class LocalStore implements Store {
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly path: string;

  constructor(dataDirectory = process.env.LOCAL_DATA_DIR ?? ".local-data") {
    this.path = resolve(dataDirectory, "blocktalk.json");
  }

  private async read(): Promise<LocalData> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as Partial<LocalData>;
      return {
        profiles: parsed.profiles ?? {},
        parentSettings: parsed.parentSettings ?? {},
        conversations: parsed.conversations ?? {},
        modRequests: parsed.modRequests ?? {},
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyData();
      throw new Error("Local chat data could not be read. No fallback data was loaded.");
    }
  }

  private async update<T>(mutate: (data: LocalData) => T): Promise<T> {
    let result!: T;
    const operation = this.writeQueue.then(async () => {
      const data = await this.read();
      result = mutate(data);
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporaryPath = `${this.path}.${process.pid}.tmp`;
      await writeFile(temporaryPath, JSON.stringify(data), { mode: 0o600 });
      await rename(temporaryPath, this.path);
    });
    this.writeQueue = operation.catch(() => undefined);
    await operation;
    return result;
  }

  async getProfile(ownerId: string): Promise<Profile> {
    const data = await this.read();
    return normalizeProfile(data.profiles[ownerId]);
  }

  async saveProfile(ownerId: string, profile: Profile): Promise<void> {
    await this.update((data) => { data.profiles[ownerId] = profile; });
  }

  async getParentSettings(ownerId: string): Promise<ParentSettings> {
    const data = await this.read();
    return data.parentSettings[ownerId] ?? { ...defaultParentSettings };
  }

  async saveParentSettings(ownerId: string, settings: ParentSettings): Promise<void> {
    await this.update((data) => { data.parentSettings[ownerId] = settings; });
  }

  async listConversations(ownerId: string): Promise<Conversation[]> {
    const data = await this.read();
    return Object.values(data.conversations)
      .filter((item) => item.ownerId === ownerId && !item.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getConversation(ownerId: string, id: string): Promise<Conversation | null> {
    const data = await this.read();
    const value = data.conversations[id];
    return value?.ownerId === ownerId && !value.archived ? value : null;
  }

  async createConversation(conversation: Conversation): Promise<void> {
    await this.update((data) => {
      if (data.conversations[conversation.id]) throw new Error("Chat already exists.");
      data.conversations[conversation.id] = conversation;
    });
  }

  async saveConversation(conversation: Conversation): Promise<void> {
    await this.update((data) => {
      const current = data.conversations[conversation.id];
      if (current?.ownerId !== conversation.ownerId || current.archived) throw new Error("Chat no longer exists.");
      data.conversations[conversation.id] = conversation;
    });
  }

  async archiveConversation(ownerId: string, id: string): Promise<boolean> {
    return this.update((data) => {
      const conversation = data.conversations[id];
      if (conversation?.ownerId !== ownerId || conversation.archived) return false;
      conversation.archived = true;
      return true;
    });
  }

  async deleteConversations(ownerId: string): Promise<void> {
    await this.update((data) => {
      for (const [id, conversation] of Object.entries(data.conversations)) {
        if (conversation.ownerId === ownerId) delete data.conversations[id];
      }
    });
  }

  async createModRequest(request: ModRequest): Promise<void> {
    await this.update((data) => { data.modRequests[request.id] = request; });
  }

  async listModRequests(familyId: string): Promise<ModRequest[]> {
    const data = await this.read();
    return Object.values(data.modRequests)
      .filter((item) => item.familyId === familyId && item.status !== "declined")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getModRequest(familyId: string, id: string): Promise<ModRequest | null> {
    const data = await this.read();
    const value = data.modRequests[id];
    return value?.familyId === familyId ? value : null;
  }

  async saveModRequest(request: ModRequest): Promise<void> {
    await this.update((data) => { data.modRequests[request.id] = request; });
  }
}

type CosmosDocument<T> = { id: string; ownerId: string; kind: string; data: T };
const cosmosDataPlaneVersion = "2020-07-15";
const activeConversationCondition = 'FROM c WHERE c.kind = "conversation" AND (NOT IS_DEFINED(c.data.archived) OR c.data.archived != true)';

export class CosmosStore implements Store {
  private readonly endpoint: URL;
  private readonly database: string;
  private readonly container: string;

  constructor() {
    const endpoint = process.env.COSMOS_ENDPOINT;
    if (!endpoint) throw new Error("COSMOS_ENDPOINT is required in Azure mode.");
    this.endpoint = new URL(endpoint);
    if (this.endpoint.protocol !== "https:" || this.endpoint.hostname !== "cosmos-minecraft-cus-mx01.documents.azure.com"
      || this.endpoint.username || this.endpoint.password || this.endpoint.search) {
      throw new Error("COSMOS_ENDPOINT must match the configured HTTPS Cosmos resource.");
    }
    this.database = process.env.COSMOS_DATABASE ?? "MinecraftChat";
    this.container = process.env.COSMOS_CONTAINER ?? "Conversations";
  }

  private async request<T>(
    method: string,
    route: string,
    ownerId: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ data: T; continuation: string | null }> {
    const token = await managedIdentityToken("https://cosmos.azure.com/");
    const url = new URL(`/dbs/${encodeURIComponent(this.database)}/colls/${encodeURIComponent(this.container)}${route}`, this.endpoint);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `type=aad&ver=1.0&sig=${encodeURIComponent(token)}`,
        "Content-Type": "application/json",
        "x-ms-date": new Date().toUTCString(),
        "x-ms-version": cosmosDataPlaneVersion,
        "x-ms-documentdb-partitionkey": JSON.stringify([ownerId]),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
    });
    if (response.status === 404) throw Object.assign(new Error("Cosmos resource was not found."), { status: 404 });
    if (response.status === 412) throw Object.assign(new Error("Chat no longer exists."), { status: 412 });
    if (!response.ok) throw new Error(`Cosmos request failed (${response.status}).`);
    return {
      data: await response.json() as T,
      continuation: response.headers.get("x-ms-continuation"),
    };
  }

  private async readKind<T>(ownerId: string, kind: string): Promise<T[]> {
    const values: T[] = [];
    const seen = new Set<string>();
    let continuation: string | null = null;
    do {
      const result: { data: { Documents?: CosmosDocument<T>[] }; continuation: string | null } =
        await this.request<{ Documents?: CosmosDocument<T>[] }>(
        "POST",
        "/docs",
        ownerId,
        { query: "SELECT * FROM c WHERE c.ownerId = @ownerId AND c.kind = @kind", parameters: [{ name: "@ownerId", value: ownerId }, { name: "@kind", value: kind }] },
        {
          "Content-Type": "application/query+json",
          "x-ms-documentdb-isquery": "true",
          "x-ms-documentdb-query-enablecrosspartition": "false",
          ...(continuation ? { "x-ms-continuation": continuation } : {}),
        },
      );
      if (!Array.isArray(result.data.Documents)) throw new Error("Cosmos query returned an invalid response.");
      for (const document of result.data.Documents) {
        if (!document || typeof document !== "object" || document.ownerId !== ownerId || document.kind !== kind
          || !document.data || typeof document.data !== "object" || Array.isArray(document.data)) {
          throw new Error("Cosmos query returned an invalid document.");
        }
        if (kind === "conversation") {
          const conversation = document.data as { id?: unknown; ownerId?: unknown };
          if (typeof document.id !== "string" || conversation.id !== document.id || conversation.ownerId !== ownerId) {
            throw new Error("Cosmos query returned an invalid conversation.");
          }
        }
        values.push(document.data);
      }
      continuation = result.continuation;
      if (continuation) {
        if (seen.has(continuation) || seen.size >= 1000) throw new Error("Cosmos query pagination did not complete.");
        seen.add(continuation);
      }
    } while (continuation);
    return values;
  }

  private async write<T>(ownerId: string, id: string, kind: string, data: T): Promise<void> {
    await this.request("POST", "/docs", ownerId, { id, ownerId, kind, data }, { "x-ms-documentdb-is-upsert": "true" });
  }

  async getProfile(ownerId: string): Promise<Profile> {
    return normalizeProfile((await this.readKind<Profile>(ownerId, "profile"))[0]);
  }
  async saveProfile(ownerId: string, profile: Profile): Promise<void> {
    await this.write(ownerId, "profile", "profile", profile);
  }
  async getParentSettings(ownerId: string): Promise<ParentSettings> {
    return (await this.readKind<ParentSettings>(ownerId, "parent-settings"))[0] ?? { ...defaultParentSettings };
  }
  async saveParentSettings(ownerId: string, settings: ParentSettings): Promise<void> {
    await this.write(ownerId, "parent-settings", "parent-settings", settings);
  }
  async listConversations(ownerId: string): Promise<Conversation[]> {
    return (await this.readKind<Conversation>(ownerId, "conversation"))
      .filter((item) => !item.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async getConversation(ownerId: string, id: string): Promise<Conversation | null> {
    const values = await this.readKind<Conversation>(ownerId, "conversation");
    return values.find((item) => item.id === id && !item.archived) ?? null;
  }
  async createConversation(conversation: Conversation): Promise<void> {
    await this.request("POST", "/docs", conversation.ownerId, {
      id: conversation.id, ownerId: conversation.ownerId, kind: "conversation", data: conversation,
    });
  }
  async saveConversation(conversation: Conversation): Promise<void> {
    await this.request("PATCH", `/docs/${encodeURIComponent(conversation.id)}`, conversation.ownerId, {
      condition: activeConversationCondition,
      operations: [{ op: "replace", path: "/data", value: conversation }],
    }, { "Content-Type": "application/json_patch+json" });
  }
  private async deleteDocument(ownerId: string, id: string): Promise<void> {
    const token = await managedIdentityToken("https://cosmos.azure.com/");
    const url = new URL(`/dbs/${encodeURIComponent(this.database)}/colls/${encodeURIComponent(this.container)}/docs/${encodeURIComponent(id)}`, this.endpoint);
    const response = await fetch(url, {
      method: "DELETE",
      headers: {
        Authorization: `type=aad&ver=1.0&sig=${encodeURIComponent(token)}`,
        "x-ms-date": new Date().toUTCString(),
        "x-ms-version": cosmosDataPlaneVersion,
        "x-ms-documentdb-partitionkey": JSON.stringify([ownerId]),
      },
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Cosmos delete failed (${response.status}).`);
  }
  async archiveConversation(ownerId: string, id: string): Promise<boolean> {
    try {
      await this.request("PATCH", `/docs/${encodeURIComponent(id)}`, ownerId, {
        condition: activeConversationCondition,
        operations: [{ op: "set", path: "/data/archived", value: true }],
      }, { "Content-Type": "application/json_patch+json" });
      return true;
    } catch (error) {
      if (typeof error === "object" && error !== null && "status" in error
        && (error.status === 404 || error.status === 412)) return false;
      throw error;
    }
  }
  async deleteConversations(ownerId: string): Promise<void> {
    const values = await this.readKind<Conversation>(ownerId, "conversation");
    for (const item of values) {
      await this.deleteDocument(ownerId, item.id);
    }
  }
  async createModRequest(request: ModRequest): Promise<void> {
    await this.write(request.familyId, request.id, "mod-request", request);
  }
  async listModRequests(familyId: string): Promise<ModRequest[]> {
    return (await this.readKind<ModRequest>(familyId, "mod-request"))
      .filter((item) => item.status !== "declined")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async getModRequest(familyId: string, id: string): Promise<ModRequest | null> {
    const values = await this.readKind<ModRequest>(familyId, "mod-request");
    return values.find((item) => item.id === id) ?? null;
  }
  async saveModRequest(request: ModRequest): Promise<void> {
    await this.write(request.familyId, request.id, "mod-request", request);
  }
}

export function createStore(): Store {
  return process.env.APP_MODE === "azure" ? new CosmosStore() : new LocalStore();
}

export const safeLocalDataPath = resolve(process.env.LOCAL_DATA_DIR ?? ".local-data");
