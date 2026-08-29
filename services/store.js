const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'library.json');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');

const MIME_EXT = {
  'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.mp4', 'audio/m4a': '.m4a',
  'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac',
};

const DB_URL = process.env.DATABASE_URL || '';
let pool = null;

function getPool() {
  if (!pool) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: DB_URL,
      ssl: DB_URL.includes('sslmode') || DB_URL.includes('render') || DB_URL.includes('neon')
        ? { rejectUnauthorized: false }
        : false,
    });
  }
  return pool;
}

async function init() {
  if (!DB_URL) return;
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS transcripts (
      id TEXT PRIMARY KEY,
      source TEXT UNIQUE,
      title TEXT NOT NULL DEFAULT 'Untitled',
      platform TEXT,
      format TEXT,
      segments JSONB NOT NULL DEFAULT '[]'::jsonb,
      meeting_id TEXT,
      occurred_at TEXT,
      audio BYTEA,
      audio_mime TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

function rowToRecord(r) {
  return {
    id: r.id,
    source: r.source ?? null,
    title: r.title,
    platform: r.platform ?? null,
    format: r.format ?? null,
    meetingId: r.meeting_id ?? null,
    occurredAt: r.occurred_at ?? null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    segments: r.segments || [],
  };
}

/* ================= PostgreSQL backend (used when DATABASE_URL is set) ================= */

async function pgAdd(entry) {
  const id = crypto.randomBytes(8).toString('hex');
  const res = await getPool().query(
    `INSERT INTO transcripts (id, source, title, platform, format, segments, meeting_id, occurred_at, audio, audio_mime)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [id, entry.source || null, entry.title || 'Untitled', entry.platform || null,
     entry.format || null, JSON.stringify(entry.segments || []),
     entry.meetingId || null, entry.occurredAt || null,
     entry.audio || null, entry.audioMime || null]
  );
  return rowToRecord(res.rows[0]);
}

async function pgList() {
  const res = await getPool().query(
    `SELECT id, source, title, platform, format, meeting_id, occurred_at, created_at,
            segments, jsonb_array_length(segments) AS seg_count,
            (audio IS NOT NULL) AS has_audio
     FROM transcripts ORDER BY created_at DESC`
  );
  return res.rows.map((r) => ({
    id: r.id,
    source: r.source ?? null,
    title: r.title,
    platform: r.platform ?? null,
    format: r.format ?? null,
    meetingId: r.meeting_id ?? null,
    occurredAt: r.occurred_at ?? null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    text: segmentsToFlatText(r.segments),
    hasAudio: !!r.has_audio,
    segmentCount: Number(r.seg_count) || 0,
  }));
}

async function pgGet(id) {
  const res = await getPool().query('SELECT * FROM transcripts WHERE id = $1', [id]);
  return res.rows.length ? rowToRecord(res.rows[0]) : null;
}

async function pgRemove(id) {
  await getPool().query('DELETE FROM transcripts WHERE id = $1', [id]);
}

async function pgUpsertBySource(source, entry) {
  const res = await getPool().query(
    `INSERT INTO transcripts (id, source, title, platform, format, segments, meeting_id, occurred_at, audio, audio_mime)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (source) DO UPDATE SET
       title = EXCLUDED.title,
       platform = EXCLUDED.platform,
       format = EXCLUDED.format,
       segments = EXCLUDED.segments,
       meeting_id = EXCLUDED.meeting_id,
       occurred_at = EXCLUDED.occurred_at,
       audio = EXCLUDED.audio,
       audio_mime = EXCLUDED.audio_mime
     RETURNING *`,
    [crypto.randomBytes(8).toString('hex'), source, entry.title || 'Untitled', entry.platform || null,
     entry.format || null, JSON.stringify(entry.segments || []),
     entry.meetingId || null, entry.occurredAt || null,
     entry.audio || null, entry.audioMime || null]
  );
  return rowToRecord(res.rows[0]);
}

async function pgGetAudio(id) {
  const res = await getPool().query('SELECT audio, audio_mime FROM transcripts WHERE id = $1', [id]);
  if (!res.rows.length || !res.rows[0].audio) return null;
  return { buffer: res.rows[0].audio, mime: res.rows[0].audio_mime || 'application/octet-stream' };
}

/* ================= JSON file backend (local dev, no DATABASE_URL) ================= */

function ensureFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, '[]', 'utf8');
}

function readAll() {
  ensureFile();
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeAll(items) {
  ensureFile();
  fs.writeFileSync(FILE, JSON.stringify(items, null, 2), 'utf8');
}

function ensureAudioDir() {
  if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true });
}

function extFromMime(mime) {
  if (!mime) return '.bin';
  return MIME_EXT[mime.toLowerCase()] || '.bin';
}

function saveAudioFile(id, buffer, mime) {
  if (!buffer) return null;
  ensureAudioDir();
  const ext = extFromMime(mime);
  const filename = `${id}${ext}`;
  fs.writeFileSync(path.join(AUDIO_DIR, filename), buffer);
  return { audioPath: filename, audioMime: mime || 'application/octet-stream' };
}

function deleteAudioFile(audioPath) {
  if (!audioPath) return;
  const full = path.isAbsolute(audioPath) ? audioPath : path.join(AUDIO_DIR, audioPath);
  try { if (fs.existsSync(full)) fs.unlinkSync(full); } catch {}
}

function fileAdd(entry) {
  const items = readAll();
  const id = crypto.randomBytes(8).toString('hex');
  const e = { ...entry };
  if (e.audio && Buffer.isBuffer(e.audio)) {
    const saved = saveAudioFile(id, e.audio, e.audioMime);
    if (saved) { e.audioPath = saved.audioPath; e.audioMime = saved.audioMime; }
    delete e.audio;
  }
  const record = { id, createdAt: new Date().toISOString(), ...e };
  items.unshift(record);
  writeAll(items);
  return record;
}

function segmentsToFlatText(segments) {
  if (!Array.isArray(segments)) return '';
  return segments.map((s) => {
    const t = (s && s.text) || '';
    if (s && s.speaker) return `${s.speaker}: ${t}`;
    return t;
  }).join('\n');
}

function fileList() {
  return readAll().map(({ segments, audio, ...meta }) => ({
    ...meta,
    text: segmentsToFlatText(segments),
    hasAudio: !!meta.audioPath,
    segmentCount: segments ? segments.length : 0,
  }));
}

function fileGet(id) {
  return readAll().find((i) => i.id === id) || null;
}

function fileRemove(id) {
  const items = readAll();
  const item = items.find((i) => i.id === id);
  if (item) deleteAudioFile(item.audioPath);
  writeAll(items.filter((i) => i.id !== id));
}

function fileGetAudio(id) {
  const item = readAll().find((i) => i.id === id);
  if (!item || !item.audioPath) return null;
  const full = path.join(AUDIO_DIR, item.audioPath);
  if (!fs.existsSync(full)) return null;
  return { buffer: fs.readFileSync(full), mime: item.audioMime || 'application/octet-stream' };
}

function fileUpsertBySource(source, entry) {
  const items = readAll();
  const existing = items.find((i) => i.source && i.source === source);
  if (existing) {
    if (entry.audio && Buffer.isBuffer(entry.audio)) {
      if (existing.audioPath) deleteAudioFile(existing.audioPath);
      const saved = saveAudioFile(existing.id, entry.audio, entry.audioMime);
      if (saved) { existing.audioPath = saved.audioPath; existing.audioMime = saved.audioMime; }
      delete entry.audio;
    }
    Object.assign(existing, entry, { id: existing.id });
    writeAll(items);
    return existing;
  }
  return fileAdd({ source, ...entry });
}

/* ================= Update (rename) ================= */
const UPDATE_FIELDS = ['title', 'segments'];

async function pgUpdate(id, fields) {
  const allowed = Object.keys(fields).filter((k) => UPDATE_FIELDS.includes(k));
  if (!allowed.length) return null;
  const sets = allowed.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const res = await getPool().query(
    `UPDATE transcripts SET ${sets} WHERE id = $1 RETURNING *`,
    [id, ...allowed.map((k) => fields[k])]
  );
  return res.rows.length ? rowToRecord(res.rows[0]) : null;
}

function fileUpdate(id, fields) {
  const items = readAll();
  const item = items.find((i) => i.id === id);
  if (!item) return null;
  const allowed = Object.keys(fields).filter((k) => UPDATE_FIELDS.includes(k));
  allowed.forEach((k) => { item[k] = fields[k]; });
  writeAll(items);
  return item;
}

/* ================= Auto-cleanup ================= */
async function pgDeleteOlderThan(timestamp) {
  const res = await getPool().query(
    'DELETE FROM transcripts WHERE created_at < $1',
    [new Date(timestamp)]
  );
  return res.rowCount || 0;
}

function fileDeleteOlderThan(timestamp) {
  const before = readAll().length;
  const kept = readAll().filter((i) => {
    const t = i.createdAt ? new Date(i.createdAt).getTime() : 0;
    return t >= timestamp;
  });
  if (kept.length !== before) writeAll(kept);
  return before - kept.length;
}

/* ================= unified API ================= */

const useDb = () => Boolean(DB_URL);

module.exports = {
  init,
  add: (...a) => (useDb() ? pgAdd(...a) : fileAdd(...a)),
  list: (...a) => (useDb() ? pgList(...a) : fileList(...a)),
  get: (...a) => (useDb() ? pgGet(...a) : fileGet(...a)),
  remove: (...a) => (useDb() ? pgRemove(...a) : fileRemove(...a)),
  upsertBySource: (...a) => (useDb() ? pgUpsertBySource(...a) : fileUpsertBySource(...a)),
  update: (...a) => (useDb() ? pgUpdate(...a) : fileUpdate(...a)),
  deleteOlderThan: (...a) => (useDb() ? pgDeleteOlderThan(...a) : fileDeleteOlderThan(...a)),
  getAudio: (...a) => (useDb() ? pgGetAudio(...a) : fileGetAudio(...a)),
};
