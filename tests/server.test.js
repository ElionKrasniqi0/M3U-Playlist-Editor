'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const parser = require('../src/js/parser');
const exporter = require('../src/js/exporter');
const channelManager = require('../src/js/channel-manager');
const validation = require('../src/js/validation');
const stateApi = require('../src/js/state');
const { createLocalPlaylistServer, redactError, detectLanIpv4, isPrivateIpv4 } = require('../electron/playlist-server');
const { readFirewallProfiles } = require('../electron/firewall-status');
const { createServedPlaylistStore } = require('../electron/served-playlist');

function request(url, method, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: method || 'GET', timeout: 3000, headers: Object.assign({ Connection: 'close' }, headers) }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    req.end();
  });
}

function loadEditedPlaylist() {
  const originalText = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const original = parser.parsePlaylist(originalText);
  const working = stateApi.clonePlaylist(original);
  const key = 'EU | ALBANIA';
  const order = working.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[3]], 1);
  channelManager.applyCategoryOrder(working, key, moved.order);
  const validationResult = validation.validateExport(original, working);
  assert.equal(validationResult.ok, true, validationResult.issues.join('; '));
  return { original, working, exported: validationResult.exported.text };
}

test('local playlist server stays stopped until explicitly started', async () => {
  const server = createLocalPlaylistServer({ port: 0 });
  const status = server.getStatus();
  assert.equal(status.running, false);
  assert.equal(status.localhostOnly, true);
  assert.equal(status.allowLan, false);
  const started = await server.start();
  assert.equal(started.ok, false);
  assert.match(started.error, /Export the playlist or create a local link/);
});

