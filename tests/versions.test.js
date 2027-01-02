'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const parser = require('../src/js/parser');
const stateApi = require('../src/js/state');
const channelManager = require('../src/js/channel-manager');
const historyApi = require('../src/js/history');
const sessionCodec = require('../src/js/session');
const refreshApi = require('../src/js/refresh');
const versionsApi = require('../src/js/versions');
const { createAesCrypto } = require('../electron/session-crypto');
const { createSessionStore } = require('../electron/session-store');
const { createVersionStore } = require('../electron/version-store');
const { buildPlaylist, namesInCategory } = require('./helpers');

function createEditor(text, sourceType) {
  const parsed = parser.parsePlaylist(text);
  const state = stateApi.createState();
  state.fileName = sourceType === 'url' ? 'remote.m3u' : 'local.m3u';
  state.sourceType = sourceType || 'file';
  state.hasProviderUrl = sourceType === 'url';
  state.originalPlaylist = stateApi.clonePlaylist(parsed);
  state.playlist = stateApi.clonePlaylist(parsed);
  state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
  state.selectedCategoryKey = parsed.categories[0].key;
  return { state, history: historyApi.createHistory(50) };
}

function snapshotOf(editor) {
  return sessionCodec.serializeEditorSession(editor.state, editor.history);
}

function createStores() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-versions-'));
  const crypto = createAesCrypto(Buffer.alloc(32, 3));
  return {
    dir,
    versions: createVersionStore({ dir: path.join(dir, 'versions'), crypto, maxVersions: 20 }),
    sessions: createSessionStore({ dir, crypto }),
  };
}

