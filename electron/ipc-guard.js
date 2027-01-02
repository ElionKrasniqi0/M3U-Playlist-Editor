'use strict';

const path = require('path');
const { fileURLToPath } = require('url');

const APP_PAGE = path.join(__dirname, '..', 'src', 'index.html');

function normalize(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// Only the top-level frame showing the bundled application page may call IPC handlers.
function isTrustedSender(event, appPage) {
  try {
    const frame = event && event.senderFrame;
    const sender = event && event.sender;
    if (!frame || !sender || frame.parent) return false;
    const main = sender.mainFrame;
    if (!main || main.processId !== frame.processId || main.routingId !== frame.routingId) return false;
    const url = new URL(frame.url);
    if (url.protocol !== 'file:') return false;
    return normalize(fileURLToPath(url)) === normalize(appPage || APP_PAGE);
  } catch (_error) {
    return false;
  }
}

function guardIpcMain(ipcMain, options) {
  const opts = options || {};
  return {
    handle(channel, handler) {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!isTrustedSender(event, opts.appPage)) {
          throw new Error('IPC request rejected.');
        }
        try {
          if (opts.ready) await opts.ready();
          return await handler(event, ...args);
        } catch (error) {
          return { ok: false, error: opts.describeError ? opts.describeError(error) : 'The request could not be completed.' };
        }
      });
    },
  };
}

module.exports = {
  APP_PAGE,
  isTrustedSender,
  guardIpcMain,
};
