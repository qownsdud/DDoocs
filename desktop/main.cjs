if (process.platform === "linux") {
  // Use the desktop portal (GTK4/GNOME) so Korean filenames/glyphs don't clip in GTK3 dialogs.
  process.env.GTK_USE_PORTAL = "1";
}

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

// Bind X11 WM_CLASS and Wayland app_id to ddoocs-studio.desktop so GNOME groups the dock icon properly.
app.setName("ddoocs-studio");
if (process.platform === "linux") {
  app.setDesktopName("ddoocs-studio.desktop");
  app.commandLine.appendSwitch("class", "ddoocs-studio");
}

const SUPPORTED_EXTENSIONS = ["hwpx", "hwp", "docx", "doc", "pdf", "html", "htm"];
const AUTH_TOKEN = crypto.randomBytes(24).toString("hex");

let mainWindow = null;
let backendProcess = null;
let pendingOpenFiles = [];
let allowWindowClose = false;

function extractFileArgs(argv) {
  return argv
    .slice(app.isPackaged ? 1 : 2)
    .filter((arg) => !arg.startsWith("-"))
    .filter((arg) => {
      const ext = path.extname(arg).toLowerCase().replace(/^\./, "");
      return SUPPORTED_EXTENSIONS.includes(ext) && fs.existsSync(arg);
    });
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

function waitForServer(port, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else {
          retry();
        }
      });
      req.on("error", retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error("DDoocs backend server did not start in time."));
        return;
      }
      setTimeout(ping, 150);
    };
    ping();
  });
}

function resolvePaths() {
  if (app.isPackaged) {
    const res = process.resourcesPath;
    const binName = process.platform === "win32" ? "ddoocs-backend.exe" : "ddoocs-backend";
    return {
      backendBin: path.join(res, "backend", binName),
      backendArgsPrefix: [],
      javaBridgeDir: path.join(res, "java-bridge"),
      frontendDist: path.join(res, "frontend", "dist"),
      iconPath: fs.existsSync(path.join(res, "icon.png"))
        ? path.join(res, "icon.png")
        : path.join(__dirname, "assets", "icon.png"),
    };
  }
  const root = path.resolve(__dirname, "..");
  const venvPython =
    process.platform === "win32"
      ? path.join(root, "backend", ".venv", "Scripts", "python.exe")
      : path.join(root, "backend", ".venv", "bin", "python");
  return {
    backendBin: venvPython,
    backendArgsPrefix: [path.join(root, "backend", "run_server.py")],
    javaBridgeDir: path.join(root, "java-bridge"),
    frontendDist: path.join(root, "frontend", "dist"),
    iconPath: path.join(__dirname, "assets", "icon.png"),
  };
}

