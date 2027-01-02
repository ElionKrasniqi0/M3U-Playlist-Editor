# M3U Studio

M3U Studio is a Windows desktop application for reordering channels in existing M3U and M3U8 playlists. Channels can be moved only within their current category, and the original stream URLs and metadata are kept intact. Edits are exported to a separate file, so the imported playlist is normally left unchanged.

The application is built with Electron and plain JavaScript. It does not provide playlists or channels; you supply your own.

## Features

- Import `.m3u` and `.m3u8` files from disk, or download a playlist from an HTTP or HTTPS URL.
- Group channels automatically by their existing `group-title` or `#EXTGRP` category.
- Reorder one or more channels with drag and drop, **Move Up**, **Move Down**, or an exact position.
- Search categories by name, and search channels by name, `tvg-id`, or `tvg-name`.
- Undo and redo changes (`Ctrl+Z`, `Ctrl+Y`, or `Ctrl+Shift+Z`).
- Validate a playlist before exporting it as a new `.m3u` or `.m3u8` file.
- Clear the open playlist after an automatic backup.
- Recover work through encrypted Auto Save.
- Refresh a URL-imported playlist from its provider while keeping your custom order.
- Keep, compare, restore, and export saved versions in **Version History**.
- Serve the playlist over a local HTTP server, with optional LAN access.

## Workflows

A new installation opens with an empty editor and the message "No playlist loaded. Import your M3U or M3U8 file to get started." No playlists or sample channels are included. On later starts, including after an update or reinstall, M3U Studio reopens the session saved in your Windows profile. The installer, the portable executable, and `npm start` all share that profile.

### Edit and export a playlist

1. Click **Import M3U** to open a local file, or **Import from URL** to download one.
2. Select a category in the sidebar.
3. Reorder the channels.
4. Click **Export M3U** or **Export M3U8** and choose a new file name. **Save Changes** writes to the most recent export location, or asks for one if there is none in the current run.

Before exporting, the editor checks that channel counts, stream URLs, metadata, and category assignments still match the playlist as it was loaded. After a refresh, that baseline is the refreshed playlist.

The main process checks every export again. It rejects content that cannot be parsed or has no channel with a stream URL, and there is no override. This applies to **Save Changes**, both export buttons, and **Export Version**. It also refuses to write into its own data folder or over any original file used since the application started, including through a link. After a restart, only the original of the restored playlist is protected.

### Clear a playlist

**Clear Playlist** removes every channel from the open playlist after you confirm. The original file, the provider URL, and other playlists are not changed.

- A backup is stored in **Version History** first, even when automatic snapshots are off. The latest version is reused only if its full content and source are identical. If the backup cannot be stored and read back, nothing is cleared.
- The newest **Clear Playlist** backup for each source is marked **Protected recovery backup** and is exempt from automatic removal. A later backup for the same source takes over that protection. You can still delete a protected backup yourself.
- **Undo** restores the playlist and its order, including after a restart when the session was saved. Auto Save records the cleared playlist together with its Undo history.
- **Redo** clears the playlist again only if that backup still exists and matches. Otherwise it stops and asks you to use **Clear Playlist**.

### Refresh from URL

For a playlist imported from a URL, **Refresh Playlist from URL** downloads the latest copy from the same address. A preview lists new, removed, and changed channels and categories, along with any ambiguous matches. Nothing changes until you apply it.

The refresh stops, and the open playlist is kept, if the download is empty, has more than 10% unusable entries, or shares no channels with the open playlist. A valid response that drops most channels is still shown in the preview.

Matched channels keep their position and category, new channels are added to the end of their category, and channels no longer offered by the provider are removed. A backup is saved first, and you can return to it with **Undo** or **Restore previous working version**.

### Auto Save

Auto Save stores the working session locally about half a second after each change. The saved session is restored the next time the application starts. Auto Save does not export a playlist file. If a saved session cannot be read, M3U Studio tries the previous copy. Unreadable session files are moved aside in the data folder before anything new is saved.

