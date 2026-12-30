const { contextBridge, ipcRenderer } = require("electron");

const tokenArg = process.argv.find((arg) => arg.startsWith("--ddoocs-token="));
const authToken = tokenArg ? tokenArg.slice("--ddoocs-token=".length) : "";

contextBridge.exposeInMainWorld("ddoocsDesktop", {
  isDesktop: true,
  authToken,
  openFileDialog: () => ipcRenderer.invoke("ddoocs:open-file-dialog"),
  saveFileDialog: (defaultName, format) =>
    ipcRenderer.invoke("ddoocs:save-file-dialog", defaultName, format),
  printHtml: (html) => ipcRenderer.invoke("ddoocs:print-html", html),
  onOpenExternalFile: (callback) => {
    const listener = (_event, filePath) => callback(filePath);
    ipcRenderer.on("ddoocs:open-file", listener);
    return () => ipcRenderer.removeListener("ddoocs:open-file", listener);
  },
  onRequestClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("ddoocs:request-close", listener);
    return () => ipcRenderer.removeListener("ddoocs:request-close", listener);
  },
  confirmClose: () => ipcRenderer.send("ddoocs:confirm-close"),
});
