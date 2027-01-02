'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Module = require('module');
const { pathToFileURL } = require('url');
const parser = require('../src/js/parser');
const stateApi = require('../src/js/state');
const historyApi = require('../src/js/history');
const channelManager = require('../src/js/channel-manager');
const sessionCodec = require('../src/js/session');
const refreshApi = require('../src/js/refresh');
const exporter = require('../src/js/exporter');
const validation = require('../src/js/validation');
const clearApi = require('../src/js/clear-playlist');
const { createAesCrypto } = require('../electron/session-crypto');
const { createVersionStore } = require('../electron/version-store');
const { APP_PAGE } = require('../electron/ipc-guard');
const { buildPlaylist, namesInCategory } = require('./helpers');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
const other = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-unicode.m3u8'), 'utf8');
const testCrypto = createAesCrypto(Buffer.alloc(32, 7));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-clear-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function editor(text, sourceType) {
  const parsed = parser.parsePlaylist(text === undefined ? fixture : text);
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.sourceType = sourceType || 'file';
  state.hasProviderUrl = sourceType === 'url';
  state.originalPlaylist = stateApi.clonePlaylist(parsed);
  state.playlist = stateApi.clonePlaylist(parsed);
  state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
  state.selectedCategoryKey = parsed.categories[0] ? parsed.categories[0].key : null;
  return { state, history: historyApi.createHistory(50) };
}

function snapshotOf(ed) {
  return sessionCodec.serializeEditorSession(ed.state, ed.history);
}

function exportOf(ed) {
  return exporter.exportPlaylist(ed.state.playlist).text;
}

function clear(ed, overrides) {
  return clearApi.clearPlaylist(Object.assign({
    state: ed.state,
    history: ed.history,
    confirm: async () => true,
    backup: async () => ({ ok: true, version: { id: 'backup', number: 1 } }),
  }, overrides));
}

function restore(ed, result) {
  const s = result.restore;
  refreshApi.restoreEditorSnapshot(ed.state, Object.assign({}, s, {
    originalPlaylist: sessionCodec.revivePlaylist(s.originalPlaylist),
    playlist: sessionCodec.revivePlaylist(s.playlist),
  }));
}

function loadIpc(userData, secure) {
  const handlers = {};
  const ui = { open: '', save: '' };
  const electron = {
    app: { getPath: () => userData },
    BrowserWindow: { fromWebContents: () => null },
    clipboard: { writeText() {} },
    safeStorage: {
      isAsyncEncryptionAvailable: async () => secure !== false,
      encryptStringAsync: async (text) => Buffer.from('wrapped:' + text),
      decryptStringAsync: async (buffer) => ({ shouldReEncrypt: false, result: buffer.toString().slice(8) }),
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [ui.open] }),
      showSaveDialog: async () => ({ canceled: false, filePath: ui.save }),
      showMessageBox: async () => ({ response: 0 }),
    },
  };
  const id = require.resolve('../electron/ipc-handlers');
  delete require.cache[id];
  const originalLoad = Module._load;
  Module._load = function (name, ...rest) {
    return name === 'electron' ? electron : originalLoad.call(this, name, ...rest);
  };
  let ipc;
  try {
    ipc = require(id);
  } finally {
    Module._load = originalLoad;
  }
  ipc.registerIpcHandlers({ handle: (channel, fn) => { handlers[channel] = fn; } }, { allowPrivateNetwork: true });
  const mainFrame = { processId: 1, routingId: 2, parent: null, url: pathToFileURL(APP_PAGE).href };
  const call = (channel, payload) => handlers[channel]({ sender: { mainFrame }, senderFrame: mainFrame }, payload);
  return { ui, call, backup: (snapshot) => call('versions:backup-before-clear', { snapshot }) };
}

test('clearing asks for confirmation before doing anything', async () => {
  const ed = editor();
  const asked = [];
  let backedUp = false;
  let answer;
  const pending = clear(ed, {
    confirm: (message) => { asked.push(message); return new Promise((resolve) => { answer = resolve; }); },
    backup: async () => { backedUp = true; return { ok: true, version: { id: 'x' } }; },
  });
  assert.deepEqual(asked, ['Are you sure you want to clear the current playlist?']);
  assert.equal(backedUp, false);
  assert.equal(ed.state.playlist.channels.length, 7);
  answer(true);
  assert.equal((await pending).ok, true);
  assert.equal(backedUp, true);
});

