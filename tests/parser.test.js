'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const parser = require('../src/js/parser');

const fixtures = path.join(__dirname, 'fixtures');

test('parses a basic M3U playlist and extracts categories', () => {
  const text = fs.readFileSync(path.join(fixtures, 'sample-multicategory.m3u'), 'utf8');
  const parsed = parser.parsePlaylist(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.stats.channelCount, 7);
  assert.equal(parsed.stats.categoryCount, 3);
  assert.deepEqual(parsed.categories.map((category) => category.name), [
    'EU | ALBANIA',
    'EU | ALB SPORTS',
    'EU | FRANCE',
  ]);
  assert.equal(parsed.channels[0].name, 'RTK 1');
  assert.equal(parsed.channels[0].tvgId, 'rtk1');
  assert.equal(parsed.channels[0].tvgLogo, 'http://logo.invalid/rtk1.png');
  assert.equal(parsed.channels[0].url, 'http://example.invalid/live/rtk1');
  assert.match(parsed.channels[0].rawLines.join('\n'), /EXTVLCOPT/);
});

test('parses M3U8 playlists with unicode, Albanian characters and emoji', () => {
  const text = fs.readFileSync(path.join(fixtures, 'sample-unicode.m3u8'), 'utf8');
  const parsed = parser.parsePlaylist(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.channels[0].name, 'Televizioni Shqiptar ëç');
  assert.equal(parsed.channels[1].name, 'News 🌍 Live');
  assert.equal(parsed.channels[1].groupTitle, 'NEWS 📺');
});

test('preserves duplicate channel names with unique ids', () => {
  const text = fs.readFileSync(path.join(fixtures, 'sample-unicode.m3u8'), 'utf8');
  const parsed = parser.parsePlaylist(text);
  const duplicates = parsed.channels.filter((channel) => channel.name === 'Same Name');
  assert.equal(duplicates.length, 2);
  assert.notEqual(duplicates[0].id, duplicates[1].id);
  assert.notEqual(duplicates[0].url, duplicates[1].url);
});

test('keeps missing group-title channels in Uncategorized without inventing a group-title', () => {
  const text = fs.readFileSync(path.join(fixtures, 'sample-unicode.m3u8'), 'utf8');
  const parsed = parser.parsePlaylist(text);
  const channel = parsed.channels.find((item) => item.name === 'No Group Channel');
  assert.equal(channel.hasGroupTitle, false);
  assert.equal(channel.categoryKey, parser.UNCATEGORIZED_KEY);
  assert.equal(channel.extinfLine.includes('group-title'), false);
});

test('preserves unknown EXTINF attributes and exact URL lines', () => {
  const text = fs.readFileSync(path.join(fixtures, 'sample-unicode.m3u8'), 'utf8');
  const parsed = parser.parsePlaylist(text);
  const channel = parsed.channels.find((item) => item.name === 'Unknown Attrs');
  assert.equal(channel.attributes['custom-flag'], 'keep-me');
  assert.equal(channel.attributes.catchup, 'append');
  assert.equal(channel.url, 'http://example.invalid/meta/1');
  assert.equal(channel.rawLines.includes('#KODIPROP:inputstream.adaptive.manifest_type=hls'), true);
});

test('supports CRLF line endings', () => {
  const text = '#EXTM3U\r\n#EXTINF:-1 group-title="A",One\r\nhttp://example.invalid/1\r\n';
  const parsed = parser.parsePlaylist(text);
  assert.equal(parsed.newline, '\r\n');
  assert.equal(parsed.channels[0].url, 'http://example.invalid/1');
});

test('reports malformed entries without dropping later channels', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:-1 group-title="A",Broken',
    '#EXTINF:-1 group-title="A",Good',
    'http://example.invalid/good',
    '',
  ].join('\n');
  const parsed = parser.parsePlaylist(text);
  assert.equal(parsed.channels.length, 2);
  assert.equal(parsed.channels[1].name, 'Good');
  assert.equal(parsed.warnings.some((warning) => warning.code === 'INCOMPLETE_ENTRY' || warning.code === 'MISSING_URL'), true);
});
