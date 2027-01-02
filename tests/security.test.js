'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const Module = require('module');
const { pathToFileURL } = require('url');
const parser = require('../src/js/parser');
const stateApi = require('../src/js/state');
const historyApi = require('../src/js/history');
const sessionCodec = require('../src/js/session');
const refreshApi = require('../src/js/refresh');
const versionsApi = require('../src/js/versions');
const { createLocalPlaylistServer, allowedOrigin, isAllowedClient } = require('../electron/playlist-server');
const { createAesCrypto, loadOrCreateDataKey } = require('../electron/session-crypto');
const { createServedPlaylistStore } = require('../electron/served-playlist');
const { createVersionStore, isValidVersionId } = require('../electron/version-store');
const { checkExportTarget, writeFileAtomic } = require('../electron/path-guard');
const { APP_PAGE, isTrustedSender, guardIpcMain } = require('../electron/ipc-guard');
const { importPlaylistFromUrl, checkRedirect, redactUrl } = require('../electron/url-import');
const { isPublicAddress, isBlockedHost } = require('../electron/net-guard');

const root = path.join(__dirname, '..');
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
const other = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-unicode.m3u8'), 'utf8');
const testCrypto = createAesCrypto(Buffer.alloc(32, 5));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function snapshot(text, sourceType) {
  const parsed = parser.parsePlaylist(text || fixture);
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.sourceType = sourceType || 'file';
  state.originalPlaylist = stateApi.clonePlaylist(parsed);
  state.playlist = stateApi.clonePlaylist(parsed);
  state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
  return sessionCodec.serializeEditorSession(state, historyApi.createHistory(10));
}

function request(url, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: opts.method || 'GET',
      headers: Object.assign({ Connection: 'close' }, opts.headers),
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

function fakeSafeStorage(available) {
  return {
    isAsyncEncryptionAvailable: async () => available !== false,
    encryptStringAsync: async (text) => Buffer.from('wrapped:' + Buffer.from(text).toString('hex')),
    decryptStringAsync: async (buffer) => {
      const text = buffer.toString();
      if (!text.startsWith('wrapped:')) throw new Error('cannot decrypt');
      return { shouldReEncrypt: false, result: Buffer.from(text.slice(8), 'hex').toString() };
    },
  };
}

function trustedEvent(overrides) {
  const mainFrame = { processId: 1, routingId: 2, parent: null, url: pathToFileURL(APP_PAGE).href };
  return { sender: { mainFrame }, senderFrame: Object.assign({}, mainFrame, overrides) };
}

function loadIpc(userData, safeStorage) {
  const handlers = {};
  const ui = { open: '', save: '', answer: 0 };
  const electron = {
    app: { getPath: () => userData },
    BrowserWindow: { fromWebContents: () => null },
    clipboard: { writeText() {} },
    safeStorage: safeStorage || fakeSafeStorage(),
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [ui.open] }),
      showSaveDialog: async () => ({ canceled: false, filePath: ui.save }),
      showMessageBox: async () => ({ response: ui.answer }),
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
  return { ui, ipc, handlers, call: (channel, payload) => handlers[channel](trustedEvent(), payload) };
}

// Local server

test('server requires the access token and rejects foreign hosts', async (t) => {
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(fixture);
  const { status } = await server.start();
  t.after(() => server.stop());
  const base = 'http://127.0.0.1:' + status.port;
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    const res = await request(base + '/playlist.m3u8', { method, headers: { Origin: 'https://evil.example.invalid' } });
    assert.equal(res.status, 404);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  }
  assert.equal((await request(base + '/' + '0'.repeat(32) + '/playlist.m3u8')).status, 404);
  assert.equal((await request(status.localUrl, { headers: { Host: 'rebind.example.invalid:' + status.port } })).status, 403);
  assert.equal((await request(status.localUrl, { method: 'POST' })).status, 405);
  const ok = await request(status.localUrl);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['access-control-allow-origin'], undefined);
  assert.equal(ok.headers['referrer-policy'], 'no-referrer');
  assert.equal(status.diagnostics.join(' ').includes(new URL(status.localUrl).pathname), false);

  server.resetAccessToken();
  assert.equal((await request(status.localUrl)).status, 404);
  let last;
  for (let i = 0; i < 31; i += 1) last = await request(base + '/playlist.m3u8');
  assert.equal(last.status, 429);
  assert.equal((await request(server.getStatus().localUrl)).status, 200);
});

