import { MEDIA_PREFIX, LOCAL_PATH, parseMaster, planMedia, offlineMaster, proxyUrl } from './offline-core.mjs';

const MAX_RESOURCE = 128 * 1024 * 1024;
const MAX_DOWNLOAD = 2 * 1024 * 1024 * 1024;
const LOCK = 'aniwatch-download';
const metaPath = id => `${LOCAL_PATH}${id}/metadata.json`;
export const packagePath = id => `${LOCAL_PATH}${id}/index.m3u8`;
export const supportsDownloads = () => Boolean(window.isSecureContext && navigator.serviceWorker && window.caches && navigator.locks);

export async function prepareOffline() {
  if (!supportsDownloads()) throw new Error('Offline saving needs a current Safari or Chrome browser with website storage enabled.');
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (!existing?.active) await navigator.serviceWorker.register('/offline-sw.js', { type: 'module', scope: '/', updateViaCache: 'none' });
  else if (navigator.onLine) void existing.update().catch(() => {});
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('The offline viewer could not be installed. Reconnect and try again.')), 20000)),
  ]);
  if (!registration.active) throw new Error('The offline viewer is not ready. Refresh and try again.');
  if (!navigator.serviceWorker.controller) await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { navigator.serviceWorker.removeEventListener('controllerchange', changed); reject(new Error('Refresh Downloads to finish setting up offline playback.')); }, 10000);
    function changed() { clearTimeout(timeout); navigator.serviceWorker.removeEventListener('controllerchange', changed); resolve(); }
    navigator.serviceWorker.addEventListener('controllerchange', changed);
    if (navigator.serviceWorker.controller) changed();
  });
}

async function putMeta(cache, record) {
  await cache.put(metaPath(record.id), new Response(JSON.stringify(record), { headers: { 'Content-Type': 'application/json' } }));
}

export async function listDownloads() {
  const records = [];
  for (const name of await caches.keys()) {
    if (!name.startsWith(MEDIA_PREFIX)) continue;
    const id = name.slice(MEDIA_PREFIX.length);
    const cache = await caches.open(name);
    const response = await cache.match(metaPath(id));
    if (response) {
      try { const record = await response.json(); if (record.id === id) records.push(record); } catch { /* Ignore corrupt metadata. */ }
    }
  }
  return records.sort((a, b) => b.created - a.created);
}

export async function verifyDownload(record) {
  const cache = await caches.open(MEDIA_PREFIX + record.id);
  if (!record.required?.length) return false;
  const paths = new Set((await cache.keys()).map(request => new URL(request.url).pathname));
  return record.required.every(path => paths.has(path));
}

export async function reconcileDownloads({ verifyMedia = true } = {}) {
  return navigator.locks.request(LOCK, { ifAvailable: true }, async lock => {
    const records = await listDownloads();
    for (const record of records) {
      if (verifyMedia && record.status === 'ready' && !await verifyDownload(record)) {
        record.status = 'missing'; record.message = 'Some files were removed from this device. Download the episode again.';
        continue; // Keep cached files intact if storage is partially unavailable.
      } else if (lock && record.status === 'downloading') {
        record.status = 'interrupted'; record.message = 'The download stopped before it finished. Keep Aniwatch open and try again.';
      } else continue;
      await caches.delete(MEDIA_PREFIX + record.id);
      record.bytes = 0; record.required = [];
      await putMeta(await caches.open(MEDIA_PREFIX + record.id), record);
    }
    return records;
  });
}

export async function removeDownload(id, { wait = false } = {}) {
  // Serialized with saving so one tab cannot remove another tab's active package.
  return navigator.locks.request(LOCK, { ifAvailable: !wait }, async lock => {
    if (!lock) throw new Error('Cancel the active download before removing a saved episode.');
    await caches.delete(MEDIA_PREFIX + id);
  });
}

async function fetchBytes(url, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(abort, 90000);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok || response.redirected) throw new Error(response.status === 401 || response.redirected ? 'Sign in to Aniwatch again before downloading.' : 'The source could not be downloaded. Try again while connected.');
    const type = response.headers.get('Content-Type') || 'application/octet-stream';
    if (/text\/html|application\/json/.test(type)) throw new Error('The source returned an error instead of episode data.');
    if (Number(response.headers.get('Content-Length')) > MAX_RESOURCE) throw new Error('A media file is too large for this offline format. Try a lower quality.');
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESOURCE) throw new Error('A media file is too large for this offline format.');
        chunks.push(value);
      }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    if (!size) throw new Error('The source returned an empty media file.');
    return new Blob(chunks, { type });
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error('The source stopped responding. Reconnect and try again.');
    throw error;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

async function fetchPlaylist(url, signal) {
  const blob = await fetchBytes(url, signal);
  if (blob.size > 2_000_000) throw new Error('The playlist is too large.');
  return blob.text();
}

export async function resolveDownload(item, signal) {
  if (!/^\d{1,20}$/.test(item.anime) || !/^\d{1,12}(?:\.\d{1,6})?$/.test(item.episode)) throw new Error('Choose an episode from the player first.');
  const query = new URLSearchParams({ ep: item.episode, type: item.type === 'dub' ? 'dub' : 'sub' });
  if (item.server) query.set('server', item.server);
  const response = await fetch(`/api/anime/${item.anime}/stream?${query}`, { signal, cache: 'no-store' });
  if (response.status === 401) throw new Error('Sign in to Aniwatch, then reopen this episode to download it.');
  const data = await response.json();
  if (!response.ok || !data.manifest) throw new Error('This episode is not available for downloading right now.');
  const root = proxyUrl(data.manifest, location.origin);
  const master = parseMaster(await fetchPlaylist(root, signal), root);
  return { ...master, markers: data.markers, subtitles: (data.subtitles || []).map(track => ({ label: String(track.label || 'Subtitles'), lang: String(track.lang || 'en'), url: proxyUrl(track.proxy, location.origin) })) };
}

