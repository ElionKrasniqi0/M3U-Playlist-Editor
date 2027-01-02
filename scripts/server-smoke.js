'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const { app, BrowserWindow, ipcMain } = require('electron');
const { registerIpcHandlers, stopServerOnQuit } = require('../electron/ipc-handlers');
const parser = require('../src/js/parser');
require('./isolate-user-data').isolateUserData();

const fixture = fs.readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', 'sample-multicategory.m3u'), 'utf8');

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { Connection: 'close' } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

async function run() {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'electron', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await wait(250);
  await win.webContents.executeJavaScript(
    'window.M3UStudio.session.loadFromText(' + JSON.stringify(fixture) + ', { fileName: "sample-multicategory.m3u", encoding: "utf8", hasBom: false })'
  );
  const exported = await win.webContents.executeJavaScript('window.M3UStudio.session.exportText()');
  if (!exported.ok) throw new Error('Validation failed before creating a local link');

  const created = await win.webContents.executeJavaScript(
    'window.m3uStudio.createLocalLink(' + JSON.stringify({
      content: exported.exported.text,
      encoding: 'utf8',
      hasBom: false,
      format: 'm3u8',
      allowLan: false,
    }) + ')'
  );
  if (!created.ok || !created.status || !created.status.localUrl) {
    throw new Error('Create local link failed');
  }
  if (created.status.host !== '127.0.0.1' || created.status.allowLan) {
    throw new Error('Local server was not limited to localhost');
  }

  const response = await get(created.status.localUrl);
  if (response.status !== 200) throw new Error('Local playlist URL did not return HTTP 200');
  const served = parser.parsePlaylist(response.body);
  const original = parser.parsePlaylist(fixture);
  if (served.channels.length !== original.channels.length) {
    throw new Error('Served playlist channel count changed');
  }
  const originalUrls = original.channels.map((channel) => channel.url).sort().join('\n');
  const servedUrls = served.channels.map((channel) => channel.url).sort().join('\n');
  if (originalUrls !== servedUrls) throw new Error('Served playlist URLs changed');

  const stopped = await win.webContents.executeJavaScript('window.m3uStudio.stopServer()');
  if (!stopped.ok || stopped.status.running) throw new Error('Stop server failed');

  console.log('Server smoke test passed');
  console.log(JSON.stringify({ port: created.status.port, channels: served.channels.length }));
}

app.whenReady().then(async () => {
  try {
    registerIpcHandlers(ipcMain);
    await run();
    await stopServerOnQuit();
    app.exit(0);
  } catch (error) {
    console.error(error && error.message ? error.message : error);
    try { await stopServerOnQuit(); } catch (_stopError) { /* ignore */ }
    app.exit(1);
  }
});