test('server validates origins and client addresses', () => {
  assert.equal(allowedOrigin('https://player.example.invalid'), 'https://player.example.invalid');
  assert.equal(allowedOrigin('null'), 'null');
  ['*', 'https://a.example.invalid/path', 'javascript:alert(1)', 'chrome-extension://abc', undefined]
    .forEach((origin) => assert.equal(allowedOrigin(origin), ''));
  assert.equal(isAllowedClient('192.168.1.20', false), false);
  assert.equal(isAllowedClient('::ffff:192.168.1.20', true), true);
  assert.equal(isAllowedClient('8.8.8.8', true), false);
});

// Storage

test('data key is never stored unprotected', async (t) => {
  const dir = tempDir(t);
  await assert.rejects(loadOrCreateDataKey(dir, fakeSafeStorage(false)), /Secure storage is unavailable/);
  await assert.rejects(loadOrCreateDataKey(dir, null), /Secure storage is unavailable/);
  assert.deepEqual(fs.readdirSync(dir), []);

  const key = await loadOrCreateDataKey(dir, fakeSafeStorage());
  const stored = fs.readFileSync(path.join(dir, 'data-key.bin'));
  assert.equal(stored.includes(key), false);
  assert.deepEqual(await loadOrCreateDataKey(dir, fakeSafeStorage()), key);
});

test('legacy raw keys are wrapped and unreadable keys are preserved', async (t) => {
  const dir = tempDir(t);
  const keyPath = path.join(dir, 'data-key.bin');
  const legacy = Buffer.alloc(32, 9);
  fs.writeFileSync(keyPath, legacy);
  assert.deepEqual(await loadOrCreateDataKey(dir, fakeSafeStorage()), legacy);
  assert.notDeepEqual(fs.readFileSync(keyPath), legacy);

  fs.writeFileSync(keyPath, 'damaged');
  await assert.rejects(loadOrCreateDataKey(dir, fakeSafeStorage()), /left untouched/);
  assert.equal(fs.readFileSync(keyPath, 'utf8'), 'damaged');
});

