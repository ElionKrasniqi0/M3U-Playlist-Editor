# Security

This document describes the protections in M3U Studio and their known limits. They reduce risk and do not guarantee that the application is free of vulnerabilities.

## Reporting a vulnerability

Please report suspected vulnerabilities privately to the repository owner. Do not include real playlist URLs, provider credentials, or server links in a public issue.

## What is protected

Playlist URLs and stream URLs often contain provider usernames, passwords, or tokens. The application aims to keep them out of logs and the interface where possible, to encrypt them at rest, and to avoid losing or overwriting playlist data.

## Local server

- The server starts only on request and listens on `127.0.0.1` by default. LAN mode requires confirmation in a native dialog each time it is started. Declining that prompt from **Create Local Playlist Link** leaves the served copy unchanged.
- The playlist is available only at `/<access-token>/playlist.m3u8` and `/<access-token>/playlist.m3u`. The token is 128 random bits and is compared in constant time.
- The token is stored encrypted and reused across restarts. It has no expiry. It is replaced when the saved session is cleared or when the stored token is missing or unreadable. Without secure storage, a new token is held in memory for each run.
- Clients must come from this computer or, in LAN mode, from a private IPv4 range. The `Host` header must name the expected address and port, which guards against DNS rebinding.
- Only `GET`, `HEAD`, and `OPTIONS` are accepted. Requests have timeouts and at most 64 connections are open at once. After 30 failed requests in a minute, further failed requests from that client receive HTTP 429. Requests with a valid token are still served.
- Cross-origin headers are sent only for requests with a valid token. The server echoes any well-formed `http` or `https` origin, or the `null` and `file://` origins used by packaged TV apps. It never sends `*`. Other schemes, such as `app://`, receive no cross-origin headers.
- The token is left out of diagnostic messages.
- Serving a playlist with no channels requires confirmation in a native dialog. The default choice keeps the previously served playlist. A request from the interface cannot skip this dialog.

## Storage

- Sessions, refresh backups, versions, the served playlist copy, and the server token are encrypted with AES-256-GCM. Decryption requires a 12-byte IV and a full 16-byte authentication tag. Settings such as the version limit are stored as plain JSON.
- The data key is protected with the asynchronous Electron `safeStorage` API. On Windows this uses DPAPI.
- If secure storage is unavailable, the key cannot be read, or the key is missing while encrypted data exists, persistence is disabled and existing files are left as they are. A raw key is never written. Manual exports still work.
- Data from earlier builds is migrated at startup. An unprotected key is wrapped, and the plain-text served copy is encrypted and then removed. If migration fails, the plain-text copy stays in place.
- Turning off Auto Save stops saves during editing. The session is still written when the window closes, when a refresh is applied, and when a version is restored. A failure to save on close does not prevent closing.
- Clearing the saved session deletes the session, its backups, and the served copy, stops the server, and replaces the token. Closing the application afterwards does not save the session again unless the playlist was changed. Version History is deleted only when that option is chosen.
- A new profile starts with no playlist, provider URL, session, or Version History. The editor loads only the user's own saved session or a playlist the user imports. Imports wait until startup recovery has finished.
- Before a save replaces a session, backup, or refresh backup file that cannot be read, that file is renamed with an `.unreadable-` suffix in the same folder. A damaged session is never copied over a good backup. **Clear Saved Session** also deletes these set-aside files.
- Installing, updating, and a normal uninstall leave the data folder in place.
- `--user-data-dir=<absolute path>` selects a separate data folder. The automated tests use this to stay away from real data.

## Version History and backups

- Versions created by this release store their source file path or provider URL inside the encrypted file. These values are not sent to the interface.
- Duplicate detection compares the full stored playlist: header, footer, every raw line of each entry, parsed metadata, category layout, channel order, line ending style, final newline, encoding, byte order mark, and source. Ordinary snapshots compare a SHA-256 hash. Backups taken before clearing or restoring also read the stored version back and compare its content directly.
- Restoring a version also restores its source, cancels any refresh in progress, resets the save location, and removes the refresh backup.
- Versions from earlier builds have no source metadata. They are restored with no source, so Refresh is unavailable and their original file is not protected from overwriting. Their older hashes never match new ones, so they are not reused as duplicates.
- The current playlist, or the saved session if none is open, is backed up and read back before a restore. If the backup or the session update fails, the restore is abandoned. If no playlist is open and the saved session exists but cannot be read, the restore stops without changing anything.
- **Clear Playlist** stores a backup even when automatic snapshots are off, and stops if that fails or if the playlist changed in the meantime. Redo of a clear checks that the same backup still exists and matches.
- The newest **Clear Playlist** backup for each source is exempt from retention pruning. Older backups for that source, and backups taken before a restore, follow normal retention. A user can delete a protected backup unless it is the latest version.
- Exporting a version cannot overwrite the current save location and does not change it or the served copy.
- Version IDs must be UUIDs.

## Interface, IPC, and files

