'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
const { registerIpcHandlers, initStorage, isDirty, stopServerOnQuit } = require('./ipc-handlers');

// --user-data-dir selects a separate profile, which QA uses to stay away from real data.
if (app.commandLine.hasSwitch('user-data-dir')) {
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  if (!path.isAbsolute(profile)) {
    console.error('--user-data-dir requires an absolute path.');
    process.exit(1);
  }
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

let mainWindow = null;
let allowClose = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0B0F19',
    title: 'M3U Studio',
    autoHideMenuBar: true,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0B0F19',
      symbolColor: '#F8FAFC',
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'].forEach((name) => {
    mainWindow.webContents.on(name, (event) => {
      event.preventDefault();
    });
  });

  mainWindow.on('close', async (event) => {
    if (allowClose) return;
    event.preventDefault();
    try {
      await mainWindow.webContents.executeJavaScript(
        'window.M3UStudio && window.M3UStudio.session && window.M3UStudio.session.flushAutoSave ? window.M3UStudio.session.flushAutoSave() : true'
      );
    } catch (_error) {
      // Closing still continues if the recovery save cannot complete.
    }
    if (!isDirty()) {
      allowClose = true;
      mainWindow.close();
      return;
    }
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Keep editing', 'Discard changes'],
      defaultId: 0,
      cancelId: 0,
      title: 'Unsaved changes',
      message: 'You have unsaved channel order changes.',
      detail: 'The original playlist has not been modified. The local recovery session will be kept. Discard the current reordering and close?',
    });
    if (result.response === 1) {
      allowClose = true;
      mainWindow.close();
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url || '';
    if (url.startsWith('file:') || url.startsWith('devtools:') || url.startsWith('data:')) {
      callback({});
      return;
    }
    callback({ cancel: true });
  });

  initStorage();
  registerIpcHandlers(ipcMain);
  createWindow();
});

app.on('before-quit', () => {
  stopServerOnQuit();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
