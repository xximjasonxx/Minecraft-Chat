export type ChatModInstall = {
  query: string;
  loader: "fabric" | "forge" | "neoforge";
  gameVersion: "1.21.1" | "1.21" | "1.20.1";
};

export function isLocalCommandRequest(value: string): boolean {
  const text = value.trim();
  return /^(?:(?:please|can you|could you|would you)\s+)?(?:run|execute|use)\s+(?:(?:a|the|this)\s+)?(?:(?:local|linux|shell|terminal|cli)\s+)*(?:command|script|terminal|shell|cli)\b/i.test(text)
    || /^(?:(?:please|can you|could you|would you)\s+)?(?:run|execute)\s+(?:`[^`]+`|(?:ls|find|pwd|cat|python3?|bash|sh|curl|wget|git|npm)(?:\s|$))/i.test(text);
}

export function parseChatModInstall(value: string): ChatModInstall | "details-needed" | null {
  const text = value.trim().replace(/[.!?]+$/, "");
  const command = /^(?:(?:please|can you|could you|would you)\s+)*(install|download(?: and install)?|find|search(?: for)?|look up)\s+([\s\S]+)$/i.exec(text);
  if (!command) return null;
  const request = command[2];
  if (!/^(?:install|download)/i.test(command[1])
    && !/\bmods?\b/i.test(request)
    && !(/\b(?:fabric|forge|neoforge)\b/i.test(request) && /\b(?:1\.21\.1|1\.21|1\.20\.1)\b/.test(request))) return null;
  const match = /^(?:the\s+)?([a-z0-9][a-z0-9 '_+-]{0,59}?)(?:\s+mod)?\s+(?:for|with|on)\s+(fabric|forge|neoforge)\s+(?:for\s+)?(?:minecraft\s+)?(1\.21\.1|1\.21|1\.20\.1)(?:\s+(?:for|in|on)\s+minecraft)?$/i.exec(request);
  if (!match) return "details-needed";
  const loader = match[2].toLowerCase();
  const gameVersion = match[3];
  if ((loader !== "fabric" && loader !== "forge" && loader !== "neoforge")
    || (gameVersion !== "1.21.1" && gameVersion !== "1.21" && gameVersion !== "1.20.1")) return "details-needed";
  return {
    query: match[1].trim(),
    loader,
    gameVersion,
  };
}
