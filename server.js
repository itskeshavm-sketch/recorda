require('dotenv').config();
const express = require('express');
const path = require('path');
const multer = require('multer');

const store = require('./services/store');
const parser = require('./services/transcriptParser');
const zoom = require('./services/zoom');
const teams = require('./services/teams');

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GROQ_API_KEY || '';
const MODEL = process.env.GROQ_MODEL || 'whisper-large-v3-turbo';
const TEXT_MODEL = process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-120b';
const OR_KEY = process.env.OPENROUTER_API_KEY || '';
const SUMMARY_MODEL = process.env.OPENROUTER_SUMMARY_MODEL || 'openrouter/free';
const DG_KEY = process.env.DEEPGRAM_API_KEY || '';
const DG_MODEL = process.env.DEEPGRAM_MODEL || 'nova-3';
const MAX_MB = Number(process.env.MAX_UPLOAD_MB) || 25;

const keyIsSet = () =>
  API_KEY.startsWith('gsk_') && !API_KEY.includes('YOUR_KEY_HERE');

const orKeyIsSet = () =>
  OR_KEY.startsWith('sk-or-') && !OR_KEY.includes('YOUR_KEY_HERE');

const dgKeyIsSet = () =>
  DG_KEY.length > 20 && !DG_KEY.includes('YOUR_KEY');

const AUDIO_MIME = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm',
  mp4: 'audio/mp4',
};

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '25mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MB * 1024 * 1024 },
});

const AUDIO_FORMATS = {
  mp3: 'mp3', wav: 'wav', m4a: 'm4a', aac: 'aac',
  ogg: 'ogg', opus: 'opus', flac: 'flac', webm: 'webm',
  mp4: 'mp4', mpeg: 'mp3', amr: 'amr',
};

function getFormat(filename) {
  const ext = (filename || '').split('.').pop().toLowerCase();
  return AUDIO_FORMATS[ext] || 'wav';
}

function savedRecord(rec, text, withTimestamps) {
  return {
    id: rec.id,
    title: rec.title,
    source: rec.source || null,
    platform: rec.platform || null,
    createdAt: rec.createdAt,
    segmentCount: rec.segments.length,
    text,
  };
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    model: MODEL,
    keySet: keyIsSet(),
    orKeySet: orKeyIsSet(),
    summaryModel: SUMMARY_MODEL,
    dgKeySet: dgKeyIsSet(),
    zoom: zoom.keySet(),
    teams: teams.keySet(),
  });
});

