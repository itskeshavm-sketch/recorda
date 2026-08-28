# Meeting Transcriber

AI meeting / audio → text transcriber using **free Groq whisper models**. Record meetings from your browser tab, mix in your mic, import Zoom/Teams transcripts, and label speakers for free.

## Quick start

```bash
cd meeting-transcriber
npm install
# edit .env → set GROQ_API_KEY (free key from https://console.groq.com/keys)
npm start
# → http://localhost:3000
```

## Features

| Feature | How |
|---|---|
| 🎙️ **Live mic recording** | Mic → webm → Groq whisper → transcript |
| 🎬 **Capture meeting tab (FREE)** | Record audio from your meeting's browser tab (Zoom web / Teams web / Meet / Slack) with `getDisplayMedia` — no bot, no paid Zoom plan |
| 🎙️+🎬 **Record full meeting** | Captures your mic + the meeting tab audio together (everyone in the transcript) |
| 🗣️ **Label speakers (AI)** | Free Groq LLM inserts `Speaker 1:` / `Speaker 2:` turns into any transcript (then find & replace for real names) |
| ✨ **AI Summary** | Free OpenRouter model (`openrouter/free`) generates a formatted summary: Overview, Key Points, Decisions, Action Items, Open Questions |
| 📁 **Audio upload** | mp3, wav, m4a, ogg, flac, webm, aac |
| 📄 **Import transcripts** | .vtt (Zoom/Teams), .srt, .txt, .docx |
| 📚 **Library** | All transcripts saved locally in `data/library.json` |
| 📋 **Copy / Download** | One-click copy or .txt download |
| **Zoom API sync** *(optional)* | Auto-pull cloud recordings + transcripts (server-to-server OAuth, **needs paid Zoom plan**) |
| **Teams API sync** *(optional)* | Pull transcripts via Microsoft Graph (**free** with M365 tenant + admin consent) |
| **Zoom webhook** *(optional)* | Auto-import when recording completes |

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

## Transcription engine (Groq, free)

| Model | Use |
|---|---|
| `whisper-large-v3-turbo` | **Default.** Fast, $0.04/hr, free-tier rate-limited |
| `whisper-large-v3` | Higher accuracy, $0.111/hr |
| `openai/gpt-oss-120b` | Free text model for **AI speaker labeling** |

Change `GROQ_MODEL` / `GROQ_TEXT_MODEL` in `.env` to switch.

> Note: OpenRouter was evaluated first for audio but its free-tier models don't accept audio (requires a $0.50 balance), so **Groq** handles transcription + speaker labeling. **OpenRouter (`openrouter/free`)** handles AI summaries to save Groq's daily token limit.

## .env reference

```ini
GROQ_API_KEY=gsk_...                  # required for transcription (free)
GROQ_MODEL=whisper-large-v3-turbo
GROQ_TEXT_MODEL=openai/gpt-oss-120b
OPENROUTER_API_KEY=sk-or-v1-...       # required for AI summaries (free)
OPENROUTER_SUMMARY_MODEL=openrouter/free   # auto-routes to an available free model
MAX_UPLOAD_MB=25

# --- Zoom (server-to-server OAuth app) ---
ZOOM_ACCOUNT_ID=
ZOOM_CLIENT_ID=
ZOOM_CLIENT_SECRET=
ZOOM_WEBHOOK_SECRET=

# --- Microsoft Teams (Azure AD app) ---
TEAMS_TENANT_ID=
TEAMS_CLIENT_ID=
TEAMS_CLIENT_SECRET=
TEAMS_USER_ID=
```

## Zoom setup

1. Create a **Server-to-Server OAuth** app at https://marketplace.zoom.us/develop/create
2. Add scopes: `recording:read`, `recording:read:admin`, `user:read`
3. Copy Account ID, Client ID, Client Secret into `.env`
4. Hosts must enable **Cloud recording** + **Record transcript** (paid plan required)
5. (Optional) Set up the webhook: add `http://<host>/api/webhooks/zoom` with `recording.completed` event

## Teams setup

1. Register an app at https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps → New registration
2. Create a client secret → set `TEAMS_CLIENT_SECRET`
3. API permissions → **Application** type: `OnlineMeetingTranscript.Read.All`, `OnlineMeeting.Read.All` → Grant admin consent
4. Set `TEAMS_USER_ID` to the organizer's object ID or UPN
5. Meeting organizers must enable **Transcription** per meeting

## API endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/transcribe` | POST | Upload audio (field `audio`), returns `{ text, record, model, usage }` |
| `/api/import` | POST | Upload transcript file (field `transcript`), returns `{ text, record }` |
| `/api/library` | GET | List all saved transcripts |
| `/api/library/:id` | GET | Get full transcript text |
| `/api/library/:id` | DELETE | Remove from library |
| `/api/zoom/sync?days=7` | GET | Sync Zoom cloud recordings |
| `/api/teams/sync` | GET | Sync Teams meeting transcripts |
| `/api/health` | GET | Status check |
| `/api/webhooks/zoom` | POST | Zoom webhook receiver |

## Data

All transcripts stored in `data/library.json` (local file, no database). Delete the file to reset.