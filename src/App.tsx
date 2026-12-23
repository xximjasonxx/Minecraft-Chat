import { FormEvent, KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { apiFetch, beginSignIn, initializeAuth, signOut } from "./auth";
import { minecraftWriteTestPrompt } from "../server/types";
import { isLocalDiagnosticPrompt } from "./local-diagnostic";
import { localModInventoryReply } from "./mod-inventory";
import type { ChatModInstall } from "./chat-mod-install";
import { localChatIntent } from "./local-chat";
import { MessageContent } from "./MessageContent";
import type { Conversation, ModProject, Role, SessionData } from "./types";

type View = "chat" | "mods" | "settings";
type CliScope = "ask" | "session" | "app" | "unknown";
type LocalCommandEntry = {
  id: string;
  conversationId: string;
  command: string;
  message: string;
};

const icons = {
  spark: <svg viewBox="0 0 24 24"><path d="m12 2 1.6 6.4L20 10l-6.4 1.6L12 18l-1.6-6.4L4 10l6.4-1.6L12 2Z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" /></svg>,
  chat: <svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-5.5A7.5 7.5 0 1 1 20 11.5Z" /></svg>,
  blocks: <svg viewBox="0 0 24 24"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4.5 7.8 7.5 4.3 7.5-4.3M12 12v8.5" /></svg>,
  settings: <svg viewBox="0 0 24 24"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" /><path d="m19.4 15 .1.1 1.1.9-1 1.8-1.4-.5-.2.1a7.5 7.5 0 0 1-1.3.8l-.2.1-.3 1.5h-2.1l-.3-1.5-.2-.1a7.5 7.5 0 0 1-1.3-.8l-.2-.1-1.4.5-1-1.8 1.1-.9.1-.2a7.5 7.5 0 0 1 0-1.6l-.1-.2-1.1-.9 1-1.8 1.4.5.2-.1a7.5 7.5 0 0 1 1.3-.8l.2-.1.3-1.5h2.1l.3 1.5.2.1a7.5 7.5 0 0 1 1.3.8l.2.1 1.4-.5 1 1.8-1.1.9-.1.2a7.5 7.5 0 0 1 0 1.6Z" /></svg>,
  plus: <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>,
  arrow: <svg viewBox="0 0 24 24"><path d="M5 12h14M13 5l7 7-7 7" /></svg>,
  menu: <svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16" /></svg>,
  trash: <svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3" /></svg>,
};

const friendlyStarters = [
  "How do I make a secret base?",
  "What should I build in my world?",
  "Tell me about axolotls!",
];

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, role: Role, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, role, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new ApiError(response.status, body?.error || `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

function Avatar({ role = "assistant", small = false }: { role?: "assistant" | "child" | "parent"; small?: boolean }) {
  return <div className={`avatar avatar-${role}${small ? " avatar-small" : ""}`} aria-hidden="true">
    {role === "assistant" ? <span className="avatar-pixel">✦</span> : <span>{role === "parent" ? "P" : "J"}</span>}
  </div>;
}

function App() {
  const role: Role = "child";
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<"local-mock" | "azure" | "device" | null>(null);
  const [authSignedIn, setAuthSignedIn] = useState(false);
  const [session, setSession] = useState<SessionData | null>(null);
  const [active, setActive] = useState<Conversation | null>(null);
  const [view, setView] = useState<View>("chat");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [modQuery, setModQuery] = useState("");
  const [mods, setMods] = useState<ModProject[]>([]);
  const [modLoader, setModLoader] = useState("fabric");
  const [modGameVersion, setModGameVersion] = useState("1.21.1");
  const [nicknameDraft, setNicknameDraft] = useState("");
  const [themeDraft, setThemeDraft] = useState<"dark" | "light">("dark");
  const [backendKey, setBackendKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [minecraftFolder, setMinecraftFolder] = useState<{ path: string; available: boolean } | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [folderReadError, setFolderReadError] = useState(false);
  const [modActionScope, setModActionScope] = useState<"ask" | "session" | "app" | "unknown">("unknown");
  const [modInstallScope, setModInstallScope] = useState<"ask" | "session" | "app" | "unknown">("unknown");
  const [commandScope, setCommandScope] = useState<CliScope>("unknown");
  const [disclosureScope, setDisclosureScope] = useState<CliScope>("unknown");
  const [savedNotice, setSavedNotice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [companionStatus, setCompanionStatus] = useState("Not checked");
  const [fixtureProposal, setFixtureProposal] = useState<string | null>(null);
  const [fixtureResult, setFixtureResult] = useState("");
  const [localDiagnosticResult, setLocalDiagnosticResult] = useState<{ conversationId: string | null; message: string } | null>(null);
  const [inventoryResult, setInventoryResult] = useState<{ conversationId: string | null; prompt: string; message: string; names: string[] } | null>(null);
  const [chatModInstall, setChatModInstall] = useState<{ conversationId: string | null; prompt: string; request: ChatModInstall | null; message: string; projects: ModProject[] | null } | null>(null);
  const [localCommands, setLocalCommands] = useState<LocalCommandEntry[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const folderReadId = useRef(0);
  const modScopeReadId = useRef(0);
  const installScopeReadId = useRef(0);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("desktop") === "1") {
      sessionStorage.setItem("blocktalk-desktop", "1");
    }
    if (sessionStorage.getItem("blocktalk-desktop") !== "1") return;
    const timer = window.setInterval(() => {
      void fetch("/api/health", { cache: "no-store" }).catch(() => {
        setError("Blocktalk has stopped. Open it again from the desktop shortcut.");
      });
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadSession = useCallback(async (selectedRole: Role) => {
    const data = await request<SessionData>("/api/bootstrap", selectedRole);
    setSession(data);
    setNicknameDraft(data.profile.nickname);
    setThemeDraft(data.profile.theme);
    setModLoader(data.profile.loader);
    setModGameVersion(data.profile.gameVersion);
    if (data.conversations.length > 0) {
      const current = data.conversations[0];
      setActive(await request<Conversation>(`/api/conversations/${encodeURIComponent(current.id)}`, selectedRole));
    } else {
      setActive(null);
    }
    setError("");
  }, []);

  useEffect(() => {
    let active = true;
    void initializeAuth().then((auth) => {
      if (!active) return;
      setAuthMode(auth.mode);
      setAuthSignedIn(auth.signedIn);
      if (auth.error) setError(auth.error);
      setAuthReady(true);
    }).catch((cause: unknown) => {
      if (!active) return;
      setError(cause instanceof Error ? cause.message : "Secure sign-in could not be initialized.");
      setAuthReady(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!authReady || !authMode || !authSignedIn) return;
    void loadSession(authMode === "device" ? "child" : role).catch((cause: unknown) => {
      if (cause instanceof ApiError && cause.status === 401) {
        setAuthSignedIn(false);
        setSession(null);
      }
      setError(cause instanceof Error ? cause.message : "Could not connect to Blocktalk.");
    });
  }, [loadSession, role, authReady, authMode, authSignedIn]);

  useLayoutEffect(() => {
    followLatest.current = true;
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [view, active?.id]);

  useLayoutEffect(() => {
    if (followLatest.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [active?.messages, fixtureProposal, fixtureResult, localDiagnosticResult, inventoryResult, chatModInstall]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (view !== "chat" || !viewport) return;
    const panel = scrollRef.current?.closest<HTMLElement>(".main-panel");
    if (!panel) return;
    const resize = () => {
      if (viewport.scale === 1 && viewport.height < window.innerHeight) {
        panel.style.setProperty("--chat-height", `${viewport.height}px`);
      } else {
        panel.style.removeProperty("--chat-height");
      }
      if (followLatest.current && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      panel.style.removeProperty("--chat-height");
    };
  }, [view]);

  const greetingName = session?.profile.nickname || "Ethan";
  const canChat = view === "chat" && !busy && !deleting;
  const conversationLabel = useMemo(() => active?.title ?? "A new adventure", [active?.title]);
  const displaySession: SessionData | null = session ?? (authMode === "device" ? {
    mode: "azure",
    user: { id: "", displayName: "Ethan", role: "child" },
    profile: { nickname: "Ethan", theme: "dark", loader: "fabric", gameVersion: "1.21.1" },
    conversations: [],
  } : null);

  function requireBackend(): boolean {
    if (authMode === "device" && (!authSignedIn || !session)) {
      setView("settings");
      setSidebarOpen(false);
      setError(authSignedIn
        ? "The backend is not connected. Check your access key in Settings and connect again."
        : "Add your backend access key in Settings to chat with Blocktalk.");
      return false;
    }
    return true;
  }

  async function saveBackendKey(event: FormEvent) {
    event.preventDefault();
    if (!window.blocktalkCloud || savingKey) return;
    const key = backendKey;
    setBackendKey("");
    setSavingKey(true);
    setError("");
    try {
      const result = await window.blocktalkCloud.saveKey(key);
      if (!result.ok) throw new Error(result.error || "The backend did not accept the access key.");
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect to the backend.");
    } finally {
      setSavingKey(false);
    }
  }

  async function newConversation() {
    if (!requireBackend()) return;
    setBusy(true);
    try {
      const conversation = await request<Conversation>("/api/conversations", role, { method: "POST", body: JSON.stringify({}) });
      setActive(conversation);
      setInventoryResult(null);
      setChatModInstall(null);
      setLocalDiagnosticResult(null);
      setFixtureProposal(null);
      setFixtureResult("");
      setView("chat");
      setSidebarOpen(false);
      setSession((current) => current ? { ...current, conversations: [conversation, ...current.conversations] } : current);
      setDraft("");
      textareaRef.current?.focus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start a new chat.");
    } finally {
      setBusy(false);
    }
  }

  async function openConversation(id: string) {
    setBusy(true);
    try {
      setActive(await request<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, role));
      setInventoryResult(null);
      setChatModInstall(null);
      setLocalDiagnosticResult(null);
      setFixtureProposal(null);
      setFixtureResult("");
      setView("chat");
      setSidebarOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open that chat.");
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(text = draft) {
    const content = text.trim();
    if (!content || busy || deleting) return;
    const intent = localChatIntent(content);
    if (intent?.kind === "install" || (intent?.kind === "command-unavailable" && authMode !== "device")) {
      const request = intent.kind === "install" && intent.request !== "details-needed" ? intent.request : null;
      setDraft("");
      setError("");
      setInventoryResult(null);
      setLocalDiagnosticResult(null);
      setFixtureProposal(null);
      setFixtureResult("");
      setChatModInstall({
        conversationId: active?.id ?? null,
        prompt: content,
        request,
        projects: null,
        message: intent.kind === "command-unavailable"
          ? "General local commands are unavailable: Blocktalk has no verified command sandbox. No command was run."
          : !request
            ? "To install a mod, include its name, loader, and supported game version, for example: install Sodium for Fabric 1.21.1."
            : !window.blocktalkDesktop
              ? "Local mod installation is available in the Blocktalk Linux desktop app."
              : "Search Modrinth for this mod? This sends the mod name, loader, and game version to Modrinth. Do not search for private information. Installation is separately authorized.",
      });
      return;
    }
    setChatModInstall(null);
    if (intent?.kind === "inventory") {
      const conversationId = active?.id ?? null;
      followLatest.current = true;
      setDraft("");
      setError("");
      setFixtureProposal(null);
      setFixtureResult("");
      setLocalDiagnosticResult(null);
      setInventoryResult({ conversationId, prompt: content, message: "Checking the local Minecraft folder…", names: [] });
      setBusy(true);
      try {
        const result = await localModInventoryReply(window.blocktalkDesktop);
        setInventoryResult({ conversationId, prompt: content, ...result });
      } catch {
        setInventoryResult({ conversationId, prompt: content, message: "The local mod inventory could not be checked.", names: [] });
      } finally {
        setBusy(false);
        textareaRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (isLocalDiagnosticPrompt(content) && window.blocktalkDesktop) {
      const conversationId = active?.id ?? null;
      followLatest.current = true;
      setDraft("");
      setError("");
      setInventoryResult(null);
      setFixtureProposal(null);
      setFixtureResult("");
      setLocalDiagnosticResult({ conversationId, message: "Waiting for local test confirmation." });
      setBusy(true);
      try {
        const ran = await window.blocktalkDesktop.runLocalDiagnostic();
        setLocalDiagnosticResult({ conversationId, message: ran
          ? "Local command test succeeded: the read-only companion ran and responded. No Minecraft folder was used."
          : "Local command test canceled." });
      } catch (cause) {
        setLocalDiagnosticResult(null);
        setError(cause instanceof Error ? `Local command test failed: ${cause.message}` : "Local command test failed.");
      } finally {
        setBusy(false);
        textareaRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (!requireBackend()) return;
    followLatest.current = true;
    setError("");
    setFixtureProposal(null);
    setFixtureResult("");
    setLocalDiagnosticResult(null);
    setInventoryResult(null);
    setDraft("");
    setBusy(true);
    let targetConversationId = active?.id;
    try {
      let conversation = active;
      if (!conversation) {
        conversation = await request<Conversation>("/api/conversations", role, { method: "POST", body: JSON.stringify({}) });
        targetConversationId = conversation.id;
        setActive(conversation);
        setSession((current) => current ? { ...current, conversations: [conversation!, ...current.conversations] } : current);
      }

      const userMessage = { id: crypto.randomUUID(), role: "user" as const, content, createdAt: new Date().toISOString() };
      const assistantMessage = { id: crypto.randomUUID(), role: "assistant" as const, content: "", createdAt: new Date().toISOString() };
      setActive((current) => current ? { ...current, messages: [...current.messages, userMessage, assistantMessage] } : current);

      const messagePath = `/api/conversations/${encodeURIComponent(conversation.id)}/messages`;
      const response = await apiFetch(messagePath, role, {
        method: "POST",
        body: JSON.stringify({ content, ...(authMode === "device" ? { localTools: true } : {}) }),
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new ApiError(response.status, body?.error || "Could not send your message.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completed: Conversation | null = null;
      let proposedFixture = false;
      let proposedCommand = false;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const line = event.split("\n").find((part) => part.startsWith("data: "));
          if (!line) continue;
          const data = JSON.parse(line.slice(6)) as { type: string; delta?: string; conversation?: Conversation; choices?: string[]; error?: string; fixtureWriteProposed?: boolean; localCommandProposed?: unknown };
          if (data.type === "token" && data.delta) {
            setActive((current) => current ? {
              ...current,
              messages: current.messages.map((message) => message.id === assistantMessage.id
                ? { ...message, content: message.content + data.delta }
                : message),
            } : current);
          } else if (data.type === "done" && data.conversation) {
            completed = data.conversation;
            proposedFixture = content === minecraftWriteTestPrompt && authMode === "device" && data.fixtureWriteProposed === true;
            proposedCommand = authMode === "device" && Boolean(data.localCommandProposed);
          } else if (data.type === "clarification" && data.choices) {
            setActive((current) => current ? {
              ...current,
              messages: current.messages.map((message) => message.id === assistantMessage.id
                ? { ...message, kind: "clarification", choices: data.choices }
                : message),
            } : current);
          } else if (data.type === "error") {
            throw new Error(data.error || "The reply could not be completed.");
          }
        }
      }
      if (completed) {
        setActive(completed);
        if (proposedFixture) setFixtureProposal(completed.id);
        setSession((current) => current ? {
          ...current,
          conversations: [completed!, ...current.conversations.filter((item) => item.id !== completed!.id)],
        } : current);
        if (proposedCommand) await runLocalCommandLoop(completed.id);
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setAuthSignedIn(false);
        setSession(null);
      }
      setError(cause instanceof Error ? cause.message : "Something went wrong. Please try again.");
      if (targetConversationId) {
        const refreshed = await request<Conversation>(`/api/conversations/${encodeURIComponent(targetConversationId)}`, role).catch(() => null);
        if (refreshed) setActive(refreshed);
      }
    } finally {
      setBusy(false);
      textareaRef.current?.focus({ preventScroll: true });
    }
  }

  async function runLocalCommandLoop(conversationId: string) {
    if (!window.blocktalkDesktop) return;
    for (let turn = 0; turn < 8; turn++) {
      const local = await window.blocktalkDesktop.runLocalCommand(conversationId);
      if (local.status === "cancelled") {
        setLocalCommands((current) => [...current, {
          id: crypto.randomUUID(), conversationId, command: "",
          message: "Local command canceled; nothing was run.",
        }]);
        return;
      }
      const entry: LocalCommandEntry = {
        id: local.id, conversationId, command: local.command,
        message: "Command finished. Review its output in the local dialog.",
      };
      setLocalCommands((current) => [...current, entry]);
      const shared = await window.blocktalkDesktop.shareLocalCommandResult(conversationId, local.id);
      if (shared.status === "cancelled") {
        setLocalCommands((current) => current.map((item) => item.id === local.id
          ? { ...item, message: `${item.message} Output was not sent to the backend or model.` } : item));
        return;
      }
      if (shared.response.status < 200 || shared.response.status >= 300
        || shared.response.contentType !== "text/event-stream") {
        throw new Error("The shared command result could not be processed by the backend.");
      }
      let finished = false;
      let proposed = false;
      for (const event of shared.response.body.split(/\r?\n\r?\n/)) {
        const line = event.split(/\r?\n/).find((part) => part.startsWith("data: "));
        if (!line) continue;
        const data = JSON.parse(line.slice(6)) as { type: string; error?: string; conversation?: Conversation; localCommandProposed?: unknown };
        if (data.type === "error") throw new Error(data.error || "The shared command result could not be processed.");
        if (data.type === "done" && data.conversation) {
          finished = true;
          proposed = Boolean(data.localCommandProposed);
          setActive((current) => current?.id === conversationId ? data.conversation! : current);
          setSession((current) => current ? {
            ...current,
            conversations: [data.conversation!, ...current.conversations.filter((item) => item.id !== conversationId)],
          } : current);
        }
      }
      if (!finished) throw new Error("The backend did not finish responding to the command result.");
      if (!proposed) return;
    }
    throw new Error("Stopped after eight local commands. Ask again to continue.");
  }

  async function searchChatMod() {
    if (!window.blocktalkDesktop || busy || !chatModInstall?.request) return;
    const { request } = chatModInstall;
    setBusy(true);
    try {
      const projects = await window.blocktalkDesktop.searchMods(request.query, request.loader, request.gameVersion);
      setChatModInstall((current) => current && current.request === request ? {
        ...current, projects,
        message: projects.length ? "Choose a result to install its latest compatible stable release. Mods execute code when Minecraft starts. If you previously allowed installations, the Install button starts immediately without another confirmation." : "Modrinth returned no matching compatible mods.",
      } : current);
    } catch (cause) {
      setChatModInstall((current) => current && current.request === request ? {
        ...current, message: cause instanceof Error ? `Mod search failed: ${cause.message}` : "Mod search failed.",
      } : current);
    } finally {
      setBusy(false);
    }
  }

  async function installChatMod(project: ModProject) {
    if (!window.blocktalkDesktop || busy || !chatModInstall?.request) return;
    const { request } = chatModInstall;
    setBusy(true);
    try {
      const result = await window.blocktalkDesktop.installMod(project.projectId, request.loader, request.gameVersion);
      setChatModInstall((current) => current && current.request === request ? {
        ...current, projects: null, request: null,
        message: result.status === "installed"
          ? `Installed ${result.name} in the selected Minecraft folder. Restart Minecraft after reviewing the mod.`
          : "Installation canceled; no mod was installed.",
      } : current);
    } catch (cause) {
      setChatModInstall((current) => current && current.request === request ? {
        ...current, message: cause instanceof Error ? `Installation failed: ${cause.message}` : "Installation failed.",
      } : current);
    } finally {
      setBusy(false);
    }
  }

  async function confirmFixtureWrite() {
    if (!window.blocktalkDesktop || !active || active.id !== fixtureProposal) return;
    setFixtureProposal(null);
    try {
      const folder = await window.blocktalkDesktop.getMinecraftFolder();
      if (!folder?.available) {
        setView("settings");
        setError("Select an available Minecraft folder, then ask to run the temporary test again. The test uses a separate temporary folder.");
        return;
      }
      const verified = await window.blocktalkDesktop.runFixtureWrite();
      setFixtureResult(verified ? "Sodium downloaded, verified, and installed in the temporary fixture. The fixture was removed." : "Mod install test canceled.");
    } catch {
      setError("The temporary mod install test did not complete.");
    }
  }

  async function changeLocalMod(name: string) {
    if (!window.blocktalkDesktop || busy || !inventoryResult) return;
    const conversationId = inventoryResult.conversationId;
    const action = name.toLowerCase().endsWith(".jar.disabled") ? "enable" : "disable";
    setBusy(true);
    setError("");
    let changed = false;
    try {
      const result = await window.blocktalkDesktop.changeMod(action, name);
      if (result.status === "cancelled") return;
      changed = true;
      const refreshed = await localModInventoryReply(window.blocktalkDesktop);
      setInventoryResult({ conversationId, prompt: inventoryResult.prompt, ...refreshed });
      setSavedNotice(`Mod ${action === "enable" ? "enabled" : "disabled"} locally.`);
    } catch (cause) {
      if (changed) {
        setInventoryResult(null);
        setError("The mod was changed, but the list could not be refreshed. Ask to list your mods again.");
      } else {
        setError(cause instanceof Error ? cause.message : "The local mod action failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  }

  async function searchMods(event?: FormEvent, query = modQuery) {
    event?.preventDefault();
    if (!window.blocktalkDesktop && !requireBackend()) return;
    setBusy(true);
    setError("");
    try {
      if (window.blocktalkDesktop) {
        setMods(await window.blocktalkDesktop.searchMods(query, modLoader, modGameVersion));
      } else {
        const params = new URLSearchParams({ query, loader: modLoader, gameVersion: modGameVersion });
        const data = await request<{ projects: ModProject[] }>(`/api/mods?${params}`, role);
        setMods(data.projects);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Mod search is unavailable.");
    } finally {
      setBusy(false);
    }
  }

  async function installMod(project: ModProject) {
    if (!window.blocktalkDesktop || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.blocktalkDesktop.installMod(project.projectId, modLoader, modGameVersion);
      if (result.status === "installed") setSavedNotice(`Installed ${result.name} locally. Restart Minecraft after reviewing the mod.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The mod could not be installed.");
    } finally {
      setBusy(false);
    }
  }

  async function savePreferences(event: FormEvent) {
    event.preventDefault();
    if (!requireBackend()) return;
    setError("");
    setSavedNotice("");
    try {
      const result = await request<{ profile: SessionData["profile"] }>("/api/profile", role, {
        method: "PUT",
        body: JSON.stringify({ nickname: nicknameDraft, theme: themeDraft }),
      });
      setSession((current) => current ? { ...current, profile: result.profile } : current);
      setSavedNotice("Settings saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save your nickname.");
    }
  }

  async function clearHistory() {
    if (busy || deleting) return;
    if (!requireBackend()) return;
    if (!window.confirm("Delete all your saved chats? This cannot be undone.")) return;
    setDeleting(true);
    try {
      await request("/api/conversations", role, { method: "DELETE" });
      setActive(null);
      setInventoryResult(null);
      setLocalDiagnosticResult(null);
      setFixtureProposal(null);
      setFixtureResult("");
      setSession((current) => current ? { ...current, conversations: [] } : current);
      setSavedNotice("Your chat history was cleared.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clear history.");
    } finally {
      setDeleting(false);
    }
  }

  async function deleteConversation(id: string, title: string) {
    if (busy || deleting || !requireBackend()) return;
    if (!window.confirm(`Delete "${title}"? This cannot be undone.`)) return;
    setDeleting(true);
    setError("");
    try {
      await request(`/api/conversations/${encodeURIComponent(id)}`, role, { method: "DELETE" });
      setSession((current) => current ? {
        ...current, conversations: current.conversations.filter((item) => item.id !== id),
      } : current);
      setActive((current) => current?.id === id ? null : current);
      setFixtureProposal((current) => current === id ? null : current);
      if (active?.id === id) {
        setFixtureResult("");
        setInventoryResult(null);
        setLocalDiagnosticResult(null);
      }
      setSavedNotice("Chat deleted.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete that chat.");
    } finally {
      setDeleting(false);
    }
  }

  const checkCompanion = useCallback(async () => {
    setCompanionStatus("Checking…");
    if (window.blocktalkDesktop) {
      try {
        const status = await window.blocktalkDesktop.getCompanionStatus();
        setCompanionStatus(status.connected && status.read_only ? "Connected · read-only" : "Not connected");
      } catch (cause) {
        setCompanionStatus("Not connected");
        setError(cause instanceof Error ? cause.message : "The companion could not be checked.");
      }
      return;
    }
    const requestId = crypto.randomUUID();
    const result = await new Promise<{ connected?: boolean; read_only?: boolean }>((resolve) => {
      const timeout = window.setTimeout(() => {
        window.removeEventListener("message", receive);
        resolve({ connected: false });
      }, 3000);
      function receive(event: MessageEvent) {
        if (event.source !== window || event.origin !== window.location.origin
          || event.data?.channel !== "blocktalk-companion" || event.data?.requestId !== requestId) return;
        window.clearTimeout(timeout);
        window.removeEventListener("message", receive);
        resolve(event.data.result ?? { connected: false });
      }
      window.addEventListener("message", receive);
      window.postMessage({ channel: "blocktalk-companion", requestId, action: "status" }, window.location.origin);
    });
    setCompanionStatus(result.connected && result.read_only ? "Connected · read-only" : "Not connected");
  }, []);

  useEffect(() => {
    if (window.blocktalkDesktop && view === "settings") void checkCompanion();
  }, [checkCompanion, view]);

  useEffect(() => {
    if (!window.blocktalkDesktop || view !== "settings") return;
    let active = true;
    const readId = ++folderReadId.current;
    setFolderLoading(true);
    void window.blocktalkDesktop.getMinecraftFolder().then((folder) => {
      if (active && readId === folderReadId.current) {
        setMinecraftFolder(folder);
        setFolderReadError(false);
      }
    }).catch(() => {
      if (active && readId === folderReadId.current) {
        setFolderReadError(true);
        setError("Could not read the saved Minecraft folder.");
      }
    }).finally(() => {
      if (active) setFolderLoading(false);
    });
    return () => { active = false; };
  }, [view]);

  useEffect(() => {
    if (!window.blocktalkDesktop || view !== "settings") return;
    let active = true;
    const readId = ++modScopeReadId.current;
    setModActionScope("unknown");
    void window.blocktalkDesktop.modActionScope().then((scope) => {
      if (active && readId === modScopeReadId.current) setModActionScope(scope);
    }).catch(() => {
      if (active && readId === modScopeReadId.current) setError("Could not read mod action approval settings.");
    });
    return () => { active = false; };
  }, [view, minecraftFolder]);

  useEffect(() => {
    if (!window.blocktalkDesktop || view !== "settings") return;
    let active = true;
    setCommandScope("unknown");
    setDisclosureScope("unknown");
    void Promise.all([
      window.blocktalkDesktop.localCommandScope("command"),
      window.blocktalkDesktop.localCommandScope("disclosure"),
    ]).then(([command, disclosure]) => {
      if (active) {
        setCommandScope(command);
        setDisclosureScope(disclosure);
      }
    }).catch(() => {
      if (active) setError("Could not read local command approval settings.");
    });
    return () => { active = false; };
  }, [view, minecraftFolder]);

  async function revokeLocalApproval(kind: "command" | "disclosure") {
    if (!window.blocktalkDesktop) return;
    try {
      await window.blocktalkDesktop.revokeLocalCommandScope(kind);
      if (kind === "command") setCommandScope("ask");
      else setDisclosureScope("ask");
      setSavedNotice(kind === "command" ? "Local command approval revoked." : "Output sharing approval revoked.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke local approval.");
    }
  }

  useEffect(() => {
    if (!window.blocktalkDesktop || view !== "settings") return;
    let active = true;
    const readId = ++installScopeReadId.current;
    setModInstallScope("unknown");
    void window.blocktalkDesktop.modInstallScope().then((scope) => {
      if (active && readId === installScopeReadId.current) setModInstallScope(scope);
    }).catch(() => {
      if (active && readId === installScopeReadId.current) setError("Could not read mod installation approval settings.");
    });
    return () => { active = false; };
  }, [view, minecraftFolder]);

  async function revokeModActions() {
    if (!window.blocktalkDesktop) return;
    modScopeReadId.current++;
    setModActionScope("unknown");
    try {
      await window.blocktalkDesktop.revokeModActions();
      setModActionScope("ask");
      setSavedNotice("Mod action approval revoked.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke mod action approval.");
    }
  }

  async function revokeModInstall() {
    if (!window.blocktalkDesktop) return;
    installScopeReadId.current++;
    setModInstallScope("unknown");
    try {
      await window.blocktalkDesktop.revokeModInstall();
      setModInstallScope("ask");
      setSavedNotice("Mod installation approval revoked.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke mod installation approval.");
    }
  }

  async function chooseMinecraftFolder() {
    if (!window.blocktalkDesktop || folderLoading || choosingFolder) return;
    setChoosingFolder(true);
    setError("");
    try {
      const selected = await window.blocktalkDesktop.chooseMinecraftFolder();
      folderReadId.current++;
      setMinecraftFolder(selected);
      setFolderReadError(false);
    } catch {
      setError("Could not select or save the Minecraft folder.");
    } finally {
      setChoosingFolder(false);
    }
  }

  function signIn() {
    setError("");
    void beginSignIn().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Sign-in could not be started.");
    });
  }

  function signOutFromApp() {
    setError("");
    void signOut().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Sign-out could not be completed.");
    });
  }

  if (!authReady) {
    return <main className="loading-screen"><div className="brand-mark">✦</div><p>{error || "Preparing secure sign-in…"}</p></main>;
  }

  if (authMode === "azure" && !authSignedIn) {
    return <main className="loading-screen">
      <div className="brand-mark">✦</div>
      <h1>Sign in to Blocktalk</h1>
      <p>Use your family account to continue. Your chats stay private to your account.</p>
      {error && <p role="alert">{error}</p>}
      <button className="small-primary" onClick={signIn}>Sign in with Microsoft</button>
    </main>;
  }

  if (!displaySession) {
    return <main className="loading-screen"><div className="brand-mark">✦</div><p>{error || "Waking up the block world…"}</p></main>;
  }

  return (
    <div className="app-shell" data-theme={displaySession.profile.theme}>
      {sidebarOpen && <button className="scrim" onClick={() => setSidebarOpen(false)} aria-label="Close navigation" />}
      <aside className={`sidebar${sidebarOpen ? " sidebar-open" : ""}`}>
        <div className="sidebar-top">
          <a className="brand" href="/" onClick={(event) => event.preventDefault()}>
            <div className="brand-mark">✦</div>
            <span>blocktalk<span className="brand-dot">.</span></span>
          </a>
          <button className="icon-button mobile-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu">×</button>
        </div>
        <button className="new-chat-button" onClick={() => void newConversation()} disabled={busy || deleting}>
          <span className="button-icon">{icons.plus}</span> New chat <span className="shortcut">⌘ K</span>
        </button>
        <nav className="primary-nav" aria-label="Main navigation">
          <button className={`nav-item${view === "chat" ? " nav-active" : ""}`} onClick={() => setView("chat")}>
            {icons.chat}<span>Chat</span>
          </button>
          <button className={`nav-item${view === "mods" ? " nav-active" : ""}`} onClick={() => { setView("mods"); setSidebarOpen(false); }}>
            {icons.blocks}<span>Mod explorer</span><span className="nav-badge">BETA</span>
          </button>
          <button className={`nav-item${view === "settings" ? " nav-active" : ""}`} onClick={() => { setView("settings"); setSidebarOpen(false); }}>
            {icons.settings}<span>Settings</span>
          </button>
        </nav>

        <div className="history-heading"><span>YOUR ADVENTURES</span><button aria-label="New chat" onClick={() => void newConversation()} disabled={busy || deleting}>{icons.plus}</button></div>
        <div className="conversation-list">
          {displaySession.conversations.length === 0 && <p className="empty-history">Your chats will show up here.</p>}
          {displaySession.conversations.map((item) => (
            <div key={item.id} className={`conversation-row${active?.id === item.id && view === "chat" ? " conversation-active" : ""}`}>
              <button className="conversation-link" onClick={() => void openConversation(item.id)} disabled={busy || deleting}>
                <span className="history-dot" /> <span className="conversation-title">{item.title}</span>
              </button>
              <button className="conversation-delete" aria-label={`Delete ${item.title}`} title={`Delete ${item.title}`} onClick={() => void deleteConversation(item.id, item.title)} disabled={busy || deleting}>{icons.trash}</button>
            </div>
          ))}
        </div>

        <div className="sidebar-bottom">
          <div className="profile-card">
            <Avatar role="child" small />
            <div className="profile-copy"><strong>{greetingName}</strong><span>Minecraft explorer</span></div>
            <button className="profile-menu" title="Clear chat history" aria-label="Clear chat history" onClick={() => void clearHistory()} disabled={busy || deleting}>{icons.trash}</button>
          </div>
          {displaySession.mode === "azure" && authMode !== "device" && <button className="sign-out-button" onClick={signOutFromApp}>Sign out</button>}
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Open navigation">{icons.menu}</button>
          <div className="breadcrumb">
            <span>{view === "mods" ? "Mod explorer" : view === "settings" ? "Settings" : "Your space"}</span>
            {view === "chat" && <><span className="crumb-slash">/</span><span className="crumb-current">{conversationLabel}</span></>}
          </div>
          <div className="topbar-right">
            <span className="offline-pill"><span /> {session ? "Backend connected" : "Backend not connected"}</span>
            <Avatar role="child" small />
          </div>
        </header>

        {error && <div className="toast toast-error" role="alert"><span>{error}</span><button onClick={() => setError("")}>×</button></div>}
        {savedNotice && <div className="toast toast-success" role="status"><span>{savedNotice}</span><button onClick={() => setSavedNotice("")}>×</button></div>}

        {view === "chat" && (
          <section className="chat-view">
            <div className={`messages${active?.messages.length ? " messages-with-history" : ""}`} ref={scrollRef}
              onScroll={({ currentTarget: pane }) => {
                followLatest.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48;
              }}>
              {!active?.messages.length && !(inventoryResult && inventoryResult.conversationId === (active?.id ?? null)) && !(chatModInstall && chatModInstall.conversationId === (active?.id ?? null)) ? (
                <div className="welcome">
                  <div className="welcome-glow" />
                  <div className="welcome-emblem"><span className="emblem-cube">✦</span><i /><i /><i /></div>
                  <p className="eyebrow"><span className="eyebrow-dot" /> YOUR MINECRAFT SIDEKICK</p>
                  <h1>Hey, {greetingName}<span className="heading-comma">.</span><br />What are we <em>building</em> today?</h1>
                  <p className="welcome-subtitle">A little help for your biggest block-world ideas.</p>
                  <div className="starter-grid">
                    {friendlyStarters.map((starter, index) => (
                      <button key={starter} className="starter-card" onClick={() => void sendMessage(starter)} disabled={busy}>
                        <span className={`starter-icon starter-icon-${index}`}>{index === 0 ? "▦" : index === 1 ? "✧" : "◈"}</span><span>{starter}</span>{icons.arrow}
                      </button>
                    ))}
                  </div>
                  <div className="privacy-nudge"><span>✦</span> Keep private things private — no real name, address, school, or passwords.</div>
                </div>
              ) : (
                <div className="message-stack">
                  <div className="messages-heading"><span className="tiny-spark">✦</span><span>YOUR ADVENTURE</span><span className="heading-line" /></div>
                  {active?.messages.map((message) => (
                    <article key={message.id} className={`message-row message-${message.role}`}>
                      <Avatar role={message.role === "assistant" ? "assistant" : "child"} small />
                      <div className="message-body">
                        <div className="message-meta"><strong>{message.role === "assistant" ? "Blocktalk" : greetingName}</strong><time>{new Date(message.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div>
                        <MessageContent message={message} busy={busy} />
                        {message.role === "assistant" && message.kind === "clarification" && message.choices && (
                          <div className="clarification-choices">
                            {message.choices.map((choice) => <button key={choice} onClick={() => void sendMessage(choice)} disabled={busy}>{choice}<span>→</span></button>)}
                          </div>
                        )}
                        {localDiagnosticResult && localDiagnosticResult.conversationId === (active?.id ?? null) && <p role="status">{localDiagnosticResult.message}</p>}
                      </div>
                    </article>
                  ))}
                  {inventoryResult && inventoryResult.conversationId === (active?.id ?? null) && <>
                    <article className="message-row message-user"><Avatar role="child" small /><div className="message-body"><div className="message-meta"><strong>{greetingName}</strong></div><p>{inventoryResult.prompt}</p></div></article>
                    <article className="message-row message-assistant"><Avatar small /><div className="message-body"><div className="message-meta"><strong>Blocktalk · local only</strong></div><p role="status">{inventoryResult.message}</p>{inventoryResult.names.length > 0 && <ul>{inventoryResult.names.map((name, index) => <li key={`${index}-${name}`}>{name} {window.blocktalkDesktop && /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,180}\.jar(?:\.disabled)?$/i.test(name) && <button className="small-primary" disabled={busy} onClick={() => void changeLocalMod(name)}>{name.toLowerCase().endsWith(".jar.disabled") ? "Enable" : "Disable"}</button>}</li>)}</ul>}</div></article>
                  </>}
                  {chatModInstall && chatModInstall.conversationId === (active?.id ?? null) && <>
                    <article className="message-row message-user"><Avatar role="child" small /><div className="message-body"><div className="message-meta"><strong>{greetingName}</strong></div><p>{chatModInstall.prompt}</p></div></article>
                    <article className="message-row message-assistant"><Avatar small /><div className="message-body"><div className="message-meta"><strong>Blocktalk · local action</strong></div><p role="status">{chatModInstall.message}</p>
                      {chatModInstall.request && window.blocktalkDesktop && chatModInstall.projects === null && <>
                        <p>Searching sends “{chatModInstall.request.query}”, {chatModInstall.request.loader}, and Minecraft {chatModInstall.request.gameVersion} to Modrinth. Do not send private information.</p>
                        <button className="small-primary" disabled={busy} onClick={() => void searchChatMod()}>Search Modrinth</button>
                      </>}
                      {localCommands.filter((entry) => entry.conversationId === active?.id).map((entry) => (
                        <article key={entry.id} className="message-row message-assistant">
                          <Avatar small /><div className="message-body">
                            <div className="message-meta"><strong>Blocktalk · local command</strong></div>
                            {entry.command && <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{entry.command}</pre>}
                            <p role="status">{entry.message}</p>
                          </div>
                        </article>
                      ))}
                      {chatModInstall.projects && chatModInstall.projects.length > 0 && <ul>{chatModInstall.projects.map((project) => <li key={project.projectId}><strong>{project.title}</strong> — {project.description} <button className="small-primary" disabled={busy} onClick={() => void installChatMod(project)}>Install {project.title}</button></li>)}</ul>}
                    </div></article>
                  </>}
                  {fixtureProposal === active?.id && active && window.blocktalkDesktop && (
                    <div className="clarification-choices">
                      <button onClick={() => void confirmFixtureWrite()} disabled={busy}>Review temporary mod install test</button>
                    </div>
                  )}
                  {fixtureResult && <p role="status">{fixtureResult}</p>}
                </div>
              )}
            </div>
            <div className="composer-wrap">
              <div className="composer">
                <textarea ref={textareaRef} value={draft} onChange={(event) => setDraft(event.target.value.slice(0, 600))} onKeyDown={onComposerKeyDown} placeholder="Ask me anything about Minecraft…" rows={1} maxLength={600} disabled={!canChat} />
                <div className="composer-actions">
                  <span className="composer-hint">Minecraft questions, ideas, and builds <span>·</span> {draft.length}/600</span>
                  <button className="send-button" onClick={() => void sendMessage()} disabled={!draft.trim() || busy} aria-label="Send message">{icons.arrow}</button>
                </div>
              </div>
              <p className="composer-disclaimer"><span>✦</span> Blocktalk can make mistakes. Ask a grown-up before changing your game or downloading anything.</p>
            </div>
          </section>
        )}

        {view === "mods" && (
          <section className="tool-view">
            <div className="tool-heading">
              <p className="eyebrow"><span className="eyebrow-dot" /> THE BLOCK LIBRARY</p>
              <h1>Find your next <em>favorite</em> mod.</h1>
              <p>Explore mods that match your Minecraft version. On Linux desktop you can install a compatible Modrinth mod into your selected instance.</p>
            </div>
            <form className="mod-search" onSubmit={(event) => void searchMods(event)}>
              <span className="search-icon">⌕</span>
              <input value={modQuery} onChange={(event) => setModQuery(event.target.value.slice(0, 80))} placeholder="Search worlds, creatures, building…" aria-label="Search mods" />
              <select aria-label="Minecraft version" value={modGameVersion} onChange={(event) => setModGameVersion(event.target.value)}>
                <option>1.21.1</option><option>1.21</option><option>1.20.1</option>
              </select>
              <select aria-label="Mod loader" value={modLoader} onChange={(event) => setModLoader(event.target.value)}>
                <option value="fabric">Fabric</option><option value="forge">Forge</option><option value="neoforge">NeoForge</option>
              </select>
              <button type="submit" className="search-button" disabled={busy}>{busy ? "Searching…" : "Search"}</button>
            </form>
            <div className="curation-note"><span>✦</span><div><strong>Browse safely</strong><p>Desktop searches send your search text, selected loader, and version directly to Modrinth. Do not enter private information. Installation also checks the selected mod ID. Mods execute code when Minecraft loads them; checksums do not prove safety. Review the mod before installing.</p></div></div>
            {mods.length > 0 && <div className="mod-results">
              <div className="results-header"><span>{mods.length} MODS TO EXPLORE</span><span>For Minecraft {modGameVersion} · {modLoader}</span></div>
              {mods.map((mod) => (
                <article className="mod-card" key={mod.projectId}>
                  <div className="mod-cube">{mod.title.slice(0, 1).toUpperCase()}</div>
                  <div className="mod-copy"><div className="mod-title-row"><h3>{mod.title}</h3><span className="mod-type">MOD</span></div><p>{mod.description}</p><div className="mod-meta"><span>⬇ {mod.downloads.toLocaleString()}</span><span>Versions: {mod.gameVersions.slice(0, 2).join(", ")}</span></div></div>
                  <button className="request-button" disabled={!window.blocktalkDesktop || busy || !/^[A-Za-z0-9]{8}$/.test(mod.projectId)} onClick={() => void installMod(mod)} title="Install a verified Modrinth download in the selected Minecraft folder">Install</button>
                </article>
              ))}
            </div>}
            {!mods.length && <div className="mod-empty"><div className="empty-crystal">✧</div><h2>Ready to explore?</h2><p>Try “animals”, “building”, or “map” to see what’s out there.</p><button className="outline-button" onClick={() => { setModQuery("animals"); void searchMods(undefined, "animals"); }}>Show me some mods <span>→</span></button></div>}
          </section>
        )}

        {view === "settings" && (
          <section className="tool-view">
            <div className="tool-heading">
              <p className="eyebrow"><span className="eyebrow-dot" /> YOUR SPACE</p>
              <h1>Make it <em>yours.</em></h1>
              <p>Choose what Blocktalk calls you and how it looks.</p>
            </div>
            <div className="parent-grid">
              {authMode === "device" && <section className="settings-card wide-card">
                <div className="card-kicker"><span className="card-icon">◈</span> BACKEND CONNECTION</div>
                <h2>Blocktalk access key</h2>
                <p>{session ? "Connected to the backend. Your access key is saved securely on this device." : "Enter your backend access key to connect. Blocktalk will not use synthetic replies. The key is encrypted on this device and is never sent in chat."}</p>
                {!session && <form className="preferences-form" onSubmit={(event) => void saveBackendKey(event)}>
                  <label htmlFor="backend-key">Backend access key</label>
                  <input id="backend-key" type="password" value={backendKey} onChange={(event) => setBackendKey(event.target.value)} placeholder="Paste access key" autoComplete="off" spellCheck={false} maxLength={48} required />
                  <button className="small-primary" type="submit" disabled={savingKey || !backendKey}>{savingKey ? "Connecting…" : "Save key and connect"}</button>
                </form>}
              </section>}
              <section className="settings-card wide-card">
                <div className="card-kicker"><span className="card-icon">▦</span> MINECRAFT FOLDER</div>
                <h2>Minecraft location</h2>
                <p>Choose your Java Minecraft instance folder. Each online chat turn sends the saved folder path and nickname to the backend and AI model, so Blocktalk can answer questions about your settings. Desktop chat uses this device's saved folder; browser chat uses the family's folder saved on the backend, if configured. Paths may contain your device username. Listing mods still displays filenames only locally. Selecting a folder does not install mods, approve commands, or share command output.</p>
                {window.blocktalkDesktop ? <>
                  <p role="status">{folderReadError ? "Saved folder could not be read. Choose a folder to replace it." : minecraftFolder
                    ? `${minecraftFolder.path}${minecraftFolder.available ? "" : " (folder not available)"}`
                    : "No folder selected."}</p>
                  <button className="small-primary" type="button" disabled={folderLoading || choosingFolder} onClick={() => void chooseMinecraftFolder()}>
                    {folderLoading || choosingFolder ? "Checking…" : minecraftFolder || folderReadError ? "Change folder" : "Choose folder"}
                  </button>
                </> : <p>Folder selection is available in the Blocktalk desktop app.</p>}
              </section>
              {window.blocktalkDesktop && <section className="settings-card">
                <div className="card-kicker"><span className="card-icon">◈</span> MOD ACTION APPROVAL</div>
                <p>Enable or disable existing mods only. Close Minecraft first. Approval never permits other commands or sharing local data.</p>
                <p role="status">{modActionScope === "app" ? "Always allowed for the selected folder until revoked." : modActionScope === "session" ? "Allowed for the selected folder until Blocktalk closes." : modActionScope === "ask" ? "Ask before each mod action." : "Approval status unavailable or loading."}</p>
                <button className="small-primary" type="button" disabled={busy} onClick={() => void revokeModActions()}>Revoke mod action approval</button>
              </section>}
              {window.blocktalkDesktop && <section className="settings-card">
                <div className="card-kicker"><span className="card-icon">◈</span> MOD INSTALLATION APPROVAL</div>
                <p>Modrinth downloads only, separately authorized from enable/disable. Installed mods can execute code when Minecraft starts.</p>
                <p role="status">{modInstallScope === "app" ? "Always allowed for the selected folder until revoked." : modInstallScope === "session" ? "Allowed for the selected folder until Blocktalk closes." : modInstallScope === "ask" ? "Ask before each installation." : "Approval status unavailable or loading."}</p>
                <button className="small-primary" type="button" disabled={busy} onClick={() => void revokeModInstall()}>Revoke installation approval</button>
              </section>}
              {window.blocktalkDesktop && <section className="settings-card wide-card">
                <div className="card-kicker"><span className="card-icon">◈</span> LOCAL COMMANDS</div>
                <p>Commands start in the selected Minecraft folder, but are not confined there. They can access other files, change your laptop, and use the network with your user permissions. Commands can transmit data independently of output-sharing approval, and background processes may keep running after commands finish or approval is revoked.</p>
                <p role="status">Commands: {commandScope === "app" ? "Always allowed until revoked." : commandScope === "session" ? "Allowed until Blocktalk closes." : commandScope === "ask" ? "Ask each time." : "Approval status unavailable or loading."}</p>
                <button className="small-primary" type="button" disabled={busy} onClick={() => void revokeLocalApproval("command")}>Revoke command approval</button>
                <p role="status">Sending command output to the backend and model: {disclosureScope === "app" ? "Always allowed until revoked." : disclosureScope === "session" ? "Allowed until Blocktalk closes." : disclosureScope === "ask" ? "Ask each time." : "Approval status unavailable or loading."}</p>
                <button className="small-primary" type="button" disabled={busy} onClick={() => void revokeLocalApproval("disclosure")}>Revoke output sharing approval</button>
              </section>}
              <section className="settings-card">
                <div className="card-kicker"><span className="card-icon">◈</span> COMPANION</div>
                <p role="status">{companionStatus}</p>
                <p>The companion currently supports status checks only. It cannot find or install mods yet.</p>
                <button className="small-primary" onClick={() => void checkCompanion()}>Check companion</button>
              </section>
              <section className="settings-card wide-card">
                <div className="card-kicker"><span className="card-icon">◈</span> YOUR PREFERENCES</div>
                <form className="preferences-form" onSubmit={(event) => void savePreferences(event)}>
                  <label htmlFor="nickname">What should Blocktalk call you?</label>
                  <p>Pick a nickname, not your full name or other personal details. Your saved nickname is included with online chat turns sent to the backend and AI model.</p>
                  <input id="nickname" value={nicknameDraft} onChange={(event) => setNicknameDraft(event.target.value.slice(0, 20))} maxLength={20} required />
                  <label htmlFor="theme">Theme</label>
                  <select id="theme" value={themeDraft} onChange={(event) => setThemeDraft(event.target.value === "light" ? "light" : "dark")}>
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                  <button className="small-primary" type="submit">Save settings</button>
                </form>
              </section>
            </div>
          </section>
        )}

        <footer className="app-footer"><span>Made for curious builders</span><span>✦</span><span>Ask a grown-up before downloads</span></footer>
      </main>
    </div>
  );
}

export default App;
