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
const POOL_KEY = process.env.POOLSIDE_API_KEY || '';
const POOL_BASE = (process.env.POOLSIDE_BASE_URL || 'https://inference.poolside.ai/v1').replace(/\/+$/, '');
const POOL_MODEL = process.env.POOLSIDE_MODEL || 'poolside/laguna-xs-2.1';
const DG_KEY = process.env.DEEPGRAM_API_KEY || '';
const DG_MODEL = process.env.DEEPGRAM_MODEL || 'nova-3';
const MAX_MB = Number(process.env.MAX_UPLOAD_MB) || 200;
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS) || 7;

const keyIsSet = () =>
  API_KEY.startsWith('gsk_') && !API_KEY.includes('YOUR_KEY_HERE');

const poolKeyIsSet = () =>
  POOL_KEY.startsWith('sky_') && POOL_KEY.length > 20;

const dgKeyIsSet = () =>
  DG_KEY.length > 20 && !DG_KEY.includes('YOUR_KEY');

const AUDIO_MIME = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm',
  mp4: 'audio/mp4',
};

// App is served at /app; landing page is served at /.
app.use('/app', express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (/\.(js|mjs|css|html|json|svg)$/.test(filePath)) {
      res.setHeader('Content-Type', res.getHeader('Content-Type') + '; charset=utf-8');
    }
  },
}));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'landing.html'));
});
app.use(express.json({ limit: '25mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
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

const MIME_TO_EXT = {
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/opus': 'opus',
};
function audioExtFromMime(mime) {
  if (!mime) return 'audio';
  return MIME_TO_EXT[mime.toLowerCase()] || (mime.split('/')[1] || 'audio').replace(/[^a-z0-9]/gi, '');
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
    orKeySet: poolKeyIsSet(),
    summaryModel: POOL_MODEL,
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
        audio: audioFile.buffer,
        audioMime: audioFile.mimetype || 'audio/webm',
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
      audio: audioFile.buffer,
      audioMime: audioFile.mimetype || 'audio/webm',
    });
    res.json({ text: mergedText, record: savedRecord(record, mergedText), model: MODEL });
  } catch (err) {
    console.error('Transcribe error:', err.message);
    res.status(err.status || 500).json({ error: err.status ? err.message : `Server error: ${err.message}` });
  }
});

