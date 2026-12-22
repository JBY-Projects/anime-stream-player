let libraryState;
let activeView = "browse";
let navigation = 0;
const titleCards = new Map();
const posterLookups = new Set();

function libraryPoster(item) {
  return item.poster || titleCards.get(item.anime)?.poster || "";
}

async function recoverPosters() {
  for (const item of [...libraryState.saved, ...libraryState.history]) {
    if (item.poster || posterLookups.has(item.anime)) continue;
    posterLookups.add(item.anime);
    try {
      let poster = libraryPoster(item);
      if (!poster) {
        const result = await readApi("/api/anime/search?" + new URLSearchParams({ q: item.title }));
        poster = result.results.find(title => extractAnimeId(title.href) === item.anime)?.poster;
      }
      if (!poster) continue;
      await libraryWrite("poster", { anime: item.anime, poster });
      for (const row of [...libraryState.saved, ...libraryState.history]) {
        if (row.anime === item.anime) row.poster = poster;
      }
      renderLibrary();
    } catch {
      // Keep the fallback artwork when the catalog is temporarily unavailable.
    }
  }
}

function setCardPoster(image, poster, placeholder) {
  image.addEventListener("error", () => {
    placeholder.classList.add("resume-placeholder");
    image.src = "/icon.svg";
  }, { once: true });
  if (!poster) placeholder.classList.add("resume-placeholder");
  image.src = fullUrl(poster || "/icon.svg");
}

function openTitle(item, episode) {
  const details = { ...titleCards.get(item.anime), ...item };
  return navigate({ view: episode ? "watch" : "series", item: details, episode });
}

function stopPlayback() {
  window.flushProgress();
  ++streamRequest;
  if (hls) { hls.destroy(); hls = null; }
  media.onloadedmetadata = null;
  media.removeAttribute("src");
  media.load();
  currentEp = null;
}

let seriesDetails = {};

function renderSeriesFacts(details, count) {
  const facts = document.getElementById("series-facts");
  const labels = [details.format, details.year, count ? count + (count === 1 ? " episode" : " episodes") : "",
    details.status, details.studio, ...(details.genres || [])];
  facts.replaceChildren(...labels.filter(Boolean).map(label => {
    const fact = document.createElement("li");
    fact.textContent = label;
    return fact;
  }));
}

async function navigate(state, record = true) {
  const version = ++navigation;
  if (record) history.pushState(state, "", "#" + state.view);
  const { item, episode, view } = state;
  showView(view);
  if (!item) {
    stopPlayback();
    if (record) window.scrollTo(0, 0);
    return;
  }
  document.getElementById("title-name").textContent = item.title;
  if (view === "series") {
    const synopsis = document.getElementById("title-synopsis");
    synopsis.textContent = "";
    seriesDetails = {};
    renderSeriesFacts(seriesDetails, 0);
    void readApi(`/api/anime/${item.anime}/details?${new URLSearchParams({ title: item.title })}`)
      .then(details => {
        if (version !== navigation) return;
        seriesDetails = details;
        synopsis.textContent = details.synopsis || "";
        renderSeriesFacts(details, document.querySelectorAll("#eps button").length);
      })
      .catch(() => {});
  }
  const poster = document.getElementById("title-poster");
  poster.hidden = !item.poster;
  if (item.poster) poster.src = fullUrl(item.poster);
  if (episode) document.getElementById("watch-title").textContent = item.title + " · Episode " + episode;
  if (currentAnimeId !== item.anime || !document.querySelector("#eps button")) {
    await loadEpisodes(item.anime, item.title);
  }
  if (version !== navigation) return;
  renderSeriesLibrary();
  if (view === "series") renderSeriesFacts(seriesDetails, document.querySelectorAll("#eps button").length);
  if (episode) {
    const buttons = [...document.querySelectorAll("#eps button")];
    const index = buttons.findIndex(button => button.dataset.episode === episode);
    for (const button of buttons) button.classList.toggle("active", button.dataset.episode === episode);
    const next = document.getElementById("next-episode");
    const nextButton = index >= 0 ? buttons[index + 1] : null;
    next.hidden = !nextButton;
    next.onclick = () => nextButton?.click();
    if (currentEp !== episode) await playEpisode(item.anime, episode);
  } else {
    stopPlayback();
    document.querySelectorAll("#eps .active").forEach(button => button.classList.remove("active"));
    document.getElementById("next-episode").hidden = true;
  }
  if (version === navigation) document.getElementById(episode ? "watch-title" : "title-name").focus();
}

