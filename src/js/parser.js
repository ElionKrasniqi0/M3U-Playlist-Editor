(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.parser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const UNCATEGORIZED_KEY = '__uncategorized__';
  const UNCATEGORIZED_LABEL = 'Uncategorized';

  function detectNewline(text) {
    let crlf = 0;
    let lf = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) {
        if (i > 0 && text.charCodeAt(i - 1) === 13) crlf += 1;
        else lf += 1;
      }
    }
    if (crlf === 0 && lf === 0) return '\n';
    return crlf >= lf ? '\r\n' : '\n';
  }

  function splitLines(text) {
    if (text.length === 0) {
      return { lines: [], endsWithNewline: false };
    }
    const endsWithNewline = /\r?\n$/.test(text);
    const lines = text.split(/\r?\n/);
    if (endsWithNewline) lines.pop();
    return { lines, endsWithNewline };
  }

  function isBlank(line) {
    return line.trim() === '';
  }

  function isCommentOrDirective(line) {
    return line.startsWith('#');
  }

  function isExtinf(line) {
    return /^#EXTINF:/i.test(line);
  }

  function isExtgrp(line) {
    return /^#EXTGRP:/i.test(line);
  }

  function isUrlLine(line) {
    return !isBlank(line) && !isCommentOrDirective(line);
  }

  function looksLikeHlsMediaPlaylist(text) {
    const hasHls = /#EXT-X-(TARGETDURATION|MEDIA-SEQUENCE|ENDLIST|STREAM-INF|PLAYLIST-TYPE)/i.test(text);
    const hasGroupTitle = /group-title\s*=/i.test(text);
    return hasHls && !hasGroupTitle;
  }

  function findUnquotedComma(value) {
    let quote = null;
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ',') {
        return i;
      }
    }
    return -1;
  }

  function parseAttributes(attrText) {
    const attributes = {};
    if (!attrText) return attributes;
    const pattern = /([A-Za-z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
    let match = pattern.exec(attrText);
    while (match) {
      const key = match[1];
      const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
      attributes[key] = value;
      match = pattern.exec(attrText);
    }
    return attributes;
  }

  function getAttribute(attributes, names) {
    const keys = Object.keys(attributes);
    for (let i = 0; i < names.length; i += 1) {
      const wanted = names[i].toLowerCase();
      for (let k = 0; k < keys.length; k += 1) {
        if (keys[k].toLowerCase() === wanted) return attributes[keys[k]];
      }
    }
    return '';
  }

  function parseExtinfLine(line) {
    const body = line.replace(/^#EXTINF:/i, '');
    const comma = findUnquotedComma(body);
    const meta = comma === -1 ? body : body.slice(0, comma);
    const name = comma === -1 ? '' : body.slice(comma + 1);
    const durationMatch = meta.match(/^(\S*)([\s\S]*)$/);
    const duration = durationMatch ? durationMatch[1] : '';
    const attrText = durationMatch ? durationMatch[2].trim() : '';
    const attributes = parseAttributes(attrText);
    return {
      duration,
      attrText,
      attributes,
      name,
      raw: line,
    };
  }

  function extractExtgrp(lines) {
    for (let i = 0; i < lines.length; i += 1) {
      if (isExtgrp(lines[i])) {
        return lines[i].replace(/^#EXTGRP:/i, '');
      }
    }
    return '';
  }

  function categoryKeyFromGroupTitle(groupTitle, hasGroupTitle) {
    if (!hasGroupTitle) return UNCATEGORIZED_KEY;
    return groupTitle;
  }

  function displayCategoryName(categoryKey) {
    if (categoryKey === UNCATEGORIZED_KEY) return UNCATEGORIZED_LABEL;
    if (categoryKey === '') return '(Empty group-title)';
    return categoryKey;
  }

  function createChannel(id, rawLines, extinf, urlLine, warnings, lineNumber) {
    const attributes = extinf ? extinf.attributes : {};
    const extgrp = extractExtgrp(rawLines);
    const groupFromExtinf = extinf ? getAttribute(attributes, ['group-title']) : '';
    const hasExtinfGroup = Boolean(extinf && Object.keys(attributes).some((key) => key.toLowerCase() === 'group-title'));
    const hasGroupTitle = hasExtinfGroup || extgrp !== '';
    const groupTitle = hasExtinfGroup ? groupFromExtinf : extgrp;
    const name = extinf && extinf.name !== '' ? extinf.name : 'Unnamed channel';

    if (!urlLine) {
      warnings.push({
        line: lineNumber,
        code: 'MISSING_URL',
        message: 'A channel entry is missing a stream URL line.',
      });
    }
    if (!extinf) {
      warnings.push({
        line: lineNumber,
        code: 'MISSING_EXTINF',
        message: 'A stream entry has no #EXTINF metadata line.',
      });
    }

    return {
      id,
      rawLines: rawLines.slice(),
      extinfLine: extinf ? extinf.raw : '',
      url: urlLine || '',
      name,
      tvgId: getAttribute(attributes, ['tvg-id']),
      tvgName: getAttribute(attributes, ['tvg-name']),
      tvgLogo: getAttribute(attributes, ['tvg-logo']),
      groupTitle: hasGroupTitle ? groupTitle : '',
      hasGroupTitle,
      categoryKey: categoryKeyFromGroupTitle(groupTitle, hasGroupTitle),
      attributes,
      duration: extinf ? extinf.duration : '',
    };
  }

  function parsePlaylist(text, options) {
    const opts = options || {};
    const source = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
    const warnings = [];
    const errors = [];

    if (!source.trim()) {
      errors.push({
        line: 1,
        code: 'EMPTY_FILE',
        message: 'The selected file is empty.',
      });
      return emptyResult(errors, warnings);
    }

    if (looksLikeHlsMediaPlaylist(source)) {
      errors.push({
        line: 1,
        code: 'HLS_MEDIA_PLAYLIST',
        message: 'This file looks like an HLS media playlist, not an IPTV channel list.',
      });
      return emptyResult(errors, warnings);
    }

    const newline = detectNewline(source);
    const split = splitLines(source);
    const lines = split.lines;
    const channels = [];
    const preamble = [];
    const epilogue = [];
    let index = 0;
    let nextId = 1;

    while (index < lines.length && !isExtinf(lines[index]) && !isUrlLine(lines[index])) {
      preamble.push(lines[index]);
      index += 1;
    }

    if (preamble.length === 0 || !/^#EXTM3U/i.test(preamble[0] || '')) {
      warnings.push({
        line: 1,
        code: 'MISSING_HEADER',
        message: 'The playlist does not start with #EXTM3U. The original header lines were preserved.',
      });
    }

    while (index < lines.length) {
      const leading = [];
      while (index < lines.length && !isExtinf(lines[index]) && !isUrlLine(lines[index])) {
        leading.push(lines[index]);
        index += 1;
      }
      if (index >= lines.length) {
        if (channels.length === 0) preamble.push.apply(preamble, leading);
        else epilogue.push.apply(epilogue, leading);
        break;
      }

      const entryStartLine = index + 1;
      const rawLines = leading.slice();
      let extinf = null;

      if (isExtinf(lines[index])) {
        extinf = parseExtinfLine(lines[index]);
        rawLines.push(lines[index]);
        index += 1;

        while (index < lines.length && !isUrlLine(lines[index]) && !isExtinf(lines[index])) {
          rawLines.push(lines[index]);
          index += 1;
        }
      }

      let urlLine = '';
      if (index < lines.length && isUrlLine(lines[index])) {
        urlLine = lines[index];
        rawLines.push(lines[index]);
        index += 1;
      } else if (extinf) {
        warnings.push({
          line: entryStartLine,
          code: 'INCOMPLETE_ENTRY',
          message: 'An #EXTINF entry was not followed by a stream URL. The original lines were kept.',
        });
      }

      if (rawLines.length === 0) {
        index += 1;
        continue;
      }

      const channel = createChannel(nextId, rawLines, extinf, urlLine, warnings, entryStartLine);
      channels.push(channel);
      nextId += 1;

      if (opts.onProgress && nextId % 1000 === 0) {
        opts.onProgress({ parsed: channels.length, totalLines: lines.length });
      }
    }

    const categories = [];
    const categoryMap = Object.create(null);
    const categoryOrders = Object.create(null);
    const slots = [];
    const channelsById = Object.create(null);

    for (let i = 0; i < channels.length; i += 1) {
      const channel = channels[i];
      channelsById[channel.id] = channel;
      slots.push({ categoryKey: channel.categoryKey, originalChannelId: channel.id });
      if (!categoryMap[channel.categoryKey]) {
        const category = {
          key: channel.categoryKey,
          name: displayCategoryName(channel.categoryKey),
          originalGroupTitle: channel.hasGroupTitle ? channel.groupTitle : null,
          channelIds: [],
        };
        categoryMap[channel.categoryKey] = category;
        categories.push(category);
        categoryOrders[channel.categoryKey] = category.channelIds;
      }
      categoryMap[channel.categoryKey].channelIds.push(channel.id);
    }

    return {
      ok: errors.length === 0,
      newline,
      endsWithNewline: split.endsWithNewline,
      preamble,
      epilogue,
      channels,
      channelsById,
      categories,
      categoryOrders,
      slots,
      warnings,
      errors,
      stats: {
        channelCount: channels.length,
        categoryCount: categories.length,
        warningCount: warnings.length,
        malformedCount: warnings.filter((item) => item.code === 'MISSING_URL' || item.code === 'INCOMPLETE_ENTRY' || item.code === 'MISSING_EXTINF').length,
      },
    };
  }

  function emptyResult(errors, warnings) {
    return {
      ok: false,
      newline: '\n',
      endsWithNewline: true,
      preamble: [],
      epilogue: [],
      channels: [],
      channelsById: Object.create(null),
      categories: [],
      categoryOrders: Object.create(null),
      slots: [],
      warnings,
      errors,
      stats: {
        channelCount: 0,
        categoryCount: 0,
        warningCount: warnings.length,
        malformedCount: 0,
      },
    };
  }

  function cloneCategoryOrders(categoryOrders) {
    const clone = Object.create(null);
    const keys = Object.keys(categoryOrders);
    for (let i = 0; i < keys.length; i += 1) {
      clone[keys[i]] = categoryOrders[keys[i]].slice();
    }
    return clone;
  }

  return {
    UNCATEGORIZED_KEY,
    UNCATEGORIZED_LABEL,
    parsePlaylist,
    parseExtinfLine,
    parseAttributes,
    detectNewline,
    displayCategoryName,
    cloneCategoryOrders,
    looksLikeHlsMediaPlaylist,
  };
});
