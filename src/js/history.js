(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.history = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createHistory(limit) {
    return {
      limit: limit || 200,
      undoStack: [],
      redoStack: [],
    };
  }

  function cloneEntry(entry) {
    if (entry && entry.type === 'snapshot') {
      return {
        type: 'snapshot',
        label: entry.label || 'Refresh playlist',
        before: entry.before,
        after: entry.after,
      };
    }
    return {
      type: 'reorder',
      categoryKey: entry.categoryKey,
      before: entry.before.slice(),
      after: entry.after.slice(),
      label: entry.label || 'Reorder channels',
    };
  }

  function push(history, entry) {
    history.undoStack.push(cloneEntry(entry));
    if (history.undoStack.length > history.limit) {
      history.undoStack.shift();
    }
    history.redoStack = [];
  }

  function pushSnapshot(history, entry) {
    push(history, {
      type: 'snapshot',
      label: entry.label || 'Refresh playlist',
      before: entry.before,
      after: entry.after,
    });
  }

  function canUndo(history) {
    return history.undoStack.length > 0;
  }

  function canRedo(history) {
    return history.redoStack.length > 0;
  }

  function undo(history, playlist, channelManager) {
    if (!canUndo(history)) return { ok: false };
    const entry = history.undoStack.pop();
    if (entry.type === 'snapshot') {
      history.redoStack.push(entry);
      return { ok: true, entry, snapshot: true, restore: entry.before };
    }
    const result = channelManager.applyCategoryOrder(playlist, entry.categoryKey, entry.before);
    if (!result.ok) {
      history.undoStack.push(entry);
      return result;
    }
    history.redoStack.push(entry);
    return { ok: true, entry };
  }

  function redo(history, playlist, channelManager) {
    if (!canRedo(history)) return { ok: false };
    const entry = history.redoStack.pop();
    if (entry.type === 'snapshot') {
      history.undoStack.push(entry);
      return { ok: true, entry, snapshot: true, restore: entry.after };
    }
    const result = channelManager.applyCategoryOrder(playlist, entry.categoryKey, entry.after);
    if (!result.ok) {
      history.redoStack.push(entry);
      return result;
    }
    history.undoStack.push(entry);
    return { ok: true, entry };
  }

  function clear(history) {
    history.undoStack = [];
    history.redoStack = [];
  }

  return {
    createHistory,
    push,
    pushSnapshot,
    canUndo,
    canRedo,
    undo,
    redo,
    clear,
    cloneEntry,
  };
});
