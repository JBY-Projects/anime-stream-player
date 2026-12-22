# Offline regression checks

Pure planning and range tests:

```powershell
node --test tests/offline-core.test.mjs
```

For browser integration, generate small, unencrypted test media locally.
This uses ffmpeg and writes only ignored disposable files:

```powershell
New-Item -ItemType Directory -Force instance/offline-fixtures
ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=160x90:rate=10 -t 6 -an -c:v libx264 -profile:v baseline -pix_fmt yuv420p -preset ultrafast -g 20 -hls_time 2 -hls_list_size 0 -hls_segment_filename instance/offline-fixtures/video%d.ts instance/offline-fixtures/video.m3u8
ffmpeg -hide_banner -loglevel error -y -f lavfi -i sine=frequency=440:sample_rate=44100 -t 6 -vn -c:a aac -b:a 48k -hls_time 2 -hls_list_size 0 -hls_segment_filename instance/offline-fixtures/audio%d.ts instance/offline-fixtures/audio.m3u8
"WEBVTT`n`n00:00.000 --> 00:03.000`nOffline fixture caption`n" | Set-Content instance/offline-fixtures/sub.vtt -Encoding utf8
.venv/Scripts/python.exe tests/offline_fixture_server.py
```

Open `http://127.0.0.1:8095/test` and run the checks. This fixture origin has
no production accounts, source content, or database. The runner clears only
its own test downloads before each run. It exercises actual download/store
code, HLS.js playback, byte-range responses, separate audio/subtitles,
cancellation cleanup, concurrent-download rejection, missing-file detection,
and removal. Use this browser profile only for disposable fixture data.

Stop the fixture server, open its root again, choose the ready episode, and
press Play. Downloads must launch and play while the server is unavailable.
Test quality/subtitle selection through the UI with
`http://127.0.0.1:8095/offline.html?anime=1&episode=4&title=Offline%20UI%20test&type=sub`.

Also check actual Safari and a home-screen installation on iPhone: download
in that browser context, wait for Ready offline, turn off network access,
reopen the app, play/seek, change orientation, and remove the local copy.
Closing/locking during download must leave an incomplete state, never Ready.
