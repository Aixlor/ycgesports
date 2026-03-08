const { contextBridge, ipcRenderer } = require("electron");

const allowStorageBridge = process.argv.some((arg) => arg === "--ycg-storage-bridge=1");

if (allowStorageBridge) {
  contextBridge.exposeInMainWorld("ycgStorage", {
    isDesktop: true,
    getItem(key) {
      if (!key) return null;
      return ipcRenderer.sendSync("ycg-storage:get-item-sync", String(key));
    },
    setItem(key, value) {
      if (!key) return false;
      return ipcRenderer.sendSync("ycg-storage:set-item-sync", {
        key: String(key),
        value: String(value)
      });
    },
    removeItem(key) {
      if (!key) return false;
      return ipcRenderer.sendSync("ycg-storage:remove-item-sync", String(key));
    }
  });
}

contextBridge.exposeInMainWorld("ycgApp", {
  retryLoadLiveSite() {
    ipcRenderer.send("ycg-app:retry-live-url");
  }
});
