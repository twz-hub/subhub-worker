PRAGMA defer_foreign_keys = ON;

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  detail TEXT NOT NULL,
  type TEXT NOT NULL,
  server TEXT NOT NULL,
  port INTEGER NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  country TEXT NOT NULL DEFAULT 'OTHER',
  status TEXT NOT NULL DEFAULT 'unknown',
  latency_ms INTEGER,
  fail_reason TEXT,
  last_check TEXT,
  history TEXT NOT NULL DEFAULT '[]',
  fail_streak INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  node_group TEXT NOT NULL DEFAULT '',
  clash_delay_ms INTEGER,
  clash_delay_at TEXT,
  source TEXT NOT NULL DEFAULT 'text',
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodes_source ON nodes(source);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  node_ids TEXT NOT NULL DEFAULT '[]',
  created TEXT NOT NULL,
  last_sync TEXT,
  last_attempt TEXT,
  traffic TEXT NOT NULL DEFAULT '{}',
  traffic_updated TEXT
);
CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  remark TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  last_hit TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_sha TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
  created TEXT NOT NULL,
  not_before REAL NOT NULL DEFAULT 0,
  session_version TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS login_attempts (
  username TEXT PRIMARY KEY COLLATE NOCASE,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS backups (
  name TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_chunks (
  name TEXT NOT NULL REFERENCES backups(name) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(name, part)
);
CREATE TABLE IF NOT EXISTS health_jobs (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state IN ('running','done','cancelled')),
  reason TEXT NOT NULL,
  created TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  total INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  alive INTEGER NOT NULL DEFAULT 0,
  dead INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  newly_disabled INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_health_job ON health_jobs(state) WHERE state='running';
CREATE TABLE IF NOT EXISTS health_items (
  job_id TEXT NOT NULL REFERENCES health_jobs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(job_id,node_id)
);
CREATE INDEX IF NOT EXISTS idx_health_pending ON health_items(job_id,done);
CREATE TABLE IF NOT EXISTS leases (
  name TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires INTEGER NOT NULL
);
