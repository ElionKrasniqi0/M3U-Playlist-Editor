(function () {
  'use strict';

  const parser = window.M3UStudio.parser;
  const exporter = window.M3UStudio.exporter;
  const stateApi = window.M3UStudio.state;
  const categoryManager = window.M3UStudio.categoryManager;
  const channelManager = window.M3UStudio.channelManager;
  const historyApi = window.M3UStudio.history;
  const searchApi = window.M3UStudio.search;
  const validation = window.M3UStudio.validation;
  const notifications = window.M3UStudio.notifications;
  const dragDropApi = window.M3UStudio.dragDrop;
  const sessionCodec = window.M3UStudio.sessionCodec;
  const refreshApi = window.M3UStudio.refresh;
  const versionsApi = window.M3UStudio.versions;
  const clearApi = window.M3UStudio.clearPlaylist;

  const ROW_HEIGHT = 52;
  const OVERSCAN = 8;

  const state = stateApi.createState();
  const history = historyApi.createHistory(250);

  const els = {
    importBtn: document.getElementById('btn-import'),
    importSideBtn: document.getElementById('btn-import-side'),
    importUrlBtn: document.getElementById('btn-import-url'),
    importUrlSideBtn: document.getElementById('btn-import-url-side'),
    refreshUrlBtn: document.getElementById('btn-refresh-url'),
    refreshUrlSideBtn: document.getElementById('btn-refresh-url-side'),
    restoreRefreshBtn: document.getElementById('btn-restore-refresh'),
    refreshStatus: document.getElementById('refresh-status'),
    refreshPreviewOverlay: document.getElementById('refresh-preview-overlay'),
    refreshPreviewBody: document.getElementById('refresh-preview-body'),
    closeRefreshPreviewBtn: document.getElementById('btn-close-refresh-preview'),
    cancelRefreshBtn: document.getElementById('btn-cancel-refresh'),
    applyRefreshBtn: document.getElementById('btn-apply-refresh'),
    urlImportOverlay: document.getElementById('url-import-overlay'),
    urlImportInput: document.getElementById('url-import-input'),
    confirmUrlImportBtn: document.getElementById('btn-confirm-url-import'),
    cancelUrlImportBtn: document.getElementById('btn-cancel-url-import'),
    closeUrlImportBtn: document.getElementById('btn-close-url-import'),
    searchFocusBtn: document.getElementById('btn-search-focus'),
    undoBtn: document.getElementById('btn-undo'),
    redoBtn: document.getElementById('btn-redo'),
    saveBtn: document.getElementById('btn-save'),
    exportBtn: document.getElementById('btn-export'),
    exportM3u8Btn: document.getElementById('btn-export-m3u8'),
    createLinkBtn: document.getElementById('btn-create-link'),
    startServerBtn: document.getElementById('btn-start-server'),
    stopServerBtn: document.getElementById('btn-stop-server'),
    copyLinkBtn: document.getElementById('btn-copy-link'),
    allowLan: document.getElementById('allow-lan'),
    serverStatus: document.getElementById('server-status'),
    serverUrl: document.getElementById('server-url'),
    serverDiagnostics: document.getElementById('server-diagnostics'),
    clearPlaylistBtn: document.getElementById('btn-clear-playlist'),
    versionsBtn: document.getElementById('btn-versions'),
    versionsSideBtn: document.getElementById('btn-versions-side'),
    versionsOverlay: document.getElementById('versions-overlay'),
    closeVersionsBtn: document.getElementById('btn-close-versions'),
    versionList: document.getElementById('version-list'),
    versionDetail: document.getElementById('version-detail'),
    createVersionBtn: document.getElementById('btn-create-version'),
    createBackupBtn: document.getElementById('btn-create-backup'),
    compareVersionsBtn: document.getElementById('btn-compare-versions'),
    compareLeft: document.getElementById('compare-left'),
    compareRight: document.getElementById('compare-right'),
    versionNoteOverlay: document.getElementById('version-note-overlay'),
    versionNoteTitle: document.getElementById('version-note-title'),
    versionNoteInput: document.getElementById('version-note-input'),
    confirmVersionNoteBtn: document.getElementById('btn-confirm-version-note'),
    cancelVersionNoteBtn: document.getElementById('btn-cancel-version-note'),
    closeVersionNoteBtn: document.getElementById('btn-close-version-note'),
    confirmOverlay: document.getElementById('confirm-overlay'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmMessage: document.getElementById('confirm-message'),
    confirmYesBtn: document.getElementById('btn-confirm-yes'),
    confirmNoBtn: document.getElementById('btn-confirm-no'),
    autoVersionSnapshots: document.getElementById('auto-version-snapshots'),
    maxVersionsInput: document.getElementById('max-versions-input'),
    manualVersionBtn: document.getElementById('btn-manual-version'),
    restorePreviousVersionBtn: document.getElementById('btn-restore-previous-version'),
    settingsBtn: document.getElementById('btn-settings'),
    closeSettingsBtn: document.getElementById('btn-close-settings'),
    closeReportBtn: document.getElementById('btn-close-report'),
    categorySearch: document.getElementById('category-search'),
    clearCategorySearch: document.getElementById('clear-category-search'),
    channelSearch: document.getElementById('channel-search'),
    clearChannelSearch: document.getElementById('clear-channel-search'),
    categoryList: document.getElementById('category-list'),
    categoryCount: document.getElementById('category-count'),
    categoryTitle: document.getElementById('category-title'),
    categorySubtitle: document.getElementById('category-subtitle'),
    channelSearchInput: document.getElementById('channel-search'),
    moveUpBtn: document.getElementById('btn-move-up'),
    moveDownBtn: document.getElementById('btn-move-down'),
    movePositionBtn: document.getElementById('btn-move-position'),
    positionInput: document.getElementById('position-input'),
    clearSelectionBtn: document.getElementById('btn-clear-selection'),
    viewport: document.getElementById('channel-viewport'),
    spacer: document.getElementById('channel-spacer'),
    windowEl: document.getElementById('channel-window'),
    dropIndicator: document.getElementById('drop-indicator'),
    emptyState: document.getElementById('empty-state'),
    statusText: document.getElementById('status-text'),
    statusSelection: document.getElementById('status-selection'),
    statFile: document.getElementById('stat-file'),
    statChannels: document.getElementById('stat-channels'),
    statCategories: document.getElementById('stat-categories'),
    dirtyIndicator: document.getElementById('dirty-indicator'),
    saveStatus: document.getElementById('save-status'),
    autoSaveEnabled: document.getElementById('autosave-enabled'),
    saveSessionBtn: document.getElementById('btn-save-session'),
    restoreSessionBtn: document.getElementById('btn-restore-session'),
    clearSessionBtn: document.getElementById('btn-clear-session'),
    progressOverlay: document.getElementById('progress-overlay'),
    progressTitle: document.getElementById('progress-title'),
    progressDetail: document.getElementById('progress-detail'),
    settingsOverlay: document.getElementById('settings-overlay'),
    reportOverlay: document.getElementById('report-overlay'),
    reportBody: document.getElementById('report-body'),
    titlebarMeta: document.getElementById('titlebar-meta'),
  };

  let visibleChannelIds = [];
  let renderQueued = false;
  let autoSaveEnabled = true;
  let autoSaveTimer = null;
  let saveInFlight = null;
  let refreshInProgress = false;
  let pendingRefresh = null;
  let hasRefreshBackup = false;
  let autoVersionSnapshots = true;
  let maxVersions = 20;
  let versionNoteResolver = null;
  let confirmResolver = null;
  let cachedVersions = [];
  let sessionCleared = false;
  let clearInProgress = false;
  let startupRecovery = null;

  function showProgress(title, detail) {
    els.progressTitle.textContent = title;
    els.progressDetail.textContent = detail;
    els.progressOverlay.classList.remove('hidden');
  }

  function hideProgress() {
    els.progressOverlay.classList.add('hidden');
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function hashColor(value) {
    let hash = 0;
    const text = String(value || '');
    for (let i = 0; i < text.length; i += 1) {
      hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    }
    const hue = hash % 360;
    return 'hsl(' + hue + ' 55% 42%)';
  }

  function initials(name) {
    const parts = String(name || 'CH').trim().split(/\s+/).slice(0, 2);
    return parts.map((part) => part.charAt(0).toUpperCase()).join('') || 'CH';
  }

  function currentCategoryIds() {
    if (!state.playlist || !state.selectedCategoryKey) return [];
    return categoryManager.getCategoryChannelIds(state.playlist, state.selectedCategoryKey);
  }

  function reorderEnabled() {
    return Boolean(
      state.playlist &&
      categoryManager.canReorder(state.selectedCategoryKey) &&
      !state.channelQuery.trim()
    );
  }

  function setDirtyFlag() {
    state.dirty = Boolean(state.playlist && (
      state.contentChanged || channelManager.playlistIsDirty(state.playlist, state.originalOrders)
    ));
    els.dirtyIndicator.classList.toggle('hidden', !state.dirty);
    if (window.m3uStudio) window.m3uStudio.setDirty(state.dirty);
  }

  function updateToolbar() {
    const loaded = Boolean(state.playlist);
    els.undoBtn.disabled = !historyApi.canUndo(history);
    els.redoBtn.disabled = !historyApi.canRedo(history);
    // The main process enforces this too. Empty playlists are never exported.
    const canExport = loaded && state.playlist.channels.length > 0;
    els.saveBtn.disabled = !canExport;
    els.clearPlaylistBtn.disabled = !clearApi.canClear(state) || refreshInProgress || clearInProgress;
    els.exportBtn.disabled = !canExport;
    els.exportM3u8Btn.disabled = !canExport;
    els.createLinkBtn.disabled = !loaded;
    els.channelSearch.disabled = !loaded;
    const canRefresh = loaded && state.hasProviderUrl && !refreshInProgress;
    els.refreshUrlBtn.disabled = !canRefresh;
    els.refreshUrlSideBtn.disabled = !canRefresh;
    els.restoreRefreshBtn.disabled = !hasRefreshBackup;
    const canMove = loaded && reorderEnabled() && state.selectedChannelIds.length > 0;
    els.moveUpBtn.disabled = !canMove;
    els.moveDownBtn.disabled = !canMove;
    els.movePositionBtn.disabled = !canMove;
    els.positionInput.disabled = !canMove;
    els.clearSelectionBtn.disabled = state.selectedChannelIds.length === 0;
  }

  function updateStats() {
    if (!state.playlist) {
      els.statFile.textContent = 'No playlist loaded';
      els.statChannels.textContent = '0 channels';
      els.statCategories.textContent = '0 categories';
      els.titlebarMeta.textContent = 'Offline playlist editor';
      els.refreshStatus.textContent = 'No URL refresh yet';
      return;
    }
    els.statFile.textContent = state.fileName;
    els.statChannels.textContent = state.playlist.stats.channelCount.toLocaleString() + ' channels';
    els.statCategories.textContent = state.playlist.stats.categoryCount.toLocaleString() + ' categories';
    els.titlebarMeta.textContent = state.fileName + ' · local only';
    els.refreshStatus.textContent = state.lastRefreshAt
      ? 'Last refresh: ' + new Date(state.lastRefreshAt).toLocaleString()
      : (state.hasProviderUrl ? 'URL playlist ready to refresh' : 'Local playlist');
  }

  function renderCategories() {
    els.categoryList.innerHTML = '';
    if (!state.playlist) {
      els.categoryCount.textContent = '0';
      return;
    }

    const categories = searchApi.filterCategories(categoryManager.listCategories(state.playlist), state.categoryQuery);
    els.categoryCount.textContent = String(state.playlist.categories.length);

    const allButton = document.createElement('button');
    allButton.type = 'button';
    allButton.className = 'category-item' + (state.selectedCategoryKey === categoryManager.ALL_CATEGORIES_KEY ? ' active' : '');
    allButton.innerHTML = '<span>All Categories</span><span>' + state.playlist.channels.length.toLocaleString() + '</span>';
    allButton.addEventListener('click', () => selectCategory(categoryManager.ALL_CATEGORIES_KEY));
    els.categoryList.appendChild(allButton);

    categories.forEach((category) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'category-item' + (state.selectedCategoryKey === category.key ? ' active' : '');
      button.innerHTML = '<span></span><span></span>';
      button.children[0].textContent = category.name;
      button.children[1].textContent = category.count.toLocaleString();
      button.addEventListener('click', () => selectCategory(category.key));
      els.categoryList.appendChild(button);
    });
  }

  function selectCategory(categoryKey) {
    state.selectedCategoryKey = categoryKey;
    state.selectedChannelIds = [];
    state.lastSelectedChannelId = null;
    renderCategories();
    renderChannelPanel();
  }

  function renderChannelPanel() {
    if (!state.playlist || !state.selectedCategoryKey) {
      els.categoryTitle.textContent = 'Select a category';
      els.categorySubtitle.textContent = 'Import a playlist to begin reordering channels.';
      visibleChannelIds = [];
      els.emptyState.classList.remove('hidden');
      els.emptyState.innerHTML = '<h3>No playlist loaded.</h3> <p>Import your M3U or M3U8 file to get started.</p>';
      els.spacer.style.height = '0px';
      els.windowEl.innerHTML = '';
      updateToolbar();
      return;
    }

    const category = categoryManager.getCategory(state.playlist, state.selectedCategoryKey);
    const ids = currentCategoryIds();
    visibleChannelIds = searchApi.filterChannelIds(state.playlist, ids, state.channelQuery);
    els.categoryTitle.textContent = category.name;
    els.categorySubtitle.textContent = visibleChannelIds.length.toLocaleString() + ' of ' + ids.length.toLocaleString() + ' channels';
    if (!reorderEnabled() && categoryManager.canReorder(state.selectedCategoryKey) && state.channelQuery.trim()) {
      els.categorySubtitle.textContent += ' · clear search to reorder';
    } else if (!categoryManager.canReorder(state.selectedCategoryKey) && !clearApi.isCleared(state, history)) {
      els.categorySubtitle.textContent += ' · choose a category to reorder';
    }

    if (visibleChannelIds.length === 0) {
      els.emptyState.classList.remove('hidden');
      els.emptyState.innerHTML = clearApi.isCleared(state, history)
        ? '<h3>Playlist cleared</h3><p>Use Undo to bring the channels back, or restore the backup from Version History.</p>'
        : '<h3>No channels to display</h3><p>This category is empty or no channels match the current search.</p>';
    } else {
      els.emptyState.classList.add('hidden');
    }

    els.spacer.style.height = visibleChannelIds.length * ROW_HEIGHT + 'px';
    els.positionInput.max = String(ids.length || 1);
    queueRenderRows();
    updateToolbar();
    updateSelectionStatus();
  }

  function queueRenderRows() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderVisibleRows();
    });
  }

  function renderVisibleRows() {
    const scrollTop = els.viewport.scrollTop;
    const viewportHeight = els.viewport.clientHeight;
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const end = Math.min(visibleChannelIds.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
    els.windowEl.style.transform = 'translateY(' + start * ROW_HEIGHT + 'px)';
    const fragment = document.createDocumentFragment();
    const selected = Object.create(null);
    state.selectedChannelIds.forEach((id) => {
      selected[id] = true;
    });
    const categoryOrder = currentCategoryIds();

    for (let i = start; i < end; i += 1) {
      const channelId = visibleChannelIds[i];
      const channel = state.playlist.channelsById[channelId];
      const position = categoryOrder.indexOf(channelId) + 1;
      const row = document.createElement('div');
      row.className = 'channel-row' + (selected[channelId] ? ' selected' : '');
      row.setAttribute('data-channel-id', String(channelId));
      row.innerHTML =
        '<button class="drag-handle" data-drag-handle type="button" aria-label="Drag to reorder">⋮⋮</button>' +
        '<span class="muted-cell"></span>' +
        '<span class="logo-fallback"></span>' +
        '<span class="channel-name"></span>' +
        '<span class="muted-cell"></span>' +
        '<span class="muted-cell"></span>' +
        '<span class="status-unknown">Unknown</span>';
      row.children[1].textContent = String(position);
      row.children[2].textContent = initials(channel.name);
      row.children[2].style.background = hashColor(channel.name + channel.tvgId);
      row.children[3].textContent = channel.name;
      row.children[4].textContent = channel.tvgId || '—';
      row.children[5].textContent = parser.displayCategoryName(channel.categoryKey);
      row.addEventListener('click', (event) => onChannelClick(event, channelId, i));
      fragment.appendChild(row);
    }
    els.windowEl.innerHTML = '';
    els.windowEl.appendChild(fragment);
  }

  function onChannelClick(event, channelId, visibleIndex) {
    if (event.target.closest('[data-drag-handle]')) return;
    const ids = visibleChannelIds;
    if (event.shiftKey && state.lastSelectedChannelId) {
      const lastIndex = ids.indexOf(state.lastSelectedChannelId);
      const from = Math.min(lastIndex, visibleIndex);
      const to = Math.max(lastIndex, visibleIndex);
      state.selectedChannelIds = ids.slice(from, to + 1);
    } else if (event.ctrlKey || event.metaKey) {
      const existing = state.selectedChannelIds.indexOf(channelId);
      if (existing === -1) state.selectedChannelIds.push(channelId);
      else state.selectedChannelIds.splice(existing, 1);
      state.lastSelectedChannelId = channelId;
    } else {
      state.selectedChannelIds = [channelId];
      state.lastSelectedChannelId = channelId;
    }
    const categoryOrder = currentCategoryIds();
    const position = categoryOrder.indexOf(channelId) + 1;
    if (position > 0) els.positionInput.value = String(position);
    queueRenderRows();
    updateToolbar();
    updateSelectionStatus();
  }

  function updateSelectionStatus() {
    if (state.selectedChannelIds.length === 0) {
      els.statusSelection.textContent = 'No channel selected';
      return;
    }
    els.statusSelection.textContent = state.selectedChannelIds.length + ' selected';
  }

  function applyReorder(nextOrder, label) {
    if (!reorderEnabled()) {
      notifications.warning('Select a single category and clear channel search before reordering.');
      return;
    }
    const before = state.playlist.categoryOrders[state.selectedCategoryKey].slice();
    if (channelManager.ordersEqual(before, nextOrder)) return;
    const result = channelManager.applyCategoryOrder(state.playlist, state.selectedCategoryKey, nextOrder);
    if (!result.ok) {
      notifications.error(result.error);
      return;
    }
    historyApi.push(history, {
      categoryKey: state.selectedCategoryKey,
      before: result.before,
      after: result.after,
      label,
    });
    setDirtyFlag();
    renderCategories();
    renderChannelPanel();
    els.statusText.textContent = label + '. Only this category order changed.';
    scheduleAutoSave();
  }

  function selectedIdsInCategoryOrder() {
    const order = currentCategoryIds();
    return order.filter((id) => state.selectedChannelIds.indexOf(id) !== -1);
  }

  function applyImportedPlaylist(text, meta) {
    const parsed = parser.parsePlaylist(text);
    if (!parsed.ok) {
      return { ok: false, error: parsed.errors[0] ? parsed.errors[0].message : 'The playlist could not be parsed.' };
    }
    state.fileName = meta.fileName || 'playlist.m3u';
    state.encoding = meta.encoding || 'utf8';
    state.hasBom = Boolean(meta.hasBom);
    state.sourceType = meta.source || 'file';
    state.hasProviderUrl = Boolean(meta.hasProviderUrl || meta.source === 'url');
    state.lastRefreshAt = '';
    state.contentChanged = false;
    state.originalPlaylist = stateApi.clonePlaylist(parsed);
    state.playlist = stateApi.clonePlaylist(parsed);
    state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
    state.selectedChannelIds = [];
    state.channelQuery = '';
    state.categoryQuery = '';
    els.channelSearch.value = '';
    els.categorySearch.value = '';
    historyApi.clear(history);
    state.lastExportName = '';
    pendingRefresh = null;
    setDirtyFlag();
    updateStats();
    const firstKey = state.playlist.categories[0] ? state.playlist.categories[0].key : categoryManager.ALL_CATEGORIES_KEY;
    selectCategory(firstKey);
    const warningText = parsed.warnings.length ? ' ' + parsed.warnings.length + ' parser warning(s) were recorded without dropping data.' : '';
    notifications.success('Imported ' + parsed.stats.channelCount.toLocaleString() + ' channels in ' + parsed.stats.categoryCount + ' categories.' + warningText);
    els.statusText.textContent = 'Playlist loaded. Reorder channels inside a category, then export a new file.';
    scheduleAutoSave();
    createVersionSnapshot(
      state.sourceType === 'url' ? 'Imported playlist from URL' : 'Imported local playlist',
      state.sourceType === 'url' ? 'Imported playlist from URL' : 'Imported local playlist',
      true
    );
    return { ok: true, stats: parsed.stats };
  }

  // A pending save must reach the main process before it switches to another source.
  async function settlePendingSave() {
    // Startup recovery must finish before an import selects another source.
    if (startupRecovery) await startupRecovery;
    if (autoSaveTimer) await saveSessionNow(false);
    if (saveInFlight) await saveInFlight.catch(() => null);
  }

  async function importPlaylist() {
    if (!window.m3uStudio) {
      notifications.error('Desktop bridge is unavailable.');
      return;
    }
    showProgress('Importing playlist', 'Reading the local file…');
    await nextFrame();
    await settlePendingSave();
    try {
      const result = await window.m3uStudio.openPlaylist();
      if (result.canceled) {
        hideProgress();
        return;
      }
      if (result.error) {
        hideProgress();
        notifications.error(result.error);
        return;
      }
      els.progressDetail.textContent = 'Parsing channels and categories…';
      const applied = applyImportedPlaylist(result.text, Object.assign({}, result, { hasProviderUrl: false, source: 'file' }));
      hideProgress();
      if (!applied.ok) notifications.error(applied.error);
    } catch (error) {
      hideProgress();
      notifications.error('The playlist could not be imported.');
    }
  }

  function openUrlImportDialog() {
    els.urlImportOverlay.classList.remove('hidden');
    els.urlImportInput.focus();
  }

  function closeUrlImportDialog() {
    els.urlImportOverlay.classList.add('hidden');
  }

  async function importPlaylistFromUrl() {
    if (!window.m3uStudio || !window.m3uStudio.importFromUrl) {
      notifications.error('Desktop bridge is unavailable.');
      return;
    }
    const url = els.urlImportInput.value.trim();
    if (!url) {
      notifications.warning('Enter an HTTP or HTTPS playlist URL.');
      return;
    }
    closeUrlImportDialog();
    showProgress('Importing playlist from URL', 'Downloading the remote playlist file…');
    await nextFrame();
    await settlePendingSave();
    try {
      const result = await window.m3uStudio.importFromUrl({ url });
      els.urlImportInput.value = '';
      if (!result || result.ok === false || result.error) {
        hideProgress();
        notifications.error((result && result.error) || 'The playlist URL could not be imported.');
        return;
      }
      els.progressDetail.textContent = 'Parsing channels and categories…';
      const applied = applyImportedPlaylist(result.text, Object.assign({}, result, { hasProviderUrl: true, source: 'url' }));
      hideProgress();
      if (!applied.ok) {
        notifications.error(applied.error);
        return;
      }
      updateToolbar();
      els.statusText.textContent = 'Remote playlist loaded. The provider playlist was not modified.';
    } catch (_error) {
      hideProgress();
      notifications.error('The playlist URL could not be imported.');
    }
  }

  function defaultExportName(format) {
    const base = (state.fileName || 'playlist').replace(/\.(m3u8|m3u)$/i, '');
    return base + '-reordered.' + format;
  }

  function showReport(validationResult, exportedName) {
    const report = validationResult.report || {};
    els.reportBody.innerHTML =
      '<p class="' + (validationResult.ok ? 'report-ok' : 'report-bad') + '">' +
      (validationResult.ok ? 'Validation passed. Only in-category channel order may differ.' : 'Validation failed. Export was stopped.') +
      '</p>' +
      '<ul>' +
      '<li>Channels: ' + (report.channelCount || 0) + '</li>' +
      '<li>Categories: ' + (report.categoryCount || 0) + '</li>' +
      '<li>Exported channels: ' + (report.exportedChannelCount || 0) + '</li>' +
      '<li>URLs preserved: ' + (report.preservedUrls ? 'Yes' : 'No') + '</li>' +
      '<li>Metadata preserved: ' + (report.preservedMetadata ? 'Yes' : 'No') + '</li>' +
      '<li>Categories preserved: ' + (report.preservedCategories ? 'Yes' : 'No') + '</li>' +
      (exportedName ? '<li>Saved as: ' + versionsApi.escapeHtml(exportedName) + '</li>' : '') +
      '</ul>';
    if (!validationResult.ok) {
      const list = document.createElement('ul');
      validationResult.issues.forEach((issue) => {
        const item = document.createElement('li');
        item.textContent = issue;
        list.appendChild(item);
      });
      els.reportBody.appendChild(list);
    }
    els.reportOverlay.classList.remove('hidden');
  }

  async function exportPlaylist(format, saveChanges) {
    if (!state.playlist || !state.playlist.channels.length) return;
    showProgress('Validating playlist', 'Checking URLs, metadata and categories…');
    await nextFrame();
    const validationResult = validation.validateExport(state.originalPlaylist, state.playlist);
    if (!validationResult.ok) {
      hideProgress();
      showReport(validationResult);
      notifications.error('Export stopped because validation failed.');
      return;
    }
    els.progressDetail.textContent = 'Writing a new playlist file…';
    await nextFrame();
    try {
      const result = await window.m3uStudio.exportPlaylist({
        content: validationResult.exported.text,
        defaultFileName: defaultExportName(format),
        encoding: state.encoding,
        hasBom: state.hasBom,
        format,
        saveChanges: Boolean(saveChanges),
      });
      hideProgress();
      if (result.canceled) return;
      if (!result.ok) {
        notifications.error(result.error || 'Export failed.');
        return;
      }
      state.lastExportName = result.fileName;
      state.originalOrders = parser.cloneCategoryOrders(state.playlist.categoryOrders);
      state.contentChanged = false;
      setDirtyFlag();
      scheduleAutoSave();
      if (result.serverStatus) renderServerStatus(result.serverStatus);
      showReport(validationResult, result.fileName);
      notifications.success('Exported ' + result.fileName + '. The original file was not changed.');
      els.statusText.textContent = 'Exported ' + result.fileName;
    } catch (error) {
      hideProgress();
      notifications.error('The playlist could not be exported.');
    }
  }

  function serializeSnapshot(snapshot) {
    return {
      fileName: snapshot.fileName,
      encoding: snapshot.encoding,
      hasBom: snapshot.hasBom,
      sourceType: snapshot.sourceType,
      selectedCategoryKey: snapshot.selectedCategoryKey,
      lastExportName: snapshot.lastExportName,
      lastRefreshAt: snapshot.lastRefreshAt || '',
      contentChanged: Boolean(snapshot.contentChanged),
      hasProviderUrl: Boolean(snapshot.hasProviderUrl),
      originalOrders: sessionCodec.cloneOrders(snapshot.originalOrders),
      originalPlaylist: sessionCodec.serializePlaylist(snapshot.originalPlaylist),
      playlist: sessionCodec.serializePlaylist(snapshot.playlist),
    };
  }

  function reviveSnapshot(snapshot) {
    return {
      fileName: snapshot.fileName,
      encoding: snapshot.encoding,
      hasBom: snapshot.hasBom,
      sourceType: snapshot.sourceType,
      selectedCategoryKey: snapshot.selectedCategoryKey,
      lastExportName: snapshot.lastExportName,
      lastRefreshAt: snapshot.lastRefreshAt || '',
      contentChanged: Boolean(snapshot.contentChanged),
      hasProviderUrl: Boolean(state.hasProviderUrl),
      originalOrders: sessionCodec.cloneOrders(snapshot.originalOrders),
      originalPlaylist: sessionCodec.revivePlaylist(snapshot.originalPlaylist),
      playlist: sessionCodec.revivePlaylist(snapshot.playlist),
    };
  }

  function restoreSnapshot(snapshot) {
    const revived = snapshot.playlist && snapshot.playlist.channelsById
      ? snapshot
      : reviveSnapshot(snapshot);
    refreshApi.restoreEditorSnapshot(state, revived);
    setDirtyFlag();
    updateStats();
    const selected = state.selectedCategoryKey || (state.playlist.categories[0] && state.playlist.categories[0].key);
    selectCategory(selected);
  }

  function undo() {
    if (clearInProgress) return;
    const result = historyApi.undo(history, state.playlist, channelManager);
    if (!result.ok) return;
    if (result.snapshot) {
      restoreSnapshot(result.restore);
      els.statusText.textContent = clearApi.isClearEntry(result.entry)
        ? 'Undo restored the cleared playlist.'
        : 'Undo restored the previous playlist state.';
    } else {
      state.selectedCategoryKey = result.entry.categoryKey;
      setDirtyFlag();
      renderCategories();
      renderChannelPanel();
      els.statusText.textContent = 'Undo completed.';
    }
    scheduleAutoSave();
  }

  async function redoClear() {
    clearInProgress = true;
    refreshInProgress = true;
    updateToolbar();
    showProgress('Clearing playlist', 'Checking the backup in Version History…');
    let result;
    try {
      result = await clearApi.redoClear({
        state,
        history,
        verify: (id, snapshot) => window.m3uStudio.verifyClearBackup({ id, snapshot }),
      });
    } catch (_error) {
      result = { ok: false, error: 'Redo was stopped because the backup could not be checked.' };
    } finally {
      clearInProgress = false;
      refreshInProgress = false;
      hideProgress();
      updateToolbar();
    }
    if (!result.ok) {
      notifications.error(result.error);
      els.statusText.textContent = 'The playlist was not cleared.';
      return;
    }
    applyRedo(result);
  }

  function redo() {
    if (clearInProgress) return;
    if (clearApi.nextRedoIsClear(history)) {
      if (!refreshInProgress) redoClear();
      return;
    }
    applyRedo(historyApi.redo(history, state.playlist, channelManager));
  }

  function applyRedo(result) {
    if (!result.ok) return;
    if (result.snapshot) {
      restoreSnapshot(result.restore);
      els.statusText.textContent = clearApi.isClearEntry(result.entry)
        ? 'Redo cleared the playlist again.'
        : 'Redo restored the refreshed playlist state.';
    } else {
      state.selectedCategoryKey = result.entry.categoryKey;
      setDirtyFlag();
      renderCategories();
      renderChannelPanel();
      els.statusText.textContent = 'Redo completed.';
    }
    scheduleAutoSave();
  }

  function previewList(title, items, formatter) {
    const section = document.createElement('section');
    section.className = 'refresh-section';
    const heading = document.createElement('h4');
    heading.textContent = title + ' (' + items.length + ')';
    section.appendChild(heading);
    const list = document.createElement('ul');
    if (!items.length) {
      const empty = document.createElement('li');
      empty.textContent = 'None';
      list.appendChild(empty);
    } else {
      items.slice(0, 40).forEach((item) => {
        const li = document.createElement('li');
        li.textContent = formatter(item);
        list.appendChild(li);
      });
      if (items.length > 40) {
        const more = document.createElement('li');
        more.textContent = 'And ' + (items.length - 40) + ' more…';
        list.appendChild(more);
      }
    }
    section.appendChild(list);
    return section;
  }

  function renderRefreshPreview(comparison) {
    const summary = refreshApi.summarizeComparison(comparison);
    els.refreshPreviewBody.innerHTML = '';
    const intro = document.createElement('p');
    intro.textContent = 'The working playlist is unchanged until you apply these changes. Custom in-category order is preserved. Ambiguous matches are not merged.';
    els.refreshPreviewBody.appendChild(intro);
    const grid = document.createElement('div');
    grid.className = 'refresh-summary';
    [
      ['Existing channels', summary.existingChannels],
      ['Incoming channels', summary.incomingChannels],
      ['Matched channels', summary.matchedChannels],
      ['New channels', summary.newChannels],
      ['Removed channels', summary.removedChannels],
      ['Updated URLs', summary.updatedUrls],
      ['Updated logos', summary.updatedLogos],
      ['Updated metadata', summary.updatedMetadata],
      ['New categories', summary.newCategories],
      ['Removed categories', summary.removedCategories],
      ['Ambiguous matches', summary.ambiguousMatches],
    ].forEach((pair) => {
      const chip = document.createElement('span');
      chip.className = 'stat-chip';
      chip.textContent = pair[0] + ': ' + pair[1];
      grid.appendChild(chip);
    });
    els.refreshPreviewBody.appendChild(grid);
    els.refreshPreviewBody.appendChild(previewList('New channels', comparison.newChannels, (item) => item.name + ' · ' + item.category));
    els.refreshPreviewBody.appendChild(previewList('Removed channels', comparison.removedChannels, (item) => item.name + ' · ' + item.category));
    els.refreshPreviewBody.appendChild(previewList('Updated stream URLs', comparison.updatedUrls, (item) => item.name));
    els.refreshPreviewBody.appendChild(previewList('Updated logos', comparison.updatedLogos, (item) => item.name));
    els.refreshPreviewBody.appendChild(previewList('Updated channel metadata', comparison.updatedMetadata, (item) => item.name));
    els.refreshPreviewBody.appendChild(previewList('New categories', comparison.newCategories, (item) => item));
    els.refreshPreviewBody.appendChild(previewList('Removed categories', comparison.removedCategories, (item) => item));
    els.refreshPreviewBody.appendChild(previewList('Ambiguous channel matches', comparison.ambiguous, (item) => (item.name || '') + ' · ' + (item.reason || 'Ambiguous')));
    els.refreshPreviewOverlay.classList.remove('hidden');
  }

  function closeRefreshPreview() {
    els.refreshPreviewOverlay.classList.add('hidden');
    pendingRefresh = null;
  }

  async function startRefreshFromUrl() {
    if (!window.m3uStudio || !window.m3uStudio.refreshPlaylistFromUrl) {
      notifications.error('Desktop bridge is unavailable.');
      return;
    }
    if (!state.playlist || !state.hasProviderUrl) {
      notifications.warning('Refresh is available after importing a playlist from a URL.');
      return;
    }
    refreshInProgress = true;
    updateToolbar();
    showProgress('Refreshing playlist from URL', 'Downloading the provider playlist file…');
    await nextFrame();
    try {
      const result = await window.m3uStudio.refreshPlaylistFromUrl();
      if (!result || result.ok === false || result.error) {
        hideProgress();
        refreshInProgress = false;
        updateToolbar();
        notifications.error((result && result.error) || 'The playlist could not be refreshed.');
        return;
      }
      els.progressDetail.textContent = 'Comparing channels, categories and metadata…';
      await nextFrame();
      const incoming = parser.parsePlaylist(result.text);
      let checked = refreshApi.validateRemotePlaylist(incoming);
      let comparison = null;
      if (checked.ok) {
        comparison = refreshApi.comparePlaylists(state.playlist, incoming);
        checked = refreshApi.validateRefresh(state.playlist, incoming, comparison);
      }
      if (!checked.ok) {
        hideProgress();
        refreshInProgress = false;
        updateToolbar();
        notifications.error(checked.error);
        els.statusText.textContent = 'Refresh stopped. The working playlist was not changed.';
        return;
      }
      pendingRefresh = { incoming, comparison };
      hideProgress();
      refreshInProgress = false;
      updateToolbar();
      renderRefreshPreview(comparison);
      els.statusText.textContent = 'Refresh preview ready. The working playlist has not been changed.';
    } catch (_error) {
      hideProgress();
      refreshInProgress = false;
      updateToolbar();
      notifications.error('The playlist could not be refreshed.');
    }
  }

  async function cancelRefreshPreview() {
    if (window.m3uStudio && window.m3uStudio.cancelRefresh) {
      try { await window.m3uStudio.cancelRefresh(); } catch (_error) { /* ignore */ }
    }
    closeRefreshPreview();
    hideProgress();
    refreshInProgress = false;
    updateToolbar();
    els.statusText.textContent = 'Refresh cancelled. The working playlist was not changed.';
  }

  async function applyPendingRefresh() {
    if (!pendingRefresh || !state.playlist) return;
    const before = serializeSnapshot(refreshApi.captureEditorSnapshot(state));
    refreshInProgress = true;
    updateToolbar();
    showProgress('Applying refresh', 'Saving a backup of the previous working version…');
    await nextFrame();
    const sessionSnapshot = sessionCodec.serializeEditorSession(state, history);
    try {
      if (window.m3uStudio && window.m3uStudio.saveRefreshBackup) {
        const backup = await window.m3uStudio.saveRefreshBackup(sessionSnapshot);
        if (!backup || !backup.ok) {
          throw new Error((backup && backup.error) || 'Backup failed.');
        }
        hasRefreshBackup = true;
      }
      els.progressDetail.textContent = 'Applying matched channels while preserving custom order…';
      await nextFrame();
      const nextPlaylist = refreshApi.applyRefresh(state.playlist, pendingRefresh.incoming, pendingRefresh.comparison);
      const summary = refreshApi.summarizeComparison(pendingRefresh.comparison);
      state.playlist = nextPlaylist;
      state.originalPlaylist = stateApi.clonePlaylist(nextPlaylist);
      state.originalOrders = parser.cloneCategoryOrders(nextPlaylist.categoryOrders);
      state.contentChanged = true;
      state.lastRefreshAt = new Date().toISOString();
      state.selectedChannelIds = [];
      const after = serializeSnapshot(refreshApi.captureEditorSnapshot(state));
      historyApi.pushSnapshot(history, {
        label: 'Refresh playlist from URL',
        before,
        after,
      });
      pendingRefresh = null;
      els.refreshPreviewOverlay.classList.add('hidden');
      setDirtyFlag();
      updateStats();
      const selected = state.playlist.categories.find((category) => category.key === state.selectedCategoryKey)
        ? state.selectedCategoryKey
        : (state.playlist.categories[0] ? state.playlist.categories[0].key : null);
      selectCategory(selected);
      if (window.m3uStudio && window.m3uStudio.markRefreshApplied) {
        await window.m3uStudio.markRefreshApplied({ lastRefreshAt: state.lastRefreshAt });
      }
      const saved = await saveSessionNow(false);
      await createVersionSnapshot('Refresh Playlist from URL', 'Refresh Playlist from URL', true);
      hideProgress();
      refreshInProgress = false;
      updateToolbar();
      notifications.success(
        'Refresh applied. ' + summary.newChannels + ' new, ' + summary.removedChannels + ' removed. Custom order was preserved.'
      );
      els.statusText.textContent = 'Playlist refreshed. New: ' + summary.newChannels + ' · Removed: ' + summary.removedChannels + '.';
      if (!saved || saved.ok === false) {
        notifications.warning('The refresh was applied, but Auto Save could not update the recovery file.');
      }
    } catch (_error) {
      restoreSnapshot(before);
      hideProgress();
      refreshInProgress = false;
      updateToolbar();
      notifications.error('The refresh could not be applied. The previous working playlist was restored.');
    }
  }

  async function restorePreviousWorkingVersion() {
    if (!window.m3uStudio || !window.m3uStudio.loadRefreshBackup) {
      notifications.warning('No previous working version is available.');
      return;
    }
    showProgress('Restoring previous version', 'Loading the backup saved before the last refresh…');
    try {
      const result = await window.m3uStudio.loadRefreshBackup();
      if (!result || !result.ok) {
        hideProgress();
        notifications.error((result && result.error) || 'No previous working version is available.');
        return;
      }
      const validation = sessionCodec.validateSessionSnapshot(result.session);
      if (!validation.ok) {
        hideProgress();
        notifications.error('The previous working version failed integrity checks.');
        return;
      }
      await settlePendingSave();
      const switched = await window.m3uStudio.restoreRefreshBackupProvider();
      if (!switched || !switched.ok) throw new Error('Source switch failed.');
      pendingRefresh = null;
      applyRestoredSession(switched.sourceChanged ? Object.assign({}, result.session, { lastExportName: '' }) : result.session);
      if (result.provider) {
        state.hasProviderUrl = Boolean(result.provider.hasProviderUrl);
        state.lastRefreshAt = result.provider.lastRefreshAt || '';
      }
      updateStats();
      updateToolbar();
      hideProgress();
      scheduleAutoSave();
      notifications.success('Previous working version restored.');
      els.statusText.textContent = 'Previous working version restored. The provider playlist was not modified.';
    } catch (_error) {
      hideProgress();
      notifications.error('The previous working version could not be restored.');
    }
  }

  function askConfirm(title, message, dangerLabel) {
    els.confirmTitle.textContent = title;
    els.confirmMessage.textContent = message;
    els.confirmYesBtn.textContent = dangerLabel || 'Confirm';
    els.confirmYesBtn.className = dangerLabel ? 'btn btn-danger' : 'btn btn-primary';
    els.confirmOverlay.classList.remove('hidden');
    if (dangerLabel) els.confirmNoBtn.focus();
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function finishConfirm(value) {
    els.confirmOverlay.classList.add('hidden');
    if (confirmResolver) confirmResolver(value);
    confirmResolver = null;
  }

  function askVersionNote(title, initial) {
    els.versionNoteTitle.textContent = title;
    els.versionNoteInput.value = initial || '';
    els.versionNoteOverlay.classList.remove('hidden');
    els.versionNoteInput.focus();
    return new Promise((resolve) => {
      versionNoteResolver = resolve;
    });
  }

  function finishVersionNote(value) {
    els.versionNoteOverlay.classList.add('hidden');
    if (versionNoteResolver) versionNoteResolver(value);
    versionNoteResolver = null;
  }

  async function createVersionSnapshot(reason, description, automatic) {
    if (!window.m3uStudio || !window.m3uStudio.createVersion || !state.playlist) {
      return { ok: false };
    }
    try {
      const snapshot = sessionCodec.serializeEditorSession(state, history);
      const result = await window.m3uStudio.createVersion({
        snapshot,
        reason,
        description: versionsApi.sanitizeNote(description || reason),
        automatic: Boolean(automatic),
      });
      if (result && !result.ok && !automatic) {
        notifications.error(result.error || 'The playlist version could not be saved.');
      }
      if (result && result.ok && !automatic && result.duplicate) {
        notifications.info('Playlist content is unchanged. The existing version was kept.');
      }
      if (!els.versionsOverlay.classList.contains('hidden')) {
        await renderVersionHistory();
      }
      return result || { ok: false };
    } catch (_error) {
      if (!automatic) notifications.error('The playlist version could not be saved.');
      return { ok: false };
    }
  }

  function fillCompareSelects(versions) {
    [els.compareLeft, els.compareRight].forEach((select) => {
      select.textContent = '';
      versions.forEach((version) => {
        const option = document.createElement('option');
        option.value = version.id;
        option.textContent = 'v' + version.number + ' · ' + version.playlistName;
        select.appendChild(option);
      });
    });
    if (versions.length > 1) {
      els.compareLeft.value = versions[versions.length - 2].id;
      els.compareRight.value = versions[versions.length - 1].id;
    }
  }

  function renderComparison(result) {
    const summary = result.summary || versionsApi.summarizeComparison(result.comparison);
    const comparison = result.comparison;
    els.versionDetail.classList.remove('hidden');
    els.versionDetail.innerHTML = '';
    const intro = document.createElement('p');
    intro.textContent = 'Comparison of v' + result.left.number + ' and v' + result.right.number + '. Nothing is restored until you confirm.';
    els.versionDetail.appendChild(intro);
    const grid = document.createElement('div');
    grid.className = 'refresh-summary';
    [
      ['Added channels', summary.addedChannels],
      ['Removed channels', summary.removedChannels],
      ['Changed URLs', summary.changedUrls],
      ['Changed logos', summary.changedLogos],
      ['Changed metadata', summary.changedMetadata],
      ['Changed categories', summary.changedCategories],
      ['Changed ordering', summary.changedOrdering],
    ].forEach((pair) => {
      const chip = document.createElement('span');
      chip.className = 'stat-chip';
      chip.textContent = pair[0] + ': ' + pair[1];
      grid.appendChild(chip);
    });
    els.versionDetail.appendChild(grid);
    els.versionDetail.appendChild(previewList('Added channels', comparison.addedChannels, (item) => item.name + ' · ' + item.category));
    els.versionDetail.appendChild(previewList('Removed channels', comparison.removedChannels, (item) => item.name + ' · ' + item.category));
    els.versionDetail.appendChild(previewList('Changed stream URLs', comparison.changedUrls, (item) => item.name));
    els.versionDetail.appendChild(previewList('Changed logos', comparison.changedLogos, (item) => item.name));
    els.versionDetail.appendChild(previewList('Changed metadata', comparison.changedMetadata, (item) => item.name));
    els.versionDetail.appendChild(previewList('Changed category assignments', comparison.changedCategories, (item) => item.name + ' · ' + item.category));
    els.versionDetail.appendChild(previewList('Changed channel ordering', comparison.changedOrdering, (item) => item.category));
  }

  async function renderVersionHistory() {
    if (!window.m3uStudio || !window.m3uStudio.listVersions) return;
    const result = await window.m3uStudio.listVersions();
    els.versionList.innerHTML = '';
    if (!result || !result.ok) {
      els.versionList.textContent = (result && result.error) || 'Version history could not be loaded.';
      return;
    }
    cachedVersions = result.versions || [];
    fillCompareSelects(cachedVersions);
    if (!cachedVersions.length) {
      els.versionList.textContent = 'No versions have been saved yet.';
      return;
    }
    cachedVersions.slice().reverse().forEach((version) => {
      const item = document.createElement('article');
      item.className = 'version-item';
      const title = document.createElement('strong');
      title.textContent = 'Version ' + version.number;
      const meta = document.createElement('p');
      meta.textContent = new Date(version.createdAt).toLocaleString()
        + ' · ' + version.channelCount.toLocaleString() + ' channels · '
        + version.categoryCount.toLocaleString() + ' categories · '
        + (version.description || 'No description')
        + (version.recovery ? ' · Protected recovery backup' : '');
      const actions = document.createElement('div');
      actions.className = 'version-actions';
      [
        ['View Version', () => viewVersion(version.id)],
        ['Compare Versions', () => {
          els.compareRight.value = version.id;
          compareSelectedVersions();
        }],
        ['Restore Version', () => restoreVersion(version.id)],
        ['Rename Version', () => renameVersion(version.id, version.description)],
        ['Export Version', () => exportVersion(version.id)],
        ['Delete Version', () => deleteVersion(version.id, version.number)],
      ].forEach((pair) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn';
        button.textContent = pair[0];
        button.addEventListener('click', pair[1]);
        actions.appendChild(button);
      });
      item.appendChild(title);
      item.appendChild(meta);
      item.appendChild(actions);
      els.versionList.appendChild(item);
    });
  }

  async function openVersionHistory() {
    els.versionsOverlay.classList.remove('hidden');
    els.versionDetail.classList.add('hidden');
    await renderVersionHistory();
  }

  async function viewVersion(id) {
    const result = await window.m3uStudio.getVersion({ id });
    if (!result || !result.ok) {
      notifications.error((result && result.error) || 'The version could not be opened.');
      return;
    }
    const snapshot = result.snapshot;
    const working = sessionCodec.revivePlaylist(snapshot.workingPlaylist);
    els.versionDetail.classList.remove('hidden');
    els.versionDetail.innerHTML = '';
    const heading = document.createElement('p');
    heading.textContent = 'Version ' + result.version.number + ' · ' + result.version.playlistName
      + ' · ' + result.version.channelCount + ' channels · ' + result.version.categoryCount + ' categories';
    els.versionDetail.appendChild(heading);
    working.categories.forEach((category) => {
      const names = (working.categoryOrders[category.key] || []).slice(0, 12).map((channelId) => working.channelsById[channelId].name);
      els.versionDetail.appendChild(previewList(category.name, names, (name) => name));
    });
  }

  async function compareSelectedVersions() {
    const leftId = els.compareLeft.value;
    const rightId = els.compareRight.value;
    if (!leftId || !rightId || leftId === rightId) {
      notifications.warning('Select two different versions to compare.');
      return;
    }
    showProgress('Comparing versions', 'Checking channels, metadata and ordering…');
    try {
      const result = await window.m3uStudio.compareVersions({ leftId, rightId });
      hideProgress();
      if (!result || !result.ok) {
        notifications.error((result && result.error) || 'The versions could not be compared.');
        return;
      }
      renderComparison(result);
    } catch (_error) {
      hideProgress();
      notifications.error('The versions could not be compared.');
    }
  }

  async function restoreVersion(id) {
    const confirmed = await askConfirm(
      'Restore version',
      'Restore this version? A backup of the current working playlist will be created first. The original imported file and provider playlist will not be changed.'
    );
    if (!confirmed || refreshInProgress) return;
    refreshInProgress = true;
    updateToolbar();
    showProgress('Restoring version', 'Creating a backup of the current working playlist…');
    const hadPendingSave = Boolean(autoSaveTimer);
    try {
      if (autoSaveTimer) {
        window.clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      if (saveInFlight) await saveInFlight.catch(() => null);
      const currentSnapshot = state.playlist ? sessionCodec.serializeEditorSession(state, history) : null;
      // The main process backs up, restores the source, and updates Auto Save together.
      const result = await window.m3uStudio.restoreVersion({ id, snapshot: currentSnapshot });
      if (!result || !result.ok) {
        notifications.error((result && result.error) || 'The version could not be restored. The previous working playlist was kept.');
        if (hadPendingSave) saveSessionNow(false);
        return;
      }
      pendingRefresh = null;
      hasRefreshBackup = false;
      applyRestoredSession(result.session);
      state.hasProviderUrl = Boolean(result.provider && result.provider.hasProviderUrl);
      updateStats();
      notifications.success('Version restored. Custom channel order was preserved.');
      els.statusText.textContent = 'Version restored. The original playlist was not modified.';
      if (!result.sourceKnown && state.sourceType === 'url') {
        notifications.warning('This older version has no saved provider URL, so Refresh is unavailable for it.');
      }
      await renderVersionHistory();
    } catch (_error) {
      notifications.error('The version could not be restored.');
    } finally {
      hideProgress();
      refreshInProgress = false;
      updateToolbar();
    }
  }

  async function restorePreviousStoredVersion() {
    const listed = await window.m3uStudio.listVersions();
    cachedVersions = (listed && listed.versions) || [];
    if (cachedVersions.length < 2) {
      notifications.warning('No previous version is available to restore.');
      return;
    }
    await restoreVersion(cachedVersions[cachedVersions.length - 2].id);
  }

  async function renameVersion(id, currentDescription) {
    const note = await askVersionNote('Rename version', currentDescription || '');
    if (note == null) return;
    const result = await window.m3uStudio.renameVersion({
      id,
      description: versionsApi.sanitizeNote(note),
    });
    if (!result || !result.ok) {
      notifications.error((result && result.error) || 'The version could not be renamed.');
      return;
    }
    await renderVersionHistory();
    notifications.success('Version renamed.');
  }

  async function deleteVersion(id, number) {
    const confirmed = await askConfirm('Delete version', 'Delete version ' + number + '? This cannot be undone.');
    if (!confirmed) return;
    const result = await window.m3uStudio.deleteVersion({ id });
    if (!result || !result.ok) {
      notifications.error((result && result.error) || 'The version could not be deleted.');
      return;
    }
    await renderVersionHistory();
    notifications.success('Version deleted.');
  }

  async function exportVersion(id) {
    const result = await window.m3uStudio.exportVersion({ id });
    if (result.canceled) return;
    if (!result.ok) {
      notifications.error(result.error || 'The version could not be exported.');
      return;
    }
    notifications.success('Exported ' + result.fileName + '. The original file was not changed.');
  }

  async function clearCurrentPlaylist() {
    if (clearInProgress || refreshInProgress || !clearApi.canClear(state)) return;
    clearInProgress = true;
    let started = false;
    try {
      const result = await clearApi.clearPlaylist({
        state,
        history,
        confirm: (message) => askConfirm('Clear Playlist', message, 'Clear Playlist'),
        onConfirmed: async () => {
          started = true;
          refreshInProgress = true;
          updateToolbar();
          showProgress('Clearing playlist', 'Saving a backup to Version History…');
          await nextFrame();
          if (saveInFlight) await saveInFlight.catch(() => null);
        },
        backup: (snapshot) => window.m3uStudio.backupBeforeClear({ snapshot }),
      });
      if (started) {
        refreshInProgress = false;
        hideProgress();
      }
      clearInProgress = false;
      if (result.canceled || result.empty) return;
      if (!result.ok) {
        notifications.error(result.error);
        els.statusText.textContent = 'The playlist was not cleared.';
        return;
      }
      pendingRefresh = null;
      state.channelQuery = '';
      state.categoryQuery = '';
      els.channelSearch.value = '';
      els.categorySearch.value = '';
      els.clearChannelSearch.classList.add('hidden');
      els.clearCategorySearch.classList.add('hidden');
      els.positionInput.value = '';
      setDirtyFlag();
      updateStats();
      selectCategory(state.selectedCategoryKey);
      els.viewport.scrollTop = 0;
      renderVisibleRows();
      notifications.success('Playlist cleared. A backup is in Version History (version ' + result.backup.number + ').');
      els.statusText.textContent = 'Cleared ' + result.clearedCount.toLocaleString() + ' channels. The original playlist was not modified.';
      scheduleAutoSave();
    } catch (_error) {
      notifications.error('The playlist could not be cleared.');
    } finally {
      clearInProgress = false;
      if (started) {
        refreshInProgress = false;
        hideProgress();
        updateToolbar();
      }
    }
  }

  async function createManualVersion() {
    if (!state.playlist) {
      notifications.warning('Import a playlist before creating a version.');
      return;
    }
    const note = await askVersionNote('Create manual version', 'Manual snapshot');
    if (note == null) return;
    const result = await createVersionSnapshot('Manual version', note || 'Manual snapshot', false);
    if (result && result.ok && !result.duplicate) notifications.success('Manual version saved.');
  }

  async function createBackupVersion() {
    if (!state.playlist) {
      notifications.warning('Import a playlist before creating a backup.');
      return;
    }
    const result = await createVersionSnapshot('Explicit backup', 'Explicit backup', false);
    if (result && result.ok && !result.duplicate) notifications.success('Backup version saved.');
  }

  async function persistVersionPrefs() {
    maxVersions = Math.min(100, Math.max(1, Number(els.maxVersionsInput.value) || 20));
    els.maxVersionsInput.value = String(maxVersions);
    autoVersionSnapshots = els.autoVersionSnapshots.checked;
    if (window.m3uStudio && window.m3uStudio.setSessionPrefs) {
      await window.m3uStudio.setSessionPrefs({
        autoSaveEnabled,
        autoVersionSnapshots,
        maxVersions,
      });
    }
  }

  function bindEvents() {
    els.importBtn.addEventListener('click', importPlaylist);
    els.importSideBtn.addEventListener('click', importPlaylist);
    els.importUrlBtn.addEventListener('click', openUrlImportDialog);
    els.importUrlSideBtn.addEventListener('click', openUrlImportDialog);
    els.refreshUrlBtn.addEventListener('click', startRefreshFromUrl);
    els.refreshUrlSideBtn.addEventListener('click', startRefreshFromUrl);
    els.restoreRefreshBtn.addEventListener('click', restorePreviousWorkingVersion);
    els.cancelRefreshBtn.addEventListener('click', cancelRefreshPreview);
    els.closeRefreshPreviewBtn.addEventListener('click', cancelRefreshPreview);
    els.applyRefreshBtn.addEventListener('click', applyPendingRefresh);
    els.confirmUrlImportBtn.addEventListener('click', importPlaylistFromUrl);
    els.cancelUrlImportBtn.addEventListener('click', closeUrlImportDialog);
    els.closeUrlImportBtn.addEventListener('click', closeUrlImportDialog);
    els.urlImportInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        importPlaylistFromUrl();
      }
    });
    els.searchFocusBtn.addEventListener('click', () => els.channelSearch.focus());
    els.undoBtn.addEventListener('click', undo);
    els.redoBtn.addEventListener('click', redo);
    els.saveBtn.addEventListener('click', () => exportPlaylist('m3u', true));
    els.exportBtn.addEventListener('click', () => exportPlaylist('m3u', false));
    els.exportM3u8Btn.addEventListener('click', () => exportPlaylist('m3u8', false));
    els.createLinkBtn.addEventListener('click', createLocalPlaylistLink);
    els.startServerBtn.addEventListener('click', startLocalServer);
    els.stopServerBtn.addEventListener('click', stopLocalServer);
    els.copyLinkBtn.addEventListener('click', copyLocalPlaylistLink);
    els.allowLan.addEventListener('change', refreshServerStatus);
    els.clearPlaylistBtn.addEventListener('click', clearCurrentPlaylist);
    els.versionsBtn.addEventListener('click', openVersionHistory);
    els.versionsSideBtn.addEventListener('click', openVersionHistory);
    els.closeVersionsBtn.addEventListener('click', () => els.versionsOverlay.classList.add('hidden'));
    els.createVersionBtn.addEventListener('click', createManualVersion);
    els.createBackupBtn.addEventListener('click', createBackupVersion);
    els.compareVersionsBtn.addEventListener('click', compareSelectedVersions);
    els.manualVersionBtn.addEventListener('click', createManualVersion);
    els.restorePreviousVersionBtn.addEventListener('click', restorePreviousStoredVersion);
    els.confirmYesBtn.addEventListener('click', () => finishConfirm(true));
    els.confirmNoBtn.addEventListener('click', () => finishConfirm(false));
    els.confirmVersionNoteBtn.addEventListener('click', () => finishVersionNote(els.versionNoteInput.value));
    els.cancelVersionNoteBtn.addEventListener('click', () => finishVersionNote(null));
    els.closeVersionNoteBtn.addEventListener('click', () => finishVersionNote(null));
    els.settingsBtn.addEventListener('click', () => els.settingsOverlay.classList.remove('hidden'));
    els.autoSaveEnabled.addEventListener('change', async () => {
      autoSaveEnabled = els.autoSaveEnabled.checked;
      if (window.m3uStudio && window.m3uStudio.setSessionPrefs) {
        await window.m3uStudio.setSessionPrefs({ autoSaveEnabled, autoVersionSnapshots, maxVersions });
      }
      if (autoSaveEnabled) scheduleAutoSave();
      else setSaveStatus('saved', autoSaveEnabled ? 'All changes saved' : 'Auto Save disabled');
    });
    els.autoVersionSnapshots.addEventListener('change', persistVersionPrefs);
    els.maxVersionsInput.addEventListener('change', persistVersionPrefs);
    els.saveSessionBtn.addEventListener('click', () => saveSessionNow(true));
    els.restoreSessionBtn.addEventListener('click', () => restorePreviousSession(true));
    els.clearSessionBtn.addEventListener('click', clearSavedSession);
    els.closeSettingsBtn.addEventListener('click', () => els.settingsOverlay.classList.add('hidden'));
    els.closeReportBtn.addEventListener('click', () => els.reportOverlay.classList.add('hidden'));

    els.categorySearch.addEventListener('input', () => {
      state.categoryQuery = els.categorySearch.value;
      els.clearCategorySearch.classList.toggle('hidden', !state.categoryQuery);
      renderCategories();
    });
    els.clearCategorySearch.addEventListener('click', () => {
      els.categorySearch.value = '';
      state.categoryQuery = '';
      els.clearCategorySearch.classList.add('hidden');
      renderCategories();
    });
    els.channelSearch.addEventListener('input', () => {
      state.channelQuery = els.channelSearch.value;
      els.clearChannelSearch.classList.toggle('hidden', !state.channelQuery);
      renderChannelPanel();
    });
    els.clearChannelSearch.addEventListener('click', () => {
      els.channelSearch.value = '';
      state.channelQuery = '';
      els.clearChannelSearch.classList.add('hidden');
      renderChannelPanel();
    });

    els.moveUpBtn.addEventListener('click', () => {
      applyReorder(channelManager.moveUp(currentCategoryIds(), selectedIdsInCategoryOrder()), 'Moved selection up');
    });
    els.moveDownBtn.addEventListener('click', () => {
      applyReorder(channelManager.moveDown(currentCategoryIds(), selectedIdsInCategoryOrder()), 'Moved selection down');
    });
    els.movePositionBtn.addEventListener('click', () => {
      const result = channelManager.moveToPosition(currentCategoryIds(), selectedIdsInCategoryOrder(), Number(els.positionInput.value));
      if (!result.ok) {
        notifications.warning(result.error);
        return;
      }
      applyReorder(result.order, 'Moved selection to position ' + els.positionInput.value);
    });
    els.clearSelectionBtn.addEventListener('click', () => {
      state.selectedChannelIds = [];
      queueRenderRows();
      updateToolbar();
      updateSelectionStatus();
    });

    els.viewport.addEventListener('scroll', queueRenderRows);
    window.addEventListener('resize', queueRenderRows);

    document.addEventListener('keydown', (event) => {
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((event.ctrlKey || event.metaKey) && (key === 'y' || (key === 'z' && event.shiftKey))) {
        event.preventDefault();
        redo();
      } else if ((event.ctrlKey || event.metaKey) && key === 'f') {
        event.preventDefault();
        els.channelSearch.focus();
      } else if (event.altKey && event.key === 'ArrowUp') {
        event.preventDefault();
        els.moveUpBtn.click();
      } else if (event.altKey && event.key === 'ArrowDown') {
        event.preventDefault();
        els.moveDownBtn.click();
      }
    });

    dragDropApi.createDragDrop({
      viewport: els.viewport,
      indicator: els.dropIndicator,
      getRowHeight: () => ROW_HEIGHT,
      getVisibleIds: () => visibleChannelIds,
      isEnabled: reorderEnabled,
      getSelectedIds: () => selectedIdsInCategoryOrder(),
      onDrop: (ids, targetIndex) => {
        applyReorder(channelManager.moveIdsToIndex(currentCategoryIds(), ids, targetIndex), 'Reordered channels by drag and drop');
      },
    });
  }

  function renderServerStatus(status) {
    const info = status || {};
    const running = Boolean(info.running);
    els.serverStatus.textContent = running
      ? (info.allowLan ? 'Server running on LAN' : 'Server running on localhost')
      : 'Server stopped';
    els.serverStatus.classList.toggle('running', running);
    if (running && info.allowLan && info.lanUrl) {
      els.serverUrl.textContent = info.lanUrl;
    } else if (running && info.localUrl) {
      els.serverUrl.textContent = info.localUrl;
    } else {
      els.serverUrl.textContent = info.playlistReady ? 'Playlist ready. Start the server to create a link.' : 'No local URL';
    }
    const notes = Array.isArray(info.diagnostics) ? info.diagnostics.slice() : [];
    if (info.firewall && info.firewall.notice) notes.push(info.firewall.notice);
    els.serverDiagnostics.textContent = notes.join(' ');
    els.startServerBtn.disabled = running && Boolean(info.allowLan) === Boolean(els.allowLan.checked);
    els.stopServerBtn.disabled = !running;
    els.copyLinkBtn.disabled = !running;
  }

  async function refreshServerStatus() {
    if (!window.m3uStudio || !window.m3uStudio.getServerStatus) return;
    try {
      renderServerStatus(await window.m3uStudio.getServerStatus());
    } catch (_error) {
      renderServerStatus({ running: false });
    }
  }

  function validatedPlaylistContent() {
    const validationResult = validation.validateExport(state.originalPlaylist, state.playlist);
    if (!validationResult.ok) {
      showReport(validationResult);
      notifications.error('The playlist could not be prepared because validation failed.');
      return null;
    }
    return validationResult.exported.text;
  }

  async function createLocalPlaylistLink() {
    if (!state.playlist) return;
    const content = validatedPlaylistContent();
    if (!content) return;
    showProgress('Creating local playlist link', 'Saving a private local copy and starting the localhost server…');
    await nextFrame();
    try {
      const result = await window.m3uStudio.createLocalLink({
        content,
        encoding: 'utf8',
        hasBom: false,
        format: 'm3u8',
        allowLan: els.allowLan.checked,
      });
      hideProgress();
      renderServerStatus(result.status || {});
      if (result.canceled) {
        notifications.warning(result.error || 'LAN access was not authorized.');
        return;
      }
      if (!result.ok) {
        notifications.error(result.error || 'The local playlist link could not be created.');
        return;
      }
      notifications.success(result.status && result.status.lanUrl
        ? 'LAN playlist link is ready.'
        : 'Local playlist link is ready.');
      els.statusText.textContent = result.status && result.status.lanUrl
        ? 'Serving the playlist on the local network. Use the LAN URL on the TV.'
        : 'Serving the latest local playlist on this computer.';
    } catch (_error) {
      hideProgress();
      notifications.error('The local playlist link could not be created.');
    }
  }

  async function startLocalServer() {
    try {
      const result = await window.m3uStudio.startServer({ allowLan: els.allowLan.checked });
      renderServerStatus(result.status || {});
      if (result.canceled) {
        notifications.warning(result.error || 'LAN access was not authorized.');
        return;
      }
      if (!result.ok) {
        notifications.error(result.error || 'The local server could not be started.');
        return;
      }
      notifications.success(result.status && result.status.allowLan
        ? 'LAN playlist server started.'
        : 'Local playlist server started.');
    } catch (_error) {
      notifications.error('The local server could not be started.');
    }
  }

  async function stopLocalServer() {
    try {
      const result = await window.m3uStudio.stopServer();
      renderServerStatus(result.status || { running: false });
      notifications.info('Local playlist server stopped.');
    } catch (_error) {
      notifications.error('The local server could not be stopped.');
    }
  }

  async function copyLocalPlaylistLink() {
    try {
      const result = await window.m3uStudio.copyLocalLink();
      if (!result.ok) {
        notifications.error(result.error || 'The local link could not be copied.');
        return;
      }
      notifications.success('Local playlist link copied.');
    } catch (_error) {
      notifications.error('The local link could not be copied.');
    }
  }

  function setSaveStatus(kind, text) {
    els.saveStatus.className = 'save-status ' + kind;
    els.saveStatus.textContent = text;
  }

  function scheduleAutoSave() {
    if (!state.playlist || refreshInProgress) return;
    sessionCleared = false;
    if (!autoSaveEnabled) return;
    setSaveStatus('saving', 'Saving...');
    if (autoSaveTimer) window.clearTimeout(autoSaveTimer);
    autoSaveTimer = window.setTimeout(() => {
      autoSaveTimer = null;
      saveSessionNow(false);
    }, 500);
  }

  async function saveSessionNow(manual) {
    if (!window.m3uStudio || !window.m3uStudio.saveSession) {
      setSaveStatus('failed', 'Save failed');
      return { ok: false };
    }
    if (!state.playlist) {
      if (manual) notifications.warning('Import a playlist before saving a session.');
      return { ok: false };
    }
    if (autoSaveTimer) {
      window.clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    const snapshot = sessionCodec.serializeEditorSession(state, history);
    sessionCleared = false;
    setSaveStatus('saving', 'Saving...');
    try {
      saveInFlight = window.m3uStudio.saveSession(snapshot);
      const result = await saveInFlight;
      saveInFlight = null;
      if (!result || !result.ok) {
        setSaveStatus('failed', 'Save failed');
        if (manual) notifications.error((result && result.error) || 'Save failed');
        return result || { ok: false };
      }
      setSaveStatus('saved', 'All changes saved');
      if (manual) notifications.success('Editing session saved locally.');
      return result;
    } catch (_error) {
      saveInFlight = null;
      setSaveStatus('failed', 'Save failed');
      if (manual) notifications.error('Save failed');
      return { ok: false };
    }
  }

  function applyRestoredSession(snapshot) {
    sessionCleared = false;
    const originalPlaylist = sessionCodec.revivePlaylist(snapshot.originalPlaylist);
    const workingPlaylist = sessionCodec.revivePlaylist(snapshot.workingPlaylist);
    const revivedHistory = sessionCodec.reviveHistory(snapshot.history);
    state.fileName = snapshot.fileName || 'playlist.m3u';
    state.encoding = snapshot.encoding || 'utf8';
    state.hasBom = Boolean(snapshot.hasBom);
    state.sourceType = snapshot.sourceType || 'file';
    state.lastRefreshAt = snapshot.lastRefreshAt || '';
    state.contentChanged = Boolean(snapshot.contentChanged);
    state.hasProviderUrl = Boolean(snapshot.hasProviderUrl);
    state.originalPlaylist = originalPlaylist;
    state.playlist = workingPlaylist;
    state.originalOrders = sessionCodec.cloneOrders(snapshot.originalOrders || originalPlaylist.categoryOrders);
    state.lastExportName = snapshot.lastExportName || '';
    state.selectedChannelIds = [];
    state.channelQuery = '';
    state.categoryQuery = '';
    els.channelSearch.value = '';
    els.categorySearch.value = '';
    history.limit = revivedHistory.limit;
    history.undoStack = revivedHistory.undoStack;
    history.redoStack = revivedHistory.redoStack;
    setDirtyFlag();
    updateStats();
    const selected = snapshot.selectedCategoryKey || (workingPlaylist.categories[0] && workingPlaylist.categories[0].key);
    selectCategory(selected);
    setSaveStatus('saved', 'All changes saved');
  }

  async function restorePreviousSession(manual) {
    if (!window.m3uStudio || !window.m3uStudio.loadSession) return { ok: false };
    try {
      if (manual && autoSaveTimer) {
        window.clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      if (manual && saveInFlight) await saveInFlight.catch(() => null);
      const result = await window.m3uStudio.loadSession();
      if (!manual && state.playlist) return { ok: false, skipped: true };
      if (!result || !result.ok) {
        if (manual) notifications.warning((result && result.error) || 'No saved session is available.');
        else if (result && result.error) {
          els.statusText.textContent = 'The saved session could not be read. Its data was kept on this computer.';
        }
        return result || { ok: false };
      }
      const validation = sessionCodec.validateSessionSnapshot(result.session);
      if (!validation.ok) {
        setSaveStatus('failed', 'Save failed');
        if (manual) notifications.error('The saved session failed integrity checks.');
        return { ok: false };
      }
      applyRestoredSession(result.session);
      if (result.provider) {
        state.hasProviderUrl = Boolean(result.provider.hasProviderUrl);
        if (result.provider.lastRefreshAt) state.lastRefreshAt = result.provider.lastRefreshAt;
        updateStats();
        updateToolbar();
      }
      if (window.m3uStudio.getRefreshBackupStatus) {
        try {
          const backupStatus = await window.m3uStudio.getRefreshBackupStatus();
          hasRefreshBackup = Boolean(backupStatus && backupStatus.hasBackup);
        } catch (_error) {
          hasRefreshBackup = false;
        }
      }
      if (result.prefs) {
        autoSaveEnabled = result.prefs.autoSaveEnabled !== false;
        els.autoSaveEnabled.checked = autoSaveEnabled;
        autoVersionSnapshots = result.prefs.autoVersionSnapshots !== false;
        els.autoVersionSnapshots.checked = autoVersionSnapshots;
        maxVersions = Number(result.prefs.maxVersions) || 20;
        els.maxVersionsInput.value = String(maxVersions);
      }
      const recoveryNote = result.unexpectedShutdown || result.recoveredFromBackup
        ? ' Previous session recovered after an unexpected shutdown.'
        : ' Previous editing session restored.';
      els.statusText.textContent = recoveryNote.trim();
      if (manual) notifications.success('Previous session restored.');
      return { ok: true };
    } catch (_error) {
      if (manual) notifications.error('The saved session could not be restored.');
      return { ok: false };
    }
  }

  async function clearSavedSession() {
    if (!window.m3uStudio || !window.m3uStudio.clearSession) return;
    const hadPendingSave = Boolean(autoSaveTimer);
    if (autoSaveTimer) {
      window.clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (saveInFlight) await saveInFlight.catch(() => null);
    const result = await window.m3uStudio.clearSession();
    if (hadPendingSave && (!result || !result.ok)) scheduleAutoSave();
    if (result && result.canceled) return;
    if (!result || !result.ok) {
      notifications.error((result && result.error) || 'The saved session could not be cleared.');
      return;
    }
    sessionCleared = true;
    hasRefreshBackup = false;
    cachedVersions = [];
    state.lastExportName = '';
    if (result.serverStatus) renderServerStatus(result.serverStatus);
    setSaveStatus('saved', 'Saved session cleared');
    updateToolbar();
    notifications.success(result.versionsCleared ? 'Saved session and Version History cleared.' : 'Saved session cleared.');
  }

  async function initializeSessionRecovery() {
    if (window.m3uStudio && window.m3uStudio.getSessionPrefs) {
      try {
        const prefs = await window.m3uStudio.getSessionPrefs();
        autoSaveEnabled = !prefs || prefs.autoSaveEnabled !== false;
        els.autoSaveEnabled.checked = autoSaveEnabled;
        autoVersionSnapshots = !prefs || prefs.autoVersionSnapshots !== false;
        els.autoVersionSnapshots.checked = autoVersionSnapshots;
        maxVersions = prefs && prefs.maxVersions ? Number(prefs.maxVersions) : 20;
        els.maxVersionsInput.value = String(maxVersions);
        if (prefs && prefs.storageError) {
          setSaveStatus('failed', 'Secure storage unavailable');
          els.statusText.textContent = prefs.storageError;
          notifications.error(prefs.storageError);
          return;
        }
      } catch (_error) {
        autoSaveEnabled = true;
      }
    }
    await restorePreviousSession(false);
  }

  async function flushAutoSave() {
    if (saveInFlight) await saveInFlight;
    if (!state.playlist || sessionCleared) return { ok: true };
    return saveSessionNow(false);
  }

  // The editor always starts empty. Only a saved session or a user import can fill it.
  bindEvents();
  renderCategories();
  renderChannelPanel();
  updateStats();
  refreshServerStatus();
  startupRecovery = initializeSessionRecovery().catch(() => null);

  window.M3UStudio.session = {
    loadFromText: applyImportedPlaylist,
    getState() {
      return {
        fileName: state.fileName,
        selectedCategoryKey: state.selectedCategoryKey,
        selectedChannelIds: state.selectedChannelIds.slice(),
        dirty: state.dirty,
        channelCount: state.playlist ? state.playlist.channels.length : 0,
        categoryCount: state.playlist ? state.playlist.categories.length : 0,
        categoryNames: state.playlist ? state.playlist.categories.map((category) => category.name) : [],
        visibleNames: visibleChannelIds.map((id) => state.playlist.channelsById[id].name),
      };
    },
    selectCategory,
    moveSelectedToPosition(position) {
      const result = channelManager.moveToPosition(currentCategoryIds(), selectedIdsInCategoryOrder(), Number(position));
      if (!result.ok) return result;
      applyReorder(result.order, 'Moved selection to position ' + position);
      return { ok: true };
    },
    selectChannelByName(name) {
      const match = visibleChannelIds.find((id) => state.playlist.channelsById[id].name === name);
      if (!match) return { ok: false };
      state.selectedChannelIds = [match];
      state.lastSelectedChannelId = match;
      queueRenderRows();
      updateToolbar();
      return { ok: true, id: match };
    },
    exportText() {
      return validation.validateExport(state.originalPlaylist, state.playlist);
    },
    flushAutoSave,
    saveSessionNow,
    compareRefresh(text) {
      const incoming = parser.parsePlaylist(text);
      let checked = refreshApi.validateRemotePlaylist(incoming);
      if (!checked.ok) return checked;
      const comparison = refreshApi.comparePlaylists(state.playlist, incoming);
      checked = refreshApi.validateRefresh(state.playlist, incoming, comparison);
      if (!checked.ok) return checked;
      return { ok: true, comparison, incoming };
    },
    applyRefreshText(text) {
      const planned = this.compareRefresh(text);
      if (!planned.ok) return planned;
      const beforeOrders = {};
      state.playlist.categories.forEach((category) => {
        beforeOrders[category.key] = state.playlist.categoryOrders[category.key].map((id) => state.playlist.channelsById[id].name);
      });
      const before = serializeSnapshot(refreshApi.captureEditorSnapshot(state));
      const nextPlaylist = refreshApi.applyRefresh(state.playlist, planned.incoming, planned.comparison);
      state.playlist = nextPlaylist;
      state.originalPlaylist = stateApi.clonePlaylist(nextPlaylist);
      state.originalOrders = parser.cloneCategoryOrders(nextPlaylist.categoryOrders);
      state.contentChanged = true;
      state.lastRefreshAt = new Date().toISOString();
      const after = serializeSnapshot(refreshApi.captureEditorSnapshot(state));
      historyApi.pushSnapshot(history, { label: 'Refresh playlist from URL', before, after });
      setDirtyFlag();
      updateStats();
      selectCategory(state.selectedCategoryKey);
      createVersionSnapshot('Refresh Playlist from URL', 'Refresh Playlist from URL', true);
      return { ok: true, summary: refreshApi.summarizeComparison(planned.comparison), beforeOrders };
    },
    undo,
    redo,
    createVersionSnapshot,
    listVersions() {
      return window.m3uStudio && window.m3uStudio.listVersions ? window.m3uStudio.listVersions() : Promise.resolve({ ok: false });
    },
  };
})();
