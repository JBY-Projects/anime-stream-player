let libraryState;
let activeView = "browse";
let playback;
let lastSave = 0;
const media = document.getElementById("v");

function libraryStatus(message) {
  document.getElementById("library-status").textContent = message;
}

async function refreshLibrary() {
  const response = await fetch("/api/library", { cache: "no-store" });
  if (response.status === 401) return location.assign("/login");
  if (!response.ok) throw new Error("Could not load your library.");
  libraryState = await response.json();
  const tags = document.getElementById("save-tag");
  const selected = tags.value;
  tags.replaceChildren(...libraryState.tags.map(tag => new Option(tag)));
  if (libraryState.tags.includes(selected)) tags.value = selected;
  renderLibrary();
}

async function libraryWrite(action, payload, keepalive = false) {
  if (!libraryState) throw new Error("Your library is still loading.");
  const response = await fetch("/api/library/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": libraryState.csrf },
    body: JSON.stringify(payload),
    keepalive,
  });
  if (!response.ok) throw new Error("Could not save the change. Try again.");
}

function showView(view) {
  activeView = view;
  document.getElementById("browse").hidden = view !== "browse";
  document.getElementById("collection").hidden = view === "browse";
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

function entryRow(item, removeAction) {
  const row = document.createElement("div");
  row.className = "library-row";
  const label = item.episode
    ? `${item.title} · Episode ${item.episode}${item.completed ? " · Watched" : ""}`
    : `${item.title} · ${item.tag}`;
  row.append(libraryButton(label, async () => {
    showView("browse");
    await loadEpisodes(item.anime, item.title);
    if (item.episode) {
      [...document.querySelectorAll("#eps button")].find(button => button.dataset.episode === item.episode)?.click();
    }
    document.getElementById("series-title").scrollIntoView({ block: "nearest" });
  }));
  if (removeAction) {
    row.append(libraryButton("Remove", async () => {
      try {
        if (removeAction === "remove" && playback?.anime === item.anime && playback.episode === item.episode) {
          playback = null;
        }
        await libraryWrite(removeAction, item);
        await refreshLibrary();
      } catch (error) {
        libraryStatus(error.message);
      }
    }));
  }
  return row;
}

function renderLibrary() {
  if (!libraryState) return;
  const ongoing = libraryState.history.filter(item => !item.completed).slice(0, 5);
  document.getElementById("continue").hidden = !ongoing.length;
  document.getElementById("continue-items").replaceChildren(...ongoing.map(item => entryRow(item)));
  if (activeView === "browse") return;
  const history = activeView === "history";
  const items = history ? libraryState.history : libraryState.saved;
  document.getElementById("collection-title").textContent = history ? "Watch History" : "My List";
  document.getElementById("tag-form").hidden = history;
  const target = document.getElementById("collection-items");
  target.replaceChildren(...items.map(item => entryRow(item, history ? "remove" : "unsave")));
  if (!items.length) target.textContent = history ? "Your watched episodes will appear here." : "Save shows from their episode panel.";
}

async function handleLibraryAction(action, payload, message) {
  try {
    await libraryWrite(action, payload);
    await refreshLibrary();
    libraryStatus(message);
  } catch (error) {
    libraryStatus(error.message);
  }
}

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    showView(button.dataset.view);
    refreshLibrary().catch(error => libraryStatus(error.message));
  });
});

document.getElementById("save-form").addEventListener("submit", event => {
  event.preventDefault();
  handleLibraryAction("save", {
    anime: String(currentAnimeId), title: currentTitle, tag: document.getElementById("save-tag").value,
  }, "Saved to My List.");
});

document.getElementById("tag-form").addEventListener("submit", event => {
  event.preventDefault();
  const input = document.getElementById("new-tag");
  handleLibraryAction("tag", { tag: input.value }, "Tag available in My List.");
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
    libraryStatus(error.message);
  }
});

window.resumeProgress = (anime, episode) => {
  playback = { anime: String(anime), episode, title: currentTitle };
  lastSave = Date.now();
  const entry = libraryState?.history.find(item => item.anime === playback.anime && item.episode === episode);
  if (entry && !entry.completed && entry.position < media.duration) media.currentTime = entry.position;
};

function savePlaybackProgress(completed = false) {
  if (!playback || !libraryState || !Number.isFinite(media.currentTime) || media.currentTime < 1) return;
  lastSave = Date.now();
  const entry = { ...playback, position: media.currentTime, completed: completed || media.ended };
  const previous = libraryState.history.filter(item => item.anime !== entry.anime || item.episode !== entry.episode);
  libraryState.history = [entry, ...previous];
  return libraryWrite("progress", entry, true).catch(error => libraryStatus(error.message));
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
refreshLibrary().catch(error => libraryStatus(error.message));
