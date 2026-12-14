import { normalizeChangeCounts, SOURCE_SYNC_LIMIT, type SourceChangeCounts, type SyncObservationsState } from './sync-observations';
import { parseJSON, PublicError } from './util';

const PAGE_SIZE = 20;
const RETRY_BASE_MS = 30_000;
const MAX_RETRY_MS = 3600_000;
export const SOURCE_DELIVERY_MAX_ATTEMPTS = 8;
export const SOURCE_AUTO_REDRIVE_MAX_ATTEMPTS = 3;
const IDLE_POLL_MS = 15 * 60_000;
const DEAD_CODES = ['INVALID_NOTICE', 'DEAD_LETTER_INBOX_UNAVAILABLE', 'DEAD_LETTER_ACK_UNAVAILABLE'];
const DEAD_FAILURES_SQL = `('${DEAD_CODES.join("','")}')`;
const DEAD_SQL = `delivered_at IS NULL AND failure IN ${DEAD_FAILURES_SQL}`;
const PENDING_SQL = `delivered_at IS NULL AND (failure IS NULL OR failure NOT IN ${DEAD_FAILURES_SQL})`;
const AUTO_REDRIVE_FAILURES_SQL = "('DEAD_LETTER_INBOX_UNAVAILABLE','DEAD_LETTER_ACK_UNAVAILABLE')";

interface OutboxRow {
  id: number;
  source_id: string;
  created_at: number;
  counts: string;
  attempts: number;
  next_at: number;
  delivered_at: number | null;
  failure: string | null;
  redrive_attempts: number;
  redrive_next_at: number;
  quarantined_at: number | null;
}

export function enqueueSourceChange(database: D1Database, sourceId: string, counts: SourceChangeCounts, at = Date.now()) {
  if (!/^[\w-]{1,128}$/.test(sourceId) || !normalizeChangeCounts(counts)) throw new PublicError('来源变更通知数据无效');
  return database.prepare('INSERT INTO source_change_outbox(source_id,created_at,counts) VALUES(?,?,?)')
    .bind(sourceId, at, JSON.stringify(counts));
}

async function autoRedriveDueDeadLetters(database: D1Database, nowMs: number): Promise<boolean> {
  const rows = (await database.prepare(`SELECT id,failure,redrive_next_at FROM source_change_outbox
    WHERE failure IN ${AUTO_REDRIVE_FAILURES_SQL} AND redrive_next_at>0 AND redrive_next_at<=?
      AND quarantined_at IS NULL ORDER BY redrive_next_at,id LIMIT ?`)
    .bind(nowMs, PAGE_SIZE + 1).all<OutboxRow>()).results;
  const statements: D1PreparedStatement[] = [];
  for (const row of rows.slice(0, PAGE_SIZE)) {
    if (row.failure === 'DEAD_LETTER_ACK_UNAVAILABLE') {
      statements.push(database.prepare(`UPDATE source_change_outbox SET attempts=0,next_at=0,failure=NULL,
        redrive_attempts=redrive_attempts+1,redrive_next_at=0,quarantined_at=NULL
        WHERE id=? AND failure='DEAD_LETTER_ACK_UNAVAILABLE' AND redrive_next_at=?
          AND quarantined_at IS NULL`).bind(row.id, row.redrive_next_at));
    } else {
      statements.push(
        database.prepare(`INSERT INTO source_change_outbox(source_id,created_at,counts,redrive_attempts)
          SELECT source_id,created_at,counts,redrive_attempts+1 FROM source_change_outbox
          WHERE id=? AND failure='DEAD_LETTER_INBOX_UNAVAILABLE' AND redrive_next_at=?
            AND quarantined_at IS NULL RETURNING id`).bind(row.id, row.redrive_next_at),
        database.prepare(`DELETE FROM source_change_outbox WHERE id=? AND failure='DEAD_LETTER_INBOX_UNAVAILABLE'
          AND redrive_next_at=? AND quarantined_at IS NULL AND changes()=1`).bind(row.id, row.redrive_next_at),
      );
    }
  }
  if (statements.length) await database.batch(statements);
  return rows.length > PAGE_SIZE;
}

