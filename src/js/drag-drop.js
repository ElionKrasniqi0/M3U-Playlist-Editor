(function (root) {
  'use strict';

  function createDragDrop(options) {
    const viewport = options.viewport;
    const getRowHeight = options.getRowHeight;
    const getVisibleIds = options.getVisibleIds;
    const isEnabled = options.isEnabled;
    const getSelectedIds = options.getSelectedIds;
    const onDrop = options.onDrop;
    const indicator = options.indicator;

    let dragging = false;
    let dragIds = [];
    let dropIndex = -1;
    let startY = 0;

    function hideIndicator() {
      indicator.style.display = 'none';
    }

    function showIndicator(index) {
      const rowHeight = getRowHeight();
      const ids = getVisibleIds();
      const top = index * rowHeight - viewport.scrollTop;
      indicator.style.display = 'block';
      indicator.style.transform = 'translateY(' + top + 'px)';
      if (index >= ids.length) {
        indicator.style.transform = 'translateY(' + (ids.length * rowHeight - viewport.scrollTop) + 'px)';
      }
    }

    function indexFromEvent(event) {
      const rect = viewport.getBoundingClientRect();
      const y = event.clientY - rect.top + viewport.scrollTop;
      const rowHeight = getRowHeight();
      const ids = getVisibleIds();
      let index = Math.round(y / rowHeight);
      if (index < 0) index = 0;
      if (index > ids.length) index = ids.length;
      return index;
    }

    function autoScroll(event) {
      const rect = viewport.getBoundingClientRect();
      const edge = 36;
      if (event.clientY < rect.top + edge) viewport.scrollTop -= 18;
      else if (event.clientY > rect.bottom - edge) viewport.scrollTop += 18;
    }

    function onPointerDown(event) {
      if (!isEnabled()) return;
      const handle = event.target.closest('[data-drag-handle]');
      if (!handle) return;
      const row = handle.closest('[data-channel-id]');
      if (!row) return;
      event.preventDefault();
      const channelId = Number(row.getAttribute('data-channel-id'));
      const selected = getSelectedIds();
      dragIds = selected.indexOf(channelId) !== -1 ? selected.slice() : [channelId];
      dragging = true;
      startY = event.clientY;
      dropIndex = indexFromEvent(event);
      viewport.classList.add('is-dragging');
      handle.setPointerCapture(event.pointerId);
    }

    function onPointerMove(event) {
      if (!dragging) return;
      autoScroll(event);
      dropIndex = indexFromEvent(event);
      showIndicator(dropIndex);
    }

    function finish(event) {
      if (!dragging) return;
      dragging = false;
      viewport.classList.remove('is-dragging');
      hideIndicator();
      if (Math.abs(event.clientY - startY) < 3 && dropIndex !== -1) {
        dragIds = [];
        return;
      }
      const ids = dragIds.slice();
      const target = dropIndex;
      dragIds = [];
      dropIndex = -1;
      if (ids.length && target >= 0) onDrop(ids, target);
    }

    viewport.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);

    return {
      destroy() {
        viewport.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
      },
    };
  }

  root.M3UStudio = root.M3UStudio || {};
  root.M3UStudio.dragDrop = { createDragDrop };
})(typeof globalThis !== 'undefined' ? globalThis : this);
