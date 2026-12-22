import { prepareOffline, supportsDownloads, listDownloads, reconcileDownloads, resolveDownload, saveDownload, removeDownload, verifyDownload, packagePath, savePosition } from './offline-store.mjs';

const $ = id => document.getElementById(id);
let candidate, plan, activeController, resolveController, current, hls, progressTime = 0;
let refreshing = false;
const video = $('offline-video');
const autoRemove = $('remove-after-watching');
const nextAfterRemoval = $('play-after-removal');
const cleanupPreference = 'aniwatch-remove-after-offline-playback';
try { autoRemove.checked = localStorage.getItem(cleanupPreference) === 'true'; }
catch { autoRemove.disabled = true; }
autoRemove.addEventListener('change', () => {
  try {
    localStorage.setItem(cleanupPreference, String(autoRemove.checked));
    message(autoRemove.checked ? 'Finished offline episodes will be removed from this device.' : 'Finished offline episodes will stay on this device.');
  } catch {
    autoRemove.checked = false;
    message('The browser could not save this setting.');
  }
});
window.addEventListener('storage', event => {
  if (event.key === cleanupPreference) autoRemove.checked = event.newValue === 'true';
});
let queuedEpisodes = [];
let serverHistory = [];
let seriesPosters = new Map();
const artworkCache = 'aniwatch-download-artwork-v1';
const artworkKey = anime => '/download-artwork/' + encodeURIComponent(anime);

function posterPath(value) {
  return typeof value === 'string' && /^\/api\/proxy\/img\?u=[A-Za-z0-9_%+=/-]+$/.test(value) ? value : '';
}

async function fillPoster(image, group) {
  try {
    const cache = await caches.open(artworkCache);
    const key = artworkKey(group.key);
    let response = await cache.match(key);
    if (!response && navigator.onLine) {
      let poster = group.episodes.map(record => posterPath(record.item.poster)).find(Boolean) ||
        posterPath(seriesPosters.get(group.key));
      if (!poster) {
        const search = await fetch('/api/anime/search?' + new URLSearchParams({ q: group.title.slice(0, 150) }));
        if (!search.ok) return;
        const { results } = await search.json();
        poster = posterPath(results?.find(result => result.href?.match(/-(\d+)(?:\?|$)/)?.[1] === group.key)?.poster);
      }
      if (!poster) return;
      const source = await fetch(poster);
      if (!source.ok || !/^image\/(?:jpeg|png|webp|avif|gif)(?:;|$)/i.test(source.headers.get('Content-Type') || '')) return;
      const blob = await source.blob();
      if (blob.size > 3 * 1024 * 1024) return;
      response = new Response(blob, { headers: { 'Content-Type': blob.type } });
      await cache.put(key, response.clone()).catch(() => {});
    }
    if (!response || !image.isConnected) return;
    const blob = await response.blob();
    if (!image.isConnected) return;
    const url = URL.createObjectURL(blob);
    const release = () => URL.revokeObjectURL(url);
    image.addEventListener('load', release, { once: true });
    image.addEventListener('error', () => { release(); image.src = '/icon.svg'; }, { once: true });
    image.src = url;
  } catch { /* Artwork is optional, including when running offline. */ }
}

let posterObserver;

attachEpisodeControls(video, {
  completed: () => { if (current) { current.watched = true; saveOfflineProgress(); } },
  next: () => offlineNext ? () => play(offlineNext).catch(error => message(error.message)) : null,
});
let offlineNext;
const episodeMatch = (entry, item) => entry.anime === item.anime && entry.episode === item.episode;
async function syncProgress() {
  const library = await reconcilePlaybackProgress();
  if (library) {
    serverHistory = library.history;
    seriesPosters = new Map([...library.saved, ...library.history]
      .filter(entry => posterPath(entry.poster)).map(entry => [String(entry.anime), entry.poster]));
  }
}
function saveOfflineProgress() {
  const record = current;
  if (!record || record.removing || !Number.isFinite(video.currentTime) || (!record.watched && video.currentTime < 1)) return;
  void savePosition(record, video.currentTime, record.watched).then(syncProgress).catch(() => {});
}
const bytes = size => size >= 1024 ** 3 ? `${(size / 1024 ** 3).toFixed(2)} GB` : `${(size / 1024 ** 2).toFixed(1)} MB`;
function message(text) { $('offline-message').hidden = !text; $('offline-message').textContent = text; }
function button(text, action, primary = false) {
  const element = document.createElement('button'); element.type = 'button'; element.textContent = text;
  if (primary) element.className = 'primary';
  element.addEventListener('click', () => Promise.resolve().then(action).catch(error => message(error.message)));
  return element;
}

