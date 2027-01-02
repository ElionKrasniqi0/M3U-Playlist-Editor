'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function createAesCrypto(rawKey) {
  const key = Buffer.isBuffer(rawKey) ? rawKey : Buffer.from(rawKey);
  if (key.length !== 32) {
    throw new Error('Session encryption key must be 32 bytes.');
  }

  function encrypt(plainText) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
    return {
      v: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: encrypted.toString('base64'),
    };
  }

  function decrypt(envelope) {
    if (!envelope || envelope.alg !== 'aes-256-gcm') {
      throw new Error('Unsupported session encryption format.');
    }
    const iv = Buffer.from(envelope.iv, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid session encryption data.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  return { encrypt, decrypt };
}

class SecureStorageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecureStorageError';
  }
}

const UNAVAILABLE_MESSAGE = 'Secure storage is unavailable on this computer, so sessions and versions cannot be saved.';
const UNREADABLE_MESSAGE = 'The encryption key for saved data could not be read. Existing data was left untouched.';

function hasEncryptedData(sessionDir) {
  const names = ['session.enc', 'session.bak', 'refresh.bak', path.join('versions', 'index.enc'),
    path.join('..', 'served', 'served-playlist.enc')];
  return names.some((name) => fs.existsSync(path.join(sessionDir, name)));
}

async function isSecureStorageAvailable(safeStorage) {
  if (!safeStorage || typeof safeStorage.isAsyncEncryptionAvailable !== 'function') return false;
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    // On Linux the basic_text backend offers no real protection.
    if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
      return safeStorage.getSelectedStorageBackend() !== 'basic_text';
    }
    return true;
  } catch (_error) {
    return false;
  }
}

async function writeProtectedKey(keyPath, key, safeStorage) {
  const encoded = key.toString('base64');
  const protectedKey = await safeStorage.encryptStringAsync(encoded);
  const check = await safeStorage.decryptStringAsync(protectedKey);
  if (!check || check.result !== encoded) throw new SecureStorageError(UNAVAILABLE_MESSAGE);
  const tempPath = keyPath + '.tmp';
  fs.writeFileSync(tempPath, protectedKey);
  fs.renameSync(tempPath, keyPath);
}

// The data key is only ever written to disk in protected form.
async function loadOrCreateDataKey(sessionDir, safeStorage) {
  if (!(await isSecureStorageAvailable(safeStorage))) {
    throw new SecureStorageError(UNAVAILABLE_MESSAGE);
  }
  fs.mkdirSync(sessionDir, { recursive: true });
  const keyPath = path.join(sessionDir, 'data-key.bin');

  if (fs.existsSync(keyPath)) {
    const stored = fs.readFileSync(keyPath);
    let decrypted = null;
    try {
      decrypted = await safeStorage.decryptStringAsync(stored);
    } catch (_error) {
      decrypted = null;
    }
    if (decrypted && typeof decrypted.result === 'string') {
      const key = Buffer.from(decrypted.result, 'base64');
      if (key.length !== 32) throw new SecureStorageError(UNREADABLE_MESSAGE);
      if (decrypted.shouldReEncrypt) await writeProtectedKey(keyPath, key, safeStorage);
      return key;
    }
    // Older releases wrote a raw 32-byte key when safeStorage was unavailable.
    if (stored.length === 32) {
      await writeProtectedKey(keyPath, stored, safeStorage);
      return stored;
    }
    throw new SecureStorageError(UNREADABLE_MESSAGE);
  }

  if (hasEncryptedData(sessionDir)) throw new SecureStorageError(UNREADABLE_MESSAGE);
  const key = crypto.randomBytes(32);
  await writeProtectedKey(keyPath, key, safeStorage);
  return key;
}

module.exports = {
  createAesCrypto,
  loadOrCreateDataKey,
  isSecureStorageAvailable,
  SecureStorageError,
};
