'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const parser = require('../src/js/parser');
const stateApi = require('../src/js/state');
const channelManager = require('../src/js/channel-manager');
const historyApi = require('../src/js/history');
const sessionCodec = require('../src/js/session');
const refreshApi = require('../src/js/refresh');
const validation = require('../src/js/validation');
const urlImport = require('../electron/url-import');

// Local test servers need the private-network guard relaxed.
function importPlaylistFromUrl(url, options) {
  return urlImport.importPlaylistFromUrl(url, Object.assign({ allowPrivateNetwork: true }, options));
}
const { createAesCrypto } = require('../electron/session-crypto');
const { createSessionStore } = require('../electron/session-store');
const { buildPlaylist, namesInCategory } = require('./helpers');

function parseWorking(text) {
  const parsed = parser.parsePlaylist(text);
  assert.equal(parsed.ok, true, parsed.errors[0] && parsed.errors[0].message);
  return stateApi.clonePlaylist(parsed);
}

function refresh(current, incomingText) {
  const incoming = parseWorking(incomingText);
  const comparison = refreshApi.comparePlaylists(current, incoming);
  const next = refreshApi.applyRefresh(current, incoming, comparison);
  return { incoming, comparison, next };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

function sampleCurrent() {
  return parseWorking(buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a.png', url: 'http://example.invalid/a' },
          { name: 'Beta', tvgId: 'beta', tvgLogo: 'http://logo.invalid/b.png', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
}

test('same playlist refreshed twice keeps order, ids and metadata', () => {
  const current = sampleCurrent();
  const key = 'News';
  const moved = channelManager.moveToPosition(current.categoryOrders[key], [current.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(current, key, moved.order);
  const first = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a.png', url: 'http://example.invalid/a' },
          { name: 'Beta', tvgId: 'beta', tvgLogo: 'http://logo.invalid/b.png', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
  assert.deepEqual(namesInCategory(first.next, key), ['Gamma', 'Alpha', 'Beta']);
  assert.equal(first.next.channelsById[current.categoryOrders[key][0]].id, current.categoryOrders[key][0]);
  const second = refresh(first.next, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a.png', url: 'http://example.invalid/a' },
          { name: 'Beta', tvgId: 'beta', tvgLogo: 'http://logo.invalid/b.png', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
  assert.deepEqual(namesInCategory(second.next, key), ['Gamma', 'Alpha', 'Beta']);
  assert.equal(second.comparison.newChannels.length, 0);
  assert.equal(second.comparison.removedChannels.length, 0);
});

test('preserves custom order and appends new channels inside the category', () => {
  const current = sampleCurrent();
  const key = 'News';
  const moved = channelManager.moveToPosition(current.categoryOrders[key], [current.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(current, key, moved.order);
  const result = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a' },
          { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
          { name: 'Zeta', tvgId: 'zeta', url: 'http://example.invalid/z' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
  assert.deepEqual(namesInCategory(result.next, key), ['Gamma', 'Alpha', 'Beta', 'Zeta']);
  assert.equal(result.comparison.newChannels.length, 1);
});

test('detects removed channels and removed categories', () => {
  const current = sampleCurrent();
  const result = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
    ],
  }));
  assert.equal(result.comparison.removedChannels.some((item) => item.name === 'Beta'), true);
  assert.equal(result.comparison.removedCategories.includes('Sports'), true);
  assert.equal(result.next.categories.some((category) => category.key === 'Sports'), false);
  assert.deepEqual(namesInCategory(result.next, 'News'), ['Alpha', 'Gamma']);
});

test('matches changed stream URLs, logos and metadata by tvg-id', () => {
  const current = sampleCurrent();
  const result = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha HD', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a2.png', url: 'http://example.invalid/a-new' },
          { name: 'Beta', tvgId: 'beta', tvgLogo: 'http://logo.invalid/b.png', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
  const alpha = result.next.channels.find((channel) => channel.tvgId === 'alpha');
  assert.equal(alpha.url, 'http://example.invalid/a-new');
  assert.equal(alpha.tvgLogo, 'http://logo.invalid/a2.png');
  assert.equal(alpha.name, 'Alpha HD');
  assert.equal(result.comparison.updatedUrls.length, 1);
  assert.equal(result.comparison.updatedLogos.length, 1);
  assert.equal(result.comparison.updatedMetadata.length >= 1, true);
});

test('does not move channels between categories automatically', () => {
  const current = sampleCurrent();
  const result = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a' },
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  }));
  const alpha = result.next.channels.find((channel) => channel.tvgId === 'alpha');
  assert.equal(alpha.categoryKey, 'News');
  assert.equal(result.comparison.ignoredCategoryMoves.length, 1);
  assert.deepEqual(namesInCategory(result.next, 'News'), ['Alpha', 'Beta', 'Gamma']);
});

test('matches channels without tvg-id using name and category', () => {
  const current = parseWorking(buildPlaylist({
    categories: [{
      groupTitle: 'Local',
      channels: [
        { name: 'One', url: 'http://example.invalid/1' },
        { name: 'Two', url: 'http://example.invalid/2' },
      ],
    }],
  }));
  const moved = channelManager.moveToPosition(current.categoryOrders.Local, [current.categoryOrders.Local[1]], 1);
  channelManager.applyCategoryOrder(current, 'Local', moved.order);
  const result = refresh(current, buildPlaylist({
    categories: [{
      groupTitle: 'Local',
      channels: [
        { name: 'One', url: 'http://example.invalid/1-new' },
        { name: 'Two', url: 'http://example.invalid/2' },
      ],
    }],
  }));
  assert.deepEqual(namesInCategory(result.next, 'Local'), ['Two', 'One']);
  assert.equal(result.next.channels.find((channel) => channel.name === 'One').url, 'http://example.invalid/1-new');
});

test('does not silently merge duplicate names or ambiguous tvg-ids', () => {
  const current = parseWorking(buildPlaylist({
    categories: [{
      groupTitle: 'Dupes',
      channels: [
        { name: 'Twin', tvgId: 'same', url: 'http://example.invalid/t1' },
        { name: 'Twin', tvgId: 'same', url: 'http://example.invalid/t2' },
        { name: 'Solo', url: 'http://example.invalid/s1' },
        { name: 'Solo', url: 'http://example.invalid/s2' },
      ],
    }],
  }));
  const incoming = parseWorking(buildPlaylist({
    categories: [{
      groupTitle: 'Dupes',
      channels: [
        { name: 'Twin', tvgId: 'same', url: 'http://example.invalid/t1-new' },
        { name: 'Twin', tvgId: 'same', url: 'http://example.invalid/t2-new' },
        { name: 'Solo', url: 'http://example.invalid/s1-new' },
        { name: 'Solo', url: 'http://example.invalid/s2-new' },
      ],
    }],
  }));
  const comparison = refreshApi.comparePlaylists(current, incoming);
  assert.equal(comparison.ambiguous.length >= 2, true);
  const next = refreshApi.applyRefresh(current, incoming, comparison);
  assert.equal(next.channels.filter((channel) => channel.name === 'Twin').length >= 2, true);
});

test('adds new categories without disturbing existing custom order', () => {
  const current = sampleCurrent();
  const key = 'News';
  const moved = channelManager.moveToPosition(current.categoryOrders[key], [current.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(current, key, moved.order);
  const result = refresh(current, buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a' },
          { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
      {
        groupTitle: 'Kids',
        channels: [
          { name: 'Cartoon', tvgId: 'cartoon', url: 'http://example.invalid/c' },
        ],
      },
    ],
  }));
  assert.deepEqual(namesInCategory(result.next, 'News'), ['Gamma', 'Alpha', 'Beta']);
  assert.equal(result.comparison.newCategories.includes('Kids'), true);
  assert.deepEqual(namesInCategory(result.next, 'Kids'), ['Cartoon']);
});

test('failed download and invalid playlist leave the working playlist unchanged', async () => {
  const current = sampleCurrent();
  const before = namesInCategory(current, 'News').join(',');
  const server = http.createServer((_req, res) => {
    res.writeHead(500);
    res.end('nope');
  });
  const port = await listen(server);
  try {
    const failed = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/playlist.m3u');
    assert.equal(failed.ok, false);
    assert.equal(failed.error.includes('127.0.0.1'), false);
    const invalid = parser.parsePlaylist('');
    assert.equal(invalid.ok, false);
    const hls = parser.parsePlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://example.invalid/seg.ts\n');
    assert.equal(hls.ok, false);
    assert.equal(namesInCategory(current, 'News').join(','), before);
  } finally {
    await close(server);
  }
});

test('interrupted refresh reports a safe error', async () => {
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200);
      res.end('#EXTM3U\n#EXTINF:-1,One\nhttp://example.invalid/1\n');
    }, 300);
  });
  const port = await listen(server);
  const controller = new AbortController();
  try {
    const pending = importPlaylistFromUrl('http://127.0.0.1:' + port + '/slow.m3u', { signal: controller.signal });
    setTimeout(() => controller.abort(), 40);
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.error, /interrupted|could not be reached|timed out/i);
    assert.equal(String(result.error).includes('127.0.0.1'), false);
  } finally {
    await close(server);
  }
});

