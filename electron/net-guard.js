'use strict';

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const zlib = require('zlib');

const blocked = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
].forEach(([address, prefix]) => blocked.addSubnet(address, prefix, 'ipv4'));
[
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
].forEach(([address, prefix]) => blocked.addSubnet(address, prefix, 'ipv6'));
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

function bareHost(hostname) {
  return String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
}

function isBlockedHost(hostname) {
  const host = bareHost(hostname);
  if (!host) return true;
  if (net.isIP(host)) return !isPublicAddress(host);
  if (!host.includes('.')) return true;
  return /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/.test(host);
}

function blockedError() {
  const error = new Error('blocked');
  error.code = 'EBLOCKEDADDRESS';
  return error;
}

// Checks every resolved address at connection time, which also defeats DNS rebinding.
function createGuardedLookup(lookup) {
  const resolve = lookup || dns.lookup;
  return (hostname, options, callback) => {
    resolve(hostname, { all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!addresses || !addresses.length || addresses.some((entry) => !isPublicAddress(entry.address))) {
        return callback(blockedError());
      }
      if (options && options.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

function requestOnce(url, options) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const headers = Object.assign({ 'Accept-Encoding': 'gzip, deflate, br' }, options.headers);
    if (url.username || url.password) {
      const credentials = decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password);
      headers.Authorization = 'Basic ' + Buffer.from(credentials).toString('base64');
    }
    const req = transport.request({
      protocol: url.protocol,
      hostname: bareHost(url.hostname),
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: 'GET',
      headers,
      agent: false,
      signal: options.signal,
      lookup: options.allowPrivateNetwork ? undefined : createGuardedLookup(options.lookup),
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function decodedStream(response) {
  const encoding = String(response.headers['content-encoding'] || '').trim().toLowerCase();
  let decoder = null;
  if (encoding === 'gzip' || encoding === 'x-gzip') decoder = zlib.createGunzip();
  else if (encoding === 'deflate') decoder = zlib.createInflate();
  else if (encoding === 'br') decoder = zlib.createBrotliDecompress();
  if (!decoder) return response;
  response.on('error', (error) => decoder.destroy(error));
  response.on('close', () => {
    if (!response.complete) decoder.destroy(new Error('closed'));
  });
  return response.pipe(decoder);
}

module.exports = {
  isPublicAddress,
  isBlockedHost,
  createGuardedLookup,
  requestOnce,
  decodedStream,
};
