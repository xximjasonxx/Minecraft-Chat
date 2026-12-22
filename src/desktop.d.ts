interface Window {
  blocktalkDesktop?: {
    getCompanionStatus(): Promise<{ connected: boolean; read_only: boolean; version: string }>;
    runLocalDiagnostic(): Promise<boolean>;
    getMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    listLocalMods(): Promise<import("./mod-inventory").ModInventory>;
    changeMod(action: "enable" | "disable", name: string): Promise<{ status: "cancelled" } | { status: "changed"; name: string }>;
    modActionScope(): Promise<"ask" | "session" | "app">;
    revokeModActions(): Promise<void>;
    chooseMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    runFixtureWrite(): Promise<boolean>;
  };
}
