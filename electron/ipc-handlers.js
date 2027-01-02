'use strict';

const fs = require('fs');
const path = require('path');
const { app, dialog, BrowserWindow, clipboard, safeStorage } = require('electron');
const { decodePlaylistBuffer, encodePlaylistText } = require('./encoding');
const { createLocalPlaylistServer, generateAccessToken, isValidAccessToken } = require('./playlist-server');
const { checkExportTarget, writeFileAtomic } = require('./path-guard');
const { guardIpcMain } = require('./ipc-guard');
const { createServedPlaylistStore } = require('./served-playlist');
const { readFirewallProfiles } = require('./firewall-status');
const { importPlaylistFromUrl, displayNameFromUrl } = require('./url-import');
const { createAesCrypto, loadOrCreateDataKey, SecureStorageError } = require('./session-crypto');
const { createSessionStore } = require('./session-store');
const { createVersionStore, isValidVersionId } = require('./version-store');
const parser = require('../src/js/parser');
const exporter = require('../src/js/exporter');
const sessionCodec = require('../src/js/session');

const MAX_PLAYLIST_BYTES = 250 * 1024 * 1024;

const session = {
  originalPath: null,
  lastExportPath: null,
  dirty: false,
  providerUrl: null,
  lastRefreshAt: '',
};

let refreshAbort = null;
let downloadOptions = {};
let sourceGeneration = 0;
// Original files seen in this run stay protected even after switching sources.
const knownOriginalPaths = new Set();

const localServer = createLocalPlaylistServer();
let servedStore = null;
let sessionStore = null;
let versionStore = null;
let storageReady = null;
let storageError = null;

async function openStorage() {
  const userData = app.getPath('userData');
  const dir = path.join(userData, 'session');
  const cryptoApi = createAesCrypto(await loadOrCreateDataKey(dir, safeStorage));
  const sessions = createSessionStore({ dir, crypto: cryptoApi });
  const versions = createVersionStore({
    dir: path.join(dir, 'versions'),
    crypto: cryptoApi,
    maxVersions: sessions.readPrefs().maxVersions,
  });
  const served = createServedPlaylistStore(path.join(userData, 'served'), cryptoApi);
  let token = served.loadAccessToken();
  if (!isValidAccessToken(token)) {
    token = generateAccessToken();
    served.saveAccessToken(token);
  }
  sessions.markOpen();
  sessionStore = sessions;
  versionStore = versions;
  servedStore = served;
  localServer.setAccessToken(token);
  try {
    served.migrateLegacy();
  } catch (_error) {
    // The legacy copy stays in place if migration fails.
  }
}

function initStorage() {
  if (!storageReady) {
    storageReady = openStorage().catch((error) => {
      storageError = error instanceof SecureStorageError
        ? error
        : new SecureStorageError('Secure storage could not be opened.');
    });
  }
  return storageReady;
}

function describeError(error) {
  return error instanceof SecureStorageError ? error.message : 'The request could not be completed.';
}

function requireStore(store) {
  if (!store) throw storageError || new SecureStorageError('Secure storage is not ready.');
  return store;
}

function getSessionStore() {
  return requireStore(sessionStore);
}

function getVersionStore() {
  return requireStore(versionStore);
}

function getServedStore() {
  return requireStore(servedStore);
}

function currentSource() {
  return { originalPath: session.originalPath || null, providerUrl: session.providerUrl || null };
}

function setSource(source, lastRefreshAt) {
  session.originalPath = (source && source.originalPath) || null;
  session.providerUrl = (source && source.providerUrl) || null;
  session.lastRefreshAt = lastRefreshAt || '';
  if (session.originalPath) knownOriginalPaths.add(session.originalPath);
  sourceGeneration += 1;
  if (refreshAbort) refreshAbort.abort();
}

function getWindow(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function safeFileName(filePath) {
  return path.basename(filePath || '');
}

function isAllowedPlaylistPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.m3u' || ext === '.m3u8';
}

function validateExportPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return 'Invalid export request.';
  }
  if (typeof payload.content !== 'string') {
    return 'Export content must be text.';
  }
  if (payload.content.length > MAX_PLAYLIST_BYTES) {
    return 'The playlist is too large to export.';
  }
  if (payload.defaultFileName && typeof payload.defaultFileName !== 'string') {
    return 'Invalid default filename.';
  }
  if (payload.encoding && typeof payload.encoding !== 'string') {
    return 'Invalid encoding.';
  }
  return null;
}

const EMPTY_EXPORT_ERROR = 'The playlist has no channels, so nothing was exported. Existing files were not changed.';

// Checks the content itself, independently of the interface.
function inspectContent(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: true, empty: true };
  const parsed = parser.parsePlaylist(text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.errors[0] ? parsed.errors[0].message : 'The playlist content is invalid.' };
  }
  return { ok: true, empty: !parsed.channels.some((channel) => String(channel.url || '').trim()) };
}

function rememberServedPlaylist(text) {
  // Without secure storage the copy lives in memory only.
  if (servedStore) servedStore.saveText(text);
  localServer.setPlaylistText(text);
}

function loadLatestServedPlaylist() {
  const store = servedStore;
  if (!store) return '';
  if (store.hasPlaylist()) {
    const text = store.loadText();
    localServer.setPlaylistText(text);
    return text;
  }
  if (session.lastExportPath && fs.existsSync(session.lastExportPath)) {
    const decoded = decodePlaylistBuffer(fs.readFileSync(session.lastExportPath));
    rememberServedPlaylist(decoded.text);
    return decoded.text;
  }
  return '';
}

