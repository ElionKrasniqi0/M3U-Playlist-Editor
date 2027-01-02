'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

// Chromium holds cache files open until the process ends, so removal is retried afterwards.
const CLEANUP = `const fs = require('fs');
let tries = 0;
(function clean() {
  try { fs.rmSync(process.argv[1], { recursive: true, force: true }); } catch (_error) {}
  if (fs.existsSync(process.argv[1]) && ++tries < 40) setTimeout(clean, 250);
})();`;

// Keeps smoke tests away from real sessions and version history.
function isolateUserData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3u-studio-smoke-'));
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  if (path.resolve(app.getPath('userData')) !== path.resolve(dir)) {
    throw new Error('Smoke test data could not be isolated.');
  }
  const exit = app.exit.bind(app);
  app.exit = (code) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_error) {
      spawn(process.execPath, ['-e', CLEANUP, dir], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
      }).unref();
    }
    exit(code);
  };
  return dir;
}

module.exports = { isolateUserData };
