'use strict';

// Checks that a cleared playlist and its Undo and Redo history survive real process restarts.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { until, createWorkspace, launch, devCommand } = require('./app-driver');

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8')
  .replace(/\r?\n/g, '\r\n').replace('#EXTM3U', '#EXTM3U url-tvg="http://example.invalid/epg"').trimEnd()
  + '\r\n#footer\r\n';

async function run() {
  const space = createWorkspace();
  const source = path.join(space.files, 'original.m3u');
  fs.writeFileSync(source, fixture);
  let app = null;
  const start = async () => { app = await launch(devCommand(), space.profile); return app.info.pid; };
  const restored = () => until(async () => /restored|recovered/.test(await app.text('status-text')), 'restored session');
  const count = async () => (await app.state()).channelCount;

  try {
    const first = await start();
    await app.set({ open: source });
    await app.click('btn-import');
    await until(async () => (await app.versions()).length === 1, 'import');
    await app.js("M3UStudio.session.selectChannelByName('Klan TV')");
    await app.js('M3UStudio.session.moveSelectedToPosition(1)');
    const edited = await app.content();
    assert.notEqual(edited, fixture);
    await app.click('btn-clear-playlist');
    await app.click('btn-confirm-yes');
    await until(async () => (await count()) === 0, 'clear');
    await app.close();

    const second = await start();
    assert.notEqual(second, first);
    await restored();
    assert.equal(await count(), 0);
    assert.equal(await app.disabled('btn-export'), true);
    const backup = (await app.versions()).find((v) => v.recovery);
    assert.ok(backup, 'protected backup survives restart');
    await app.click('btn-undo');
    assert.equal(await app.content(), edited);
    assert.equal((await app.state()).visibleNames[0], 'Klan TV');
    await app.close();

    await start();
    await restored();
    assert.equal(await app.content(), edited);
    await app.click('btn-redo');
    await until(async () => (await count()) === 0, 'redo after restart');
    await app.click('btn-undo');
    assert.equal(await app.content(), edited);

    fs.writeFileSync(path.join(space.profile, 'session', 'versions', 'v-' + backup.id + '.enc'), 'damaged');
    await app.click('btn-redo');
    await app.toast('Redo was stopped');
    assert.equal(await app.content(), edited);
    await app.close();
    assert.equal(fs.readFileSync(source, 'utf8'), fixture);
  } finally {
    if (app) app.kill();
    space.remove();
  }
}

run().then(() => console.log('Restart smoke test passed'), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