function restoreRoute() {
  const view = location.hash.slice(1) || "browse";
  const state = history.state;
  if (["browse", "saved", "history"].includes(view)) {
    return navigate({ view }, false);
  }
  const validSeries = typeof state?.item?.title === "string" && /^[0-9]{1,20}$/.test(state?.item?.anime);
  const validEpisode = /^[0-9]{1,12}(?:\.[0-9]{1,6})?$/.test(state?.episode);
  if (state?.view === view && validSeries && (view === "series" || (view === "watch" && validEpisode))) {
    return navigate(state, false);
  }
  history.replaceState({ view: "browse" }, "", "#browse");
  libraryStatus("That page is unavailable. Choose a title from Browse.", "notice");
  return navigate({ view: "browse" }, false);
}

window.addEventListener("popstate", restoreRoute);

document.querySelector(".brand-home").addEventListener("click", event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate({ view: "browse" });
  loadHome();
});

async function readApi(url) {
  let response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error("Could not reach the server. Check your connection and try again.");
  }
  if (response.status === 401) {
    location.assign("/login");
    throw new Error("Please sign in again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The request failed. Try again.");
  return data;
}
let playback;
let lastSave = 0;
const media = document.getElementById("v");
attachEpisodeControls(media, {
  completed: () => savePlaybackProgress(true),
  next: () => {
    const next = document.getElementById("next-episode");
    return next.hidden ? null : () => next.click();
  },
});

let toastTimer;
const toast = document.getElementById("toast");
const dismissToast = () => {
  clearTimeout(toastTimer);
  toast.hidden = true;
  document.getElementById("library-status").textContent = "";
};
document.getElementById("dismiss-toast").addEventListener("click", dismissToast);

function libraryStatus(message, tone = "success") {
  clearTimeout(toastTimer);
  toast.dataset.tone = tone;
  document.getElementById("toast-icon").textContent = tone === "success" ? "✓" : "!";
  toast.hidden = false;
  document.getElementById("library-status").textContent = message;
  toastTimer = setTimeout(dismissToast, 4500);
}

async function refreshLibrary() {
  const response = await fetch("/api/library", { cache: "no-store" });
  if (response.status === 401) return location.assign("/login");
  if (!response.ok) throw new Error("Could not load your library.");
  libraryState = await reconcilePlaybackProgress() || await response.json();
  const tags = document.getElementById("save-tag");
  const selected = tags.value;
  tags.replaceChildren(...libraryState.tags.map(tag => new Option(tag)));
  if (libraryState.tags.includes(selected)) tags.value = selected;
  renderLibrary();
  void recoverPosters();
}

async function libraryWrite(action, payload, keepalive = false) {
  if (!libraryState) throw new Error("Your library is still loading.");
  const response = await fetch("/api/library/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": libraryState.csrf },
    body: JSON.stringify(payload),
    keepalive,
  });
  if (response.status === 401) {
    location.assign("/login");
    throw new Error("Your session expired. Sign in again.");
  }
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || "Could not save the change. Try again.");
  }
}

function showView(view) {
  activeView = view;
  const collection = view === "saved" || view === "history";
  const browse = document.getElementById("browse");
  browse.hidden = collection;
  browse.dataset.screen = view;
  document.getElementById("collection").hidden = !collection;
  for (const button of document.querySelectorAll("[data-view]")) {
    button.setAttribute("aria-pressed", button.dataset.view === view);
  }
  renderLibrary();
}

function libraryButton(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", action);
  return button;
}

