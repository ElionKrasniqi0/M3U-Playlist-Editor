'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sessionCodec = require('../src/js/session');
const versionsApi = require('../src/js/versions');

const DEFAULT_MAX_VERSIONS = 20;
const MIN_VERSIONS = 1;
const MAX_VERSIONS_LIMIT = 100;
const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = 'The selected version was not found.';

function isValidVersionId(id) {
  return typeof id === 'string' && VERSION_ID.test(id);
}

function normalizeSource(source) {
  return {
    originalPath: source && typeof source.originalPath === 'string' && source.originalPath ? source.originalPath : null,
    providerUrl: source && typeof source.providerUrl === 'string' && source.providerUrl ? source.providerUrl : null,
  };
}

function clampMaxVersions(value) {
  const number = Number(value);
  if (!Number.isInteger(number)) return DEFAULT_MAX_VERSIONS;
  return Math.min(MAX_VERSIONS_LIMIT, Math.max(MIN_VERSIONS, number));
}

function hashFingerprint(text, source) {
  const hash = crypto.createHash('sha256').update(String(text || ''), 'utf16le');
  if (source) hash.update('\u0000' + JSON.stringify(normalizeSource(source)));
  return hash.digest('hex');
}

function publicMeta(version) {
  const meta = {
    id: version.id,
    number: version.number,
    createdAt: version.createdAt,
    playlistName: version.playlistName,
    channelCount: version.channelCount,
    categoryCount: version.categoryCount,
    description: version.description,
    sourceType: version.sourceType,
    reason: version.reason,
    contentHash: version.contentHash,
  };
  if (version.recovery) meta.recovery = true;
  if (version.safeName) meta.safeName = true;
  return meta;
}

// The source key stays in the encrypted index and is never returned to callers.
function indexMeta(version, recoveryKey) {
  const meta = publicMeta(version);
  if (recoveryKey) {
    meta.recovery = true;
    meta.recoveryKey = recoveryKey;
  }
  return meta;
}

