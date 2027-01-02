'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function normalize(filePath) {
  return path.resolve(filePath).toLowerCase();
}

function statOrNull(filePath, fn) {
  try {
    return fn(filePath, { bigint: true });
  } catch (_error) {
    return null;
  }
}

// Resolves links in the path, including when the final component does not exist yet.
function canonicalPath(filePath) {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync.native(resolved).toLowerCase();
  } catch (_error) {
    try {
      return path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved)).toLowerCase();
    } catch (_innerError) {
      return resolved.toLowerCase();
    }
  }
}

function isSameFile(a, b) {
  if (!a || !b) return false;
  if (normalize(a) === normalize(b) || canonicalPath(a) === canonicalPath(b)) return true;
  const left = statOrNull(a, fs.statSync);
  const right = statOrNull(b, fs.statSync);
  return Boolean(left && right && left.ino !== 0n && left.ino === right.ino && left.dev === right.dev);
}

function isInside(dir, filePath) {
  const relative = path.relative(canonicalPath(dir), canonicalPath(filePath));
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

// Returns an error message when writing to targetPath is unsafe.
function checkExportTarget(targetPath, options) {
  const opts = options || {};
  const ext = path.extname(targetPath).toLowerCase();
  if (ext !== '.m3u' && ext !== '.m3u8') {
    return 'Export destination must use an .m3u or .m3u8 extension.';
  }
  if (process.platform === 'win32' && path.basename(targetPath).includes(':')) {
    return 'Export destination is not a valid file name.';
  }
  const protectedPaths = (opts.protectedPaths || []).filter(Boolean);
  if (protectedPaths.some((item) => isSameFile(item, targetPath))) {
    return 'The original playlist cannot be overwritten. Choose a new filename.';
  }
  if ((opts.blockedPaths || []).some((item) => isSameFile(item, targetPath))) {
    return 'That file is the current save target. Choose a different filename for this version.';
  }
  if (opts.protectedDir && isInside(opts.protectedDir, targetPath)) {
    return 'Playlists cannot be exported into the M3U Studio data folder.';
  }
  const link = statOrNull(targetPath, fs.lstatSync);
  if (link && (link.isSymbolicLink() || !link.isFile())) {
    return 'The export destination is a link or not a regular file. Choose a new filename.';
  }
  if (link && link.nlink > 1n) {
    return 'The export destination is shared through a hard link. Choose a new filename.';
  }
  return null;
}

// Replaces the destination entry instead of writing through it.
function writeFileAtomic(targetPath, buffer) {
  const tempPath = path.join(path.dirname(targetPath), '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
  try {
    fs.writeFileSync(tempPath, buffer, { flag: 'wx' });
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch (_cleanupError) { /* ignore */ }
    throw error;
  }
}

module.exports = {
  isSameFile,
  checkExportTarget,
  writeFileAtomic,
};
