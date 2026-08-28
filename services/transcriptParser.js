const mammoth = require('mammoth');

function formatTime(seconds) {
  if (typeof seconds !== 'number' || !isFinite(seconds)) return '';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

function parseVttToSeconds(t) {
  const m = t.trim().replace(',', '.').match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return NaN;
  const h = m[1] ? parseInt(m[1], 10) : 0;
  return h * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
}

function parseVtt(content) {
  const segments = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  // skip header until WEBVTT marker
  const start = lines.findIndex((l) => l.trim().toUpperCase().startsWith('WEBVTT'));
  i = start === -1 ? 0 : start + 1;
  while (i < lines.length) {
    const line = lines[i].trim();
    const timeMatch = line.match(/(\S+)\s*-->\s*(\S+)/);
    if (timeMatch) {
      const startSec = parseVttToSeconds(timeMatch[1]);
      const endSec = parseVttToSeconds(timeMatch[2]);
      i++;
      const textLines = [];
      while (i < lines.length && lines[i].trim() !== '') {
        textLines.push(lines[i].trim());
        i++;
      }
      let text = textLines.join(' ').replace(/<[^>]+>/g, '').trim();
      const speakerMatch = text.match(/^([A-Za-z0-9 .\-']+):\s*/);
      const speaker = speakerMatch ? speakerMatch[1].trim() : null;
      if (speakerMatch) text = text.slice(speakerMatch[0].length).trim();
      if (text) segments.push({ start: startSec, end: endSec, speaker, text });
    } else {
      i++;
    }
  }
  return segments;
}

function parseSrt(content) {
  const segments = [];
  const blocks = content.replace(/\r\n/g, '\n').trim().split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;
    const m = timeLine.match(/(\d+:\d+:\d+[.,]\d+)\s*-->\s*(\d+:\d+:\d+[.,]\d+)/);
    if (!m) continue;
    const startSec = parseVttToSeconds(m[1]);
    const endSec = parseVttToSeconds(m[2]);
    const text = lines
      .filter((l) => l !== timeLine && !/^\d+$/.test(l.trim()))
      .join(' ')
      .trim();
    const speakerMatch = text.match(/^([A-Za-z0-9 .\-']+):\s*/);
    const speaker = speakerMatch ? speakerMatch[1].trim() : null;
    const clean = speakerMatch ? text.slice(speakerMatch[0].length).trim() : text;
    if (clean) segments.push({ start: startSec, end: endSec, speaker, text: clean });
  }
  return segments;
}

async function parseDocx(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return result.value
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

function segmentsToText(segments, withTimestamps = false) {
  return segments
    .map((s) => {
      const stamp = withTimestamps && isFinite(s.start) ? `[${formatTime(s.start)}] ` : '';
      const speaker = s.speaker ? `${s.speaker}: ` : '';
      return `${stamp}${speaker}${s.text}`;
    })
    .join('\n');
}

async function parseTranscriptFile(filename, buffer) {
  const ext = (filename || '').split('.').pop().toLowerCase();
  const content = buffer.toString('utf8');

  if (ext === 'vtt') return { segments: parseVtt(content), format: 'vtt' };
  if (ext === 'srt') return { segments: parseSrt(content), format: 'srt' };
  if (ext === 'txt' || ext === 'text') {
    const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
    return {
      segments: lines.map((text) => ({ start: null, end: null, speaker: null, text })),
      format: 'txt',
    };
  }
  if (ext === 'docx') {
    const lines = await parseDocx(buffer);
    return {
      segments: lines.map((text) => ({ start: null, end: null, speaker: null, text })),
      format: 'docx',
    };
  }
  throw new Error(`Unsupported transcript file type: .${ext} (supported: .vtt, .srt, .txt, .docx)`);
}

module.exports = { parseTranscriptFile, segmentsToText, formatTime };