function watchedTime(position) {
  const seconds = Math.floor(position);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function entryRow(item, removeAction) {
  const row = document.createElement("div");
  row.className = item.episode ? "library-row history-row" : "library-row saved-row";
  const poster = document.createElement("img");
  const artwork = document.createElement("div");
  artwork.className = "resume-artwork";
  setCardPoster(poster, libraryPoster(item), artwork);
  artwork.append(poster);
  poster.alt = "";
  poster.loading = "lazy";
  const title = document.createElement("strong");
  title.textContent = item.title;
  const subtitle = document.createElement("span");
  subtitle.textContent = item.episode
    ? `Episode ${item.episode} · ${item.completed ? "Watched" : watchedTime(item.position) + " watched"}`
    : item.tag;
  const details = document.createElement("div");
  details.className = "entry-details";
  details.append(title, subtitle);
  const actions = document.createElement("div");
  actions.className = "entry-actions";
  row.append(artwork, details, actions);
  const primary = libraryButton(item.episode ? (item.completed ? "Watch again" : "Resume") : "Open series",
    () => openTitle(item, item.episode));
  primary.className = "entry-primary";
  actions.append(primary);
  const secondary = document.createElement("div");
  secondary.className = "entry-secondary";
  if (removeAction === "remove" && item.dismissed && !item.completed) {
    const restore = libraryButton("Restore", () => {
      handleLibraryAction("restore", item, "Restored to Continue Watching.");
    });
    restore.setAttribute("aria-label", "Restore to Continue Watching");
    restore.title = "Restore to Continue Watching";
    secondary.append(restore);
  }
  if (removeAction) {
    const remove = libraryButton("Remove", async () => {
      const description = removeAction === "remove"
        ? `Remove Episode ${item.episode} from History and clear its saved position?`
        : `Remove “${item.title}” from ${item.tag}?`;
      if (!window.confirm(description)) return;
      try {
        if (removeAction === "remove" && playback?.anime === item.anime && playback.episode === item.episode) {
          playback = null;
        }
        await libraryWrite(removeAction, item);
        await refreshLibrary();
      } catch (error) {
        libraryStatus(error.message, "error");
      }
    });
    remove.className = "entry-remove";
    secondary.append(remove);
  }
  if (secondary.childElementCount) actions.append(secondary);
  return row;
}

function resumeCard(item) {
  const card = document.createElement("article");
  card.className = "resume-card";
  const artwork = document.createElement("div");
  artwork.className = "resume-artwork";
  const image = document.createElement("img");
  setCardPoster(image, libraryPoster(item), artwork);
  image.alt = "";
  artwork.append(image);

  const body = document.createElement("div");
  body.className = "resume-details";
  const title = document.createElement("strong");
  title.textContent = item.title;
  const timestamp = watchedTime(item.position);
  const caption = document.createElement("span");
  caption.textContent = `Episode ${item.episode} · ${timestamp} watched`;
  const actions = document.createElement("div");
  actions.className = "resume-actions";
  actions.append(
    libraryButton("Resume", () => openTitle(item, item.episode)),
    libraryButton("Hide", async () => {
      try {
        await libraryWrite("dismiss", item);
        await refreshLibrary();
        libraryStatus("Hidden from Continue Watching.");
      } catch (error) {
        libraryStatus(error.message, "error");
      }
    })
  );
  body.append(title, caption, actions);
  card.append(artwork, body);
  return card;
}

function renderContinueWatching() {
  if (!libraryState) return;
  const filtering = document.getElementById("q").value.trim() || document.getElementById("genre").value;
  const section = document.getElementById("continue");
  const ongoing = filtering ? [] : libraryState.history.filter(item => !item.completed && !item.dismissed).slice(0, 5);
  section.hidden = !ongoing.length;
  document.getElementById("continue-items").replaceChildren(...ongoing.map(resumeCard));
}

const listPages = { episodes: 0, saved: 0, history: 0 };
let pagedAnime = null;
let seriesDownloads = new Map();
let checkedDownloadAnime;
let downloadCheck = 0;

async function refreshSeriesDownloads(anime) {
  const check = ++downloadCheck;
  const ready = new Map();
  try {
    const { listDownloads, verifyDownload } = await import('/offline-store.mjs');
    for (const record of await listDownloads()) {
      if (check !== downloadCheck) return;
      if (String(record.item.anime) !== anime || record.status !== 'ready') continue;
      const episode = String(record.item.episode);
      if (!ready.has(episode) && await verifyDownload(record)) ready.set(episode, record.id);
    }
  } catch { /* Online episode actions still work when local storage is unavailable. */ }
  if (check !== downloadCheck || activeView !== 'series' || String(currentAnimeId) !== anime) return;
  const changed = ready.size !== seriesDownloads.size ||
    [...ready].some(([episode, id]) => seriesDownloads.get(episode) !== id);
  seriesDownloads = ready;
  if (changed) {
    for (const episode of ready.keys()) downloadSelection.delete(episode);
    renderSeriesLibrary();
  }
}

function refreshVisibleDownloads() {
  if (activeView === 'series' && currentAnimeId) void refreshSeriesDownloads(String(currentAnimeId));
}
window.addEventListener('pageshow', refreshVisibleDownloads);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshVisibleDownloads();
});
const downloadSelection = new Set();
function downloadLink(episodes) {
  return "/offline.html?" + new URLSearchParams({ anime: String(currentAnimeId), episode: episodes.join(","), title: currentTitle, poster: libraryPoster(history.state?.item || { anime: String(currentAnimeId) }), type: document.getElementById("selType").value });
}
const episodeIconPaths = {
  watched: "M5 12l4 4L19 6",
  offline: "M8 5v14l11-7z",
  unwatched: "M3 12a9 9 0 1 1 9 9M3 12V6m0 6h6",
  download: "M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4",
  select: "M9 6h11M9 12h11M9 18h11M3 6l1 1 2-2m-3 7 1 1 2-2m-3 7 1 1 2-2",
  close: "m6 6 12 12M6 18 18 6",
};
function setEpisodeIcon(control, icon, label) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  path.setAttribute("d", episodeIconPaths[icon]);
  svg.append(path);
  control.replaceChildren(svg);
  control.classList.add("episode-icon");
  control.title = label;
  control.setAttribute("aria-label", label);
}
let selectingDownloads = false;
const queueButton = document.getElementById("queue-downloads");
const selectionToggle = document.getElementById("toggle-selection");
const selectionCount = document.getElementById("selection-count");
function updateEpisodeToolbar(show) {
  document.getElementById("episode-toolbar").hidden = !show;
  setEpisodeIcon(selectionToggle, selectingDownloads ? "close" : "select", selectingDownloads ? "Cancel selection" : "Select episodes");
  setEpisodeIcon(queueButton, "download", `Download selected episodes (${downloadSelection.size})`);
  selectionToggle.setAttribute("aria-pressed", String(selectingDownloads));
  selectionCount.hidden = queueButton.hidden = !selectingDownloads;
  selectionCount.textContent = `${downloadSelection.size} selected`;
  queueButton.disabled = !downloadSelection.size;
}
selectionToggle.onclick = () => {
  selectingDownloads = !selectingDownloads;
  if (!selectingDownloads) downloadSelection.clear();
  renderSeriesLibrary();
};
queueButton.onclick = () => location.assign(downloadLink([...downloadSelection].sort((a, b) => Number(a) - Number(b))));

