(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.search = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function normalize(value) {
    return String(value || '').toLocaleLowerCase();
  }

  function filterCategories(categories, query) {
    const needle = normalize(query).trim();
    if (!needle) return categories.slice();
    return categories.filter((category) => normalize(category.name).indexOf(needle) !== -1);
  }

  function channelMatches(channel, needle) {
    if (!needle) return true;
    if (normalize(channel.name).indexOf(needle) !== -1) return true;
    if (normalize(channel.tvgId).indexOf(needle) !== -1) return true;
    if (normalize(channel.tvgName).indexOf(needle) !== -1) return true;
    return false;
  }

  function filterChannelIds(playlist, channelIds, query) {
    const needle = normalize(query).trim();
    if (!needle) return channelIds.slice();
    const result = [];
    for (let i = 0; i < channelIds.length; i += 1) {
      const channel = playlist.channelsById[channelIds[i]];
      if (channel && channelMatches(channel, needle)) result.push(channel.id);
    }
    return result;
  }

  return {
    normalize,
    filterCategories,
    filterChannelIds,
    channelMatches,
  };
});
