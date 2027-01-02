'use strict';

// Drives a real M3U Studio process through the Node inspector. Native dialogs are answered
// from the test; everything else runs unmodified.

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + label);
    await wait(100);
  }
}

function createWorkspace() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-qa-')));
  const profile = path.join(root, 'profile');
  const files = path.join(root, 'files');
  fs.mkdirSync(profile);
  fs.mkdirSync(files);
  return {
    root, profile, files,
    remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }),
  };
}

function get(url, headers) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: Object.assign({ Connection: 'close' }, headers) }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let next = 0;
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      const done = pending.get(message.id);
      if (done) { pending.delete(message.id); done(message); }
    };
    socket.onclose = () => pending.forEach((done) => done({ error: { message: 'The application exited.' } }));
    socket.onerror = () => reject(new Error('Could not connect to the application.'));
    socket.onopen = () => resolve({
      close: () => socket.close(),
      async evaluate(expression) {
        const id = ++next;
        const reply = await new Promise((done) => {
          pending.set(id, done);
          socket.send(JSON.stringify({
            id, method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true },
          }));
        });
        if (reply.error) throw new Error(reply.error.message);
        const failure = reply.result.exceptionDetails;
        if (failure) throw new Error((failure.exception && failure.exception.description) || failure.text);
        return reply.result.result.value;
      },
    });
  });
}

const SETUP = `(() => {
  const { app, dialog, BrowserWindow } = process.mainModule.require('electron');
  const qa = globalThis.qa = { app, BrowserWindow, open: '', save: '', answer: 0, dialogs: [] };
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [qa.open] });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: qa.save });
  dialog.showMessageBox = async (_win, options) => { qa.dialogs.push(options.title); return { response: qa.answer }; };
  return { pid: process.pid, userData: app.getPath('userData'), sessionData: app.getPath('sessionData'),
    appPath: app.getAppPath(), packaged: app.isPackaged, electron: process.versions.electron };
})()`;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// command is [executable, ...leadingArgs]. Set wrapped for the portable executable, which
// starts the application as a child process and does not pass its output through.
async function launch(command, profile, { wrapped = false } = {}) {
  const relative = path.relative(fs.realpathSync.native(os.tmpdir()), profile);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'QA profile must be temporary');
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const port = wrapped ? await freePort() : 0;
  const child = spawn(command[0], command.slice(1).concat([
    '--inspect=127.0.0.1:' + port, '--user-data-dir=' + profile,
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ]), { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let exited = false;
  const exit = new Promise((resolve) => child.on('exit', (code) => { exited = true; resolve(code); }));
  child.on('error', (error) => { output += error.message; exited = true; });
  [child.stdout, child.stderr].forEach((stream) => stream.on('data', (chunk) => { output += chunk; }));
  const kill = () => {
    if (exited) return;
    if (wrapped) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
    else child.kill();
  };

  try {
    const url = await until(async () => {
      if (exited) throw new Error('The application exited early: ' + output);
      if (wrapped) {
        const reply = await get(`http://127.0.0.1:${port}/json/list`).catch(() => null);
        return reply && JSON.parse(reply.body)[0].webSocketDebuggerUrl;
      }
      const match = /ws:\/\/127\.0\.0\.1:\d+\/\S+/.exec(output);
      return match && match[0];
    }, 'inspector', 60000);
    const link = await connect(url);
    const main = (code) => link.evaluate(code);
    await until(() => main('Boolean(process.mainModule)'), 'main module');
    const info = await main(SETUP);
    for (const dir of [info.userData, info.sessionData]) {
      assert.equal(path.resolve(dir).toLowerCase(), path.resolve(profile).toLowerCase(), 'profile is not isolated');
    }
    const js = (code) => main(`qa.BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(${JSON.stringify(code)})`);
    await until(() => main('qa.BrowserWindow.getAllWindows().some((w) => w.isVisible())'), 'window');
    await until(() => js('Boolean(window.M3UStudio && window.M3UStudio.session)'), 'renderer');
    await js(`window.qaToasts = []; new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.classList && n.classList.contains('toast')) window.qaToasts.push(n.textContent);
    }))).observe(document.body, { childList: true, subtree: true }); true`);

    const el = (id) => `document.getElementById('${id}')`;
    const set = (values) => main(`Object.assign(qa, ${JSON.stringify(values)}); true`);
    return {
      info, js, set, kill,
      click: (id) => js(`${el(id)}.click()`),
      text: (id) => js(`${el(id)}.textContent`),
      disabled: (id) => js(`${el(id)}.disabled`),
      visible: (id) => js(`!${el(id)}.classList.contains('hidden')`),
      state: () => js('M3UStudio.session.getState()'),
      content: () => js('M3UStudio.session.exportText().exported.text'),
      call: (name, payload) => js(`m3uStudio.${name}(${payload === undefined ? '' : JSON.stringify(payload)})`),
      versions: async () => (await js('m3uStudio.listVersions()')).versions,
      dialogs: () => main('qa.dialogs'),
      toast: (part) => until(() => js(`window.qaToasts.some((t) => t.includes(${JSON.stringify(part)}))`), 'message "' + part + '"'),
      versionAction: (number, label) => until(() => js(`(() => {
        const item = [...document.querySelectorAll('.version-item')].find((a) => a.querySelector('strong').textContent === 'Version ${number}');
        if (!item) return false;
        [...item.querySelectorAll('button')].find((b) => b.textContent === '${label}').click();
        return true;
      })()`), label),
      // Closes the window the way a user would, accepting the unsaved-changes prompt.
      async close() {
        await set({ answer: 1 });
        await main('setTimeout(() => qa.BrowserWindow.getAllWindows()[0].close(), 50); true');
        link.close();
        const timer = setTimeout(kill, 20000);
        const code = await exit;
        clearTimeout(timer);
        assert.equal(code, 0, 'The application did not exit cleanly: ' + output);
      },
    };
  } catch (error) {
    kill();
    throw error;
  }
}

function devCommand() {
  return [require('electron'), path.join(__dirname, '..')];
}

module.exports = { wait, until, createWorkspace, get, launch, devCommand };
