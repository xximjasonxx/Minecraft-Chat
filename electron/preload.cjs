const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("blocktalkDesktop", {
  getCompanionStatus: () => ipcRenderer.invoke("companion:status"),
  runLocalDiagnostic: () => ipcRenderer.invoke("companion:local-diagnostic"),
  getMinecraftFolder: () => ipcRenderer.invoke("minecraft:folder"),
  listLocalMods: () => ipcRenderer.invoke("minecraft:list-mods"),
  changeMod: (action, name) => ipcRenderer.invoke("minecraft:mod-action", action, name),
  modActionScope: () => ipcRenderer.invoke("minecraft:mod-action-scope"),
  revokeModActions: () => ipcRenderer.invoke("minecraft:revoke-mod-actions"),
  installMod: (projectId, loader, version) => ipcRenderer.invoke("minecraft:install-mod", projectId, loader, version),
  searchMods: (query, loader, version) => ipcRenderer.invoke("minecraft:search-mods", query, loader, version),
  modInstallScope: () => ipcRenderer.invoke("minecraft:mod-install-scope"),
  revokeModInstall: () => ipcRenderer.invoke("minecraft:revoke-mod-install"),
  chooseMinecraftFolder: () => ipcRenderer.invoke("minecraft:choose-folder"),
  localCommandScope: (kind) => ipcRenderer.invoke("local-cli:scope", kind),
  revokeLocalCommandScope: (kind) => ipcRenderer.invoke("local-cli:revoke", kind),
  runLocalCommand: (conversationId) => ipcRenderer.invoke("local-cli:run", conversationId),
  shareLocalCommandResult: (conversationId, id) => ipcRenderer.invoke("local-cli:share", conversationId, id),
  runFixtureWrite: () => ipcRenderer.invoke("fixture:write"),
});

contextBridge.exposeInMainWorld("blocktalkCloud", {
  status: () => ipcRenderer.invoke("cloud:status"),
  saveKey: (secret) => ipcRenderer.invoke("cloud:save-key", secret),
  request: (path, method, body) => ipcRenderer.invoke("cloud:request", path, method, body),
});