async function openPlaylist(event) {
  const win = getWindow(event);
  const result = await dialog.showOpenDialog(win, {
    title: 'Import M3U playlist',
    properties: ['openFile'],
    filters: [
      { name: 'Playlists', extensions: ['m3u', 'm3u8'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });

  if (result.canceled || !result.filePaths[0]) {
    return { canceled: true };
  }

  const filePath = result.filePaths[0];
  if (!isAllowedPlaylistPath(filePath)) {
    return { canceled: false, error: 'Please choose an .m3u or .m3u8 file.' };
  }

  const stat = fs.statSync(filePath);
  if (stat.size > MAX_PLAYLIST_BYTES) {
    return { canceled: false, error: 'The selected playlist is too large to open safely.' };
  }

  const buffer = fs.readFileSync(filePath);
  const decoded = decodePlaylistBuffer(buffer);
  // Reject unreadable files here so the open playlist keeps its own source.
  const parsed = parser.parsePlaylist(decoded.text);
  if (!parsed.ok) {
    return { canceled: false, error: parsed.errors[0] ? parsed.errors[0].message : 'The playlist could not be parsed.' };
  }
  setSource({ originalPath: filePath });
  session.lastExportPath = null;
  session.dirty = false;

  return {
    canceled: false,
    fileName: safeFileName(filePath),
    byteLength: buffer.length,
    text: decoded.text,
    encoding: decoded.encoding,
    hasBom: decoded.hasBom,
    source: 'file',
  };
}

async function importFromUrl(_event, payload) {
  const url = payload && typeof payload.url === 'string' ? payload.url : '';
  const result = await importPlaylistFromUrl(url, downloadOptions);
  if (!result.ok) {
    return { canceled: false, ok: false, error: result.error || 'The playlist URL could not be imported.' };
  }
  setSource({ providerUrl: url.trim() });
  session.lastExportPath = null;
  session.dirty = false;
  return Object.assign({}, result, { fileName: displayNameFromUrl(session.providerUrl), hasProviderUrl: true });
}

function providerStatus() {
  let displayHost = '';
  if (session.providerUrl) {
    try {
      displayHost = new URL(session.providerUrl).hostname;
    } catch (_error) {
      displayHost = '';
    }
  }
  return {
    ok: true,
    hasProviderUrl: Boolean(session.providerUrl),
    displayHost,
    lastRefreshAt: session.lastRefreshAt || '',
  };
}

function cancelRefresh() {
  if (refreshAbort) refreshAbort.abort();
  return { ok: true };
}

async function refreshPlaylistFromUrl() {
  if (!session.providerUrl) {
    return { ok: false, error: 'This playlist has no stored provider URL. Import from URL first.' };
  }
  if (refreshAbort) refreshAbort.abort();
  const controller = new AbortController();
  const generation = sourceGeneration;
  refreshAbort = controller;
  try {
    const result = await importPlaylistFromUrl(
      session.providerUrl,
      Object.assign({}, downloadOptions, { signal: controller.signal })
    );
    if (generation !== sourceGeneration) {
      return { ok: false, error: 'The playlist source changed during the refresh.' };
    }
    if (!result.ok) {
      return { ok: false, error: result.error || 'The playlist could not be refreshed.' };
    }
    return Object.assign({}, result, {
      fileName: displayNameFromUrl(session.providerUrl),
      hasProviderUrl: true,
      displayHost: providerStatus().displayHost,
    });
  } finally {
    if (refreshAbort === controller) refreshAbort = null;
  }
}

function markRefreshApplied(_event, payload) {
  session.lastRefreshAt = payload && typeof payload.lastRefreshAt === 'string'
    ? payload.lastRefreshAt
    : new Date().toISOString();
  session.dirty = true;
  return { ok: true, lastRefreshAt: session.lastRefreshAt };
}

async function exportPlaylist(event, payload) {
  const validationError = validateExportPayload(payload);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  // There is deliberately no override for empty exports.
  const content = inspectContent(payload.content);
  if (!content.ok) return { ok: false, error: content.error };
  if (content.empty) return { ok: false, error: EMPTY_EXPORT_ERROR };

  const win = getWindow(event);
  const defaultName = payload.defaultFileName || 'playlist-reordered.m3u';
  let targetPath = null;

  if (payload.saveChanges && session.lastExportPath) {
    targetPath = session.lastExportPath;
  } else {
    const result = await dialog.showSaveDialog(win, {
      title: payload.format === 'm3u8' ? 'Export M3U8 playlist' : 'Export M3U playlist',
      defaultPath: defaultName,
      filters: payload.format === 'm3u8'
        ? [{ name: 'M3U8 playlist', extensions: ['m3u8'] }]
        : [{ name: 'M3U playlist', extensions: ['m3u'] }, { name: 'M3U8 playlist', extensions: ['m3u8'] }],
    });
    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }
    targetPath = result.filePath;
  }

  const blocked = checkExportTarget(targetPath, {
    protectedPaths: Array.from(knownOriginalPaths),
    protectedDir: app.getPath('userData'),
  });
  if (blocked) return { ok: false, error: blocked };

  const encoding = payload.encoding || 'utf8';
  const buffer = encodePlaylistText(payload.content, encoding, Boolean(payload.hasBom));
  writeFileAtomic(targetPath, buffer);
  session.lastExportPath = targetPath;
  session.dirty = false;
  rememberServedPlaylist(payload.content);

  return {
    ok: true,
    fileName: safeFileName(targetPath),
    serverStatus: localServer.getStatus(),
  };
}

function setDirty(_event, dirty) {
  session.dirty = Boolean(dirty);
  return { ok: true };
}

async function withFirewall(status) {
  const firewall = await readFirewallProfiles();
  return Object.assign({}, status, { firewall });
}

async function getServerStatus() {
  return withFirewall(localServer.getStatus());
}

function getSessionState() {
  return {
    dirty: session.dirty,
    hasExportPath: Boolean(session.lastExportPath),
    lastExportName: session.lastExportPath ? safeFileName(session.lastExportPath) : '',
    server: localServer.getStatus(),
  };
}

function isDirty() {
  return session.dirty;
}

async function confirmLanAccess(event) {
  const win = getWindow(event);
  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Keep localhost only', 'Allow LAN access'],
    defaultId: 0,
    cancelId: 0,
    title: 'LAN access authorization',
    message: 'Allow other devices on your local network to open this playlist?',
    detail: 'The server will bind to 0.0.0.0 on this computer only. Use the laptop LAN URL on the TV. Windows Firewall may still block the TV until you allow M3U Studio on Private networks. M3U Studio will not change the firewall, router, or port forwarding.',
  });
  return result.response === 1;
}

