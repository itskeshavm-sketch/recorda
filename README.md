# Recorda — Meeting Transcriber

> **⚠️ Bring your own API keys.** This repo ships with **no keys included** and no working app out of the box. You need to sign up for the providers below and put your own keys in a local `.env` file. The repo is safe to publish and clone — `.env` is gitignored and no secrets are committed.

AI meeting / audio → text transcriber. Record meetings from your browser tab, mix in your mic, transcribe with **free Groq whisper models**, separate speakers by voice, generate summaries, and chat with your transcripts.

The marketing landing page is served at `/`; the app itself lives at `/app`.

## Run it locally (5 min)

You need **Node.js 18+** and free API keys from at least the providers you want to use.

```bash
# 1. Clone & install
git clone https://github.com/itskeshavm-sketch/recorda.git
cd recorda
npm install

# 2. Create your .env from the template
cp .env.example .env
# Windows (PowerShell):  copy .env.example .env

# 3. Edit .env and paste in YOUR keys (see where to get them below)
#    At minimum set GROQ_API_KEY — everything else is optional.

# 4. Run it
npm start
# → http://localhost:3000   (landing page)
# → http://localhost:3000/app  (the app)
```

### Where to get the keys

| Provider | What it's for | Free? | Sign up |
|---|---|---|---|
| **Groq** | Transcription + text-based speaker labeling | ✅ Free tier | https://console.groq.com/keys |
| **Poolside** | AI summaries + chat Q&A | ✅ Free tier | https://inference.poolside.ai |
| **Deepgram** | Voice-based speaker separation (diarization) | ✅ $200 free credit, no card | https://console.deepgram.com/signup |
| **Zoom** *(optional)* | Auto-sync cloud recordings | ❌ Needs paid Zoom plan | https://marketplace.zoom.us/develop/create |
| **Microsoft Teams** *(optional)* | Auto-sync meeting transcripts | ✅ With M365 tenant | https://portal.azure.com |

> Groq is the only one you really need to start. The others can be added later — the app will just show "not configured" for the features that depend on them.

### Verify it's working

```bash
curl http://localhost:3000/api/health
```

Returns JSON showing which keys are detected and which models are loaded. If `keySet: false` for something, your `.env` entry is wrong or missing.

## Quick start (TL;DR for the impatient)

```bash
cd recorda
npm install
# edit .env → set GROQ_API_KEY (free key from https://console.groq.com/keys)
npm start
# → http://localhost:3000
```

> `npm start` loads `.env` via `dotenv`. `npm run start:local` loads it with Node's built-in `--env-file` instead.

## Features

| Feature | How |
|---|---|
| 🎙️ **Live mic recording** | Mic → webm → Groq whisper → transcript |
| 🎬 **Capture meeting tab** | Record audio from your meeting's browser tab (Zoom web / Teams web / Meet / Slack) with `getDisplayMedia` — no bot, no paid Zoom plan |
| 🎙️+🎬 **Record full meeting** | Captures your mic + the meeting tab audio together; your mic is labeled "You" in the transcript |
| ⚡ **Auto pipeline** | One click: record → transcribe → separate speakers → summarize |
| 🗣️ **Voice speakers (diarization)** | Deepgram `nova-3` splits speakers by voice; your mic track is merged in as "You" |
| 🏷️ **AI speakers (text)** | Groq LLM inserts `Speaker 1:` / `Speaker 2:` turns into any transcript |
| ✏️ **Rename speakers** | Panel maps "Speaker 1" → real names; saved back to the library via `PATCH` |
| 📊 **Speaker stats** | Words, turns, and talk-time share per speaker |
| ✨ **AI Summary** | Poolside model with 5 templates: Standard, Standup, Sales call, 1-on-1, Lecture |
| 💬 **Chat Q&A** | Ask questions about a transcript; answers are grounded in the text with follow-up suggestions |
| 📁 **Audio upload** | mp3, wav, m4a, ogg, opus, flac, webm, aac, mp4, amr |
| 📄 **Import transcripts** | .vtt (Zoom/Teams), .srt, .txt, .docx |
| 📚 **Library** | Search by title or content, rename, copy, download .txt, delete |
| 🎵 **Audio download** | Audio recorded with a transcription is stored and re-downloadable from the library |
| 🕐 **Auto-cleanup** | Transcripts older than `RETENTION_DAYS` (default 7) are deleted automatically every 24h |
| **Zoom API sync** *(optional)* | Auto-pull cloud recordings + transcripts (server-to-server OAuth, needs paid Zoom plan) |
| **Teams API sync** *(optional)* | Pull transcripts via Microsoft Graph (free with M365 tenant + admin consent) |
| **Zoom webhook** *(optional)* | Auto-import when recording completes |

## AI stack

| Task | Provider | Default model |
|---|---|---|
| Transcription | **Groq** (free tier) | `whisper-large-v3-turbo` |
| Speaker labeling (text) | **Groq** | `openai/gpt-oss-120b` |
| Summary + Chat Q&A | **Poolside** | `poolside/laguna-xs-2.1` |
| Voice diarization | **Deepgram** | `nova-3` |

All models are configurable via `.env` (see below). Whisper `whisper-large-v3` is also available for higher-accuracy transcription.

> Note: OpenRouter was originally used for summaries but has been replaced by **Poolside**. Deepgram offers free credit ($200, no card) for diarization.

## .env reference