const protectionButton = $('protect-downloads');
let requestingProtection = false;

function showStorageProtection(state, feedback = '') {
  const labels = {
    protected: ['Storage protected', 'Downloads are protected from automatic storage cleanup. Clearing website data still removes them.'],
    standard: ['Standard storage', 'The browser may remove downloads when it needs space.'],
    unavailable: ['Protection unavailable', 'This browser does not offer a way to request persistent storage.'],
    unknown: ['Protection status unavailable', 'The browser could not report the storage protection status.'],
  };
  const [label, description] = labels[state];
  const badge = $('storage-badge');
  badge.textContent = label;
  badge.dataset.state = state;
  $('storage-persistence').textContent = feedback || description;
  protectionButton.hidden = state === 'protected' || state === 'unavailable' || typeof navigator.storage?.persist !== 'function';
}

async function storageSummary(records = downloadRecords) {
  const storage = navigator.storage;
  const total = records.reduce((sum, record) => sum + (record.bytes || 0), 0);
  $('storage-used').textContent = bytes(total);
  const estimate = await storage?.estimate?.().catch(() => null);
  $('storage-available').textContent = estimate?.quota
    ? `About ${bytes(Math.max(0, estimate.quota - (estimate.usage || 0)))} available to Aniwatch`
    : 'The browser has not reported available space.';
  if (requestingProtection) return;
  const persisted = await storage?.persisted?.().catch(() => null);
  if (requestingProtection) return;
  if (persisted === true) showStorageProtection('protected');
  else if (!storage?.persist) showStorageProtection('unavailable');
  else showStorageProtection(persisted === false ? 'standard' : 'unknown');
}

async function withStorageTimeout(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Device storage is taking too long to respond. Tap Refresh to try again.')), 12000);
    })]);
  } finally { clearTimeout(timer); }
}

async function refresh() {
  if (refreshing || !supportsDownloads()) return;
  refreshing = true;
  try {
    downloadRecords = (await withStorageTimeout(activeController ? listDownloads() : reconcileDownloads({ verifyMedia: false })))
      .filter(record => record.id !== activeController?.downloadId);
    renderDownloads();
    await withStorageTimeout(storageSummary()).catch(() => {
      $('storage-available').textContent = 'The browser has not reported available space.';
      showStorageProtection('unknown');
    });
  } catch (error) {
    $('saved-downloads').setAttribute('aria-busy', 'false');
    if (!downloadRecords.length) $('saved-downloads').textContent = 'Downloads could not be listed. Refresh to retry.';
    throw error;
  } finally { refreshing = false; }
}

let downloadRecords = [];
const expandedSeries = new Set();
function renderDownload(record) {
  const card = document.createElement('article'); card.className = 'download-card';
  const badge = document.createElement('span'); badge.className = 'download-badge' + (record.status === 'ready' ? ' ready' : '');
  badge.textContent = ({ ready: 'Ready offline', downloading: 'Downloading in another tab', interrupted: 'Interrupted', canceled: 'Canceled', failed: 'Not downloaded', missing: 'Files missing' })[record.status] || 'Unavailable';
  const title = document.createElement('h3'); title.textContent = `Episode ${record.item.episode}`;
  const detail = document.createElement('p'); detail.textContent = `${record.item.type.toUpperCase()} · ${record.quality} · ${bytes(record.bytes || 0)}`;
  const status = document.createElement('p'); status.textContent = record.status === 'downloading' ? `${record.completed} of ${record.total || '…'} files saved` : record.message || '';
  const actions = document.createElement('div'); actions.className = 'download-actions';
  if (record.status === 'ready') actions.append(button((serverHistory.find(entry => episodeMatch(entry, record.item))?.completed || record.watched) ? 'Watch again' : record.position > 1 ? 'Resume offline' : 'Watch offline', () => play(record), true));
  else if (record.status !== 'downloading') actions.append(button('Try again', () => choose(record.item)));
  if (record.status !== 'downloading') actions.append(button('Remove', async () => {
    if (!confirm(`Remove Episode ${record.item.episode} from this device? You can download it again while online.`)) return;
    if (current?.id === record.id) closePlayer();
    await removeDownload(record.id); await refresh();
  }));
  card.append(badge, title, detail);
  if (record.status !== 'ready') card.append(status);
  card.append(actions);
  return card;
}