async function nextDeliveryWakeAt(database: D1Database, nowMs: number, fallbackAt: number): Promise<number> {
  const redrive = await database.prepare(`SELECT MIN(redrive_next_at) AS next_at FROM source_change_outbox
    WHERE failure IN ${AUTO_REDRIVE_FAILURES_SQL} AND redrive_next_at>0 AND quarantined_at IS NULL`)
    .first<{ next_at: number | null }>();
  if (!redrive?.next_at) return fallbackAt;
  return Math.min(fallbackAt, redrive.next_at > nowMs ? redrive.next_at : nowMs + 1000);
}

export async function deliverSourceChanges(database: D1Database, state: SyncObservationsState,
  persist: (next: SyncObservationsState) => Promise<void>, nowMs = Date.now()): Promise<number> {
  const moreRedrivesDue = await autoRedriveDueDeadLetters(database, nowMs);
  const rows = (await database.prepare(`SELECT id,source_id,created_at,counts,attempts,next_at,failure,
    redrive_attempts,redrive_next_at,quarantined_at FROM source_change_outbox
    WHERE ${PENDING_SQL} ORDER BY id LIMIT ?`).bind(PAGE_SIZE + 1).all<OutboxRow>()).results;
  if (!rows.length) return nextDeliveryWakeAt(database, nowMs,
    moreRedrivesDue ? nowMs + 1000 : nowMs + IDLE_POLL_MS);
  const batch: OutboxRow[] = [];
  for (const row of rows) {
    if (row.next_at > nowMs || batch.length === PAGE_SIZE) break;
    batch.push(row);
  }
  if (!batch.length) return nextDeliveryWakeAt(database, nowMs, moreRedrivesDue ? nowMs + 1000 : rows[0].next_at);
  const invalid = batch.filter(row => {
    const counts = normalizeChangeCounts(parseJSON(row.counts, null));
    return !counts || !/^[\w-]{1,128}$/.test(row.source_id) || !Number.isSafeInteger(row.created_at) ||
      row.created_at < 0 || row.created_at > 8_640_000_000_000_000;
  });
  if (invalid.length) {
    await database.batch(invalid.map(row => database.prepare(`UPDATE source_change_outbox
      SET attempts=attempts+1,next_at=0,failure='INVALID_NOTICE',redrive_next_at=0,quarantined_at=?
      WHERE id=? AND delivered_at IS NULL`).bind(nowMs, row.id)));
  }
  const deliverable = batch.filter(row => !invalid.includes(row));
  if (!deliverable.length) return nextDeliveryWakeAt(database, nowMs,
    moreRedrivesDue ? nowMs + 1000 : rows.length > batch.length ? Math.max(nowMs + 1000, rows[batch.length].next_at) : nowMs + IDLE_POLL_MS);
  const lastId = deliverable.at(-1)!.id;
  let failure = 'INBOX_UNAVAILABLE';
  try {
    if (lastId > state.lastDeliveryId) {
      const changes = state.changes.slice();
      for (const row of deliverable) {
        if (row.id <= state.lastDeliveryId) continue;
        const counts = normalizeChangeCounts(parseJSON(row.counts, null));
        if (!counts) throw new Error('INVALID_NOTICE');
        changes.push({ deliveryId: row.id, sourceId: row.source_id, type: 'source_content_changed', at: row.created_at, counts });
      }
      await persist({ ...state, changes: changes.slice(-SOURCE_SYNC_LIMIT), lastDeliveryId: lastId });
    }
    failure = 'ACK_UNAVAILABLE';
    await database.batch([
      database.prepare(`UPDATE source_change_outbox SET attempts=attempts+1,delivered_at=?,next_at=0,failure=NULL
        WHERE ${PENDING_SQL} AND id<=?`).bind(nowMs, lastId),
      database.prepare(`DELETE FROM source_change_outbox WHERE delivered_at IS NOT NULL AND id <
        (SELECT id FROM source_change_outbox WHERE delivered_at IS NOT NULL ORDER BY id DESC LIMIT 1 OFFSET ?)`)
        .bind(SOURCE_SYNC_LIMIT - 1),
    ]);
  } catch {
    const failures = deliverable.map(row => {
      const attempts = row.attempts + 1;
      const deadLetter = attempts >= SOURCE_DELIVERY_MAX_ATTEMPTS;
      const nextAt = deadLetter ? 0 : nowMs + Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** Math.min(7, row.attempts));
      const reason = row.id <= state.lastDeliveryId ? 'ACK_UNAVAILABLE' : failure;
      const failureCode = deadLetter ? `DEAD_LETTER_${reason}` : reason;
      const autoRedriveScheduled = deadLetter && row.redrive_attempts < SOURCE_AUTO_REDRIVE_MAX_ATTEMPTS;
      const redriveNextAt = autoRedriveScheduled
        ? nowMs + Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** Math.min(7, row.redrive_attempts)) : 0;
      const quarantinedAt = deadLetter && !autoRedriveScheduled ? nowMs : null;
      return { row, attempts, nextAt, failureCode, redriveNextAt, quarantinedAt };
    });
    await database.batch(failures.map(({ row, attempts, nextAt, failureCode, redriveNextAt, quarantinedAt }) => database.prepare(`UPDATE source_change_outbox
      SET attempts=?,next_at=?,failure=?,redrive_next_at=?,quarantined_at=? WHERE id=? AND ${PENDING_SQL}`)
      .bind(attempts, nextAt, failureCode, redriveNextAt, quarantinedAt, row.id)));
    const pending = failures.find(entry => entry.nextAt > nowMs);
    if (pending) return nextDeliveryWakeAt(database, nowMs, moreRedrivesDue ? nowMs + 1000 : pending.nextAt);
  }
  return nextDeliveryWakeAt(database, nowMs,
    moreRedrivesDue ? nowMs + 1000 : rows.length > batch.length ? Math.max(nowMs + 1000, rows[batch.length].next_at) : nowMs + IDLE_POLL_MS);
}

