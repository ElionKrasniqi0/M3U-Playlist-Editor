'use strict';

const net = require('net');
const { decodePlaylistBuffer } = require('./encoding');
const { isBlockedHost, requestOnce, decodedStream } = require('./net-guard');
const parser = require('../src/js/parser');
const refresh = require('../src/js/refresh');

const MAX_PLAYLIST_BYTES = 250 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_REDIRECTS = 5;

// Providers often embed credentials in the path, so only the origin is kept.
function redactUrl(value) {
  try {
    return new URL(String(value || '')).origin;
  } catch (_error) {
    return '[invalid-url]';
  }
}

function looksLikeSecret(label) {
  return label.length > 24 || /^[a-f0-9-]{12,}$/i.test(label)
    || (label.length >= 10 && /\d/.test(label) && /[a-z]/i.test(label));
}

// Built from the host name only. Paths, credentials, and query strings are never used.
function displayNameFromUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    const ext = /\.m3u8$/i.test(parsed.pathname) ? '.m3u8' : '.m3u';
    const host = parsed.hostname.toLowerCase();
    const safe = /^[a-z0-9.-]+$/.test(host) && host.length <= 100
      && (net.isIP(host) === 4 || !host.split('.').some(looksLikeSecret));
    return (safe ? host : 'remote-playlist') + ext;
  } catch (_error) {
    return 'remote-playlist.m3u';
  }
}

function validatePlaylistUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, error: 'Enter an HTTP or HTTPS playlist URL.' };
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch (_error) {
    return { ok: false, error: 'The playlist URL is invalid.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTP and HTTPS playlist URLs are supported.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'The playlist URL is missing a host name.' };
  }
  return { ok: true, url: parsed };
}

function looksLikePlaylist(text) {
  const source = String(text || '');
  return /#EXTM3U/i.test(source) || /#EXTINF:/i.test(source);
}

function safeError(message) {
  return String(message || 'The playlist could not be downloaded.')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, (url) => {
      const origin = redactUrl(url);
      return origin === 'null' ? '[redacted-url]' : origin;
    })
    .replace(/(username|user|password|pass|token|passwd|pwd|auth|key|secret|sig|signature)=([^&\s]+)/gi, '$1=[redacted]');
}

class DownloadError extends Error {}

const BLOCKED_MESSAGE = 'Playlist URLs on private or local networks are not allowed.';

async function readLimitedBody(response, maxBytes) {
  const tooLarge = 'The remote playlist is too large to import safely.';
  const lengthHeader = response.headers['content-length'];
  if (lengthHeader && Number(lengthHeader) > maxBytes) {
    response.destroy();
    throw new DownloadError(tooLarge);
  }
  const stream = decodedStream(response);
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) {
      response.destroy();
      throw new DownloadError(tooLarge);
    }
    chunks.push(chunk);
  }
  if (!response.complete) throw new DownloadError('The playlist download ended before it was complete.');
  return Buffer.concat(chunks, total);
}

function checkRedirect(current, location, allowPrivateNetwork) {
  if (!location) return { ok: false, error: 'The playlist URL redirected without a destination.' };
  let next;
  try {
    next = new URL(location, current);
  } catch (_error) {
    return { ok: false, error: 'The playlist URL redirected to an invalid address.' };
  }
  const validated = validatePlaylistUrl(next.toString());
  if (!validated.ok) return { ok: false, error: 'The playlist URL redirected to an unsupported address.' };
  if (current.protocol === 'https:' && validated.url.protocol !== 'https:') {
    return { ok: false, error: 'The playlist URL tried to redirect from HTTPS to insecure HTTP.' };
  }
  if (!allowPrivateNetwork && isBlockedHost(validated.url.hostname)) {
    return { ok: false, error: 'The playlist URL redirected to a private or local network address.' };
  }
  return validated;
}

async function fetchPlaylist(startUrl, opts, signal) {
  const maxBytes = opts.maxBytes || MAX_PLAYLIST_BYTES;
  const allowPrivateNetwork = opts.allowPrivateNetwork === true;
  let current = startUrl;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const response = await requestOnce(current, {
      signal,
      allowPrivateNetwork,
      lookup: opts.lookup,
      headers: {
        Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*',
        'User-Agent': 'M3U-Studio/1.0',
      },
    });
    const status = response.statusCode;
    if (status >= 300 && status < 400) {
      response.destroy();
      const next = checkRedirect(current, response.headers.location, allowPrivateNetwork);
      if (!next.ok) return next;
      current = next.url;
      continue;
    }
    if (status < 200 || status >= 300) {
      response.destroy();
      return { ok: false, error: 'The playlist server returned HTTP ' + status + '.' };
    }

    const buffer = await readLimitedBody(response, maxBytes);
    if (!buffer.length) {
      return { ok: false, error: 'The playlist URL returned an empty response.' };
    }

    const decoded = decodePlaylistBuffer(buffer);
    if (!looksLikePlaylist(decoded.text)) {
      return { ok: false, error: 'The URL did not return an M3U or M3U8 playlist.' };
    }
    const checked = refresh.validateRemotePlaylist(parser.parsePlaylist(decoded.text));
    if (!checked.ok) return { ok: false, error: checked.error };

    return {
      ok: true,
      canceled: false,
      fileName: displayNameFromUrl(current.toString()),
      byteLength: buffer.length,
      text: decoded.text,
      encoding: decoded.encoding,
      hasBom: decoded.hasBom,
      source: 'url',
      displayHost: current.hostname,
    };
  }
  return { ok: false, error: 'The playlist URL redirected too many times.' };
}

// One deadline covers every redirect, the connection, and the full response body.
async function downloadPlaylistFromUrl(rawUrl, options) {
  const opts = options || {};
  const validated = validatePlaylistUrl(rawUrl);
  if (!validated.ok) return validated;
  if (opts.allowPrivateNetwork !== true && isBlockedHost(validated.url.hostname)) {
    return { ok: false, error: BLOCKED_MESSAGE };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs || DOWNLOAD_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onAbort);
  }
  const interrupted = { ok: false, error: 'The playlist refresh was interrupted.' };

  try {
    if (controller.signal.aborted) return interrupted;
    const result = await fetchPlaylist(validated.url, opts, controller.signal);
    if (opts.signal && opts.signal.aborted) return interrupted;
    return result;
  } catch (error) {
    if (opts.signal && opts.signal.aborted) return interrupted;
    if (timedOut) return { ok: false, error: 'The playlist download timed out.' };
    if (error instanceof DownloadError) return { ok: false, error: error.message };
    if (error && error.code === 'EBLOCKEDADDRESS') return { ok: false, error: BLOCKED_MESSAGE };
    return { ok: false, error: 'The playlist URL could not be reached.' };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}

async function importPlaylistFromUrl(rawUrl, options) {
  try {
    return await downloadPlaylistFromUrl(rawUrl, options);
  } catch (error) {
    return { ok: false, error: safeError(error && error.message) };
  }
}

module.exports = {
  importPlaylistFromUrl,
  downloadPlaylistFromUrl,
  validatePlaylistUrl,
  redactUrl,
  safeError,
  displayNameFromUrl,
  looksLikePlaylist,
  checkRedirect,
  MAX_PLAYLIST_BYTES,
  DOWNLOAD_TIMEOUT_MS,
};
