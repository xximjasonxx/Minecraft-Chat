export type Role = "child" | "parent";
export const minecraftWriteTestPrompt = "Run the Blocktalk Minecraft mod install test.";

export interface AuthContext {
  userId: string;
  familyId: string;
  role: Role;
  displayName: string;
  local: boolean;
}

export interface Profile {
  nickname: string;
  theme: "dark" | "light";
  gameVersion: string;
  loader: "fabric" | "forge" | "neoforge";
}

export interface ParentSettings {
  minecraftInstancePath: string;
  allowedLoaders: string[];
  helperConnected: false;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  kind?: "answer" | "clarification";
  choices?: string[];
}

export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  updatedAt: string;
  messages: Message[];
  archived?: boolean;
  contextSummary?: {
    text: string;
    throughMessageId: string;
  };
}

export interface ModRequest {
  id: string;
  familyId: string;
  requesterId: string;
  projectId: string;
  title: string;
  versionId: string;
  versionNumber: string;
  fileSha256?: string;
  fileSha512?: string;
  requiredDependencies: string[];
  loader: string;
  gameVersion: string;
  status: "pending" | "approved" | "declined";
  createdAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
}

export interface Store {
  getProfile(ownerId: string): Promise<Profile>;
  saveProfile(ownerId: string, profile: Profile): Promise<void>;
  getParentSettings(ownerId: string): Promise<ParentSettings>;
  saveParentSettings(ownerId: string, settings: ParentSettings): Promise<void>;
  listConversations(ownerId: string): Promise<Conversation[]>;
  getConversation(ownerId: string, id: string): Promise<Conversation | null>;
  createConversation(conversation: Conversation): Promise<void>;
  saveConversation(conversation: Conversation): Promise<void>;
  archiveConversation(ownerId: string, id: string): Promise<boolean>;
  deleteConversations(ownerId: string): Promise<void>;
  createModRequest(request: ModRequest): Promise<void>;
  listModRequests(familyId: string): Promise<ModRequest[]>;
  getModRequest(familyId: string, id: string): Promise<ModRequest | null>;
  saveModRequest(request: ModRequest): Promise<void>;
}
