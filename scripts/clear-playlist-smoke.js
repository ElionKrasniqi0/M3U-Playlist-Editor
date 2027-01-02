'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const dataDir = require('./isolate-user-data').isolateUserData();
const { registerIpcHandlers } = require('../electron/ipc-handlers');
const { buildPlaylist } = require('../tests/helpers');

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');
const workDir = dataDir + '-files';
fs.mkdirSync(workDir);
const source = path.join(workDir, 'original.m3u');
const neighbour = path.join(workDir, 'other.m3u');
const output = path.join(workDir, 'exported.m3u');
fs.writeFileSync(source, fixture);
fs.writeFileSync(neighbour, fixture);

dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label) {
  for (let i = 0; i < 200; i += 1) {
    const value = await check();
    if (value) return value;
    await wait(50);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function run() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  const js = (code) => win.webContents.executeJavaScript(code);
  const el = (id) => `document.getElementById('${id}')`;
  const click = (id) => js(`${el(id)}.click()`);
  const text = (id) => js(`${el(id)}.textContent`);
  const disabled = (id) => js(`${el(id)}.disabled`);
  const visible = (id) => js(`!${el(id)}.classList.contains('hidden')`);
  const count = (selector) => js(`document.querySelectorAll('${selector}').length`);
  const versions = async () => (await js('m3uStudio.listVersions()')).versions;
  const state = () => js('M3UStudio.session.getState()');
  const load = (body) => js(`M3UStudio.session.loadFromText(${JSON.stringify(body)}, { fileName: 'synthetic.m3u' })`);
  const saved = () => until(async () => (await text('save-status')) === 'All changes saved', 'autosave');

  await wait(300);
  assert.equal(await text('btn-clear-playlist'), 'Clear Playlist');
  assert.equal(await js(`Boolean(document.querySelector('.toolbar #btn-clear-playlist'))`), true);
  assert.equal(await disabled('btn-clear-playlist'), true);

  await load('#EXTM3U\n');
  assert.equal(await disabled('btn-clear-playlist'), true, 'empty playlist');
  await until(async () => (await versions()).length === 1, 'empty version');

  await click('btn-import');
  await until(async () => (await versions()).length === 2, 'import');
  assert.equal(await disabled('btn-clear-playlist'), false);
  await js("M3UStudio.session.selectChannelByName('Klan TV')");
  await js('M3UStudio.session.moveSelectedToPosition(1)');
  await click('btn-export');
  await until(() => visible('report-overlay'), 'export');
  await click('btn-close-report');
  const exported = fs.readFileSync(output, 'utf8');
  await js("M3UStudio.session.selectChannelByName('RTK 1')");
  await until(async () => (await count('.channel-row')) === 4, 'rows');
  await saved();

  // Confirmation and cancellation.
  const before = await state();
  await click('btn-clear-playlist');
  assert.equal(await visible('confirm-overlay'), true);
  assert.equal(await text('confirm-message'), 'Are you sure you want to clear the current playlist?');
  assert.equal(await text('btn-confirm-yes'), 'Clear Playlist');
  assert.equal(await text('btn-confirm-no'), 'Cancel');
  await click('btn-confirm-no');
  assert.equal(await visible('confirm-overlay'), false);
  assert.deepEqual(await state(), before);
  assert.equal((await versions()).length, 2);

  // Backup failure, caused by damaging the temporary version index.
  const index = path.join(dataDir, 'session', 'versions', 'index.enc');
  const goodIndex = fs.readFileSync(index);
  fs.writeFileSync(index, 'damaged');
  await click('btn-clear-playlist');
  await click('btn-confirm-yes');
  await until(() => js("document.body.textContent.includes('was not cleared because a backup could not be created')"), 'backup error');
  assert.deepEqual(await state(), before);
  assert.equal(await visible('progress-overlay'), false);
  assert.equal(await disabled('btn-clear-playlist'), false);
  fs.writeFileSync(index, goodIndex);

  // Successful clear.
  await click('btn-clear-playlist');
  await click('btn-confirm-yes');
  await until(async () => (await state()).channelCount === 0, 'clear');
  assert.equal(await text('stat-channels'), '0 channels');
  assert.equal(await text('stat-categories'), '0 categories');
  assert.equal(await text('category-count'), '0');
  assert.equal(await count('.category-item'), 1);
  assert.equal(await count('.channel-row'), 0);
  assert.match(await text('empty-state'), /Playlist cleared/);
  assert.equal(await disabled('btn-clear-playlist'), true);
  assert.equal(await disabled('btn-save'), true);
  assert.equal(await disabled('btn-undo'), false);
  const list = await versions();
  assert.equal(list.length, 3);
  assert.equal(list[2].description, 'Backup before clearing playlist');
  await saved();
  assert.equal((await js('m3uStudio.loadSession()')).session.workingPlaylist.channels.length, 0);

  // Undo.
  await click('btn-undo');
  assert.equal(await text('stat-channels'), '7 channels');
  assert.equal(await count('.category-item'), 4);
  assert.equal((await state()).visibleNames[0], 'Klan TV');
  assert.equal(await disabled('btn-clear-playlist'), false);
  assert.equal(await disabled('btn-save'), false);
  await until(async () => (await count('.channel-row')) === 4, 'restored rows');

  // Other confirmation dialogs keep their usual label, and the backup can be restored.
  await click('btn-versions');
  await until(() => js(`(() => {
    const item = document.querySelector('.version-item');
    if (!item || item.querySelector('strong').textContent !== 'Version 3') return false;
    [...item.querySelectorAll('button')].find((b) => b.textContent === 'Restore Version').click();
    return true;
  })()`), 'backup row');
  assert.equal(await text('btn-confirm-yes'), 'Confirm');
  await click('btn-confirm-yes');
  await until(async () => (await text('status-text')).startsWith('Version restored'), 'restore');
  await click('btn-close-versions');

  // Large playlist.
  await load(buildPlaylist({
    categories: Array.from({ length: 50 }, (_, c) => ({
      groupTitle: 'Group ' + c,
      channels: Array.from({ length: 500 }, (__, i) => ({ tvgId: `c${c}-${i}`, name: `Channel ${i}` })),
    })),
  }));
  await until(async () => (await versions()).length === 4, 'large version');
  await click('btn-clear-playlist');
  await click('btn-confirm-yes');
  await until(async () => (await state()).channelCount === 0, 'large clear');
  await click('btn-undo');
  assert.equal((await state()).channelCount, 25000);
  await js('M3UStudio.session.flushAutoSave()');

  assert.equal(fs.readFileSync(source, 'utf8'), fixture);
  assert.equal(fs.readFileSync(neighbour, 'utf8'), fixture);
  assert.equal(fs.readFileSync(output, 'utf8'), exported);
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    registerIpcHandlers(ipcMain);
    await run();
    console.log('Clear playlist smoke test passed');
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    code = 1;
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  app.exit(code);
});