async function startServer(event, payload) {
  const request = payload && typeof payload === 'object' ? payload : {};
  loadLatestServedPlaylist();
  let allowLan = false;
  if (request.allowLan === true) {
    allowLan = await confirmLanAccess(event);
    if (!allowLan) {
      return {
        ok: false,
        canceled: true,
        error: 'LAN access was not authorized. The server remains localhost-only.',
        status: localServer.getStatus(),
      };
    }
  }
  const started = await localServer.start({ allowLan });
  started.status = await withFirewall(started.status || localServer.getStatus());
  return started;
}

async function stopServer() {
  const stopped = await localServer.stop();
  stopped.status = await withFirewall(stopped.status || localServer.getStatus());
  return stopped;
}

async function createLocalLink(event, payload) {
  const validationError = validateExportPayload(payload);
  if (validationError) {
    return { ok: false, error: validationError };
  }
  const content = inspectContent(payload.content);
  if (!content.ok) return { ok: false, error: content.error, status: localServer.getStatus() };
  if (content.empty) {
    if (!payload.content.trim()) return { ok: false, error: 'No playlist content is available to serve.', status: localServer.getStatus() };
    const answer = await dialog.showMessageBox(getWindow(event), {
      type: 'warning',
      buttons: ['Keep previous playlist', 'Serve empty playlist'],
      defaultId: 0,
      cancelId: 0,
      title: 'Serve an empty playlist?',
      message: 'The current playlist has no channels.',
      detail: 'Serving it replaces the playlist that the local server currently offers. Devices using the link will receive no channels.',
    });
    if (answer.response !== 1) {
      return { ok: false, canceled: true, error: 'The previously served playlist was kept.', status: localServer.getStatus() };
    }
  }
  const allowLan = payload.allowLan === true;
  // Ask about LAN access before replacing anything, so declining changes nothing.
  if (allowLan && !(await confirmLanAccess(event))) {
    return {
      ok: false,
      canceled: true,
      error: 'LAN access was not authorized. The server remains localhost-only.',
      status: localServer.getStatus(),
    };
  }
  rememberServedPlaylist(payload.content);
  const started = await localServer.start({ allowLan });
  started.status = await withFirewall(started.status || localServer.getStatus());
  if (!started.ok) return started;
  return {
    ok: true,
    status: started.status,
  };
}

function copyLocalLink() {
  const status = localServer.getStatus();
  const url = status.shareUrl || status.localUrl;
  if (!status.running || !url) {
    return { ok: false, error: 'Start the local server before copying the playlist link.' };
  }
  if (status.allowLan && !status.lanUrl) {
    return { ok: false, error: 'LAN access is on, but no private LAN URL is available to copy.' };
  }
  clipboard.writeText(url);
  return { ok: true, url };
}

function publicSession(payload) {
  if (!payload) return null;
  const copy = Object.assign({}, payload);
  delete copy.originalPath;
  delete copy.providerUrl;
  return copy;
}

// Earlier builds could use a URL path segment as the name. Replace such names on the way out.
function safeRemoteName(name, providerUrl) {
  if (providerUrl) return displayNameFromUrl(providerUrl);
  return 'remote-playlist' + (/\.m3u8$/i.test(name || '') ? '.m3u8' : '.m3u');
}

