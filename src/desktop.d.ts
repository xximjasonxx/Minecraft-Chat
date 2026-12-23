interface Window {
  blocktalkDesktop?: {
    getCompanionStatus(): Promise<{ connected: boolean; read_only: boolean; version: string }>;
    runLocalDiagnostic(): Promise<boolean>;
    getMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    listLocalMods(): Promise<import("./mod-inventory").ModInventory>;
    changeMod(action: "enable" | "disable", name: string): Promise<{ status: "cancelled" } | { status: "changed"; name: string }>;
    modActionScope(): Promise<"ask" | "session" | "app">;
    revokeModActions(): Promise<void>;
    installMod(projectId: string, loader: string, version: string): Promise<{ status: "cancelled" } | { status: "installed"; name: string }>;
    searchMods(query: string, loader: string, version: string): Promise<import("./types").ModProject[]>;
    modInstallScope(): Promise<"ask" | "session" | "app">;
    revokeModInstall(): Promise<void>;
    chooseMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    localCommandScope(kind: "command" | "disclosure"): Promise<"ask" | "session" | "app">;
    revokeLocalCommandScope(kind: "command" | "disclosure"): Promise<void>;
    runLocalCommand(conversationId: string): Promise<
      { status: "cancelled" } | { status: "completed"; id: string; command: string }
    >;
    shareLocalCommandResult(conversationId: string, id: string): Promise<
      { status: "cancelled" } | { status: "shared"; response: { status: number; body: string; contentType: string } }
    >;
    runFixtureWrite(): Promise<boolean>;
  };
}
