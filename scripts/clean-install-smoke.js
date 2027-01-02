'use strict';

// Checks that a new profile opens empty and that an existing profile still restores its session.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { wait, until, createWorkspace, launch, devCommand } = require('./app-driver');
const { listFiles } = require('./check-package-content');

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');

// The only application data a new profile may contain: its key, open marker, and server token.
const FRESH_FILES = ['served/access-token.enc', 'session/data-key.bin', 'session/session.lock'];

function appData(profile) {
  return ['session', 'served'].filter((dir) => fs.existsSync(path.join(profile, dir)))
    .flatMap((dir) => listFiles(profile, dir)).sort();
}

async function assertEmpty(app, profile) {
  await app.call('getSessionPrefs');
  await wait(1000); // Longer than the Auto Save delay, so any late load or save would show.
  const state = await app.state();
  assert.equal(state.fileName, '');
  assert.equal(state.channelCount, 0);
  assert.equal(state.categoryCount, 0);
  assert.deepEqual(state.categoryNames, []);
  assert.deepEqual(state.visibleNames, []);
  assert.equal(await app.text('stat-file'), 'No playlist loaded');
  assert.equal(await app.text('stat-channels'), '0 channels');
  assert.equal(await app.text('stat-categories'), '0 categories');
  assert.equal(await app.text('category-count'), '0');
  assert.equal(await app.visible('empty-state'), true);
  assert.equal((await app.text('empty-state')).trim(), 'No playlist loaded. Import your M3U or M3U8 file to get started.');
  assert.equal(await app.js("document.querySelectorAll('.channel-row, .category-item').length"), 0);
  assert.equal(await app.js("document.getElementById('url-import-input').value"), '');
  for (const id of ['btn-undo', 'btn-redo', 'btn-save', 'btn-export', 'btn-clear-playlist', 'btn-create-link',
    'btn-refresh-url', 'btn-restore-refresh']) {
    assert.equal(await app.disabled(id), true, id + ' should be disabled');
  }
  assert.equal(await app.disabled('btn-import'), false);

  assert.deepEqual(await app.call('loadSession'), { ok: false, empty: true });
  assert.equal((await app.call('getSavedSessionStatus')).hasSession, false);
  assert.equal((await app.call('getRefreshBackupStatus')).hasBackup, false);
  const provider = await app.call('getProviderStatus');
  assert.equal(provider.hasProviderUrl, false);
  assert.equal(provider.displayHost, '');
  assert.deepEqual(await app.versions(), []);
  const session = await app.call('getSession');
  assert.equal(session.hasExportPath, false);
  assert.equal(session.server.running, false);
  assert.equal(session.server.playlistReady, false);

  await app.click('btn-versions');
  await until(async () => (await app.text('version-list')) === 'No versions have been saved yet.', 'empty history');
  await app.click('btn-close-versions');
  assert.deepEqual(appData(profile), FRESH_FILES);
}

async function checkCleanInstall(command, options) {
  const space = createWorkspace();
  const other = createWorkspace();
  const source = path.join(space.files, 'mine.m3u');
  fs.writeFileSync(source, fixture);
  let app = null;
  const start = async (profile) => { app = await launch(command, profile || space.profile, options); };
  try {
    await start();
    await assertEmpty(app, space.profile);
    await app.close();
    assert.deepEqual(appData(space.profile), FRESH_FILES.filter((name) => !name.endsWith('.lock')));

    await start();
    await assertEmpty(app, space.profile);
    await app.set({ open: source });
    await app.click('btn-import');
    await until(async () => (await app.versions()).length === 1, 'import');
    assert.equal((await app.state()).channelCount, 7);
    await app.js("M3UStudio.session.selectChannelByName('Klan TV')");
    await app.js('M3UStudio.session.moveSelectedToPosition(1)');
    const edited = await app.content();
    await app.close();

    await start();
    await until(async () => /restored|recovered/.test(await app.text('status-text')), 'restored session');
    const state = await app.state();
    assert.equal(state.fileName, 'mine.m3u');
    assert.equal(state.channelCount, 7);
    assert.equal(state.visibleNames[0], 'Klan TV');
    assert.equal(await app.content(), edited);
    assert.equal((await app.versions()).length, 1);
    await app.close();

    // A second new profile must not pick up data from the first.
    await start(other.profile);
    await assertEmpty(app, other.profile);
    const m3u8 = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-unicode.m3u8'), 'utf8');
    const second = path.join(other.files, 'second.m3u8');
    const output = path.join(other.files, 'second-out.m3u8');
    fs.writeFileSync(second, m3u8);
    await app.set({ open: second, save: output });
    await app.click('btn-import');
    await until(async () => (await app.state()).fileName === 'second.m3u8', 'M3U8 import');
    assert.equal((await app.state()).channelCount, 6);
    await app.click('btn-export-m3u8');
    await until(() => app.visible('report-overlay'), 'M3U8 export');
    assert.equal(fs.readFileSync(output, 'utf8'), m3u8);
    assert.equal(fs.readFileSync(second, 'utf8'), m3u8);
    await app.close();

    // An unreadable session is reported and survives the next import.
    fs.writeFileSync(path.join(other.profile, 'session', 'session.enc'), 'unreadable');
    fs.rmSync(path.join(other.profile, 'session', 'session.bak'), { force: true });
    await start(other.profile);
    await until(async () => /could not be read/.test(await app.text('status-text')), 'unreadable session notice');
    await app.set({ open: second });
    await app.click('btn-import');
    await until(() => appData(other.profile).some((name) => name.includes('session.enc.unreadable-')), 'preserved session');
    await app.close();
    assert.equal(fs.readFileSync(source, 'utf8'), fixture);
  } finally {
    if (app) app.kill();
    space.remove();
    other.remove();
  }
}

if (require.main === module) {
  checkCleanInstall(devCommand()).then(() => console.log('Clean install smoke test passed'), (error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  });
}

module.exports = { assertEmpty, checkCleanInstall };
