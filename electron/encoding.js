'use strict';

function decodePlaylistBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Invalid playlist buffer.');
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: buffer.slice(3).toString('utf8'), encoding: 'utf8', hasBom: true };
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return { text: buffer.slice(2).toString('utf16le'), encoding: 'utf16le', hasBom: true };
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return { text: swapped.toString('utf16le'), encoding: 'utf16be', hasBom: true };
  }

  const utf8 = buffer.toString('utf8');
  if (!utf8.includes('\uFFFD')) {
    return { text: utf8, encoding: 'utf8', hasBom: false };
  }
  return {
    text: new TextDecoder('windows-1252').decode(buffer),
    encoding: 'windows-1252',
    hasBom: false,
  };
}

function encodePlaylistText(text, encoding, hasBom) {
  if (encoding === 'utf16le') {
    const body = Buffer.from(text, 'utf16le');
    return hasBom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
  }
  if (encoding === 'utf16be') {
    const le = Buffer.from(text, 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i + 1 < le.length; i += 2) {
      be[i] = le[i + 1];
      be[i + 1] = le[i];
    }
    return hasBom ? Buffer.concat([Buffer.from([0xfe, 0xff]), be]) : be;
  }
  if (encoding === 'windows-1252') {
    const bytes = [];
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      bytes.push(code <= 255 ? code : 0x3f);
    }
    return Buffer.from(bytes);
  }
  const body = Buffer.from(text, 'utf8');
  return hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}

module.exports = {
  decodePlaylistBuffer,
  encodePlaylistText,
};
