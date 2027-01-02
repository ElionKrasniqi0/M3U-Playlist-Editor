'use strict';

const crypto = require('crypto');
const http = require('http');
const os = require('os');

const DEFAULT_HOST = '127.0.0.1';
const LAN_HOST = '0.0.0.0';
const DEFAULT_PORT = 8789;
const TOKEN_PATTERN = /^[a-f0-9]{32}$/;
const MAX_FAILED_REQUESTS = 30;
const FAILED_WINDOW_MS = 60000;
const PLAYLIST_PATHS = {
  '/playlist.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '/playlist.m3u': 'audio/x-mpegurl; charset=utf-8',
};

function redactError(error) {
  const message = error && error.message ? String(error.message) : 'The local playlist server failed.';
  return message
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/(username|password|token|passwd|auth)=([^&\s]+)/gi, '$1=[redacted]');
}

function isPrivateIpv4(address) {
  if (!address || typeof address !== 'string') return false;
  if (address.startsWith('10.')) return true;
  if (address.startsWith('192.168.')) return true;
  const parts = address.split('.').map((part) => Number(part));
  return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

function isUsableLanIpv4(entry) {
  if (!entry || entry.internal) return false;
  const family = entry.family === 4 || entry.family === 'IPv4';
  if (!family) return false;
  const address = entry.address;
  if (!address || address.startsWith('127.') || address.startsWith('169.254.') || address === '0.0.0.0') {
    return false;
  }
  return isPrivateIpv4(address);
}

function scoreLanCandidate(name, entry) {
  let score = 0;
  const label = String(name || '').toLowerCase();
  if (label.includes('wi-fi') || label.includes('wifi') || label.includes('wlan') || label.includes('wireless')) score += 40;
  if (label.includes('ethernet') || label.includes('lan')) score += 30;
  if (label.includes('virtual') || label.includes('vbox') || label.includes('vmware') || label.includes('hyper-v') || label.includes('loopback')) score -= 50;
  if (entry.address.startsWith('192.168.')) score += 20;
  if (entry.address.startsWith('10.')) score += 10;
  return score;
}

function listLanCandidates() {
  const candidates = [];
  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach((name) => {
    (interfaces[name] || []).forEach((entry) => {
      if (!isUsableLanIpv4(entry)) return;
      candidates.push({
        name,
        address: entry.address,
        score: scoreLanCandidate(name, entry),
      });
    });
  });
  candidates.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
  return candidates;
}

function detectLanIpv4() {
  const candidates = listLanCandidates();
  return candidates.length ? candidates[0].address : '';
}

function generateAccessToken() {
  return crypto.randomBytes(16).toString('hex');
}

function isValidAccessToken(token) {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

function tokensEqual(a, b) {
  return isValidAccessToken(a) && isValidAccessToken(b)
    && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// Returns the origin to echo for an authorized request, or '' when it is not acceptable.
function allowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin || origin.length > 255) return '';
  // Packaged TV and desktop apps commonly send an opaque origin.
  if (origin === 'null' || origin === 'file://') return origin;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch (_error) {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  return parsed.origin === origin ? origin : '';
}

function corsHeaders(origin) {
  const allowed = allowedOrigin(origin);
  if (!allowed) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Origin, Accept, Content-Type, Range, X-Requested-With',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function normalizeAddress(address) {
  return String(address || '').replace(/^::ffff:/i, '');
}

function isAllowedClient(address, allowLan) {
  const ip = normalizeAddress(address);
  if (ip.startsWith('127.')) return true;
  return Boolean(allowLan) && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && isPrivateIpv4(ip);
}

function isAllowedHost(hostHeader, port, allowLan) {
  const match = /^([a-z0-9.]+)(?::(\d{1,5}))?$/i.exec(String(hostHeader || ''));
  if (!match) return false;
  if (Number(match[2] || 80) !== port) return false;
  const host = match[1].toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost') return true;
  return Boolean(allowLan) && listLanCandidates().some((candidate) => candidate.address === host);
}

function createLocalPlaylistServer(options) {
  const opts = options || {};
  const state = {
    server: null,
    running: false,
    host: DEFAULT_HOST,
    port: opts.port || DEFAULT_PORT,
    allowLan: false,
    playlistText: '',
    playlistReady: false,
    lanIp: '',
    accessToken: isValidAccessToken(opts.accessToken) ? opts.accessToken : generateAccessToken(),
  };
  const failures = new Map();

  function playlistPath() {
    return '/' + state.accessToken + '/playlist.m3u8';
  }

  function localhostUrl() {
    if (!state.running) return '';
    return 'http://127.0.0.1:' + state.port + playlistPath();
  }

  function lanUrl() {
    if (!state.running || !state.allowLan || !state.lanIp) return '';
    return 'http://' + state.lanIp + ':' + state.port + playlistPath();
  }

  function shareUrl() {
    return state.allowLan ? (lanUrl() || localhostUrl()) : localhostUrl();
  }

  function buildDiagnostics() {
    const notes = [];
    if (!state.running) {
      notes.push('Server is stopped. Start it explicitly before using a playlist URL.');
      return notes;
    }
    notes.push('Bound to ' + state.host + ':' + state.port + '.');
    notes.push('Anyone with this link can download the playlist.');
    if (!state.allowLan) {
      notes.push('Localhost mode is active. Other devices, including a TV, cannot download this playlist.');
      notes.push('Enable Allow LAN access and start the server again to bind 0.0.0.0.');
      return notes;
    }
    if (!state.lanIp) {
      notes.push('LAN mode is on, but no active private IPv4 address was detected.');
    } else {
      notes.push('Use the LAN URL shown here on the TV.');
    }
    notes.push('Windows Firewall can block inbound TV connections even when the server is running.');
    notes.push('Allow M3U Studio through Windows Firewall on Private networks for TCP port ' + state.port + '.');
    notes.push('M3U Studio does not change firewall settings, router settings, or port forwarding.');
    return notes;
  }

  function getStatus() {
    const lanUrls = [];
    if (state.running && state.allowLan) {
      listLanCandidates().forEach((candidate) => {
        lanUrls.push('http://' + candidate.address + ':' + state.port + playlistPath());
      });
    }
    return {
      running: state.running,
      host: state.host,
      port: state.port,
      allowLan: state.allowLan,
      playlistReady: state.playlistReady,
      localUrl: localhostUrl(),
      lanIp: state.allowLan ? state.lanIp : '',
      lanUrl: lanUrl(),
      shareUrl: shareUrl(),
      lanUrls,
      localhostOnly: state.host === DEFAULT_HOST,
      diagnostics: buildDiagnostics(),
    };
  }

  function setPlaylistText(text) {
    if (typeof text !== 'string' || !text.length) {
      state.playlistText = '';
      state.playlistReady = false;
      return getStatus();
    }
    state.playlistText = text;
    state.playlistReady = true;
    return getStatus();
  }

  function setAccessToken(token) {
    if (isValidAccessToken(token)) state.accessToken = token;
  }

  function resetAccessToken() {
    state.accessToken = generateAccessToken();
    failures.clear();
    return state.accessToken;
  }

  function tooManyFailures(ip) {
    const entry = failures.get(ip);
    if (!entry) return false;
    if (Date.now() - entry.since > FAILED_WINDOW_MS) {
      failures.delete(ip);
      return false;
    }
    return entry.count >= MAX_FAILED_REQUESTS;
  }

  function recordFailure(ip) {
    const entry = failures.get(ip);
    if (entry) {
      entry.count += 1;
      return;
    }
    if (failures.size > 1000) failures.clear();
    failures.set(ip, { since: Date.now(), count: 1 });
  }

  function send(res, status, headers, body) {
    res.writeHead(status, Object.assign({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }, headers));
    res.end(body);
  }

  function handleRequest(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const client = normalizeAddress(req.socket.remoteAddress);
    if (!isAllowedClient(client, state.allowLan) || !isAllowedHost(req.headers.host, state.port, state.allowLan)) {
      send(res, 403, { 'Cache-Control': 'no-store' }, 'Forbidden');
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      send(res, 405, { Allow: 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store' }, 'Method not allowed');
      return;
    }

    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch (_error) {
      send(res, 400, { 'Cache-Control': 'no-store' }, 'Bad request');
      return;
    }

    const match = /^\/([^/]+)(\/[^/]+)$/.exec(pathname);
    if (!match || !tokensEqual(match[1], state.accessToken)) {
      if (tooManyFailures(client)) {
        send(res, 429, { 'Cache-Control': 'no-store', 'Retry-After': '60' }, 'Too many requests');
        return;
      }
      if (pathname !== '/favicon.ico') recordFailure(client);
      send(res, 404, { 'Cache-Control': 'no-store' }, 'Not found');
      return;
    }
    const contentType = Object.prototype.hasOwnProperty.call(PLAYLIST_PATHS, match[2]) ? PLAYLIST_PATHS[match[2]] : '';
    if (!contentType) {
      send(res, 404, { 'Cache-Control': 'no-store' }, 'Not found');
      return;
    }

    const cors = corsHeaders(req.headers.origin);
    if (method === 'OPTIONS') {
      send(res, 204, Object.assign({}, cors, { 'Cache-Control': 'no-store' }), '');
      return;
    }

    if (!state.playlistReady) {
      send(res, 503, Object.assign({}, cors, { 'Cache-Control': 'no-store' }), 'Playlist is not ready');
      return;
    }

    const body = Buffer.from(state.playlistText, 'utf8');
    const headers = Object.assign({}, cors, {
      'Content-Type': contentType,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }
    send(res, 200, headers, body);
  }

  function listen(server, port, host) {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('error', onError);
        reject(error);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        resolve();
      });
    });
  }

  async function start(startOptions) {
    const request = startOptions || {};
    const allowLan = Boolean(request.allowLan);

    if (state.running && state.allowLan === allowLan) {
      return { ok: true, status: getStatus() };
    }
    if (state.running && state.allowLan !== allowLan) {
      await stop();
    }
    if (!state.playlistReady) {
      return {
        ok: false,
        error: 'Export the playlist or create a local link before starting the server.',
        status: getStatus(),
      };
    }

    const lanIp = allowLan ? detectLanIpv4() : '';
    if (allowLan && !lanIp) {
      return {
        ok: false,
        error: 'No active private LAN IPv4 address was found. Connect this computer to Wi-Fi or Ethernet, then enable LAN access again.',
        status: getStatus(),
      };
    }

    const host = allowLan ? LAN_HOST : DEFAULT_HOST;
    const preferredPort = Number.isInteger(request.port) ? request.port : (opts.port || DEFAULT_PORT);
    const portsToTry = preferredPort === 0 ? [0] : [preferredPort];
    if (preferredPort !== 0) {
      for (let extra = 1; extra <= 10; extra += 1) portsToTry.push(preferredPort + extra);
    }

    let lastError = null;
    for (let i = 0; i < portsToTry.length; i += 1) {
      const server = http.createServer(handleRequest);
      server.headersTimeout = 10000;
      server.requestTimeout = 15000;
      server.maxConnections = 64;
      try {
        await listen(server, portsToTry[i], host);
        const address = server.address();
        state.server = server;
        state.running = true;
        state.allowLan = allowLan;
        state.host = host;
        state.lanIp = lanIp;
        state.port = address && address.port ? address.port : portsToTry[i];
        return { ok: true, status: getStatus() };
      } catch (error) {
        lastError = error;
        try { server.close(); } catch (_closeError) { /* ignore */ }
        if (!error || error.code !== 'EADDRINUSE') break;
      }
    }

    return {
      ok: false,
      error: lastError && lastError.code === 'EADDRINUSE'
        ? 'The local playlist port is already in use.'
        : redactError(lastError),
      status: getStatus(),
    };
  }

  function stop() {
    return new Promise((resolve) => {
      if (!state.server) {
        state.running = false;
        state.allowLan = false;
        state.host = DEFAULT_HOST;
        state.lanIp = '';
        resolve({ ok: true, status: getStatus() });
        return;
      }
      const server = state.server;
      state.server = null;
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => {
        state.running = false;
        state.allowLan = false;
        state.host = DEFAULT_HOST;
        state.lanIp = '';
        resolve({ ok: true, status: getStatus() });
      });
    });
  }

  return {
    DEFAULT_HOST,
    DEFAULT_PORT,
    setPlaylistText,
    setAccessToken,
    resetAccessToken,
    start,
    stop,
    getStatus,
  };
}

module.exports = {
  createLocalPlaylistServer,
  detectLanIpv4,
  listLanCandidates,
  isPrivateIpv4,
  DEFAULT_HOST,
  DEFAULT_PORT,
  redactError,
  generateAccessToken,
  isValidAccessToken,
  allowedOrigin,
  isAllowedClient,
};
