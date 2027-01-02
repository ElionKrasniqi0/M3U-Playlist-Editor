'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const Module = require('module');
const { pathToFileURL } = require('url');
const parser = require('../src/js/parser');
const stateApi = require('../src/js/state');
const historyApi = require('../src/js/history');
const sessionCodec = require('../src/js/session');
const versionsApi = require('../src/js/versions');
const clearApi = require('../src/js/clear-playlist');
const { createAesCrypto, loadOrCreateDataKey } = require('../electron/session-crypto');
const { createVersionStore } = require('../electron/version-store');
const { createLocalPlaylistServer } = require('../electron/playlist-server');
const { APP_PAGE } = require('../electron/ipc-guard');
const urlImport = require('../electron/url-import');

const testCrypto = createAesCrypto(Buffer.alloc(32, 11));
const A = '#EXTINF:-1 tvg-id="a" tvg-name="Alpha" group-title="G",Alpha\n#EXTVLCOPT:http-user-agent=One\nhttp://example.invalid/a\n';
const B = '#EXTINF:-1 tvg-id="b" group-title="G",Beta\nhttp://example.invalid/b\n';
const HEAD = '#EXTM3U url-tvg="http://example.invalid/epg1"\n';
const BASE = HEAD + A + B + '#footer one\n';
const VARIANTS = {
  header: BASE.replace('epg1', 'epg2'),
  footer: BASE.replace('footer one', 'footer two'),
  'extra directive': BASE.replace('agent=One', 'agent=Two'),
  metadata: BASE.replace('tvg-name="Alpha"', 'tvg-name="Other"'),
  'stream URL': BASE.replace('/b', '/c'),
  'channel order': HEAD + B + A + '#footer one\n',
  'line endings': BASE.replace(/\n/g, '\r\n'),
  'final newline': BASE.slice(0, -1),
  'blank line': BASE.replace(B, '\n' + B),
};

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-protect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function editor(text, sourceType) {
  const parsed = parser.parsePlaylist(text || BASE);
  const state = stateApi.createState();
  state.fileName = 'sample.m3u';
  state.sourceType = sourceType || 'file';
  state.originalPlaylist = stateApi.clonePlaylist(parsed);
  state.playlist = stateApi.clonePlaylist(parsed);
  state.originalOrders = parser.cloneCategoryOrders(parsed.categoryOrders);
  return { state, history: historyApi.createHistory(20) };
}

function snap(text, sourceType) {
  const ed = editor(text, sourceType);
  return sessionCodec.serializeEditorSession(ed.state, ed.history);
}

const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (text) => Buffer.from('wrapped:' + text),
  decryptStringAsync: async (buffer) => ({ shouldReEncrypt: false, result: buffer.toString().slice(8) }),
};

function loadIpc(userData) {
  const handlers = {};
  const ui = { open: '', save: '', answer: 0, dialogs: [], saves: 0 };
  const electron = {
    app: { getPath: () => userData },
    BrowserWindow: { fromWebContents: () => null },
    clipboard: { writeText() {} },
    safeStorage,
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [ui.open] }),
      showSaveDialog: async () => { ui.saves += 1; return { canceled: false, filePath: ui.save }; },
      showMessageBox: async (_win, options) => { ui.dialogs.push(options); return { response: ui.answer }; },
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
  return { ui, ipc, call: (channel, payload) => handlers[channel]({ sender: { mainFrame }, senderFrame: mainFrame }, payload) };
}

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { Connection: 'close' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

function filesIn(dir) {
  return fs.readdirSync(dir, { recursive: true }).map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).isFile()).sort()
    .map((file) => file + ':' + fs.readFileSync(file).toString('base64'));
}

// Fingerprint

for (const [name, text] of Object.entries(VARIANTS)) {
  test('fingerprint and backups detect a change in ' + name, (t) => {
    assert.notEqual(versionsApi.fingerprintSnapshot(snap(text)), versionsApi.fingerprintSnapshot(snap()));
    const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto });
    const first = store.create({ snapshot: snap() }).version;
    const backup = store.createBackup({ snapshot: snap(text) });
    assert.equal(backup.duplicate, false);
    assert.notEqual(backup.version.id, first.id);

    const other = createVersionStore({ dir: tempDir(t), crypto: testCrypto });
    const target = other.create({ snapshot: snap() }).version;
    assert.equal(other.restore(target.id, { snapshot: snap(text) }, () => ({ ok: true })).ok, true);
    const latest = other.get(other.latest().id).version;
    assert.equal(latest.description, 'Backup before restore');
    assert.equal(versionsApi.fingerprintSnapshot(latest.snapshot), versionsApi.fingerprintSnapshot(snap(text)));
  });
}

