'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const parser = require('../src/js/parser');
const urlImport = require('../electron/url-import');
const { validatePlaylistUrl, redactUrl } = urlImport;

// Local test servers need the private-network guard relaxed.
function importPlaylistFromUrl(url, options) {
  return urlImport.importPlaylistFromUrl(url, Object.assign({ allowPrivateNetwork: true }, options));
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

test('rejects invalid and unsupported playlist URLs', () => {
  assert.equal(validatePlaylistUrl('').ok, false);
  assert.equal(validatePlaylistUrl('not-a-url').ok, false);
  assert.equal(validatePlaylistUrl('file:///C:/playlist.m3u').ok, false);
  assert.equal(validatePlaylistUrl('ftp://example.invalid/playlist.m3u').ok, false);
  assert.equal(validatePlaylistUrl('https://example.invalid/playlist.m3u8').ok, true);
});

test('redacts credentials from playlist URLs', () => {
  const redacted = redactUrl('https://alice:secret@example.invalid/get.php?username=alice&password=secret&token=abc');
  assert.equal(redacted.includes('alice'), false);
  assert.equal(redacted.includes('secret'), false);
  assert.equal(redacted.includes('abc'), false);
  assert.equal(redacted.includes('example.invalid'), true);
});

test('downloads and parses an M3U playlist from a URL without changing metadata', async () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-unicode.m3u8'), 'utf8');
  const requested = [];
  const server = http.createServer((req, res) => {
    requested.push(req.url);
    if (req.url === '/playlist.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8' });
      res.end(fixture);
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  const port = await listen(server);
  try {
    const result = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/playlist.m3u8');
    assert.equal(result.ok, true, result.error);
    const parsed = parser.parsePlaylist(result.text);
    const original = parser.parsePlaylist(fixture);
    assert.equal(parsed.channels.length, original.channels.length);
    assert.deepEqual(
      parsed.channels.map((channel) => channel.url),
      original.channels.map((channel) => channel.url)
    );
    assert.equal(parsed.channels.find((channel) => channel.tvgId === 'unknown.meta').attributes['custom-flag'], 'keep-me');
    assert.deepEqual(requested, ['/playlist.m3u8']);
  } finally {
    await close(server);
  }
});

test('follows HTTP redirects to another playlist URL', async () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  const server = http.createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/final.m3u' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
    res.end(fixture);
  });
  const port = await listen(server);
  try {
    const result = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/start');
    assert.equal(result.ok, true, result.error);
    assert.equal(parser.parsePlaylist(result.text).stats.channelCount, 7);
  } finally {
    await close(server);
  }
});

test('rejects non-playlist responses, HTTP errors, timeouts and oversized playlists', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/not-playlist') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('hello world');
      return;
    }
    if (req.url === '/missing.m3u') {
      res.writeHead(404);
      res.end('nope');
      return;
    }
    if (req.url === '/slow.m3u') {
      setTimeout(() => {
        res.writeHead(200);
        res.end('#EXTM3U\n');
      }, 200);
      return;
    }
    if (req.url === '/huge.m3u') {
      res.writeHead(200, { 'Content-Length': '5000' });
      res.end('#EXTM3U\n' + 'x'.repeat(100));
      return;
    }
    res.writeHead(500);
    res.end('error');
  });
  const port = await listen(server);
  try {
    const notPlaylist = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/not-playlist');
    assert.equal(notPlaylist.ok, false);
    assert.match(notPlaylist.error, /did not return an M3U or M3U8 playlist/);

    const missing = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/missing.m3u');
    assert.equal(missing.ok, false);
    assert.match(missing.error, /HTTP 404/);

    const timedOut = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/slow.m3u', { timeoutMs: 50 });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error, /timed out/);

    const huge = await importPlaylistFromUrl('http://127.0.0.1:' + port + '/huge.m3u', { maxBytes: 100 });
    assert.equal(huge.ok, false);
    assert.match(huge.error, /too large/);

    const errors = [notPlaylist.error, missing.error, timedOut.error, huge.error].join(' ');
    assert.equal(errors.includes('127.0.0.1'), false);
  } finally {
    await close(server);
  }
});
