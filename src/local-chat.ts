import { isLocalCommandRequest, parseChatModInstall } from "./chat-mod-install.ts";
import type { ChatModInstall } from "./chat-mod-install.ts";
import { isModInventoryPrompt } from "./mod-inventory.ts";

export type LocalChatIntent =
  | { kind: "inventory" }
  | { kind: "command-unavailable" }
  | { kind: "install"; request: ChatModInstall | "details-needed" };

export function localChatIntent(content: string): LocalChatIntent | null {
  const request = parseChatModInstall(content);
  if (request) return { kind: "install", request };
  if (isLocalCommandRequest(content)) return { kind: "command-unavailable" };
  if (isModInventoryPrompt(content)) return { kind: "inventory" };
  return null;
}
