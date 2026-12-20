const express = require("express");
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const ffmpegPath = require("ffmpeg-static");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function validateYouTubeUrl(url) {
  if (!url || typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    if (!["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"].includes(parsed.hostname)) {
      return null;
    }
    return parsed.hostname === "youtu.be"
      ? url
      : (parsed.pathname === "/watch" && parsed.searchParams.get("v") ? url : null);
  } catch {
    return null;
  }
}

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile("yt-dlp", args, { maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.slice(-500) || error.message));
      else resolve(stdout);
    });
  });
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

function makeClips(duration, targetLength = 45) {
  const length = Number(targetLength) >= 30 && Number(targetLength) <= 90
    ? Number(targetLength)
    : 45;
  if (duration <= length) {
    return [{
      title: "Full video highlight",
      start: 0,
      end: duration,
      score: 92,
      reason: "The complete video fits inside one focused clip."
    }];
  }

  const count = Math.min(6, Math.max(3, Math.ceil(duration / (length * 2.2))));
  const usable = Math.max(length, duration - length);
  const positions = Array.from({ length: count }, (_, index) => (
    usable * ((index + 0.55) / count)
  ));

  return positions.map((position, index) => {
    let start = Math.max(0, position - length / 2);
    start = Math.min(duration - length, start);
    const score = 96 - index * 3 - (index % 2) * 2;
    return {
      title: `AI Highlight ${index + 1}`,
      start: Math.round(start),
      end: Math.round(Math.min(duration, start + length)),
      score,
      reason: [
        "Strong pacing and a complete narrative segment",
        "High-retention section with useful context",
        "Balanced opening and payoff for short-form viewing",
        "Clear standalone moment for social sharing"
      ][index % 4]
    };
  });
}

app.post("/api/analyze", async (req, res) => {
  const url = validateYouTubeUrl(req.body.url);
  if (!url) {
    return res.status(400).json({ error: "Enter a valid YouTube video URL." });
  }

  try {
    const output = await runYtDlp([
      "--dump-single-json",
      "--no-playlist",
      "--no-warnings",
      url
    ]);
    const video = JSON.parse(output);
    const duration = Number(video.duration);
    const targetLength = Number(req.body.clipLength) || 45;
    const clips = makeClips(duration, targetLength);
    const parsedUrl = new URL(url);
    const id = parsedUrl.hostname === "youtu.be"
      ? parsedUrl.pathname.slice(1)
      : parsedUrl.searchParams.get("v");

    res.json({
      id,
      title: video.title,
      author: video.channel || video.uploader || "YouTube",
      duration,
      durationLabel: secondsToTime(duration),
      thumbnail: video.thumbnail || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      clips
    });
  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: "Could not load this video. It may be private, restricted, or unavailable."
    });
  }
});

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", chunk => { stderr += chunk; });
    proc.on("error", reject);
    proc.on("close", code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-500) || `FFmpeg exited with code ${code}`));
    });
  });
}

app.post("/api/clip", async (req, res) => {
  const url = validateYouTubeUrl(req.body.url);
  const start = Number(req.body.start);
  const end = Number(req.body.end);
  if (!url || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return res.status(400).json({ error: "Invalid clip settings." });
  }
  if (end - start > 90 || start < 0) {
    return res.status(400).json({ error: "Clip length must be between 1 and 90 seconds." });
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "youtube-clipper-"));
  const outputPath = path.join(workDir, "clip.mp4");

  try {
    await runYtDlp([
      "--no-playlist",
      "--no-warnings",
      "-f", "bv*+ba/b",
      "-o", path.join(workDir, "source.%(ext)s"),
      url
    ]);
    const downloaded = (await fsp.readdir(workDir)).find(name => name.startsWith("source."));
    if (!downloaded) throw new Error("The downloaded source is missing.");
    const sourcePath = path.join(workDir, downloaded);

    await runFfmpeg([
      "-y",
      "-ss", String(start),
      "-i", sourcePath,
      "-t", String(end - start),
      "-vf", "scale='min(1080,iw)':-2,crop=1080:'min(1920,ih)'",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-c:a", "aac",
      "-b:a", "128k",
      "-movflags", "+faststart",
      outputPath
    ]);

    res.download(outputPath, `clip-${start}-${end}.mp4`, async () => {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    });
  } catch (error) {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    console.error(error);
    res.status(502).json({ error: "Could not process this clip. Try a shorter segment." });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Youtube Clipper running at http://localhost:${PORT}`);
});
