const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const ffmpegPath = require("ffmpeg-static");
const {
  app,
  buildAssSubtitles,
  buildCandidateMoments,
  createApp,
  getYouTubeVideoId,
  makeSuggestions,
  rankWithOllama,
  transcribeWithWhisper,
  validateRankedMoments
} = require("../server");

let server;
let baseUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
});

test("accepts standard YouTube URL forms and rejects unrelated hosts", () => {
  const id = "dQw4w9WgXcQ";
  assert.equal(getYouTubeVideoId(`https://www.youtube.com/watch?v=${id}&feature=share`), id);
  assert.equal(getYouTubeVideoId(`https://youtu.be/${id}?si=share`), id);
  assert.equal(getYouTubeVideoId(`https://m.youtube.com/shorts/${id}`), id);
  assert.equal(getYouTubeVideoId(`https://www.youtube.com/live/${id}`), id);
  assert.equal(getYouTubeVideoId(`https://youtube.com.evil.example/watch?v=${id}`), null);
  assert.equal(getYouTubeVideoId("https://www.youtube.com/watch?v=bad"), null);
});

test("creates bounded, evenly spaced timestamp suggestions", () => {
  const moments = makeSuggestions(600, 45);
  assert.equal(moments.length, 6);
  assert.ok(moments.every(({ start, end }) => start >= 0 && end > start && end <= 600));
  assert.ok(moments.every(({ start, end }) => end - start === 45));
  assert.deepEqual(makeSuggestions(20, 45), [{ start: 0, end: 20 }]);
});

test("analyze workflow returns video ID first, then timestamp suggestions", async () => {
  const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const initial = await fetch(`${baseUrl}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url })
  });
  assert.equal(initial.status, 200);
  const video = await initial.json();
  assert.equal(video.id, "dQw4w9WgXcQ");
  assert.match(video.thumbnail, /dQw4w9WgXcQ/);

  const suggestionsResponse = await fetch(`${baseUrl}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, duration: 600, clipLength: 45 })
  });
  assert.equal(suggestionsResponse.status, 200);
  const suggestions = await suggestionsResponse.json();
  assert.equal(suggestions.durationLabel, "10:00");
  assert.ok(suggestions.clips.length > 0);
});

