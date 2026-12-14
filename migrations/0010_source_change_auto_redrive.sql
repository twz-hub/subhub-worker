ALTER TABLE source_change_outbox ADD COLUMN redrive_attempts INTEGER NOT NULL DEFAULT 0 CHECK (redrive_attempts >= 0);
ALTER TABLE source_change_outbox ADD COLUMN redrive_next_at INTEGER NOT NULL DEFAULT 0 CHECK (redrive_next_at >= 0);
ALTER TABLE source_change_outbox ADD COLUMN quarantined_at INTEGER;

UPDATE source_change_outbox SET redrive_next_at=CAST(strftime('%s','now') AS INTEGER) * 1000 + 30000
  WHERE delivered_at IS NULL AND failure IN ('DEAD_LETTER_INBOX_UNAVAILABLE', 'DEAD_LETTER_ACK_UNAVAILABLE');
UPDATE source_change_outbox SET quarantined_at=CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE delivered_at IS NULL AND failure='INVALID_NOTICE';

CREATE INDEX idx_source_change_redrive_due ON source_change_outbox(redrive_next_at, id)
  WHERE failure IN ('DEAD_LETTER_INBOX_UNAVAILABLE', 'DEAD_LETTER_ACK_UNAVAILABLE')
    AND redrive_next_at > 0 AND quarantined_at IS NULL;
