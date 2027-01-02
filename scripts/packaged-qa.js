'use strict';

// End-to-end checks against the built Windows application.
// Usage: npm run test:packaged -- [path to "M3U Studio.exe"]

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const { until, createWorkspace, get, launch } = require('./app-driver');
const { listFiles, sourceFiles, inspectFile } = require('./check-package-content');
const { assertEmpty, checkCleanInstall } = require('./clean-install-smoke');

const root = path.join(__dirname, '..');
const exe = path.resolve(process.argv[2] || path.join(root, 'dist', 'win-unpacked', 'M3U Studio.exe'));
const fixture = fs.readFileSync(path.join(root, 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');
const pass = (label) => console.log('PASS ' + label);

// Only Electron runtime files and the application archive may sit beside the executable.
function checkLayout(dir) {
  const runtime = new Set(listFiles(path.join(root, 'node_modules', 'electron', 'dist')));
  ['M3U Studio.exe', 'LICENSE.electron.txt', 'resources/app.asar', 'resources/app-update.yml', 'resources/elevate.exe']
    .forEach((name) => runtime.add(name));
  assert.deepEqual(listFiles(dir).filter((name) => !runtime.has(name)), [], 'unexpected files in the package');
}

// Both executables carry the application as one embedded 7z archive.
async function extractPayload(file, dir) {
  const { getPath7za } = require('app-builder-lib/out/toolsets/7zip');
  const data = fs.readFileSync(file);
  const signature = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
  const found = [];
  for (let at = data.indexOf(signature); at >= 0; at = data.indexOf(signature, at + 1)) {
    const end = at + 32 + Number(data.readBigUInt64LE(at + 12)) + Number(data.readBigUInt64LE(at + 20));
    if (end - at > 1e6 && end <= data.length) found.push(data.subarray(at, end));
  }
  assert.equal(found.length, 1, 'expected one embedded archive in ' + file);
  const archive = dir + '.7z';
  fs.writeFileSync(archive, found[0]);
  execFileSync(await getPath7za(), ['x', archive, '-o' + dir, '-y'], { stdio: 'ignore' });
  fs.rmSync(archive);
  return path.join(dir, 'M3U Studio.exe');
}

async function checkDistributions() {
  const space = createWorkspace();
  const setup = path.join(root, 'dist', 'M3U-Studio-Setup.exe');
  const portable = path.join(root, 'dist', 'M3U-Studio-Portable.exe');
  try {
    for (const file of [setup, portable]) {
      console.log('\n' + path.basename(file));
      const inner = await extractPayload(file, path.join(space.files, path.basename(file, '.exe')));
      checkArchive(inner);
      for (const name of ['M3U Studio.exe', 'resources/app.asar']) {
        assert.ok(fs.readFileSync(path.join(path.dirname(inner), name))
          .equals(fs.readFileSync(path.join(path.dirname(exe), name))), name + ' differs in ' + file);
      }
      pass(path.basename(file) + ' contains the tested build and no playlist data');
      // The installer is inspected without running it, so an existing installation is untouched.
      const wrapped = file === portable;
      const command = [wrapped ? portable : inner];
      await checkCleanInstall(command, { wrapped });
      pass('clean first start, session restore, and M3U8 import and export');
      await checkApp(command, { wrapped });
    }
  } finally {
    space.remove();
  }
}

function checkArchive(target) {
  const asar = require('@electron/asar');
  checkLayout(path.dirname(target));
  const archive = path.join(path.dirname(target), 'resources', 'app.asar');
  const expected = sourceFiles(root);
  const packed = asar.listPackage(archive).map((name) => name.replace(/\\/g, '/').replace(/^\//, ''))
    .filter((name) => !asar.statFile(archive, path.normalize(name)).files).sort();
  assert.deepEqual(packed, expected.concat('package.json').sort(), 'archive file list');
  expected.forEach((name) => {
    assert.ok(asar.extractFile(archive, path.normalize(name)).equals(fs.readFileSync(path.join(root, name))), name);
  });
  assert.deepEqual(packed.flatMap((name) => inspectFile(name, asar.extractFile(archive, path.normalize(name)).toString())), []);
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  const local = require('../package.json');
  ['name', 'version', 'main'].forEach((key) => assert.equal(manifest[key], local[key]));
  assert.deepEqual(manifest.dependencies || {}, local.dependencies || {});
  pass(`archive matches ${expected.length} source files and has no extra or runtime dependencies`);
}

async function run() {
  assert.ok(fs.existsSync(exe), 'Build not found: ' + exe);
  checkArchive(exe);
  if (process.argv[2]) await checkApp([exe], {});
  else await checkDistributions();
}

async function checkApp(command, options) {
  const space = createWorkspace();
  const source = path.join(space.files, 'original.m3u');
  const output = path.join(space.files, 'edited.m3u');
  fs.writeFileSync(source, fixture);
  let hits = 0;
  const provider = http.createServer((_req, res) => { hits += 1; res.end(fixture); });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  let app = null;
  const count = async () => (await app.state()).channelCount;
  const saved = () => until(async () => (await app.text('save-status')) === 'All changes saved', 'autosave');
  const served = async () => {
    await app.click('btn-create-link');
    return until(async () => {
      const url = await app.text('server-url');
      return url.startsWith('http://127.0.0.1') && url;
    }, 'server link');
  };

  try {
    app = await launch(command, space.profile, options);
    assert.equal(app.info.packaged, true);
    assert.ok(app.info.appPath.endsWith('app.asar'));
    assert.equal(app.info.electron, require('electron/package.json').version);
    assert.equal((await app.call('getSavedSessionStatus')).hasSession, false);
    assert.ok(fs.existsSync(path.join(space.profile, 'session', 'data-key.bin')));
    pass(`packaged app starts on Electron ${app.info.electron} with an isolated profile`);
    await assertEmpty(app, space.profile);
    pass('fresh profile has no playlist, provider, session, or history');

    await app.set({ open: source, save: source });
    await app.click('btn-import');
    await until(async () => (await app.versions()).length === 1, 'import');
    assert.equal(await count(), 7);
    await until(() => app.js(`(() => {
      const row = [...document.querySelectorAll('.channel-row')].find((r) => r.textContent.includes('Klan TV'));
      if (row) row.click();
      return Boolean(row);
    })()`), 'rows');
    await app.js("document.getElementById('position-input').value = '1'");
    await app.click('btn-move-position');
    assert.equal((await app.state()).visibleNames[0], 'Klan TV');
    const edited = await app.content();
    await saved();
    assert.ok(fs.existsSync(path.join(space.profile, 'session', 'session.enc')));
    pass('import, editing, and Auto Save');

    await app.click('btn-export');
    await app.toast('cannot be overwritten');
    await app.set({ save: output });
    await app.click('btn-export');
    await until(() => app.visible('report-overlay'), 'export');
    await app.click('btn-close-report');
    assert.equal(fs.readFileSync(output, 'utf8'), edited);
    assert.equal(fs.readFileSync(source, 'utf8'), fixture);
    pass('export works and the original file is protected');

    const link = await served();
    const parsed = new URL(link);
    assert.match(parsed.pathname, /^\/[a-f0-9]{32}\/playlist\.m3u8$/);
    assert.equal((await get(link)).body, edited);
    assert.equal((await get(parsed.origin + '/playlist.m3u8')).status, 404);
    assert.equal((await get(parsed.origin + '/' + '0'.repeat(32) + '/playlist.m3u8')).status, 404);
    assert.equal((await get(link, { Host: 'evil.example.invalid' })).status, 403);
    pass('local server requires the access token');

    const port = provider.address().port;
    await app.js(`document.getElementById('url-import-input').value = 'http://127.0.0.1:${port}/SECRET.m3u?token=SECRET'`);
    await app.click('btn-confirm-url-import');
    await app.toast('private or local networks');
    for (const url of [`http://localhost:${port}/a.m3u`, 'http://192.168.1.1/a.m3u', 'http://[::1]/a.m3u', 'file:///C:/a.m3u']) {
      assert.equal((await app.call('importFromUrl', { url })).ok, false, url);
    }
    assert.equal(hits, 0);
    assert.equal(await app.js("window.qaToasts.some((t) => t.includes('SECRET'))"), false);
    pass('URL import blocks local addresses and unsupported schemes');

    await app.click('btn-clear-playlist');
    await app.click('btn-confirm-yes');
    await until(async () => (await count()) === 0, 'clear');
    for (const id of ['btn-save', 'btn-export', 'btn-export-m3u8']) assert.equal(await app.disabled(id), true);
    for (const saveChanges of [true, false]) {
      const result = await app.call('exportPlaylist', { content: '#EXTM3U\n', saveChanges });
      assert.match(result.error, /no channels/);
    }
    assert.equal(fs.readFileSync(output, 'utf8'), edited);
    pass('empty exports are rejected');

    await app.set({ answer: 0 });
    await app.click('btn-create-link');
    await app.toast('previously served playlist was kept');
    assert.equal((await get(link)).body, edited);
    await app.set({ answer: 1 });
    await app.click('btn-create-link');
    await until(async () => !(await get(link)).body.includes('#EXTINF'), 'confirmed empty serving');
    assert.ok((await app.dialogs()).includes('Serve an empty playlist?'));
    pass('serving an empty playlist requires confirmation');

    await app.click('btn-undo');
    assert.equal(await app.content(), edited);
    await app.click('btn-redo');
    await until(async () => (await count()) === 0, 'redo');
    await app.close();

    app = await launch(command, space.profile, options);
    await until(async () => /restored|recovered/.test(await app.text('status-text')), 'restored session');
    assert.equal(await count(), 0);
    await app.click('btn-undo');
    assert.equal(await app.content(), edited);
    pass('Clear Playlist, Undo, and Redo across a restart');

    assert.equal(new URL(await served()).pathname, parsed.pathname);
    pass('access token persists across a restart');

    await app.click('btn-versions');
    await until(async () => (await app.text('version-list')).includes('Protected recovery backup'), 'protected label');
    await app.click('btn-compare-versions');
    await until(async () => (await app.text('version-detail')).includes('Changed ordering: 1'), 'comparison');
    await app.versionAction(1, 'Restore Version');
    await app.click('btn-confirm-yes');
    await until(async () => (await app.state()).visibleNames[0] === 'RTK 1', 'restore');
    await app.versionAction(1, 'Rename Version');
    await app.js("document.getElementById('version-note-input').value = 'Renamed'");
    await app.click('btn-confirm-version-note');
    await until(async () => (await app.versions())[0].description === 'Renamed', 'rename');
    const copy = path.join(space.files, 'version.m3u');
    await app.set({ save: copy });
    await app.versionAction(1, 'Export Version');
    await until(() => fs.existsSync(copy), 'version export');
    await app.versionAction(1, 'Delete Version');
    await app.click('btn-confirm-yes');
    await until(async () => (await app.versions()).length === 1, 'delete');
    pass('Version History compare, restore, rename, export, and delete');

    await app.close();
    assert.equal(fs.readFileSync(source, 'utf8'), fixture);
    pass('original file unchanged');
  } finally {
    if (app) app.kill();
    provider.close();
    space.remove();
  }
}

run().then(() => console.log('Packaged QA passed'), (error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
