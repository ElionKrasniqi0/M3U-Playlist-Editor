(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.sessionCodec = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SESSION_VERSION = 1;

  function cloneOrders(categoryOrders) {
    const clone = Object.create(null);
    Object.keys(categoryOrders || {}).forEach((key) => {
      clone[key] = categoryOrders[key].slice();
    });
    return clone;
  }

  function serializePlaylist(playlist) {
    return {
      newline: playlist.newline,
      endsWithNewline: playlist.endsWithNewline,
      preamble: playlist.preamble.slice(),
      epilogue: playlist.epilogue.slice(),
      channels: playlist.channels.map((channel) => ({
        id: channel.id,
        rawLines: channel.rawLines.slice(),
        extinfLine: channel.extinfLine,
        url: channel.url,
        name: channel.name,
        tvgId: channel.tvgId,
        tvgName: channel.tvgName,
        tvgLogo: channel.tvgLogo,
        groupTitle: channel.groupTitle,
        hasGroupTitle: channel.hasGroupTitle,
        categoryKey: channel.categoryKey,
        attributes: Object.assign({}, channel.attributes),
        duration: channel.duration,
      })),
      categories: playlist.categories.map((category) => ({
        key: category.key,
        name: category.name,
        originalGroupTitle: category.originalGroupTitle,
      })),
      categoryOrders: cloneOrders(playlist.categoryOrders),
      slots: playlist.slots.map((slot) => ({
        categoryKey: slot.categoryKey,
        originalChannelId: slot.originalChannelId,
      })),
      warnings: (playlist.warnings || []).slice(),
      errors: (playlist.errors || []).slice(),
      stats: Object.assign({}, playlist.stats),
    };
  }

  function revivePlaylist(serialized) {
    const channels = (serialized.channels || []).map((channel) => ({
      id: channel.id,
      rawLines: (channel.rawLines || []).slice(),
      extinfLine: channel.extinfLine || '',
      url: channel.url || '',
      name: channel.name || 'Unnamed channel',
      tvgId: channel.tvgId || '',
      tvgName: channel.tvgName || '',
      tvgLogo: channel.tvgLogo || '',
      groupTitle: channel.groupTitle || '',
      hasGroupTitle: Boolean(channel.hasGroupTitle),
      categoryKey: channel.categoryKey,
      attributes: Object.assign({}, channel.attributes || {}),
      duration: channel.duration || '',
    }));
    const channelsById = Object.create(null);
    channels.forEach((channel) => {
      channelsById[channel.id] = channel;
    });
    const categoryOrders = Object.create(null);
    const categories = (serialized.categories || []).map((category) => {
      const channelIds = ((serialized.categoryOrders && serialized.categoryOrders[category.key]) || []).slice();
      categoryOrders[category.key] = channelIds;
      return {
        key: category.key,
        name: category.name,
        originalGroupTitle: category.originalGroupTitle,
        channelIds,
      };
    });
    return {
      ok: true,
      newline: serialized.newline || '\n',
      endsWithNewline: serialized.endsWithNewline !== false,
      preamble: (serialized.preamble || []).slice(),
      epilogue: (serialized.epilogue || []).slice(),
      channels,
      channelsById,
      categories,
      categoryOrders,
      slots: (serialized.slots || []).map((slot) => ({
        categoryKey: slot.categoryKey,
        originalChannelId: slot.originalChannelId,
      })),
      warnings: (serialized.warnings || []).slice(),
      errors: (serialized.errors || []).slice(),
      stats: Object.assign({
        channelCount: channels.length,
        categoryCount: categories.length,
        warningCount: (serialized.warnings || []).length,
        malformedCount: 0,
      }, serialized.stats || {}),
    };
  }

  function serializeHistoryEntry(entry) {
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
      before: (entry.before || []).slice(),
      after: (entry.after || []).slice(),
      label: entry.label || 'Reorder channels',
    };
  }

  function serializeHistory(history) {
    return {
      limit: history.limit || 250,
      undoStack: (history.undoStack || []).map(serializeHistoryEntry),
      redoStack: (history.redoStack || []).map(serializeHistoryEntry),
    };
  }

  function reviveHistoryEntry(entry) {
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
      before: (entry.before || []).slice(),
      after: (entry.after || []).slice(),
      label: entry.label || 'Reorder channels',
    };
  }

  function reviveHistory(serialized) {
    return {
      limit: (serialized && serialized.limit) || 250,
      undoStack: ((serialized && serialized.undoStack) || []).map(reviveHistoryEntry),
      redoStack: ((serialized && serialized.redoStack) || []).map(reviveHistoryEntry),
    };
  }

  function serializeEditorSession(state, history) {
    if (!state || !state.playlist || !state.originalPlaylist) {
      return null;
    }
    return {
      version: SESSION_VERSION,
      savedAt: new Date().toISOString(),
      fileName: state.fileName || 'playlist.m3u',
      encoding: state.encoding || 'utf8',
      hasBom: Boolean(state.hasBom),
      sourceType: state.sourceType || 'file',
      selectedCategoryKey: state.selectedCategoryKey,
      lastExportName: state.lastExportName || '',
      lastRefreshAt: state.lastRefreshAt || '',
      contentChanged: Boolean(state.contentChanged),
      hasProviderUrl: Boolean(state.hasProviderUrl),
      originalOrders: cloneOrders(state.originalOrders),
      originalPlaylist: serializePlaylist(state.originalPlaylist),
      workingPlaylist: serializePlaylist(state.playlist),
      history: serializeHistory(history),
    };
  }

  function validateSessionSnapshot(snapshot) {
    const issues = [];
    if (!snapshot || typeof snapshot !== 'object') {
      return { ok: false, issues: ['Session data is missing.'] };
    }
    if (snapshot.version !== SESSION_VERSION) issues.push('Unsupported session version.');
    if (!snapshot.originalPlaylist || !snapshot.workingPlaylist) issues.push('Session playlists are missing.');
    const original = snapshot.originalPlaylist || {};
    const working = snapshot.workingPlaylist || {};
    if (!Array.isArray(original.channels) || !Array.isArray(working.channels)) {
      issues.push('Session channel lists are missing.');
    } else if (original.channels.length !== working.channels.length) {
      issues.push('Session channel count changed.');
    }
    if (Array.isArray(original.channels) && Array.isArray(working.channels)) {
      const originalUrls = original.channels.map((channel) => channel.url).join('\u0001');
      const workingById = Object.create(null);
      working.channels.forEach((channel) => {
        workingById[channel.id] = channel;
      });
      for (let i = 0; i < original.channels.length; i += 1) {
        const channel = original.channels[i];
        const current = workingById[channel.id];
        if (!current) {
          issues.push('A session channel is missing.');
          break;
        }
        if (current.url !== channel.url) {
          issues.push('A session stream URL was modified.');
          break;
        }
        if ((current.rawLines || []).join('\n') !== (channel.rawLines || []).join('\n')) {
          issues.push('Session channel metadata was modified.');
          break;
        }
        if (current.categoryKey !== channel.categoryKey) {
          issues.push('A session category assignment changed.');
          break;
        }
      }
      if (!originalUrls && original.channels.length) {
        issues.push('Session URLs are missing.');
      }
    }
    return { ok: issues.length === 0, issues };
  }

  return {
    SESSION_VERSION,
    serializeEditorSession,
    serializePlaylist,
    revivePlaylist,
    serializeHistory,
    reviveHistory,
    validateSessionSnapshot,
    cloneOrders,
  };
});
