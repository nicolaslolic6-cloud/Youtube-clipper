# ClipNova

A mobile-friendly YouTube clip generator with a polished single-page interface and server-side MP4 rendering.

## Run locally

```bash
npm install
npm rebuild ffmpeg-static
npm start
```

Open `http://localhost:3000`.

## Features

- YouTube URL validation and video metadata loading
- 30, 45, or 60-second highlight suggestions
- Candidate clip ranking and duration previews
- Server-side MP4 export using ytdl-core and FFmpeg
- Responsive desktop and mobile interface
- Light/dark theme toggle
