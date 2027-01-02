'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const parser = require('../src/js/parser');
const exporter = require('../src/js/exporter');
const channelManager = require('../src/js/channel-manager');
const historyApi = require('../src/js/history');
const { namesInCategory } = require('./helpers');

function loadSample() {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-multicategory.m3u'), 'utf8');
  return parser.parsePlaylist(text);
}

test('drag and drop ordering moves a channel to the first position', () => {
  const playlist = loadSample();
  const key = 'EU | ALBANIA';
  const order = playlist.categoryOrders[key];
  const klanTv = order[3];
  const next = channelManager.moveIdsToIndex(order, [klanTv], 0);
  const result = channelManager.applyCategoryOrder(playlist, key, next);
  assert.equal(result.ok, true);
  assert.deepEqual(namesInCategory(playlist, key), ['Klan TV', 'RTK 1', 'Klan Kosova', 'Top Channel']);
  assert.deepEqual(namesInCategory(playlist, 'EU | ALB SPORTS'), ['SuperSport 1', 'SuperSport 2']);
});

test('move up and move down stay inside the selected category', () => {
  const playlist = loadSample();
  const key = 'EU | ALBANIA';
  const order = playlist.categoryOrders[key];
  const afterUp = channelManager.moveUp(order, [order[2]]);
  channelManager.applyCategoryOrder(playlist, key, afterUp);
  assert.deepEqual(namesInCategory(playlist, key), ['RTK 1', 'Top Channel', 'Klan Kosova', 'Klan TV']);
  const afterDown = channelManager.moveDown(playlist.categoryOrders[key], [playlist.categoryOrders[key][1]]);
  channelManager.applyCategoryOrder(playlist, key, afterDown);
  assert.deepEqual(namesInCategory(playlist, key), ['RTK 1', 'Klan Kosova', 'Top Channel', 'Klan TV']);
  assert.deepEqual(namesInCategory(playlist, 'EU | FRANCE'), ['France 24']);
});

test('move to position places a channel at an exact index', () => {
  const playlist = loadSample();
  const key = 'EU | ALBANIA';
  const order = playlist.categoryOrders[key];
  const result = channelManager.moveToPosition(order, [order[3]], 1);
  assert.equal(result.ok, true);
  channelManager.applyCategoryOrder(playlist, key, result.order);
  assert.equal(namesInCategory(playlist, key)[0], 'Klan TV');
});

test('rejects attempts to place a channel into another category', () => {
  const playlist = loadSample();
  const albania = playlist.categoryOrders['EU | ALBANIA'].slice();
  albania[0] = playlist.categoryOrders['EU | FRANCE'][0];
  const result = channelManager.applyCategoryOrder(playlist, 'EU | ALBANIA', albania);
  assert.equal(result.ok, false);
});

test('undo and redo restore category order without copying the full playlist', () => {
  const playlist = loadSample();
  const history = historyApi.createHistory();
  const key = 'EU | ALBANIA';
  const before = playlist.categoryOrders[key].slice();
  const moved = channelManager.moveToPosition(before, [before[3]], 1);
  const applied = channelManager.applyCategoryOrder(playlist, key, moved.order);
  historyApi.push(history, { categoryKey: key, before: applied.before, after: applied.after });
  assert.equal(namesInCategory(playlist, key)[0], 'Klan TV');
  historyApi.undo(history, playlist, channelManager);
  assert.deepEqual(playlist.categoryOrders[key], before);
  historyApi.redo(history, playlist, channelManager);
  assert.equal(namesInCategory(playlist, key)[0], 'Klan TV');
});

test('changing one category does not change unrelated category order after export', () => {
  const playlist = loadSample();
  const key = 'EU | ALBANIA';
  const order = playlist.categoryOrders[key];
  const moved = channelManager.moveToPosition(order, [order[3]], 1);
  channelManager.applyCategoryOrder(playlist, key, moved.order);
  const exported = exporter.exportPlaylist(playlist);
  const reparsed = parser.parsePlaylist(exported.text);
  assert.deepEqual(namesInCategory(reparsed, 'EU | ALB SPORTS'), ['SuperSport 1', 'SuperSport 2']);
  assert.deepEqual(namesInCategory(reparsed, 'EU | FRANCE'), ['France 24']);
  assert.equal(namesInCategory(reparsed, key)[0], 'Klan TV');
});
