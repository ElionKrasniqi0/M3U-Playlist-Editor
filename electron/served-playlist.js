'use strict';

const fs = require('fs');
const path = require('path');
const { decodePlaylistBuffer } = require('./encoding');

function writeAtomic(filePath, data) {
  const tempPath = filePath + '.tmp';
  fs.writeFileSync(tempPath, data);
  fs.renameSync(tempPath, filePath);
}

// Stores the playlist copy used by the local server, encrypted at rest.
function createServedPlaylistStore(cacheDir, cryptoApi) {
  if (!cryptoApi) throw new Error('Encryption is required for the served playlist.');
  const filePath = path.join(cacheDir, 'served-playlist.enc');
  const tokenPath = path.join(cacheDir, 'access-token.enc');
  const legacyPath = path.join(cacheDir, 'served-playlist.m3u8');

  function ensureDir() {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  function write(target, text) {
    ensureDir();
    writeAtomic(target, JSON.stringify(cryptoApi.encrypt(text)));
  }

  function read(target) {
    return cryptoApi.decrypt(JSON.parse(fs.readFileSync(target, 'utf8')));
  }

  function remove(target) {
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }

  // Replaces the plain-text copy left by older releases only after the encrypted copy is verified.
  function migrateLegacy() {
    if (!fs.existsSync(legacyPath)) return false;
    if (fs.existsSync(filePath)) {
      read(filePath);
    } else {
      const text = decodePlaylistBuffer(fs.readFileSync(legacyPath)).text;
      if (text) {
        write(filePath, text);
        if (read(filePath) !== text) throw new Error('The served playlist could not be migrated.');
      }
    }
    remove(legacyPath);
    return true;
  }

  function saveText(text) {
    if (typeof text !== 'string' || !text.length) {
      throw new Error('No playlist content is available to serve.');
    }
    write(filePath, text);
    remove(legacyPath);
    return filePath;
  }

  function loadText() {
    migrateLegacy();
    if (!fs.existsSync(filePath)) return '';
    return read(filePath);
  }

  function hasPlaylist() {
    migrateLegacy();
    return fs.existsSync(filePath);
  }

  function loadAccessToken() {
    try {
      return fs.existsSync(tokenPath) ? read(tokenPath) : '';
    } catch (_error) {
      return '';
    }
  }

  function saveAccessToken(token) {
    write(tokenPath, token);
  }

  function clear() {
    [filePath, filePath + '.tmp', tokenPath, tokenPath + '.tmp', legacyPath].forEach(remove);
  }

  return {
    filePath,
    saveText,
    loadText,
    hasPlaylist,
    migrateLegacy,
    loadAccessToken,
    saveAccessToken,
    clear,
  };
}

module.exports = {
  createServedPlaylistStore,
};
