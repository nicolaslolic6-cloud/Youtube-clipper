const urlInput = document.querySelector("#urlInput");
const generateButton = document.querySelector("#generateButton");
const lengthOptions = document.querySelector("#lengthOptions");
const statusElement = document.querySelector("#status");
const results = document.querySelector("#results");
const clipGrid = document.querySelector("#clipGrid");
const clipCount = document.querySelector("#clipCount");
const resultTitle = document.querySelector("#resultTitle");

let selectedLength = 45;
let videoData = null;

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

function renderClips() {
  clipGrid.innerHTML = "";
  clipCount.textContent = `${videoData.clips.length} clips`;
  resultTitle.textContent = videoData.title;

  videoData.clips.forEach((clip, index) => {
    const card = document.createElement("article");
    card.className = "clip-card";
    card.innerHTML = `
      <div class="clip-thumb">
        <img src="${videoData.thumbnail}" alt="" />
        <button class="play-button" type="button" aria-label="Play clip ${index + 1}">
          <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
        </button>
        <span class="time-badge">${formatTime(clip.end - clip.start)}</span>
      </div>
      <div class="clip-info">
        <h3>${escapeHtml(clip.title)}</h3>
        <div class="clip-meta">
          <span>${formatTime(clip.start)}–${formatTime(clip.end)}</span>
          <span class="score">${clip.score}% match</span>
        </div>
        <button class="download-button" type="button" data-index="${index}">
          Download MP4
        </button>
      </div>
    `;
    clipGrid.appendChild(card);
  });

  results.hidden = false;
  results.scrollIntoView({ behavior: "smooth", block: "start" });
}

function escapeHtml(value) {
  const span = document.createElement("span");
  span.textContent = value;
  return span.innerHTML;
}

generateButton.addEventListener("click", async () => {
  const url = urlInput.value.trim();
  if (!url) {
    setStatus("Paste a YouTube link to get started.", true);
    urlInput.focus();
    return;
  }

  generateButton.disabled = true;
  generateButton.querySelector("span").textContent = "Analyzing...";
  setStatus("Scanning the video and finding high-retention moments...");
  results.hidden = true;

  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, clipLength: selectedLength })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Analysis failed.");
    videoData = data;
    renderClips();
    setStatus(`${data.author} • ${data.durationLabel}`);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    generateButton.disabled = false;
    generateButton.querySelector("span").textContent = "Generate clips";
  }
});

urlInput.addEventListener("keydown", event => {
  if (event.key === "Enter") generateButton.click();
});

clipGrid.addEventListener("click", async event => {
  const button = event.target.closest(".download-button");
  if (!button || !videoData) return;

  const clip = videoData.clips[Number(button.dataset.index)];
  button.disabled = true;
  button.textContent = "Rendering...";

  try {
    const response = await fetch("/api/clip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: urlInput.value.trim(),
        start: clip.start,
        end: clip.end
      })
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Could not render the clip.");
    }

    const blob = await response.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = `clipnova-${clip.start}-${clip.end}.mp4`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(downloadUrl);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "Download MP4";
  }
});
