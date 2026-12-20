const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { app, getYouTubeVideoId, makeSuggestions } = require("../server");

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
