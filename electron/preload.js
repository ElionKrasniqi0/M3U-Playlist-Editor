'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function sanitizeExportPayload(payload) {
  return {
    content: payload && typeof payload.content === 'string' ? payload.content : '',
    defaultFileName: payload && typeof payload.defaultFileName === 'string' ? payload.defaultFileName : 'playlist-reordered.m3u',
    encoding: payload && typeof payload.encoding === 'string' ? payload.encoding : 'utf8',
    hasBom: Boolean(payload && payload.hasBom),
    format: payload && payload.format === 'm3u8' ? 'm3u8' : 'm3u',
    saveChanges: Boolean(payload && payload.saveChanges),
    allowLan: Boolean(payload && payload.allowLan),
  };
}

contextBridge.exposeInMainWorld('m3uStudio', {
  openPlaylist() {
    return ipcRenderer.invoke('playlist:open');
  },
  importFromUrl(payload) {
    return ipcRenderer.invoke('playlist:import-url', {
      url: payload && typeof payload.url === 'string' ? payload.url : '',
    });
  },
  refreshPlaylistFromUrl() {
    return ipcRenderer.invoke('playlist:refresh-url');
  },
  cancelRefresh() {
    return ipcRenderer.invoke('playlist:refresh-cancel');
  },
  markRefreshApplied(payload) {
    return ipcRenderer.invoke('playlist:refresh-applied', {
      lastRefreshAt: payload && typeof payload.lastRefreshAt === 'string' ? payload.lastRefreshAt : '',
    });
  },
  getProviderStatus() {
    return ipcRenderer.invoke('playlist:provider-status');
  },
  saveRefreshBackup(snapshot) {
    return ipcRenderer.invoke('session:refresh-backup-save', snapshot);
  },
  loadRefreshBackup() {
    return ipcRenderer.invoke('session:refresh-backup-load');
  },
  restoreRefreshBackupProvider() {
    return ipcRenderer.invoke('session:refresh-backup-restore-provider');
  },
  getRefreshBackupStatus() {
    return ipcRenderer.invoke('session:refresh-backup-status');
  },
  exportPlaylist(payload) {
    return ipcRenderer.invoke('playlist:export', sanitizeExportPayload(payload));
  },
  setDirty(dirty) {
    return ipcRenderer.invoke('playlist:set-dirty', Boolean(dirty));
  },
  getSession() {
    return ipcRenderer.invoke('playlist:session');
  },
  getServerStatus() {
    return ipcRenderer.invoke('playlist:server-status');
  },
  startServer(payload) {
    return ipcRenderer.invoke('playlist:server-start', {
      allowLan: Boolean(payload && payload.allowLan),
    });
  },
  stopServer() {
    return ipcRenderer.invoke('playlist:server-stop');
  },
  createLocalLink(payload) {
    return ipcRenderer.invoke('playlist:create-local-link', sanitizeExportPayload(payload));
  },
  copyLocalLink() {
    return ipcRenderer.invoke('playlist:copy-local-link');
  },
  saveSession(snapshot) {
    return ipcRenderer.invoke('session:save', snapshot);
  },
  loadSession() {
    return ipcRenderer.invoke('session:load');
  },
  clearSession() {
    return ipcRenderer.invoke('session:clear');
  },
  getSessionPrefs() {
    return ipcRenderer.invoke('session:prefs-get');
  },
  setSessionPrefs(prefs) {
    return ipcRenderer.invoke('session:prefs-set', {
      autoSaveEnabled: !(prefs && prefs.autoSaveEnabled === false),
      autoVersionSnapshots: prefs && prefs.autoVersionSnapshots !== undefined
        ? prefs.autoVersionSnapshots !== false
        : undefined,
      maxVersions: prefs && prefs.maxVersions !== undefined ? Number(prefs.maxVersions) : undefined,
    });
  },
  getSavedSessionStatus() {
    return ipcRenderer.invoke('session:status');
  },
  listVersions() {
    return ipcRenderer.invoke('versions:list');
  },
  createVersion(payload) {
    return ipcRenderer.invoke('versions:create', {
      snapshot: payload && payload.snapshot,
      description: payload && typeof payload.description === 'string' ? payload.description : '',
      reason: payload && typeof payload.reason === 'string' ? payload.reason : '',
      automatic: Boolean(payload && payload.automatic),
    });
  },
  backupBeforeClear(payload) {
    return ipcRenderer.invoke('versions:backup-before-clear', {
      snapshot: (payload && payload.snapshot) || null,
    });
  },
  verifyClearBackup(payload) {
    return ipcRenderer.invoke('versions:verify-clear-backup', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
      snapshot: (payload && payload.snapshot) || null,
    });
  },
  getVersion(payload) {
    return ipcRenderer.invoke('versions:get', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
    });
  },
  renameVersion(payload) {
    return ipcRenderer.invoke('versions:rename', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
      description: payload && typeof payload.description === 'string' ? payload.description : '',
    });
  },
  deleteVersion(payload) {
    return ipcRenderer.invoke('versions:delete', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
    });
  },
  compareVersions(payload) {
    return ipcRenderer.invoke('versions:compare', {
      leftId: payload && typeof payload.leftId === 'string' ? payload.leftId : '',
      rightId: payload && typeof payload.rightId === 'string' ? payload.rightId : '',
    });
  },
  restoreVersion(payload) {
    return ipcRenderer.invoke('versions:restore', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
      snapshot: (payload && payload.snapshot) || null,
    });
  },
  exportVersion(payload) {
    return ipcRenderer.invoke('versions:export', {
      id: payload && typeof payload.id === 'string' ? payload.id : '',
    });
  },
});
