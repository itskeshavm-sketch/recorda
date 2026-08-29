const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/* ---------- Tabs ---------- */
document.querySelectorAll('#tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    btn.classList.add('active');
    $('tab-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'library') loadLibrary();
    if (btn.dataset.tab === 'sync') loadSyncStatus();
  });
});

function setStatus(id, msg, type = '') {
  const el2 = $(id);
  el2.textContent = msg;
  el2.className = 'status ' + type;
}

function toast(msg, type = 'info') {
  const icons = { ok: '✅', err: '⚠️', info: 'ℹ️' };
  const box = el('div', 'toast ' + type);
  box.append(el('span', 't-ic', icons[type] || 'ℹ️'), el('span', '', msg));
  $('toasts').append(box);
  setTimeout(() => { box.style.opacity = '0'; box.style.transition = 'opacity .3s'; setTimeout(() => box.remove(), 320); }, 4200);
}

function spinner(msg) {
  const sp = el('span', 'spinner');
  const tx = document.createTextNode(msg);
  const holder = $('status');
  holder.textContent = '';
  holder.append(sp, tx);
  holder.className = 'status';
}

/* ---------- Health ---------- */
async function init() {
  try {
    const r = await fetch('/api/health');
    const j = await r.json();
    $('modelTag').textContent = `Poolside ${j.summaryModel} · diarize ${j.dgKeySet ? 'on' : 'off'}`;
    const pills = [
      ['Groq', j.keySet],
      ['Poolside', j.orKeySet],
      ['Deepgram', j.dgKeySet],
      ['Zoom', j.zoom],
      ['Teams', j.teams],
    ];
    $('statusPills').innerHTML = pills
      .map(([name, on]) => `<div class="pill"><span class="dot ${on ? 'on' : 'off'}"></span>${name}<small>${on ? 'ready' : 'off'}</small></div>`)
      .join('');
    if (!j.keySet) {
      setStatus('status', 'Add your free GROQ_API_KEY from https://console.groq.com/keys to the .env file.', 'err');
    }
  } catch {
    $('modelTag').textContent = 'status: offline';
  }
}
init();

/* ================= TRANSCRIBE ================= */
const dropzone = $('dropzone');
const fileInput = $('fileInput');
const fileName = $('fileName');
const transcribeBtn = $('transcribeBtn');
const recordBtn = $('recordBtn');
const captureTabBtn = $('captureTabBtn');
const fullRecBtn = $('fullRecBtn');
const autoBtn = $('autoBtn');
const stopBtn = $('stopBtn');
const outputEl = $('output');
const transcriptEl = $('transcript');
const metaEl = $('meta');
const copyBtn = $('copyBtn');
const downloadBtn = $('downloadBtn');
const saveBtn = $('saveBtn');

let selectedFile = null;
let micFile = null;
let lastResult = { text: '', record: null };
let mediaRecorder = null;
let recordedChunks = [];
let recording = false;
let startTime = 0;
let timerId = null;

function setFile(file) {
  selectedFile = file;
  micFile = null;
  fileName.textContent = file ? `${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)` : '';
  transcribeBtn.disabled = !file;
}

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag');
  if (e.dataTransfer.files.length) setFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => setFile(fileInput.files[0] || null));

transcribeBtn.addEventListener('click', async () => {
  if (!selectedFile) return;
  const fd = new FormData();
  fd.append('audio', selectedFile);
  if (micFile) fd.append('mic', micFile);
  transcribeBtn.disabled = true;
  outputEl.classList.remove('show');
  spinner(micFile ? 'Transcribing meeting + your voice… (may take ~1 min)' : 'Transcribing… (can take a minute for long audio)');
  try {
    const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    lastResult = { text: j.text, record: j.record };
    transcriptEl.textContent = j.text || '(empty transcript)';
    metaEl.textContent = `${selectedFile.name}${micFile ? ' + your mic' : ''} · ${j.model} · 🕐 auto-deletes after 1 week`;
    outputEl.classList.add('show');
    refreshSpeakersPanel();
    chatBox.style.display = 'block';
    resetChat();
    setStatus('status', 'Done. Saved to library. 🕐 Valid only for one week (auto-deleted).', 'ok');
    toast('Transcript saved. Valid only for one week.', 'ok');
  } catch (e) {
    setStatus('status', 'Error: ' + e.message, 'err');
    toast('Transcription failed: ' + e.message, 'err');
  } finally {
    transcribeBtn.disabled = !selectedFile;
  }
});

copyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(transcriptEl.textContent);
  copyBtn.textContent = 'Copied!';
  toast('Transcript copied.', 'ok');
  setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
});

const labelBtn = $('labelBtn');
const levelsEl = $('levels');
let levelTimer = null;

