const urlInput = document.querySelector("#urlInput");
const generateButton = document.querySelector("#generateButton");
const lengthOptions = document.querySelector("#lengthOptions");
const statusElement = document.querySelector("#status");
const results = document.querySelector("#results");
const playerPanel = document.querySelector("#playerPanel");
const clipGrid = document.querySelector("#clipGrid");
const clipCount = document.querySelector("#clipCount");
const resultTitle = document.querySelector("#resultTitle");

let selectedLength = 45;
let videoData = null;
let player = null;
let stopCheck = null;
let latestRequest = 0;

lengthOptions.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  lengthOptions.querySelectorAll("button").forEach(item => item.classList.remove("active"));
  button.classList.add("active");
  selectedLength = Number(button.dataset.length);
});

document.querySelector("#themeButton").addEventListener("click", () => {
  document.body.classList.toggle("light");
});

function formatTime(seconds) {
  const value = Math.max(0, Math.round(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

function setStatus(message, error = false) {
  statusElement.textContent = message;
  statusElement.classList.toggle("error", error);
}

function escapeHtml(value) {
  const span = document.createElement("span");
  span.textContent = value;
  return span.innerHTML;
}

async function postJson(url, payload) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch {
    throw new Error("Could not reach the clip planner. Check your connection and try again.");
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener("youtube-iframe-api-ready", handleReady);
      reject(new Error("YouTube's player did not load. Check your connection, browser settings, or whether YouTube is available on this network."));
    }, 15000);

    function handleReady() {
      window.clearTimeout(timeout);
      resolve(window.YT);
    }

    window.addEventListener("youtube-iframe-api-ready", handleReady, { once: true });
    if (!document.querySelector('script[data-youtube-iframe-api]')) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.dataset.youtubeIframeApi = "true";
      script.onerror = () => {
        window.clearTimeout(timeout);
        window.removeEventListener("youtube-iframe-api-ready", handleReady);
        reject(new Error("Could not connect to YouTube's player. Check your connection or try another video."));
      };
      document.head.appendChild(script);
    }
  });
}

function playerErrorMessage(code) {
  if (code === 2) return "YouTube rejected this video ID. Check the link and try again.";
  if (code === 5) return "YouTube could not play this video in the embedded player. Try opening it on YouTube.";
  if (code === 100) return "This video was not found, is private, or has been removed.";
  if (code === 101 || code === 150) return "The video owner does not allow playback on other websites. Open it on YouTube instead.";
  if (code === 153) return "YouTube could not verify the player request. Refresh the page and try again.";
  return "YouTube could not play this video. It may be unavailable, restricted, or blocked from embedding.";
}

async function createPlayer(id) {
  if (player) {
    player.destroy();
    player = null;
  }
  window.clearInterval(stopCheck);

  const YT = await loadYouTubeApi();
  return new Promise((resolve, reject) => {
    let settled = false;
    player = new YT.Player("youtubePlayer", {
      width: "100%",
      height: "100%",
      videoId: id,
      playerVars: { playsinline: 1, rel: 0 },
      events: {
        onReady: event => {
          if (settled) return;
          settled = true;
          resolve(event.target);
        },
        onError: event => {
          const message = playerErrorMessage(event.data);
          setStatus(message, true);
          if (!settled) {
            settled = true;
            reject(new Error(message));
          }
        }
      }
    });
  });
}

function renderClips() {
  clipGrid.innerHTML = "";
  clipCount.textContent = `${videoData.clips.length} moments`;
  resultTitle.textContent = videoData.title || "YouTube video";

  videoData.clips.forEach((clip, index) => {
    const card = document.createElement("article");
    card.className = "clip-card";
    card.innerHTML = `
      <div class="clip-thumb">
        <img src="${videoData.thumbnail}" alt="" />
        <button class="play-button" type="button" data-action="play" data-index="${index}" aria-label="Preview moment ${index + 1}">
          <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
        </button>
        <span class="time-badge">${formatTime(clip.end - clip.start)}</span>
      </div>
      <div class="clip-info">
        <h3>Moment ${index + 1}</h3>
        <div class="clip-meta">
          <span>${formatTime(clip.start)}–${formatTime(clip.end)}</span>
        </div>
        <button class="clip-action" type="button" data-action="share" data-index="${index}">
          Copy timestamp link
        </button>
      </div>
    `;
    clipGrid.appendChild(card);
  });

  results.hidden = false;
}

async function findMoments() {
  const requestId = ++latestRequest;
  const url = urlInput.value.trim();
  if (!url) {
    setStatus("Paste a YouTube link to get started.", true);
    urlInput.focus();
    return;
  }

  generateButton.disabled = true;
  generateButton.querySelector("span").textContent = "Loading video...";
  setStatus("Checking the link and loading YouTube's official player...");
  results.hidden = true;
  playerPanel.hidden = true;
  videoData = null;

  try {
    const video = await postJson("/api/analyze", { url });
    if (requestId !== latestRequest) return;
    playerPanel.hidden = false;
    const readyPlayer = await createPlayer(video.id);
    if (requestId !== latestRequest) return;

    const duration = Number(readyPlayer.getDuration());
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error("YouTube did not provide a playable video duration. The video may be unavailable or restricted.");
    }

    const details = readyPlayer.getVideoData?.() || {};
    const analysis = await postJson("/api/analyze", {
      url,
      duration,
      clipLength: selectedLength
    });
    if (requestId !== latestRequest) return;

    videoData = {
      ...analysis,
      title: details.title || "YouTube video",
      thumbnail: video.thumbnail,
      url
    };
    renderClips();
    setStatus(`${details.author || "YouTube"} • ${analysis.durationLabel}. Select a moment to preview or copy its timestamp link.`);
  } catch (error) {
    if (requestId === latestRequest) {
      setStatus(error.message, true);
      if (!player) playerPanel.hidden = true;
    }
  } finally {
    if (requestId === latestRequest) {
      generateButton.disabled = false;
      generateButton.querySelector("span").textContent = "Find moments";
    }
  }
}

generateButton.addEventListener("click", findMoments);
urlInput.addEventListener("keydown", event => {
  if (event.key === "Enter") findMoments();
});

clipGrid.addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button || !videoData) return;

  const clip = videoData.clips[Number(button.dataset.index)];
  if (button.dataset.action === "play") {
    player.seekTo(clip.start, true);
    player.playVideo();
    window.clearInterval(stopCheck);
    stopCheck = window.setInterval(() => {
      if (player.getCurrentTime() >= clip.end) {
        player.pauseVideo();
        window.clearInterval(stopCheck);
      }
    }, 250);
    return;
  }

  if (button.dataset.action === "share") {
    const shareUrl = `https://www.youtube.com/watch?v=${videoData.id}&t=${clip.start}s`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setStatus(`Timestamp link copied: ${shareUrl}`);
    } catch {
      setStatus(`Copy this timestamp link: ${shareUrl}`);
    }
  }
});
