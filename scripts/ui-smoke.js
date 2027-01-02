'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
const { registerIpcHandlers } = require('../electron/ipc-handlers');
require('./isolate-user-data').isolateUserData();

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await wait(300);

  const boot = await win.webContents.executeJavaScript(`({
    title: document.title,
    hasImport: Boolean(document.getElementById('btn-import')),
    hasImportUrl: Boolean(document.getElementById('btn-import-url')),
    hasRefreshUrl: Boolean(document.getElementById('btn-refresh-url')),
    hasVersions: Boolean(document.getElementById('btn-versions')),
    hasVersionList: Boolean(document.getElementById('version-list')),
    hasUrlField: Boolean(document.getElementById('url-import-input')),
    hasExportM3u8: Boolean(document.getElementById('btn-export-m3u8')),
    hasCreateLink: Boolean(document.getElementById('btn-create-link')),
    hasStartServer: Boolean(document.getElementById('btn-start-server')),
    hasParser: Boolean(window.M3UStudio && window.M3UStudio.parser && window.M3UStudio.refresh && window.M3UStudio.versions),
    hasBridge: Boolean(window.m3uStudio && window.m3uStudio.openPlaylist && window.m3uStudio.importFromUrl && window.m3uStudio.refreshPlaylistFromUrl && window.m3uStudio.listVersions && window.m3uStudio.createLocalLink && window.m3uStudio.saveSession),
    hasSaveStatus: Boolean(document.getElementById('save-status')),
    nodeLeak: typeof window.require !== 'undefined' || typeof window.process !== 'undefined'
  })`);

  if (boot.title !== 'M3U Studio' || !boot.hasImport || !boot.hasImportUrl || !boot.hasRefreshUrl || !boot.hasVersions || !boot.hasVersionList || !boot.hasUrlField || !boot.hasExportM3u8 || !boot.hasCreateLink || !boot.hasStartServer || !boot.hasParser || !boot.hasBridge || !boot.hasSaveStatus || boot.nodeLeak) {
    throw new Error('UI boot checks failed: ' + JSON.stringify(boot));
  }

  const loaded = await win.webContents.executeJavaScript(
    'window.M3UStudio.session.loadFromText(' + JSON.stringify(fixture) + ', { fileName: "sample-multicategory.m3u", encoding: "utf8", hasBom: false })'
  );
  if (!loaded.ok) throw new Error('Fixture load failed');

  await wait(400);
  const versions = await win.webContents.executeJavaScript('window.m3uStudio.listVersions()');
  if (!versions.ok) throw new Error('Version history could not be listed');
  const afterLoad = await win.webContents.executeJavaScript('window.M3UStudio.session.getState()');
  if (afterLoad.channelCount !== 7 || afterLoad.categoryCount !== 3) {
    throw new Error('Unexpected import stats: ' + JSON.stringify(afterLoad));
  }
  if (afterLoad.categoryNames[0] !== 'EU | ALBANIA') {
    throw new Error('Category order was not preserved');
  }

  await win.webContents.executeJavaScript('window.M3UStudio.session.selectChannelByName("Klan TV")');
  const moved = await win.webContents.executeJavaScript('window.M3UStudio.session.moveSelectedToPosition(1)');
  if (!moved.ok) throw new Error('Move to position failed');
  await wait(50);

  const afterMove = await win.webContents.executeJavaScript('window.M3UStudio.session.getState()');
  if (afterMove.visibleNames[0] !== 'Klan TV') {
    throw new Error('Channel was not moved to position 1: ' + afterMove.visibleNames.join(', '));
  }

  const exported = await win.webContents.executeJavaScript('window.M3UStudio.session.exportText()');
  if (!exported.ok) throw new Error('Export validation failed: ' + (exported.issues || []).join('; '));

  const refreshedText = fixture.replace('http://example.invalid/live/klantv', 'http://example.invalid/live/klantv-new')
    + '#EXTINF:-1 tvg-id="newchannel" group-title="EU | ALBANIA",New Channel\nhttp://example.invalid/live/newchannel\n';
  const refreshed = await win.webContents.executeJavaScript(
    'window.M3UStudio.session.applyRefreshText(' + JSON.stringify(refreshedText) + ')'
  );
  if (!refreshed.ok) throw new Error('Refresh apply failed: ' + (refreshed.error || ''));
  await win.webContents.executeJavaScript('window.M3UStudio.session.selectCategory("EU | ALBANIA")');
  const afterRefresh = await win.webContents.executeJavaScript('window.M3UStudio.session.getState()');
  if (afterRefresh.visibleNames[0] !== 'Klan TV') {
    throw new Error('Refresh did not preserve custom order: ' + afterRefresh.visibleNames.join(', '));
  }
  if (afterRefresh.visibleNames[afterRefresh.visibleNames.length - 1] !== 'New Channel') {
    throw new Error('New channel was not appended: ' + afterRefresh.visibleNames.join(', '));
  }
  const exportAfterRefresh = await win.webContents.executeJavaScript('window.M3UStudio.session.exportText()');
  if (!exportAfterRefresh.ok) {
    throw new Error('Export after refresh failed: ' + (exportAfterRefresh.issues || []).join('; '));
  }
  await win.webContents.executeJavaScript('window.M3UStudio.session.undo()');
  const afterUndo = await win.webContents.executeJavaScript('window.M3UStudio.session.getState()');
  if (afterUndo.channelCount !== 7 || afterUndo.visibleNames[0] !== 'Klan TV') {
    throw new Error('Undo after refresh failed: ' + JSON.stringify(afterUndo));
  }

  console.log('UI smoke test passed');
  console.log(JSON.stringify({
    categories: afterLoad.categoryNames,
    orderAfterMove: afterMove.visibleNames,
    exportedChannels: exported.report.exportedChannelCount,
    orderAfterRefresh: afterRefresh.visibleNames,
  }));
}

app.whenReady().then(async () => {
  try {
    registerIpcHandlers(ipcMain);
    await run();
    app.exit(0);
  } catch (error) {
    console.error(error && error.message ? error.message : error);
    app.exit(1);
  }
});
