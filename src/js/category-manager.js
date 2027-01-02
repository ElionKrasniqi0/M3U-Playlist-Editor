(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.categoryManager = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ALL_CATEGORIES_KEY = '__all_categories__';

  function listCategories(playlist) {
    return playlist.categories.map((category) => ({
      key: category.key,
      name: category.name,
      originalGroupTitle: category.originalGroupTitle,
      count: playlist.categoryOrders[category.key].length,
    }));
  }

  function getCategoryChannelIds(playlist, categoryKey) {
    if (categoryKey === ALL_CATEGORIES_KEY) {
      const ids = [];
      for (let c = 0; c < playlist.categories.length; c += 1) {
        const key = playlist.categories[c].key;
        const order = playlist.categoryOrders[key];
        for (let i = 0; i < order.length; i += 1) ids.push(order[i]);
      }
      return ids;
    }
    return (playlist.categoryOrders[categoryKey] || []).slice();
  }

  function getCategory(playlist, categoryKey) {
    if (categoryKey === ALL_CATEGORIES_KEY) {
      return {
        key: ALL_CATEGORIES_KEY,
        name: 'All Categories',
        count: playlist.channels.length,
      };
    }
    const found = playlist.categories.find((category) => category.key === categoryKey);
    if (!found) return null;
    return {
      key: found.key,
      name: found.name,
      originalGroupTitle: found.originalGroupTitle,
      count: playlist.categoryOrders[found.key].length,
    };
  }

  function canReorder(categoryKey) {
    return Boolean(categoryKey) && categoryKey !== ALL_CATEGORIES_KEY;
  }

  return {
    ALL_CATEGORIES_KEY,
    listCategories,
    getCategoryChannelIds,
    getCategory,
    canReorder,
  };
});
