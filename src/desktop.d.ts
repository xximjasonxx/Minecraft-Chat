interface Window {
  blocktalkDesktop?: {
    getCompanionStatus(): Promise<{ connected: boolean; read_only: boolean; version: string }>;
    runLocalDiagnostic(): Promise<boolean>;
    getMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    chooseMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    runFixtureWrite(): Promise<boolean>;
  };
}
