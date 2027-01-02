(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.clearPlaylist = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const CONFIRM_MESSAGE = 'Are you sure you want to clear the current playlist?';
  const HISTORY_LABEL = 'Clear playlist';
  const BACKUP_ERROR = 'The playlist was not cleared because a backup could not be created.';

  function deps() {
    if (typeof module === 'object' && module.exports) {
      return {
        history: require('./history'),
        sessionCodec: require('./session'),
        categoryManager: require('./category-manager'),
        versions: require('./versions'),
      };
    }
    return root.M3UStudio;
  }

  function canClear(state) {
    return Boolean(state && state.playlist && state.playlist.channels.length > 0);
  }

  // Keeps the playlist header so the empty result is still a valid M3U file.
  function emptyPlaylist(playlist) {
    const preamble = (playlist.preamble || []).slice();
    if (!preamble.some((line) => line.trim())) preamble.splice(0, preamble.length, '#EXTM3U');
    return {
      ok: true,
      newline: playlist.newline || '\n',
      endsWithNewline: true,
      preamble,
      epilogue: [],
      channels: [],
      channelsById: Object.create(null),
      categories: [],
      categoryOrders: Object.create(null),
      slots: [],
      warnings: [],
      errors: [],
      stats: { channelCount: 0, categoryCount: 0, warningCount: 0, malformedCount: 0 },
    };
  }

  // Same shape as the snapshots used by Refresh, so the existing Undo path restores it.
  function historySnapshot(state) {
    const codec = deps().sessionCodec;
    return {
      fileName: state.fileName,
      encoding: state.encoding,
      hasBom: state.hasBom,
      sourceType: state.sourceType,
      selectedCategoryKey: state.selectedCategoryKey,
      lastExportName: state.lastExportName,
      lastRefreshAt: state.lastRefreshAt || '',
      contentChanged: Boolean(state.contentChanged),
      hasProviderUrl: Boolean(state.hasProviderUrl),
      originalOrders: codec.cloneOrders(state.originalOrders),
      originalPlaylist: codec.serializePlaylist(state.originalPlaylist),
      playlist: codec.serializePlaylist(state.playlist),
    };
  }

  function isClearEntry(entry) {
    return Boolean(entry && entry.type === 'snapshot' && entry.label === HISTORY_LABEL);
  }

  // True while the open playlist is empty because it was cleared.
  function isCleared(state, history) {
    return Boolean(state && state.playlist && !state.playlist.channels.length
      && isClearEntry(history.undoStack[history.undoStack.length - 1]));
  }

  function backupFailure(detail) {
    return { ok: false, error: detail ? BACKUP_ERROR + ' ' + detail : BACKUP_ERROR };
  }

  // Confirms, backs up, and only then empties the in-memory playlist.
  async function clearPlaylist(options) {
    const { state, history, confirm, backup, onConfirmed } = options;
    const api = deps();
    if (!canClear(state)) return { ok: false, empty: true };

    if (!(await confirm(CONFIRM_MESSAGE))) return { ok: false, canceled: true };
    if (!canClear(state)) return { ok: false, empty: true };
    if (onConfirmed) await onConfirmed();

    const target = state.playlist;
    const clearedCount = target.channels.length;
    let saved;
    let fingerprint;
    try {
      const snapshot = api.sessionCodec.serializeEditorSession(state, history);
      fingerprint = api.versions.fingerprintSnapshot(snapshot);
      saved = await backup(snapshot);
    } catch (_error) {
      return backupFailure('');
    }
    if (!saved || !saved.ok || saved.skipped || !saved.version || !saved.version.id) {
      return backupFailure(saved && !saved.ok ? saved.error : '');
    }
    if (state.playlist !== target || currentFingerprint(state) !== fingerprint) {
      return { ok: false, error: 'The playlist changed while the backup was being created, so nothing was cleared.' };
    }

    const before = historySnapshot(state);
    state.playlist = emptyPlaylist(target);
    state.originalPlaylist = emptyPlaylist(target);
    state.originalOrders = Object.create(null);
    state.selectedCategoryKey = api.categoryManager.ALL_CATEGORIES_KEY;
    state.selectedChannelIds = [];
    state.lastSelectedChannelId = null;
    state.contentChanged = false;
    const after = historySnapshot(state);
    after.backupId = saved.version.id;
    api.history.pushSnapshot(history, { label: HISTORY_LABEL, before, after });
    return { ok: true, clearedCount, backup: saved.version };
  }

  function currentFingerprint(state) {
    return deps().versions.fingerprintSnapshot({
      encoding: state.encoding, hasBom: state.hasBom, workingPlaylist: state.playlist,
    });
  }

  function nextRedoIsClear(history) {
    return isClearEntry(history.redoStack[history.redoStack.length - 1]);
  }

  // Re-applies a clear only after confirming that its recovery backup is still intact.
  async function redoClear(options) {
    const { state, history, verify } = options;
    const api = deps();
    if (!nextRedoIsClear(history)) return { ok: false, error: 'There is no cleared playlist to redo.' };
    const entry = history.redoStack[history.redoStack.length - 1];
    const refused = {
      ok: false,
      error: 'Redo was stopped because the backup for this playlist is unavailable. Use Clear Playlist to create a new backup.',
    };
    const target = state.playlist;
    const expected = api.versions.fingerprintSnapshot({
      encoding: entry.before.encoding, hasBom: entry.before.hasBom, workingPlaylist: entry.before.playlist,
    });
    if (!entry.after.backupId || currentFingerprint(state) !== expected) return refused;
    let checked;
    try {
      checked = await verify(entry.after.backupId, api.sessionCodec.serializeEditorSession(state, history));
    } catch (_error) {
      return refused;
    }
    if (!checked || !checked.ok) return refused;
    if (state.playlist !== target || history.redoStack[history.redoStack.length - 1] !== entry
      || currentFingerprint(state) !== expected) return refused;
    return api.history.redo(history, state.playlist);
  }

  return {
    CONFIRM_MESSAGE,
    HISTORY_LABEL,
    canClear,
    emptyPlaylist,
    isClearEntry,
    isCleared,
    clearPlaylist,
    nextRedoIsClear,
    redoClear,
  };
});