test('backups are reused only for identical content, encoding, and source', (t) => {
  const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto });
  const source = { originalPath: 'C:\\synthetic\\a.m3u' };
  const first = store.create({ snapshot: snap(), source }).version;
  const again = store.createBackup({ snapshot: JSON.parse(JSON.stringify(snap())), source });
  assert.equal(again.duplicate, true);
  assert.equal(again.version.id, first.id);
  store.restore(first.id, { snapshot: snap(), source }, () => ({ ok: true }));
  assert.equal(store.list().length, 1);

  assert.equal(store.createBackup({ snapshot: Object.assign(snap(), { hasBom: true }), source }).duplicate, false);
  assert.equal(store.createBackup({ snapshot: snap(), source: { originalPath: 'C:\\synthetic\\b.m3u' } }).duplicate, false);

  const reordered = snap();
  reordered.workingPlaylist.categoryOrders.G.reverse();
  assert.notEqual(versionsApi.fingerprintSnapshot(reordered), versionsApi.fingerprintSnapshot(snap()));
  assert.equal(versionsApi.fingerprintPlaylist(parser.parsePlaylist(BASE)), versionsApi.fingerprintPlaylist(snap().workingPlaylist));
});

test('a matching index hash alone does not allow backup reuse', (t) => {
  const dir = tempDir(t);
  const store = createVersionStore({ dir, crypto: testCrypto });
  const first = store.create({ snapshot: snap() }).version;
  const file = path.join(dir, 'v-' + first.id + '.enc');
  const payload = JSON.parse(testCrypto.decrypt(JSON.parse(fs.readFileSync(file, 'utf8'))));
  payload.snapshot = snap(VARIANTS.header);
  fs.writeFileSync(file, JSON.stringify(testCrypto.encrypt(JSON.stringify(payload))));
  assert.equal(store.createBackup({ snapshot: snap() }).ok, false);
  assert.equal(store.restore(first.id, { snapshot: snap() }, () => assert.fail('must not commit')).ok, false);
});

// Empty exports and serving

test('main process rejects empty exports from direct IPC calls', async (t) => {
  const dir = tempDir(t);
  const { ui, call } = loadIpc(path.join(dir, 'data'));
  ui.save = path.join(dir, 'out.m3u');
  assert.equal((await call('playlist:export', { content: BASE })).ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'data', 'served', 'served-playlist.enc')), 'export updates the served copy');
  for (const content of ['', '  \n', '#EXTM3U\n', '#EXTM3U\n#only a comment\n', '#EXTM3U\n#EXTINF:-1,No URL\n']) {
    for (const saveChanges of [false, true]) {
      const result = await call('playlist:export', { content, saveChanges, allowEmpty: true, force: true });
      assert.equal(result.ok, false);
      assert.match(result.error, /no channels/);
    }
  }
  const hls = await call('playlist:export', { content: '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\na.ts\n', saveChanges: true });
  assert.match(hls.error, /HLS/);
  assert.equal(ui.saves, 1);
  assert.equal(fs.readFileSync(ui.save, 'utf8'), BASE);
  assert.equal((await call('playlist:session')).lastExportName, 'out.m3u');

  const empty = (await call('versions:create', { snapshot: snap('#EXTM3U\n') })).version;
  ui.save = path.join(dir, 'empty.m3u');
  assert.match((await call('versions:export', { id: empty.id })).error, /no channels/);
  assert.equal(fs.existsSync(ui.save), false);
});

test('serving an empty playlist requires confirmation', async (t) => {
  const dir = tempDir(t);
  const { ui, ipc, call } = loadIpc(dir);
  t.after(() => ipc.stopServerOnQuit());
  const { status } = await call('playlist:create-local-link', { content: BASE });
  const stored = path.join(dir, 'served', 'served-playlist.enc');
  const before = fs.readFileSync(stored);

  const cancelled = await call('playlist:create-local-link', { content: '#EXTM3U\n', allowEmpty: true });
  assert.equal(cancelled.canceled, true);
  assert.equal(ui.dialogs[0].cancelId, 0);
  assert.match(ui.dialogs[0].message, /no channels/);
  assert.deepEqual(fs.readFileSync(stored), before);
  assert.equal(await fetchText(status.localUrl), BASE);

  assert.equal((await call('playlist:create-local-link', { content: VARIANTS.header, allowLan: true })).canceled, true);
  assert.deepEqual(fs.readFileSync(stored), before);

  ui.answer = 1;
  const confirmed = await call('playlist:create-local-link', { content: '#EXTM3U\n' });
  assert.equal(confirmed.ok, true);
  assert.equal(await fetchText(confirmed.status.localUrl), '#EXTM3U\n');
});

