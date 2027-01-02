'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const parser = require('../src/js/parser');
const exporter = require('../src/js/exporter');
const channelManager = require('../src/js/channel-manager');
const validation = require('../src/js/validation');
const stateApi = require('../src/js/state');
const { buildPlaylist } = require('./helpers');

test('export and reimport preserve URLs, metadata and categories', () => {
  const originalText = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-unicode.m3u8'), 'utf8');
  const original = parser.parsePlaylist(originalText);
  const working = stateApi.clonePlaylist(original);
  const key = 'DUPLICATES';
  const order = working.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[1]], 1);
  channelManager.applyCategoryOrder(working, key, moved.order);

  const validationResult = validation.validateExport(original, working);
  assert.equal(validationResult.ok, true, validationResult.issues.join('; '));

  const reparsed = parser.parsePlaylist(validationResult.exported.text);
  assert.equal(reparsed.channels.length, original.channels.length);
  assert.deepEqual(
    reparsed.channels.map((channel) => channel.url).sort(),
    original.channels.map((channel) => channel.url).sort()
  );
  assert.equal(reparsed.channels.find((channel) => channel.tvgId === 'unknown.meta').attributes['custom-flag'], 'keep-me');
  assert.equal(reparsed.categories.length, original.categories.length);
  const duplicateNames = reparsed.categoryOrders.DUPLICATES.map((id) => reparsed.channelsById[id].tvgId);
  assert.deepEqual(duplicateNames, ['dup.two', 'dup.one']);
});

test('round-trip export keeps original raw EXTINF lines', () => {
  const original = parser.parsePlaylist(fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8'));
  const exported = exporter.exportPlaylist(original);
  original.channels.forEach((channel) => {
    assert.equal(exported.text.includes(channel.extinfLine), true);
    assert.equal(exported.text.includes(channel.url), true);
  });
});

test('large playlist with 25,000+ channels can be reordered and exported without loss', () => {
  const categories = [];
  const categoryCount = 50;
  const channelsPerCategory = 500;
  for (let c = 0; c < categoryCount; c += 1) {
    const channels = [];
    for (let i = 0; i < channelsPerCategory; i += 1) {
      channels.push({
        name: 'Channel ' + c + '-' + i,
        tvgId: 'id-' + c + '-' + i,
        tvgLogo: 'http://logo.invalid/' + c + '/' + i + '.png',
        url: 'http://example.invalid/live/' + c + '/' + i,
      });
    }
    categories.push({ groupTitle: 'CAT ' + c, channels });
  }

  const text = buildPlaylist({ categories, newline: '\n' });
  const started = Date.now();
  const original = parser.parsePlaylist(text);
  assert.equal(original.stats.channelCount, 25000);
  assert.equal(original.stats.categoryCount, 50);

  const working = stateApi.clonePlaylist(original);
  const key = 'CAT 7';
  const order = working.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[499]], 1);
  channelManager.applyCategoryOrder(working, key, moved.order);

  const validationResult = validation.validateExport(original, working);
  assert.equal(validationResult.ok, true, validationResult.issues.join('; '));
  const elapsed = Date.now() - started;
  assert.equal(elapsed < 15000, true, 'Large playlist workflow took too long: ' + elapsed + 'ms');

  const reparsed = parser.parsePlaylist(validationResult.exported.text);
  assert.equal(reparsed.channels.length, 25000);
  assert.equal(reparsed.channelsById[reparsed.categoryOrders[key][0]].tvgId, 'id-7-499');
  assert.equal(reparsed.categoryOrders['CAT 8'][0] !== undefined, true);
  assert.equal(reparsed.channelsById[reparsed.categoryOrders['CAT 8'][0]].tvgId, 'id-8-0');
});
