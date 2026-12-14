ALTER TABLE source_change_outbox ADD COLUMN redrive_policy INTEGER CHECK (redrive_policy IN (0, 1, 2, 3));