function startLevels(micTracks, screenTracks) {
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  const makeMeter = (tracks) => {
    if (!tracks || !tracks.length) return null;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    ctx.createMediaStreamSource(new MediaStream(tracks)).connect(analyser);
    return analyser;
  };
  const micMeter = makeMeter(micTracks);
  const scrMeter = makeMeter(screenTracks);
  const data = new Uint8Array(256);
  const peakOf = (a) => {
    if (!a) return 0;
    a.getByteTimeDomainData(data);
    let p = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs((data[i] - 128) / 128);
      if (v > p) p = v;
    }
    return p;
  };
  const bar = (v) => {
    const levels = '▁▂▃▄▅▆▇█';
    const n = Math.min(7, Math.max(0, Math.round(v * 8) - 1));
    return levels[n];
  };
  levelsEl.style.display = 'block';
  levelTimer = setInterval(() => {
    const m = peakOf(micMeter);
    const s = peakOf(scrMeter);
    const silent = s < 0.01 && m > 0.02;
    levelsEl.classList.toggle('warn', silent);
    levelsEl.textContent = `🎙️ Mic: ${m.toFixed(2)} ${bar(m)}   📢 Meeting/tab: ${s.toFixed(2)} ${bar(s)}`;
    if (silent) levelsEl.textContent += '   ⚠️ Meeting audio is silent — you likely shared a window, not the tab.';
  }, 250);
}

function stopLevels() {
  if (levelTimer) { clearInterval(levelTimer); levelTimer = null; }
  levelsEl.style.display = 'none';
}

labelBtn.addEventListener('click', async () => {
  const text = transcriptEl.textContent;
  if (!text || text === '(empty transcript)') {
    setStatus('status', 'Transcribe something first.', 'err');
    return;
  }
  labelBtn.disabled = true;
  setStatus('status', 'Labeling speakers with AI…');
  try {
    const r = await fetch('/api/speakers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    transcriptEl.textContent = j.text;
    metaEl.textContent = `${metaEl.textContent.split(' · ')[0]} · ${j.model} · labeled`;
    refreshSpeakersPanel();
    setStatus('status', 'Speakers labeled as Speaker 1 / Speaker 2 — use the "Rename speakers" panel below to set real names.', 'ok');
    toast('Speakers labeled (text-based).', 'ok');
  } catch (e) {
    setStatus('status', 'Error: ' + e.message, 'err');
    toast('Labeling failed: ' + e.message, 'err');
  } finally {
    labelBtn.disabled = false;
  }
});

downloadBtn.addEventListener('click', () => downloadText(transcriptEl.textContent, 'transcript.txt'));

const summaryBtn = $('summaryBtn');
const summaryBox = $('summaryBox');
const summaryText = $('summaryText');
const summaryModel = $('summaryModel');
const summaryCopyBtn = $('summaryCopyBtn');
const summaryDownloadBtn = $('summaryDownloadBtn');
const summaryHideBtn = $('summaryHideBtn');
const summaryTemplate = $('summaryTemplate');
const statsBtn = $('statsBtn');
const statsBox = $('statsBox');
const statsContent = $('statsContent');
const statsHideBtn = $('statsHideBtn');
const speakersBox = $('speakersBox');
const speakersList = $('speakersList');
const speakersApplyBtn = $('speakersApplyBtn');
const speakersHideBtn = $('speakersHideBtn');
let lastSummary = '';

summaryBtn.addEventListener('click', async () => {
  const text = transcriptEl.textContent;
  if (!text || text === '(empty transcript)') {
    setStatus('status', 'Transcribe something first.', 'err');
    return;
  }
  summaryBtn.disabled = true;
  const prevLabel = summaryBtn.textContent;
  summaryBtn.textContent = 'Summarizing…';
  try {
    const r = await fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, template: summaryTemplate?.value || 'standard' }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    lastSummary = j.summary;
    summaryText.textContent = j.summary;
    summaryModel.textContent = `via ${j.model} · template: ${summaryTemplate?.value || 'standard'}`;
    summaryBox.style.display = 'block';
    setStatus('status', 'Summary generated.', 'ok');
    toast('Summary generated.', 'ok');
  } catch (e) {
    setStatus('status', 'Summary error: ' + e.message, 'err');
    toast('Summary failed: ' + e.message, 'err');
  } finally {
    summaryBtn.disabled = false;
    summaryBtn.textContent = prevLabel;
  }
});

summaryCopyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(lastSummary);
  summaryCopyBtn.textContent = 'Copied!';
  toast('Summary copied.', 'ok');
  setTimeout(() => (summaryCopyBtn.textContent = 'Copy'), 1200);
});

summaryDownloadBtn.addEventListener('click', () => downloadText(lastSummary, 'summary.md'));

summaryHideBtn.addEventListener('click', () => { summaryBox.style.display = 'none'; });

/* ================= CHAT Q&A ================= */
const chatBox = $('chatBox');
const chatMsgs = $('chatMsgs');
const chatForm = $('chatForm');
const chatInput = $('chatInput');
const chatSendBtn = $('chatSendBtn');
const chatClearBtn = $('chatClearBtn');
let chatHistory = [];
let chatBusy = false;

function resetChat() {
  chatHistory = [];
  chatMsgs.innerHTML = '<div class="chat-empty">Ask anything — e.g. "What were the action items?", "What did Jake say about the launch?", "Summarize the disagreement in 2 lines."</div>';
}
resetChat();

chatClearBtn.addEventListener('click', () => { resetChat(); chatInput.focus(); });


function appendMsg(role, text) {
  const empty = chatMsgs.querySelector('.chat-empty');
  if (empty) empty.remove();
  const m = el('div', 'msg ' + role);
  m.textContent = text;
  chatMsgs.append(m);
  chatMsgs.scrollTop = chatMsgs.scrollHeight;
  return m;
}

chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = chatInput.value.trim();
  if (!question || chatBusy) return;
  const ctx = transcriptEl.textContent || '';
  if (!ctx || ctx === '(empty transcript)') {
    toast('Transcribe something first to chat about it.', 'err');
    return;
  }
  chatBusy = true;
  chatInput.value = '';
  appendMsg('user', question);
  const thinking = appendMsg('assistant', 'Thinking…');
  thinking.classList.add('thinking');
  chatSendBtn.disabled = true;
  try {
    const r = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: ctx, question, history: chatHistory }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    thinking.classList.remove('thinking');
    thinking.textContent = j.answer;
    chatHistory.push({ role: 'user', content: question });
    chatHistory.push({ role: 'assistant', content: j.answer });
    if (chatHistory.length > 12) chatHistory = chatHistory.slice(-12);
  } catch (err) {
    thinking.classList.remove('thinking');
    thinking.textContent = 'Error: ' + err.message;
  } finally {
    chatBusy = false;
    chatSendBtn.disabled = false;
    chatInput.focus();
  }
});

/* ================= RENAME SPEAKERS ================= */
function detectSpeakers(text) {
  const names = new Set();
  const re = /^([A-Za-z0-9][A-Za-z0-9 _.'-]{0,50}):\s/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = m[1].trim();
    if (name && name.length <= 50) names.add(name);
  }
  return Array.from(names);
}

function populateSpeakersPanel(names) {
  speakersList.innerHTML = '';
  for (const name of names) {
    const row = el('div', 'speaker-row');
    row.append(el('span', 'old', name));
    row.append(el('span', 'arrow', '→'));
    const input = el('input', 'text-input');
    input.type = 'text';
    input.value = name;
    input.dataset.original = name;
    input.placeholder = 'Real name';
    input.style.maxWidth = '220px';
    row.append(input);
    speakersList.append(row);
  }
}

function refreshSpeakersPanel() {
  const names = detectSpeakers(transcriptEl.textContent || '');
  if (names.length >= 1) {
    populateSpeakersPanel(names);
    speakersBox.style.display = 'block';
  } else {
    speakersBox.style.display = 'none';
  }
}

speakersApplyBtn.addEventListener('click', async () => {
  const inputs = speakersList.querySelectorAll('input');
  const map = {};
  let changed = 0;
  inputs.forEach((inp) => {
    const orig = inp.dataset.original;
    const neu = inp.value.trim();
    if (neu && neu !== orig) {
      map[orig] = neu;
      changed++;
    }
  });
  if (!changed) {
    toast('No changes to apply.', 'info');
    return;
  }
  let text = transcriptEl.textContent || '';
  for (const [from, to] of Object.entries(map)) {
    const safe = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp('(^|\\n)' + safe + ':\\s', 'g'), (m, p1) => p1 + to + ': ');
  }
  transcriptEl.textContent = text;
  toast(`Renamed ${changed} speaker(s) in the transcript.`, 'ok');

  if (lastResult && lastResult.record && lastResult.record.id) {
    try {
      const r = await fetch('/api/library/' + lastResult.record.id, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speakerMap: map }),
      });
      if (r.ok) {
        const j = await r.json();
        lastResult.record = j;
        toast('Saved rename to library.', 'ok');
      } else {
        toast('Couldn’t save rename to library.', 'err');
      }
    } catch (e) {
      toast('Rename save error: ' + e.message, 'err');
    }
  }
  refreshSpeakersPanel();
});

speakersHideBtn.addEventListener('click', () => { speakersBox.style.display = 'none'; });

/* ================= SPEAKER STATS ================= */
function computeSpeakerStats(text) {
  const lines = (text || '').split('\n');
  const byName = new Map();
  let totalWords = 0;
  for (const line of lines) {
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9 _.'-]{0,50}):\s+(.*)$/);
    if (!m) continue;
    const name = m[1].trim();
    const content = m[2].trim();
    if (!content) continue;
    const words = content.split(/\s+/).filter(Boolean).length;
    totalWords += words;
    const cur = byName.get(name) || { name, words: 0, segments: 0 };
    cur.words += words;
    cur.segments += 1;
    byName.set(name, cur);
  }
  const speakers = Array.from(byName.values()).sort((a, b) => b.words - a.words);
  for (const s of speakers) {
    s.percentage = totalWords > 0 ? (s.words / totalWords) * 100 : 0;
  }
  return { speakers, totalWords, totalSegments: speakers.reduce((a, s) => a + s.segments, 0) };
}

function renderSpeakerStats(text) {
  const stats = computeSpeakerStats(text);
  const content = $('statsContent');
  content.innerHTML = '';
  if (!stats.speakers.length) {
    content.append(el('div', 'status', 'No speaker labels found. Run "AI speakers" or "🎙️ Voice speakers" first.'));
    return;
  }
  for (const s of stats.speakers) {
    const row = el('div', 'stat-row');
    row.append(el('span', 'stat-name', s.name));
    const bar = el('div', 'stat-bar');
    const fill = el('div', 'fill');
    fill.style.width = Math.max(2, Math.round(s.percentage)) + '%';
    bar.append(fill);
    row.append(bar);
    row.append(el('span', 'stat-pct', `${s.percentage.toFixed(1)}%`));
    row.append(el('span', 'stat-words', `${s.words} words`));
    content.append(row);
  }
  content.append(el('div', 'stats-meta',
    `Total: ${stats.totalWords} words · ${stats.totalSegments} turns · ${stats.speakers.length} speakers`));
}

