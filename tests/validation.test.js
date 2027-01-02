'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const parser = require('../src/js/parser');
const validation = require('../src/js/validation');
const stateApi = require('../src/js/state');
const channelManager = require('../src/js/channel-manager');
const { buildPlaylist } = require('./helpers');
const encoding = require('../electron/encoding');

test('validation fails if a URL is modified', () => {
  const original = parser.parsePlaylist(buildPlaylist({
    categories: [
      { groupTitle: 'A', channels: [{ name: 'One', url: 'http://example.invalid/1' }] },
    ],
  }));
  const working = stateApi.clonePlaylist(original);
  working.channels[0].url = 'http://example.invalid/changed';
  const result = validation.validateExport(original, working);
  assert.equal(result.ok, false);
});

test('validation fails if a category assignment changes', () => {
  const original = parser.parsePlaylist(buildPlaylist({
    categories: [
      { groupTitle: 'A', channels: [{ name: 'One', url: 'http://example.invalid/1' }] },
      { groupTitle: 'B', channels: [{ name: 'Two', url: 'http://example.invalid/2' }] },
    ],
  }));
  const working = stateApi.clonePlaylist(original);
  working.channels[0].categoryKey = 'B';
  const result = validation.validatePlaylistIntegrity(original, working);
  assert.equal(result.ok, false);
});

test('empty categories are not invented and original counts stay stable after reorder', () => {
  const original = parser.parsePlaylist(buildPlaylist({
    categories: [
      { groupTitle: 'A', channels: [{ name: 'One', url: 'http://example.invalid/1' }, { name: 'Two', url: 'http://example.invalid/2' }] },
      { groupTitle: 'B', channels: [{ name: 'Three', url: 'http://example.invalid/3' }] },
    ],
  }));
  const working = stateApi.clonePlaylist(original);
  const moved = channelManager.moveToPosition(working.categoryOrders.A, [working.categoryOrders.A[1]], 1);
  channelManager.applyCategoryOrder(working, 'A', moved.order);
  const result = validation.validateExport(original, working);
  assert.equal(result.ok, true, result.issues.join('; '));
  assert.equal(working.categories.length, 2);
});

test('playlist encoding helpers round-trip utf8 text', () => {
  const encoded = encoding.encodePlaylistText('#EXTM3U\n', 'utf8', true);
  const decoded = encoding.decodePlaylistBuffer(encoded);
  assert.equal(decoded.hasBom, true);
  assert.equal(decoded.text, '#EXTM3U\n');
});