function paginate(items, size, key, container, render) {
  const pages = Math.ceil(items.length / size);
  const page = listPages[key] = Math.max(0, Math.min(listPages[key], pages - 1));
  const start = page * size;
  const label = key === "episodes" ? "Episodes" : key === "history" ? "History" : "Titles";
  function controls(position) {
    const nav = document.createElement("nav");
    nav.className = "pagination";
    nav.dataset.position = position;
    nav.setAttribute("aria-label", `${label} pagination, ${position}`);
    nav.hidden = pages <= 1;
    const summary = document.createElement("p");
    summary.className = "pagination-summary";
    summary.textContent = `${label} ${start + 1}–${Math.min(start + size, items.length)} of ${items.length}`;
    summary.setAttribute("aria-live", "polite");
    const group = document.createElement("div");
    group.className = "pagination-controls";
    function change(target, focus) {
      listPages[key] = target;
      render();
      const replacement = container.querySelector('.pagination');
      const control = replacement?.querySelector(`[data-focus="${focus}"]:not(:disabled)`) || replacement?.querySelector(window.matchMedia('(max-width: 40rem)').matches ? 'select' : '[aria-current="page"]');
      control?.focus({ preventScroll: true });
      container.scrollIntoView({ block: "start", behavior: "instant" });
    }
    const previous = libraryButton("Previous", () => change(page - 1, "previous"));
    previous.dataset.focus = "previous";
    previous.disabled = page === 0;
    const next = libraryButton("Next", () => change(page + 1, "next"));
    next.dataset.focus = "next";
    next.disabled = page >= pages - 1;
    for (const [button, label, glyph] of [[previous, "Previous", "‹"], [next, "Next", "›"]]) {
      button.className = "pagination-direction";
      button.setAttribute("aria-label", `${label} page`);
      const text = document.createElement("span");
      text.className = "pagination-direction-label";
      text.textContent = label;
      const arrow = document.createElement("span");
      arrow.className = "pagination-chevron";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = glyph;
      button.replaceChildren(text, arrow);
    }
    const numbers = document.createElement("div");
    numbers.className = "pagination-pages";
    const visible = [...new Set([0, page - 1, page, page + 1, pages - 1])].filter(value => value >= 0 && value < pages).sort((a, b) => a - b);
    visible.forEach((value, index) => {
      if (index && value - visible[index - 1] > 1) {
        const gap = document.createElement("span");
        gap.className = "pagination-gap";
        gap.textContent = "…";
        gap.setAttribute("aria-hidden", "true");
        numbers.append(gap);
      }
      const button = libraryButton(String(value + 1), () => change(value, `page-${value}`));
      button.dataset.focus = `page-${value}`;
      button.setAttribute("aria-label", `Page ${value + 1}`);
      if (value === page) button.setAttribute("aria-current", "page");
      numbers.append(button);
    });
    const select = document.createElement("select");
    select.className = "pagination-select";
    select.dataset.focus = "select";
    select.setAttribute("aria-label", `Choose ${label.toLowerCase()} page`);
    for (let index = 0; index < pages; index++) select.add(new Option(`Page ${index + 1} of ${pages}`, String(index)));
    select.value = String(page);
    select.addEventListener("change", () => change(Number(select.value), "select"));
    group.append(previous, numbers, select, next);
    nav.append(summary, group);
    return nav;
  }
  return { visible: items.slice(start, start + size), footer: controls("bottom") };
}

