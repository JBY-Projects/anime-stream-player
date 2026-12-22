# Personal hosting

The private production address is `https://aniwatch.jby-tech.online`.
Clients must connect to the same Tailscale network as this computer, then
sign in with the existing app administrator password. The domain needs an
`aniwatch` A record pointing to this host's Tailscale IPv4 address, plus an
`_acme-challenge.aniwatch` CNAME for the dedicated ACME DNS registration.
DNS and trusted HTTPS were activated and verified on 2026-12-21. The login
page responds successfully, and unauthenticated API requests return 401.

## Application server

Install `requirements.txt` into `.venv`, then run
`powershell -NoProfile -ExecutionPolicy Bypass -File deploy/install-startup.ps1`.
The shortcut starts `deploy/start.ps1` after Windows sign-in. To start it
immediately, run that script in a hidden PowerShell process. It runs Waitress
on **127.0.0.1:8094**, restarts after a server exit, and logs to the ignored
`instance/server.log`. The development server on port 8093 is separate.

`serve.py` enables Secure session cookies, so use the HTTPS domain rather
than HTTP port 8094 for sign-in. Sessions deliberately expire when the
application process restarts. Existing My List, history, and administrator
data remain in `instance/library.sqlite3`; back up that file privately.

## HTTPS and private access

Reuse the existing 9Drive Caddy listener on **127.0.0.1:10443**, reached via
the existing Tailscale TCP 443 forwarding. Add a separate hostname block
that proxies `aniwatch.jby-tech.online` to `http://127.0.0.1:8094`. Do not
replace 9Drive's hostname block or start another listener on the same port.
The shared proxy already starts after Windows sign-in.
Its startup shortcut uses a local wrapper that explicitly sets the existing
Caddy data/config directories, preserving certificates across restarts.

ACME DNS credentials and machine-specific Caddy configurations are kept in
ignored local storage. They must not be committed. Certificate validation
is delegated only for this hostname; it does not make the application public.
No router port forwarding or Tailscale Funnel is required.

Normal shutdown and restart remain available. The app is unavailable while
the computer is off and until Windows sign-in starts the application and
proxy. A full reboot must be checked manually after saving open work.
Streaming consumes this computer's internet connection, including its upload
bandwidth when watching from another network.

## Home-screen installation

Open the HTTPS address in Safari or Chrome while connected to Tailscale,
then use Add to Home Screen / Install. The login and application pages both
provide the Aniwatch manifest and purple play icon. Apple uses the 180px
touch icon; Android uses the 192/512px manifest icons with mask-safe artwork.
If an existing shortcut still shows its old image, remove that shortcut and
add it again from the refreshed site. This does not delete server-side My
List or history. Installation alone does not download episodes.

## Offline episodes

Select **Download** on an episode row without opening playback. For a queue, select up to 30 episode checkboxes and choose **Download selected**. Each episode uses the chosen quality and subtitles when available. Unavailable episodes are reported and the queue continues. Downloads opens on
this same browser/device with quality and subtitle selection. Keep that page
open and the device awake until it reports **Ready offline**. Only one active
download is allowed across tabs. Cancellation removes partial media; closing
or suspending the page may interrupt a download and require trying again.

The Downloads page stores complete media packages in device-local Cache
Storage. A service worker serves only those local media URLs and the public
offline viewer, including byte-range requests needed by media playback.
Normal authenticated pages and API responses are never cached by it. When
the server cannot be reached, opening the app root falls back to Downloads.
Saved episodes play without a server session, internet, or Tailscale. Playback position and completion sync to History when the server is reachable and you are signed in. The latest position wins and a completed episode stays watched. Video files stay in the browser where they were saved. Skip Intro and Skip Outro appear when the source supplies valid timings. Mark Watched is available without timing metadata.

This first version supports completed, unencrypted HLS playlists, TS or
fMP4 initialization/media segments, a default separate audio rendition, and
selected external WebVTT subtitles. Live, protected, variable/byte-range
playlist formats are rejected clearly. There is a 2 GB per-episode limit
and a 128 MB per-resource memory limit. Unsupported codecs may require a
different source or device. No keys or protected media are processed for
offline saving.

The browser can evict website storage; persistent storage is requested but
not guaranteed. Downloads checks required files before marking an episode
ready and again before playback. Missing media is labeled for re-download.
The storage panel shows approximate site capacity and saved media size.
Removal affects only the local copy. Signing out does not delete downloads;
anyone using this browser profile can open them. Safari and a home-screen
installation may keep separate storage, so download in the one you will use
offline. Do not clear website data if you want to keep saved episodes.

The vendored hls.js 1.7.5 build and its license are under `vendor/`. Safari
uses native HLS where available; other supported browsers use the local
HLS.js build. There are no CDN dependencies in the offline viewer.

### Offline regression checks

Run `node --test tests/offline-core.test.mjs` for playlist planning, dependency
rewriting, unsupported-source rejection, and range parsing. For browser tests,
generate six seconds of local video/audio HLS fixtures using ffmpeg under the
ignored `instance/offline-fixtures/` directory, then run
`.venv/Scripts/python.exe tests/offline_fixture_server.py` and open
`http://127.0.0.1:8095/test`. The fixture server is loopback-only and does not
load the production app, database, credentials, or source content.

Browser checks cover audio/subtitle saving, byte ranges, local playback,
cancellation cleanup, single-download locking, missing-file detection, and
removal. Stop that fixture server and open its root again to verify cached
Downloads launch and playback with no server. Actual iPhone Safari and
home-screen offline playback still need a physical-device check.