export async function sourceDeadLetterQueue(database: D1Database, params: URLSearchParams) {
  const allowed = new Set(['sourceId', 'limit', 'before']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('死信队列查询无效'); });
  const sourceId = params.get('sourceId');
  const before = params.get('before');
  const limit = params.get('limit') ?? '50';
  if (before !== null && (!/^[1-9]\d{0,15}$/.test(before) || !Number.isSafeInteger(Number(before))) ||
      sourceId !== null && !/^[\w-]{1,128}$/.test(sourceId) || !/^(?:[1-9]|[1-9]\d|100)$/.test(limit)) {
    throw new PublicError('死信队列查询无效');
  }
  const values = [...(sourceId ? [sourceId] : []), ...(before ? [Number(before)] : []), Number(limit) + 1];
  const rows = (await database.prepare(`SELECT id,source_id,created_at,attempts,failure,redrive_attempts,
    redrive_next_at,quarantined_at FROM source_change_outbox
    WHERE ${DEAD_SQL}${sourceId ? ' AND source_id=?' : ''}${before ? ' AND id<?' : ''}
    ORDER BY id DESC LIMIT ?`).bind(...values).all<OutboxRow>()).results;
  const page = rows.slice(0, Number(limit));
  return { channel: 'coordinator_inbox', maxAttempts: SOURCE_DELIVERY_MAX_ATTEMPTS,
    nextBefore: rows.length > page.length ? page.at(-1)!.id : null,
    deadLetters: page.map(row => ({ deliveryId: row.id, sourceId: /^[\w-]{1,128}$/.test(row.source_id) ? row.source_id : null,
      createdAt: Number.isSafeInteger(row.created_at) ? row.created_at : null, attempts: row.attempts,
      failure: row.failure, replayable: row.failure !== 'INVALID_NOTICE',
      automaticRedriveAttempts: row.redrive_attempts, nextAutomaticRedriveAt: row.redrive_next_at || null,
      quarantinedAt: row.quarantined_at })) };
}

