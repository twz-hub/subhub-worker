-- Cover the predicate and order, so late health batches do not scan completed
-- items again. Replace the old index to avoid duplicate index-write costs.
CREATE INDEX IF NOT EXISTS idx_health_pending_ordered ON health_items(job_id,done,node_id);
DROP INDEX IF EXISTS idx_health_pending;