function renderDownloads() {
  const list = $('saved-downloads');
  posterObserver?.disconnect();
  const artwork = [];
  const fragment = document.createDocumentFragment();
  const groups = new Map();
  for (const record of downloadRecords) {
    const key = String(record.item.anime);
    if (!groups.has(key)) groups.set(key, { key, title: record.item.title, episodes: [] });
    groups.get(key).episodes.push(record);
  }
  const query = $('download-search').value.trim().toLocaleLowerCase();
  const series = [...groups.values()].filter(group =>
    group.episodes.some(record => record.item.title.toLocaleLowerCase().includes(query)));
  if ($('download-sort').value === 'title') series.sort((a, b) => a.title.localeCompare(b.title));
  $('download-filters').hidden = !groups.size;
  $('download-results').textContent = groups.size
    ? `${series.length} of ${groups.size} series · ${downloadRecords.length} downloads`
    : '';
  for (const group of series) {
    const item = document.createElement('details');
    item.className = 'download-series';
    item.open = expandedSeries.has(group.key);
    const summary = document.createElement('summary');
    const title = document.createElement('strong');
    title.textContent = group.title;
    const stats = document.createElement('span');
    const ready = group.episodes.filter(record => record.status === 'ready').length;
    const size = group.episodes.reduce((total, record) => total + (record.bytes || 0), 0);
    stats.textContent = `${ready} of ${group.episodes.length} ready · ${bytes(size)}`;
    const header = document.createElement('div');
    header.className = 'series-card-header';
    const image = document.createElement('img');
    image.className = 'series-poster';
    image.src = '/icon.svg';
    image.alt = '';
    image.width = 64;
    image.height = 96;
    const copy = document.createElement('div');
    copy.className = 'series-card-copy';
    copy.append(title, stats);
    const chevron = document.createElement('span');
    chevron.className = 'series-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    header.append(image, copy, chevron);
    summary.append(header);
    artwork.push({ image, group });
    const episodes = document.createElement('div');
    episodes.className = 'download-grid series-downloads';
    function showEpisodes() {
      if (episodes.hasChildNodes()) return;
      group.episodes.sort((a, b) => Number(a.item.episode) - Number(b.item.episode) || b.created - a.created);
      episodes.append(...group.episodes.map(renderDownload));
    }
    if (item.open) showEpisodes();
    item.addEventListener('toggle', () => {
      if (item.open) { expandedSeries.add(group.key); showEpisodes(); }
      else expandedSeries.delete(group.key);
    });
    item.append(summary, episodes);
    fragment.append(item);
  }
  if (!fragment.childNodes.length) {
    const empty = document.createElement('div'); empty.className = 'download-empty';
    const heading = document.createElement('h3');
    heading.textContent = groups.size ? 'No matching series' : activeController ? 'Download in progress' : 'No downloads yet';
    empty.append(heading);
    if (!activeController && !groups.size) {
      const hint = document.createElement('p');
      hint.textContent = 'Choose Download beside an episode to save it for offline viewing.';
      const browse = document.createElement('a');
      browse.href = '/';
      browse.textContent = 'Browse series';
      empty.append(hint, browse);
    }
    fragment.append(empty);
  }
  list.replaceChildren(fragment); list.setAttribute('aria-busy', 'false');
  if ('IntersectionObserver' in window) {
    const visibleGroups = new Map(artwork.map(({ image, group }) => [image, group]));
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const image = entry.target;
        observer.unobserve(image);
        void fillPoster(image, visibleGroups.get(image));
      }
    });
    posterObserver = observer;
    for (const { image } of artwork) observer.observe(image);
  } else {
    for (const { image, group } of artwork) void fillPoster(image, group);
  }
}

