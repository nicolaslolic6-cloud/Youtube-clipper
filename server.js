const express = require("express");
const { randomUUID } = require("crypto");
const { spawn } = require("child_process");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const { pipeline } = require("stream/promises");
const ffmpegPath = require("ffmpeg-static");

const PORT = process.env.PORT || 3000;
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const MAX_CLIP_SECONDS = 90;
const STORAGE_TTL_MS = 60 * 60 * 1000;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be"
]);
const IMPORTANT_WORDS_STOPLIST = new Set([
  "about", "after", "again", "also", "and", "are", "because", "been", "before",
  "being", "but", "can", "could", "did", "does", "doing", "down", "each",
  "from", "get", "got", "had", "has", "have", "her", "here", "him", "his",
  "into", "just", "like", "make", "many", "more", "most", "much", "must",
  "only", "other", "our", "out", "over", "said", "same", "should", "some",
  "such", "than", "that", "their", "them", "then", "there", "these", "they",
  "this", "those", "through", "under", "very", "was", "were", "what", "when",
  "where", "which", "while", "who", "will", "with", "would", "your"
]);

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

function formatAssTime(seconds) {
  const centiseconds = Math.max(0, Math.floor(seconds * 100));
  const wholeSeconds = Math.floor(centiseconds / 100);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const secs = wholeSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centiseconds % 100).padStart(2, "0")}`;
}

function normalizeTranscript(transcript, clipDuration) {
  if (Array.isArray(transcript.words) && transcript.words.length) {
    return transcript.words
      .filter(word => typeof word.word === "string")
      .map(word => ({
        text: word.word.trim(),
        start: Math.max(0, Number(word.start) || 0),
        end: Math.min(clipDuration, Number(word.end) || 0)
      }))
      .filter(word => word.text && word.end > word.start);
  }

  const words = [];
  for (const segment of transcript.segments || []) {
    const tokens = String(segment.text || "").trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const start = Math.max(0, Number(segment.start) || 0);
    const end = Math.min(clipDuration, Number(segment.end) || start);
    const interval = (end - start) / tokens.length;
    tokens.forEach((text, index) => {
      words.push({
        text,
        start: start + interval * index,
        end: start + interval * (index + 1)
      });
    });
  }
  return words;
}

function isImportantWord(text) {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return normalized.length >= 5 && !IMPORTANT_WORDS_STOPLIST.has(normalized);
}

function buildAssSubtitles(words, clipDuration) {
  const phrases = [];
  let phrase = [];

  const finishPhrase = () => {
    if (phrase.length) phrases.push(phrase);
    phrase = [];
  };

  for (const word of words) {
    phrase.push(word);
    const duration = word.end - phrase[0].start;
    if (
      phrase.length >= 5 ||
      duration >= 2.8 ||
      /[.!?]$/.test(word.text)
    ) {
      finishPhrase();
    }
  }
  finishPhrase();

  const events = phrases.map(group => {
    const start = Math.max(0, group[0].start);
    const end = Math.min(clipDuration, Math.max(group.at(-1).end, start + 0.25));
    const text = group.map(word => {
      const safeText = word.text.replace(/[{}\\\r\n]/g, "");
      const color = isImportantWord(safeText) ? "&H0000FFFF&" : "&H00FFFFFF&";
      return `{\\1c${color}\\b1}${safeText}{\\rDefault}`;
    }).join(" ");
    const animated = `{\\an2\\pos(540,1450)\\fscx78\\fscy78\\t(0,140,\\fscx100\\fscy100)}`;
    return `Dialogue: 0,${formatAssTime(start)},${formatAssTime(end)},Default,,0,0,0,,${animated}${text}`;
  });

  return [
    "[Script Info]",
    "Title: ClipNova captions",
    "ScriptType: v4.00+",
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    "Style: Default,Arial,76,&H00FFFFFF,&H0000FFFF,&H00101010,&H64000000,-1,0,0,0,100,100,0,0,1,6,3,2,70,70,240,1",
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
    ...events,
    ""
  ].join("\n");
}

function runFfmpeg(binaryPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve();
      else {
        const error = new Error(stderr || `FFmpeg exited with code ${code}`);
        error.status = 422;
        error.publicMessage = "Could not process this video or its audio. Check the file format and try another moment.";
        reject(error);
      }
    });
  });
}

async function transcribeWithOpenAI(audioPath) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const error = new Error("Automatic captions aren't configured. Set OPENAI_API_KEY on the server to enable speech transcription.");
    error.status = 503;
    error.publicMessage = error.message;
    throw error;
  }

  const audio = await fsp.readFile(audioPath);
  const form = new FormData();
  form.append("file", new Blob([audio], { type: "audio/mpeg" }), "clip-audio.mp3");
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");

  let response;
  try {
    response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120000)
    });
  } catch {
    const error = new Error("Could not reach the speech-to-text service. Check the server's internet connection and try again.");
    error.status = 502;
    error.publicMessage = error.message;
    throw error;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = response.status === 401
      ? "Speech-to-text authentication failed. Verify OPENAI_API_KEY on the server."
      : `Speech-to-text failed (${response.status}). Check the API key, account limits, and try again.`;
    const error = new Error(message);
    error.status = response.status === 401 ? 503 : 502;
    error.publicMessage = message;
    throw error;
  }
  return data;
}

function createApp({ transcribeAudio = transcribeWithOpenAI, ffmpeg = ffmpegPath } = {}) {
  const app = express();
  const uploads = new Map();
  const exports = new Map();

  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(path.join(__dirname, "public")));

  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - STORAGE_TTL_MS;
    for (const [id, upload] of uploads) {
      if (upload.createdAt < cutoff) {
        uploads.delete(id);
        fsp.rm(upload.directory, { recursive: true, force: true }).catch(() => {});
      }
    }
    for (const [id, output] of exports) {
      if (output.createdAt < cutoff) {
        exports.delete(id);
        fsp.rm(output.directory, { recursive: true, force: true }).catch(() => {});
      }
    }
  }, 10 * 60 * 1000);
  cleanupTimer.unref();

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

    return res.json({
      id,
      duration,
      durationLabel: secondsToTime(duration),
      clips: makeSuggestions(duration, req.body.clipLength)
    });
  });

  app.get("/api/config", (_req, res) => {
    res.json({
      transcriptionConfigured: Boolean(process.env.OPENAI_API_KEY),
      maxUploadBytes: MAX_UPLOAD_BYTES,
      maxClipSeconds: MAX_CLIP_SECONDS
    });
  });

  app.post("/api/uploads", async (req, res) => {
    if (!process.env.OPENAI_API_KEY && transcribeAudio === transcribeWithOpenAI) {
      return res.status(503).json({
        error: "Automatic captions aren't configured. Set OPENAI_API_KEY on the server to enable speech transcription."
      });
    }
    if (req.get("x-rights-confirmed") !== "true") {
      return res.status(400).json({
        error: "Confirm that you own this video or have permission to edit it and send its audio for transcription."
      });
    }

    const contentType = req.get("content-type")?.split(";")[0].trim().toLowerCase();
    const extensions = {
      "video/mp4": ".mp4",
      "video/quicktime": ".mov",
      "video/webm": ".webm"
    };
    if (!extensions[contentType]) {
      return res.status(415).json({ error: "Upload an MP4, MOV, or WebM video file." });
    }

    const contentLength = Number(req.get("content-length"));
    if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
      return res.status(411).json({ error: "The video upload must include a valid file size." });
    }
    if (contentLength > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ error: "Video files must be 250 MB or smaller." });
    }

    const id = randomUUID();
    const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "clipnova-upload-"));
    const sourcePath = path.join(directory, `source${extensions[contentType]}`);
    try {
      await pipeline(req, fs.createWriteStream(sourcePath, { flags: "wx" }));
      const stat = await fsp.stat(sourcePath);
      if (stat.size !== contentLength) {
        throw new Error("The uploaded file size did not match the request.");
      }
      uploads.set(id, { directory, sourcePath, size: stat.size, createdAt: Date.now() });
      return res.status(201).json({ uploadId: id });
    } catch (error) {
      await fsp.rm(directory, { recursive: true, force: true }).catch(() => {});
      console.error("Video upload failed:", error.message);
      return res.status(400).json({ error: "The video upload did not complete. Please select the file and try again." });
    }
  });

  app.post("/api/uploads/:uploadId/suggestions", (req, res) => {
    const upload = uploads.get(req.params.uploadId);
    if (!upload) return res.status(404).json({ error: "This upload expired. Upload the video again." });

    const duration = Number(req.body?.duration);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) {
      return res.status(400).json({ error: "The selected video has no valid duration." });
    }

    upload.duration = duration;
    return res.json({
      duration,
      durationLabel: secondsToTime(duration),
      clips: makeSuggestions(duration, req.body.clipLength)
    });
  });

  app.post("/api/uploads/:uploadId/render", async (req, res) => {
    const upload = uploads.get(req.params.uploadId);
    if (!upload) return res.status(404).json({ error: "This upload expired. Upload the video again." });

    const start = Number(req.body?.start);
    const end = Number(req.body?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      return res.status(400).json({ error: "Choose a valid clip time range." });
    }
    if (end - start > MAX_CLIP_SECONDS) {
      return res.status(400).json({ error: "Clips must be 90 seconds or shorter." });
    }
    if (upload.duration && end > upload.duration + 1) {
      return res.status(400).json({ error: "The clip end time exceeds the video duration." });
    }

    const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "clipnova-render-"));
    const audioPath = path.join(directory, "speech.mp3");
    const subtitlesPath = path.join(directory, "captions.ass");
    const outputPath = path.join(directory, "clip.mp4");
    try {
      const clipDuration = end - start;
      await runFfmpeg(ffmpeg, [
        "-y", "-ss", String(start), "-i", upload.sourcePath,
        "-t", String(clipDuration), "-vn", "-ac", "1", "-ar", "16000",
        "-b:a", "64k", audioPath
      ]);

      const transcript = await transcribeAudio(audioPath);
      const words = normalizeTranscript(transcript, clipDuration);
      if (!words.length) {
        const error = new Error("No speech was detected in this moment. Choose another clip.");
        error.status = 422;
        error.publicMessage = error.message;
        throw error;
      }

      await fsp.writeFile(subtitlesPath, buildAssSubtitles(words, clipDuration), "utf8");
      await runFfmpeg(ffmpeg, [
        "-y", "-ss", String(start), "-i", upload.sourcePath,
        "-t", String(clipDuration),
        "-vf", `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,ass=${subtitlesPath}`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
        outputPath
      ]);

      const clipId = randomUUID();
      exports.set(clipId, {
        directory,
        outputPath,
        createdAt: Date.now(),
        filename: `clipnova-${Math.floor(start)}-${Math.ceil(end)}.mp4`
      });
      return res.status(201).json({
        clipId,
        previewUrl: `/api/exports/${clipId}/preview`,
        downloadUrl: `/api/exports/${clipId}/download`
      });
    } catch (error) {
      await fsp.rm(directory, { recursive: true, force: true }).catch(() => {});
      console.error("Clip rendering failed:", error.message);
      return res.status(error.status || 502).json({
        error: error.publicMessage || "Could not render this clip. Check the video has audio and try another moment."
      });
    }
  });

  app.get("/api/exports/:clipId/preview", (req, res) => {
    const output = exports.get(req.params.clipId);
    if (!output) return res.status(404).json({ error: "This preview expired. Render the clip again." });
    res.type("video/mp4");
    return res.sendFile(output.outputPath);
  });

  app.get("/api/exports/:clipId/download", (req, res) => {
    const output = exports.get(req.params.clipId);
    if (!output) return res.status(404).json({ error: "This clip expired. Render it again." });
    return res.download(output.outputPath, output.filename);
  });

  app.post("/api/clip", (_req, res) => {
    res.status(410).json({
      error: "YouTube's player does not provide this app with a video file to export. Upload a video you own or have permission to edit."
    });
  });

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  return app;
}

const app = createApp();

if (require.main === module) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Youtube Clipper running at http://localhost:${PORT}`);
  });
}

module.exports = {
  app,
  buildAssSubtitles,
  createApp,
  getYouTubeVideoId,
  makeSuggestions,
  normalizeTranscript
};