test('cancelling leaves all data unchanged', async () => {
  const ed = editor();
  const before = JSON.stringify(ed);
  let touched = false;
  const result = await clear(ed, {
    confirm: async () => false,
    onConfirmed: () => { touched = true; },
    backup: async () => { touched = true; },
  });
  assert.equal(result.canceled, true);
  assert.equal(touched, false);
  assert.equal(JSON.stringify(ed), before);
});

test('a failed backup cancels clearing with an understandable error', async (t) => {
  const failures = [
    async () => ({ ok: false, error: 'Disk full.' }),
    async () => { throw new Error('boom'); },
    async () => null,
    async () => ({ ok: true, skipped: true }),
    loadIpc(tempDir(t), false).backup,
  ];
  for (const backup of failures) {
    const ed = editor();
    const before = JSON.stringify(ed);
    const result = await clear(ed, { backup });
    assert.equal(result.ok, false);
    assert.match(result.error, /not cleared because a backup could not be created/);
    assert.equal(JSON.stringify(ed), before);
  }
});

test('the version store reports write failures and unreadable backups', (t) => {
  const dir = tempDir(t);
  const blocked = path.join(dir, 'file');
  fs.writeFileSync(blocked, 'x');
  const unwritable = createVersionStore({ dir: blocked, crypto: testCrypto });
  assert.equal(unwritable.createBackup({ snapshot: snapshotOf(editor()) }).ok, false);

  const store = createVersionStore({ dir: path.join(dir, 'v'), crypto: testCrypto });
  const version = store.create({ snapshot: snapshotOf(editor()) }).version;
  fs.writeFileSync(path.join(dir, 'v', 'v-' + version.id + '.enc'), 'damaged');
  assert.equal(store.createBackup({ snapshot: snapshotOf(editor()) }).ok, false);
});

test('clearing removes every channel and keeps a valid empty playlist', async () => {
  for (const text of [fixture, '#EXTINF:-1,One\nhttp://example.invalid/1']) {
    const ed = editor(text);
    const count = ed.state.playlist.channels.length;
    const result = await clear(ed);
    assert.equal(result.clearedCount, count);
    assert.equal(ed.state.playlist.channels.length, 0);
    assert.equal(ed.state.playlist.categories.length, 0);
    assert.equal(ed.state.playlist.stats.channelCount, 0);
    assert.equal(ed.state.playlist.stats.categoryCount, 0);
    assert.equal(ed.state.fileName, 'sample.m3u');
    assert.equal(sessionCodec.validateSessionSnapshot(snapshotOf(ed)).ok, true);
    assert.equal(validation.validateExport(ed.state.originalPlaylist, ed.state.playlist).ok, true);
    assert.equal(clearApi.isCleared(ed.state, ed.history), true);
  }
});

test('undo restores the cleared playlist with its custom order, even after a reload', async () => {
  const ed = editor();
  const key = ed.state.selectedCategoryKey;
  const ids = ed.state.playlist.categoryOrders[key];
  const moved = channelManager.applyCategoryOrder(ed.state.playlist, key, channelManager.moveToPosition(ids, [ids[3]], 1).order);
  historyApi.push(ed.history, { categoryKey: key, before: moved.before, after: moved.after });
  const expected = exportOf(ed);
  await clear(ed);

  const saved = JSON.parse(JSON.stringify(snapshotOf(ed)));
  ed.history = sessionCodec.reviveHistory(saved.history);
  ed.state.playlist = sessionCodec.revivePlaylist(saved.workingPlaylist);
  assert.equal(clearApi.isCleared(ed.state, ed.history), true);

  restore(ed, historyApi.undo(ed.history, ed.state.playlist, channelManager));
  assert.equal(exportOf(ed), expected);
  assert.equal(namesInCategory(ed.state.playlist, key)[0], 'Klan TV');
  assert.equal(ed.state.selectedCategoryKey, key);
  assert.equal(validation.validateExport(ed.state.originalPlaylist, ed.state.playlist).ok, true);

  restore(ed, await clearApi.redoClear({ state: ed.state, history: ed.history, verify: async (id) => ({ ok: id === 'backup' }) }));
  assert.equal(ed.state.playlist.channels.length, 0);
  restore(ed, historyApi.undo(ed.history, ed.state.playlist, channelManager));
  assert.equal(historyApi.undo(ed.history, ed.state.playlist, channelManager).ok, true);
  assert.equal(namesInCategory(ed.state.playlist, key)[0], 'RTK 1');
});

