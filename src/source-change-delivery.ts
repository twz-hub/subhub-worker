import { normalizeChangeCounts, SOURCE_SYNC_LIMIT, type SourceChangeCounts, type SyncObservationsState } from './sync-observations';
import { parseJSON, PublicError } from './util';

const PAGE_SIZE = 20;
const RETRY_BASE_MS = 30_000;
const MAX_RETRY_MS = 3600_000;
const IDLE_POLL_MS = 15 * 60_000;

interface OutboxRow {
  id: number;
  source_id: string;
  created_at: number;
  counts: string;
  attempts: number;
  next_at: number;
  delivered_at: number | null;
  failure: string | null;
}

export function enqueueSourceChange(database: D1Database, sourceId: string, counts: SourceChangeCounts, at = Date.now()) {
  if (!/^[\w-]{1,128}$/.test(sourceId) || !normalizeChangeCounts(counts)) throw new PublicError('来源变更通知数据无效');
  return database.prepare('INSERT INTO source_change_outbox(source_id,created_at,counts) VALUES(?,?,?)')
    .bind(sourceId, at, JSON.stringify(counts));
}

export async function deliverSourceChanges(database: D1Database, state: SyncObservationsState,
  persist: (next: SyncObservationsState) => Promise<void>, nowMs = Date.now()): Promise<number> {
  const rows = (await database.prepare(`SELECT id,source_id,created_at,counts,attempts,next_at FROM source_change_outbox
    WHERE delivered_at IS NULL AND (failure IS NULL OR failure != 'INVALID_NOTICE') ORDER BY id LIMIT ?`).bind(PAGE_SIZE + 1).all<OutboxRow>()).results;
  if (!rows.length) return nowMs + IDLE_POLL_MS;
  const batch: OutboxRow[] = [];
  for (const row of rows) {
    if (row.next_at > nowMs || batch.length === PAGE_SIZE) break;
    batch.push(row);
  }
  if (!batch.length) return rows[0].next_at;
  const invalid = batch.filter(row => {
    const counts = normalizeChangeCounts(parseJSON(row.counts, null));
    return !counts || !/^[\w-]{1,128}$/.test(row.source_id) || !Number.isSafeInteger(row.created_at);
  });
  if (invalid.length) {
    await database.batch(invalid.map(row => database.prepare(`UPDATE source_change_outbox
      SET attempts=attempts+1,next_at=0,failure='INVALID_NOTICE' WHERE id=? AND delivered_at IS NULL`).bind(row.id)));
  }
  const deliverable = batch.filter(row => !invalid.includes(row));
  if (!deliverable.length) return rows.length > batch.length ? Math.max(nowMs + 1000, rows[batch.length].next_at) : nowMs + IDLE_POLL_MS;
  const first = deliverable[0], last = deliverable[deliverable.length - 1];
  let failure = 'INBOX_UNAVAILABLE';
  try {
    if (last.id > state.lastDeliveryId) {
      const changes = state.changes.slice();
      for (const row of deliverable) {
        if (row.id <= state.lastDeliveryId) continue;
        const counts = normalizeChangeCounts(parseJSON(row.counts, null));
        if (!counts) throw new Error('INVALID_NOTICE');
        changes.push({ deliveryId: row.id, sourceId: row.source_id, type: 'source_content_changed', at: row.created_at, counts });
      }
      await persist({ ...state, changes: changes.slice(-SOURCE_SYNC_LIMIT), lastDeliveryId: last.id });
    }
    failure = 'ACK_UNAVAILABLE';
    await database.batch([
      database.prepare(`UPDATE source_change_outbox SET attempts=attempts+1,delivered_at=?,next_at=0,failure=NULL
        WHERE delivered_at IS NULL AND (failure IS NULL OR failure != 'INVALID_NOTICE') AND id<=?`).bind(nowMs, last.id),
      database.prepare(`DELETE FROM source_change_outbox WHERE delivered_at IS NOT NULL AND id <
        (SELECT id FROM source_change_outbox WHERE delivered_at IS NOT NULL ORDER BY id DESC LIMIT 1 OFFSET ?)`)
        .bind(SOURCE_SYNC_LIMIT - 1),
    ]);
  } catch {
    const nextAt = nowMs + Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** Math.min(7, first.attempts));
    await database.prepare(`UPDATE source_change_outbox SET attempts=attempts+1,next_at=?,failure=?
      WHERE delivered_at IS NULL AND (failure IS NULL OR failure != 'INVALID_NOTICE') AND id<=?`).bind(nextAt, failure, last.id).run();
    return nextAt;
  }
  return rows.length > batch.length ? Math.max(nowMs + 1000, rows[batch.length].next_at) : nowMs + IDLE_POLL_MS;
}

export async function sourceDeliveryStatus(database: D1Database, params: URLSearchParams) {
  const sourceId = params.get('sourceId');
  if (params.size && (params.size !== 1 || !sourceId || !/^[\w-]{1,128}$/.test(sourceId))) throw new PublicError('投递状态筛选无效');
  const projection = 'SELECT id,source_id,created_at,attempts,next_at,delivered_at,failure FROM source_change_outbox';
  const query = sourceId ? database.prepare(`${projection} WHERE source_id=? ORDER BY id DESC LIMIT 100`).bind(sourceId)
    : database.prepare(`${projection} ORDER BY id DESC LIMIT 100`);
  const rows = (await query.all<OutboxRow>()).results;
  return { channel: 'coordinator_inbox', deliveries: rows.map(row => ({ deliveryId: row.id, sourceId: row.source_id,
    createdAt: row.created_at, attempts: row.attempts, deliveredAt: row.delivered_at, nextAttemptAt: row.next_at || null,
    status: row.delivered_at !== null ? 'delivered' : row.failure === 'INVALID_NOTICE' ? 'failed' : row.attempts ? 'retrying' : 'pending',
    failure: ['INBOX_UNAVAILABLE', 'ACK_UNAVAILABLE', 'INVALID_NOTICE'].includes(row.failure ?? '') ? row.failure : null,
  })) };
}
