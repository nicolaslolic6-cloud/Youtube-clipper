const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be"
]);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function getYouTubeVideoId(value) {
  if (typeof value !== "string") return null;

  try {
    const url = new URL(value);
    if (!YOUTUBE_HOSTS.has(url.hostname) || url.username || url.password || url.port) return null;

    let id = null;
    if (url.hostname === "youtu.be") {
      id = url.pathname.split("/").filter(Boolean)[0];
    } else if (url.pathname === "/watch") {
      id = url.searchParams.get("v");
    } else {
      const match = url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)\/?$/);
      id = match?.[1] || null;
    }

    return id && VIDEO_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}

function secondsToTime(seconds) {
  const value = Math.max(0, Math.round(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

function makeSuggestions(duration, targetLength = 45) {
  const clipLength = [30, 45, 60].includes(Number(targetLength))
    ? Number(targetLength)
    : 45;
  if (!Number.isFinite(duration) || duration <= 0) return [];

  if (duration <= clipLength) {
    return [{ start: 0, end: Math.floor(duration) }];
  }

  const count = Math.min(6, Math.max(3, Math.ceil(duration / (clipLength * 2.2))));
  const availableStartRange = Math.max(0, duration - clipLength);

  return Array.from({ length: count }, (_, index) => {
    const start = Math.min(
      availableStartRange,
      Math.round(availableStartRange * ((index + 0.55) / count))
    );
    return {
      start,
      end: Math.min(Math.floor(duration), start + clipLength)
    };
  });
}

app.post("/api/analyze", (req, res) => {
  const id = getYouTubeVideoId(req.body?.url);
  if (!id) {
    return res.status(400).json({
      error: "Enter a valid YouTube video URL, such as youtube.com/watch?v=… or youtu.be/…."
    });
  }

  const thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  if (req.body.duration === undefined) {
    return res.json({ id, thumbnail });
  }

  const duration = Number(req.body.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) {
    return res.status(400).json({
      error: "YouTube could not provide this video's duration. Check that the video is playable and try again."
    });
  }

  res.json({
    id,
    duration,
    durationLabel: secondsToTime(duration),
    clips: makeSuggestions(duration, req.body.clipLength)
  });
});

app.post("/api/clip", (_req, res) => {
  res.status(410).json({
    error: "YouTube's player does not provide this app with a video file to export. Use YouTube's own Clips feature; video-file import and export are not supported here."
  });
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Youtube Clipper running at http://localhost:${PORT}`);
  });
}

module.exports = { app, getYouTubeVideoId, makeSuggestions };