function safeMeta(meta) {
  if (!meta) return meta;
  const copy = Object.assign({}, meta);
  if (copy.sourceType === 'url' && !copy.safeName) copy.playlistName = safeRemoteName(copy.playlistName, null);
  delete copy.safeName;
  return copy;
}

function safeResult(result) {
  if (!result || !result.ok) return result;
  const copy = Object.assign({}, result);
  ['version', 'left', 'right'].forEach((key) => { if (copy[key]) copy[key] = safeMeta(copy[key]); });
  return copy;
}

// Names for URL playlists are always assigned here.
function namedSnapshot(snapshot) {
  const copy = exposedSession(snapshot, session.providerUrl);
  return { snapshot: copy, safeName: true };
}

function exposedSession(payload, providerUrl) {
  const copy = publicSession(payload);
  if (!copy || copy.sourceType !== 'url') return copy;
  const rename = (item) => (item && item.sourceType === 'url'
    ? Object.assign({}, item, { fileName: safeRemoteName(item.fileName, providerUrl) })
    : item);
  const renameEntry = (entry) => (entry && entry.type === 'snapshot'
    ? Object.assign({}, entry, { before: rename(entry.before), after: rename(entry.after) })
    : entry);
  const result = rename(copy);
  if (copy.history) {
    result.history = Object.assign({}, copy.history, {
      undoStack: (copy.history.undoStack || []).map(renameEntry),
      redoStack: (copy.history.redoStack || []).map(renameEntry),
    });
  }
  return result;
}

function saveEditorSession(_event, snapshot) {
  try {
    const store = getSessionStore();
    const result = store.save(snapshot, {
      originalPath: session.originalPath || null,
      providerUrl: session.providerUrl || null,
      lastRefreshAt: (snapshot && snapshot.lastRefreshAt) || '',
    });
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof SecureStorageError ? error.message : 'The editing session could not be saved.' };
  }
}

function loadEditorSession() {
  try {
    const store = getSessionStore();
    const result = store.load();
    if (!result.ok) return result;
    setSource(result.session, result.session.lastRefreshAt);
    session.lastExportPath = null;
    return {
      ok: true,
      recoveredFromBackup: Boolean(result.recoveredFromBackup),
      unexpectedShutdown: Boolean(result.unexpectedShutdown),
      session: exposedSession(result.session, result.session.providerUrl),
      prefs: store.readPrefs(),
      provider: providerStatus(),
    };
  } catch (error) {
    return { ok: false, error: error instanceof SecureStorageError ? error.message : 'The saved session could not be restored.' };
  }
}

function getSessionPrefs() {
  if (!sessionStore) {
    return { autoSaveEnabled: false, autoVersionSnapshots: false, maxVersions: 20, storageError: describeError(storageError) };
  }
  return getSessionStore().readPrefs();
}

function setSessionPrefs(_event, prefs) {
  const saved = getSessionStore().writePrefs(prefs || {});
  getVersionStore().setMaxVersions(saved.maxVersions);
  return saved;
}

function listVersions() {
  try {
    return { ok: true, versions: getVersionStore().list().map(safeMeta), prefs: getSessionStore().readPrefs() };
  } catch (_error) {
    return { ok: false, error: 'Version history could not be loaded.' };
  }
}

function createVersion(_event, payload) {
  try {
    const request = payload && typeof payload === 'object' ? payload : {};
    const prefs = getSessionStore().readPrefs();
    if (request.automatic && prefs.autoVersionSnapshots === false) {
      return { ok: true, skipped: true };
    }
    return safeResult(getVersionStore().create(Object.assign(namedSnapshot(request.snapshot), {
      source: currentSource(),
      description: request.description,
      reason: request.reason,
    })));
  } catch (_error) {
    return { ok: false, error: 'The playlist version could not be saved.' };
  }
}

