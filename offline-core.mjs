// Pure HLS planning helpers. Offline packages contain only local URLs.
export const MEDIA_PREFIX = 'aniwatch-media-';
export const LOCAL_PATH = '/__offline/';

export function attributes(line) {
  const result = {};
  for (const match of line.matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)) result[match[1]] = match[2] ?? match[3];
  return result;
}

export function proxyUrl(value, base) {
  const url = new URL(value, base);
  const origin = new URL(base).origin;
  if (url.origin !== origin || !/^\/api\/proxy\/(manifest|seg|sub)$/.test(url.pathname)) {
    throw new Error('This stream uses a download format that is not supported.');
  }
  return url.href;
}

export function playlistLines(text) {
  if (text.length > 2_000_000 || !text.trimStart().startsWith('#EXTM3U')) throw new Error('The source did not return a valid playlist.');
  if (/#EXT-X-(?:SESSION-KEY|KEY):(?!METHOD=NONE(?:,|\s|$))/m.test(text)) throw new Error('This protected stream is not available for offline saving.');
  if (/\{\$|#EXT-X-(?:DEFINE|BYTERANGE|PART:|PRELOAD-HINT|RENDITION-REPORT)/.test(text)) {
    throw new Error('This playlist format is not supported for offline saving.');
  }
  return text.replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
}

export function parseMaster(text, base) {
  const lines = playlistLines(text);
  const variants = [], audio = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const info = attributes(line);
      if (!lines[i + 1] || lines[i + 1].startsWith('#')) throw new Error('The quality playlist is missing.');
      const height = Number(info.RESOLUTION?.split('x')[1]);
      const bandwidth = Number(info.BANDWIDTH) || 0;
      variants.push({ info, url: proxyUrl(lines[++i], base), label: height ? `${height}p` : bandwidth ? `${Math.round(bandwidth / 1000)} kbps` : 'Source quality', bandwidth });
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const info = attributes(line);
      if (info.TYPE === 'AUDIO' && info.URI) audio.push({ ...info, url: proxyUrl(info.URI, base) });
    }
  }
  if (!variants.length) variants.push({ info: {}, url: base, label: 'Source quality', bandwidth: 0, text });
  return { variants, audio };
}

export function planMedia(text, base, localRoot, resources = new Map()) {
  const lines = playlistLines(text);
  if (!lines.includes('#EXT-X-ENDLIST')) throw new Error('Only complete episodes can be saved. This playlist is still live.');
  let duration = 0;
  const local = (value, type) => {
    const remote = proxyUrl(value, base);
    if (!resources.has(remote)) resources.set(remote, { remote, path: `${localRoot}/asset-${resources.size}.${type}`, type });
    return resources.get(remote).path;
  };
  let segments = 0;
  const rewritten = lines.map(line => {
    if (!line.startsWith('#')) { segments++; return local(line, 'bin'); }
    if (line.startsWith('#EXTINF:')) duration += Number.parseFloat(line.slice(8)) || 0;
    if (line.startsWith('#EXT-X-KEY:')) return ''; // METHOD=NONE only; no keys are downloaded.
    if (line.startsWith('#EXT-X-MAP:')) {
      const info = attributes(line);
      if (!info.URI || info.BYTERANGE) throw new Error('This initialization segment format is not supported offline.');
      return line.replace(/URI="[^"]*"/, `URI="${local(info.URI, 'mp4')}"`);
    }
    if (/URI=/.test(line)) throw new Error('This playlist needs an unsupported external resource.');
    return line;
  });
  if (!segments || segments > 10000 || duration <= 0) throw new Error('This episode playlist has no supported media segments.');
  return { text: rewritten.join('\n') + '\n', duration, resources };
}

export function offlineMaster(variant, video, audio) {
  const info = variant.info;
  const safe = value => String(value).replace(/["\r\n]/g, '');
  const fields = [`BANDWIDTH=${variant.bandwidth || 1000000}`];
  if (info.CODECS) fields.push(`CODECS="${safe(info.CODECS)}"`);
  if (/^\d+x\d+$/.test(info.RESOLUTION || '')) fields.push(`RESOLUTION=${info.RESOLUTION}`);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:6'];
  if (audio) {
    lines.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="${audio}"`);
    fields.push('AUDIO="audio"');
  }
  lines.push('#EXT-X-STREAM-INF:' + fields.join(','), video);
  return lines.join('\n') + '\n';
}

export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  let start, end;
  if (!match[1]) { const suffix = Number(match[2]); if (!suffix) return null; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return null;
  return { start, end };
}