$('download-search').addEventListener('input', renderDownloads);
$('download-sort').addEventListener('change', renderDownloads);

async function choose(item, queue = []) {
  if (activeController) throw new Error('Finish or cancel the current download first.');
  resolveController?.abort(); resolveController = new AbortController();
  const controller = resolveController;
  candidate = { anime: String(item.anime), episode: String(item.episode), title: String(item.title || 'Episode').slice(0, 300), poster: posterPath(item.poster), type: item.type === 'dub' ? 'dub' : 'sub', server: String(item.server || '').slice(0, 80) };
  queuedEpisodes = queue;
  plan = null; $('download-choice').hidden = false; $('start-download').disabled = true;
  $('retry-source').hidden = true;
  $('choice-description').textContent = `${candidate.title} · Episode ${candidate.episode} · finding available quality…`;
  $('download-quality').replaceChildren(); $('download-subtitle').replaceChildren(new Option('None', '-1'));
  $('download-choice').scrollIntoView({ block: 'start' });
  try {
    const result = await resolveDownload(candidate, controller.signal);
    if (controller !== resolveController) return;
    plan = result;
    plan.variants.forEach((variant, index) => $('download-quality').add(new Option(variant.label, String(index))));
    const preferred = plan.variants.findIndex(variant => variant.label === '720p');
    if (preferred >= 0) $('download-quality').value = String(preferred);
    plan.subtitles.forEach((track, index) => $('download-subtitle').add(new Option(track.label, String(index))));
    const english = plan.subtitles.findIndex(track => /^en(?:g|[-_]|$)/i.test(track.lang) || /english/i.test(track.label));
    if (english >= 0 && candidate.type === 'sub') $('download-subtitle').value = String(english);
    $('choice-description').textContent = `${candidate.title} · Episode ${candidate.episode} · ${candidate.type.toUpperCase()}`;
    if (queuedEpisodes.length) $('choice-description').textContent += ' · Queue: ' + [candidate.episode, ...queuedEpisodes].join(', ');
    $('start-download').textContent = queuedEpisodes.length ? `Download ${queuedEpisodes.length + 1} episodes` : 'Download to this device';
    $('start-download').disabled = false; message('');
  } catch (error) {
    if (controller.signal.aborted) return;
    $('choice-description').textContent = `${candidate.title} · Episode ${candidate.episode}`;
    $('retry-source').hidden = false;
    message(error.message);
  }
}

