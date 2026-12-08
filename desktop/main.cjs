'use strict';

const path = require('node:path');
const { app, BrowserWindow, dialog } = require('electron');

app.setName('AI助手');

async function createWindow() {
  const window = new BrowserWindow({
    title: 'AI助手',
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 600,
    backgroundColor: '#f4f6fa',
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  });
  // The UI communicates directly with the configured remote server via fetch.
  // Never navigate the privileged desktop window to a remote page.
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('page-title-updated', event => event.preventDefault());
  const index = app.isPackaged
    ? path.join(process.resourcesPath, 'web', 'index.html')
    : path.join(__dirname, '..', 'web', 'index.html');
  try {
    await window.loadFile(index);
  } catch (error) {
    dialog.showErrorBox('AI助手启动失败', `无法加载前端资源：${index}\n${error.message}`);
    window.destroy();
  }
}

app.whenReady().then(() => {
  app.on('web-contents-created', (_event, contents) => {
    contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
  });
  void createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
