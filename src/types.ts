export type Role = "child" | "parent";

type CloudStatus = { mode: "needs-key" | "device" } | { mode: "error"; message: string };

declare global {
  interface Window {
    blocktalkCloud?: {
      status(): Promise<CloudStatus>;
      saveKey(secret: string): Promise<{ ok: boolean; error?: string }>;
      request(path: string, method: string, body?: string): Promise<{ status: number; body: string; contentType: string }>;
    };
  }
}

export interface Profile {
  nickname: string;
  theme: "dark" | "light";
  gameVersion: string;
  loader: "fabric" | "forge" | "neoforge";
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  kind?: "answer" | "clarification";
  choices?: string[];
}

export interface Conversation extends ConversationSummary {
  messages: Message[];
}

export interface SessionData {
  mode: "local-mock" | "azure";
  user: {
    id: string;
    displayName: string;
    role: Role;
  };
  profile: Profile;
  conversations: ConversationSummary[];
  parentSettings?: {
    minecraftInstancePath: string;
    allowedLoaders: string[];
    helperConnected: boolean;
  };
}

export interface ModProject {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string;
  loaders: string[];
  gameVersions: string[];
  url: string;
  downloads: number;
}

export interface ModRequest {
  id: string;
  projectId: string;
  title: string;
  versionId: string;
  versionNumber: string;
  fileSha256?: string;
  fileSha512?: string;
  requiredDependencies: string[];
  loader: string;
  gameVersion: string;
  status: "pending" | "approved";
  createdAt: string;
}
