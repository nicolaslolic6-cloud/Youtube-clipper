# ClipNova

A mobile-friendly YouTube clip planner that uses the official YouTube embedded player to preview videos and create timestamped links.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Features

- Standard YouTube, short, live, and share URL parsing
- Official embedded playback with clear unavailable/embedding-restricted errors
- 30, 45, or 60-second suggested timestamp ranges (not AI-ranked)
- In-player previews and copyable timestamp links
- No downloading or re-encoding YouTube video streams
- Responsive desktop and mobile interface
- Light/dark theme toggle

The YouTube IFrame Player API exposes playback, not a downloadable source video. This app does not export or import video files; use YouTube's own Clips feature to create YouTube clips.
