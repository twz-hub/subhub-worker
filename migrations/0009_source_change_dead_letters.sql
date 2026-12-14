CREATE INDEX idx_source_change_dead_letter ON source_change_outbox(id DESC)
  WHERE delivered_at IS NULL AND failure IN (
    'INVALID_NOTICE',
    'DEAD_LETTER_INBOX_UNAVAILABLE',
    'DEAD_LETTER_ACK_UNAVAILABLE'
  );
CREATE INDEX idx_source_change_active ON source_change_outbox(id)
  WHERE delivered_at IS NULL AND (failure IS NULL OR failure NOT IN (
    'INVALID_NOTICE',
    'DEAD_LETTER_INBOX_UNAVAILABLE',
    'DEAD_LETTER_ACK_UNAVAILABLE'
  ));
DROP INDEX IF EXISTS idx_source_change_pending;