// Clear, redo, and retention

test('retention keeps the recovery backup of each source', (t) => {
  const store = createVersionStore({ dir: tempDir(t), crypto: testCrypto, maxVersions: 2 });
  const one = { originalPath: 'one.m3u' };
  const two = { originalPath: 'two.m3u' };
  const a = store.createBackup({ snapshot: snap(), source: one }).version;
  const b = store.createBackup({ snapshot: snap(), source: two }).version;
  store.rename(a.id, 'Renamed');
  [VARIANTS.header, VARIANTS.footer, VARIANTS.metadata].forEach((text) => store.create({ snapshot: snap(text), source: one }));
  store.setMaxVersions(1);
  assert.equal(store.get(a.id).ok, true);
  assert.equal(store.get(b.id).ok, true);
  assert.equal(store.list().some((v) => 'recoveryKey' in v), false);

  const newer = store.createBackup({ snapshot: snap(VARIANTS['stream URL']), source: one }).version;
  store.prune();
  assert.equal(store.get(a.id).ok, false);
  assert.equal(store.get(newer.id).ok, true);
  assert.equal(store.get(b.id).ok, true);
});

test('redo clears only while the matching backup exists', async (t) => {
  const dir = tempDir(t);
  const { call } = loadIpc(dir);
  const ed = editor();
  const cleared = await clearApi.clearPlaylist({
    state: ed.state, history: ed.history, confirm: async () => true,
    backup: (snapshot) => call('versions:backup-before-clear', { snapshot }),
  });
  const undo = () => {
    const s = historyApi.undo(ed.history, ed.state.playlist).restore;
    ed.state.playlist = sessionCodec.revivePlaylist(s.playlist);
    ed.state.originalPlaylist = sessionCodec.revivePlaylist(s.originalPlaylist);
  };
  const verify = (id, snapshot) => call('versions:verify-clear-backup', { id, snapshot });
  const redo = (fn) => clearApi.redoClear({ state: ed.state, history: ed.history, verify: fn || verify });

  undo();
  assert.equal((await redo()).ok, true);
  undo();
  assert.match((await redo(async () => { throw new Error('x'); })).error, /backup for this playlist is unavailable/);
  assert.equal((await verify(cleared.backup.id, snap(VARIANTS.footer))).ok, false);

  fs.writeFileSync(path.join(dir, 'session', 'versions', 'v-' + cleared.backup.id + '.enc'), 'damaged');
  assert.equal((await redo()).ok, false);
  assert.equal(clearApi.nextRedoIsClear(ed.history), true);
  assert.equal(ed.state.playlist.channels.length, 2);
});

// URL privacy

test('display names never contain path segments, credentials, or queries', () => {
  const name = urlImport.displayNameFromUrl;
  assert.equal(name('https://alice:pw@tv.example.invalid/get/SECRET123/list.m3u?token=abc'), 'tv.example.invalid.m3u');
  assert.equal(name('https://tv.example.invalid/SECRET.m3u8'), 'tv.example.invalid.m3u8');
  assert.equal(name('https://a1b2c3d4e5f6a7b8.example.invalid/x'), 'remote-playlist.m3u');
  assert.equal(name('https://[2606:4700::1]/x.m3u'), 'remote-playlist.m3u');
  assert.equal(name('not a url'), 'remote-playlist.m3u');
  const message = urlImport.safeError('failed https://alice:pw@tv.example.invalid/SECRET?x=1 token=abc');
  ['alice', 'pw@', 'SECRET', 'abc'].forEach((part) => assert.equal(message.includes(part), false, part));
});

test('names stored by earlier builds are replaced before display', async (t) => {
  const dir = tempDir(t);
  const base = await serve(t, (_req, res) => res.end(BASE));
  const key = await loadOrCreateDataKey(path.join(dir, 'session'), safeStorage);
  const legacy = Object.assign(snap(BASE, 'url'), { fileName: 'SECRET.m3u' });
  const old = createVersionStore({ dir: path.join(dir, 'session', 'versions'), crypto: createAesCrypto(key) })
    .create({ snapshot: legacy }).version;
  const { call } = loadIpc(dir);

  const imported = await call('playlist:import-url', { url: base + '/SECRET.m3u' });
  assert.equal(imported.fileName, '127.0.0.1.m3u');
  await call('session:save', legacy);
  await call('session:refresh-backup-save', legacy);
  const created = await call('versions:create', { snapshot: legacy });
  const results = [
    created,
    await call('session:load'),
    await call('session:refresh-backup-load'),
    await call('versions:list'),
    await call('versions:get', { id: old.id }),
    await call('versions:rename', { id: old.id, description: 'x' }),
    await call('versions:compare', { leftId: old.id, rightId: created.version.id }),
    await call('versions:restore', { id: old.id, snapshot: legacy }),
  ];
  results.forEach((result) => {
    assert.equal(result.ok, true);
    assert.equal(JSON.stringify(result).includes('SECRET'), false);
  });
});