/* ---------- Live transcript chunk (no persistence) ---------- */
app.post('/api/transcribe-chunk', upload.single('audio'), async (req, res) => {
  try {
    if (!keyIsSet()) {
      return res.status(500).json({ error: 'GROQ_API_KEY is not set. Edit .env.' });
    }
    if (!req.file) return res.status(400).json({ error: 'No audio chunk provided.' });
    const result = await transcribeWithGroq(req.file.buffer, req.file.originalname || 'chunk.webm');
    res.json({ segments: result.segments, text: result.text });
  } catch (err) {
    console.error('Chunk error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Server error' });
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

/* ---------- AI summary (Poolside) ---------- */
app.post('/api/summarize', async (req, res) => {
  try {
    if (!poolKeyIsSet()) {
      return res.status(500).json({
        error: 'POOLSIDE_API_KEY is not set. Edit .env and add your key.',
      });
    }
    const text = (req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'No transcript text provided.' });
    if (text.length > 40000) return res.status(400).json({ error: 'Transcript too long for summary (max ~40k chars).' });

    const template = (req.body?.template || 'standard').toString().toLowerCase();
    const TEMPLATES = {
      standard:
        `Summarize the meeting transcript below into clean, well-formatted Markdown with these exact sections:\n\n` +
        `## Overview\n2-3 sentences capturing the meeting's purpose and outcome.\n\n` +
        `## Key Points\n- Bullet list of the main discussion points.\n\n` +
        `## Decisions\n- Bullet list of decisions made (or "None recorded" if none).\n\n` +
        `## Action Items\n- Bullet list, each starting with the owner if known (e.g., "Jake: prepare slides by Friday"), otherwise "Unassigned:".\n\n` +
        `## Open Questions\n- Bullet list of open questions (or "None" if none).\n\n` +
        `Use the exact section headings. Keep it concise (under ~300 words). Do not invent facts not in the transcript.`,
      standup:
        `Summarize this standup meeting transcript into clean, well-formatted Markdown with these exact sections:\n\n` +
        `## Date & Attendees\nList the date (if mentioned) and the people who spoke.\n\n` +
        `## Yesterday (Done)\n- What each person said they completed.\n\n` +
        `## Today (Planned)\n- What each person committed to working on.\n\n` +
        `## Blockers\n- Anything preventing progress, with owner if mentioned.\n\n` +
        `## Decisions & Notes\n- Any decisions made or noteworthy items.\n\n` +
        `Group bullets by speaker. Keep it under ~300 words. Do not invent facts.`,
      'sales call':
        `Summarize this sales call transcript into clean, well-formatted Markdown with these exact sections:\n\n` +
        `## Attendees & Company\nWho was on the call, if mentioned.\n\n` +
        `## Customer Pain Points\n- The problems or needs the customer described.\n\n` +
        `## Objections Raised\n- Any pushback, concerns, or blockers from the customer.\n\n` +
        `## What We Pitched / Proposed\n- The solution, features, or pricing discussed.\n\n` +
        `## Next Steps & Follow-ups\n- Concrete actions with owners and dates if mentioned.\n\n` +
        `Keep it under ~300 words. Do not invent facts.`,
      '1-on-1':
        `Summarize this 1-on-1 meeting transcript into clean, well-formatted Markdown with these exact sections:\n\n` +
        `## Wins & Progress\n- Recent accomplishments discussed.\n\n` +
        `## Challenges & Frustrations\n- Current blockers or concerns.\n\n` +
        `## Feedback Given\n- Constructive feedback exchanged.\n\n` +
        `## Action Items\n- Concrete next steps with owners.\n\n` +
        `## Personal / Career\n- Anything about growth, learning, or well-being if mentioned.\n\n` +
        `Keep it under ~300 words. Do not invent facts.`,
      lecture:
        `Summarize this lecture / class transcript into clean, well-formatted Markdown with these exact sections:\n\n` +
        `## Topic & Summary\n2-3 sentences: what was the lecture about?\n\n` +
        `## Key Concepts\n- The main ideas, definitions, or theories presented.\n\n` +
        `## Examples & Explanations\n- Concrete examples, analogies, or demonstrations mentioned.\n\n` +
        `## Questions Raised\n- Any questions the audience or speaker asked.\n\n` +
        `## Further Reading / Resources\n- Anything mentioned as recommended reading, references, or next steps.\n\n` +
        `Keep it under ~400 words. Do not invent facts.`,
    };
    const templateInstruction = TEMPLATES[template] || TEMPLATES.standard;
    const prompt =
      `You are a professional meeting summarizer.\n\n` +
      templateInstruction + `\n\n` +
      `Transcript:\n${text}`;

    const poolController = new AbortController();
    const poolTimeout = setTimeout(() => poolController.abort(), 60000);
    const response = await fetch(`${POOL_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${POOL_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: POOL_MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0.3 }),
      signal: poolController.signal,
    }).finally(() => clearTimeout(poolTimeout));
    const json = await response.json();
    if (!response.ok) {
      const msg = json.error?.message || json.error?.code || `Poolside returned ${response.status}`;
      return res.status(response.status).json({ error: String(msg) });
    }
    res.json({
      summary: (json.choices?.[0]?.message?.content || '').trim(),
      model: json.model || POOL_MODEL,
    });
  } catch (err) {
    console.error('Summary error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
});

/* ---------- Chat Q&A about a transcript (Poolside) ---------- */
app.post('/api/ask', async (req, res) => {
  try {
    if (!poolKeyIsSet()) {
      return res.status(500).json({
        error: 'POOLSIDE_API_KEY is not set. Edit .env and add your key.',
      });
    }
    const text = (req.body?.text || '').trim();
    const question = (req.body?.question || '').trim();
    if (!text) return res.status(400).json({ error: 'No transcript text provided.' });
    if (!question) return res.status(400).json({ error: 'No question provided.' });
    if (question.length > 1000) return res.status(400).json({ error: 'Question too long (max 1000 chars).' });

    // Use the last ~10k chars of the transcript (most likely to contain the answer)
    const truncated = text.length > 10000 ? text.slice(-10000) : text;

    // Poolside's free models are coding-tuned, so we must put the transcript
    // IN the user message (not just a system message) and make the instruction
    // impossible to ignore, otherwise the model treats it as generic chat.
    const userMessage =
      `You are a knowledgeable, friendly meeting assistant. The user just asked a QUESTION about a meeting. Read the MEETING TRANSCRIPT below and respond in a natural, conversational way. Follow these rules IN ORDER:\n\n` +
      `1. DIRECT ANSWER — search the transcript for content that directly answers the question. If found, write 2-4 sentences that:\n` +
      `   - Quote or paraphrase the relevant part.\n` +
      `   - Include the speaker and any useful context (e.g., "Sarah said that...").\n` +
      `   - Add a brief interpretation only if the transcript supports it.\n` +
      `   - End with ONE short follow-up question on its own line that invites the user to dig deeper (e.g., "Want me to pull out the action items around this?", "Want to know who else weighed in?", "Should I summarize this whole discussion?"). Phrase it naturally, not like a menu.\n\n` +
      `2. RELATED ANSWER — if you do NOT find a direct answer, look for content that is semantically RELATED (similar topic, keywords, people, themes). Reply using EXACTLY this format (one short paragraph, plain text, then a follow-up):\n` +
      `   "Based on the transcript, I couldn't find anyone talking about [the question topic] directly, but I did find [the related content, quoted or paraphrased from the transcript]."\n` +
      `   Then end with ONE follow-up question on its own line that ties to the related content you found (e.g., "Want me to explain that part in more detail?" or "Should I list everything mentioned about [related topic]?").\n\n` +
      `3. NOTHING RELATED — if the transcript has nothing related at all, reply with EXACTLY two short lines:\n` +
      `   "Not mentioned in the transcript."\n` +
      `   "This transcript mainly covers: [one-sentence summary of the transcript's actual topics from what you read]. Want me to answer something from those instead?"\n\n` +
      `Global rules:\n` +
      `- Use ONLY facts from the transcript. Never use outside knowledge.\n` +
      `- Never invent names, numbers, or quotes that aren't in the transcript.\n` +
      `- No markdown, no bullet points, no headers — natural prose, like a helpful colleague.\n` +
      `- Keep the follow-up question to one sentence. Don't repeat the user's question back at them.\n\n` +
      `=== MEETING TRANSCRIPT (BEGIN) ===\n${truncated}\n=== MEETING TRANSCRIPT (END) ===\n\n` +
      `QUESTION: ${question}`;

    const messages = [
      {
        role: 'system',
        content: "You are a friendly meeting assistant. Give a conversational 2-4 sentence answer grounded in the transcript, with speaker and context. End with one short natural follow-up question. If the answer is in the transcript, quote/paraphrase it. If not directly there but related content exists, use the \"couldn't find directly, but I did find...\" framing. If nothing related, say \"Not mentioned in the transcript.\" and suggest what the transcript is actually about.",
      },
      { role: 'user', content: userMessage },
    ];
    if (Array.isArray(req.body?.history)) {
      req.body.history.slice(-6).forEach((m) => {
        if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
          messages.push({ role: m.role, content: m.content.slice(0, 2000) });
        }
      });
    }
    messages.push({
      role: 'user',
      content: `Reminder: follow the same three rules (direct → related with framing → not mentioned + suggest topic). The transcript was provided earlier in this conversation. Keep it conversational (2-4 sentences) and end with ONE short follow-up question. No markdown.\n\nQUESTION: ${question}`,
    });

    const poolController = new AbortController();
    const poolTimeout = setTimeout(() => poolController.abort(), 60000);
    const response = await fetch(`${POOL_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${POOL_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: POOL_MODEL, messages, temperature: 0.2 }),
      signal: poolController.signal,
    }).finally(() => clearTimeout(poolTimeout));
    const json = await response.json();
    if (!response.ok) {
      const msg = json.error?.message || json.error?.code || `Poolside returned ${response.status}`;
      return res.status(response.status).json({ error: String(msg) });
    }
    res.json({
      answer: (json.choices?.[0]?.message?.content || '').trim(),
      model: json.model || POOL_MODEL,
    });
  } catch (err) {
    console.error('Ask error:', err.message);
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

app.patch('/api/library/:id', async (req, res) => {
  try {
    const body = req.body || {};
    const fields = {};
    if (typeof body.title === 'string') {
      const title = body.title.trim();
      if (!title) return res.status(400).json({ error: 'Title is required.' });
      if (title.length > 200) return res.status(400).json({ error: 'Title too long (max 200 chars).' });
      fields.title = title;
    }
    if (body.speakerMap && typeof body.speakerMap === 'object') {
      const rec = await store.get(req.params.id);
      if (!rec) return res.status(404).json({ error: 'Transcript not found.' });
      const map = body.speakerMap;
      const segments = (rec.segments || []).map((s) => {
        if (s && s.speaker && map[s.speaker]) {
          return { ...s, speaker: String(map[s.speaker]).slice(0, 100) };
        }
        return s;
      });
      fields.segments = segments;
    }
    if (!Object.keys(fields).length) {
      return res.status(400).json({ error: 'No updatable fields provided.' });
    }
    const updated = await store.update(req.params.id, fields);
    if (!updated) return res.status(404).json({ error: 'Transcript not found.' });
    res.json({
      id: updated.id,
      title: updated.title,
      segments: updated.segments,
    });
  } catch (err) {
    console.error('Update error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
});

app.get('/api/library/:id/audio', async (req, res) => {
  try {
    const rec = await store.get(req.params.id);
    if (!rec) return res.status(404).json({ error: 'Transcript not found.' });
    const audio = await store.getAudio(req.params.id);
    if (!audio || !audio.buffer) return res.status(404).json({ error: 'No audio stored for this transcript.' });
    const title = (rec.title || 'audio').replace(/[^\w. -]/g, '_');
    const ext = audioExtFromMime(audio.mime);
    res.setHeader('Content-Type', audio.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${title}.${ext}"`);
    res.setHeader('Content-Length', audio.buffer.length);
    res.send(audio.buffer);
  } catch (err) {
    console.error('Audio download error:', err.message);
    res.status(500).json({ error: `Server error: ${err.message}` });
  }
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
  console.log(`  Summary/Chat: Poolside ${POOL_MODEL} (key set: ${poolKeyIsSet()})`);
  console.log(`  Voice diarization: Deepgram ${DG_MODEL} (key set: ${dgKeyIsSet()})`);
  console.log(`  Zoom configured: ${zoom.keySet()} | Teams configured: ${teams.keySet()}`);
  console.log(`  Storage: ${process.env.DATABASE_URL ? 'PostgreSQL' : 'local JSON file'}`);
  console.log(`  Auto-cleanup: deleting library entries older than ${RETENTION_DAYS} days, every 24h`);
});

async function runRetentionCleanup() {
  try {
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const deleted = await store.deleteOlderThan(cutoff);
    if (deleted > 0) console.log(`[cleanup] removed ${deleted} transcript(s) older than ${RETENTION_DAYS} days`);
  } catch (e) {
    console.error('[cleanup] error:', e.message);
  }
}

setTimeout(runRetentionCleanup, 30 * 1000);
setInterval(runRetentionCleanup, 24 * 60 * 60 * 1000);

store.init().catch((e) => console.error('DB init error (using file storage):', e.message));