$('download-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!plan || activeController) return;
  const controller = activeController = new AbortController();
  const item = { ...candidate }, selectedPlan = plan;
  $('start-download').disabled = true; $('download-progress').hidden = false;
  $('progress-title').textContent = `Episode ${item.episode} · ${item.title}`;
  $('download-progress-text').textContent = 'Preparing episode…'; $('download-meter').value = 0;
  $('cancel-download').disabled = false; message('');
  try {
    const quality = selectedPlan.variants[Number($('download-quality').value)].label;
    const subtitle = selectedPlan.subtitles[Number($('download-subtitle').value)]?.label;
    const episodes = [item.episode, ...queuedEpisodes];
    void fillPoster(new Image(), { key: item.anime, title: item.title, episodes: [{ item }] });
    const failures = [];
    let saved = 0;
    for (const [index, episode] of episodes.entries()) {
      if (controller.signal.aborted) break;
      const entry = { ...item, episode };
      $('progress-title').textContent = `Episode ${episode} · ${index + 1} of ${episodes.length}`;
      $('download-meter').value = 0;
      $('download-progress-text').textContent = 'Preparing episode…';
      try {
        const episodePlan = index ? await resolveDownload(entry, controller.signal) : selectedPlan;
        const qualityIndex = episodePlan.variants.findIndex(variant => variant.label === quality);
        const subtitleIndex = subtitle ? episodePlan.subtitles.findIndex(track => track.label === subtitle) : -1;
        if (qualityIndex < 0 || (subtitle && subtitleIndex < 0)) throw new Error('Selected quality or subtitles unavailable.');
        await saveDownload(entry, episodePlan, { quality: qualityIndex, subtitle: subtitleIndex }, record => {
          controller.downloadId = record.id;
          $('download-meter').value = record.total ? record.completed / record.total * 100 : 0;
          $('download-progress-text').textContent = record.status === 'downloading'
            ? `${record.completed} of ${record.total || '…'} files · ${bytes(record.bytes)} saved`
            : record.message;
        }, controller.signal);
        saved++;
      } catch (error) {
        if (!controller.signal.aborted) failures.push(`Episode ${episode}: ${error.message}`);
      }
    }
    message([`${saved} of ${episodes.length} episodes ready offline.`, controller.signal.aborted ? 'Queue canceled.' : '', ...failures].filter(Boolean).join(' '));
    $('download-choice').hidden = true;
  } catch (error) { message(controller.signal.aborted ? 'Download canceled. No partial media was kept.' : error.name === 'QuotaExceededError' ? 'Storage is full. Remove a download or choose a lower quality.' : error.message); }
  finally {
    activeController = null; $('start-download').disabled = !plan; $('cancel-download').disabled = true;
    $('download-progress').hidden = true;
    await refresh().catch(error => message(error.message));
  }
});
$('cancel-download').addEventListener('click', () => { activeController?.abort(); $('cancel-download').disabled = true; });
$('retry-source').addEventListener('click', () => { if (candidate) void choose(candidate, queuedEpisodes); });

function closePlayer() {
  saveOfflineProgress();
  current = null; hls?.destroy(); hls = null; video.onloadedmetadata = null;
  video.pause(); video.removeAttribute('src'); video.querySelectorAll('track').forEach(track => track.remove()); video.load();
  $('offline-player-section').hidden = true;
}