Turning Auto Save off in **Settings** stops these automatic saves while you work. The session is still saved when you close the window, apply a refresh, or restore a version. **Settings** also lets you save, restore, or clear the session manually.

When you close the window with unexported changes, the application asks for confirmation. Choosing **Discard changes** closes the window, but the recovery session is kept and reopens on the next start.

**Clear Saved Session** deletes the saved session, the refresh backup, and the copy used by the local server. It also stops the server and resets its link. Version History is kept unless you choose **Clear session and Version History**. The playlist stays open. Closing the window right away does not save it again, but your next change does.

### Version History

When automatic snapshots are on, a version is created after each import and each applied refresh. You can also create a named version or a backup yourself.

No new version is created when the playlist and its source are identical to the latest version. The comparison covers every line, including the header, footer, metadata, stream URLs, and extra directives such as `#EXTVLCOPT`, as well as channel order, line endings, and encoding. **Compare Versions** reports only channel-level differences.

From **Version History** you can view, compare, restore, rename, export, and delete versions. Restoring asks for confirmation and first backs up the open playlist, or the saved session if none is open. Nothing is restored if that backup fails or if the saved session cannot be read. Each version created by this release remembers its own source file or provider URL, so Refresh uses the provider that belongs to the restored playlist. **Export Version** writes a separate copy and leaves the **Save Changes** location and the served playlist alone.

**Settings** controls automatic snapshots and the number of versions kept (20 by default, up to 100). The oldest versions are removed when that limit is exceeded, except for the latest version and protected recovery backups. The history can therefore hold more versions than the limit.

## Requirements

- Windows 11 (x64). This is the platform the application was developed and tested on.
- Node.js 22.12 or later and npm, to run from source or build the application.
- Internet access to install dependencies and to use URL import and refresh.

The packaged application does not need a separate Node.js installation.

## Development setup

```powershell
git clone https://github.com/ElionKrasniqi0/M3U-Playlist-Editor.git
cd M3U-Playlist-Editor
npm ci
```

## Run the application

```powershell
npm start
```

## Build for Windows

```powershell
npm run dist
```

This checks that the source contains no playlist data, generates the application icon, and creates two files with electron-builder. Only application source files are packaged.

- `dist\M3U-Studio-Setup.exe`, an installer
- `dist\M3U-Studio-Portable.exe`, a portable executable

`npm run pack` creates only the unpacked build in `dist\win-unpacked`. Build output is not committed to this repository.

## Local playlist server

The built-in server is off until you start it. **Create Local Playlist Link** validates the current playlist and serves it at:

```text
http://127.0.0.1:8789/<access-token>/playlist.m3u8
```

The same content is available at `/<access-token>/playlist.m3u`. If port 8789 is busy, the server tries the next ten ports. Exporting a playlist also updates the copy that the server uses. If the open playlist is empty, **Create Local Playlist Link** asks before replacing the served copy. Cancelling keeps the previous one.

The access token is a random 128-bit value. Requests without it are refused, so links created by earlier builds (`/playlist.m3u8`) no longer work. The token does not expire. It stays the same between restarts until you clear the saved session, and a new one is created if secure storage is unavailable or the stored token cannot be read.

To let another device on your network download the playlist, select **Allow LAN access**, start the server, and confirm the prompt. The server then listens on `0.0.0.0`, accepts clients only from this computer and private IPv4 addresses, and shows a URL based on the computer's private IPv4 address. You may need to allow M3U Studio through Windows Firewall on private networks. The application reads the firewall status but never changes firewall or router settings.

## Security and privacy