test('clearing preserves files, the saved session, and existing versions', async (t) => {
  const dir = tempDir(t);
  const { ui, call, backup } = loadIpc(path.join(dir, 'data'));
  const original = path.join(dir, 'original.m3u');
  const neighbour = path.join(dir, 'other.m3u8');
  const exported = path.join(dir, 'exported.m3u');
  fs.writeFileSync(original, fixture);
  fs.writeFileSync(neighbour, other);

  ui.open = neighbour;
  await call('playlist:open');
  const first = (await call('versions:create', { snapshot: snapshotOf(editor(other)) })).version;
  await call('session:prefs-set', { autoVersionSnapshots: false, maxVersions: 1 });

  ui.open = original;
  await call('playlist:open');
  const ed = editor();
  ui.save = exported;
  await call('playlist:export', { content: fixture });
  await call('session:save', snapshotOf(ed));
  const sessionFile = path.join(dir, 'data', 'session', 'session.enc');
  const sessionBefore = fs.readFileSync(sessionFile);

  const result = await clear(ed, { backup });
  assert.equal(result.ok, true);
  assert.deepEqual(fs.readFileSync(sessionFile), sessionBefore);
  const versions = (await call('versions:list')).versions;
  assert.deepEqual(versions.map((v) => v.id), [first.id, result.backup.id]);
  assert.equal(versions[1].description, 'Backup before clearing playlist');

  // Auto Save of the cleared state only touches the recovery session.
  assert.equal((await call('session:save', snapshotOf(ed))).ok, true);
  assert.equal((await call('session:load')).session.workingPlaylist.channels.length, 0);
  ui.save = original;
  assert.match((await call('playlist:export', { content: exportOf(ed), saveChanges: true })).error, /no channels/);
  assert.match((await call('playlist:export', { content: fixture, saveChanges: true })).error, /cannot be overwritten/);

  const restored = await call('versions:restore', { id: result.backup.id, snapshot: snapshotOf(ed) });
  assert.equal(restored.session.workingPlaylist.channels.length, 7);
  assert.equal(fs.readFileSync(original, 'utf8'), fixture);
  assert.equal(fs.readFileSync(neighbour, 'utf8'), other);
  assert.equal(fs.readFileSync(exported, 'utf8'), fixture);
});

test('clearing keeps the provider URL unchanged', async (t) => {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.end(fixture); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { call, backup } = loadIpc(tempDir(t));
  await call('playlist:import-url', { url: 'http://127.0.0.1:' + server.address().port + '/list.m3u?type=m3u' });

  const ed = editor(fixture, 'url');
  assert.equal((await clear(ed, { backup })).ok, true);
  assert.equal(ed.state.hasProviderUrl, true);
  assert.equal(hits.length, 1);
  await call('session:save', snapshotOf(ed));
  const refreshed = await call('playlist:refresh-url');
  assert.deepEqual(hits, ['GET /list.m3u?type=m3u', 'GET /list.m3u?type=m3u']);

  const incoming = parser.parsePlaylist(refreshed.text);
  const comparison = refreshApi.comparePlaylists(ed.state.playlist, incoming);
  assert.equal(refreshApi.validateRefresh(ed.state.playlist, incoming, comparison).ok, true);
  assert.equal(refreshApi.applyRefresh(ed.state.playlist, incoming, comparison).channels.length, 7);
});

test('empty playlists cannot be cleared', async () => {
  assert.equal(clearApi.canClear(stateApi.createState()), false);
  const ed = editor('#EXTM3U\n');
  assert.equal(clearApi.canClear(ed.state), false);
  const result = await clear(ed, { confirm: async () => assert.fail('should not ask') });
  assert.equal(result.empty, true);
  assert.equal(clearApi.isCleared(ed.state, ed.history), false);

  const cleared = editor();
  await clear(cleared);
  assert.equal(clearApi.canClear(cleared.state), false);
  assert.equal((await clear(cleared)).empty, true);
  assert.equal(cleared.history.undoStack.length, 1);
});

test('a 25,000 channel playlist can be backed up, cleared, and restored', async (t) => {
  const categories = Array.from({ length: 100 }, (_, c) => ({
    groupTitle: 'Group ' + c,
    channels: Array.from({ length: 250 }, (__, i) => ({ tvgId: 'id' + c + '-' + i, name: 'Channel ' + i })),
  }));
  const text = buildPlaylist({ categories });
  const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto });
  const ed = editor(text);
  const result = await clear(ed, { backup: async (snapshot) => store.createBackup({ snapshot }) });
  assert.equal(result.clearedCount, 25000);
  assert.equal(ed.state.playlist.channels.length, 0);
  assert.equal(store.get(result.backup.id).version.channelCount, 25000);
  restore(ed, historyApi.undo(ed.history, ed.state.playlist, channelManager));
  assert.equal(exportOf(ed), text);
});
