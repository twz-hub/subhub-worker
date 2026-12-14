import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('Free health batches use the covering probe-order index without a duplicate write index', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  const migration = readFileSync(new URL('../migrations/0002_free_indexes.sql', import.meta.url), 'utf8');
  db.exec(migration);
  db.exec(migration); // Deployment retries must keep this migration idempotent.
  db.exec(readFileSync(new URL('../migrations/0008_health_probe_order.sql', import.meta.url), 'utf8'));
  const indexes = db.prepare("PRAGMA index_list('health_items')").all().map(row => row.name);
  assert.ok(indexes.includes('idx_health_probe_order'));
  assert.ok(!indexes.includes('idx_health_pending_ordered'));
  assert.ok(!indexes.includes('idx_health_pending'));
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT node_id FROM health_items
    WHERE job_id=? AND done=0 ORDER BY probe_order,node_id LIMIT ?`).all('synthetic-job', 3);
  const detail = plan.map(row => row.detail).join('\n');
  assert.match(detail, /COVERING INDEX idx_health_probe_order \(job_id=\? AND done=\?\)/);
  assert.doesNotMatch(detail, /TEMP B-TREE/);
});
