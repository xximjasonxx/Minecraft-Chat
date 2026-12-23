export type ModInventory =
  | { status: "ok"; names: string[]; partial: boolean }
  | { status: "unsupported" | "settings-error" | "not-configured" | "folder-unavailable" | "mods-missing" | "mods-inaccessible" };

export function isModInventoryPrompt(value: string): boolean {
  const text = value.trim().replace(/[.!?]+$/, "").replace(/\s+(?:for|in|on)\s+minecraft(?:\s+java)?$/i, "");
  const possessive = "(?:my|our|the|my (?:son|child)(?:'s|’s|s)?)";
  const subject = "(?:mods|modifications)";
  const verbs = "(?:list(?: out)?|show(?: me)?|tell me|what are|which are)";
  return new RegExp(`^(?:(?:please|can you|could you|would you)\\s+)*${verbs}\\s+(?:(?:me|all|of|the|installed|local)\\s+)*(?:${possessive}\\s+)?(?:(?:installed|local|minecraft)\\s+)*${subject}(?:\\s+(?:i|we)\\s+have(?:\\s+installed)?|\\s+(?:installed|on (?:this|my|our) (?:computer|laptop|device)))?$`, "i").test(text)
    || /^(?:(?:please|can you|could you)\s+)?(?:what|which) (?:minecraft )?(?:mods|modifications) (?:do i|do we|are) (?:have |)(?:installed|on (?:this|my|our) (?:computer|laptop|device))$/i.test(text)
    || /^(?:(?:please|can you|could you)\s+)?(?:(?:tell|show) me )?(?:what|which) (?:minecraft )?mods (?:do )?(?:i|we) have(?: installed)?$/i.test(text);
}

export async function localModInventoryReply(
  desktop: { listLocalMods(): Promise<ModInventory> } | undefined,
): Promise<{ message: string; names: string[] }> {
  if (!desktop) return { message: "Local mod inventory is available in the Blocktalk desktop app.", names: [] };
  const result = await desktop.listLocalMods();
  if (result.status === "ok") {
    return {
      message: `${result.names.length ? "Mod JAR filenames in the selected Minecraft folder (including .jar.disabled files):" : result.partial ? "No regular mod JAR filenames could be shown." : "No regular mod JAR files were found in the selected Minecraft folder."}${result.partial ? " This list is incomplete or some names were sanitized; ask a grown-up to check the folder." : ""} Only this folder's mods directory was checked; filenames do not prove which mods are active. This result stays on this device.`,
      names: result.names,
    };
  }
  const messages = {
    unsupported: "Local mod inventory currently supports Linux desktop only.",
    "settings-error": "The saved Minecraft folder settings could not be read. Ask a grown-up to check Settings.",
    "not-configured": "No Minecraft folder is selected. Ask a grown-up to choose the Minecraft instance folder in Settings.",
    "folder-unavailable": "The selected Minecraft folder is unavailable or inaccessible. Ask a grown-up to check it in Settings.",
    "mods-missing": "The selected Minecraft folder has no mods directory. Check that the selected folder is the correct Java Minecraft instance.",
    "mods-inaccessible": "The mods directory cannot be read safely. Check permissions and choose a real directory rather than a symbolic link.",
  };
  return { message: messages[result.status], names: [] };
}
