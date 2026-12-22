interface DebUpdateStatus {
  phase: "unsupported" | "checking" | "current" | "available" | "installing" | "cancelling" | "installed" | "failed" | "unknown" | "unavailable";
  message?: string;
  percentage?: number | null;
  allowCancel?: boolean;
}

interface Window {
  blocktalkDesktop?: {
    getCompanionStatus(): Promise<{ connected: boolean; read_only: boolean; version: string }>;
    runLocalDiagnostic(): Promise<boolean>;
    getMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    chooseMinecraftFolder(): Promise<{ path: string; available: boolean } | null>;
    runFixtureWrite(): Promise<boolean>;
    getDebUpdateStatus(): Promise<DebUpdateStatus>;
    installDebUpdate(): Promise<DebUpdateStatus>;
    cancelDebUpdate(): Promise<DebUpdateStatus>;
  };
}
