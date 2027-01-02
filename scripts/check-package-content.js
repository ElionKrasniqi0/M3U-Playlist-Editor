'use strict';

// Keeps playlists, provider addresses, and user data out of the packaged application.
// Runs before every build and is reused by the unit tests and packaged QA.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// Must agree with build.files in package.json.
const PACKAGE_PATTERNS = ['electron/*.js', 'src/index.html', 'src/js/*.js', 'src/css/*.css', 'src/assets/*.svg', 'package.json'];
const ALLOWED_FILE = /^(electron\/[^/]+\.js|src\/index\.html|src\/js\/[^/]+\.js|src\/css\/[^/]+\.css|src\/assets\/[^/]+\.svg|package\.json)$/;
const ALLOWED_HOSTS = new Set(['127.0.0.1', 'example.com', 'www.w3.org']);

const FORBIDDEN = [
  ['playlist entry', /#EXTINF:\s*-?\d/i],
  ['playlist header', /#EXTM3U[ \t]+[\w-]+=|#EXTM3U(\\r|\\n|\r?\n)/i],
  ['playlist directive', /#EXT(VLCOPT|GRP):[\w-]|#KODIPROP:[\w-]/i],
  ['credential parameter', /[?&](username|user|password|pass|pwd|token|auth|key)=[\w%-]/i],
  ['provider path', /\/(get|player_api|xmltv)\.php\?|\/(live|movie|series)\/[\w-]+\/[\w-]+\/\d+/i],
  ['user profile path', /[a-z]:[\\/]+users[\\/]+/i],
  ['test or QA code', /(tests|scripts)\/|fixtures|sample-multicategory|sample-unicode/i],
];

function listFiles(base, dir) {
  const start = dir ? path.join(base, dir) : base;
  return fs.readdirSync(start, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(base, path.join(entry.parentPath || entry.path, entry.name)).split(path.sep).join('/'))
    .sort();
}

function sourceFiles(base) {
  return ['electron', 'src'].flatMap((dir) => listFiles(base || root, dir)).sort();
}

// Returns descriptions of anything in one file that should not ship.
function inspectFile(name, text) {
  const problems = [];
  if (!ALLOWED_FILE.test(name)) problems.push(name + ': file type is not allowed in the package');
  FORBIDDEN.forEach(([label, pattern]) => {
    if (pattern.test(text)) problems.push(name + ': ' + label);
  });
  for (const match of text.matchAll(/\b(?:https?|rtmps?|rtsp|udp|rtp):\/\/([^\s/'"`<>)?#\\]+)/gi)) {
    const host = match[1].toLowerCase().replace(/:\d*$/, '');
    if (!ALLOWED_HOSTS.has(host)) problems.push(name + ': unexpected address ' + match[1]);
  }
  return problems;
}

function inspectSource(base) {
  const dir = base || root;
  return sourceFiles(dir).flatMap((name) => inspectFile(name, fs.readFileSync(path.join(dir, name), 'utf8')));
}

if (require.main === module) {
  const problems = inspectSource();
  if (problems.length) {
    console.error('Build stopped. Remove this content from the application source:\n' + problems.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Package content check passed');
  }
}

module.exports = { PACKAGE_PATTERNS, listFiles, sourceFiles, inspectFile, inspectSource };