test('without secure storage nothing is persisted but editing still works', async (t) => {
  const dir = tempDir(t);
  const { ui, call, ipc } = loadIpc(dir, fakeSafeStorage(false));
  assert.match((await call('session:prefs-get')).storageError, /unavailable/);
  assert.match((await call('session:save', snapshot())).error, /unavailable/);
  assert.equal((await call('versions:list')).ok, false);
  assert.equal((await call('versions:backup-before-clear', { snapshot: snapshot() })).ok, false);
  assert.equal((await call('session:refresh-backup-save', snapshot())).ok, false);
  ui.save = path.join(tempDir(t), 'manual.m3u');
  assert.equal((await call('playlist:export', { content: fixture })).ok, true);
  assert.equal(fs.readFileSync(ui.save, 'utf8'), fixture);
  try {
    assert.equal((await call('playlist:create-local-link', { content: fixture })).ok, true);
  } finally {
    await ipc.stopServerOnQuit();
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('served playlist is encrypted and legacy plain text is migrated', (t) => {
  const dir = tempDir(t);
  assert.throws(() => createServedPlaylistStore(dir));
  const legacy = path.join(dir, 'served-playlist.m3u8');
  fs.writeFileSync(legacy, fixture);
  const store = createServedPlaylistStore(dir, testCrypto);
  assert.equal(store.loadText(), fixture);
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(fs.readFileSync(store.filePath, 'utf8').includes('example.invalid'), false);
  store.clear();
  assert.equal(store.hasPlaylist(), false);
});

test('clearing a session removes the served copy and keeps versions unless asked', async (t) => {
  const dir = tempDir(t);
  const { call, ui, ipc } = loadIpc(dir);
  try {
    await call('session:save', snapshot());
    await call('versions:create', { snapshot: snapshot() });
    const first = await call('playlist:create-local-link', { content: fixture });
    ui.answer = 1;
    assert.equal((await call('session:clear')).ok, true);
    assert.equal((await call('session:load')).ok, false);
    assert.equal(fs.existsSync(path.join(dir, 'served', 'served-playlist.enc')), false);
    assert.equal((await call('playlist:session')).server.running, false);
    assert.equal((await call('playlist:server-start', {})).ok, false);
    assert.equal((await call('versions:list')).versions.length, 1);

    const second = await call('playlist:create-local-link', { content: fixture });
    assert.notEqual(new URL(second.status.localUrl).pathname, new URL(first.status.localUrl).pathname);
    ui.answer = 2;
    await call('session:clear');
    assert.equal((await call('versions:list')).versions.length, 0);
  } finally {
    await ipc.stopServerOnQuit();
  }
});

test('LAN mode stays off when the user declines', async (t) => {
  const { call, ui } = loadIpc(tempDir(t));
  ui.answer = 0;
  const result = await call('playlist:create-local-link', { content: fixture, allowLan: true });
  assert.equal(result.canceled, true);
  assert.equal(result.status.running, false);
});

// Version manager

test('restoring a version restores its own source', async (t) => {
  const dir = tempDir(t);
  const hits = [];
  const base = await serve(t, (req, res) => {
    hits.push(req.url);
    res.end(fixture);
  });
  const { call, ui } = loadIpc(path.join(dir, 'data'));
  const file = path.join(dir, 'local.m3u');
  fs.writeFileSync(file, other);

  await call('playlist:import-url', { url: base + '/a.m3u' });
  const a = (await call('versions:create', { snapshot: snapshot(fixture, 'url') })).version;
  ui.open = file;
  await call('playlist:open');
  const local = (await call('versions:create', { snapshot: snapshot(other) })).version;
  await call('playlist:import-url', { url: base + '/b.m3u' });
  const b = await call('versions:create', { snapshot: snapshot(fixture, 'url') });
  assert.equal(b.duplicate, false);

  const restored = await call('versions:restore', { id: a.id, snapshot: snapshot(fixture, 'url') });
  assert.equal(restored.ok, true);
  assert.equal(JSON.stringify(restored).includes('/a.m3u'), false);
  assert.equal(JSON.stringify(await call('versions:get', { id: a.id })).includes('/a.m3u'), false);
  await call('playlist:refresh-url');
  assert.equal(hits[hits.length - 1], '/a.m3u');

  const back = await call('versions:restore', { id: local.id, snapshot: snapshot(fixture, 'url') });
  assert.equal(back.provider.hasProviderUrl, false);
  assert.equal((await call('playlist:refresh-url')).ok, false);
  assert.equal((await call('session:load')).session.fileName, 'sample.m3u');
  ui.save = file;
  assert.match((await call('playlist:export', { content: fixture })).error, /cannot be overwritten/);
});

test('versions without a recorded source cannot reuse another provider', async (t) => {
  const dir = tempDir(t);
  const base = await serve(t, (_req, res) => res.end(fixture));
  const key = await loadOrCreateDataKey(path.join(dir, 'session'), fakeSafeStorage());
  const legacy = createVersionStore({ dir: path.join(dir, 'session', 'versions'), crypto: createAesCrypto(key) })
    .create({ snapshot: snapshot(fixture, 'url') });
  const { call } = loadIpc(dir);
  await call('playlist:import-url', { url: base + '/b.m3u' });
  const restored = await call('versions:restore', { id: legacy.version.id, snapshot: snapshot() });
  assert.equal(restored.sourceKnown, false);
  assert.equal(restored.session.hasProviderUrl, false);
  assert.equal((await call('playlist:refresh-url')).ok, false);
});

test('restore stops when the backup fails and rolls back when commit fails', (t) => {
  const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto, maxVersions: 1 });
  const target = store.create({ snapshot: snapshot() }).version;
  let committed = false;
  const failed = store.restore(target.id, { snapshot: { version: 1 } }, () => { committed = true; return { ok: true }; });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /could not be backed up/);
  assert.equal(committed, false);

  assert.equal(store.restore(target.id, { snapshot: snapshot(other) }, () => ({ ok: false })).ok, false);
  assert.deepEqual(store.list().map((v) => v.id), [target.id]);

  assert.equal(store.restore(target.id, { snapshot: snapshot(other) }, () => ({ ok: true })).ok, true);
  assert.equal(store.get(target.id).ok, true);
  assert.equal(store.list().length, 2);
});

test('version export leaves the current save target alone', async (t) => {
  const dir = tempDir(t);
  const { call, ui } = loadIpc(path.join(dir, 'data'));
  const version = (await call('versions:create', { snapshot: snapshot() })).version;
  const current = path.join(dir, 'current.m3u');
  ui.save = current;
  await call('playlist:export', { content: other });
  assert.match((await call('versions:export', { id: version.id })).error, /current save target/);
  assert.equal(fs.readFileSync(current, 'utf8'), other);

  ui.save = path.join(dir, 'copy.m3u');
  assert.equal((await call('versions:export', { id: version.id })).ok, true);
  assert.equal((await call('playlist:session')).lastExportName, 'current.m3u');
  await call('playlist:export', { content: other + '\n', saveChanges: true });
  assert.equal(fs.readFileSync(current, 'utf8'), other + '\n');
});

