'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sessionCodec = require('../src/js/session');

function createSessionStore(options) {
  const dir = options.dir;
  const cryptoApi = options.crypto;
  const currentPath = path.join(dir, 'session.enc');
  const backupPath = path.join(dir, 'session.bak');
  const tempPath = path.join(dir, 'session.tmp');
  const prefsPath = path.join(dir, 'prefs.json');
  const lockPath = path.join(dir, 'session.lock');
  const refreshBackupPath = path.join(dir, 'refresh.bak');
  const UNREADABLE = '.unreadable-';
  // Files this process has read or written successfully, so later saves skip re-checking them.
  const trusted = new Map();

  function stamp(filePath) {
    const stat = fs.statSync(filePath);
    return stat.size + ':' + stat.mtimeMs;
  }

  function trust(filePath) {
    trusted.set(filePath, stamp(filePath));
  }

  // Moves unreadable recovery data aside so a save can never destroy it.
  // Returns true when a readable file remains at filePath.
  function setAsideIfUnreadable(filePath) {
    if (!fs.existsSync(filePath)) return false;
    if (trusted.get(filePath) === stamp(filePath)) return true;
    try {
      loadFrom(filePath);
      trust(filePath);
      return true;
    } catch (_error) {
      fs.renameSync(filePath, filePath + UNREADABLE + Date.now() + '-' + crypto.randomBytes(4).toString('hex'));
      trusted.delete(filePath);
      return false;
    }
  }

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function defaultPrefs() {
    return {
      autoSaveEnabled: true,
      autoVersionSnapshots: true,
      maxVersions: 20,
    };
  }

  function readPrefs() {
    try {
      if (!fs.existsSync(prefsPath)) return defaultPrefs();
      const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      const maxVersions = Number(parsed.maxVersions);
      return {
        autoSaveEnabled: parsed.autoSaveEnabled !== false,
        autoVersionSnapshots: parsed.autoVersionSnapshots !== false,
        maxVersions: Number.isInteger(maxVersions) ? Math.min(100, Math.max(1, maxVersions)) : 20,
      };
    } catch (_error) {
      return defaultPrefs();
    }
  }

  function writePrefs(prefs) {
    ensureDir();
    const current = readPrefs();
    const next = {
      autoSaveEnabled: prefs && prefs.autoSaveEnabled !== undefined ? prefs.autoSaveEnabled !== false : current.autoSaveEnabled,
      autoVersionSnapshots: prefs && prefs.autoVersionSnapshots !== undefined ? prefs.autoVersionSnapshots !== false : current.autoVersionSnapshots,
      maxVersions: prefs && prefs.maxVersions !== undefined
        ? Math.min(100, Math.max(1, Number(prefs.maxVersions) || current.maxVersions))
        : current.maxVersions,
    };
    fs.writeFileSync(prefsPath, JSON.stringify(next));
    return readPrefs();
  }

  function markOpen() {
    ensureDir();
    fs.writeFileSync(lockPath, JSON.stringify({ openedAt: new Date().toISOString() }));
  }

  function markCleanShutdown() {
    if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
  }

  function wasUnexpectedShutdown() {
    return fs.existsSync(lockPath);
  }

  function writeEncrypted(filePath, payload) {
    const envelope = cryptoApi.encrypt(JSON.stringify(payload));
    fs.writeFileSync(filePath, JSON.stringify(envelope));
  }

  function readEncrypted(filePath) {
    const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return JSON.parse(cryptoApi.decrypt(envelope));
  }

  function save(snapshot, extras) {
    const validation = sessionCodec.validateSessionSnapshot(snapshot);
    if (!validation.ok) {
      return { ok: false, error: validation.issues[0] || 'Session data failed validation.' };
    }
    ensureDir();
    const payload = Object.assign({}, snapshot, extras || {}, {
      savedAt: new Date().toISOString(),
    });
    writeEncrypted(tempPath, payload);
    if (setAsideIfUnreadable(currentPath)) {
      setAsideIfUnreadable(backupPath);
      fs.copyFileSync(currentPath, backupPath);
      trust(backupPath);
    }
    fs.renameSync(tempPath, currentPath);
    trust(currentPath);
    return { ok: true, savedAt: payload.savedAt };
  }

  function loadFrom(filePath) {
    if (!fs.existsSync(filePath)) return null;
    const payload = readEncrypted(filePath);
    const validation = sessionCodec.validateSessionSnapshot(payload);
    if (!validation.ok) {
      throw new Error(validation.issues[0] || 'Saved session is invalid.');
    }
    return payload;
  }

  function load() {
    let unreadable = false;
    try {
      const current = loadFrom(currentPath);
      if (current) {
        trust(currentPath);
        return {
          ok: true,
          recoveredFromBackup: false,
          unexpectedShutdown: wasUnexpectedShutdown(),
          session: current,
        };
      }
    } catch (_error) {
      // Fall through to backup recovery.
      unreadable = true;
    }

    try {
      const backup = loadFrom(backupPath);
      if (backup) {
        return {
          ok: true,
          recoveredFromBackup: true,
          unexpectedShutdown: true,
          session: backup,
        };
      }
    } catch (_backupError) {
      return { ok: false, error: 'The saved session could not be restored.' };
    }

    if (unreadable) return { ok: false, error: 'The saved session could not be restored.' };
    return { ok: false, empty: true };
  }

  // Unlike load(), an unreadable current session is an error even if a backup exists.
  function loadStrict() {
    try {
      const file = fs.existsSync(currentPath) ? currentPath : backupPath;
      const session = loadFrom(file);
      return session ? { ok: true, session } : { ok: false, empty: true };
    } catch (_error) {
      return { ok: false, error: 'The saved session could not be read.' };
    }
  }

  function saveRefreshBackup(snapshot, extras) {
    const validation = sessionCodec.validateSessionSnapshot(snapshot);
    if (!validation.ok) {
      return { ok: false, error: validation.issues[0] || 'Refresh backup failed validation.' };
    }
    ensureDir();
    setAsideIfUnreadable(refreshBackupPath);
    const refreshTemp = refreshBackupPath + '.tmp';
    writeEncrypted(refreshTemp, Object.assign({}, snapshot, extras || {}, {
      savedAt: new Date().toISOString(),
      refreshBackup: true,
    }));
    fs.renameSync(refreshTemp, refreshBackupPath);
    trust(refreshBackupPath);
    return { ok: true };
  }

  function loadRefreshBackup() {
    try {
      const payload = loadFrom(refreshBackupPath);
      if (!payload) return { ok: false, empty: true };
      return { ok: true, session: payload };
    } catch (_error) {
      return { ok: false, error: 'The previous working version could not be restored.' };
    }
  }

  function clearRefreshBackup() {
    fs.rmSync(refreshBackupPath, { force: true });
  }

  function hasRefreshBackup() {
    return fs.existsSync(refreshBackupPath);
  }

  function clear() {
    trusted.clear();
    const setAside = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((name) => name.includes(UNREADABLE)).map((name) => path.join(dir, name))
      : [];
    [currentPath, backupPath, tempPath, lockPath, refreshBackupPath, refreshBackupPath + '.tmp'].concat(setAside).forEach((filePath) => {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    });
    return { ok: true };
  }

  function hasSession() {
    return fs.existsSync(currentPath) || fs.existsSync(backupPath);
  }

  return {
    save,
    load,
    loadStrict,
    clear,
    hasSession,
    saveRefreshBackup,
    loadRefreshBackup,
    hasRefreshBackup,
    clearRefreshBackup,
    readPrefs,
    writePrefs,
    markOpen,
    markCleanShutdown,
    wasUnexpectedShutdown,
  };
}

module.exports = {
  createSessionStore,
};
