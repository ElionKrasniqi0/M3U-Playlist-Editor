'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { app, BrowserWindow, dialog, safeStorage } = require('electron');
const dataDir = require('./isolate-user-data').isolateUserData();

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');
const workDir = path.join(dataDir, '..', path.basename(dataDir) + '-files');
fs.mkdirSync(workDir);
const source = path.join(workDir, 'original.m3u');
const output = path.join(workDir, 'edited.m3u');
fs.writeFileSync(source, fixture);

let saveTarget = source;
let answer = 0;
let remoteBody = fixture;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] });
dialog.showSaveDialog = async () => ({ canceled: false, filePath: saveTarget });
dialog.showMessageBox = async () => ({ response: answer });

const ipc = require('../electron/ipc-handlers');
const register = ipc.registerIpcHandlers;
ipc.registerIpcHandlers = (ipcMain) => register(ipcMain, { allowPrivateNetwork: true });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label) {
  for (let i = 0; i < 100; i += 1) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

function finish(code) {
  fs.rmSync(workDir, { recursive: true, force: true });
  app.exit(code);
}

async function run(port) {
  const win = await until(() => BrowserWindow.getAllWindows().find((w) => w.isVisible()), 'window');
  const js = (code) => win.webContents.executeJavaScript(code);
  await until(() => js('Boolean(window.M3UStudio && window.M3UStudio.session)'), 'renderer');
  const state = () => js('M3UStudio.session.getState()');
  const click = (id) => js(`document.getElementById('${id}').click()`);
  const text = (id) => js(`document.getElementById('${id}').textContent`);
  const visible = (id) => js(`!document.getElementById('${id}').classList.contains('hidden')`);
  const versions = async () => (await js('m3uStudio.listVersions()')).versions;
  const row = (n, label) => until(() => js(`(() => {
    const item = [...document.querySelectorAll('.version-item')].find((a) => a.querySelector('strong').textContent === 'Version ${n}');
    if (!item) return false;
    [...item.querySelectorAll('button')].find((b) => b.textContent === '${label}').click();
    return true;
  })()`), label);

  await click('btn-import');
  await until(async () => (await versions()).length === 1, 'import');
  assert.equal((await state()).channelCount, 7);

  await until(() => js(`(() => {
    const r = [...document.querySelectorAll('.channel-row')].find((x) => x.textContent.includes('Klan TV'));
    if (r) r.click();
    return Boolean(r);
  })()`), 'rows');
  await js("document.getElementById('position-input').value = '1'");
  await click('btn-move-position');
  assert.equal((await state()).visibleNames[0], 'Klan TV');
  await until(async () => (await text('save-status')) === 'All changes saved', 'autosave');
  assert.equal((await js('m3uStudio.loadSession()')).ok, true);

  await click('btn-export');
  await until(() => js("document.body.textContent.includes('cannot be overwritten')"), 'overwrite refusal');
  saveTarget = output;
  await click('btn-export');
  await until(() => visible('report-overlay'), 'export');
  const exported = fs.readFileSync(output, 'utf8');
  assert.ok(exported.indexOf('Klan TV') < exported.indexOf('RTK 1'));
  await click('btn-close-report');

  await click('btn-versions');
  await click('btn-create-version');
  await js("document.getElementById('version-note-input').value = 'Edited'");
  await click('btn-confirm-version-note');
  await until(async () => (await js("document.getElementById('compare-right').options.length")) === 2, 'manual version');
  await click('btn-compare-versions');
  await until(async () => (await text('version-detail')).includes('Changed ordering: 1'), 'comparison');
  await row(1, 'Restore Version');
  await click('btn-confirm-yes');
  await until(async () => (await state()).visibleNames[0] === 'RTK 1', 'restore');
  await row(1, 'Rename Version');
  await js("document.getElementById('version-note-input').value = 'Renamed'");
  await click('btn-confirm-version-note');
  await until(async () => (await versions())[0].description === 'Renamed', 'rename');
  saveTarget = path.join(workDir, 'version.m3u');
  await row(1, 'Export Version');
  await until(() => fs.existsSync(saveTarget), 'version export');
  await row(1, 'Delete Version');
  await click('btn-confirm-yes');
  await until(async () => (await versions()).length === 1, 'delete');
  await click('btn-close-versions');

  await js(`document.getElementById('url-import-input').value = 'http://127.0.0.1:${port}/list.m3u'`);
  await click('btn-confirm-url-import');
  await until(() => js("!document.getElementById('btn-refresh-url').disabled"), 'url import');
  remoteBody = '#EXTM3U\n';
  await click('btn-refresh-url');
  await until(() => js("document.body.textContent.includes('contains no channels')"), 'empty refresh refusal');
  assert.equal((await state()).channelCount, 7);
  remoteBody = fixture.trimEnd() + '\n#EXTINF:-1 tvg-id="extra" group-title="EU | ALBANIA",Extra\nhttp://example.invalid/extra\n';
  await click('btn-refresh-url');
  await until(() => visible('refresh-preview-overlay'), 'refresh preview');
  await click('btn-apply-refresh');
  await until(async () => (await state()).channelCount === 8 && !(await visible('progress-overlay')), 'refresh apply');

  await click('btn-versions');
  await row(2, 'Restore Version');
  await click('btn-confirm-yes');
  await until(async () => (await state()).channelCount === 7 && !(await visible('progress-overlay')), 'cross-source restore');
  assert.equal(await js("document.getElementById('btn-refresh-url').disabled"), true);
  await click('btn-close-versions');

  await js("M3UStudio.session.loadFromText(" + JSON.stringify(fixture) + ", { fileName: '<b id=\"injected\">x</b>.m3u' })");
  await click('btn-versions');
  await until(() => js("document.getElementById('compare-left').textContent.includes('injected')"), 'escaped name');
  assert.equal(await js("Boolean(document.getElementById('injected'))"), false);
  await click('btn-close-versions');

  await click('btn-create-link');
  await until(async () => (await text('server-url')).startsWith('http://127.0.0.1'), 'server start');
  answer = 1;
  await click('btn-clear-session');
  await until(async () => (await text('save-status')) === 'Saved session cleared', 'clear');
  await js('M3UStudio.session.flushAutoSave()');
  assert.equal((await js('m3uStudio.getSavedSessionStatus()')).hasSession, false);
  assert.equal(await text('server-status'), 'Server stopped');
  assert.equal(fs.readFileSync(source, 'utf8'), fixture);
}

app.whenReady().then(async () => {
  setTimeout(() => { console.error('E2E timed out'); finish(1); }, 60000);
  try {
    // A key written by the deprecated synchronous API must still load.
    const keyDir = path.join(dataDir, 'session');
    fs.mkdirSync(keyDir);
    const key = crypto.randomBytes(32);
    fs.writeFileSync(path.join(keyDir, 'data-key.bin'), safeStorage.encryptString(key.toString('base64')));
    const loaded = await require('../electron/session-crypto').loadOrCreateDataKey(keyDir, safeStorage);
    assert.ok(loaded.equals(key));

    const server = http.createServer((_req, res) => res.end(remoteBody));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    require('../electron/main.js');
    await run(server.address().port);
    console.log('E2E smoke test passed');
    finish(0);
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    finish(1);
  }
});
