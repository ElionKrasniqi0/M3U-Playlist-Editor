(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.channelManager = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function uniquePreserveOrder(ids) {
    const seen = Object.create(null);
    const result = [];
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      if (!seen[id]) {
        seen[id] = true;
        result.push(id);
      }
    }
    return result;
  }

  function assertPermutation(original, next) {
    if (original.length !== next.length) return false;
    const counts = Object.create(null);
    for (let i = 0; i < original.length; i += 1) {
      counts[original[i]] = (counts[original[i]] || 0) + 1;
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!counts[next[i]]) return false;
      counts[next[i]] -= 1;
    }
    return true;
  }

  function moveIdsToIndex(order, movingIds, targetIndex) {
    const moving = uniquePreserveOrder(movingIds).filter((id) => order.indexOf(id) !== -1);
    if (moving.length === 0) return order.slice();

    const movingSet = Object.create(null);
    for (let i = 0; i < moving.length; i += 1) movingSet[moving[i]] = true;

    const remaining = [];
    let removedBeforeTarget = 0;
    for (let i = 0; i < order.length; i += 1) {
      if (movingSet[order[i]]) {
        if (i < targetIndex) removedBeforeTarget += 1;
      } else {
        remaining.push(order[i]);
      }
    }

    let insertAt = targetIndex - removedBeforeTarget;
    if (insertAt < 0) insertAt = 0;
    if (insertAt > remaining.length) insertAt = remaining.length;

    const next = remaining.slice();
    next.splice.apply(next, [insertAt, 0].concat(moving));
    return next;
  }

  function moveUp(order, selectedIds) {
    const selected = uniquePreserveOrder(selectedIds)
      .map((id) => ({ id, index: order.indexOf(id) }))
      .filter((item) => item.index !== -1)
      .sort((a, b) => a.index - b.index);
    if (selected.length === 0) return order.slice();
    if (selected[0].index === 0) return order.slice();

    const next = order.slice();
    for (let i = 0; i < selected.length; i += 1) {
      const currentIndex = next.indexOf(selected[i].id);
      if (currentIndex > 0 && next[currentIndex - 1] !== selected[i].id) {
        const swapWith = next[currentIndex - 1];
        const selectedSet = Object.create(null);
        for (let s = 0; s < selected.length; s += 1) selectedSet[selected[s].id] = true;
        if (!selectedSet[swapWith]) {
          next[currentIndex - 1] = selected[i].id;
          next[currentIndex] = swapWith;
        }
      }
    }
    return next;
  }

  function moveDown(order, selectedIds) {
    const selected = uniquePreserveOrder(selectedIds)
      .map((id) => ({ id, index: order.indexOf(id) }))
      .filter((item) => item.index !== -1)
      .sort((a, b) => b.index - a.index);
    if (selected.length === 0) return order.slice();
    if (selected[0].index === order.length - 1) return order.slice();

    const next = order.slice();
    const selectedSet = Object.create(null);
    for (let s = 0; s < selected.length; s += 1) selectedSet[selected[s].id] = true;

    for (let i = 0; i < selected.length; i += 1) {
      const currentIndex = next.indexOf(selected[i].id);
      if (currentIndex < next.length - 1 && !selectedSet[next[currentIndex + 1]]) {
        const swapWith = next[currentIndex + 1];
        next[currentIndex + 1] = selected[i].id;
        next[currentIndex] = swapWith;
      }
    }
    return next;
  }

  function moveToPosition(order, selectedIds, position) {
    const target = Number(position);
    if (!Number.isInteger(target) || target < 1 || target > order.length) {
      return { ok: false, order: order.slice(), error: 'Position must be a whole number inside the current category.' };
    }
    const next = moveIdsToIndex(order, selectedIds, target - 1);
    return { ok: true, order: next };
  }

  function applyCategoryOrder(playlist, categoryKey, nextOrder) {
    const current = playlist.categoryOrders[categoryKey];
    if (!current) {
      return { ok: false, error: 'The selected category does not exist.' };
    }
    if (!assertPermutation(current, nextOrder)) {
      return { ok: false, error: 'The new order must contain the same channels as the category.' };
    }
    for (let i = 0; i < nextOrder.length; i += 1) {
      const channel = playlist.channelsById[nextOrder[i]];
      if (!channel || channel.categoryKey !== categoryKey) {
        return { ok: false, error: 'Channels cannot be moved into another category.' };
      }
    }
    playlist.categoryOrders[categoryKey] = nextOrder.slice();
    const category = playlist.categories.find((item) => item.key === categoryKey);
    if (category) category.channelIds = playlist.categoryOrders[categoryKey];
    return { ok: true, before: current.slice(), after: nextOrder.slice() };
  }

  function ordersEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function playlistIsDirty(playlist, originalOrders) {
    const keys = Object.keys(playlist.categoryOrders);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (!ordersEqual(playlist.categoryOrders[key], originalOrders[key] || [])) return true;
    }
    return false;
  }

  return {
    uniquePreserveOrder,
    assertPermutation,
    moveIdsToIndex,
    moveUp,
    moveDown,
    moveToPosition,
    applyCategoryOrder,
    ordersEqual,
    playlistIsDirty,
  };
});