test('a rejected file import keeps the current source', async (t) => {
  const dir = tempDir(t);
  const base = await serve(t, (_req, res) => res.end(fixture));
  const { call, ui } = loadIpc(path.join(dir, 'data'));
  await call('playlist:import-url', { url: base + '/a.m3u' });
  ui.open = path.join(dir, 'empty.m3u');
  fs.writeFileSync(ui.open, '');
  assert.match((await call('playlist:open')).error, /empty/);
  assert.equal((await call('playlist:provider-status')).hasProviderUrl, true);
});

test('a refresh backup from another source drops the current save target', async (t) => {
  const dir = tempDir(t);
  const base = await serve(t, (_req, res) => res.end(fixture));
  const { call, ui } = loadIpc(path.join(dir, 'data'));
  assert.equal((await call('session:refresh-backup-restore-provider')).ok, false);
  await call('playlist:import-url', { url: base + '/a.m3u' });
  await call('session:refresh-backup-save', snapshot(fixture, 'url'));
  ui.save = path.join(dir, 'out.m3u');
  await call('playlist:export', { content: fixture });
  assert.equal((await call('session:refresh-backup-restore-provider')).sourceChanged, false);
  assert.equal((await call('playlist:session')).hasExportPath, true);
  await call('playlist:import-url', { url: base + '/b.m3u' });
  await call('playlist:export', { content: fixture });
  assert.equal((await call('session:refresh-backup-restore-provider')).sourceChanged, true);
  assert.equal((await call('playlist:session')).hasExportPath, false);
});

test('restoring with no open playlist backs up the saved session', async (t) => {
  const { call } = loadIpc(tempDir(t));
  const version = (await call('versions:create', { snapshot: snapshot() })).version;
  await call('session:save', snapshot(other));
  assert.equal((await call('versions:restore', { id: version.id, snapshot: null })).ok, true);
  const versions = (await call('versions:list')).versions;
  assert.equal(versions.length, 2);
  assert.equal(versions[1].description, 'Backup before restore');
});

test('malformed version IDs are rejected', (t) => {
  const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto });
  ['../../secret', '..\\x', '', null, 42, 'a'.repeat(36)].forEach((id) => {
    assert.equal(isValidVersionId(id), false);
    assert.equal(store.get(id).ok, false);
    assert.equal(store.remove(id).ok, false);
    assert.equal(store.rename(id, 'x').ok, false);
  });
  assert.equal(isValidVersionId(store.create({ snapshot: snapshot() }).version.id), true);
});

// HTML, IPC and paths

