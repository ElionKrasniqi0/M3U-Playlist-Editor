(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.exporter = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function buildExportChannelIds(playlist) {
    const pointers = Object.create(null);
    const keys = Object.keys(playlist.categoryOrders);
    for (let i = 0; i < keys.length; i += 1) {
      pointers[keys[i]] = 0;
    }

    const ids = [];
    for (let s = 0; s < playlist.slots.length; s += 1) {
      const slot = playlist.slots[s];
      const order = playlist.categoryOrders[slot.categoryKey];
      const pointer = pointers[slot.categoryKey];
      if (!order || pointer >= order.length) {
        throw new Error('Export failed because a category order is incomplete.');
      }
      ids.push(order[pointer]);
      pointers[slot.categoryKey] = pointer + 1;
    }
    return ids;
  }

  function exportPlaylist(playlist) {
    const ids = buildExportChannelIds(playlist);
    const lines = playlist.preamble.slice();
    for (let i = 0; i < ids.length; i += 1) {
      const channel = playlist.channelsById[ids[i]];
      if (!channel) {
        throw new Error('Export failed because a channel record is missing.');
      }
      for (let r = 0; r < channel.rawLines.length; r += 1) {
        lines.push(channel.rawLines[r]);
      }
    }
    for (let e = 0; e < playlist.epilogue.length; e += 1) {
      lines.push(playlist.epilogue[e]);
    }

    let text = lines.join(playlist.newline);
    if (playlist.endsWithNewline) text += playlist.newline;
    return {
      text,
      channelIds: ids,
      channelCount: ids.length,
    };
  }

  function categorySequence(playlist, channelIds) {
    const sequence = [];
    for (let i = 0; i < channelIds.length; i += 1) {
      sequence.push(playlist.channelsById[channelIds[i]].categoryKey);
    }
    return sequence;
  }

  function channelsInCategory(playlist, channelIds, categoryKey) {
    const result = [];
    for (let i = 0; i < channelIds.length; i += 1) {
      const channel = playlist.channelsById[channelIds[i]];
      if (channel.categoryKey === categoryKey) result.push(channel.id);
    }
    return result;
  }

  return {
    exportPlaylist,
    buildExportChannelIds,
    categorySequence,
    channelsInCategory,
  };
});