// Restore safety

test('restore stops when the saved session cannot be read', async (t) => {
  const dir = tempDir(t);
  const { call } = loadIpc(dir);
  const version = (await call('versions:create', { snapshot: snap() })).version;
  await call('session:save', snap(VARIANTS.header));
  await call('session:save', snap(VARIANTS.footer));
  const sessionDir = path.join(dir, 'session');
  fs.writeFileSync(path.join(sessionDir, 'session.enc'), 'damaged');

  for (const damageBackup of [false, true]) {
    if (damageBackup) fs.writeFileSync(path.join(sessionDir, 'session.bak'), 'damaged');
    const before = filesIn(sessionDir);
    const result = await call('versions:restore', { id: version.id, snapshot: null });
    assert.equal(result.ok, false);
    assert.match(result.error, /saved session could not be read/);
    assert.deepEqual(filesIn(sessionDir), before);
  }
  const before = filesIn(sessionDir);
  assert.equal((await call('versions:restore', { id: version.id, snapshot: { version: 1 } })).ok, false);
  assert.deepEqual(filesIn(sessionDir), before);
});

// Additional coverage for existing protections

test('tampered or truncated encrypted data is rejected', () => {
  const envelope = testCrypto.encrypt('secret');
  assert.equal(envelope.alg, 'aes-256-gcm');
  const flip = (value) => { const b = Buffer.from(value, 'base64'); b[0] ^= 1; return b.toString('base64'); };
  assert.throws(() => testCrypto.decrypt(Object.assign({}, envelope, { data: flip(envelope.data) })));
  assert.throws(() => testCrypto.decrypt(Object.assign({}, envelope, { tag: flip(envelope.tag) })));
  const short = Buffer.from(envelope.tag, 'base64').subarray(0, 4).toString('base64');
  assert.throws(() => testCrypto.decrypt(Object.assign({}, envelope, { tag: short })), /Invalid/);
});

test('the access token survives a restart of the main process', async (t) => {
  const dir = tempDir(t);
  const paths = [];
  for (let i = 0; i < 2; i += 1) {
    const { ipc, call } = loadIpc(dir);
    try {
      paths.push(new URL((await call('playlist:create-local-link', { content: BASE })).status.localUrl).pathname);
    } finally {
      await ipc.stopServerOnQuit();
    }
  }
  assert.equal(paths[0], paths[1]);
});

test('the server moves to the next port when the preferred one is busy', async (t) => {
  const busy = Number(new URL(await serve(t, () => {})).port);
  const server = createLocalPlaylistServer();
  server.setPlaylistText(BASE);
  t.after(() => server.stop());
  const started = await server.start({ port: busy });
  assert.equal(started.ok, true);
  assert.ok(started.status.port > busy && started.status.port <= busy + 10);
});

test('live redirects are checked and share one deadline', async (t) => {
  const base = await serve(t, (req, res) => {
    if (req.url === '/private') { res.writeHead(302, { Location: 'https://192.168.0.1/x.m3u' }); res.end(); return; }
    if (req.url === '/down') { res.writeHead(302, { Location: 'http://provider.example.invalid/x.m3u' }); res.end(); return; }
    setTimeout(() => { res.writeHead(302, { Location: '/loop' }); res.end(); }, 120);
  });
  const slow = await urlImport.importPlaylistFromUrl(base + '/loop', { allowPrivateNetwork: true, timeoutMs: 300 });
  assert.match(slow.error, /timed out/);

  // Route HTTPS requests for a public-looking host to the local test server.
  const original = https.request;
  https.request = (options, callback) => http.request(Object.assign({}, options, {
    protocol: 'http:', hostname: '127.0.0.1', port: new URL(base).port, lookup: undefined,
  }), callback);
  t.after(() => { https.request = original; });
  assert.match((await urlImport.importPlaylistFromUrl('https://provider.example.invalid/down')).error, /HTTPS to insecure HTTP/);
  assert.match((await urlImport.importPlaylistFromUrl('https://provider.example.invalid/private')).error, /private or local/);
});