/* ---------- Audio transcription (Groq whisper, free tier) ---------- */
async function transcribeWithGroq(buffer, filename) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'audio/wav' }), filename || 'audio.wav');
  form.append('model', MODEL);
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${API_KEY}` },
    body: form,
  });
  const json = await response.json();
  if (!response.ok) {
    const msg = json.error?.message || JSON.stringify(json.error) || `Groq returned ${response.status}`;
    const err = new Error(String(msg));
    err.status = response.status;
    throw err;
  }
  return {
    text: (json.text || '').trim(),
    segments: (json.segments || [])
      .map((s) => ({ start: s.start ?? null, end: s.end ?? null, text: (s.text || '').trim() }))
      .filter((s) => s.text),
  };
}

app.post('/api/transcribe', upload.fields([{ name: 'audio', maxCount: 1 }, { name: 'mic', maxCount: 1 }]), async (req, res) => {
  try {
    const audioFile = req.files?.audio?.[0];
    if (!audioFile) return res.status(400).json({ error: 'No audio file provided (field name "audio").' });
    if (!keyIsSet()) {
      return res.status(500).json({
        error: 'GROQ_API_KEY is not set. Edit .env and add your free key from https://console.groq.com/keys',
      });
    }

    const meeting = await transcribeWithGroq(audioFile.buffer, audioFile.originalname);
    const micFile = req.files?.mic?.[0];

    if (!micFile || !meeting.text) {
      if (!meeting.text && !meeting.segments.length) {
        return res.status(200).json({ text: '', record: null, note: 'No speech detected.' });
      }
      const record = await store.add({
        title: audioFile.originalname.replace(/\.[^.]+$/, ''),
        platform: 'audio',
        segments: meeting.segments.length ? meeting.segments : [{ start: null, end: null, speaker: null, text: meeting.text }],
        format: 'groq',
      });
      const text = parser.segmentsToText(record.segments, false);
      return res.json({ text, record: savedRecord(record, text), model: MODEL });
    }

    const mic = await transcribeWithGroq(micFile.buffer, micFile.originalname);
    const merged = [];
    meeting.segments.forEach((s) => merged.push({ ...s, speaker: null }));
    mic.segments.forEach((s) => merged.push({ ...s, speaker: 'You' }));
    merged.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
    const mergedText = parser.segmentsToText(merged, false);
    const record = await store.add({
      title: audioFile.originalname.replace(/\.[^.]+$/, ''),
      platform: 'audio',
      segments: merged.length ? merged : [{ start: null, end: null, speaker: null, text: meeting.text }],
      format: 'groq',
    });
    res.json({ text: mergedText, record: savedRecord(record, mergedText), model: MODEL });
  } catch (err) {
    console.error('Transcribe error:', err.message);
    res.status(err.status || 500).json({ error: err.status ? err.message : `Server error: ${err.message}` });
  }
});

/* ---------- AI speaker labeling (Groq free text model) ---------- */
app.post('/api/speakers', async (req, res) => {
  try {
    if (!keyIsSet()) {
      return res.status(500).json({ error: 'GROQ_API_KEY is not set. Edit .env and add your free key from https://console.groq.com/keys' });
    }
    const text = (req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'No transcript text provided.' });
    if (text.length > 40000) return res.status(400).json({ error: 'Transcript too long for labeling (max ~40k chars).' });

    const prompt =
      `Below is a meeting transcript. Lines may already start with "You:" (your own voice) — keep those exactly as "You:" and do not renumber them. ` +
      `For the remaining turns, split into speaker turns and label them "Speaker 1:", "Speaker 2:", etc. ` +
      `Use the fewest speakers that fit the conversation flow, keep ALL words verbatim (do not summarize, correct, or add anything), ` +
      `and group consecutive lines from the same speaker into one turn. Output only the labeled transcript, one turn per line.\n\n` +
      `Transcript:\n${text}`;

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: TEXT_MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0 }),
    });
    const json = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: json.error?.message || `Groq returned ${response.status}` });
    }
    res.json({ text: (json.choices?.[0]?.message?.content || '').trim(), model: json.model || TEXT_MODEL });
  } catch (err) {
    console.error('Speaker labeling error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
});

/* ---------- AI summary (OpenRouter free text model) ---------- */
app.post('/api/summarize', async (req, res) => {
  try {
    if (!orKeyIsSet()) {
      return res.status(500).json({
        error: 'OPENROUTER_API_KEY is not set. Edit .env and add your key from https://openrouter.ai/settings/keys',
      });
    }
    const text = (req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'No transcript text provided.' });
    if (text.length > 40000) return res.status(400).json({ error: 'Transcript too long for summary (max ~40k chars).' });

    const prompt =
      `You are a professional meeting summarizer. Summarize the meeting transcript below into clean, well-formatted Markdown with these exact sections:\n\n` +
      `## Overview\n2-3 sentences capturing the meeting's purpose and outcome.\n\n` +
      `## Key Points\n- Bullet list of the main discussion points.\n\n` +
      `## Decisions\n- Bullet list of decisions made (or "None recorded" if none).\n\n` +
      `## Action Items\n- Bullet list, each starting with the owner if known (e.g., "Jake: prepare slides by Friday"), otherwise "Unassigned:".\n\n` +
      `## Open Questions\n- Bullet list of open questions (or "None" if none).\n\n` +
      `Use the exact section headings. Keep it concise (under ~300 words). Do not invent facts not in the transcript.\n\n` +
      `Transcript:\n${text}`;

    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OR_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'Meeting Transcriber',
      },
      body: JSON.stringify({ model: SUMMARY_MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0.3 }),
    });
    const json = await response.json();
    if (!response.ok) {
      const msg = json.error?.message || json.error?.code || `OpenRouter returned ${response.status}`;
      return res.status(response.status).json({ error: String(msg) });
    }
    res.json({
      summary: (json.choices?.[0]?.message?.content || '').trim(),
      model: json.model || SUMMARY_MODEL,
    });
  } catch (err) {
    console.error('Summary error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
});