test("reports invalid links and clearly refuses YouTube video-file exports", async () => {
  const invalid = await fetch(`${baseUrl}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/video" })
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /valid YouTube video URL/);

  const exportResponse = await fetch(`${baseUrl}/api/clip`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://youtu.be/dQw4w9WgXcQ" })
  });
  assert.equal(exportResponse.status, 410);
  assert.match((await exportResponse.json()).error, /does not provide this app with a video file/);
});

test("reports local model readiness without requiring a paid API key", async () => {
  const configResponse = await fetch(`${baseUrl}/api/config`);
  assert.equal(configResponse.status, 200);
  const config = await configResponse.json();
  assert.equal(typeof config.whisperReady, "boolean");
  assert.equal(typeof config.momentModelReady, "boolean");
  assert.equal(config.momentModel, process.env.OLLAMA_MODEL || "qwen2.5:3b");
});

test("builds animated captions and highlights content words in yellow", () => {
  const ass = buildAssSubtitles([
    { text: "The", start: 0.1, end: 0.3 },
    { text: "secret", start: 0.3, end: 0.7 },
    { text: "changed", start: 0.7, end: 1.1 }
  ], 2);

  assert.match(ass, /PlayResX: 1080/);
  assert.match(ass, /PlayResY: 1920/);
  assert.match(ass, /\\t\(0,140,\\fscx100\\fscy100\)/);
  assert.match(ass, /\\1c&H0000FFFF&/);
});

test("uses a local model's ranking instead of evenly spaced final selections", () => {
  const segments = [
    { start: 5, end: 9, text: "The story starts with a setup." },
    { start: 64, end: 70, text: "Nobody expected the surprise reveal." },
    { start: 151, end: 156, text: "Then the team wins the challenge." }
  ];
  const candidates = buildCandidateMoments(segments, 240, 30);
  assert.ok(candidates.length >= 2);

  const chosen = validateRankedMoments([
    { id: candidates.at(-1).id, score: 97, reason: "A clear payoff and surprise." },
    { id: "invented-id", score: 100, reason: "Invalid timestamp." }
  ], candidates, 240);
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].start, candidates.at(-1).start);
  assert.equal(chosen[0].score, 97);
  assert.notEqual(chosen[0].start, 0);
});

test("uploads an authorized video, renders a vertical captioned preview, and downloads MP4", async t => {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "clipnova-test-"));
  const sourcePath = path.join(directory, "source.mp4");
  const outputPath = path.join(directory, "rendered.mp4");
  const fakeWhisperPath = path.join(directory, "fake-whisper-cli");
  const fakeModelPath = path.join(directory, "fake-whisper-model.bin");
  await fsp.writeFile(fakeModelPath, "test-model");
  await fsp.writeFile(fakeWhisperPath, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const outputPrefix = args[args.indexOf("-of") + 1];
fs.writeFileSync(outputPrefix + ".json", JSON.stringify({
  transcription: [{
    offsets: { from: 100, to: 1500 },
    text: "The incredible moment."
  }]
}));
`);
  await fsp.chmod(fakeWhisperPath, 0o755);

  let modelRequest;
  const modelServer = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      modelRequest = JSON.parse(body);
      const input = JSON.parse(modelRequest.messages[1].content);
      const candidate = input.candidates.at(-1);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        message: {
          content: JSON.stringify({
            clips: [{ id: candidate.id, score: 93, reason: "A locally ranked highlight." }]
          })
        }
      }));
    });
  });
  modelServer.listen(0, "127.0.0.1");
  await new Promise(resolve => modelServer.once("listening", resolve));
  const modelBase = `http://127.0.0.1:${modelServer.address().port}`;

  const testApp = createApp({
    ffmpeg: ffmpegPath,
    checkWhisper: async () => true,
    checkRanker: async () => true,
    transcribeAudio: audioPath => transcribeWithWhisper(audioPath, {
      command: fakeWhisperPath,
      model: fakeModelPath
    }),
    rankMoments: input => rankWithOllama({
      ...input,
      baseUrl: modelBase,
      model: "test-local-model"
    })
  });
  const testServer = testApp.listen(0, "127.0.0.1");
  await new Promise(resolve => testServer.once("listening", resolve));
  const testBase = `http://127.0.0.1:${testServer.address().port}`;

  t.after(async () => {
    await new Promise(resolve => testServer.close(resolve));
    await new Promise(resolve => modelServer.close(resolve));
    await fsp.rm(directory, { recursive: true, force: true });
  });

  await new Promise((resolve, reject) => {
    const process = spawn(ffmpegPath, [
      "-y",
      "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=2.5",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2.5",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", sourcePath
    ]);
    process.on("error", reject);
    process.on("close", code => code === 0 ? resolve() : reject(new Error(`Fixture FFmpeg exited ${code}`)));
  });

  const source = await fsp.readFile(sourcePath);
  const unauthorizedUpload = await fetch(`${testBase}/api/uploads`, {
    method: "POST",
    headers: { "content-type": "video/mp4" }
  });
  assert.equal(unauthorizedUpload.status, 400);
  assert.match((await unauthorizedUpload.json()).error, /Confirm that you own this video/);

  const uploadResponse = await fetch(`${testBase}/api/uploads`, {
    method: "POST",
    headers: {
      "content-type": "video/mp4",
      "x-rights-confirmed": "true"
    },
    body: source
  });
  assert.equal(uploadResponse.status, 201);
  const { uploadId } = await uploadResponse.json();

  const suggestionsResponse = await fetch(`${testBase}/api/uploads/${uploadId}/suggestions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ duration: 2.5, clipLength: 30 })
  });
  assert.equal(suggestionsResponse.status, 200);
  assert.equal(modelRequest.model, "test-local-model");
  assert.match(JSON.parse(modelRequest.messages[1].content).candidates[0].transcript, /incredible moment/);
  const { clips } = await suggestionsResponse.json();
  assert.deepEqual(clips, [{
    start: 0,
    end: 2.5,
    score: 93,
    reason: "A locally ranked highlight."
  }]);

  const renderResponse = await fetch(`${testBase}/api/uploads/${uploadId}/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(clips[0])
  });
  assert.equal(renderResponse.status, 201);
  const rendered = await renderResponse.json();

  const previewResponse = await fetch(`${testBase}${rendered.previewUrl}`);
  assert.equal(previewResponse.status, 200);
  assert.match(previewResponse.headers.get("content-type"), /video\/mp4/);
  await fsp.writeFile(outputPath, Buffer.from(await previewResponse.arrayBuffer()));

  const metadata = await new Promise((resolve, reject) => {
    const process = spawn(ffmpegPath, [
      "-hide_banner", "-i", outputPath, "-vf", "showinfo",
      "-frames:v", "1", "-f", "null", "-"
    ]);
    let stderr = "";
    process.stderr.on("data", chunk => { stderr += chunk; });
    process.on("error", reject);
    process.on("close", code => code === 0 ? resolve(stderr) : reject(new Error(stderr)));
  });
  assert.match(metadata, /s:1080x1920/);

  const frame = await new Promise((resolve, reject) => {
    const process = spawn(ffmpegPath, [
      "-v", "error", "-i", outputPath, "-ss", "0.5", "-frames:v", "1",
      "-vf", "format=gray", "-f", "rawvideo", "pipe:1"
    ]);
    const chunks = [];
    process.stdout.on("data", chunk => chunks.push(chunk));
    process.on("error", reject);
    process.on("close", code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error("Could not decode rendered frame")));
  });
  assert.ok(frame.filter(pixel => pixel > 200).length > 100, "burned-in caption pixels should be visible");

  const downloadResponse = await fetch(`${testBase}${rendered.downloadUrl}`);
  assert.equal(downloadResponse.status, 200);
  assert.match(downloadResponse.headers.get("content-disposition"), /clipnova-0-3\.mp4/);
  assert.ok(Number(downloadResponse.headers.get("content-length")) > 1000);
});
