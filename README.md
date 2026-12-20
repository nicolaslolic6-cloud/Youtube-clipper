# ClipNova

A mobile-friendly YouTube clip planner that uses the official YouTube embedded player to preview videos and create timestamped links.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Captioned MP4 exports

Set `OPENAI_API_KEY` in the server environment before starting the app to enable automatic speech transcription. The app sends only the selected clip's extracted audio to OpenAI's Whisper transcription API; API usage may incur charges. Never place the key in frontend code or commit it to the repository.

Uploads are limited to 250 MB, clips to 90 seconds, and temporary uploads/exports are removed after about one hour. Users must confirm that they own the uploaded video or have permission to edit it. YouTube URLs remain embed-only and cannot be exported by this app.

## Features

- Standard YouTube, short, live, and share URL parsing
- Official embedded playback with clear unavailable/embedding-restricted errors
- 30, 45, or 60-second suggested timestamp ranges (not AI-ranked)
- In-player previews and copyable timestamp links
- No downloading or re-encoding YouTube video streams
- MP4/MOV/WebM upload flow for authorized video files
- Whisper-generated subtitles burned into a vertical 1080x1920 MP4, with animated captions and highlighted content words
- Rendered preview before download
- Responsive desktop and mobile interface
- Light/dark theme toggle

The YouTube IFrame Player API exposes playback, not a downloadable source video. YouTube links remain preview-and-timestamp only; use YouTube's own Clips feature to create YouTube clips. The separate upload workflow processes only files supplied by the user.