/* ---------- Voice-based speaker separation (Deepgram diarization, free $200 credit) ---------- */
app.post('/api/diarize', upload.fields([{ name: 'audio', maxCount: 1 }, { name: 'mic', maxCount: 1 }]), async (req, res) => {
  try {
    if (!dgKeyIsSet()) {
      return res.status(500).json({
        error: 'DEEPGRAM_API_KEY is not set. Get a free key (no card, $200 credit) at https://console.deepgram.com/signup and add it to .env',
      });
    }
    const audioFile = req.files?.audio?.[0];
    if (!audioFile) return res.status(400).json({ error: 'No audio file provided (field name "audio").' });

    const ext = (audioFile.originalname || '').split('.').pop().toLowerCase();
    const mime = AUDIO_MIME[ext] || audioFile.mimetype || 'audio/wav';

    const url = `https://api.deepgram.com/v1/listen?diarize_model=latest&punctuate=true&utterances=true&model=${encodeURIComponent(DG_MODEL)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Token ${DG_KEY}`, 'Content-Type': mime },
      body: audioFile.buffer,
    });
    const json = await response.json();
    if (!response.ok) {
      const msg = json.err_msg || json.error || `Deepgram returned ${response.status}`;
      return res.status(response.status).json({ error: String(msg) });
    }

    const utterances = json?.results?.utterances || [];
    if (!utterances.length) {
      return res.status(200).json({ text: '', note: 'No speech / no speakers detected in the meeting audio.' });
    }

    const meetingSegs = utterances
      .map((u) => ({
        start: u.start ?? null,
        end: u.end ?? null,
        speaker: `Speaker ${(u.speaker ?? 0) + 1}`,
        text: (u.transcript || '').trim(),
      }))
      .filter((s) => s.text);

    let merged = meetingSegs;
    const micFile = req.files?.mic?.[0];
    if (micFile) {
      try {
        const mic = await transcribeWithGroq(micFile.buffer, micFile.originalname);
        const micSegs = mic.segments.map((s) => ({ ...s, speaker: 'You' }));
        merged = [...meetingSegs, ...micSegs];
        merged.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
      } catch (e) {
        console.error('Mic transcription for diarize failed:', e.message);
      }
    }

    const text = parser.segmentsToText(merged, false);
    const record = await store.add({
      title: audioFile.originalname.replace(/\.[^.]+$/, ''),
      platform: 'audio',
      segments: merged,
      format: 'deepgram-diarize',
    });
    const speakerCount = new Set(meetingSegs.map((s) => s.speaker)).size;
    res.json({ text, record: savedRecord(record, text), model: `Deepgram ${DG_MODEL}`, speakerCount });
  } catch (err) {
    console.error('Diarize error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
});

/* ---------- Transcript import (.vtt / .srt / .txt / .docx) ---------- */
app.post('/api/import', upload.single('transcript'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No transcript file provided (field name "transcript").' });
    const { segments, format } = await parser.parseTranscriptFile(req.file.originalname, req.file.buffer);
    if (!segments.length) return res.status(400).json({ error: 'No transcript content found in file.' });
    const record = await store.add({
      title: (req.body.title || req.file.originalname.replace(/\.[^.]+$/, '')).trim(),
      platform: req.body.platform || 'manual',
      segments,
      format,
    });
    const text = parser.segmentsToText(segments, false);
    res.json({ record: savedRecord(record, text), text });
  } catch (err) {
    console.error('Import error:', err.message);
    res.status(400).json({ error: err.message });
  }
});

/* ---------- Transcript library ---------- */
app.get('/api/library', async (req, res) => {
  res.json(await store.list());
});

app.get('/api/library/:id', async (req, res) => {
  const rec = await store.get(req.params.id);
  if (!rec) return res.status(404).json({ error: 'Transcript not found.' });
  res.json(savedRecord(rec, parser.segmentsToText(rec.segments, false)));
});

app.delete('/api/library/:id', async (req, res) => {
  await store.remove(req.params.id);
  res.json({ ok: true });
});

/* ---------- Zoom sync ---------- */
app.get('/api/zoom/status', (req, res) => {
  res.json({ configured: zoom.keySet(), creds: zoom.creds });
});

