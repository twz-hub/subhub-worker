CREATE TABLE source_change_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  counts TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  delivered_at INTEGER,
  failure TEXT
);
CREATE INDEX idx_source_change_pending ON source_change_outbox(id) WHERE delivered_at IS NULL;
CREATE INDEX idx_source_change_source ON source_change_outbox(source_id, id);