export async function saveDownload(item, plan, selection, onProgress, signal) {
  return navigator.locks.request(LOCK, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('Another download is active. Finish or cancel it first.');
    await prepareOffline();
    await navigator.storage?.persist?.().catch(() => false);
    const id = crypto.randomUUID(), root = `${LOCAL_PATH}${id}`;
    const variant = plan.variants[selection.quality];
    if (!variant) throw new Error('Choose a download quality.');
    const record = { id, item, quality: variant.label, markers: plan.markers, status: 'downloading', bytes: 0, completed: 0, total: 0, created: Date.now(), required: [], position: 0 };
    const cache = await caches.open(MEDIA_PREFIX + id);
    await putMeta(cache, record);
    onProgress({ ...record });
    let wakeLock;
    try {
      wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
      const resources = new Map();
      const video = planMedia(await fetchPlaylist(variant.url, signal), variant.url, root, resources);
      const group = plan.audio.filter(track => track['GROUP-ID'] === variant.info.AUDIO);
      const audioTrack = group.find(track => track.DEFAULT === 'YES') || group[0];
      const audio = audioTrack ? planMedia(await fetchPlaylist(audioTrack.url, signal), audioTrack.url, root, resources) : null;
      const subtitle = plan.subtitles[selection.subtitle];
      if (subtitle) resources.set(subtitle.url, { remote: subtitle.url, path: `${root}/subtitles.vtt`, type: 'vtt' });
      const estimate = await navigator.storage?.estimate?.().catch(() => ({})) || {};
      const available = estimate.quota ? Math.max(0, estimate.quota - (estimate.usage || 0) - 10 * 1024 * 1024) : MAX_DOWNLOAD;
      const approximate = variant.bandwidth * video.duration / 8;
      if (approximate && approximate > available) throw new Error('There may not be enough device storage. Choose a lower quality or remove downloads.');
      record.total = resources.size;
      record.duration = video.duration;
      for (const resource of resources.values()) {
        signal.throwIfAborted();
        const blob = await fetchBytes(resource.remote, signal);
        if (record.bytes + blob.size > Math.min(MAX_DOWNLOAD, available)) throw new Error('This episode exceeds available storage or the 2 GB download limit. Try a lower quality.');
        if (resource.type === 'vtt' && !(await blob.slice(0, 16).text()).trimStart().startsWith('WEBVTT')) throw new Error('The selected subtitles could not be saved. Try again without subtitles.');
        await cache.put(resource.path, new Response(blob, { headers: { 'Content-Type': resource.type === 'vtt' ? 'text/vtt' : resource.type === 'mp4' ? 'video/mp4' : blob.type, 'Content-Length': String(blob.size) } }));
        record.required.push(resource.path); record.bytes += blob.size; record.completed++;
        await putMeta(cache, record);
        onProgress({ ...record });
      }
      async function writePlaylist(name, text) {
        const path = `${root}/${name}.m3u8`;
        await cache.put(path, new Response(text, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
        record.required.push(path);
      }
      await writePlaylist('video', video.text);
      if (audio) await writePlaylist('audio', audio.text);
      await writePlaylist('index', offlineMaster(variant, `${root}/video.m3u8`, audio && `${root}/audio.m3u8`));
      if (subtitle) record.subtitle = { label: subtitle.label, lang: subtitle.lang, path: `${root}/subtitles.vtt` };
      signal.throwIfAborted();
      if (!await verifyDownload(record)) throw new Error('Some files could not be verified. Download the episode again.');
      record.status = 'ready'; record.message = 'Ready offline';
      await putMeta(cache, record);
      onProgress({ ...record });
      return record;
    } catch (error) {
      // Partial packages never become playable and do not keep consuming media storage.
      await caches.delete(MEDIA_PREFIX + id);
      const clean = await caches.open(MEDIA_PREFIX + id);
      record.status = signal.aborted ? 'canceled' : 'failed'; record.required = []; record.bytes = 0;
      record.message = signal.aborted ? 'Download canceled.' : error.name === 'QuotaExceededError' ? 'Device storage is full. Remove downloads or choose a lower quality.' : error.message;
      await putMeta(clean, record).catch(() => {});
      onProgress({ ...record });
      throw error;
    } finally { await wakeLock?.release().catch(() => {}); }
  });
}

export async function savePosition(record, position, completed = false) {
  const watched = Boolean(record.watched || completed);
  const playedAt = Date.now() / 1000;
  const nextPosition = watched ? 0 : position;
  rememberOfflineProgress({
    anime: record.item.anime, episode: record.item.episode, title: record.item.title,
    position: nextPosition, completed: watched, playedAt,
  });
  await navigator.locks.request("aniwatch-position:" + record.id, async () => {
    const cache = await caches.open(MEDIA_PREFIX + record.id);
    const response = await cache.match(metaPath(record.id));
    if (!response) return;
    const current = await response.json();
    if (current.status !== 'ready') return;
    current.watched = Boolean(current.watched || watched);
    current.position = current.watched ? 0 : nextPosition;
    current.playedAt = playedAt;
    await putMeta(cache, current);
  });
}