app.get('/api/zoom/sync', async (req, res) => {
  try {
    if (!zoom.keySet()) {
      return res.status(400).json({ error: 'Zoom not configured. Set ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET in .env' });
    }
    const days = Math.min(Number(req.query.days) || 7, 30);
    const meetings = await zoom.listRecordings({ days });
    const imported = [];
    const skipped = [];
    for (const meeting of meetings) {
      const files = (meeting.recording_files || []).filter(
        (f) => f.file_type === 'TRANSCRIPT' || f.file_type === 'VTT' || f.file_type === 'M4A'
      );
      for (const file of files) {
        const source = `zoom-${meeting.uuid}-${file.id}`;
        const existing = await store.get(source);
        if (existing) { skipped.push(source); continue; }
        if (!file.download_url) continue;
        try {
          const content = await zoom.downloadTranscript(file.download_url);
          let segments;
          let ok = false;
          try {
            ({ segments } = await parser.parseTranscriptFile('transcript.vtt', Buffer.from(content)));
            ok = segments.length > 0;
          } catch {
            ok = false;
          }
          if (!ok) segments = content.split('\n').filter((l) => l.trim()).map((text) => ({ start: null, end: null, speaker: null, text }));
          const record = await store.upsertBySource(source, {
            title: meeting.topic || 'Zoom Meeting',
            platform: 'zoom',
            segments,
            format: 'vtt',
            meetingId: meeting.uuid,
            occurredAt: meeting.start_time,
          });
          imported.push(record.id);
        } catch (e) {
          console.error('Zoom import error for', source, e.message);
        }
      }
    }
    res.json({ imported, skipped, totalMeetings: meetings.length });
  } catch (err) {
    console.error('Zoom sync error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/webhooks/zoom', (req, res) => {
  const verification = zoom.handleVerificationRequest(req.body);
  if (verification) return res.json(verification);

  if (req.body?.event === 'recording.completed' && req.body?.payload?.object?.id) {
    const meetingId = req.body.payload.object.id;
    setTimeout(async () => {
      try {
        const meetings = await zoom.listRecordings({ days: 7 });
        const meeting = meetings.find((m) => m.id === meetingId) || meetings.find((m) => m.uuid === meetingId);
        if (!meeting) return;
        for (const file of meeting.recording_files || []) {
          const source = `zoom-${meeting.uuid}-${file.id}`;
          if (await store.get(source) || (!file.download_url)) continue;
          if (file.file_type === 'TRANSCRIPT' || file.file_type === 'VTT') {
            try {
              const content = await zoom.downloadTranscript(file.download_url);
              const { segments } = await parser.parseTranscriptFile('transcript.vtt', Buffer.from(content));
              if (segments.length) {
                await store.upsertBySource(source, {
                  title: meeting.topic || 'Zoom Meeting',
                  platform: 'zoom',
                  segments,
                  format: 'vtt',
                  meetingId: meeting.uuid,
                  occurredAt: meeting.start_time,
                });
              }
            } catch (e) {
              console.error('Zoom webhook import error:', e.message);
            }
          }
        }
      } catch (e) {
        console.error('Zoom webhook handler error:', e.message);
      }
    }, 5000);
  }
  res.json({ ok: true });
});

/* ---------- Teams (Microsoft Graph) sync ---------- */
app.get('/api/teams/status', (req, res) => {
  res.json({ configured: teams.keySet(), creds: teams.creds });
});

app.get('/api/teams/sync', async (req, res) => {
  try {
    if (!teams.keySet()) {
      return res.status(400).json({
        error: 'Teams not configured. Set TEAMS_TENANT_ID, TEAMS_CLIENT_ID, TEAMS_CLIENT_SECRET, TEAMS_USER_ID in .env',
      });
    }
    const meetings = await teams.listOnlineMeetings();
    const imported = [];
    const skipped = [];
    for (const meeting of meetings) {
      let transcripts;
      try {
        transcripts = await teams.listTranscripts(meeting.id);
      } catch (e) {
        console.error('Teams transcripts error for', meeting.subject, e.message);
        continue;
      }
      for (const t of transcripts) {
        const source = `teams-${t.meetingId}-${t.id}`;
        if (await store.get(source)) { skipped.push(source); continue; }
        try {
          const content = await teams.fetchTranscriptContent(meeting.id, t.id);
          let segments;
          let ok = false;
          try {
            ({ segments } = await parser.parseTranscriptFile('transcript.vtt', Buffer.from(content)));
            ok = segments.length > 0;
          } catch {
            ok = false;
          }
          if (!ok) segments = content.split('\n').filter((l) => l.trim()).map((text) => ({ start: null, end: null, speaker: null, text }));
          const record = await store.upsertBySource(source, {
            title: meeting.subject || 'Teams Meeting',
            platform: 'teams',
            segments,
            format: 'vtt',
            meetingId: meeting.id,
            occurredAt: meeting.startDateTime,
          });
          imported.push(record.id);
        } catch (e) {
          console.error('Teams import error for', source, e.message);
        }
      }
    }
    res.json({ imported, skipped, totalMeetings: meetings.length });
  } catch (err) {
    console.error('Teams sync error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------- Error handling ---------- */
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `File too large (max ${MAX_MB}MB).` });
  }
  next(err);
});

app.listen(PORT, () => {
  console.log(`Meeting Transcriber running on http://localhost:${PORT}`);
  console.log(`  Groq model: ${MODEL} (key set: ${keyIsSet()})`);
  console.log(`  Summary: OpenRouter ${SUMMARY_MODEL} (key set: ${orKeyIsSet()})`);
  console.log(`  Voice diarization: Deepgram ${DG_MODEL} (key set: ${dgKeyIsSet()})`);
  console.log(`  Zoom configured: ${zoom.keySet()} | Teams configured: ${teams.keySet()}`);
  console.log(`  Storage: ${process.env.DATABASE_URL ? 'PostgreSQL' : 'local JSON file'}`);
});

store.init().catch((e) => console.error('DB init error (using file storage):', e.message));