test('file names are escaped before reaching HTML', () => {
  assert.equal(versionsApi.escapeHtml('<img src=x onerror="a">&\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
  const source = fs.readFileSync(path.join(root, 'src', 'js', 'app.js'), 'utf8');
  assert.match(source, /escapeHtml\(exportedName\)/);
  assert.equal(/\+ version\.playlistName \+ '</.test(source), false);
});

test('IPC accepts only the trusted top-level application frame', async (t) => {
  assert.equal(isTrustedSender(trustedEvent()), true);
  assert.equal(isTrustedSender(trustedEvent({ parent: {} })), false);
  assert.equal(isTrustedSender(trustedEvent({ routingId: 99 })), false);
  assert.equal(isTrustedSender(trustedEvent({ url: 'https://example.invalid/' })), false);
  assert.equal(isTrustedSender(trustedEvent({ url: pathToFileURL(path.join(root, 'other.html')).href })), false);
  assert.equal(isTrustedSender({ sender: {}, senderFrame: null }), false);

  const { handlers } = loadIpc(tempDir(t));
  for (const handler of Object.values(handlers)) {
    await assert.rejects(handler(trustedEvent({ parent: {} })), /rejected/);
  }

  let wrapped;
  guardIpcMain({ handle: (_c, fn) => { wrapped = fn; } }).handle('x', () => { throw new Error('C:\\private'); });
  assert.equal((await wrapped(trustedEvent())).error.includes('private'), false);
});

test('overwrite protection covers hard links and linked folders', (t) => {
  const dir = tempDir(t);
  const real = path.join(dir, 'real');
  fs.mkdirSync(real);
  const original = path.join(real, 'original.m3u');
  fs.writeFileSync(original, fixture);
  const guard = { protectedPaths: [original] };

  const hard = path.join(dir, 'hard.m3u');
  fs.linkSync(original, hard);
  assert.match(checkExportTarget(hard, guard), /cannot be overwritten/);
  assert.match(checkExportTarget(hard, {}), /hard link/);

  const junction = path.join(dir, 'junction');
  fs.symlinkSync(real, junction, 'junction');
  assert.match(checkExportTarget(path.join(junction, 'original.m3u'), guard), /cannot be overwritten/);
  assert.match(checkExportTarget(path.join(junction, 'new.m3u'), { protectedDir: real }), /data folder/);
  fs.symlinkSync(real, path.join(dir, 'junction.m3u'), 'junction');
  assert.match(checkExportTarget(path.join(dir, 'junction.m3u'), {}), /link/);

  writeFileAtomic(hard, Buffer.from(other));
  assert.equal(fs.readFileSync(original, 'utf8'), fixture);
  assert.equal(checkExportTarget(path.join(dir, 'fresh.m3u8'), guard), null);
});

test('overwrite protection refuses file symlinks', (t) => {
  const dir = tempDir(t);
  const link = path.join(dir, 'link.m3u');
  try {
    fs.symlinkSync(path.join(dir, 'missing.m3u'), link, 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.skip('Creating file symlinks on Windows needs Developer Mode or elevation.');
    return;
  }
  assert.match(checkExportTarget(link, {}), /link/);
});

// URL import

test('private and local destinations are blocked', async () => {
  ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1'].forEach((ip) => assert.equal(isPublicAddress(ip), false, ip));
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
  assert.equal(isBlockedHost('localhost'), true);
  assert.equal(isBlockedHost('nas'), true);
  for (const url of ['http://127.0.0.1/a.m3u', 'http://[::1]/a.m3u', 'http://0x7f000001/a.m3u', 'http://localhost./a.m3u']) {
    assert.match((await importPlaylistFromUrl(url)).error, /private or local/, url);
  }
  const lookup = (_host, _opts, cb) => cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]);
  assert.match((await importPlaylistFromUrl('http://rebind.example.invalid/a.m3u', { lookup })).error, /private or local/);
});

test('redirects cannot downgrade HTTPS or reach private networks', () => {
  const start = new URL('https://provider.example.invalid/list.m3u');
  assert.match(checkRedirect(start, 'http://provider.example.invalid/x', false).error, /HTTPS to insecure HTTP/);
  assert.match(checkRedirect(start, 'https://192.168.1.1/x', false).error, /private or local/);
  assert.match(checkRedirect(start, 'file:///etc/passwd', false).error, /unsupported/);
  assert.equal(checkRedirect(start, '/next.m3u', false).ok, true);
  assert.equal(checkRedirect(new URL('http://a.example.invalid/'), 'https://a.example.invalid/', false).ok, true);
  assert.equal(redactUrl('https://provider.example.invalid/playlist/alice/secret/m3u'), 'https://provider.example.invalid');
});

test('timeout and cancellation cover the response body', async (t) => {
  const base = await serve(t, (_req, res) => {
    res.writeHead(200);
    res.write('#EXTM3U\n');
  });
  const started = Date.now();
  const timedOut = await importPlaylistFromUrl(base, { allowPrivateNetwork: true, timeoutMs: 200 });
  assert.match(timedOut.error, /timed out/);
  assert.ok(Date.now() - started < 5000);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const cancelled = await importPlaylistFromUrl(base, { allowPrivateNetwork: true, signal: controller.signal });
  assert.match(cancelled.error, /interrupted/);
});

test('compressed downloads work and truncated ones fail', async (t) => {
  const base = await serve(t, (req, res) => {
    if (req.url === '/gzip') {
      res.writeHead(200, { 'Content-Encoding': 'gzip' });
      res.end(zlib.gzipSync(fixture));
      return;
    }
    res.writeHead(200, { 'Content-Length': String(fixture.length * 2) });
    res.write(fixture);
    setTimeout(() => res.destroy(), 50);
  });
  const opts = { allowPrivateNetwork: true, timeoutMs: 3000 };
  assert.equal((await importPlaylistFromUrl(base + '/gzip', opts)).text, fixture);
  assert.match((await importPlaylistFromUrl(base + '/gzip', Object.assign({ maxBytes: 500 }, opts))).error, /too large/);
  assert.equal((await importPlaylistFromUrl(base + '/cut', opts)).ok, false);
});

test('empty, malformed, or unrelated responses cannot wipe the playlist', async (t) => {
  const bodies = {
    '/empty': '#EXTM3U\n',
    '/garbage': '#EXTM3U\n<html>Account expired</html>\n',
    '/nourl': '#EXTM3U\n#EXTINF:-1,One\n#EXTINF:-1,Two\n',
  };
  const base = await serve(t, (req, res) => res.end(bodies[req.url]));
  for (const route of Object.keys(bodies)) {
    assert.equal((await importPlaylistFromUrl(base + route, { allowPrivateNetwork: true })).ok, false, route);
  }
  const current = parser.parsePlaylist(fixture);
  const unrelated = parser.parsePlaylist(other);
  const result = refreshApi.validateRefresh(current, unrelated, refreshApi.comparePlaylists(current, unrelated));
  assert.equal(result.ok, false);
  const same = parser.parsePlaylist(fixture);
  assert.equal(refreshApi.validateRefresh(current, same, refreshApi.comparePlaylists(current, same)).ok, true);

  const duplicates = parser.parsePlaylist('#EXTM3U\n' + '#EXTINF:-1 group-title="A",Same\nhttp://example.invalid/a b\n'.repeat(2));
  const comparison = refreshApi.comparePlaylists(duplicates, duplicates);
  assert.equal(comparison.matchedCount, 0);
  assert.equal(refreshApi.validateRefresh(duplicates, duplicates, comparison).ok, true);
});

// Electron and dependencies

test('Electron hardening settings remain in place', () => {
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true',
    'allowRunningInsecureContent: false', "action: 'deny'", "'will-navigate'", 'setPermissionRequestHandler',
    'cancel: true', 'registerIpcHandlers(ipcMain);'].forEach((item) => assert.ok(main.includes(item), item));
  const cryptoSource = fs.readFileSync(path.join(root, 'electron', 'session-crypto.js'), 'utf8');
  assert.equal(/\.(isEncryptionAvailable|encryptString|decryptString)\(/.test(cryptoSource), false);
});

test('patched build dependencies keep the APIs electron-builder uses', async (t) => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const tarEntry = lock.packages['node_modules/tar'];
  const [major, minor, patch] = tarEntry.version.split('.').map(Number);
  assert.ok(major > 8 || (major === 8 && (minor > 2 || (minor === 2 && patch > 0))));

  const dir = tempDir(t);
  const tar = require('tar');
  const src = path.join(dir, 'src');
  const out = path.join(dir, 'out');
  fs.mkdirSync(src);
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(src, 'a.txt'), 'hello');
  const file = path.join(dir, 'a.tar');
  await tar.create({ file, portable: true, cwd: src, prefix: 'pkg' }, ['.']);
  await tar.extract({ file, strip: 1, cwd: out, filter: () => true });
  assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), 'hello');
  fs.rmSync(path.join(out, 'a.txt'));
  fs.writeFileSync(file + '.gz', zlib.gzipSync(fs.readFileSync(file)));
  await tar.extract({ file: file + '.gz', cwd: out, strip: 1 });
  assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), 'hello');

  // node-gyp 12 uses a tar 7 streaming API that tar 8 removed, so native rebuilds must stay off.
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.build.npmRebuild, false);

  const universal = Module.createRequire(path.join(root, 'node_modules', '@electron', 'universal', 'package.json'));
  assert.equal(universal('minimatch').minimatch('dir/lib.node', '*.node', { matchBase: true }), true);

  const { FileMatcher } = require('app-builder-lib/out/fileMatcher');
  const filter = new FileMatcher(root, root, (s) => s, ['electron/**/*', 'src/**/*', 'package.json']).createFilter();
  const stat = (p) => fs.statSync(path.join(root, p));
  assert.equal(filter(path.join(root, 'electron', 'main.js'), stat('electron/main.js')), true);
  assert.equal(filter(path.join(root, 'README.md'), stat('README.md')), false);
  assert.equal(filter(path.join(root, 'electron'), stat('electron')), true);
  assert.equal(filter(path.join(root, 'tests'), stat('tests')), false);
  assert.equal(filter(path.join(root, 'src', 'js', 'app.js'), stat('src/js/app.js')), true);
  const excluding = new FileMatcher(root, root, (s) => s, ['**/*', '!tests{,/**/*}']).createFilter();
  assert.equal(excluding(path.join(root, 'tests', 'helpers.js'), stat('tests/helpers.js')), false);
  assert.equal(excluding(path.join(root, 'README.md'), stat('README.md')), true);
});