// Runs even when automatic snapshots are off, because clearing depends on it.
function backupBeforeClear(_event, payload) {
  const snapshot = payload && payload.snapshot;
  try {
    return safeResult(getVersionStore().createBackup(Object.assign(namedSnapshot(snapshot), {
      source: currentSource(),
      description: 'Backup before clearing playlist',
      reason: 'Backup before clearing playlist',
    })));
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function verifyClearBackup(_event, payload) {
  try {
    return getVersionStore().verifyBackup(versionId(payload), {
      snapshot: publicSession(payload && payload.snapshot),
      source: currentSource(),
    });
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function getVersion(_event, payload) {
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  const result = getVersionStore().get(id);
  if (!result.ok) return result;
  const providerUrl = result.version.source && result.version.source.providerUrl;
  return {
    ok: true,
    version: {
      id: result.version.id,
      number: result.version.number,
      createdAt: result.version.createdAt,
      playlistName: safeMeta(result.version).playlistName,
      channelCount: result.version.channelCount,
      categoryCount: result.version.categoryCount,
      description: result.version.description,
      sourceType: result.version.sourceType,
      reason: result.version.reason,
    },
    snapshot: exposedSession(result.version.snapshot, providerUrl),
  };
}

function renameVersion(_event, payload) {
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  const description = payload && typeof payload.description === 'string' ? payload.description : '';
  return safeResult(getVersionStore().rename(id, description));
}

function deleteVersion(_event, payload) {
  const id = payload && typeof payload.id === 'string' ? payload.id : '';
  return getVersionStore().remove(id);
}

function compareVersions(_event, payload) {
  const leftId = payload && typeof payload.leftId === 'string' ? payload.leftId : '';
  const rightId = payload && typeof payload.rightId === 'string' ? payload.rightId : '';
  return safeResult(getVersionStore().compare(leftId, rightId));
}

function versionId(payload) {
  return payload && isValidVersionId(payload.id) ? payload.id : '';
}

function restoreVersion(_event, payload) {
  const id = versionId(payload);
  if (!id) return { ok: false, error: 'The selected version was not found.' };
  let current = payload.snapshot
    ? Object.assign(namedSnapshot(payload.snapshot), { source: currentSource() })
    : null;
  if (!current) {
    // With nothing open, protect a saved session that the restore would replace.
    const saved = getSessionStore().loadStrict();
    if (!saved.ok && !saved.empty) {
      return {
        ok: false,
        error: 'The saved session could not be read, so it cannot be backed up. Nothing was restored or changed. To continue anyway, use Clear Saved Session in Settings first.',
      };
    }
    if (saved.ok) {
      current = { snapshot: exposedSession(saved.session, saved.session.providerUrl), safeName: true, source: saved.session };
    }
  }
  let restored = null;
  const result = getVersionStore().restore(id, current, (snapshot, source) => {
    restored = Object.assign({}, exposedSession(snapshot, source.providerUrl), {
      hasProviderUrl: Boolean(source.providerUrl),
      lastExportName: '',
    });
    return getSessionStore().save(restored, {
      originalPath: source.originalPath,
      providerUrl: source.providerUrl,
      lastRefreshAt: snapshot.lastRefreshAt || '',
    });
  });
  if (!result.ok) return result;
  setSource(result.source, result.snapshot.lastRefreshAt);
  session.lastExportPath = null;
  try {
    getSessionStore().clearRefreshBackup();
  } catch (_error) {
    // The restore itself has already succeeded.
  }
  return {
    ok: true,
    version: safeMeta(result.version),
    session: publicSession(restored),
    provider: providerStatus(),
    sourceKnown: result.sourceKnown,
  };
}

// Writes a standalone copy without touching the current save target or the served playlist.
async function exportVersion(event, payload) {
  const loaded = getVersionStore().get(versionId(payload));
  if (!loaded.ok) return loaded;
  const snapshot = loaded.version.snapshot;
  const source = loaded.version.source || {};
  const name = safeFileName(safeMeta(loaded.version).playlistName) || 'playlist.m3u';
  const isM3u8 = /\.m3u8$/i.test(name);
  const exported = exporter.exportPlaylist(sessionCodec.revivePlaylist(snapshot.workingPlaylist));
  const content = inspectContent(exported.text);
  if (!content.ok) return { ok: false, error: content.error };
  if (content.empty) return { ok: false, error: EMPTY_EXPORT_ERROR };
  const chosen = await dialog.showSaveDialog(getWindow(event), {
    title: 'Export playlist version',
    defaultPath: name.replace(/\.(m3u8|m3u)$/i, '') + '-v' + loaded.version.number + (isM3u8 ? '.m3u8' : '.m3u'),
    filters: [{ name: 'Playlists', extensions: isM3u8 ? ['m3u8', 'm3u'] : ['m3u', 'm3u8'] }],
  });
  if (chosen.canceled || !chosen.filePath) return { ok: false, canceled: true };
  const blocked = checkExportTarget(chosen.filePath, {
    protectedPaths: Array.from(knownOriginalPaths).concat(source.originalPath),
    blockedPaths: [session.lastExportPath],
    protectedDir: app.getPath('userData'),
  });
  if (blocked) return { ok: false, error: blocked };
  writeFileAtomic(chosen.filePath, encodePlaylistText(exported.text, snapshot.encoding || 'utf8', Boolean(snapshot.hasBom)));
  return { ok: true, fileName: safeFileName(chosen.filePath) };
}

async function clearEditorSession(event) {
  const win = getWindow(event);
  const result = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Keep saved session', 'Clear saved session', 'Clear session and Version History'],
    defaultId: 0,
    cancelId: 0,
    title: 'Clear saved session',
    message: 'Delete the locally saved editing session?',
    detail: 'This removes the recovery session, the refresh backup, and the copy used by the local server. The server stops and its link is reset. Version History is kept unless you choose to clear it too. The playlist stays open in the editor, and your next change starts a new session. Original playlist files and provider playlists are not changed.',
  });
  if (result.response !== 1 && result.response !== 2) {
    return { ok: false, canceled: true };
  }
  getSessionStore().clear();
  await localServer.stop();
  localServer.setPlaylistText('');
  getServedStore().clear();
  getServedStore().saveAccessToken(localServer.resetAccessToken());
  session.lastExportPath = null;
  const versionsCleared = result.response === 2;
  if (versionsCleared) getVersionStore().clear();
  return { ok: true, versionsCleared, serverStatus: localServer.getStatus() };
}

function saveRefreshBackup(_event, snapshot) {
  try {
    return getSessionStore().saveRefreshBackup(snapshot, {
      originalPath: session.originalPath || null,
      providerUrl: session.providerUrl || null,
      lastRefreshAt: (snapshot && snapshot.lastRefreshAt) || '',
    });
  } catch (_error) {
    return { ok: false, error: 'The previous working version could not be saved.' };
  }
}

function loadRefreshBackup() {
  try {
    const result = getSessionStore().loadRefreshBackup();
    if (!result.ok) return result;
    return {
      ok: true,
      session: exposedSession(result.session, result.session.providerUrl),
      provider: {
        hasProviderUrl: Boolean(result.session.providerUrl),
        lastRefreshAt: result.session.lastRefreshAt || '',
      },
    };
  } catch (_error) {
    return { ok: false, error: 'The previous working version could not be restored.' };
  }
}

function restoreProviderFromBackup() {
  try {
    const result = getSessionStore().loadRefreshBackup();
    if (!result.ok || !result.session) return { ok: false };
    const sameSource = (result.session.originalPath || null) === session.originalPath
      && (result.session.providerUrl || null) === session.providerUrl;
    if (!sameSource) session.lastExportPath = null;
    setSource(result.session, result.session.lastRefreshAt);
    return { ok: true, sourceChanged: !sameSource };
  } catch (_error) {
    return { ok: false };
  }
}

function hasRefreshBackup() {
  return { ok: true, hasBackup: getSessionStore().hasRefreshBackup() };
}

function hasSavedSession() {
  return { ok: true, hasSession: getSessionStore().hasSession(), prefs: getSessionStore().readPrefs() };
}

async function stopServerOnQuit() {
  await localServer.stop();
  if (sessionStore) sessionStore.markCleanShutdown();
}

function registerIpcHandlers(rawIpcMain, options) {
  // Test hook only. main.js passes no options and the renderer cannot reach this.
  downloadOptions = { allowPrivateNetwork: Boolean(options && options.allowPrivateNetwork === true) };
  const ipcMain = guardIpcMain(rawIpcMain, { ready: initStorage, describeError });
  ipcMain.handle('playlist:open', (event) => openPlaylist(event));
  ipcMain.handle('playlist:import-url', (event, payload) => importFromUrl(event, payload));
  ipcMain.handle('playlist:refresh-url', () => refreshPlaylistFromUrl());
  ipcMain.handle('playlist:refresh-cancel', () => cancelRefresh());
  ipcMain.handle('playlist:refresh-applied', (event, payload) => markRefreshApplied(event, payload));
  ipcMain.handle('playlist:provider-status', () => providerStatus());
  ipcMain.handle('playlist:export', (event, payload) => exportPlaylist(event, payload));
  ipcMain.handle('playlist:set-dirty', (event, dirty) => setDirty(event, dirty));
  ipcMain.handle('playlist:session', () => getSessionState());
  ipcMain.handle('playlist:server-status', () => getServerStatus());
  ipcMain.handle('playlist:server-start', (event, payload) => startServer(event, payload));
  ipcMain.handle('playlist:server-stop', () => stopServer());
  ipcMain.handle('playlist:create-local-link', (event, payload) => createLocalLink(event, payload));
  ipcMain.handle('playlist:copy-local-link', () => copyLocalLink());
  ipcMain.handle('session:save', (event, snapshot) => saveEditorSession(event, snapshot));
  ipcMain.handle('session:load', () => loadEditorSession());
  ipcMain.handle('session:clear', (event) => clearEditorSession(event));
  ipcMain.handle('session:prefs-get', () => getSessionPrefs());
  ipcMain.handle('session:prefs-set', (event, prefs) => setSessionPrefs(event, prefs));
  ipcMain.handle('session:status', () => hasSavedSession());
  ipcMain.handle('session:refresh-backup-save', (event, snapshot) => saveRefreshBackup(event, snapshot));
  ipcMain.handle('session:refresh-backup-load', () => loadRefreshBackup());
  ipcMain.handle('session:refresh-backup-restore-provider', () => restoreProviderFromBackup());
  ipcMain.handle('session:refresh-backup-status', () => hasRefreshBackup());
  ipcMain.handle('versions:list', () => listVersions());
  ipcMain.handle('versions:create', (event, payload) => createVersion(event, payload));
  ipcMain.handle('versions:backup-before-clear', (event, payload) => backupBeforeClear(event, payload));
  ipcMain.handle('versions:verify-clear-backup', (event, payload) => verifyClearBackup(event, payload));
  ipcMain.handle('versions:get', (event, payload) => getVersion(event, payload));
  ipcMain.handle('versions:rename', (event, payload) => renameVersion(event, payload));
  ipcMain.handle('versions:delete', (event, payload) => deleteVersion(event, payload));
  ipcMain.handle('versions:compare', (event, payload) => compareVersions(event, payload));
  ipcMain.handle('versions:restore', (event, payload) => restoreVersion(event, payload));
  ipcMain.handle('versions:export', (event, payload) => exportVersion(event, payload));
}

module.exports = {
  registerIpcHandlers,
  initStorage,
  isDirty,
  stopServerOnQuit,
};