function startBackend(port) {
  const paths = resolvePaths();
  const dataDir = path.join(app.getPath("documents"), "DDoocs");
  fs.mkdirSync(dataDir, { recursive: true });

  if (app.isPackaged && process.platform !== "win32") {
    try {
      fs.chmodSync(paths.backendBin, 0o755);
    } catch {
      // Ignore if read-only filesystem (e.g. AppImage squashfs already has +x).
    }
  }

  const args = [
    ...paths.backendArgsPrefix,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--data-dir",
    dataDir,
    "--java-bridge-dir",
    paths.javaBridgeDir,
    "--frontend-dist",
    paths.frontendDist,
    "--desktop-mode",
  ];

  backendProcess = spawn(paths.backendBin, args, {
    env: {
      ...process.env,
      DDOOCS_AUTH_TOKEN: AUTH_TOKEN,
      DDOOCS_DESKTOP_MODE: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  backendProcess.stderr.on("data", (chunk) => {
    process.stderr.write(`[backend] ${chunk}`);
  });
  backendProcess.on("exit", (code) => {
    if (code && code !== 0) {
      process.stderr.write(`[backend] exited with code ${code}\n`);
    }
    backendProcess = null;
  });
}

function stopBackend() {
  if (!backendProcess) return;
  try {
    backendProcess.kill("SIGTERM");
  } catch {
    // Already exited.
  }
  backendProcess = null;
}

function sendFileToWindow(filePath) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send("ddoocs:open-file", filePath);
  } else {
    pendingOpenFiles.push(filePath);
  }
}

function createWindow(port) {
  const { iconPath } = resolvePaths();
  allowWindowClose = false;
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    title: "DDoocs Studio",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#f8fafc",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--ddoocs-token=${AUTH_TOKEN}`],
    },
  });

  if (process.platform !== "darwin") {
    mainWindow.removeMenu();
    mainWindow.setMenuBarVisibility(false);
  }

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    for (const filePath of pendingOpenFiles.splice(0)) {
      sendFileToWindow(filePath);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  // The renderer decides whether unsaved documents allow closing.
  mainWindow.on("close", (event) => {
    if (allowWindowClose || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) return;
    event.preventDefault();
    mainWindow.webContents.send("ddoocs:request-close");
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow.webContents.setZoomFactor(1);
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

// Prints a standalone HTML document from a hidden window, so the editor layout never affects paging.
async function printHtml(html) {
  if (typeof html !== "string" || !html) return false;
  const tmpFile = path.join(app.getPath("temp"), `ddoocs-print-${crypto.randomUUID()}.html`);
  let win = null;
  try {
    await fs.promises.writeFile(tmpFile, html, { encoding: "utf8", mode: 0o600 });
    win = new BrowserWindow({
      show: false,
      parent: mainWindow ?? undefined,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await win.loadFile(tmpFile);

    let timer;
    await Promise.race([
      win.webContents.executeJavaScript("document.fonts ? document.fonts.ready.then(() => true) : true"),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]).finally(() => clearTimeout(timer));

    return await new Promise((resolve) => {
      win.once("closed", () => resolve(false));
      win.webContents.print(
        { silent: false, printBackground: true, preferCSSPageSize: true },
        (success, failureReason) => {
          if (!success) process.stderr.write(`[print] ${failureReason}\n`);
          resolve(success);
        },
      );
    });
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await fs.promises.unlink(tmpFile).catch(() => {});
  }
}

// Single-instance lock so double-clicking another document reuses the running app.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const files = extractFileArgs(argv);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    for (const f of files) sendFileToWindow(f);
  });

  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    sendFileToWindow(filePath);
  });

  ipcMain.handle("ddoocs:open-file-dialog", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "문서 열기",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "지원 문서 (HWP, HWPX, DOCX, DOC, PDF, HTML)", extensions: SUPPORTED_EXTENSIONS },
        { name: "한글 문서 (HWP, HWPX)", extensions: ["hwpx", "hwp"] },
        { name: "Word 문서 (DOCX, DOC)", extensions: ["docx", "doc"] },
        { name: "PDF 문서", extensions: ["pdf"] },
        { name: "HTML 문서", extensions: ["html", "htm"] },
        { name: "모든 파일", extensions: ["*"] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle("ddoocs:save-file-dialog", async (_event, defaultName, format) => {
    const ext = format === "htm" ? "html" : format || "hwpx";
    const safeTitle = String(defaultName || "제목 없는 문서").replace(/[\\/:*?"<>|]/g, "_");
    const defaultPath = path.join(
      app.getPath("documents"),
      safeTitle.toLowerCase().endsWith(`.${ext}`) ? safeTitle : `${safeTitle}.${ext}`,
    );
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "다른 이름으로 저장",
      defaultPath,
      filters: [
        { name: `${ext.toUpperCase()} 문서`, extensions: [ext] },
        { name: "지원 문서", extensions: SUPPORTED_EXTENSIONS },
      ],
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.handle("ddoocs:print-html", (_event, html) => printHtml(html));

  ipcMain.on("ddoocs:confirm-close", () => {
    allowWindowClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });

  app.whenReady().then(async () => {
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    pendingOpenFiles = extractFileArgs(process.argv);
    try {
      const port = await findFreePort();
      startBackend(port);
      await waitForServer(port);
      createWindow(port);
    } catch (err) {
      dialog.showErrorBox("DDoocs Studio 시작 실패", err.message || String(err));
      stopBackend();
      app.quit();
    }
  });

  app.on("will-quit", stopBackend);
  app.on("window-all-closed", () => {
    stopBackend();
    if (process.platform !== "darwin") app.quit();
  });
}