function createVersionStore(options) {
  const dir = options.dir;
  const cryptoApi = options.crypto;
  const indexPath = path.join(dir, 'index.enc');
  let maxVersions = clampMaxVersions(options.maxVersions);

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function versionPath(id) {
    if (!isValidVersionId(id)) throw new Error(NOT_FOUND);
    return path.join(dir, 'v-' + id + '.enc');
  }

  function writeEncrypted(filePath, payload) {
    const envelope = cryptoApi.encrypt(JSON.stringify(payload));
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(envelope));
    fs.renameSync(tempPath, filePath);
  }

  function readEncrypted(filePath) {
    const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return JSON.parse(cryptoApi.decrypt(envelope));
  }

  function emptyIndex() {
    return { nextNumber: 1, versions: [] };
  }

  function readIndex() {
    if (!fs.existsSync(indexPath)) return emptyIndex();
    const parsed = readEncrypted(indexPath);
    if (!parsed || !Array.isArray(parsed.versions)) return emptyIndex();
    return {
      nextNumber: Number(parsed.nextNumber) || (parsed.versions.length + 1),
      versions: parsed.versions,
    };
  }

  function writeIndex(index) {
    ensureDir();
    writeEncrypted(indexPath, index);
  }

  function loadVersion(id) {
    if (!isValidVersionId(id)) return null;
    const filePath = versionPath(id);
    if (!fs.existsSync(filePath)) return null;
    const payload = readEncrypted(filePath);
    const validation = sessionCodec.validateSessionSnapshot(payload.snapshot);
    if (!validation.ok) {
      throw new Error(validation.issues[0] || 'Stored version failed integrity checks.');
    }
    if (payload.id !== id || payload.channelCount !== payload.snapshot.workingPlaylist.channels.length) {
      throw new Error('Stored version metadata does not match playlist content.');
    }
    return payload;
  }

  function list() {
    const index = readIndex();
    return index.versions
      .slice()
      .sort((a, b) => a.number - b.number)
      .map(publicMeta);
  }

  function latest() {
    const versions = list();
    return versions.length ? versions[versions.length - 1] : null;
  }

  function setMaxVersions(value) {
    maxVersions = clampMaxVersions(value);
    prune();
    return maxVersions;
  }

  function prune(protectedId) {
    const index = readIndex();
    if (index.versions.length <= maxVersions) return { ok: true, removed: [] };
    const ordered = index.versions.slice().sort((a, b) => a.number - b.number);
    const latestId = ordered[ordered.length - 1].id;
    const removed = [];
    let i = 0;
    while (ordered.length > maxVersions && i < ordered.length) {
      const candidate = ordered[i];
      if (candidate.id === latestId) break;
      if (candidate.id === protectedId || candidate.recovery) {
        i += 1;
        continue;
      }
      ordered.splice(i, 1);
      removed.push(candidate.id);
    }
    index.versions = ordered;
    writeIndex(index);
    removed.forEach((id) => fs.rmSync(versionPath(id), { force: true }));
    return { ok: true, removed };
  }

  function create(request) {
    const snapshot = request && request.snapshot;
    const validation = sessionCodec.validateSessionSnapshot(snapshot);
    if (!validation.ok) {
      return { ok: false, error: validation.issues[0] || 'Version snapshot failed validation.' };
    }
    ensureDir();
    const fingerprint = versionsApi.fingerprintSnapshot(snapshot);
    const source = request.source ? normalizeSource(request.source) : undefined;
    const contentHash = hashFingerprint(fingerprint, source);
    const currentLatest = latest();
    if (currentLatest && currentLatest.contentHash === contentHash && !request.force) {
      return { ok: true, duplicate: true, version: currentLatest };
    }

    const index = readIndex();
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const working = snapshot.workingPlaylist;
    const payload = {
      id,
      number: index.nextNumber,
      createdAt,
      playlistName: snapshot.fileName || 'playlist.m3u',
      channelCount: working.channels.length,
      categoryCount: (working.categories || []).length,
      description: versionsApi.sanitizeNote(request.description || request.reason || 'Playlist snapshot'),
      sourceType: snapshot.sourceType === 'url' ? 'url' : 'file',
      reason: versionsApi.sanitizeNote(request.reason || 'snapshot'),
      contentHash,
      safeName: request.safeName === true ? true : undefined,
      source,
      snapshot,
    };
    writeEncrypted(versionPath(id), payload);
    index.versions.push(publicMeta(payload));
    index.nextNumber += 1;
    writeIndex(index);
    if (!request.deferPrune) prune(request.protectedId);
    return { ok: true, duplicate: false, version: publicMeta(payload) };
  }

  function get(id) {
    try {
      const payload = loadVersion(id);
      if (!payload) return { ok: false, error: NOT_FOUND };
      return { ok: true, version: payload };
    } catch (error) {
      return { ok: false, error: 'The selected version could not be loaded or failed integrity checks.' };
    }
  }

  function rename(id, description) {
    try {
      const payload = loadVersion(id);
      if (!payload) return { ok: false, error: 'The selected version was not found.' };
      payload.description = versionsApi.sanitizeNote(description);
      writeEncrypted(versionPath(id), payload);
      const index = readIndex();
      index.versions = index.versions.map((item) => (item.id === id
        ? indexMeta(payload, item.recoveryKey)
        : item));
      writeIndex(index);
      return { ok: true, version: publicMeta(payload) };
    } catch (error) {
      return { ok: false, error: 'The version could not be renamed.' };
    }
  }

  function remove(id) {
    if (!isValidVersionId(id)) return { ok: false, error: NOT_FOUND };
    const index = readIndex();
    const currentLatest = latest();
    if (currentLatest && currentLatest.id === id) {
      return { ok: false, error: 'The latest version cannot be deleted.' };
    }
    const nextVersions = index.versions.filter((item) => item.id !== id);
    if (nextVersions.length === index.versions.length) {
      return { ok: false, error: 'The selected version was not found.' };
    }
    const filePath = versionPath(id);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    index.versions = nextVersions;
    writeIndex(index);
    return { ok: true };
  }

  function compare(leftId, rightId) {
    const left = get(leftId);
    const right = get(rightId);
    if (!left.ok) return left;
    if (!right.ok) return right;
    const comparison = versionsApi.compareSnapshots(left.version.snapshot, right.version.snapshot);
    return {
      ok: true,
      left: publicMeta(left.version),
      right: publicMeta(right.version),
      comparison,
      summary: versionsApi.summarizeComparison(comparison),
    };
  }

  function discard(id) {
    const index = readIndex();
    index.versions = index.versions.filter((item) => item.id !== id);
    writeIndex(index);
    fs.rmSync(versionPath(id), { force: true });
  }

  // True only when the stored version holds exactly this content from the same source.
  function holdsContent(id, snapshot, source) {
    const stored = get(id);
    if (!stored.ok) return false;
    const expected = source ? JSON.stringify(normalizeSource(source)) : '';
    const actual = stored.version.source ? JSON.stringify(normalizeSource(stored.version.source)) : '';
    return expected === actual
      && versionsApi.fingerprintSnapshot(stored.version.snapshot) === versionsApi.fingerprintSnapshot(snapshot);
  }

  // Stores or reuses a backup and reads it back. Existing versions are not pruned.
  function storeVerified(request) {
    const failed = { ok: false, error: 'The backup could not be saved to Version History.' };
    let created = null;
    try {
      created = create(Object.assign({}, request, { deferPrune: true }));
      if (!created.ok) return created;
      if (holdsContent(created.version.id, request.snapshot, request.source)) return created;
    } catch (_error) {
      // Reported below.
    }
    if (created && created.ok && !created.duplicate) {
      try { discard(created.version.id); } catch (_error) { /* The caller still stops. */ }
    }
    return failed;
  }

  // Exempts the newest recovery backup of each source from retention pruning.
  function protectRecovery(id, source) {
    const key = hashFingerprint('recovery', source || {});
    const index = readIndex();
    index.versions = index.versions.map((item) => {
      const next = Object.assign({}, item);
      if (item.recoveryKey === key) {
        delete next.recovery;
        delete next.recoveryKey;
      }
      return item.id === id ? indexMeta(next, key) : next;
    });
    writeIndex(index);
  }

  // Backs up the current state, then hands the target to commit. Any failure leaves the
  // caller untouched and removes the backup created by this attempt.
  function restore(id, current, commit) {
    const target = get(id);
    if (!target.ok) return target;
    let backup = null;
    if (current) {
      backup = storeVerified({
        snapshot: current.snapshot,
        safeName: current.safeName,
        source: current.source,
        reason: 'Backup before restore',
        description: 'Backup before restore',
      });
      if (!backup.ok) {
        return { ok: false, error: 'The current playlist could not be backed up, so nothing was restored.' };
      }
    }
    const source = target.version.source ? normalizeSource(target.version.source) : normalizeSource(null);
    try {
      const committed = commit(target.version.snapshot, source);
      if (!committed || !committed.ok) throw new Error('commit failed');
    } catch (_error) {
      if (backup && !backup.duplicate) {
        try { discard(backup.version.id); } catch (_cleanupError) { /* Keep the extra backup. */ }
      }
      return { ok: false, error: 'The version could not be restored. The previous working playlist was kept.' };
    }
    try { prune(id); } catch (_error) { /* Retention is retried on the next snapshot. */ }
    return {
      ok: true,
      version: publicMeta(target.version),
      snapshot: target.version.snapshot,
      source,
      sourceKnown: Boolean(target.version.source),
    };
  }

  function createBackup(request) {
    const created = storeVerified(request);
    if (!created.ok) return created;
    try {
      protectRecovery(created.version.id, request.source);
    } catch (_error) {
      if (!created.duplicate) {
        try { discard(created.version.id); } catch (_cleanupError) { /* The caller still stops. */ }
      }
      return { ok: false, error: 'The backup could not be saved to Version History.' };
    }
    return Object.assign({}, created, { version: Object.assign({}, created.version, { recovery: true }) });
  }

  // Confirms that a recovery backup still exists with exactly this content.
  function verifyBackup(id, request) {
    try {
      if (sessionCodec.validateSessionSnapshot(request.snapshot).ok && holdsContent(id, request.snapshot, request.source)) {
        protectRecovery(id, request.source);
        return { ok: true };
      }
    } catch (_error) {
      // Reported below.
    }
    return { ok: false, error: 'The backup for this playlist is missing or no longer matches.' };
  }

  function clear() {
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).forEach((name) => {
      if (/\.enc(\.tmp)?$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    });
  }

  return {
    clear,
    createBackup,
    verifyBackup,
    restore,
    list,
    latest,
    create,
    get,
    rename,
    remove,
    compare,
    prune,
    setMaxVersions,
    clampMaxVersions,
  };
}

module.exports = {
  createVersionStore,
  isValidVersionId,
  clampMaxVersions,
  DEFAULT_MAX_VERSIONS,
};
