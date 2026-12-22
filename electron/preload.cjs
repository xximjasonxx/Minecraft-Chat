const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("blocktalkDesktop", {
  getCompanionStatus: () => ipcRenderer.invoke("companion:status"),
  runLocalDiagnostic: () => ipcRenderer.invoke("companion:local-diagnostic"),
  getMinecraftFolder: () => ipcRenderer.invoke("minecraft:folder"),
  listLocalMods: () => ipcRenderer.invoke("minecraft:list-mods"),
  changeMod: (action, name) => ipcRenderer.invoke("minecraft:mod-action", action, name),
  modActionScope: () => ipcRenderer.invoke("minecraft:mod-action-scope"),
  revokeModActions: () => ipcRenderer.invoke("minecraft:revoke-mod-actions"),
  chooseMinecraftFolder: () => ipcRenderer.invoke("minecraft:choose-folder"),
  runFixtureWrite: () => ipcRenderer.invoke("fixture:write"),
});

contextBridge.exposeInMainWorld("blocktalkCloud", {
  status: () => ipcRenderer.invoke("cloud:status"),
  saveKey: (secret) => ipcRenderer.invoke("cloud:save-key", secret),
  request: (path, method, body) => ipcRenderer.invoke("cloud:request", path, method, body),
});
