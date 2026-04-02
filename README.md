# AI Video Editing Copilot

A full-stack web app that helps users edit videos by analyzing uploaded footage and producing *suggestions only* (cut/highlight timestamps). It does not modify videos.

## Tech

- Frontend: React + Tailwind CSS
- Backend: Node.js + Express
- Video analysis: FFmpeg + FFprobe
- AI reasoning: OpenAI API
- Real-time sync: browser `getDisplayMedia()` + periodic live suggestions

## Prerequisites

- Node.js 18+
- FFmpeg installed and available on your `PATH` (`ffmpeg`, `ffprobe`)
- An OpenAI API key

## Setup

1. Backend
   - `cd backend`
   - Copy `backend/.env.example` to `backend/.env` and set `OPENAI_API_KEY`
   - `npm install`
   - `npm run start`

2. Frontend
   - `cd frontend`
   - `npm install`
   - `npm run dev`

Frontend will call the backend at `/api/*` via Vite proxy.

## API Endpoints

- `POST /upload` (also available at `/api/upload`)
  - FormData field: `video` (MP4, <= 20 minutes)
  - Returns: `{ videoId, durationSec, videoUrl }`

- `POST /analyze` (also available at `/api/analyze`)
  - Body: `{ videoId }`
  - Returns: analysis result with segments and heuristic CUT/HIGHLIGHT signals

- `POST /suggestions` (also available at `/api/suggestions`)
  - Body defaults to list mode: `{ videoId, kind: "list", bias? }`
  - Live mode: `{ videoId, kind: "live", positionSec, liveMotionIntensity, bias? }`
  - Chat mode: `{ videoId, kind: "chat", question }`

## How it works (high level)

- FFmpeg extracts downscaled frames every ~2 seconds.
- Node computes motion intensity as frame-to-frame pixel differences.
- FFmpeg scene detection estimates scene variation frequency.
- Segments (5–10s; default 7s) are classified heuristically (CUT vs HIGHLIGHT).
- The AI layer (OpenAI) optionally refines reasons/suggestions and chat answers.
- User accept/reject feedback is saved in `localStorage` and sent back as threshold bias.

# ai-video-editing-helper
ai-video-editing-helper
