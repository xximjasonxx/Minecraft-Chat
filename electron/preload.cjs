const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("blocktalkDesktop", {
  getCompanionStatus: () => ipcRenderer.invoke("companion:status"),
  runLocalDiagnostic: () => ipcRenderer.invoke("companion:local-diagnostic"),
  getMinecraftFolder: () => ipcRenderer.invoke("minecraft:folder"),
  chooseMinecraftFolder: () => ipcRenderer.invoke("minecraft:choose-folder"),
  runFixtureWrite: () => ipcRenderer.invoke("fixture:write"),
  getDebUpdateStatus: () => ipcRenderer.invoke("deb-update:status"),
  installDebUpdate: () => ipcRenderer.invoke("deb-update:install"),
  cancelDebUpdate: () => ipcRenderer.invoke("deb-update:cancel"),
});

contextBridge.exposeInMainWorld("blocktalkCloud", {
  status: () => ipcRenderer.invoke("cloud:status"),
  saveKey: (secret) => ipcRenderer.invoke("cloud:save-key", secret),
  request: (path, method, body) => ipcRenderer.invoke("cloud:request", path, method, body),
});