- Playlist data is inserted as text. The export file name in the validation report is HTML-escaped.
- Every IPC handler checks that the caller is the top-level frame showing the bundled `src/index.html`. Unexpected errors are replaced with a generic message.
- The main process parses export content before opening a dialog or writing. Content that fails to parse, or that has no channel with a stream URL, is rejected for every export path, including **Save Changes**. There is no override, and existing files are left untouched.
- Exports must end in `.m3u` or `.m3u8`. Original files are compared by resolved path and by file identity. Symbolic links, junctions, hard-linked files, and the application data folder are refused as destinations. Files are written to a temporary file and renamed into place.

## URL import and refresh

- Only HTTP and HTTPS are allowed, with at most five redirects.
- Loopback, private, link-local, shared, multicast, and other reserved addresses are blocked, as are local host names. Resolved addresses are checked when the connection is made, on every redirect.
- Redirects from HTTPS to HTTP are refused.
- One 60-second deadline covers redirects, connection, and download. The 250 MiB limit applies after decompression.
- Empty and truncated responses are refused. A response is also refused if it has no channels or if more than 10% of its entries lack an `#EXTINF` line or a `scheme://` stream address.
- A refresh is refused if no channels match the open playlist and none share a stream URL or `tvg-id`. Other removals are shown in the preview before anything is applied.

## Provider URL privacy

- After import, the full provider URL is held only by the main process and in encrypted storage.
- The display name is the host name plus `.m3u` or `.m3u8`. Credentials, ports, paths, and query strings are not used. IPv6 hosts and host names with long or token-like labels are shown as `remote-playlist`.
- Names stored by earlier builds are replaced before they reach the interface.
- Download errors use fixed messages. An unexpected error has URLs reduced to their origin and common credential parameters masked. Version notes mask HTTP URLs and common credential patterns. The application does not write provider URLs to logs.

## Electron

`contextIsolation`, `sandbox`, and `webSecurity` are enabled and `nodeIntegration` is disabled. Navigation, redirects, new windows, webviews, and permission requests are denied. The window cannot make network requests, and a Content Security Policy restricts what it loads.

## Build dependencies and package contents

Only application source files are packaged. Test fixtures and scripts are excluded. Before each build, `scripts/check-package-content.js` looks for playlist entries, unexpected addresses, credential parameters, and user profile paths, and stops the build if it finds any. This check is pattern-based.

The application has no runtime dependencies, and none of the build tools are included in the packaged application. `package.json` overrides `tar`, `minimatch`, and `semver` inside electron-builder to pick up security fixes that electron-builder 26.18 does not include yet. `tar` 8 and `minimatch` 11 are major-version upgrades.

The `node-gyp` 12 used by electron-builder relies on a streaming API that `tar` 8 removed. Native rebuilding is therefore turned off with `"npmRebuild": false`. Revisit these settings before adding a native module, and remove the overrides once electron-builder ships the fixes.

## Test coverage limits

- The file symlink test is skipped, and reported as skipped, when Windows does not allow creating symlinks. That requires Developer Mode or elevation. The test did not run on the development machine. Hard links and directory junctions were tested.
- The download deadline and size limit are tested with reduced values. Live redirect checks are tested by routing requests to a local test server.
- The LAN client filter is tested as a function. Rejection of untrusted IPC frames is tested with mocked frames.
- Packaged QA answers native dialogs through the Node inspector and checks that blocked URLs are refused. It does not download from a public provider. It runs the portable executable directly and tests the files extracted from the installer without running the installer.

## Known limitations

- The server link works as a password. Anyone who obtains it can read the playlist, including credentials in stream URLs, from any web origin while the server runs. The link is displayed in the interface and remains valid across restarts.
- Server traffic is unencrypted HTTP. Someone able to observe the network can capture or alter the link and the playlist in LAN mode.
- Importing from a plain `http://` provider URL sends credentials unencrypted and allows the response to be altered in transit.
- The private-network check cannot recognize internal services that use public addresses.
- The provider's host name is visible as the playlist name and in suggested export names. Detection of secrets inside host names is heuristic.
- A provider response that is valid but drops most channels is still offered in the refresh preview.
- The main process checks that an export is a parseable, non-empty playlist. Comparing it with the loaded playlist happens in the interface.
- The fingerprint covers the playlist as parsed. Mixed line endings are normalized to one style, so files that differ only in that mix can be treated as identical.
- Undo history holds up to 250 steps and is replaced when another playlist is imported or a version is restored. Backups created by earlier builds are not protected from pruning, and Redo of an earlier clear is refused.
- Set-aside unreadable session files are not restored automatically and stay on disk until the saved session is cleared.
- Encryption at rest does not protect against malware running under the same Windows account.
- Deleted files, including migrated plain-text copies, may be recoverable from disk with forensic tools.
- Exported playlists are plain text.
- After a restart, only the original file of the restored playlist is protected from overwriting. Versions from earlier builds carry no such protection.
- The Windows builds are unsigned, and Electron fuses are left at their defaults. A local process that can launch the application can attach a debugger to it.
