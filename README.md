# Hianime Stream Relay

A small Flask relay that searches an anime source, resolves available HLS
stream URLs, and rewrites playlists so a browser can play them through the
relay. It includes a lightweight HTML player and a command-line stream probe.

> **Responsible use:** Only use this project with content and services you are
> authorized to access. Review the upstream site's terms before using it.

## Features

- Search for anime titles
- List episodes for an anime
- Resolve an episode to a subbed HLS server
- Proxy HLS manifests and media segments
- Fall back through alternate edge hosts returned by the upstream service
- Cache search-chain responses for 10 minutes
- Include a browser player using HLS.js
- Include a CLI tool for diagnosing stream resolution

## Project files

| File | Purpose |
| --- | --- |
| `app.py` | Flask API and HLS proxy |
| `player.html` | Browser-based search and playback interface |
| `probe_stream.py` | Command-line end-to-end stream probe |
| `requirements.txt` | Python dependencies |

## Requirements

- Python 3.9 or newer
- Internet access
- A modern browser
- Windows, macOS, or Linux

## Installation

From a terminal in the project directory:

```bash
python -m venv .venv
```

Activate the virtual environment:

**Windows (PowerShell):**

```powershell
.venv\Scripts\Activate.ps1
```

**Windows (Command Prompt):**

```bat
.venv\Scripts\activate.bat
```

**macOS/Linux:**

```bash
source .venv/bin/activate
```

Install dependencies:

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

## Run the application

Set the local administrator password once, then start Flask:

```powershell
.\.venv\Scripts\python.exe -m flask --app app set-admin
.\.venv\Scripts\python.exe -m flask --app app run --host 127.0.0.1 --port 8093
```

Open [the local player](http://127.0.0.1:8093/) and sign in. Flask serves
the player and the API together. Browse the featured, trending, and recent
titles, or search and filter by genre. Selecting a title loads its episodes.
Select a personal tag to save a title in My List. My List also lets the admin
create tags. History stores episode progress and supports removing entries.
Continue Watching resumes unfinished episodes.

The local database lives under `instance/` and is ignored by Git. Session
cookies expire when the app restarts. The administrator command also resets
the password. Restart Flask after a password reset to invalidate old sessions.

## CLI stream probe

For private personal hosting with HTTPS, Tailscale, and Windows sign-in
startup, see [the deployment guide](deploy/README.md).

The probe follows the complete search-to-segment chain and reports where it
succeeded or failed:

```bash
python probe_stream.py "naruto" 1
```

Arguments:

- First argument: search query, defaulting to `naruto`
- Second argument: episode number, defaulting to `1`

Example:

```bash
python probe_stream.py "attack on titan" 5
```

## API

The local API requires the same signed-in session as the player.

### Search

```text
GET /api/anime/search?q=<query>
```

Example:

```bash
curl "http://localhost:3000/api/anime/search?q=naruto"
```

Response:

```json
{
  "results": [
    {
      "title": "Naruto",
      "href": "/anime/..."
    }
  ]
}
```

### Episodes

```text
GET /api/anime/<anime_id>/episodes
```

Example:

```bash
curl "http://localhost:3000/api/anime/<anime_id>/episodes"
```

The anime ID is the numeric ID extracted from an item in the search result's
`href` value.

### Stream resolution

```text
GET /api/anime/<anime_id>/stream?ep=<episode_number>
```

Example:

```bash
curl "http://localhost:3000/api/anime/123/stream?ep=1"
```

The response includes:

- `episode`
- `server`
- `embed`
- `m3u8_raw`
- `edges`
- `manifest` — browser-facing proxy URL
- `subtitles`

### HLS proxy

The stream endpoint returns a proxy path for the manifest:

```text
GET /api/proxy/manifest?u=<base64-url>&ref=<base64-url>
```

Manifest references are rewritten by the server. Segment requests use:

```text
GET /api/proxy/seg?u=<base64-url>&ref=<base64-url>
```

These proxy parameters are internal responses and should not normally be
constructed manually.

### Debug manifest

```text
GET /api/debug/variant?u=<base64-url>&ref=<base64-url>
```

Returns the final URL, status, content type, size, and first 1,500 characters
of a resolved variant manifest.

## Configuration

The server currently uses these constants at the top of `app.py`:

- `BASE`: upstream base URL
- `REST`: upstream API base URL
- `OBF_KEY`: stream payload deobfuscation key

Change these only if you understand the upstream protocol. Episode and stream
responses are cached in memory for 10 minutes; restarting the server clears the
cache.

## Troubleshooting

### `curl_cffi` or BeautifulSoup import fails

Activate the virtual environment and reinstall dependencies:

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### No search results

- Check your internet connection.
- The upstream site may have changed its HTML or API.
- Try the CLI probe to determine which step is failing.
- Search for a shorter or more common title.

### Stream resolution returns `no m3u8`

The upstream embed response may not expose the expected `window.__P` payload.
Run the probe and inspect the output:

```bash
python probe_stream.py "search terms" 1
```

### The player cannot connect

Check that Flask is running on port 8093 and that you are signed in.
If playback fails, try another available server in the player controls.

## Security and deployment notes

This system is designed as a local development tool:

- It uses a single local administrator account with cookie sessions.
- The player and API share one origin.
- It forwards upstream requests through a public Flask process.
- The proxy should not be exposed directly to the internet without access
  controls, rate limiting, HTTPS, and request-size or abuse safeguards.
- Production use may also require a WSGI server such as Gunicorn instead of
  Flask's development server.

## License

Copyright (c) 2026. All rights reserved.

This project is proprietary software. Use, copying, modification,
distribution, and derivative works require prior written permission from the
copyright holder. See [LICENSE.txt](LICENSE.txt). Add a license file before
redistributing or publishing the project.
