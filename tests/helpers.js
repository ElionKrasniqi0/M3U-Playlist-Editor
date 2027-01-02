'use strict';

function buildPlaylist(options) {
  const newline = options.newline || '\n';
  const categories = options.categories;
  const lines = ['#EXTM3U'];
  if (options.headerComment) lines.push(options.headerComment);

  categories.forEach((category, categoryIndex) => {
    category.channels.forEach((channel, channelIndex) => {
      const attrs = [];
      if (channel.tvgId !== undefined) attrs.push('tvg-id="' + channel.tvgId + '"');
      if (channel.tvgName !== undefined) attrs.push('tvg-name="' + channel.tvgName + '"');
      if (channel.tvgLogo !== undefined) attrs.push('tvg-logo="' + channel.tvgLogo + '"');
      if (category.groupTitle !== null && category.groupTitle !== undefined) {
        attrs.push('group-title="' + category.groupTitle + '"');
      }
      if (channel.extra) attrs.push(channel.extra);
      lines.push('#EXTINF:-1 ' + attrs.join(' ') + ',' + channel.name);
      if (channel.vlc) lines.push('#EXTVLCOPT:' + channel.vlc);
      if (channel.kodi) lines.push('#KODIPROP:' + channel.kodi);
      lines.push(channel.url || ('http://example.invalid/stream/' + categoryIndex + '/' + channelIndex));
    });
  });

  if (options.footerComment) lines.push(options.footerComment);
  return lines.join(newline) + newline;
}

function namesInCategory(parsed, categoryKey) {
  return parsed.categoryOrders[categoryKey].map((id) => parsed.channelsById[id].name);
}

module.exports = {
  buildPlaylist,
  namesInCategory,
};
