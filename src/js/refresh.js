(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.refresh = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function cloneChannel(channel) {
    return {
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
    };
  }

  function clonePlaylist(playlist) {
    const channels = playlist.channels.map(cloneChannel);
    const channelsById = Object.create(null);
    for (let i = 0; i < channels.length; i += 1) {
      channelsById[channels[i].id] = channels[i];
    }
    const categoryOrders = Object.create(null);
    const categories = playlist.categories.map((category) => {
      const channelIds = playlist.categoryOrders[category.key].slice();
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
      newline: playlist.newline,
      endsWithNewline: playlist.endsWithNewline,
      preamble: playlist.preamble.slice(),
      epilogue: playlist.epilogue.slice(),
      channels,
      channelsById,
      categories,
      categoryOrders,
      slots: playlist.slots.map((slot) => ({
        categoryKey: slot.categoryKey,
        originalChannelId: slot.originalChannelId,
      })),
      warnings: (playlist.warnings || []).slice(),
      errors: (playlist.errors || []).slice(),
      stats: Object.assign({}, playlist.stats),
    };
  }

  function sanitizeAttr(value) {
    return String(value == null ? '' : value).replace(/"/g, '');
  }

  function rewriteGroupTitleInLine(line, existing) {
    if (/^#EXTGRP:/i.test(line)) {
      return existing.hasGroupTitle ? '#EXTGRP:' + existing.groupTitle : line;
    }
    if (!/^#EXTINF:/i.test(line)) return line;
    let next = line.replace(/\s*group-title\s*=\s*("[^"]*"|'[^']*'|[^\s,]+)/i, '');
    if (!existing.hasGroupTitle) return next.replace(/\s+,/, ',');
    const assignment = ' group-title="' + sanitizeAttr(existing.groupTitle) + '"';
    const comma = next.lastIndexOf(',');
    if (comma === -1) return next + assignment;
    return next.slice(0, comma) + assignment + next.slice(comma);
  }

  function preserveCategoryAssignment(existing, incoming) {
    const channel = cloneChannel(incoming);
    channel.id = existing.id;
    channel.categoryKey = existing.categoryKey;
    channel.groupTitle = existing.groupTitle;
    channel.hasGroupTitle = existing.hasGroupTitle;
    channel.rawLines = incoming.rawLines.map((line) => rewriteGroupTitleInLine(line, existing));
    if (channel.extinfLine) {
      channel.extinfLine = rewriteGroupTitleInLine(channel.extinfLine, existing);
    }
    Object.keys(channel.attributes).forEach((key) => {
      if (key.toLowerCase() === 'group-title') delete channel.attributes[key];
    });
    if (existing.hasGroupTitle) {
      channel.attributes['group-title'] = existing.groupTitle;
    }
    return channel;
  }

  function applyProviderUpdate(existing, incoming) {
    const categoryChanged = existing.categoryKey !== incoming.categoryKey;
    const updated = categoryChanged
      ? preserveCategoryAssignment(existing, incoming)
      : cloneChannel(incoming);
    updated.id = existing.id;
    existing.rawLines = updated.rawLines;
    existing.extinfLine = updated.extinfLine;
    existing.url = updated.url;
    existing.name = updated.name;
    existing.tvgId = updated.tvgId;
    existing.tvgName = updated.tvgName;
    existing.tvgLogo = updated.tvgLogo;
    existing.duration = updated.duration;
    existing.attributes = updated.attributes;
    if (!categoryChanged) {
      existing.groupTitle = incoming.groupTitle;
      existing.hasGroupTitle = incoming.hasGroupTitle;
      existing.categoryKey = incoming.categoryKey;
    }
    return categoryChanged;
  }

  function bucketBy(channels, keyFn) {
    const buckets = Object.create(null);
    for (let i = 0; i < channels.length; i += 1) {
      const key = keyFn(channels[i]);
      if (!key) continue;
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(channels[i]);
    }
    return buckets;
  }

  function uniquePair(currentBuckets, incomingBuckets, key) {
    const left = currentBuckets[key];
    const right = incomingBuckets[key];
    return left && right && left.length === 1 && right.length === 1;
  }

  function fallbackKey(channel) {
    return [channel.categoryKey, channel.name, channel.tvgName || ''].join('\u0001');
  }

  function nameCategoryKey(channel) {
    return [channel.categoryKey, channel.name].join('\u0001');
  }

  function tvgCategoryKey(channel) {
    return channel.tvgId ? channel.tvgId + '\u0001' + channel.categoryKey : '';
  }

  function tvgNameKey(channel) {
    return channel.tvgId ? channel.tvgId + '\u0001' + channel.name : '';
  }

  function tvgCategoryNameKey(channel) {
    return channel.tvgId ? channel.tvgId + '\u0001' + channel.categoryKey + '\u0001' + channel.name : '';
  }

  function channelChanged(before, after) {
    return {
      url: before.url !== after.url,
      logo: before.tvgLogo !== after.tvgLogo,
      metadata: before.extinfLine !== after.extinfLine
        || before.name !== after.name
        || before.tvgId !== after.tvgId
        || before.tvgName !== after.tvgName
        || before.tvgLogo !== after.tvgLogo,
      categoryChanged: before.categoryKey !== after.categoryKey,
    };
  }

  function matchPlaylists(currentPlaylist, incomingPlaylist) {
    const current = currentPlaylist.channels;
    const incoming = incomingPlaylist.channels;
    const unmatchedCurrent = [];
    const unmatchedIncomingIndex = Object.create(null);
    incoming.forEach((channel) => {
      unmatchedIncomingIndex[channel.id] = channel;
    });

    const matchedCurrent = Object.create(null);
    const matchedIncoming = Object.create(null);
    const matches = [];
    const ambiguous = [];

    function takeMatch(currentChannel, incomingChannel, method) {
      if (!currentChannel || !incomingChannel) return false;
      if (matchedCurrent[currentChannel.id] || matchedIncoming[incomingChannel.id]) return false;
      matchedCurrent[currentChannel.id] = true;
      matchedIncoming[incomingChannel.id] = true;
      delete unmatchedIncomingIndex[incomingChannel.id];
      matches.push({
        currentId: currentChannel.id,
        incomingId: incomingChannel.id,
        method,
        changes: channelChanged(currentChannel, incomingChannel),
      });
      return true;
    }

    function matchUnique(keyFn, method, filterFn) {
      const remainingCurrent = current.filter((channel) => !matchedCurrent[channel.id] && (!filterFn || filterFn(channel)));
      const remainingIncoming = incoming.filter((channel) => !matchedIncoming[channel.id] && (!filterFn || filterFn(channel)));
      const currentBuckets = bucketBy(remainingCurrent, keyFn);
      const incomingBuckets = bucketBy(remainingIncoming, keyFn);
      remainingCurrent.forEach((channel) => {
        const key = keyFn(channel);
        if (!key || !uniquePair(currentBuckets, incomingBuckets, key)) return;
        takeMatch(channel, incomingBuckets[key][0], method);
      });
    }

    matchUnique((channel) => channel.tvgId, 'tvg-id');
    matchUnique(tvgCategoryNameKey, 'tvg-id-category-name', (channel) => Boolean(channel.tvgId));
    matchUnique(tvgCategoryKey, 'tvg-id-category', (channel) => Boolean(channel.tvgId));
    matchUnique(tvgNameKey, 'tvg-id-name', (channel) => Boolean(channel.tvgId));

    const remainingIncomingTvg = bucketBy(
      incoming.filter((channel) => !matchedIncoming[channel.id] && channel.tvgId),
      (channel) => channel.tvgId
    );
    const remainingCurrentTvg = bucketBy(
      current.filter((channel) => !matchedCurrent[channel.id] && channel.tvgId),
      (channel) => channel.tvgId
    );
    current.forEach((channel) => {
      if (matchedCurrent[channel.id] || !channel.tvgId) return;
      const currentCount = (remainingCurrentTvg[channel.tvgId] || []).length;
      const incomingCount = (remainingIncomingTvg[channel.tvgId] || []).length;
      if (currentCount > 1 || incomingCount > 1 || incomingCount === 1) {
        ambiguous.push({
          currentId: channel.id,
          name: channel.name,
          tvgId: channel.tvgId,
          category: channel.categoryKey,
          reason: 'Duplicate or ambiguous tvg-id',
        });
      }
    });

    const ambiguousCurrent = Object.create(null);
    ambiguous.forEach((item) => {
      ambiguousCurrent[item.currentId] = true;
    });

    matchUnique((channel) => channel.url, 'url', (channel) => !ambiguousCurrent[channel.id]);
    matchUnique(fallbackKey, 'name-category-tvg-name', (channel) => !ambiguousCurrent[channel.id] && !channel.tvgId);
    matchUnique(nameCategoryKey, 'name-category', (channel) => !ambiguousCurrent[channel.id] && !channel.tvgId);

    const remainingNameBuckets = bucketBy(
      current.filter((channel) => !matchedCurrent[channel.id] && !ambiguousCurrent[channel.id] && !channel.tvgId),
      nameCategoryKey
    );
    const incomingNameBuckets = bucketBy(
      incoming.filter((channel) => !matchedIncoming[channel.id] && !channel.tvgId),
      nameCategoryKey
    );
    current.forEach((channel) => {
      if (matchedCurrent[channel.id] || ambiguousCurrent[channel.id] || channel.tvgId) return;
      const key = nameCategoryKey(channel);
      const left = remainingNameBuckets[key] || [];
      const right = incomingNameBuckets[key] || [];
      if (left.length > 1 || right.length > 1) {
        ambiguous.push({
          currentId: channel.id,
          name: channel.name,
          tvgId: '',
          category: channel.categoryKey,
          reason: 'Duplicate channel name in the same category',
        });
        ambiguousCurrent[channel.id] = true;
        return;
      }
      unmatchedCurrent.push(channel);
    });

    const ambiguousIncoming = [];
    const ambiguousTvg = Object.create(null);
    ambiguous.forEach((item) => {
      if (item.tvgId) ambiguousTvg[item.tvgId] = true;
    });
    incoming.forEach((channel) => {
      if (matchedIncoming[channel.id]) return;
      if (channel.tvgId && ambiguousTvg[channel.tvgId]) {
        ambiguousIncoming.push({
          incomingId: channel.id,
          name: channel.name,
          tvgId: channel.tvgId,
          category: channel.categoryKey,
          reason: 'Incoming channel shares an ambiguous tvg-id',
        });
        matchedIncoming[channel.id] = true;
        delete unmatchedIncomingIndex[channel.id];
      }
    });

    const newChannels = incoming.filter((channel) => !matchedIncoming[channel.id]);
    const removedChannels = current.filter((channel) => !matchedCurrent[channel.id] && !ambiguousCurrent[channel.id]);

    return {
      matches,
      ambiguous,
      ambiguousIncoming,
      newChannels,
      removedChannels,
    };
  }

  function listChannel(channel) {
    return {
      id: channel.id,
      name: channel.name,
      category: channel.categoryKey,
      tvgId: channel.tvgId || '',
    };
  }

  function comparePlaylists(currentPlaylist, incomingPlaylist) {
    const matching = matchPlaylists(currentPlaylist, incomingPlaylist);
    const currentSet = Object.create(null);
    const incomingSet = Object.create(null);
    currentPlaylist.categories.forEach((category) => { currentSet[category.key] = true; });
    incomingPlaylist.categories.forEach((category) => { incomingSet[category.key] = true; });

    const updatedUrls = [];
    const updatedLogos = [];
    const updatedMetadata = [];
    const ignoredCategoryMoves = [];
    matching.matches.forEach((match) => {
      const current = currentPlaylist.channelsById[match.currentId];
      if (match.changes.url) updatedUrls.push(listChannel(current));
      if (match.changes.logo) updatedLogos.push(listChannel(current));
      if (match.changes.metadata) updatedMetadata.push(listChannel(current));
      if (match.changes.categoryChanged) ignoredCategoryMoves.push(listChannel(current));
    });

    const removedIds = Object.create(null);
    matching.removedChannels.forEach((channel) => {
      removedIds[channel.id] = true;
    });
    const projectedCategories = Object.create(null);
    currentPlaylist.categories.forEach((category) => {
      const kept = currentPlaylist.categoryOrders[category.key].filter((id) => !removedIds[id]);
      if (kept.length) projectedCategories[category.key] = true;
    });
    matching.newChannels.forEach((channel) => {
      projectedCategories[channel.categoryKey] = true;
    });

    const newCategories = Object.keys(projectedCategories).filter((key) => !currentSet[key]);
    const removedCategories = currentPlaylist.categories
      .map((category) => category.key)
      .filter((key) => !projectedCategories[key]);

    return {
      existingCount: currentPlaylist.channels.length,
      incomingCount: incomingPlaylist.channels.length,
      matchedCount: matching.matches.length,
      newChannels: matching.newChannels.map(listChannel),
      removedChannels: matching.removedChannels.map(listChannel),
      updatedUrls,
      updatedLogos,
      updatedMetadata,
      ignoredCategoryMoves,
      newCategories,
      removedCategories,
      ambiguous: matching.ambiguous.concat(matching.ambiguousIncoming),
      matching,
    };
  }

  function nextChannelId(playlist) {
    let maxId = 0;
    playlist.channels.forEach((channel) => {
      if (channel.id > maxId) maxId = channel.id;
    });
    return maxId + 1;
  }

  function rebuildSlots(previousSlots, categoryOrders, categories) {
    const remaining = Object.create(null);
    categories.forEach((category) => {
      remaining[category.key] = categoryOrders[category.key].length;
    });
    const slots = [];
    previousSlots.forEach((slot) => {
      if (remaining[slot.categoryKey] > 0) {
        const order = categoryOrders[slot.categoryKey];
        slots.push({
          categoryKey: slot.categoryKey,
          originalChannelId: order[order.length - remaining[slot.categoryKey]] || slot.originalChannelId,
        });
        remaining[slot.categoryKey] -= 1;
      }
    });
    categories.forEach((category) => {
      while (remaining[category.key] > 0) {
        const order = categoryOrders[category.key];
        slots.push({
          categoryKey: category.key,
          originalChannelId: order[order.length - remaining[category.key]],
        });
        remaining[category.key] -= 1;
      }
    });
    return slots;
  }

  function applyRefresh(currentPlaylist, incomingPlaylist, comparison) {
    const next = clonePlaylist(currentPlaylist);
    const matchByCurrent = Object.create(null);
    comparison.matching.matches.forEach((match) => {
      matchByCurrent[match.currentId] = match;
    });

    const removedIds = Object.create(null);
    comparison.matching.removedChannels.forEach((channel) => {
      removedIds[channel.id] = true;
    });

    next.channels = next.channels.filter((channel) => !removedIds[channel.id]);
    next.channelsById = Object.create(null);
    next.channels.forEach((channel) => {
      const match = matchByCurrent[channel.id];
      if (match) {
        applyProviderUpdate(channel, incomingPlaylist.channelsById[match.incomingId]);
      }
      next.channelsById[channel.id] = channel;
    });

    let newId = nextChannelId(currentPlaylist);
    const appendedByCategory = Object.create(null);
    comparison.matching.newChannels.forEach((incoming) => {
      const channel = cloneChannel(incoming);
      channel.id = newId;
      newId += 1;
      next.channels.push(channel);
      next.channelsById[channel.id] = channel;
      if (!appendedByCategory[channel.categoryKey]) appendedByCategory[channel.categoryKey] = [];
      appendedByCategory[channel.categoryKey].push(channel.id);
    });

    const nextOrders = Object.create(null);
    const nextCategories = [];
    currentPlaylist.categories.forEach((category) => {
      const kept = currentPlaylist.categoryOrders[category.key].filter((id) => next.channelsById[id] && !removedIds[id]);
      const appended = appendedByCategory[category.key] || [];
      if (kept.length === 0 && appended.length === 0) return;
      nextOrders[category.key] = kept.concat(appended);
      nextCategories.push({
        key: category.key,
        name: category.name,
        originalGroupTitle: category.originalGroupTitle,
        channelIds: nextOrders[category.key],
      });
      delete appendedByCategory[category.key];
    });

    incomingPlaylist.categories.forEach((category) => {
      if (nextOrders[category.key]) return;
      const appended = appendedByCategory[category.key] || [];
      if (!appended.length) return;
      nextOrders[category.key] = appended.slice();
      nextCategories.push({
        key: category.key,
        name: category.name,
        originalGroupTitle: category.originalGroupTitle,
        channelIds: nextOrders[category.key],
      });
    });

    next.categories = nextCategories;
    next.categoryOrders = nextOrders;
    next.slots = rebuildSlots(currentPlaylist.slots, nextOrders, nextCategories);
    next.preamble = incomingPlaylist.preamble.slice();
    next.epilogue = incomingPlaylist.epilogue.slice();
    next.newline = incomingPlaylist.newline;
    next.endsWithNewline = incomingPlaylist.endsWithNewline;
    next.warnings = incomingPlaylist.warnings.slice();
    next.errors = [];
    next.stats = {
      channelCount: next.channels.length,
      categoryCount: next.categories.length,
      warningCount: next.warnings.length,
      malformedCount: incomingPlaylist.stats.malformedCount || 0,
    };
    next.ok = true;
    return next;
  }

  function summarizeComparison(comparison) {
    return {
      existingChannels: comparison.existingCount,
      incomingChannels: comparison.incomingCount,
      matchedChannels: comparison.matchedCount,
      newChannels: comparison.newChannels.length,
      removedChannels: comparison.removedChannels.length,
      updatedUrls: comparison.updatedUrls.length,
      updatedLogos: comparison.updatedLogos.length,
      updatedMetadata: comparison.updatedMetadata.length,
      newCategories: comparison.newCategories.length,
      removedCategories: comparison.removedCategories.length,
      ambiguousMatches: comparison.ambiguous.length,
      ignoredCategoryMoves: comparison.ignoredCategoryMoves.length,
    };
  }

  function cloneOrders(categoryOrders) {
    const clone = Object.create(null);
    Object.keys(categoryOrders || {}).forEach((key) => {
      clone[key] = categoryOrders[key].slice();
    });
    return clone;
  }

  function captureEditorSnapshot(state) {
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
      originalOrders: cloneOrders(state.originalOrders),
      originalPlaylist: clonePlaylist(state.originalPlaylist),
      playlist: clonePlaylist(state.playlist),
    };
  }

  function restoreEditorSnapshot(state, snapshot) {
    state.fileName = snapshot.fileName;
    state.encoding = snapshot.encoding;
    state.hasBom = snapshot.hasBom;
    state.sourceType = snapshot.sourceType;
    state.selectedCategoryKey = snapshot.selectedCategoryKey;
    state.lastExportName = snapshot.lastExportName;
    state.lastRefreshAt = snapshot.lastRefreshAt || '';
    state.contentChanged = Boolean(snapshot.contentChanged);
    state.hasProviderUrl = Boolean(snapshot.hasProviderUrl);
    state.originalOrders = cloneOrders(snapshot.originalOrders);
    state.originalPlaylist = clonePlaylist(snapshot.originalPlaylist);
    state.playlist = clonePlaylist(snapshot.playlist);
  }

  const MAX_MALFORMED_RATIO = 0.1;
  const STREAM_URL = /^[a-z][a-z0-9+.-]*:\/\/\S/i;

  function isUsableChannel(channel) {
    return Boolean(channel.extinfLine) && STREAM_URL.test(String(channel.url || '').trim());
  }

  // Rejects responses that parse loosely but are not a usable channel list.
  function validateRemotePlaylist(playlist) {
    if (!playlist || !playlist.ok) {
      const first = playlist && playlist.errors && playlist.errors[0];
      return { ok: false, error: first ? first.message : 'The downloaded playlist is invalid.' };
    }
    const total = playlist.channels.length;
    if (!total) return { ok: false, error: 'The downloaded playlist contains no channels.' };
    let usable = 0;
    for (let i = 0; i < total; i += 1) {
      if (isUsableChannel(playlist.channels[i])) usable += 1;
    }
    if (!usable || (total - usable) / total > MAX_MALFORMED_RATIO) {
      return { ok: false, error: 'The downloaded playlist is malformed or incomplete.' };
    }
    return { ok: true };
  }

  // Duplicate entries are never matched one-to-one, so look for shared identity directly.
  function sharesChannel(currentPlaylist, incomingPlaylist) {
    const seen = new Set();
    const keys = (channel) => [channel.url ? 'u:' + channel.url : '', channel.tvgId ? 't:' + channel.tvgId : ''].filter(Boolean);
    currentPlaylist.channels.forEach((channel) => keys(channel).forEach((key) => seen.add(key)));
    return incomingPlaylist.channels.some((channel) => keys(channel).some((key) => seen.has(key)));
  }

  function validateRefresh(currentPlaylist, incomingPlaylist, comparison) {
    const checked = validateRemotePlaylist(incomingPlaylist);
    if (!checked.ok) return checked;
    if (currentPlaylist.channels.length && comparison.matchedCount === 0
      && !sharesChannel(currentPlaylist, incomingPlaylist)) {
      return {
        ok: false,
        error: 'None of the current channels were found in the downloaded playlist. The refresh was stopped to protect your playlist.',
      };
    }
    return { ok: true };
  }

  return {
    validateRemotePlaylist,
    validateRefresh,
    clonePlaylist,
    matchPlaylists,
    comparePlaylists,
    applyRefresh,
    summarizeComparison,
    captureEditorSnapshot,
    restoreEditorSnapshot,
    rewriteGroupTitleInLine,
  };
});
