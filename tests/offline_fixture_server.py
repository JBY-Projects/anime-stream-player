"""Disposable local offline test origin. Generate fixture media with ffmpeg first."""
from pathlib import Path
from urllib.parse import quote
from flask import Flask, jsonify, request, send_from_directory, Response

ROOT = Path(__file__).resolve().parent.parent
MEDIA = ROOT / 'instance' / 'offline-fixtures'
app = Flask(__name__)
PUBLIC = {'offline.html', 'offline.css', 'offline-app.js', 'offline-core.mjs', 'offline-store.mjs', 'offline-sw.js', 'offline-register.js', 'playback-progress.js', 'icon.svg', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'vendor/hls-1.7.5.min.js'}

@app.get('/api/anime/<anime>/stream')
def stream(anime):
    return jsonify(manifest='/api/proxy/manifest?u=master.m3u8', subtitles=[{'label': 'English', 'lang': 'en', 'proxy': '/api/proxy/sub?u=sub.vtt'}])

@app.get('/api/proxy/<kind>')
def proxy(kind):
    name = request.args.get('u', '')
    if name == 'master.m3u8':
        return Response('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,URI="/api/proxy/seg?u=audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=160x90,AUDIO="audio"\n/api/proxy/seg?u=video.m3u8\n', mimetype='application/vnd.apple.mpegurl')
    if name not in {'video.m3u8', 'audio.m3u8', 'sub.vtt'} and not __import__('re').fullmatch(r'(video|audio)\d+\.ts', name):
        return 'Not found', 404
    if name.endswith('.m3u8'):
        text = (MEDIA / name).read_text()
        text = '\n'.join('/api/proxy/seg?u=' + quote(line) if line and not line.startswith('#') else line for line in text.splitlines())
        return Response(text, mimetype='application/vnd.apple.mpegurl')
    return send_from_directory(MEDIA, name)

@app.get('/')
def home():
    return send_from_directory(ROOT, 'offline.html')

@app.get('/test')
def test_page():
    return send_from_directory(ROOT / 'tests', 'offline-browser.html')

@app.get('/<path:asset>')
def asset(asset):
    if asset not in PUBLIC: return 'Not found', 404
    return send_from_directory(ROOT, asset)

if __name__ == '__main__':
    app.run(host='127.0.0.1', port=8095, threaded=True)
