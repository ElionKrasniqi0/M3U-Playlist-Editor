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
const { createAesCrypto } = require('../electron/session-crypto');
const { createSessionStore } = require('../electron/session-store');
const { buildPlaylist } = require('./helpers');

function createTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-session-'));
  const store = createSessionStore({
    dir,
    crypto: createAesCrypto(Buffer.alloc(32, 7)),
  });
  return { dir, store };
}

function createEditorState(text) {
  const parsed = parser.parsePlaylist(text);
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.originalPlaylist = stateApi.clonePlaylist(parsed);
  state.playlist = stateApi.clonePlaylist(parsed);
  state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
  state.selectedCategoryKey = parsed.categories[0].key;
  return { parsed, state, history: historyApi.createHistory(250) };
}

test('saves and restores category order, metadata and undo history', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const { state, history } = createEditorState(fixture);
  const key = 'EU | ALBANIA';
  const order = state.playlist.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[3]], 1);
  const applied = channelManager.applyCategoryOrder(state.playlist, key, moved.order);
  historyApi.push(history, { categoryKey: key, before: applied.before, after: applied.after, label: 'Move' });

  const snapshot = sessionCodec.serializeEditorSession(state, history);
  const { dir, store } = createTempStore();
  try {
    const saved = store.save(snapshot);
    assert.equal(saved.ok, true);
    const loaded = store.load();
    assert.equal(loaded.ok, true);
    const working = sessionCodec.revivePlaylist(loaded.session.workingPlaylist);
    assert.equal(working.channelsById[working.categoryOrders[key][0]].name, 'Klan TV');
    assert.equal(working.channels[0].url, state.originalPlaylist.channels[0].url);
    assert.equal(loaded.session.history.undoStack.length, 1);
    assert.equal(sessionCodec.validateSessionSnapshot(loaded.session).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recovers from backup after a corrupt current session file', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const { state, history } = createEditorState(fixture);
  const snapshot = sessionCodec.serializeEditorSession(state, history);
  const { dir, store } = createTempStore();
  try {
    store.save(snapshot);
    store.save(snapshot);
    fs.writeFileSync(path.join(dir, 'session.enc'), '{not-valid');
    const loaded = store.load();
    assert.equal(loaded.ok, true);
    assert.equal(loaded.recoveredFromBackup, true);
    assert.equal(loaded.session.workingPlaylist.channels.length, 7);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('session save does not overwrite the original playlist file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-original-'));
  const originalPath = path.join(dir, 'original.m3u');
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  fs.writeFileSync(originalPath, fixture);
  const before = fs.readFileSync(originalPath);
  const { state, history } = createEditorState(fixture);
  const key = 'EU | ALBANIA';
  const moved = channelManager.moveToPosition(state.playlist.categoryOrders[key], [state.playlist.categoryOrders[key][3]], 1);
  channelManager.applyCategoryOrder(state.playlist, key, moved.order);
  const snapshot = sessionCodec.serializeEditorSession(state, history);
  const storeInfo = createTempStore();
  try {
    const saved = storeInfo.store.save(snapshot, { originalPath });
    assert.equal(saved.ok, true);
    assert.deepEqual(fs.readFileSync(originalPath), before);
    const encrypted = fs.readFileSync(path.join(storeInfo.dir, 'session.enc'), 'utf8');
    assert.equal(encrypted.includes('http://example.invalid/live/rtk1'), false);
    assert.equal(encrypted.includes(originalPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(storeInfo.dir, { recursive: true, force: true });
  }
});

test('rejects a tampered session that changes a stream URL', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const { state, history } = createEditorState(fixture);
  const snapshot = sessionCodec.serializeEditorSession(state, history);
  snapshot.workingPlaylist.channels[0].url = 'http://example.invalid/changed';
  const validation = sessionCodec.validateSessionSnapshot(snapshot);
  assert.equal(validation.ok, false);
});

test('auto save and restore work with 25,000 channels', () => {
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
  const text = buildPlaylist({ categories });
  const { state, history } = createEditorState(text);
  const key = 'CAT 7';
  const order = state.playlist.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[499]], 1);
  channelManager.applyCategoryOrder(state.playlist, key, moved.order);

  const started = Date.now();
  const snapshot = sessionCodec.serializeEditorSession(state, history);
  const { dir, store } = createTempStore();
  try {
    const saved = store.save(snapshot);
    assert.equal(saved.ok, true);
    const loaded = store.load();
    assert.equal(loaded.ok, true);
    const working = sessionCodec.revivePlaylist(loaded.session.workingPlaylist);
    assert.equal(working.channels.length, 25000);
    assert.equal(working.channelsById[working.categoryOrders[key][0]].tvgId, 'id-7-499');
    assert.equal(working.channelsById[working.categoryOrders['CAT 8'][0]].tvgId, 'id-8-0');
    assert.equal(Date.now() - started < 15000, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('clear removes saved session files', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const { state, history } = createEditorState(fixture);
  const { dir, store } = createTempStore();
  try {
    store.save(sessionCodec.serializeEditorSession(state, history));
    assert.equal(store.hasSession(), true);
    store.clear();
    assert.equal(store.hasSession(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