function renderSeriesLibrary() {
  if (!["series", "watch"].includes(activeView)) return;
  const anime = String(currentAnimeId || "");
  const title = currentTitle;
  if (activeView === "series" && checkedDownloadAnime !== anime) {
    checkedDownloadAnime = anime;
    seriesDownloads = new Map();
    void refreshSeriesDownloads(anime);
  }
  if (pagedAnime !== anime) {
    pagedAnime = anime;
    downloadSelection.clear();
    selectingDownloads = false;
    listPages.episodes = 0;
  }
  const entries = (libraryState?.history || []).filter(item => item.anime === anime);
  const saved = (libraryState?.saved || []).filter(item => item.anime === anime);
  const buttons = [...document.querySelectorAll("#eps button")];
  const tags = document.getElementById("series-tags");
  document.getElementById("series-library-label").textContent = saved.length ? "In My List" : "";
  tags.replaceChildren(...saved.map(item => {
    const chip = document.createElement("span");
    chip.className = "series-tag-chip";
    const name = document.createElement("span");
    name.textContent = item.tag;
    const remove = libraryButton("×", () => {
      if (!window.confirm(`Remove “${item.tag}” from this series?`)) return;
      handleLibraryAction("unsave", item, "Tag removed from this series.");
    });
    remove.setAttribute("aria-label", "Remove " + item.tag + " tag");
    chip.append(name, remove);
    return chip;
  }));

  const latest = entries.find(item => buttons.some(button => button.dataset.episode === item.episode));
  const selected = buttons.find(button => button.dataset.episode === latest?.episode);
  const next = latest?.completed ? selected?.nextElementSibling : selected;
  const start = latest ? next || buttons.find(button => !entries.some(item =>
    item.episode === button.dataset.episode && item.completed)) || buttons[0] : buttons[0];
  const primary = document.getElementById("series-play");
  primary.replaceChildren();
  if (start) {
    const episode = start.dataset.episode;
    const label = latest && !latest.completed
      ? `Resume Episode ${episode} · ${watchedTime(latest.position)}`
      : latest ? (next ? `Watch next · Episode ${episode}` : `Watch Episode ${episode}`) : "Start watching";
    primary.append(libraryButton(label, () => start.click()));
  }

  updateEpisodeToolbar(activeView === "series" && buttons.length > 0 && Boolean(libraryState));
  const progress = document.getElementById("episode-progress");
  progress.replaceChildren();
  const pagination = activeView === "series" ? paginate(buttons, 20, "episodes", progress, renderSeriesLibrary) : null;
  const pageButtons = pagination?.visible ?? buttons;
  for (const button of buttons) {
    const episode = button.dataset.episode;
    const entry = entries.find(item => item.episode === episode);
    const state = entry?.completed ? "Watched" : entry ? "In progress" : "";
    button.dataset.status = state;
    button.setAttribute("aria-label", state ? `Episode ${episode}, ${state}` : episode);
    if (activeView !== "series" || !libraryState || !pageButtons.includes(button)) continue;
    const row = document.createElement("div");
    const play = libraryButton("Episode " + episode, () => button.click());
    play.className = "series-episode-play";
    const status = document.createElement("span");
    status.className = "series-episode-state";
    status.dataset.state = state;
    status.textContent = state || "Unwatched";
    const toggle = libraryButton(entry?.completed ? "Mark unwatched" : "Mark watched", () => {
      if (entry?.completed && !window.confirm(`Mark Episode ${episode} unwatched and clear its saved position?`)) return;
      handleLibraryAction(entry?.completed ? "remove" : "progress",
        { anime, episode, title, position: entry?.position ?? 0, completed: true },
        entry?.completed ? "Episode marked unwatched." : "Episode marked watched.");
    });
    setEpisodeIcon(toggle, entry?.completed ? "unwatched" : "watched", toggle.textContent + " · Episode " + episode);
    const info = document.createElement("div");
    info.className = "series-episode-info";
    const metadata = document.createElement("div");
    metadata.className = "episode-metadata";
    metadata.append(status);
    const savedId = seriesDownloads.get(episode);
    if (savedId) {
      const badge = document.createElement("span");
      badge.className = "episode-offline-badge";
      badge.textContent = "Ready offline";
      metadata.append(badge);
    }
    info.append(play, metadata);
    const actions = document.createElement("div");
    actions.className = "episode-actions";
    const download = document.createElement("a");
    download.href = savedId ? "/offline.html?" + new URLSearchParams({ play: savedId }) : downloadLink([episode]);
    setEpisodeIcon(download, savedId ? "offline" : "download",
      savedId ? `Watch episode ${episode} offline` : `Download episode ${episode}`);
    download.classList.toggle("episode-offline-action", Boolean(savedId));
    const selection = document.createElement("input");
    selection.type = "checkbox";
    selection.checked = Boolean(savedId) || downloadSelection.has(episode);
    selection.disabled = Boolean(savedId);
    selection.setAttribute("aria-label", savedId ? `Episode ${episode} is already downloaded` : `Select episode ${episode} for download`);
    selection.onchange = () => {
      if (selection.checked && downloadSelection.size >= 30) {
        selection.checked = false;
        libraryStatus("Select up to 30 episodes per queue.", "notice");
        return;
      }
      if (selection.checked) downloadSelection.add(episode);
      else downloadSelection.delete(episode);
      row.classList.toggle("is-selected", selection.checked);
      updateEpisodeToolbar(true);
    };
    row.className = "episode-row";
    row.classList.toggle("is-selected", !savedId && selection.checked);
    if (selectingDownloads) row.append(selection, info);
    else {
      actions.append(toggle, download);
      row.append(info, actions);
    }
    progress.append(row);
  }
  if (pagination) progress.append(pagination.footer);
}

