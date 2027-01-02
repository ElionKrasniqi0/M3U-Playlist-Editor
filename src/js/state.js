(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.state = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createState() {
    return {
      fileName: '',
      encoding: 'utf8',
      hasBom: false,
      originalPlaylist: null,
      playlist: null,
      originalOrders: null,
      selectedCategoryKey: null,
      selectedChannelIds: [],
      lastSelectedChannelId: null,
      categoryQuery: '',
      channelQuery: '',
      dirty: false,
      lastExportName: '',
      sourceType: 'file',
      lastRefreshAt: '',
      contentChanged: false,
      hasProviderUrl: false,
    };
  }

  function clonePlaylist(parsed) {
    const channels = parsed.channels.map((channel) => ({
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
    }));
    const channelsById = Object.create(null);
    channels.forEach((channel) => {
      channelsById[channel.id] = channel;
    });
    const categoryOrders = Object.create(null);
    const categories = parsed.categories.map((category) => {
      const channelIds = parsed.categoryOrders[category.key].slice();
      categoryOrders[category.key] = channelIds;
      return {
        key: category.key,
        name: category.name,
        originalGroupTitle: category.originalGroupTitle,
        channelIds,
      };
    });
    return {
      ok: parsed.ok,
      newline: parsed.newline,
      endsWithNewline: parsed.endsWithNewline,
      preamble: parsed.preamble.slice(),
      epilogue: parsed.epilogue.slice(),
      channels,
      channelsById,
      categories,
      categoryOrders,
      slots: parsed.slots.map((slot) => ({
        categoryKey: slot.categoryKey,
        originalChannelId: slot.originalChannelId,
      })),
      warnings: parsed.warnings.slice(),
      errors: parsed.errors.slice(),
      stats: Object.assign({}, parsed.stats),
    };
  }

  return {
    createState,
    clonePlaylist,
  };
});
