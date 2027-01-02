(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.M3UStudio = root.M3UStudio || {};
    root.M3UStudio.validation = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function getParser() {
    if (typeof module === 'object' && module.exports) return require('./parser');
    return root.M3UStudio.parser;
  }

  function getExporter() {
    if (typeof module === 'object' && module.exports) return require('./exporter');
    return root.M3UStudio.exporter;
  }

  function fingerprint(channel) {
    return channel.rawLines.join('\n');
  }

  function countByFingerprint(channels) {
    const counts = Object.create(null);
    for (let i = 0; i < channels.length; i += 1) {
      const key = fingerprint(channels[i]);
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }

  function sameCounts(a, b) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (let i = 0; i < keys.length; i += 1) {
      if (a[keys[i]] !== b[keys[i]]) return false;
    }
    return true;
  }

  function validatePlaylistIntegrity(originalPlaylist, workingPlaylist) {
    const issues = [];

    if (originalPlaylist.channels.length !== workingPlaylist.channels.length) {
      issues.push('Channel count changed.');
    }
    if (originalPlaylist.categories.length !== workingPlaylist.categories.length) {
      issues.push('Category count changed.');
    }

    const originalIds = originalPlaylist.channels.map((channel) => channel.id).sort((a, b) => a - b);
    const workingIds = workingPlaylist.channels.map((channel) => channel.id).sort((a, b) => a - b);
    if (originalIds.join(',') !== workingIds.join(',')) {
      issues.push('Channel identities changed.');
    }

    for (let i = 0; i < originalPlaylist.channels.length; i += 1) {
      const original = originalPlaylist.channels[i];
      const working = workingPlaylist.channelsById[original.id];
      if (!working) {
        issues.push('A channel is missing from the working playlist.');
        break;
      }
      if (working.url !== original.url) {
        issues.push('A stream URL was modified.');
        break;
      }
      if (working.extinfLine !== original.extinfLine) {
        issues.push('Original EXTINF metadata was modified.');
        break;
      }
      if (fingerprint(working) !== fingerprint(original)) {
        issues.push('Original channel metadata lines were modified.');
        break;
      }
      if (working.categoryKey !== original.categoryKey) {
        issues.push('A channel category assignment changed.');
        break;
      }
      if (working.groupTitle !== original.groupTitle) {
        issues.push('A group-title value changed.');
        break;
      }
    }

    const originalCategoryKeys = originalPlaylist.categories.map((category) => category.key).join('\u0001');
    const workingCategoryKeys = workingPlaylist.categories.map((category) => category.key).join('\u0001');
    if (originalCategoryKeys !== workingCategoryKeys) {
      issues.push('Category names or category order changed.');
    }

    return {
      ok: issues.length === 0,
      issues,
    };
  }

  function validateExport(originalPlaylist, workingPlaylist) {
    const parser = getParser();
    const exporter = getExporter();
    const issues = [];
    const integrity = validatePlaylistIntegrity(originalPlaylist, workingPlaylist);
    if (!integrity.ok) issues.push.apply(issues, integrity.issues);

    let exported;
    try {
      exported = exporter.exportPlaylist(workingPlaylist);
    } catch (error) {
      return {
        ok: false,
        issues: ['The playlist could not be assembled for export.'],
        report: null,
      };
    }

    if (exported.channelCount !== workingPlaylist.channels.length) {
      issues.push('Exported channel count does not match the imported playlist.');
    }

    const seen = Object.create(null);
    for (let i = 0; i < exported.channelIds.length; i += 1) {
      const id = exported.channelIds[i];
      if (seen[id]) issues.push('A channel would be duplicated during export.');
      seen[id] = true;
      const channel = workingPlaylist.channelsById[id];
      if (!channel) issues.push('Export referenced an unknown channel.');
    }

    const originalSlotCategories = originalPlaylist.slots.map((slot) => slot.categoryKey).join('\u0001');
    const exportSlotCategories = exporter.categorySequence(workingPlaylist, exported.channelIds).join('\u0001');
    if (originalSlotCategories !== exportSlotCategories) {
      issues.push('Export would change the playlist category layout.');
    }

    for (let c = 0; c < workingPlaylist.categories.length; c += 1) {
      const key = workingPlaylist.categories[c].key;
      const expected = workingPlaylist.categoryOrders[key];
      const actual = exporter.channelsInCategory(workingPlaylist, exported.channelIds, key);
      if (expected.join(',') !== actual.join(',')) {
        issues.push('Exported order inside a category does not match the editor order.');
        break;
      }
    }

    const reparsed = parser.parsePlaylist(exported.text);
    if (!reparsed.ok) {
      issues.push('The exported playlist could not be parsed again.');
    } else {
      if (reparsed.channels.length !== originalPlaylist.channels.length) {
        issues.push('Reimporting the export would change the channel count.');
      }
      if (reparsed.categories.length !== originalPlaylist.categories.length) {
        issues.push('Reimporting the export would change the category count.');
      }
      if (!sameCounts(countByFingerprint(originalPlaylist.channels), countByFingerprint(reparsed.channels))) {
        issues.push('Reimporting the export would lose or alter channel metadata.');
      }

      const originalUrls = originalPlaylist.channels.map((channel) => channel.url).sort();
      const exportUrls = reparsed.channels.map((channel) => channel.url).sort();
      if (originalUrls.join('\u0001') !== exportUrls.join('\u0001')) {
        issues.push('Reimporting the export would change stream URLs.');
      }

      for (let c = 0; c < originalPlaylist.categories.length; c += 1) {
        const originalCategory = originalPlaylist.categories[c];
        const reparsedCategory = reparsed.categories.find((category) => category.key === originalCategory.key);
        if (!reparsedCategory) {
          issues.push('A category would be missing after export.');
          break;
        }
        if (reparsedCategory.channelIds.length !== originalCategory.channelIds.length) {
          issues.push('A category channel count would change after export.');
          break;
        }
      }
    }

    const report = {
      channelCount: workingPlaylist.channels.length,
      categoryCount: workingPlaylist.categories.length,
      exportedChannelCount: exported.channelCount,
      preservedUrls: issues.every((issue) => issue.indexOf('URL') === -1),
      preservedMetadata: issues.every((issue) => issue.indexOf('metadata') === -1 && issue.indexOf('EXTINF') === -1),
      preservedCategories: issues.every((issue) => issue.toLowerCase().indexOf('categor') === -1),
      warningCount: workingPlaylist.warnings.length,
    };

    return {
      ok: issues.length === 0,
      issues,
      report,
      exported,
    };
  }

  return {
    validatePlaylistIntegrity,
    validateExport,
    fingerprint,
  };
});
