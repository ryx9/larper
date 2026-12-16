export const MOBILE_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS notes_cache (
  local_id TEXT PRIMARY KEY,
  server_id INTEGER UNIQUE,
  file_path TEXT NOT NULL,
  title TEXT NOT NULL,
  note_type TEXT NOT NULL DEFAULT 'page',
  tags_json TEXT NOT NULL DEFAULT '[]',
  excerpt TEXT NOT NULL DEFAULT '',
  raw_content TEXT NOT NULL DEFAULT '',
  backlinks_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  sync_status TEXT NOT NULL DEFAULT 'synced',
  is_deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_notes_cache_updated ON notes_cache(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_cache_opened ON notes_cache(last_opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_cache_path ON notes_cache(file_path);

CREATE TABLE IF NOT EXISTS tasks_cache (
  local_id TEXT PRIMARY KEY,
  server_id INTEGER UNIQUE,
  note_local_id TEXT,
  note_id INTEGER,
  file_path TEXT,
  note_title TEXT,
  title TEXT NOT NULL,
  raw_text TEXT NOT NULL,
  is_done INTEGER NOT NULL DEFAULT 0,
  is_overdue INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  due_label TEXT,
  priority TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  recurrence TEXT,
  start_date TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'synced',
  is_deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_tasks_cache_done ON tasks_cache(is_done, is_deleted);
CREATE INDEX IF NOT EXISTS idx_tasks_cache_due ON tasks_cache(due_date);

CREATE TABLE IF NOT EXISTS recent_activity (
  activity_id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_local_id TEXT NOT NULL,
  title TEXT NOT NULL,
  action TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recent_activity_time ON recent_activity(occurred_at DESC);

CREATE TABLE IF NOT EXISTS outbox_operations (
  operation_id TEXT PRIMARY KEY,
  operation_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_local_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  base_revision INTEGER,
  next_retry_at TEXT,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_created ON outbox_operations(created_at ASC);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  conflict_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  operation_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_local_id TEXT NOT NULL,
  entity_server_id INTEGER NOT NULL,
  expected_revision INTEGER,
  current_revision INTEGER,
  local_snapshot_json TEXT NOT NULL,
  server_state_json TEXT NOT NULL,
  error TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;