export function confirmedDeadLetterId(input: Record<string, unknown>, query: string): number {
  if (query || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'deliveryId') || !Object.hasOwn(input, 'confirmed') ||
      input.confirmed !== true || !Number.isSafeInteger(input.deliveryId) || Number(input.deliveryId) < 1) {
    throw new PublicError('死信操作必须提供投递编号并显式确认');
  }
  return Number(input.deliveryId);
}

export async function replaySourceDeadLetter(database: D1Database, id: number) {
  const retryInbox = `id=? AND delivered_at IS NULL AND failure='DEAD_LETTER_INBOX_UNAVAILABLE'`;
  const [receipt, inbox] = await database.batch<{ id: number }>([
    database.prepare(`UPDATE source_change_outbox SET attempts=0,next_at=0,failure=NULL,redrive_attempts=0,
      redrive_next_at=0,quarantined_at=NULL
      WHERE id=? AND delivered_at IS NULL AND failure='DEAD_LETTER_ACK_UNAVAILABLE' RETURNING id`).bind(id),
    database.prepare(`INSERT INTO source_change_outbox(source_id,created_at,counts)
      SELECT source_id,created_at,counts FROM source_change_outbox WHERE ${retryInbox} RETURNING id`).bind(id),
    database.prepare(`DELETE FROM source_change_outbox WHERE ${retryInbox} AND changes()=1`).bind(id),
  ]);
  const deliveryId = receipt.results[0]?.id ?? inbox.results[0]?.id;
  if (!deliveryId) throw new PublicError('该死信不存在或不可重投');
  return { originalDeliveryId: id, deliveryId, status: 'requeued' as const };
}

export async function discardSourceDeadLetter(database: D1Database, id: number) {
  const result = await database.prepare(`DELETE FROM source_change_outbox WHERE id=? AND ${DEAD_SQL} RETURNING id`)
    .bind(id).first<{ id: number }>();
  if (!result) throw new PublicError('该死信不存在或已处理');
  return { deliveryId: result.id, status: 'discarded' as const };
}

export async function sourceDeliveryStatus(database: D1Database, params: URLSearchParams) {
  const sourceId = params.get('sourceId');
  if (params.size && (params.size !== 1 || !sourceId || !/^[\w-]{1,128}$/.test(sourceId))) throw new PublicError('投递状态筛选无效');
  const projection = 'SELECT id,source_id,created_at,attempts,next_at,delivered_at,failure,redrive_attempts,redrive_next_at,quarantined_at FROM source_change_outbox';
  const query = sourceId ? database.prepare(`${projection} WHERE source_id=? ORDER BY id DESC LIMIT 100`).bind(sourceId)
    : database.prepare(`${projection} ORDER BY id DESC LIMIT 100`);
  const rows = (await query.all<OutboxRow>()).results;
  return { channel: 'coordinator_inbox', deliveries: rows.map(row => ({ deliveryId: row.id, sourceId: row.source_id,
    createdAt: row.created_at, attempts: row.attempts, deliveredAt: row.delivered_at,
    nextAttemptAt: row.next_at || row.redrive_next_at || null,
    status: row.delivered_at !== null ? 'delivered' : row.failure === 'INVALID_NOTICE' || row.quarantined_at !== null ? 'failed'
        : DEAD_CODES.includes(row.failure ?? '') ? row.redrive_next_at ? 'retrying' : 'failed'
          : row.attempts ? 'retrying' : 'pending',
    failure: ['INBOX_UNAVAILABLE', 'ACK_UNAVAILABLE', ...DEAD_CODES].includes(row.failure ?? '') ? row.failure : null,
    automaticRedriveAttempts: row.redrive_attempts, nextAutomaticRedriveAt: row.redrive_next_at || null,
    quarantinedAt: row.quarantined_at,
  })) };
}