function renderLibrary() {
  if (!libraryState) return;
  renderSeriesLibrary();
  renderContinueWatching();
  if (activeView !== "saved" && activeView !== "history") return;
  const history = activeView === "history";
  const filter = document.getElementById("tag-filter");
  const selected = filter.value;
  filter.replaceChildren(new Option("All tags", ""), ...libraryState.tags.map(tag => new Option(tag)));
  if (libraryState.tags.includes(selected)) filter.value = selected;
  document.querySelector(".saved-toolbar").hidden = history;
  const items = history ? libraryState.history : libraryState.saved.filter(item => !filter.value || item.tag === filter.value);
  document.getElementById("collection-title").textContent = history ? "Watch History" : "My List";
  document.getElementById("tag-form").hidden = history;
  document.getElementById("collection").classList.toggle("history-collection", history);
  const target = document.getElementById("collection-items");
  target.replaceChildren();
  const pagination = paginate(items, 12, history ? "history" : "saved", target, renderLibrary);
  target.append(...pagination.visible.map(item => entryRow(item, history ? "remove" : "unsave")));
  target.append(pagination.footer);
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "collection-empty";
    empty.textContent = history ? "Your watched episodes will appear here."
      : filter.value ? "No saved titles have this tag." : "Save a title from its series page to build your list.";
    target.append(empty);
  }
}

