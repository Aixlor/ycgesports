const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const fs = require("fs");
const path = require("path");

let autoUpdater = null;
try {
  autoUpdater = require("electron-updater").autoUpdater;
} catch (_error) {
  autoUpdater = null;
}

const STORAGE_FILENAME = "ycg-storage.json";
const WEBSITE_ENTRY = "ycg.html";
const SYNC_DIRS = new Set(["css", "js", "images"]);
const SYNC_EXTENSIONS = new Set([".html", ".css", ".js", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico"]);
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const UPDATE_FEED_URL = process.env.YCG_UPDATE_URL;
const WEB_APP_URL = (process.env.YCG_WEB_URL || "").trim();

let mainWindowRef = null;
let updateCheckTimer = null;
let updateDownloadPrompted = false;
let liveStartUrl = WEB_APP_URL;

function getStorageFilePath() {
  return path.join(app.getPath("userData"), STORAGE_FILENAME);
}

function readStorageFile() {
  const filePath = getStorageFilePath();
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function writeStorageFile(data) {
  const filePath = getStorageFilePath();
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (_error) {
    return false;
  }
}

function registerStorageIpc() {
  ipcMain.on("ycg-storage:get-item-sync", (event, key) => {
    const store = readStorageFile();
    const value = Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
    event.returnValue = typeof value === "undefined" ? null : value;
  });

  ipcMain.on("ycg-storage:set-item-sync", (event, payload) => {
    const store = readStorageFile();
    store[payload.key] = String(payload.value);
    event.returnValue = writeStorageFile(store);
  });

  ipcMain.on("ycg-storage:remove-item-sync", (event, key) => {
    const store = readStorageFile();
    if (Object.prototype.hasOwnProperty.call(store, key)) {
      delete store[key];
    }
    event.returnValue = writeStorageFile(store);
  });
}

function getStartTarget() {
  const bundledPath = path.join(__dirname, "web", WEBSITE_ENTRY);
  const projectPath = path.resolve(__dirname, "..", WEBSITE_ENTRY);
  const canUseProjectFiles = !app.isPackaged && fs.existsSync(projectPath);

  if (canUseProjectFiles) {
    return {
      kind: "file",
      value: projectPath,
      allowStorageBridge: true
    };
  }

  if (!app.isPackaged && fs.existsSync(bundledPath)) {
    return {
      kind: "file",
      value: bundledPath,
      allowStorageBridge: true
    };
  }

  if (app.isPackaged && fs.existsSync(bundledPath) && !WEB_APP_URL) {
    return {
      kind: "file",
      value: bundledPath,
      allowStorageBridge: true
    };
  }

  return {
    kind: "url",
    value: liveStartUrl,
    allowStorageBridge: false
  };
}

function shouldHotReloadFromChange(changedPath) {
  if (!changedPath) return false;
  const normalized = String(changedPath).replace(/\\/g, "/");
  const ext = path.extname(normalized).toLowerCase();
  if (SYNC_EXTENSIONS.has(ext)) return true;
  const firstSegment = normalized.split("/")[0];
  return SYNC_DIRS.has(firstSegment);
}

function enableDevFileSync(mainWindow, startPage) {
  if (app.isPackaged) return;
  const projectRoot = path.resolve(__dirname, "..");
  if (!startPage.startsWith(projectRoot)) return;

  let reloadTimer = null;
  fs.watch(projectRoot, { recursive: true }, (_eventType, filename) => {
    if (!shouldHotReloadFromChange(filename)) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
    }, 120);
  });
}

function getOfflineFallbackHtml(targetUrl) {
  const safeTarget = String(targetUrl || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return (
    "data:text/html," +
    encodeURIComponent(
      "<!doctype html>" +
        "<html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>" +
        "<title>YCG Esports - Offline</title>" +
        "<style>" +
          "body{font-family:Segoe UI,Arial,sans-serif;background:#0d1117;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;}" +
          ".card{max-width:560px;background:#161b22;border:1px solid #30363d;border-radius:12px;padding:24px;}" +
          "h2{margin:0 0 8px;font-size:24px;} p{color:#c9d1d9;line-height:1.5;} code{word-break:break-all;color:#8b949e;}" +
          "button{margin-top:16px;background:#238636;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer;}" +
        "</style></head>" +
        "<body><div class='card'><h2>You are offline</h2>" +
        "<p>The app could not reach the live website. Check your internet and try again.</p>" +
        "<p><code>" + safeTarget + "</code></p>" +
        "<button id='retryBtn'>Retry</button>" +
        "<script>document.getElementById('retryBtn').addEventListener('click',function(){if(window.ycgApp&&typeof window.ycgApp.retryLoadLiveSite==='function'){window.ycgApp.retryLoadLiveSite();}else{location.reload();}});</script>" +
        "</div></body></html>"
    )
  );
}

function createWindow() {
  const startTarget = getStartTarget();

  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 980,
    minHeight: 640,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--ycg-storage-bridge=${startTarget.allowStorageBridge ? "1" : "0"}`],
      preload: path.join(__dirname, "preload.js")
    }
  });

  const fallbackHtml = getOfflineFallbackHtml(startTarget.value);

  mainWindow.webContents.on("did-fail-load", () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.loadURL(fallbackHtml);
    }
  });

  if (startTarget.kind === "file") {
    if (!fs.existsSync(startTarget.value)) {
      mainWindow.loadURL(fallbackHtml);
      return;
    }

    mainWindow.loadFile(startTarget.value).catch(() => {
      mainWindow.loadURL(fallbackHtml);
    });
    enableDevFileSync(mainWindow, startTarget.value);
  } else {
    mainWindow.loadURL(startTarget.value).catch(() => {
      mainWindow.loadURL(fallbackHtml);
    });
  }

  mainWindowRef = mainWindow;
}

function getDialogWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  if (mainWindowRef && !mainWindowRef.isDestroyed()) return mainWindowRef;
  return null;
}

function configureAutoUpdater() {
  if (!autoUpdater) return;
  if (!app.isPackaged) return;
  if (!UPDATE_FEED_URL) {
    console.log("[updater] YCG_UPDATE_URL is not set. Update checks are disabled.");
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.setFeedURL({
    provider: "generic",
    url: UPDATE_FEED_URL
  });

  autoUpdater.on("error", (error) => {
    console.error("[updater] error:", error ? error.message : "unknown");
  });

  autoUpdater.on("update-available", async (info) => {
    if (updateDownloadPrompted) return;
    updateDownloadPrompted = true;

    const result = await dialog.showMessageBox(getDialogWindow(), {
      type: "info",
      buttons: ["Download Update", "Later"],
      defaultId: 0,
      cancelId: 1,
      title: "Update Available",
      message: `A new version (${info.version || "latest"}) is available.`,
      detail: "Download and install now?"
    });

    if (result.response === 0) {
      autoUpdater.downloadUpdate().catch((error) => {
        console.error("[updater] download failed:", error ? error.message : "unknown");
      });
    } else {
      updateDownloadPrompted = false;
    }
  });

  autoUpdater.on("update-not-available", () => {
    updateDownloadPrompted = false;
  });

  autoUpdater.on("update-downloaded", async () => {
    const result = await dialog.showMessageBox(getDialogWindow(), {
      type: "info",
      buttons: ["Restart Now", "Later"],
      defaultId: 0,
      cancelId: 1,
      title: "Update Ready",
      message: "The latest update is downloaded.",
      detail: "Restart the app now to install it."
    });

    if (result.response === 0) {
      autoUpdater.quitAndInstall();
    }
  });

  autoUpdater.checkForUpdates().catch((error) => {
    console.error("[updater] initial check failed:", error ? error.message : "unknown");
  });

  updateCheckTimer = setInterval(() => {
    autoUpdater.checkForUpdates().catch((error) => {
      console.error("[updater] scheduled check failed:", error ? error.message : "unknown");
    });
  }, UPDATE_CHECK_INTERVAL_MS);
}

function registerAppIpc() {
  ipcMain.on("ycg-app:retry-live-url", (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    const targetWindow = senderWindow && !senderWindow.isDestroyed() ? senderWindow : mainWindowRef;
    if (!targetWindow || targetWindow.isDestroyed()) return;
    if (!liveStartUrl) return;
    targetWindow.loadURL(liveStartUrl).catch(() => {
      targetWindow.loadURL(getOfflineFallbackHtml(liveStartUrl));
    });
  });
}

app.whenReady().then(() => {
  registerStorageIpc();
  registerAppIpc();
  createWindow();
  configureAutoUpdater();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (process.platform !== "darwin") {
    app.quit();
  }
});
