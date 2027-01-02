(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.versions = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function getRefresh() {
    if (typeof module === 'object' && module.exports) return require('./refresh');
    return root.M3UStudio.refresh;
  }

  function getSessionCodec() {
    if (typeof module === 'object' && module.exports) return require('./session');
    return root.M3UStudio.sessionCodec;
  }

  function sanitizeNote(value) {
    return String(value || '')
      .replace(/https?:\/\/\S+/gi, '[redacted-url]')
      .replace(/(username|password|passwd|token|auth|pwd|secret|credential)\s*[:=]\s*\S+/gi, '$1=[redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
  }

  // Covers every raw line, the line endings, the layout, and the order. JSON encoding keeps
  // field boundaries unambiguous. Internal channel IDs are left out.
  function fingerprintParts(playlist) {
    const p = getSessionCodec().revivePlaylist(playlist);
    const position = new Map();
    const channels = p.channels.map((channel, index) => {
      position.set(String(channel.id), index);
      const attributes = Object.keys(channel.attributes).sort().map((key) => [key, channel.attributes[key]]);
      return [
        channel.rawLines, channel.extinfLine, channel.url, channel.name, channel.tvgId, channel.tvgName,
        channel.tvgLogo, channel.groupTitle, channel.hasGroupTitle, channel.categoryKey, channel.duration, attributes,
      ];
    });
    const categories = p.categories.map((category) => [
      category.key, category.name, category.originalGroupTitle == null ? null : category.originalGroupTitle,
      p.categoryOrders[category.key].map((id) => position.get(String(id))),
    ]);
    return [p.newline, p.endsWithNewline, p.preamble, p.epilogue, channels, categories, p.slots.map((slot) => slot.categoryKey)];
  }

  function fingerprintPlaylist(playlist) {
    if (!playlist || !playlist.channels) return '';
    return JSON.stringify(['v2', fingerprintParts(playlist)]);
  }

  function fingerprintSnapshot(snapshot) {
    if (!snapshot || !snapshot.workingPlaylist) return '';
    return JSON.stringify([
      'v2', snapshot.encoding || 'utf8', Boolean(snapshot.hasBom), fingerprintParts(snapshot.workingPlaylist),
    ]);
  }

  function listChannel(channel) {
    return {
      id: channel.id,
      name: channel.name,
      category: channel.categoryKey,
      tvgId: channel.tvgId || '',
    };
  }

  function comparePlaylists(leftPlaylist, rightPlaylist) {
    const refresh = getRefresh();
    const matching = refresh.matchPlaylists(leftPlaylist, rightPlaylist);
    const addedChannels = matching.newChannels.map(listChannel);
    const removedChannels = matching.removedChannels.map(listChannel);
    const changedUrls = [];
    const changedLogos = [];
    const changedMetadata = [];
    const changedCategories = [];
    const matchByLeft = Object.create(null);
    matching.matches.forEach((match) => {
      matchByLeft[match.currentId] = match;
      const left = leftPlaylist.channelsById[match.currentId];
      const right = rightPlaylist.channelsById[match.incomingId];
      if (left.url !== right.url) changedUrls.push(listChannel(right));
      if (left.tvgLogo !== right.tvgLogo) changedLogos.push(listChannel(right));
      if (left.extinfLine !== right.extinfLine || left.name !== right.name || left.tvgId !== right.tvgId) {
        changedMetadata.push(listChannel(right));
      }
      if (left.categoryKey !== right.categoryKey) changedCategories.push(listChannel(right));
    });

    const changedOrdering = [];
    leftPlaylist.categories.forEach((category) => {
      const leftOrder = leftPlaylist.categoryOrders[category.key] || [];
      const mapped = [];
      leftOrder.forEach((id) => {
        const match = matchByLeft[id];
        if (match) mapped.push(match.incomingId);
      });
      const rightCategory = rightPlaylist.categories.find((item) => item.key === category.key);
      if (!rightCategory) return;
      const rightOrder = (rightPlaylist.categoryOrders[category.key] || []).filter((id) => mapped.indexOf(id) !== -1);
      if (mapped.join(',') !== rightOrder.join(',')) {
        changedOrdering.push({
          category: category.key,
          leftCount: mapped.length,
          rightCount: rightOrder.length,
        });
      }
    });

    return {
      addedChannels,
      removedChannels,
      changedUrls,
      changedLogos,
      changedMetadata,
      changedCategories,
      changedOrdering,
      ambiguous: matching.ambiguous.concat(matching.ambiguousIncoming || []),
      leftCount: leftPlaylist.channels.length,
      rightCount: rightPlaylist.channels.length,
      matchedCount: matching.matches.length,
    };
  }

  function summarizeComparison(comparison) {
    return {
      addedChannels: comparison.addedChannels.length,
      removedChannels: comparison.removedChannels.length,
      changedUrls: comparison.changedUrls.length,
      changedLogos: comparison.changedLogos.length,
      changedMetadata: comparison.changedMetadata.length,
      changedCategories: comparison.changedCategories.length,
      changedOrdering: comparison.changedOrdering.length,
      ambiguous: comparison.ambiguous.length,
      leftCount: comparison.leftCount,
      rightCount: comparison.rightCount,
      matchedCount: comparison.matchedCount,
    };
  }

  function compareSnapshots(leftSnapshot, rightSnapshot) {
    const codec = getSessionCodec();
    const left = codec.revivePlaylist(leftSnapshot.workingPlaylist || leftSnapshot.playlist);
    const right = codec.revivePlaylist(rightSnapshot.workingPlaylist || rightSnapshot.playlist);
    return comparePlaylists(left, right);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  return {
    escapeHtml,
    sanitizeNote,
    fingerprintPlaylist,
    fingerprintSnapshot,
    comparePlaylists,
    compareSnapshots,
    summarizeComparison,
  };
});