statsBtn.addEventListener('click', () => {
  const text = transcriptEl.textContent || '';
  if (!text || text === '(empty transcript)') {
    toast('Transcribe something first.', 'err');
    return;
  }
  renderSpeakerStats(text);
  statsBox.style.display = 'block';
});

statsHideBtn.addEventListener('click', () => { statsBox.style.display = 'none'; });

const diarizeBtn = $('diarizeBtn');

diarizeBtn.addEventListener('click', async () => {
  if (!selectedFile) {
    setStatus('status', 'Record or upload an audio file first.', 'err');
    return;
  }
  diarizeBtn.disabled = true;
  diarizeBtn.textContent = 'Listening for voices…';
  const fd = new FormData();
  fd.append('audio', selectedFile);
  if (micFile) fd.append('mic', micFile);
  try {
    const r = await fetch('/api/diarize', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    if (!j.text) {
      setStatus('status', j.note || 'No speakers detected.', 'err');
      return;
    }
    transcriptEl.textContent = j.text;
    metaEl.textContent = `${selectedFile.name} · ${j.model} · ${j.speakerCount} speakers by voice`;
    outputEl.classList.add('show');
    refreshSpeakersPanel();
    setStatus('status', `Separated ${j.speakerCount} speakers by voice (${j.model}). Rename Speaker 1/2 via find & replace.`, 'ok');
    toast(`${j.speakerCount} speakers separated by voice.`, 'ok');
  } catch (e) {
    setStatus('status', 'Error: ' + e.message, 'err');
    toast('Diarization failed: ' + e.message, 'err');
  } finally {
    diarizeBtn.disabled = false;
    diarizeBtn.textContent = '🎙️ Separate speakers by voice';
  }
});

saveBtn.addEventListener('click', () => loadLibrary());

let mediaRecorder2 = null;
let secondChunks = [];
let secondLabel = '';

function startRecorder(stream, label, stream2, label2, onDone) {
  recordedChunks = [];
  secondChunks = [];
  secondLabel = label2 || '';
  const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
  mediaRecorder = new MediaRecorder(stream, { mimeType: mime });
  mediaRecorder.ondataavailable = (e) => { if (e.data.size) recordedChunks.push(e.data); };
  mediaRecorder.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(recordedChunks, { type: mime });
    const rec2 = mediaRecorder2;
    mediaRecorder2 = null;
    const blob2 = rec2 ? new Blob(secondChunks, { type: mime }) : null;
    if (onDone) {
      onDone(blob, blob2, mime, secondLabel);
      return;
    }
    setFile(new File([blob], `${label}-${Date.now()}.webm`, { type: mime }));
    if (blob2) {
      downloadBlob(blob2, `${secondLabel}-${Date.now()}.webm`);
      setStatus('status', `Meeting audio saved. Your mic saved as a separate download. Click "Transcribe audio".`, 'ok');
    } else {
      setStatus('status', 'Recording saved. Click "Transcribe audio".', 'ok');
    }
  };
  mediaRecorder.start();
  if (stream2) {
    mediaRecorder2 = new MediaRecorder(stream2, { mimeType: mime });
    mediaRecorder2.ondataavailable = (e) => { if (e.data.size) secondChunks.push(e.data); };
    mediaRecorder2.onstop = () => stream2.getTracks().forEach((t) => t.stop());
    mediaRecorder2.start();
  }
  recording = true;
  startTime = Date.now();
  recordBtn.disabled = true;
  captureTabBtn.disabled = true;
  fullRecBtn.disabled = true;
  stopBtn.disabled = false;
  stopBtn.classList.add('recording');
  timerId = setInterval(() => {
    const s = Math.round((Date.now() - startTime) / 1000);
    setStatus('status', `Recording… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
  }, 500);
}

function stopRecorder() {
  if (mediaRecorder && recording) {
    if (mediaRecorder2 && mediaRecorder2.state !== 'inactive') mediaRecorder2.stop();
    mediaRecorder.stop();
    recording = false;
    clearInterval(timerId);
    stopLevels();
    recordBtn.disabled = false;
    captureTabBtn.disabled = false;
    fullRecBtn.disabled = false;
    stopBtn.disabled = true;
    stopBtn.classList.remove('recording');
  }
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

recordBtn.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    startRecorder(stream, 'mic');
  } catch (e) {
    setStatus('status', 'Mic access denied: ' + e.message, 'err');
  }
});

function showCaptureReminder() {
  setStatus(
    'status',
    '💡 Reminder: in the picker, choose the meeting TAB (not a window) and check "Share tab audio". For Entire Screen, check "Also share system audio". Window audio is not supported.',
    ''
  );
}

captureTabBtn.addEventListener('click', async () => {
  showCaptureReminder();
  setTimeout(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('No audio selected — make sure "Share tab audio" is checked in the picker.');
      }
      stream.getVideoTracks().forEach((t) => t.stop());
      startRecorder(stream, 'meeting-tab');
    } catch (e) {
      if (e.name === 'NotAllowedError') setStatus('status', 'Capture cancelled.', '');
      else setStatus('status', 'Error: ' + e.message, 'err');
    }
  }, 500);
});

fullRecBtn.addEventListener('click', async () => {
  showCaptureReminder();
  setTimeout(async () => {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      let screen;
      try {
        screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } catch (e) {
        mic.getTracks().forEach((t) => t.stop());
        throw e;
      }
      if (!screen.getAudioTracks().length) {
        mic.getTracks().forEach((t) => t.stop());
        screen.getTracks().forEach((t) => t.stop());
        throw new Error('No tab audio selected — make sure "Share tab audio" is checked in the picker.');
      }
      screen.getVideoTracks().forEach((t) => t.stop());
      const micTracks = mic.getAudioTracks();
      const scrTracks = screen.getAudioTracks();
      const meetingStream = new MediaStream(scrTracks);
      const micStream = new MediaStream(micTracks);
      startRecorder(meetingStream, 'meeting', micStream, 'mic', (meetingBlob, micBlob, mime) => {
        selectedFile = new File([meetingBlob], `meeting-${Date.now()}.webm`, { type: mime });
        micFile = micBlob && micBlob.size > 0 ? new File([micBlob], `mic-${Date.now()}.webm`, { type: mime }) : null;
        fileName.textContent = micFile
          ? `${selectedFile.name} (+ your mic, both will be transcribed)`
          : selectedFile.name;
        transcribeBtn.disabled = false;
      });
      startLevels(micTracks, scrTracks);
      setStatus('status', 'Recording full meeting (tab audio + your mic). Both will be transcribed together.');
    } catch (e) {
      if (e.name === 'NotAllowedError') setStatus('status', 'Capture cancelled.', '');
      else setStatus('status', 'Error: ' + e.message, 'err');
    }
  }, 500);
});

async function runAutoPipeline(meetingBlob, micBlob, mime) {
  const meetingFile = new File([meetingBlob], `meeting-${Date.now()}.webm`, { type: mime });
  const mic = micBlob && micBlob.size > 0 ? new File([micBlob], `mic-${Date.now()}.webm`, { type: mime }) : null;

  // Step 1: Transcribe
  setStatus('status', '⚡ Step 1/3: Transcribing…', '');
  const sp1 = el('span', 'spinner');
  const statusEl = $('status');
  statusEl.innerHTML = '';
  statusEl.append(sp1, document.createTextNode('⚡ Step 1/3: Transcribing…'));
  let transcribeJson;
  try {
    const fd = new FormData();
    fd.append('audio', meetingFile);
    if (mic) fd.append('mic', mic);
    const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
    transcribeJson = await r.json();
    if (!r.ok) throw new Error(transcribeJson.error || `HTTP ${r.status}`);
  } catch (e) {
    setStatus('status', '⚡ Transcription failed: ' + e.message, 'err');
    toast('Auto-pipeline stopped: transcription failed.', 'err');
    return;
  }

  // Render the transcript (same as the manual transcribe success path)
  lastResult = { text: transcribeJson.text, record: transcribeJson.record };
  transcriptEl.textContent = transcribeJson.text || '(empty transcript)';
  metaEl.textContent = `${meetingFile.name} · ${transcribeJson.model} · 🕐 auto-deletes after 1 week`;
  outputEl.classList.add('show');
  refreshSpeakersPanel();
  chatBox.style.display = 'block';
  resetChat();

  // Step 2: Speaker separation
  // Prefer Deepgram voice diarization if configured, else fall back to text-based AI labeling.
  setStatus('status', '⚡ Step 2/3: Separating speakers…', '');
  statusEl.innerHTML = '';
  statusEl.append(el('span', 'spinner'), document.createTextNode('⚡ Step 2/3: Separating speakers…'));
  let speakerCount = 0;
  try {
    const useVoice = (transcribeJson.record && transcribeJson.record.id) ? true : false;
    // Deepgram is via /api/diarize
    const dr = await fetch('/api/diarize', { method: 'POST', body: (() => {
      const fd = new FormData();
      fd.append('audio', meetingFile);
      if (mic) fd.append('mic', mic);
      return fd;
    })() });
    const dj = await dr.json();
    if (dr.ok && dj.text) {
      transcriptEl.textContent = dj.text;
      metaEl.textContent = `${meetingFile.name} · ${dj.model} · ${dj.speakerCount} speakers by voice`;
      speakerCount = dj.speakerCount || 0;
      toast(`Separated ${speakerCount} speakers by voice.`, 'ok');
    } else {
      // Fallback: AI speakers (text-based)
      const lr = await fetch('/api/speakers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: transcribeJson.text }),
      });
      const lj = await lr.json();
      if (lr.ok && lj.text) {
        transcriptEl.textContent = lj.text;
        metaEl.textContent = `${meetingFile.name} · ${lj.model} · labeled`;
        toast('Speakers labeled (text-based).', 'ok');
      } else {
        toast('Speaker separation skipped.', 'info');
      }
    }
    refreshSpeakersPanel();
  } catch (e) {
    toast('Speaker step error: ' + e.message, 'err');
  }

  // Step 3: Summary
  setStatus('status', '⚡ Step 3/3: Summarizing…', '');
  statusEl.innerHTML = '';
  statusEl.append(el('span', 'spinner'), document.createTextNode('⚡ Step 3/3: Summarizing…'));
  try {
    const sr = await fetch('/api/summarize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: transcriptEl.textContent, template: 'standard' }),
    });
    const sj = await sr.json();
    if (sr.ok) {
      lastSummary = sj.summary;
      summaryText.textContent = sj.summary;
      summaryModel.textContent = `via ${sj.model} · template: standard`;
      summaryBox.style.display = 'block';
      toast('⚡ Auto-pipeline complete!', 'ok');
    } else {
      toast('Summary failed: ' + (sj.error || sr.status), 'err');
    }
  } catch (e) {
    toast('Summary error: ' + e.message, 'err');
  }
  setStatus('status', '⚡ Auto-pipeline complete. Valid only for one week.', 'ok');
}

autoBtn.addEventListener('click', async () => {
  showCaptureReminder();
  autoBtn.disabled = true;
  setTimeout(async () => {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      let screen;
      try {
        screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } catch (e) {
        mic.getTracks().forEach((t) => t.stop());
        throw e;
      }
      if (!screen.getAudioTracks().length) {
        mic.getTracks().forEach((t) => t.stop());
        screen.getTracks().forEach((t) => t.stop());
        throw new Error('No tab audio selected — make sure "Share tab audio" is checked in the picker.');
      }
      screen.getVideoTracks().forEach((t) => t.stop());
      const micTracks = mic.getAudioTracks();
      const scrTracks = screen.getAudioTracks();
      const meetingStream = new MediaStream(scrTracks);
      const micStream = new MediaStream(micTracks);
      setStatus('status', '⚡ Auto-recording started. Stop to trigger Transcribe → Speakers → Summary.');
      startRecorder(meetingStream, 'meeting', micStream, 'mic', async (meetingBlob, micBlob, mime) => {
        // Auto-pipeline: transcribe → speakers → summary
        await runAutoPipeline(meetingBlob, micBlob, mime);
      });
      startLevels(micTracks, scrTracks);
    } catch (e) {
      if (e.name === 'NotAllowedError') setStatus('status', 'Capture cancelled.', '');
      else setStatus('status', 'Error: ' + e.message, 'err');
    } finally {
      autoBtn.disabled = false;
    }
  }, 500);
});

stopBtn.addEventListener('click', stopRecorder);

/* ================= IMPORT ================= */
const importDropzone = $('importDropzone');
const importInput = $('importInput');
const importBtn = $('importBtn');
const importTitle = $('importTitle');
const importPlatform = $('importPlatform');
const importOutput = $('importOutput');
const importTranscript = $('importTranscript');
const importCopyBtn = $('importCopyBtn');
const importDownloadBtn = $('importDownloadBtn');

let importFile = null;

importDropzone.addEventListener('click', () => importInput.click());
importDropzone.addEventListener('dragover', (e) => { e.preventDefault(); importDropzone.classList.add('drag'); });
importDropzone.addEventListener('dragleave', () => importDropzone.classList.remove('drag'));
importDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  importDropzone.classList.remove('drag');
  if (e.dataTransfer.files.length) setImportFile(e.dataTransfer.files[0]);
});
importInput.addEventListener('change', () => setImportFile(importInput.files[0] || null));

function setImportFile(file) {
  importFile = file;
  importBtn.disabled = !file;
  setStatus('importStatus', file ? `Ready: ${file.name}` : '', file ? 'ok' : '');
}

importBtn.addEventListener('click', async () => {
  if (!importFile) return;
  const fd = new FormData();
  fd.append('transcript', importFile);
  fd.append('platform', importPlatform.value);
  fd.append('title', importTitle.value);
  importBtn.disabled = true;
  importOutput.classList.remove('show');
  setStatus('importStatus', 'Importing…');
  try {
    const r = await fetch('/api/import', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    importTranscript.textContent = j.text;
    importOutput.classList.add('show');
    setStatus('importStatus', 'Imported and saved to library.', 'ok');
    toast('Transcript imported.', 'ok');
  } catch (e) {
    setStatus('importStatus', 'Error: ' + e.message, 'err');
    toast('Import failed: ' + e.message, 'err');
  } finally {
    importBtn.disabled = !importFile;
  }
});

importCopyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(importTranscript.textContent);
  importCopyBtn.textContent = 'Copied!';
  toast('Transcript copied.', 'ok');
  setTimeout(() => (importCopyBtn.textContent = 'Copy'), 1200);
});
importDownloadBtn.addEventListener('click', () => downloadText(importTranscript.textContent, 'imported-transcript.txt'));

function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ================= LIBRARY ================= */
let allLibraryItems = [];
const librarySearch = $('librarySearch');
const librarySearchMeta = $('librarySearchMeta');

function renderLibraryItem(item) {
  const card = el('div', 'card');
  const top = el('div', 'top');
  const info = el('div');
  const titleEl = el('div', 'title', item.title || 'Untitled');
  titleEl.style.cursor = 'pointer';
  titleEl.title = 'Click to rename';
  titleEl.addEventListener('click', () => startRename(card, titleEl, item.id));
  info.append(titleEl);
  const sub = el('div', 'sub', `${new Date(item.createdAt).toLocaleString()} · ${item.segmentCount || 0} segments`);
  info.append(sub);
  top.append(info, el('span', 'badge ' + (item.platform || 'manual'), item.platform || 'manual'));
  const actions = el('div', 'actions');
  actions.append(btn('View', () => viewTranscript(item.id)));
  actions.append(btn('Copy', () => copyItem(item.id)));
  actions.append(btn('Download', () => downloadItem(item.id)));
  if (item.hasAudio) {
    actions.append(btn('🎵 Audio', () => downloadAudio(item.id, item.title || 'audio')));
  }
  actions.append(btn('Rename', () => startRename(card, titleEl, item.id)));
  actions.append(btn('Delete', async () => {
    await fetch('/api/library/' + item.id, { method: 'DELETE' });
    toast('Successfully Deleted.', 'ok');
    loadLibrary();
  }, 'danger'));
  card.append(top, actions);
  return card;
}

function renderLibrary(items) {
  const list = $('libraryList');
  list.innerHTML = '';
  if (!items.length) {
    const empty = el('div', 'empty');
    empty.textContent = allLibraryItems.length
      ? `No matches for "${librarySearch.value}".`
      : 'No transcripts yet. Transcribe an audio file, import one, or sync Zoom/Teams.';
    list.append(empty);
    return;
  }
  for (const item of items) {
    list.append(renderLibraryItem(item));
  }
}

function applyLibrarySearch() {
  const q = (librarySearch.value || '').trim().toLowerCase();
  if (!q) {
    librarySearchMeta.textContent = allLibraryItems.length ? `${allLibraryItems.length} total` : '';
    renderLibrary(allLibraryItems);
    return;
  }
  const filtered = allLibraryItems.filter((it) => {
    const hay = `${it.title || ''}\n${it.text || ''}`.toLowerCase();
    return hay.includes(q);
  });
  librarySearchMeta.textContent = `${filtered.length} of ${allLibraryItems.length}`;
  renderLibrary(filtered);
}

librarySearch.addEventListener('input', applyLibrarySearch);

async function loadLibrary() {
  setStatus('libStatus', '');
  try {
    const r = await fetch('/api/library');
    allLibraryItems = await r.json();
    applyLibrarySearch();
  } catch (e) {
    setStatus('libStatus', 'Error: ' + e.message, 'err');
  }
}

function btn(label, fn, kind) {
  const b = el('button', 'btn ghost small' + (kind === 'danger' ? ' danger' : ''), label);
  b.addEventListener('click', fn);
  return b;
}

async function viewTranscript(id) {
  const r = await fetch('/api/library/' + id);
  const j = await r.json();
  const card = el('div', 'card');
  const top = el('div', 'top');
  top.append(el('div', 'title', j.title || 'Untitled'));
  card.append(top);
  const pre = el('pre', '', j.text || '(empty)');
  pre.style.cssText = 'white-space:pre-wrap;background:#0b0d11;border:1px solid var(--border);border-radius:8px;padding:12px;font-size:13px;max-height:320px;overflow:auto;margin-top:10px;';
  card.append(pre);
  $('libraryList').prepend(card);
}

async function copyItem(id) {
  const r = await fetch('/api/library/' + id);
  const j = await r.json();
  await navigator.clipboard.writeText(j.text || '');
}

async function downloadItem(id) {
  const r = await fetch('/api/library/' + id);
  const j = await r.json();
  downloadText(j.text || '', (j.title || 'transcript') + '.txt');
}

async function downloadAudio(id, title) {
  try {
    const r = await fetch('/api/library/' + id + '/audio');
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      toast('Audio download failed: ' + (j.error || r.status), 'err');
      return;
    }
    const blob = await r.blob();
    const cd = r.headers.get('Content-Disposition') || '';
    const m = cd.match(/filename="?([^";]+)"?/);
    const filename = m ? m[1] : (title + '.audio');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) {
    toast('Audio download failed: ' + e.message, 'err');
  }
}

function startRename(card, titleEl, id) {
  if (titleEl.querySelector('input')) return; // already editing
  const current = titleEl.textContent;
  const input = el('input', 'text-input', '');
  input.value = current;
  input.style.cssText = 'font-size:14.5px;font-weight:700;padding:4px 8px;width:100%;min-width:0;';
  titleEl.textContent = '';
  titleEl.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    if (save) {
      const newTitle = input.value.trim();
      if (newTitle && newTitle !== current) {
        try {
          const r = await fetch('/api/library/' + id, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: newTitle }),
          });
          if (r.ok) {
            const j = await r.json();
            titleEl.textContent = j.title;
            toast('Renamed.', 'ok');
            return;
          }
          const j = await r.json().catch(() => ({}));
          toast('Rename failed: ' + (j.error || r.status), 'err');
        } catch (e) {
          toast('Rename failed: ' + e.message, 'err');
        }
      }
    }
    titleEl.textContent = current;
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

/* ================= SYNC ================= */
async function loadSyncStatus() {
  const [zoom, teams] = await Promise.all([
    fetch('/api/zoom/status').then((r) => r.json()),
    fetch('/api/teams/status').then((r) => r.json()),
  ]);
  $('zoomPill').textContent = zoom.configured ? 'configured' : 'not configured';
  $('zoomPill').className = 'pill ' + (zoom.configured ? 'on' : 'off');
  $('teamsPill').textContent = teams.configured ? 'configured' : 'not configured';
  $('teamsPill').className = 'pill ' + (teams.configured ? 'on' : 'off');

  $('setupSteps').innerHTML = `
    <div class="guide-section">
      <h3>✅ The simple way (free — no setup needed)</h3>
      <p>You don't need any API credentials. Enable transcription in the meeting, save the transcript, and import it here:</p>
      <ol>
        <li><strong>Zoom:</strong> in the meeting open <em>Live Transcript</em> → <em>View full transcript</em> → save as <code>.vtt</code>.<br>
            (Host can also download it from zoom.us → Recordings → the meeting.)</li>
        <li><strong>Teams:</strong> in the meeting open <em>More actions</em> → <em>View meeting transcript</em> → save as <code>.vtt</code>.<br>
            (The organizer can also download it from the meeting chat afterward.)</li>
        <li>Open the <strong>Import</strong> tab → drop the file → done. No setup, no keys.</li>
      </ol>
    </div>
    <div class="guide-section">
      <h3>⚙️ Automatic sync (API — optional, needs credentials)</h3>

      <details>
        <summary><strong>Zoom API</strong> — requires a <u>paid</u> Zoom plan with cloud recording</summary>
        <ol>
          <li>Create an app at <a href="https://marketplace.zoom.us/develop/create" target="_blank" rel="noopener">marketplace.zoom.us</a> → choose <strong>Server-to-Server OAuth</strong>.</li>
          <li>Add scopes: <code>recording:read</code>, <code>recording:read:admin</code>, <code>user:read</code>.</li>
          <li>Copy Account ID, Client ID, Client Secret into <code>.env</code>:<br>
              <code>ZOOM_ACCOUNT_ID=...</code><br>
              <code>ZOOM_CLIENT_ID=...</code><br>
              <code>ZOOM_CLIENT_SECRET=...</code></li>
          <li>(Optional) Webhook: in the app → Feature → Event Subscriptions, add <code>http://&lt;your-host&gt;/api/webhooks/zoom</code> with event <code>recording.completed</code>. Put the secret in <code>ZOOM_WEBHOOK_SECRET</code>.</li>
          <li>Hosts must enable <em>Cloud recording</em> + <em>Record transcript</em> (paid plan required).</li>
        </ol>
      </details>

      <details>
        <summary><strong>Microsoft Teams API</strong> — requires an M365 tenant + admin consent</summary>
        <ol>
          <li>Register an app at <a href="https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps" target="_blank" rel="noopener">portal.azure.com</a> → <strong>New registration</strong> (single tenant). Save the Tenant ID and Client ID.</li>
          <li>Create a client secret → put it in <code>TEAMS_CLIENT_SECRET</code>.</li>
          <li>API permissions → add <code>OnlineMeetingTranscript.Read.All</code> and <code>OnlineMeeting.Read.All</code> (Application type) → <strong>Grant admin consent</strong>.</li>
          <li>Set the organizer: <code>TEAMS_USER_ID=user@domain.com</code>.</li>
          <li>Fill <code>.env</code>:<br>
              <code>TEAMS_TENANT_ID=...</code><br>
              <code>TEAMS_CLIENT_ID=...</code><br>
              <code>TEAMS_CLIENT_SECRET=...</code><br>
              <code>TEAMS_USER_ID=...</code></li>
          <li>Meeting organizers must enable <em>Transcription</em> in each meeting.</li>
        </ol>
      </details>
    </div>
  `;
}

$('zoomSyncBtn').addEventListener('click', async () => {
  $('zoomSyncBtn').disabled = true;
  setStatus('zoomStatus', 'Syncing…');
  try {
    const r = await fetch('/api/zoom/sync?days=7');
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    setStatus('zoomStatus', `Imported ${j.imported.length} new, skipped ${j.skipped.length} existing (${j.totalMeetings} recordings checked).`, 'ok');
    toast(`Zoom: imported ${j.imported.length} transcript(s).`, 'ok');
  } catch (e) {
    setStatus('zoomStatus', 'Error: ' + e.message, 'err');
    toast('Zoom sync failed: ' + e.message, 'err');
  } finally {
    $('zoomSyncBtn').disabled = false;
  }
});

$('teamsSyncBtn').addEventListener('click', async () => {
  $('teamsSyncBtn').disabled = true;
  setStatus('teamsStatus', 'Syncing…');
  try {
    const r = await fetch('/api/teams/sync');
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    setStatus('teamsStatus', `Imported ${j.imported.length} new, skipped ${j.skipped.length} (${j.totalMeetings} meetings checked).`, 'ok');
    toast(`Teams: imported ${j.imported.length} transcript(s).`, 'ok');
  } catch (e) {
    setStatus('teamsStatus', 'Error: ' + e.message, 'err');
    toast('Teams sync failed: ' + e.message, 'err');
  } finally {
    $('teamsSyncBtn').disabled = false;
  }
});


