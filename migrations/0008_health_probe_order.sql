ALTER TABLE health_items ADD COLUMN probe_order INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_health_probe_order ON health_items(job_id, done, probe_order, node_id);
DROP INDEX IF EXISTS idx_health_pending_ordered;