test('rollback restores the previous working version after a failed apply', () => {
  const current = sampleCurrent();
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.originalPlaylist = stateApi.clonePlaylist(current);
  state.playlist = current;
  state.originalOrders = parser.cloneCategoryOrders(current.categoryOrders);
  const snapshot = refreshApi.captureEditorSnapshot(state);
  const incoming = parseWorking(buildPlaylist({
    categories: [{ groupTitle: 'News', channels: [{ name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a2' }] }],
  }));
  const comparison = refreshApi.comparePlaylists(state.playlist, incoming);
  state.playlist = refreshApi.applyRefresh(state.playlist, incoming, comparison);
  refreshApi.restoreEditorSnapshot(state, snapshot);
  assert.deepEqual(namesInCategory(state.playlist, 'News'), ['Alpha', 'Beta', 'Gamma']);
  assert.equal(state.playlist.channels.length, 5);
});

test('auto save, undo and redo work after refresh', () => {
  const current = sampleCurrent();
  const key = 'News';
  const moved = channelManager.moveToPosition(current.categoryOrders[key], [current.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(current, key, moved.order);
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.sourceType = 'url';
  state.hasProviderUrl = true;
  state.originalPlaylist = stateApi.clonePlaylist(current);
  state.playlist = current;
  state.originalOrders = parser.cloneCategoryOrders(current.categoryOrders);
  const history = historyApi.createHistory(50);
  const before = refreshApi.captureEditorSnapshot(state);
  const incomingText = buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a-new' },
          { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
          { name: 'Echo', tvgId: 'echo', url: 'http://example.invalid/e' },
        ],
      },
    ],
  });
  const incoming = parseWorking(incomingText);
  const comparison = refreshApi.comparePlaylists(state.playlist, incoming);
  state.playlist = refreshApi.applyRefresh(state.playlist, incoming, comparison);
  state.originalPlaylist = stateApi.clonePlaylist(state.playlist);
  state.originalOrders = parser.cloneCategoryOrders(state.playlist.categoryOrders);
  state.contentChanged = true;
  const after = refreshApi.captureEditorSnapshot(state);
  historyApi.pushSnapshot(history, {
    label: 'Refresh playlist from URL',
    before: {
      fileName: before.fileName,
      encoding: before.encoding,
      hasBom: before.hasBom,
      sourceType: before.sourceType,
      selectedCategoryKey: before.selectedCategoryKey,
      lastExportName: before.lastExportName,
      lastRefreshAt: before.lastRefreshAt,
      contentChanged: before.contentChanged,
      hasProviderUrl: before.hasProviderUrl,
      originalOrders: before.originalOrders,
      originalPlaylist: sessionCodec.serializePlaylist(before.originalPlaylist),
      playlist: sessionCodec.serializePlaylist(before.playlist),
    },
    after: {
      fileName: after.fileName,
      encoding: after.encoding,
      hasBom: after.hasBom,
      sourceType: after.sourceType,
      selectedCategoryKey: after.selectedCategoryKey,
      lastExportName: after.lastExportName,
      lastRefreshAt: after.lastRefreshAt,
      contentChanged: after.contentChanged,
      hasProviderUrl: after.hasProviderUrl,
      originalOrders: after.originalOrders,
      originalPlaylist: sessionCodec.serializePlaylist(after.originalPlaylist),
      playlist: sessionCodec.serializePlaylist(after.playlist),
    },
  });

  const snapshot = sessionCodec.serializeEditorSession(state, history);
  assert.equal(sessionCodec.validateSessionSnapshot(snapshot).ok, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-refresh-'));
  const store = createSessionStore({ dir, crypto: createAesCrypto(Buffer.alloc(32, 9)) });
  try {
    const saved = store.save(snapshot, { providerUrl: 'https://user:secret@example.invalid/get.php?password=secret' });
    assert.equal(saved.ok, true);
    const encrypted = fs.readFileSync(path.join(dir, 'session.enc'), 'utf8');
    assert.equal(encrypted.includes('secret'), false);
    const backup = store.saveRefreshBackup(sessionCodec.serializeEditorSession({
      fileName: before.fileName,
      encoding: 'utf8',
      hasBom: false,
      sourceType: 'url',
      selectedCategoryKey: key,
      lastExportName: '',
      originalOrders: before.originalOrders,
      originalPlaylist: before.originalPlaylist,
      playlist: before.playlist,
    }, historyApi.createHistory(10)), { providerUrl: 'https://example.invalid/list.m3u' });
    assert.equal(backup.ok, true);
    assert.equal(store.hasRefreshBackup(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const undo = historyApi.undo(history, state.playlist, channelManager);
  assert.equal(undo.snapshot, true);
  const restored = sessionCodec.revivePlaylist(undo.restore.playlist);
  assert.deepEqual(namesInCategory(restored, key), ['Gamma', 'Alpha', 'Beta']);
  const redo = historyApi.redo(history, restored, channelManager);
  assert.equal(redo.snapshot, true);
  const redone = sessionCodec.revivePlaylist(redo.restore.playlist);
  assert.equal(redone.channels.find((channel) => channel.tvgId === 'alpha').url, 'http://example.invalid/a-new');
});

test('refresh does not overwrite the original imported file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-refresh-original-'));
  const originalPath = path.join(dir, 'original.m3u');
  const text = buildPlaylist({
    categories: [{ groupTitle: 'News', channels: [{ name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a' }] }],
  });
  fs.writeFileSync(originalPath, text);
  const before = fs.readFileSync(originalPath);
  const current = parseWorking(text);
  refresh(current, buildPlaylist({
    categories: [{ groupTitle: 'News', channels: [{ name: 'Alpha', tvgId: 'alpha', url: 'http://example.invalid/a2' }] }],
  }));
  assert.deepEqual(fs.readFileSync(originalPath), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refresh of 25,000 channels preserves custom order', () => {
  const categories = [];
  for (let c = 0; c < 50; c += 1) {
    const channels = [];
    for (let i = 0; i < 500; i += 1) {
      channels.push({
        name: 'Channel ' + c + '-' + i,
        tvgId: 'id-' + c + '-' + i,
        url: 'http://example.invalid/live/' + c + '/' + i,
      });
    }
    categories.push({ groupTitle: 'CAT ' + c, channels });
  }
  const current = parseWorking(buildPlaylist({ categories }));
  const key = 'CAT 7';
  const order = current.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[499]], 1);
  channelManager.applyCategoryOrder(current, key, moved.order);

  const refreshedCategories = categories.map((category, c) => ({
    groupTitle: category.groupTitle,
    channels: category.channels.map((channel, i) => Object.assign({}, channel, {
      url: 'http://example.invalid/live-new/' + c + '/' + i,
    })),
  }));
  refreshedCategories[7].channels.push({
    name: 'Channel 7-new',
    tvgId: 'id-7-new',
    url: 'http://example.invalid/live-new/7/new',
  });

  const started = Date.now();
  const result = refresh(current, buildPlaylist({ categories: refreshedCategories }));
  const elapsed = Date.now() - started;
  assert.equal(result.next.channels.length, 25001);
  assert.equal(result.next.channelsById[result.next.categoryOrders[key][0]].tvgId, 'id-7-499');
  assert.equal(result.next.channelsById[result.next.categoryOrders[key][500]].tvgId, 'id-7-new');
  assert.equal(result.next.channelsById[result.next.categoryOrders['CAT 8'][0]].tvgId, 'id-8-0');
  assert.equal(result.comparison.updatedUrls.length, 25000);
  assert.equal(elapsed < 20000, true, 'refresh took ' + elapsed + 'ms');
  const exported = validation.validateExport(result.next, result.next);
  assert.equal(exported.ok, true, (exported.issues || []).join('; '));
});
