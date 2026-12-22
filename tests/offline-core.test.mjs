import test from 'node:test';
import assert from 'node:assert/strict';
import { attributes, parseMaster, planMedia, offlineMaster, byteRange } from '../offline-core.mjs';

const base = 'https://aniwatch.example/api/proxy/manifest?u=master';
const video = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n/api/proxy/seg?u=one\n#EXTINF:3,\n/api/proxy/seg?u=two\n#EXT-X-ENDLIST';
test('master selects quality and separate default audio without splitting quoted codecs', () => {
  const master = parseMaster('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",DEFAULT=YES,URI="/api/proxy/seg?u=audio"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1,mp4a",RESOLUTION=1280x720,AUDIO="a"\n/api/proxy/seg?u=video', base);
  assert.equal(master.variants[0].label, '720p');
  assert.equal(master.variants[0].info.CODECS, 'avc1,mp4a');
  assert.equal(master.audio[0].DEFAULT, 'YES');
  assert.match(offlineMaster(master.variants[0], '/__offline/id/video.m3u8', '/__offline/id/audio.m3u8'), /AUDIO="audio"/);
});
test('rewrites every media dependency to a local package URL and deduplicates files', () => {
  const result = planMedia(video, base, '/__offline/id');
  assert.equal(result.duration, 7); assert.equal(result.resources.size, 2);
  assert.ok(!result.text.includes('/api/'));
  assert.match(result.text, /\/__offline\/id\/asset-0.bin/);
  const again = planMedia(video, base, '/__offline/id', result.resources);
  assert.equal(again.resources.size, 2);
});
test('fMP4 initialization segments are included', () => {
  const result = planMedia(video.replace('#EXTINF:4,', '#EXT-X-MAP:URI="/api/proxy/seg?u=init"\n#EXTINF:4,'), base, '/__offline/id');
  assert.equal(result.resources.size, 3); assert.match(result.text, /asset-0.mp4/);
});
test('rejects live, protected, external, malformed, and unsupported byte-range playlists', () => {
  assert.throws(() => planMedia(video.replace('#EXT-X-ENDLIST', ''), base, '/local'), /still live/);
  assert.throws(() => planMedia(video.replace('#EXTINF:4,', '#EXT-X-KEY:METHOD=AES-128,URI="/api/proxy/seg?u=key"\n#EXTINF:4,'), base, '/local'), /protected/);
  assert.throws(() => planMedia(video.replace('/api/proxy/seg?u=one', 'https://other.example/file'), base, '/local'), /not supported/);
  assert.throws(() => planMedia(video.replace('#EXTINF:4,', '#EXT-X-BYTERANGE:100@0\n#EXTINF:4,'), base, '/local'), /not supported/);
  assert.throws(() => parseMaster('<html>login</html>', base), /valid playlist/);
  assert.throws(() => parseMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1', base), /missing/);
});
test('range responses handle suffix, open-ended, truncation, and invalid requests', () => {
  assert.deepEqual(byteRange('bytes=0-1', 10), { start: 0, end: 1 });
  assert.deepEqual(byteRange('bytes=3-', 10), { start: 3, end: 9 });
  assert.deepEqual(byteRange('bytes=-4', 10), { start: 6, end: 9 });
  assert.deepEqual(byteRange('bytes=8-99', 10), { start: 8, end: 9 });
  for (const range of ['bytes=10-', 'bytes=8-2', 'bytes=-0', 'bytes=0-1,3-4', 'bytes=-']) assert.equal(byteRange(range, 10), null);
  assert.equal(byteRange('bytes=0-1', 0), null);
  assert.equal(attributes('CODECS="a,b",BANDWIDTH=1').CODECS, 'a,b');
});