async function handleLibraryAction(action, payload, message) {
  try {
    await libraryWrite(action, payload);
    await refreshLibrary();
    libraryStatus(message);
  } catch (error) {
    libraryStatus(error.message, "error");
  }
}

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    navigate({ view: button.dataset.view });
    refreshLibrary().catch(error => libraryStatus(error.message, "error"));
  });
});

document.getElementById("save-form").addEventListener("submit", event => {
  event.preventDefault();
  handleLibraryAction("save", {
    anime: String(currentAnimeId), title: currentTitle, poster: libraryPoster(history.state?.item || {}), tag: document.getElementById("save-tag").value,
  }, "Saved to My List.");
});

document.getElementById("tag-form").addEventListener("submit", event => {
  event.preventDefault();
  const input = document.getElementById("new-tag");
  const tag = input.value.trim();
  if (!tag) {
    libraryStatus("Enter a tag name.", "notice");
    input.focus();
    return;
  }
  if (libraryState?.tags.some(name => name.toLowerCase() === tag.toLowerCase())) {
    libraryStatus("That tag already exists.", "notice");
    return;
  }
  handleLibraryAction("tag", { tag }, "Tag available in My List.");
});

document.getElementById("logout").addEventListener("click", async () => {
  try {
    await savePlaybackProgress();
    const response = await fetch("/logout", {
      method: "POST", headers: { "X-CSRF-Token": libraryState.csrf },
    });
    if (!response.ok) throw new Error("Sign out failed. Try again.");
    location.assign("/login");
  } catch (error) {
    libraryStatus(error.message, "error");
  }
});

window.resumeProgress = (anime, episode) => {
  playback = { anime: String(anime), episode, title: currentTitle, poster: libraryPoster(history.state?.item || { anime: String(anime) }) };
  lastSave = Date.now();
  const entry = libraryState?.history.find(item => item.anime === playback.anime && item.episode === episode);
  if (entry && !entry.completed && entry.position < media.duration) media.currentTime = entry.position;
};

function savePlaybackProgress(completed = false) {
  if (!playback || !libraryState || !Number.isFinite(media.currentTime) || (!completed && media.currentTime < 1)) return;
  lastSave = Date.now();
  const previousEntry = libraryState.history.find(item => item.anime === playback.anime && item.episode === playback.episode);
  const nearEnd = media.episodeControls.atOutro();
  const entry = {
    ...playback,
    position: completed || media.ended || nearEnd || previousEntry?.completed ? 0 : media.currentTime,
    playedAt: Date.now() / 1000,
    completed: Boolean(completed || media.ended || nearEnd || previousEntry?.completed),
    dismissed: previousEntry?.dismissed,
    poster: playback.poster || previousEntry?.poster,
  };
  const previous = libraryState.history.filter(item => item.anime !== entry.anime || item.episode !== entry.episode);
  libraryState.history = [entry, ...previous];
  renderContinueWatching();
  return libraryWrite("progress", entry, true).catch(error => libraryStatus(error.message, "error"));
}

window.flushProgress = () => {
  const pending = savePlaybackProgress();
  playback = null;
  return pending;
};

media.addEventListener("timeupdate", () => {
  if (Date.now() - lastSave >= 10000) savePlaybackProgress();
});
media.addEventListener("pause", () => savePlaybackProgress());
media.addEventListener("ended", () => savePlaybackProgress(true));
window.addEventListener("pagehide", () => savePlaybackProgress());
window.addEventListener("online", () => refreshLibrary().catch(() => {}));
refreshLibrary().catch(error => libraryStatus(error.message, "error"));

document.getElementById("tag-filter").addEventListener("change", () => { listPages.saved = 0; renderLibrary(); });
restoreRoute();
loadHome();
