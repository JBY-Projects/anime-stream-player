const progressPrefix = "aniwatch-progress:";

function attachEpisodeControls(video, { completed, next = () => null }) {
  const bar = document.createElement("div");
  bar.className = "episode-playback-actions";
  video.after(bar);
  function control(label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = action;
    bar.append(button);
    return button;
  }
  let markers = {}, finished = false;
  const intro = control("Skip intro", () => { video.currentTime = range("intro").end; });
  const outro = control("Skip outro", () => {
    finish();
    video.currentTime = Math.min(range("outro").end, video.duration);
  });
  const mark = control("Mark watched", finish);
  const playNext = control("Play next", () => next()?.());
  function range(kind) {
    const marker = markers[kind];
    if (!marker || !Number.isFinite(video.duration)) return null;
    const { start, end } = marker;
    return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start &&
      end <= video.duration + 1 && (kind !== "outro" || end >= video.duration - 3) ? marker : null;
  }
  function inside(kind) {
    const marker = range(kind);
    return Boolean(marker && video.currentTime >= marker.start && video.currentTime < marker.end);
  }
  function finish() {
    if (finished || !video.videoWidth) return;
    finished = true;
    completed();
    update();
  }
  function update() {
    bar.hidden = !video.videoWidth;
    intro.hidden = !inside("intro");
    outro.hidden = !inside("outro");
    mark.hidden = finished;
    playNext.hidden = !finished || !next();
  }
  video.episodeControls = {
    setMarkers(value) { markers = value || {}; finished = false; update(); },
    atOutro() { return inside("outro"); },
  };
  for (const event of ["loadedmetadata", "timeupdate", "emptied", "ended"]) {
    video.addEventListener(event, () => {
      if (event === "ended" || inside("outro")) finish();
      update();
    });
  }
  update();
}

function rememberOfflineProgress(entry) {
  const key = progressPrefix + entry.anime + ":" + entry.episode;
  const previous = JSON.parse(localStorage.getItem(key) || "null");
  localStorage.setItem(key, JSON.stringify({ ...entry, completed: entry.completed || Boolean(previous?.completed) }));
}

async function reconcilePlaybackProgress() {
  async function reconcile() {
    const entries = Object.keys(localStorage).filter(key => key.startsWith(progressPrefix));
    const response = await fetch("/api/library", { cache: "no-store" });
    if (!response.ok) return null;
    const library = await response.json();
    let changed = false;
    for (const key of entries) {
      const pending = localStorage.getItem(key);
      if (!pending) continue;
      const result = await fetch("/api/library/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": library.csrf },
        body: pending,
      });
      if (!result.ok) continue;
      if (localStorage.getItem(key) === pending) localStorage.removeItem(key);
      changed = true;
    }
    if (!changed) return library;
    const refreshed = await fetch("/api/library", { cache: "no-store" });
    return refreshed.ok ? refreshed.json() : null;
  }
  try {
    return navigator.locks ? await navigator.locks.request("aniwatch-progress-sync", reconcile) : await reconcile();
  } catch {
    return null;
  }
}