async function play(record) {
  await prepareOffline();
  if (!await withStorageTimeout(verifyDownload(record))) {
    record.status = 'missing';
    record.message = 'Some download files are missing. Download this episode again.';
    renderDownloads();
    throw new Error(record.message);
  }
  closePlayer();
  nextAfterRemoval.hidden = true;
  const entry = serverHistory.find(entry => episodeMatch(entry, record.item));
  if (entry?.completed || entry?.updated > (record.playedAt || 0)) {
    record = { ...record, position: entry.completed ? 0 : entry.position, watched: Boolean(entry.completed || record.watched) };
  }
  current = record;
  offlineNext = (await listDownloads()).filter(other => other.status === 'ready' && other.item.anime === record.item.anime &&
    Number(other.item.episode) > Number(record.item.episode)).sort((a, b) => Number(a.item.episode) - Number(b.item.episode))[0];
  video.episodeControls.setMarkers(record.markers);
  $('offline-player-section').hidden = false; $('offline-player-error').hidden = true;
  $('offline-player-title').textContent = `${record.item.title} · Episode ${record.item.episode}`;
  video.onloadedmetadata = () => { if (current?.id === record.id && record.position > 1 && record.position < video.duration) video.currentTime = record.position; };
  if (record.subtitle) {
    const track = document.createElement('track'); track.kind = 'subtitles'; track.label = record.subtitle.label;
    track.srclang = record.subtitle.lang; track.src = record.subtitle.path; track.default = true; video.append(track);
  }
  const source = packagePath(record.id);
  const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
  if (nativeHls && /Apple/.test(navigator.vendor)) video.src = source;
  else if (window.Hls?.isSupported()) {
    hls = new Hls({ enableWorker: true });
    hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) playerError('This downloaded episode could not play. Check device codec support or download it again.'); });
    hls.loadSource(source); hls.attachMedia(video);
  } else if (nativeHls) video.src = source;
  else { closePlayer(); throw new Error('This browser does not support offline HLS playback. Try a current Safari or Chrome browser.'); }
  $('offline-player-title').focus(); $('offline-player-section').scrollIntoView({ block: 'start' });
  // Tap Play after opening: iPhone may reject playback after asynchronous validation.
}
function playerError(text) { $('offline-player-error').textContent = text; $('offline-player-error').hidden = false; }
video.addEventListener('error', () => { if (current && video.error) playerError('This downloaded episode could not play. It may be incomplete or use an unsupported codec.'); });
video.addEventListener('timeupdate', () => {
  if (current && Date.now() - progressTime > 5000) { progressTime = Date.now(); saveOfflineProgress(); }
});
video.addEventListener('pause', () => { saveOfflineProgress(); });
video.addEventListener('ended', async () => {
  const record = current;
  if (!record || !autoRemove.checked || record.removing) return;
  record.removing = true;
  record.watched = true;
  const next = offlineNext;
  try {
    // Record completion locally before releasing the downloaded media.
    await savePosition(record, 0, true);
    if (current === record) closePlayer();
    void syncProgress();
    await removeDownload(record.id, { wait: true });
    await refresh();
    message(`Episode ${record.item.episode} finished. Its download was removed from this device.`);
    if (next && !current) {
      nextAfterRemoval.onclick = () => play(next).catch(error => message(error.message));
      nextAfterRemoval.hidden = false;
    }
  } catch {
    record.removing = false;
    message('The finished episode could not be removed automatically. You can remove it from Downloads.');
  }
});
$('close-offline-player').addEventListener('click', closePlayer);
$('refresh-downloads').addEventListener('click', () => refresh().catch(error => message(error.message)));
protectionButton.addEventListener('click', async () => {
  if (requestingProtection || !navigator.storage?.persist) return;
  requestingProtection = true;
  protectionButton.disabled = true;
  protectionButton.textContent = 'Requesting protection…';
  $('storage-persistence').textContent = 'Waiting for the browser to respond.';
  try {
    const granted = await navigator.storage.persist();
    if (granted) showStorageProtection('protected');
    else showStorageProtection('standard', 'The browser did not grant protection. Your downloads are still saved on this device.');
  } catch {
    showStorageProtection('unknown', 'The browser could not complete the request. You can try again.');
  } finally {
    requestingProtection = false;
    protectionButton.disabled = false;
    protectionButton.textContent = 'Request storage protection';
  }
});
window.addEventListener('beforeunload', event => { if (activeController) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('pagehide', () => { activeController?.abort(); saveOfflineProgress(); });
window.addEventListener('online', () => { void syncProgress().then(refresh).catch(() => {}); });

async function init() {
  if (!supportsDownloads()) {
    autoRemove.disabled = true;
    message('Offline downloads are unavailable in this browser. Use a current Safari or Chrome browser with website storage enabled.');
    $('saved-downloads').textContent = 'Local downloads cannot be accessed in this browser.';
    $('storage-available').textContent = 'Device storage is unavailable.';
    showStorageProtection('unavailable');
    $('refresh-downloads').disabled = true;
    $('saved-downloads').setAttribute('aria-busy', 'false'); $('protect-downloads').disabled = true; return;
  }
  try {
    await refresh();
    void syncProgress().then(refresh).catch(() => {});
    const query = new URLSearchParams(location.search);
    if (query.has('play')) {
      const record = downloadRecords.find(item => item.id === query.get('play') && item.status === 'ready');
      history.replaceState(null, '', '/offline.html');
      if (record) {
        await play(record).catch(error => message(error.message));
      } else {
        message('That episode is no longer ready offline on this device.');
      }
    } else if (query.has('anime') && query.has('episode')) {
      const [episode, ...queue] = [...new Set(query.get('episode').split(','))].slice(0, 30);
      await choose({ anime: query.get('anime'), episode, title: query.get('title'), poster: query.get('poster'), type: query.get('type'), server: query.get('server') }, queue);
      history.replaceState(null, '', '/offline.html');
    }
  } catch (error) { message(error.message); $('saved-downloads').setAttribute('aria-busy', 'false'); $('storage-available').textContent = 'Device storage could not be checked.';
    showStorageProtection('unknown'); }
}
void init();
