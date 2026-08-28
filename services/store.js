const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'library.json');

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
    `INSERT INTO transcripts (id, source, title, platform, format, segments, meeting_id, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [id, entry.source || null, entry.title || 'Untitled', entry.platform || null,
     entry.format || null, JSON.stringify(entry.segments || []),
     entry.meetingId || null, entry.occurredAt || null]
  );
  return rowToRecord(res.rows[0]);
}

async function pgList() {
  const res = await getPool().query(
    `SELECT id, source, title, platform, format, meeting_id, occurred_at, created_at,
            jsonb_array_length(segments) AS seg_count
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
    `INSERT INTO transcripts (id, source, title, platform, format, segments, meeting_id, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (source) DO UPDATE SET
       title = EXCLUDED.title,
       platform = EXCLUDED.platform,
       format = EXCLUDED.format,
       segments = EXCLUDED.segments,
       meeting_id = EXCLUDED.meeting_id,
       occurred_at = EXCLUDED.occurred_at
     RETURNING *`,
    [crypto.randomBytes(8).toString('hex'), source, entry.title || 'Untitled', entry.platform || null,
     entry.format || null, JSON.stringify(entry.segments || []),
     entry.meetingId || null, entry.occurredAt || null]
  );
  return rowToRecord(res.rows[0]);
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

function fileAdd(entry) {
  const items = readAll();
  const id = crypto.randomBytes(8).toString('hex');
  const record = { id, createdAt: new Date().toISOString(), ...entry };
  items.unshift(record);
  writeAll(items);
  return record;
}

function fileList() {
  return readAll().map(({ segments, ...meta }) => ({
    ...meta,
    segmentCount: segments ? segments.length : 0,
  }));
}

function fileGet(id) {
  return readAll().find((i) => i.id === id) || null;
}

function fileRemove(id) {
  const items = readAll().filter((i) => i.id !== id);
  writeAll(items);
}

function fileUpsertBySource(source, entry) {
  const items = readAll();
  const existing = items.find((i) => i.source && i.source === source);
  if (existing) {
    Object.assign(existing, entry, { id: existing.id });
    writeAll(items);
    return existing;
  }
  return fileAdd({ source, ...entry });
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
};