const sampleText = buildPlaylist({
  categories: [
    {
      groupTitle: 'News',
      channels: [
        { name: 'Alpha', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a.png', url: 'http://example.invalid/a' },
        { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
        { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
      ],
    },
    {
      groupTitle: 'Sports',
      channels: [
        { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
      ],
    },
  ],
});

test('automatic and manual snapshots store version metadata', () => {
  const stores = createStores();
  try {
    const local = createEditor(sampleText, 'file');
    const url = createEditor(sampleText, 'url');
    const first = stores.versions.create({
      snapshot: snapshotOf(local),
      reason: 'Imported local playlist',
      description: 'Imported local playlist',
    });
    const second = stores.versions.create({
      snapshot: snapshotOf(url),
      reason: 'Imported playlist from URL',
      description: 'Imported playlist from URL',
      force: true,
    });
    const manual = stores.versions.create({
      snapshot: snapshotOf(url),
      reason: 'Manual version',
      description: 'Evening edit',
      force: true,
    });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(manual.version.description, 'Evening edit');
    const listed = stores.versions.list();
    assert.equal(listed.length, 3);
    assert.equal(listed[0].sourceType, 'file');
    assert.equal(listed[1].sourceType, 'url');
    assert.equal(listed[2].channelCount, 4);
    assert.equal(listed[2].categoryCount, 2);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('duplicate versions are skipped when content has not changed', () => {
  const stores = createStores();
  try {
    const editor = createEditor(sampleText, 'file');
    const first = stores.versions.create({ snapshot: snapshotOf(editor), description: 'First' });
    const duplicate = stores.versions.create({ snapshot: snapshotOf(editor), description: 'Second' });
    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(stores.versions.list().length, 1);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('compares added, removed, updated and reordered channels', () => {
  const left = createEditor(sampleText, 'file');
  const key = 'News';
  const moved = channelManager.moveToPosition(left.state.playlist.categoryOrders[key], [left.state.playlist.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(left.state.playlist, key, moved.order);
  const rightText = buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha HD', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a2.png', url: 'http://example.invalid/a-new' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
          { name: 'Zeta', tvgId: 'zeta', url: 'http://example.invalid/z' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
        ],
      },
    ],
  });
  const right = createEditor(rightText, 'file');
  const comparison = versionsApi.comparePlaylists(left.state.playlist, right.state.playlist);
  assert.equal(comparison.addedChannels.some((item) => item.name === 'Zeta'), true);
  assert.equal(comparison.removedChannels.some((item) => item.name === 'Beta'), true);
  assert.equal(comparison.changedUrls.length, 1);
  assert.equal(comparison.changedLogos.length, 1);
  assert.equal(comparison.changedMetadata.length >= 1, true);
  assert.equal(comparison.changedOrdering.length >= 1, true);
});

test('restore keeps custom order and can roll back to the previous snapshot', () => {
  const editor = createEditor(sampleText, 'file');
  const key = 'News';
  const moved = channelManager.moveToPosition(editor.state.playlist.categoryOrders[key], [editor.state.playlist.categoryOrders[key][2]], 1);
  channelManager.applyCategoryOrder(editor.state.playlist, key, moved.order);
  const stores = createStores();
  try {
    const saved = stores.versions.create({ snapshot: snapshotOf(editor), description: 'Custom order' });
    const loaded = stores.versions.get(saved.version.id);
    const restored = sessionCodec.revivePlaylist(loaded.version.snapshot.workingPlaylist);
    assert.deepEqual(namesInCategory(restored, key), ['Gamma', 'Alpha', 'Beta']);

    const backup = snapshotOf(editor);
    editor.state.playlist.categoryOrders[key] = editor.state.originalOrders[key].slice();
    const rolled = sessionCodec.revivePlaylist(backup.workingPlaylist);
    assert.deepEqual(namesInCategory(rolled, key), ['Gamma', 'Alpha', 'Beta']);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('encrypts version data and detects tampering', () => {
  const stores = createStores();
  try {
    const editor = createEditor(sampleText, 'url');
    const saved = stores.versions.create({
      snapshot: snapshotOf(editor),
      description: 'password=secret https://user:pass@example.invalid/list.m3u',
    });
    const versionFile = path.join(stores.dir, 'versions', 'v-' + saved.version.id + '.enc');
    const encrypted = fs.readFileSync(versionFile, 'utf8');
    assert.equal(encrypted.includes('http://example.invalid/a'), false);
    assert.equal(encrypted.includes('secret'), false);
    assert.equal(saved.version.description.includes('secret'), false);
    assert.equal(saved.version.description.includes('example.invalid'), false);
    fs.writeFileSync(versionFile, '{bad');
    const loaded = stores.versions.get(saved.version.id);
    assert.equal(loaded.ok, false);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('deletes versions with protection for the latest snapshot', () => {
  const stores = createStores();
  try {
    const editor = createEditor(sampleText, 'file');
    const first = stores.versions.create({ snapshot: snapshotOf(editor), description: 'One', force: true });
    editor.state.fileName = 'changed.m3u';
    const second = stores.versions.create({ snapshot: snapshotOf(editor), description: 'Two', force: true });
    const blocked = stores.versions.remove(second.version.id);
    assert.equal(blocked.ok, false);
    const removed = stores.versions.remove(first.version.id);
    assert.equal(removed.ok, true);
    assert.equal(stores.versions.list().length, 1);
    assert.equal(stores.versions.latest().id, second.version.id);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('retention policy never deletes the latest version', () => {
  const stores = createStores();
  try {
    stores.versions.setMaxVersions(2);
    const editor = createEditor(sampleText, 'file');
    stores.versions.create({ snapshot: snapshotOf(editor), description: 'One', force: true });
    editor.state.fileName = 'two.m3u';
    stores.versions.create({ snapshot: snapshotOf(editor), description: 'Two', force: true });
    editor.state.fileName = 'three.m3u';
    const latest = stores.versions.create({ snapshot: snapshotOf(editor), description: 'Three', force: true });
    const listed = stores.versions.list();
    assert.equal(listed.length, 2);
    assert.equal(listed[listed.length - 1].id, latest.version.id);
    stores.sessions.writePrefs({ maxVersions: 2, autoVersionSnapshots: false });
    const prefs = stores.sessions.readPrefs();
    assert.equal(prefs.maxVersions, 2);
    assert.equal(prefs.autoVersionSnapshots, false);
    assert.equal(prefs.autoSaveEnabled, true);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('version store handles 25,000 channels', () => {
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
  const editor = createEditor(buildPlaylist({ categories }), 'url');
  const key = 'CAT 7';
  const order = editor.state.playlist.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[499]], 1);
  channelManager.applyCategoryOrder(editor.state.playlist, key, moved.order);
  const stores = createStores();
  try {
    const started = Date.now();
    const saved = stores.versions.create({ snapshot: snapshotOf(editor), description: 'Large playlist' });
    const loaded = stores.versions.get(saved.version.id);
    const restored = sessionCodec.revivePlaylist(loaded.version.snapshot.workingPlaylist);
    assert.equal(saved.ok, true);
    assert.equal(restored.channels.length, 25000);
    assert.equal(restored.channelsById[restored.categoryOrders[key][0]].tvgId, 'id-7-499');
    assert.equal(Date.now() - started < 15000, true);
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('creating versions does not overwrite the original playlist file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-version-original-'));
  const originalPath = path.join(dir, 'original.m3u');
  fs.writeFileSync(originalPath, sampleText);
  const before = fs.readFileSync(originalPath);
  const stores = createStores();
  try {
    const editor = createEditor(sampleText, 'file');
    stores.versions.create({ snapshot: snapshotOf(editor), description: 'Original protected' });
    stores.sessions.save(snapshotOf(editor), { originalPath });
    assert.deepEqual(fs.readFileSync(originalPath), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});

test('auto save and refresh snapshots remain compatible', () => {
  const editor = createEditor(sampleText, 'url');
  const incoming = parser.parsePlaylist(buildPlaylist({
    categories: [
      {
        groupTitle: 'News',
        channels: [
          { name: 'Alpha', tvgId: 'alpha', tvgLogo: 'http://logo.invalid/a.png', url: 'http://example.invalid/a-new' },
          { name: 'Beta', tvgId: 'beta', url: 'http://example.invalid/b' },
          { name: 'Gamma', tvgId: 'gamma', url: 'http://example.invalid/g' },
        ],
      },
      {
        groupTitle: 'Sports',
        channels: [
          { name: 'Delta', tvgId: 'delta', url: 'http://example.invalid/d' },
        ],
      },
    ],
  }));
  const comparison = refreshApi.comparePlaylists(editor.state.playlist, incoming);
  editor.state.playlist = refreshApi.applyRefresh(editor.state.playlist, incoming, comparison);
  editor.state.originalPlaylist = stateApi.clonePlaylist(editor.state.playlist);
  editor.state.originalOrders = parser.cloneCategoryOrders(editor.state.playlist.categoryOrders);
  const stores = createStores();
  try {
    const snapshot = snapshotOf(editor);
    assert.equal(sessionCodec.validateSessionSnapshot(snapshot).ok, true);
    const savedSession = stores.sessions.save(snapshot);
    assert.equal(savedSession.ok, true);
    const savedVersion = stores.versions.create({
      snapshot,
      reason: 'Refresh Playlist from URL',
      description: 'Refresh Playlist from URL',
    });
    assert.equal(savedVersion.ok, true);
    const loaded = stores.versions.get(savedVersion.version.id);
    const restored = sessionCodec.revivePlaylist(loaded.version.snapshot.workingPlaylist);
    assert.equal(restored.channels.find((channel) => channel.tvgId === 'alpha').url, 'http://example.invalid/a-new');
  } finally {
    fs.rmSync(stores.dir, { recursive: true, force: true });
  }
});
