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
  const icons = { ok: 'âœ…', err: 'âš ï¸', info: 'â„¹ï¸' };
  const box = el('div', 'toast ' + type);
  box.append(el('span', 't-ic', icons[type] || 'â„¹ï¸'), el('span', '', msg));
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
    $('modelTag').textContent = `${j.model} Â· summary ${j.orKeySet ? 'on' : 'off'} Â· diarize ${j.dgKeySet ? 'on' : 'off'}`;
    const pills = [
      ['Groq', j.keySet],
      ['OpenRouter', j.orKeySet],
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
  spinner(micFile ? 'Transcribing meeting + your voiceâ€¦ (may take ~1 min)' : 'Transcribingâ€¦ (can take a minute for long audio)');
  try {
    const r = await fetch('/api/transcribe', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    lastResult = { text: j.text, record: j.record };
    transcriptEl.textContent = j.text || '(empty transcript)';
    metaEl.textContent = `${selectedFile.name}${micFile ? ' + your mic' : ''} Â· ${j.model}`;
    outputEl.classList.add('show');
    setStatus('status', 'Done. Saved to library.', 'ok');
    toast('Transcript saved to library.', 'ok');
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
    const levels = 'â–â–‚â–ƒâ–„â–…â–†â–‡â–ˆ';
    const n = Math.min(7, Math.max(0, Math.round(v * 8) - 1));
    return levels[n];
  };
  levelsEl.style.display = 'block';
  levelTimer = setInterval(() => {
    const m = peakOf(micMeter);
    const s = peakOf(scrMeter);
    const silent = s < 0.01 && m > 0.02;
    levelsEl.classList.toggle('warn', silent);
    levelsEl.textContent = `ðŸŽ™ï¸ Mic: ${m.toFixed(2)} ${bar(m)}   ðŸ“¢ Meeting/tab: ${s.toFixed(2)} ${bar(s)}`;
    if (silent) levelsEl.textContent += '   âš  Meeting audio is silent â€” you likely shared a window, not the tab.';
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
  setStatus('status', 'Labeling speakers with AIâ€¦');
  try {
    const r = await fetch('/api/speakers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    transcriptEl.textContent = j.text;
    metaEl.textContent = `${metaEl.textContent.split(' Â· ')[0]} Â· ${j.model} Â· labeled`;
    setStatus('status', 'Speakers labeled as Speaker 1 / Speaker 2 â€” use find & replace to set real names.', 'ok');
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
let lastSummary = '';

summaryBtn.addEventListener('click', async () => {
  const text = transcriptEl.textContent;
  if (!text || text === '(empty transcript)') {
    setStatus('status', 'Transcribe something first.', 'err');
    return;
  }
  summaryBtn.disabled = true;
  summaryBtn.textContent = 'Summarizingâ€¦';
  try {
    const r = await fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    lastSummary = j.summary;
    summaryText.textContent = j.summary;
    summaryModel.textContent = `via ${j.model}`;
    summaryBox.style.display = 'block';
    setStatus('status', 'Summary generated.', 'ok');
    toast('Summary generated.', 'ok');
  } catch (e) {
    setStatus('status', 'Summary error: ' + e.message, 'err');
    toast('Summary failed: ' + e.message, 'err');
  } finally {
    summaryBtn.disabled = false;
    summaryBtn.textContent = 'âœ¨ Generate summary';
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

const diarizeBtn = $('diarizeBtn');

diarizeBtn.addEventListener('click', async () => {
  if (!selectedFile) {
    setStatus('status', 'Record or upload an audio file first.', 'err');
    return;
  }
  diarizeBtn.disabled = true;
  diarizeBtn.textContent = 'Listening for voicesâ€¦';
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
    metaEl.textContent = `${selectedFile.name} Â· ${j.model} Â· ${j.speakerCount} speakers by voice`;
    outputEl.classList.add('show');
    setStatus('status', `Separated ${j.speakerCount} speakers by voice (${j.model}). Rename Speaker 1/2 via find & replace.`, 'ok');
    toast(`${j.speakerCount} speakers separated by voice.`, 'ok');
  } catch (e) {
    setStatus('status', 'Error: ' + e.message, 'err');
    toast('Diarization failed: ' + e.message, 'err');
  } finally {
    diarizeBtn.disabled = false;
    diarizeBtn.textContent = 'ðŸŽ™ï¸ Separate speakers by voice';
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
    setStatus('status', `Recordingâ€¦ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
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

captureTabBtn.addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('No audio selected â€” make sure "Share tab audio" is checked in the picker.');
    }
    stream.getVideoTracks().forEach((t) => t.stop());
    startRecorder(stream, 'meeting-tab');
  } catch (e) {
    if (e.name === 'NotAllowedError') setStatus('status', 'Capture cancelled.', '');
    else setStatus('status', 'Error: ' + e.message, 'err');
  }
});

fullRecBtn.addEventListener('click', async () => {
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
      throw new Error('No tab audio selected â€” make sure "Share tab audio" is checked in the picker.');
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
  setStatus('importStatus', 'Importingâ€¦');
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
async function loadLibrary() {
  const list = $('libraryList');
  list.innerHTML = '';
  setStatus('libStatus', '');
  try {
    const r = await fetch('/api/library');
    const items = await r.json();
    if (!items.length) {
      list.append(el('div', 'empty', 'No transcripts yet. Transcribe an audio file, import one, or sync Zoom/Teams.'));
      return;
    }
    for (const item of items) {
      const card = el('div', 'card');
      const top = el('div', 'top');
      const info = el('div');
      info.append(el('div', 'title', item.title || 'Untitled'));
      const sub = el('div', 'sub', `${new Date(item.createdAt).toLocaleString()} Â· ${item.segmentCount || 0} segments`);
      info.append(sub);
      top.append(info, el('span', 'badge ' + (item.platform || 'manual'), item.platform || 'manual'));
      const actions = el('div', 'actions');
      actions.append(btn('View', () => viewTranscript(item.id)));
      actions.append(btn('Copy', () => copyItem(item.id)));
      actions.append(btn('Download', () => downloadItem(item.id)));
      actions.append(btn('Delete', async () => {
        await fetch('/api/library/' + item.id, { method: 'DELETE' });
        loadLibrary();
      }, 'danger'));
      card.append(top, actions);
      list.append(card);
    }
  } catch (e) {
    setStatus('libStatus', 'Error: ' + e.message, 'err');
  }
}

function btn(label, fn, kind) {
  const b = el('button', 'ghost small' + (kind === 'danger' ? ' danger' : ''), label);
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

/* ================= SYNC ================= */
const ZOOM_STEPS = `1. Create an app at https://marketplace.zoom.us/develop/create
   Choose "Server-to-Server OAuth".
2. Add scopes: recording:read, recording:read:admin, user:read.
3. Copy Account ID, Client ID, Client Secret into .env:
   ZOOM_ACCOUNT_ID=...
   ZOOM_CLIENT_ID=...
   ZOOM_CLIENT_SECRET=...
4. (Optional webhook) In the Zoom app â†’ Feature â†’ Event Subscriptions,
   add endpoint http://<your-host>/api/webhooks/zoom with events:
   recording.completed. Copy the secret into ZOOM_WEBHOOK_SECRET.
5. Hosts must enable Cloud recording + "Record transcript" in the Zoom
   meeting settings (paid plan required for cloud recording).`;

const TEAMS_STEPS = `1. Register an app at https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps
   â†’ New registration (single tenant). Save the Tenant ID and Client ID.
2. Create a client secret â†’ save it into .env (TEAMS_CLIENT_SECRET).
3. API permissions â†’ Add: "OnlineMeetingTranscript.Read.All"
   and "OnlineMeeting.Read.All" (Application type) â†’ Grant admin consent.
4. Set the user whose meetings to read:
   TEAMS_USER_ID = the organizer's object ID or UPN (e.g. me@domain.com).
5. Fill .env:
   TEAMS_TENANT_ID=...
   TEAMS_CLIENT_ID=...
   TEAMS_CLIENT_SECRET=...
   TEAMS_USER_ID=...
6. Meeting organizers must enable "Transcription" in each meeting for
   transcripts to exist (it's per-meeting).`;

async function loadSyncStatus() {
  const [zoom, teams] = await Promise.all([
    fetch('/api/zoom/status').then((r) => r.json()),
    fetch('/api/teams/status').then((r) => r.json()),
  ]);
  $('zoomPill').textContent = zoom.configured ? 'configured' : 'not configured';
  $('zoomPill').className = 'pill ' + (zoom.configured ? 'on' : 'off');
  $('teamsPill').textContent = teams.configured ? 'configured' : 'not configured';
  $('teamsPill').className = 'pill ' + (teams.configured ? 'on' : 'off');
  const pre = $('setupSteps');
  pre.textContent = `ZOOM\n${ZOOM_STEPS}\n\nMICROSOFT TEAMS\n${TEAMS_STEPS}`;
}

$('zoomSyncBtn').addEventListener('click', async () => {
  $('zoomSyncBtn').disabled = true;
  setStatus('zoomStatus', 'Syncingâ€¦');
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
  setStatus('teamsStatus', 'Syncingâ€¦');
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
