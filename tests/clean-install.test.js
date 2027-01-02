'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const manifest = require('../package.json');
const stateApi = require('../src/js/state');
const historyApi = require('../src/js/history');
const { createAesCrypto } = require('../electron/session-crypto');
const { createSessionStore } = require('../electron/session-store');
const { createVersionStore } = require('../electron/version-store');
const { createServedPlaylistStore } = require('../electron/served-playlist');
const { PACKAGE_PATTERNS, inspectFile, inspectSource } = require('../scripts/check-package-content');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('a new editor and new storage start empty', (t) => {
  const state = stateApi.createState();
  assert.equal(state.playlist, null);
  assert.equal(state.originalPlaylist, null);
  assert.equal(state.fileName, '');
  assert.equal(state.hasProviderUrl, false);
  const history = historyApi.createHistory(10);
  assert.deepEqual([history.undoStack, history.redoStack], [[], []]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-clean-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const crypto = createAesCrypto(Buffer.alloc(32, 5));
  const sessions = createSessionStore({ dir, crypto });
  assert.deepEqual(sessions.load(), { ok: false, empty: true });
  assert.equal(sessions.hasRefreshBackup(), false);
  assert.deepEqual(createVersionStore({ dir: path.join(dir, 'versions'), crypto }).list(), []);
  assert.equal(createServedPlaylistStore(path.join(dir, 'served'), crypto).hasPlaylist(), false);
});

test('playlists load only through the import actions', () => {
  const app = read('src/js/app.js');
  assert.equal(app.match(/applyImportedPlaylist\(/g).length, 3, 'definition plus two import actions');
  assert.equal(/loadFromText\(/.test(app), false);
  assert.equal(/process\.argv|open-file/.test(read('electron/main.js')), false);
});

test('the package is limited to application source', () => {
  assert.deepEqual(manifest.build.files, PACKAGE_PATTERNS);
  ['extraFiles', 'extraResources', 'fileAssociations'].forEach((key) => {
    assert.equal(manifest.build[key], undefined, key);
    assert.equal(manifest.build.win[key], undefined, key);
  });
  assert.equal(manifest.build.nsis.include, undefined);
  assert.equal(manifest.build.nsis.script, undefined);
  assert.notEqual(manifest.build.nsis.deleteAppDataOnUninstall, true);
  ['dist', 'pack'].forEach((name) => assert.match(manifest.scripts[name], /^node scripts\/check-package-content\.js && /));
  assert.deepEqual(inspectSource(), []);
});

test('the content check catches playlists, providers, and user data', () => {
  const fixture = read('tests/fixtures/sample-multicategory.m3u');
  assert.ok(inspectFile('src/demo.m3u', '').length);
  assert.ok(inspectFile('electron/session.enc', '').length);
  assert.ok(inspectFile('tests/helpers.js', '').length);
  [
    fixture,
    'const demo = ' + JSON.stringify(fixture),
    "const url = 'http://tv.provider.test/list';",
    "const q = '?username=bob&password=pw';",
    "const p = 'C:\\\\Users\\\\someone\\\\list';",
    "require('../tests/helpers');",
  ].forEach((text) => assert.ok(inspectFile('src/js/app.js', text).length, text));
});

test('unreadable recovery data is kept when a new session is saved', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-keep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const crypto = createAesCrypto(Buffer.alloc(32, 6));
  const parsed = require('../src/js/parser').parsePlaylist(read('tests/fixtures/sample-unicode.m3u8'));
  const state = Object.assign(stateApi.createState(), {
    fileName: 'mine.m3u8', playlist: parsed, originalPlaylist: parsed, originalOrders: parsed.categoryOrders,
  });
  const snapshot = require('../src/js/session').serializeEditorSession(state, historyApi.createHistory(10));
  const current = path.join(dir, 'session.enc');
  const backup = path.join(dir, 'session.bak');
  const refresh = path.join(dir, 'refresh.bak');
  const kept = () => fs.readdirSync(dir).filter((name) => name.includes('.unreadable-'))
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).sort();

  let store = createSessionStore({ dir, crypto });
  fs.writeFileSync(current, 'only-current');
  assert.match(store.load().error, /could not be restored/);
  assert.equal(store.save(snapshot).ok, true);
  assert.deepEqual(kept(), ['only-current']);

  store.save(snapshot);
  const good = fs.readFileSync(backup);
  fs.writeFileSync(current, 'damaged-current');
  store = createSessionStore({ dir, crypto });
  assert.equal(store.load().recoveredFromBackup, true);
  assert.equal(store.save(snapshot).ok, true);
  assert.deepEqual(fs.readFileSync(backup), good);

  fs.writeFileSync(backup, 'damaged-backup');
  fs.writeFileSync(refresh, 'damaged-refresh');
  store = createSessionStore({ dir, crypto });
  assert.equal(store.save(snapshot).ok, true);
  assert.equal(store.saveRefreshBackup(snapshot).ok, true);
  assert.deepEqual(kept(), ['damaged-backup', 'damaged-current', 'damaged-refresh', 'only-current']);
  assert.equal(store.load().ok, true);

  store.clear();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the empty editor shows the first-launch message', () => {
  const message = '<h3>No playlist loaded.</h3> <p>Import your M3U or M3U8 file to get started.</p>';
  assert.ok(read('src/index.html').includes(message));
  assert.ok(read('src/js/app.js').includes(message));
});