- Playlist editing, Auto Save, and Version History run locally. The application contacts a provider only when you import or refresh from a URL, and it downloads only the playlist file. It does not test streams or load remote logos.
- A URL-imported playlist is named after the provider's host name, or `remote-playlist` if that host name looks like it may contain a secret. The path, credentials, and query string are never used. The full URL stays in the main process and in encrypted storage.
- The Electron window runs with `contextIsolation` and `sandbox` enabled and `nodeIntegration` disabled. The main process accepts requests only from the application's own page.
- URL downloads are limited to public HTTP and HTTPS addresses. Redirects from HTTPS to HTTP are refused. Downloads have 60 seconds in total and a limit of 250 MiB after decompression.
- Sessions, refresh backups, versions, stored provider URLs, and the served playlist copy are encrypted with AES-256-GCM. The key is protected by Electron `safeStorage`. If that protection is unavailable, these are not saved to disk. Manual exports still work, and files left by earlier builds stay where they are.
- The server accepts only `GET`, `HEAD`, and `OPTIONS` requests for the two playlist paths under the access token.
- Application data is stored in the Electron user data folder (`%APPDATA%\m3u-studio`). Exported playlists go wherever you save them.

These measures reduce risk but cannot remove it. In particular:

- Anyone who has the full server link, including any website, can download the playlist while the server is running. The link is shown on screen and stays valid until the saved session is cleared.
- The link and the playlist travel over unencrypted HTTP. Stream URLs often contain provider credentials, so stop the server when you are finished.
- Importing from an `http://` URL sends credentials unencrypted.
- Encryption at rest does not protect against malware running under your Windows account.
- Exported playlist files are plain text.

See [SECURITY.md](SECURITY.md) for details and remaining limitations.

## Testing

```powershell
npm test              # unit, integration, and security regression tests
npm run test:ui       # Electron smoke tests, including a clean start and a full restart
npm run qc            # both of the above
npm run test:packaged # checks the Windows builds created by npm run dist
npm audit             # known vulnerabilities in dependencies
```

The tests use synthetic playlists with reserved `.invalid` addresses. Some also use loopback addresses and sample public IP addresses. The LAN test requires an active private IPv4 address. The file symlink test is reported as skipped on Windows unless Developer Mode or elevation allows symlinks. Tests keep their data in temporary folders. Tests that download from a local test server relax the private-network check through an option that the application itself never sets.

## Known limitations

- Individual channels cannot be renamed, deleted, or moved between categories. **Clear Playlist** removes all channels at once.
- Reordering is unavailable in **All Categories** and while a channel search is active.
- HLS media playlists are not supported. Empty playlists cannot be exported.
- Refresh is available only for playlists imported from a URL. Ambiguous duplicate channels are reported and are not merged.
- Comparison previews show the first 40 entries in each list.
- The latest version cannot be deleted. **Restore Previous Version** in Settings restores the second-newest version.
- Playlists hosted on a private or local network, such as a home server, cannot be imported from a URL. The same applies to refreshing a session saved earlier from such an address. Download the file and use **Import M3U**.
- A refresh is refused when no channels match and none share a stream URL or `tvg-id`. Channels without a `tvg-id` can still match by name and category. If a refresh is refused, import the URL again.
- Versions saved by earlier builds have no recorded source. After restoring one, Refresh is unavailable and the application does not know which file was the original. Older URL versions are listed as `remote-playlist`, and the first snapshot after upgrading is stored even if the content is unchanged.
- If secure storage is unavailable, you can still edit, export, and serve playlists, but Auto Save, Version History, **Clear Playlist**, and applying a refresh are disabled.
- Each version stores a full copy of the playlist, so large playlists can use considerable disk space.
- The Windows builds are unsigned, and Windows SmartScreen may show a warning.
- Playback on physical TVs has not been verified.

## Project layout

```text
electron/   Main process, preload bridge, IPC handlers, storage, and local server
src/        User interface and playlist logic
scripts/    Build checks, icon generation, Electron smoke tests, and packaged QA
tests/      Automated tests and synthetic fixtures
build/      Application icon
```