```ini
# --- Server ---
PORT=3000

# --- Transcription + text speaker labeling (Groq, free) ---
GROQ_API_KEY=gsk_...                     # required for transcription
GROQ_MODEL=whisper-large-v3-turbo
GROQ_TEXT_MODEL=openai/gpt-oss-120b

# --- Summary + Chat Q&A (Poolside) ---
POOLSIDE_API_KEY=sk-...                  # required for summaries and /api/ask
POOLSIDE_BASE_URL=https://inference.poolside.ai/v1
POOLSIDE_MODEL=poolside/laguna-xs-2.1

# --- Voice diarization (Deepgram, free $200 credit) ---
DEEPGRAM_API_KEY=...                     # https://console.deepgram.com/signup
DEEPGRAM_MODEL=nova-3

# --- Limits & retention ---
MAX_UPLOAD_MB=200                        # shown in "file too large" errors (hard cap: 2 GB)
RETENTION_DAYS=7                         # transcripts older than this are auto-deleted daily

# --- Storage (optional) ---
DATABASE_URL=postgres://...              # set → PostgreSQL; unset → local data/library.json

# --- Zoom (server-to-server OAuth app, optional) ---
ZOOM_ACCOUNT_ID=
ZOOM_CLIENT_ID=
ZOOM_CLIENT_SECRET=
ZOOM_WEBHOOK_SECRET=

# --- Microsoft Teams (Azure AD app, optional) ---
TEAMS_TENANT_ID=
TEAMS_CLIENT_ID=
TEAMS_CLIENT_SECRET=
TEAMS_USER_ID=
```

## Storage

- **With `DATABASE_URL`** — PostgreSQL table `transcripts` (segments as JSONB, audio as BYTEA). The schema is created automatically on boot.
- **Without** — local JSON file `data/library.json` plus audio files under `data/audio/`. Delete them to reset.

Either way, transcripts are auto-deleted after `RETENTION_DAYS` days (cleanup runs 30s after boot, then every 24h).

## API endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | GET | Status: which keys/models are configured |
| `/api/transcribe` | POST | Audio (field `audio`, optional `mic`) → transcript + library record (audio stored) |
| `/api/transcribe-chunk` | POST | Single live chunk → segments, not persisted |
| `/api/speakers` | POST | Text-based speaker labeling (Groq LLM), max ~40k chars |
| `/api/summarize` | POST | Summary via Poolside; `{ text, template }`, max ~40k chars |
| `/api/ask` | POST | Chat Q&A over a transcript; `{ text, question, history? }` |
| `/api/diarize` | POST | Deepgram voice diarization (fields `audio`, optional `mic`) |
| `/api/import` | POST | Transcript file (field `transcript`) → parsed segments + library record |
| `/api/library` | GET | List all transcripts (flat text, `hasAudio`, segment counts) |
| `/api/library/:id` | GET / PATCH / DELETE | Fetch full text · rename title / apply `speakerMap` · remove |
| `/api/library/:id/audio` | GET | Download the stored audio for a transcript |
| `/api/zoom/status` | GET | Zoom credential status |
| `/api/zoom/sync?days=7` | GET | Sync Zoom cloud recordings (max 30 days back) |
| `/api/webhooks/zoom` | POST | Zoom webhook receiver (URL validation + `recording.completed`) |
| `/api/teams/status` | GET | Teams credential status |
| `/api/teams/sync` | GET | Sync Teams meeting transcripts via Microsoft Graph |

## Deployment (Render)

`render.yaml` defines a one-click blueprint: a free web service + free PostgreSQL database. After deploying, set `GROQ_API_KEY`, `POOLSIDE_API_KEY`, and `DEEPGRAM_API_KEY` in the Render dashboard — `DATABASE_URL` is wired up automatically. Health check: `/api/health`.

## Zoom setup

1. Create a **Server-to-Server OAuth** app at https://marketplace.zoom.us/develop/create
2. Add scopes: `recording:read`, `recording:read:admin`, `user:read`
3. Copy Account ID, Client ID, Client Secret into `.env`
4. Hosts must enable **Cloud recording** + **Record transcript** (paid plan required)
5. (Optional) Webhook: add `http://<host>/api/webhooks/zoom` with the `recording.completed` event and set `ZOOM_WEBHOOK_SECRET`

## Teams setup

1. Register an app at https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps → New registration
2. Create a client secret → set `TEAMS_CLIENT_SECRET`
3. API permissions → **Application** type: `OnlineMeetingTranscript.Read.All`, `OnlineMeeting.Read.All` → Grant admin consent
4. Set `TEAMS_USER_ID` to the organizer's object ID or UPN
5. Meeting organizers must enable **Transcription** per meeting

## Why it's free: how the real companies do it

Research on how Fireflies, Fathom, tl;dv, Tactiq, and Otter capture meetings:

1. **Bot joins the meeting** (Fireflies' main method) — uses the **Zoom Meeting SDK**, which "follows the Zoom license model" (paid) and since March 2026 requires ZAK/OBF authorization for apps joining outside their account. **Not free.**
2. **Desktop / local capture** — Fireflies ships a *"Fireflies Desktop App: record, capture, and get real-time meeting insights on Desktop."* The app records on **your device** while you're in the meeting. **This is the free approach** — our **Capture meeting tab** button does exactly this: it records the meeting's audio from the browser tab, locally, with zero API calls.
3. **Read built-in live captions** (what free tools like Tactiq do) — a browser extension reads the captions Meet/Teams/Zoom web already display. 100% free; can be added later as a Chrome extension.

Zoom's cloud recording (paid) is only one of these three paths — the free one is local/tab capture.

### How "Capture meeting tab" works
- Open your meeting in **Chrome or Edge** (Zoom web, Teams web, Google Meet, Slack, etc.)
- Click **Capture meeting tab** → pick the meeting tab → check **"Share tab audio"**
- Your meeting's audio is recorded locally and saved, ready to transcribe
- Note: desktop-app windows (the installed Zoom/Teams app) can't share audio in the browser — use the web version, or just import the host's transcript
