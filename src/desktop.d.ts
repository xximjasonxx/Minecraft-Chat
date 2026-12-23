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
    runFixtureWrite(): Promise<boolean>;
  };
}
