# ClipNova

A mobile-friendly YouTube clip planner that uses the official YouTube embedded player to preview videos and create timestamped links.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Free local AI setup

The upload workflow uses local open-source models: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) for speech-to-text and Ollama with `qwen2.5:3b` for transcript-based highlight selection. No API key, per-minute charge, or subscription is used. Download each model once and run both services on the same machine as ClipNova.

1. Build whisper.cpp and download a model, following its [official quick start](https://github.com/ggml-org/whisper.cpp#quick-start). `base.en` is a reasonable English starting point; multilingual videos should use `base`.
2. Install [Ollama](https://ollama.com/), start its local service with `ollama serve`, and run `ollama pull qwen2.5:3b` once.
3. Start ClipNova with the local executable and model paths:

   ```bash
   WHISPER_CPP_PATH=/path/to/whisper.cpp/build/bin/whisper-cli \
   WHISPER_MODEL_PATH=/path/to/whisper.cpp/models/ggml-base.en.bin \
   OLLAMA_MODEL=qwen2.5:3b \
   npm start
   ```

The whisper.cpp implementation is MIT-licensed; Qwen2.5 model weights are Apache-2.0. Model downloads and local inference are free of API fees, but require disk space, CPU/RAM, electricity, and a machine capable of running Ollama. Hosting that machine may cost money. A small Ollama model may be slower or less accurate than larger models. The app reports readiness and does not silently substitute evenly spaced timestamps when local AI is unavailable.

Uploads are limited to 250 MB, clips to 90 seconds, and temporary uploads/exports are removed after about one hour. Users must confirm that they own the uploaded video or have permission to edit it. YouTube URLs remain embed-only and cannot be exported by this app.

## Features

- Standard YouTube, short, live, and share URL parsing
- Official embedded playback with clear unavailable/embedding-restricted errors
- 30, 45, or 60-second YouTube timestamp suggestions (not AI-ranked)
- In-player previews and copyable timestamp links
- No downloading or re-encoding YouTube video streams
- MP4/MOV/WebM upload flow for authorized video files
- Local Whisper transcription and Ollama AI selection of exciting transcript moments (transcript-based, not visual scene analysis)
- Subtitles burned into a vertical 1080x1920 MP4, with animated captions and highlighted content words
- Rendered preview before download
- Responsive desktop and mobile interface
- Light/dark theme toggle

The YouTube IFrame Player API exposes playback, not a downloadable source video. YouTube links remain preview-and-timestamp only; use YouTube's own Clips feature to create YouTube clips. The separate upload workflow processes only files supplied by the user.