test('server start and stop serve the playlist only while running', async () => {
  const { exported } = loadEditedPlaylist();
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(exported);

  let started;
  try {
    started = await server.start();
    assert.equal(started.ok, true);
    assert.equal(started.status.running, true);
    assert.equal(started.status.host, '127.0.0.1');
    assert.match(started.status.localUrl, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/playlist\.m3u8$/);

    const response = await request(started.status.localUrl);
    assert.equal(response.status, 200);
    assert.equal(response.body, exported);
    assert.match(String(response.headers['content-type']), /mpegurl/i);

    const m3uResponse = await request(started.status.localUrl.replace(/\.m3u8$/, '.m3u'));
    assert.equal(m3uResponse.status, 200);
    assert.equal(m3uResponse.body, exported);

    const head = await request(started.status.localUrl, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
  } finally {
    const stopped = await server.stop();
    assert.equal(stopped.status.running, false);
  }
  await assert.rejects(() => request(started.status.localUrl));
});

test('served playlist preserves original URLs, metadata and edited category order', async () => {
  const { original, exported } = loadEditedPlaylist();
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(exported);
  let response;
  try {
    const started = await server.start();
    response = await request(started.status.localUrl);
  } finally {
    await server.stop();
  }

  const served = parser.parsePlaylist(response.body);
  assert.equal(served.ok, true);
  assert.equal(served.channels.length, original.channels.length);
  assert.deepEqual(
    served.channels.map((channel) => channel.url).sort(),
    original.channels.map((channel) => channel.url).sort()
  );
  original.channels.forEach((channel) => {
    assert.equal(response.body.includes(channel.url), true);
    if (channel.extinfLine) assert.equal(response.body.includes(channel.extinfLine), true);
  });
  assert.equal(served.categories.length, original.categories.length);
  assert.equal(served.channelsById[served.categoryOrders['EU | ALBANIA'][0]].name, 'Klan TV');
  assert.deepEqual(
    served.categoryOrders['EU | ALB SPORTS'].map((id) => served.channelsById[id].name),
    ['SuperSport 1', 'SuperSport 2']
  );
});

test('server updates to the latest saved playlist without rewriting stream URLs', async () => {
  const first = loadEditedPlaylist();
  const originalText = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-unicode.m3u8'), 'utf8');
  const secondExport = exporter.exportPlaylist(parser.parsePlaylist(originalText)).text;
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(first.exported);
  let secondResponse;
  try {
    const started = await server.start();
    const firstResponse = await request(started.status.localUrl);
    assert.equal(firstResponse.body.includes('http://example.invalid/live/klantv'), true);

    server.setPlaylistText(secondExport);
    secondResponse = await request(started.status.localUrl);
  } finally {
    await server.stop();
  }

  assert.equal(secondResponse.body, secondExport);
  const reparsed = parser.parsePlaylist(secondResponse.body);
  const original = parser.parsePlaylist(originalText);
  assert.deepEqual(
    reparsed.channels.map((channel) => channel.url),
    original.channels.map((channel) => channel.url)
  );
});

test('served playlist store keeps a private local copy and leaves source fixtures unchanged', () => {
  const fixturePath = path.join(__dirname, 'fixtures', 'sample-multicategory.m3u');
  const before = fs.readFileSync(fixturePath, 'utf8');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-served-'));
  const store = createServedPlaylistStore(cacheDir, require('../electron/session-crypto').createAesCrypto(Buffer.alloc(32, 1)));
  store.saveText(before);
  assert.equal(store.hasPlaylist(), true);
  assert.equal(store.loadText(), before);
  assert.equal(fs.readFileSync(fixturePath, 'utf8'), before);
  fs.rmSync(cacheDir, { recursive: true, force: true });
});

test('server errors do not expose stream URLs or credentials', () => {
  const redacted = redactError(new Error('Failed http://user:secret@example.invalid/live?token=abc123'));
  assert.equal(redacted.includes('secret'), false);
  assert.equal(redacted.includes('example.invalid'), false);
  assert.equal(redacted.includes('abc123'), false);
});

test('LAN detection prefers a private IPv4 address and ignores link-local addresses', () => {
  assert.equal(isPrivateIpv4('192.168.1.10'), true);
  assert.equal(isPrivateIpv4('10.0.0.8'), true);
  assert.equal(isPrivateIpv4('172.16.1.4'), true);
  assert.equal(isPrivateIpv4('169.254.10.20'), false);
  assert.equal(isPrivateIpv4('8.8.8.8'), false);
  const lanIp = detectLanIpv4();
  if (lanIp) {
    assert.equal(isPrivateIpv4(lanIp), true);
    assert.equal(lanIp.startsWith('169.254.'), false);
  }
});

test('localhost mode binds to 127.0.0.1 and rejects LAN address downloads', async () => {
  const { exported } = loadEditedPlaylist();
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(exported);
  const lanIp = detectLanIpv4();
  try {
    const started = await server.start({ allowLan: false });
    assert.equal(started.ok, true);
    assert.equal(started.status.host, '127.0.0.1');
    assert.equal(started.status.localhostOnly, true);
    assert.equal(started.status.allowLan, false);
    const local = await request(started.status.localUrl);
    assert.equal(local.status, 200);
    if (lanIp) {
      await assert.rejects(() => request('http://' + lanIp + ':' + started.status.port + '/playlist.m3u8'));
    }
  } finally {
    await server.stop();
  }
});

test('LAN mode binds to 0.0.0.0 and serves the playlist on the private LAN URL', async () => {
  const { original, exported } = loadEditedPlaylist();
  const lanIp = detectLanIpv4();
  assert.equal(Boolean(lanIp), true, 'A private LAN IPv4 address is required for the LAN mode test.');
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(exported);
  try {
    const started = await server.start({ allowLan: true });
    assert.equal(started.ok, true, started.error);
    assert.equal(started.status.host, '0.0.0.0');
    assert.equal(started.status.allowLan, true);
    assert.equal(started.status.lanIp, lanIp);
    assert.equal(started.status.lanUrl, 'http://' + lanIp + ':' + started.status.port + new URL(started.status.localUrl).pathname);
    assert.match(started.status.lanUrl, /\/playlist\.m3u8$/);

    const lanResponse = await request(started.status.lanUrl);
    assert.equal(lanResponse.status, 200);
    assert.equal(lanResponse.body, exported);
    const served = parser.parsePlaylist(lanResponse.body);
    assert.deepEqual(
      served.channels.map((channel) => channel.url).sort(),
      original.channels.map((channel) => channel.url).sort()
    );

    const localResponse = await request(started.status.localUrl);
    assert.equal(localResponse.status, 200);
    assert.equal(localResponse.body, exported);
  } finally {
    const stopped = await server.stop();
    assert.equal(stopped.status.running, false);
  }
});

test('playlist endpoint returns CORS headers for GET, HEAD and OPTIONS', async () => {
  const { exported } = loadEditedPlaylist();
  const server = createLocalPlaylistServer({ port: 0 });
  server.setPlaylistText(exported);
  try {
    const started = await server.start();
    const origin = { Origin: 'https://player.example.invalid' };
    const getResponse = await request(started.status.localUrl, 'GET', origin);
    const headResponse = await request(started.status.localUrl, 'HEAD', origin);
    const optionsResponse = await request(started.status.localUrl, 'OPTIONS', origin);

    [getResponse, headResponse, optionsResponse].forEach((response) => {
      assert.equal(response.headers['access-control-allow-origin'], origin.Origin);
      assert.match(String(response.headers['access-control-allow-methods']), /GET/);
      assert.match(String(response.headers['access-control-allow-methods']), /HEAD/);
    });
    assert.equal(getResponse.status, 200);
    assert.equal(getResponse.body, exported);
    assert.equal(headResponse.status, 200);
    assert.equal(headResponse.body, '');
    assert.equal(optionsResponse.status, 204);
  } finally {
    await server.stop();
  }
});

test('firewall status can be read without changing Windows Firewall', async () => {
  const status = await readFirewallProfiles();
  assert.equal(typeof status.notice, 'string');
  assert.match(status.notice, /firewall/i);
  assert.match(status.notice, /does not/i);
});
