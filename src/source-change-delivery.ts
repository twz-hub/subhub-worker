import { DAY_MS } from './free-policy';
import type { RedriveResultBatch } from './redrive-history';
import { normalizeChangeCounts, normalizeSyncObservations, recordRedriveSample, redriveAllowance, redriveEffect, SOURCE_REDRIVE_CIRCUIT_MS,
  SOURCE_REDRIVE_FAILURE_LIMIT, SOURCE_REDRIVE_GLOBAL_LIMIT, SOURCE_REDRIVE_HISTORY_MS, SOURCE_REDRIVE_MAX_GLOBAL_LIMIT,
  SOURCE_REDRIVE_MAX_SOURCE_LIMIT, SOURCE_REDRIVE_MIN_SAMPLES, SOURCE_REDRIVE_SOURCE_LIMIT, SOURCE_REDRIVE_WINDOW,
  SOURCE_SYNC_LIMIT, type SourceChangeCounts, type SourceRedriveBudget, type SyncObservationsState } from './sync-observations';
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
const MANUAL_REDRIVE = 'MANUAL_REDRIVE_';
const ADAPTIVE_GLOBAL = 1;
const ADAPTIVE_SOURCE = 2;
const REDRIVE_SQL = `failure IN ${AUTO_REDRIVE_FAILURES_SQL} AND delivered_at IS NULL AND redrive_next_at>0
  AND quarantined_at IS NULL AND redrive_attempts<${SOURCE_AUTO_REDRIVE_MAX_ATTEMPTS}`;
type PersistInbox = (next: SyncObservationsState, batch?: RedriveResultBatch) => Promise<void>;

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
  redrive_policy: number | null;
  redrive_next_at: number;
  quarantined_at: number | null;
}

export function enqueueSourceChange(database: D1Database, sourceId: string, counts: SourceChangeCounts, at = Date.now()) {
  if (!/^[\w-]{1,128}$/.test(sourceId) || !normalizeChangeCounts(counts)) throw new PublicError('来源变更通知数据无效');
  return database.prepare('INSERT INTO source_change_outbox(source_id,created_at,counts) VALUES(?,?,?)')
    .bind(sourceId, at, JSON.stringify(counts));
}

function nextUtcDay(nowMs: number) {
  return (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;
}

function redriveEntry(budget: SourceRedriveBudget, sourceId: string) {
  return budget.sources[sourceId] ??= { used: 0, failures: 0, blockedUntil: 0, lastAttemptAt: null, outcomes: [], lastOutcomeAt: null };
}

function redriveBlockedUntil(budget: SourceRedriveBudget, sourceId: string, nowMs: number) {
  const entry = budget.sources[sourceId];
  const exhausted = budget.globalUsed >= redriveAllowance(budget, 'global').limit ||
    entry && entry.used >= redriveAllowance(entry, 'source').limit;
  const blockedUntil = Math.max(exhausted ? nextUtcDay(nowMs) : 0, entry?.blockedUntil ?? 0);
  return blockedUntil > nowMs ? blockedUntil : null;
}

function reserveRedrive(budget: SourceRedriveBudget, sourceId: string, nowMs: number) {
  const retryAt = redriveBlockedUntil(budget, sourceId, nowMs);
  if (retryAt !== null) return retryAt;
  const entry = redriveEntry(budget, sourceId);
  if (entry.blockedUntil) entry.blockedUntil = nowMs + SOURCE_REDRIVE_CIRCUIT_MS;
  budget.globalUsed++;
  entry.used++;
  entry.lastAttemptAt = nowMs;
  return null;
}

function isRedriven(row: OutboxRow) {
  return row.redrive_attempts > 0 || row.failure?.startsWith(MANUAL_REDRIVE);
}

function reservationPolicy(budget: SourceRedriveBudget, sourceId: string) {
  const global = redriveAllowance(budget, 'global').tier !== 'collecting';
  const source = redriveAllowance(budget.sources[sourceId], 'source').tier !== 'collecting';
  return (global ? ADAPTIVE_GLOBAL : 0) | (source ? ADAPTIVE_SOURCE : 0);
}

function readReservationPolicy(policy: number | null) {
  if (typeof policy !== 'number' || !Number.isInteger(policy) || policy < 0 || policy > (ADAPTIVE_GLOBAL | ADAPTIVE_SOURCE)) return null;
  return { globalAdaptive: !!(policy & ADAPTIVE_GLOBAL), sourceAdaptive: !!(policy & ADAPTIVE_SOURCE) };
}

async function recordRedriveOutcome(state: SyncObservationsState, rows: OutboxRow[],
  outcome: 'delivered' | 'delivery_failed' | 'requeue_failed' | 'quarantined', persist: PersistInbox, nowMs: number) {
  if (!rows.length) return;
  const budget = state.redriveBudget;
  const success = outcome === 'delivered';
  const results: RedriveResultBatch['results'] = [];
  let changed = false;
  for (const row of rows) {
    if (outcome === 'delivery_failed' && row.attempts + 1 < SOURCE_DELIVERY_MAX_ATTEMPTS) continue;
    const policy = readReservationPolicy(row.redrive_policy);
    results.push({ sourceId: row.source_id, ...policy });
    recordRedriveSample(budget, success, nowMs, policy?.globalAdaptive);
    recordRedriveSample(redriveEntry(budget, row.source_id), success, nowMs, policy?.sourceAdaptive);
    changed = true;
  }
  for (const sourceId of new Set(rows.map(row => row.source_id))) {
    const entry = redriveEntry(budget, sourceId);
    const failures = success ? 0 : Math.min(SOURCE_REDRIVE_FAILURE_LIMIT, entry.failures + 1);
    const blockedUntil = failures >= SOURCE_REDRIVE_FAILURE_LIMIT ? nowMs + SOURCE_REDRIVE_CIRCUIT_MS : 0;
    if (entry.failures !== failures || entry.blockedUntil !== blockedUntil) changed = true;
    entry.failures = failures;
    entry.blockedUntil = blockedUntil;
  }
  if (changed) await persist(state, results.length ? { at: nowMs, success, results } : undefined);
}

function redriveEligibility(budget: SourceRedriveBudget, nowMs: number) {
  const excluded: string[] = [];
  let wakeAt = nextUtcDay(nowMs);
  for (const sourceId of Object.keys(budget.sources)) {
    const retryAt = redriveBlockedUntil(budget, sourceId, nowMs);
    if (retryAt === null) continue;
    excluded.push(sourceId);
    wakeAt = Math.min(wakeAt, retryAt);
  }
  const sql = excluded.length ? ` AND source_id NOT IN (${excluded.map(() => '?').join(',')})` : '';
  return { sql, excluded, wakeAt };
}

export function sourceRedriveBudgetView(input: unknown, nowMs = Date.now(), requestedSource?: string) {
  const budget = normalizeSyncObservations(input, nowMs).redriveBudget;
  const { limit, ...evidence } = redriveAllowance(budget, 'global');
  const matching = Object.entries(budget.sources).filter(([id]) => requestedSource === undefined || id === requestedSource);
  const sources = matching.sort(([left], [right]) => left.localeCompare(right)).map(([sourceId, entry]) => {
    const allowance = redriveAllowance(entry, 'source');
    return { sourceId, used: entry.used, ...allowance, effect: redriveEffect(entry), remaining: Math.max(0, allowance.limit - entry.used),
      failures: entry.failures, lastAttemptAt: entry.lastAttemptAt,
      circuit: entry.blockedUntil > nowMs ? 'open' : entry.blockedUntil ? 'half_open' : 'closed',
      blockedUntil: entry.blockedUntil > nowMs ? entry.blockedUntil : null,
      nextAllowedAt: redriveBlockedUntil(budget, sourceId, nowMs) };
  });
  return { day: budget.day, resetsAt: nextUtcDay(nowMs), globalUsed: budget.globalUsed, globalLimit: limit,
    adaptation: { ...evidence, effect: redriveEffect(budget), windowSize: SOURCE_REDRIVE_WINDOW, minimumSamples: SOURCE_REDRIVE_MIN_SAMPLES,
      idleExpiryMs: SOURCE_REDRIVE_HISTORY_MS, baseline: SOURCE_REDRIVE_GLOBAL_LIMIT, ceiling: SOURCE_REDRIVE_MAX_GLOBAL_LIMIT },
    sourceLimit: SOURCE_REDRIVE_SOURCE_LIMIT, sourceCeiling: SOURCE_REDRIVE_MAX_SOURCE_LIMIT,
    failureLimit: SOURCE_REDRIVE_FAILURE_LIMIT, cooldownMs: SOURCE_REDRIVE_CIRCUIT_MS,
    remaining: Math.max(0, limit - budget.globalUsed), sources };
}

async function requeueReserved(database: D1Database, state: SyncObservationsState, persist: PersistInbox,
  reservations: OutboxRow[], automatic: boolean, nowMs: number) {
  const attempts = automatic ? 'redrive_attempts+1' : '0';
  const pending = automatic ? 'NULL' : `'${MANUAL_REDRIVE}PENDING'`;
  const match = `id=? AND source_id=? AND failure=? AND redrive_next_at=? AND delivered_at IS NULL${automatic ? ' AND quarantined_at IS NULL' : ''}`;
  const statements: D1PreparedStatement[] = [];
  const tagged = reservations.map(row => ({ ...row, redrive_policy: reservationPolicy(state.redriveBudget, row.source_id) }));
  for (const row of tagged) {
    const bindings = [row.id, row.source_id, row.failure, row.redrive_next_at];
    if (row.failure === 'DEAD_LETTER_ACK_UNAVAILABLE') {
      statements.push(database.prepare(`UPDATE source_change_outbox SET attempts=0,next_at=0,failure=${pending},
        redrive_attempts=${attempts},redrive_next_at=0,quarantined_at=NULL,redrive_policy=? WHERE ${match} RETURNING id`)
        .bind(row.redrive_policy, ...bindings));
    } else {
      statements.push(
        database.prepare(`INSERT INTO source_change_outbox(source_id,created_at,counts,redrive_attempts,failure,redrive_policy)
          SELECT source_id,created_at,counts,${attempts},${pending},? FROM source_change_outbox WHERE ${match} RETURNING id`)
          .bind(row.redrive_policy, ...bindings),
        database.prepare(`DELETE FROM source_change_outbox WHERE ${match} AND changes()=1`).bind(...bindings),
      );
    }
  }
  await persist(state);
  try {
    return await database.batch<{ id: number }>(statements);
  } catch (error) {
    await recordRedriveOutcome(state, tagged, 'requeue_failed', persist, nowMs);
    throw error;
  }
}

async function autoRedriveDueDeadLetters(database: D1Database, state: SyncObservationsState, persist: PersistInbox, nowMs: number) {
  const budget = state.redriveBudget;
  if (budget.globalUsed >= redriveAllowance(budget, 'global').limit) return;
  const { sql, excluded } = redriveEligibility(budget, nowMs);
  const rows = (await database.prepare(`SELECT id,source_id,failure,redrive_next_at FROM source_change_outbox
    WHERE ${REDRIVE_SQL} AND redrive_next_at<=?${sql} ORDER BY redrive_next_at,id LIMIT ?`)
    .bind(nowMs, ...excluded, PAGE_SIZE).all<OutboxRow>()).results;
  const reservations = rows.filter(row => reserveRedrive(budget, row.source_id, nowMs) === null);
  if (reservations.length) await requeueReserved(database, state, persist, reservations, true, nowMs);
}

async function nextDeliveryWakeAt(database: D1Database, budget: SourceRedriveBudget, nowMs: number, fallbackAt: number) {
  if (budget.globalUsed >= redriveAllowance(budget, 'global').limit) return Math.min(fallbackAt, nextUtcDay(nowMs));
  const { sql, excluded, wakeAt } = redriveEligibility(budget, nowMs);
  const redrive = await database.prepare(`SELECT MIN(redrive_next_at) AS next_at FROM source_change_outbox WHERE ${REDRIVE_SQL}${sql}`)
    .bind(...excluded).first<{ next_at: number | null }>();
  const dueAt = redrive?.next_at ?? Infinity;
  return Math.min(fallbackAt, wakeAt, dueAt > nowMs ? dueAt : nowMs + 1000);
}

export async function deliverSourceChanges(database: D1Database, input: SyncObservationsState,
  persist: PersistInbox, nowMs = Date.now()): Promise<number> {
  let state = normalizeSyncObservations(input, nowMs);
  await autoRedriveDueDeadLetters(database, state, persist, nowMs);
  const wake = (fallbackAt: number) => nextDeliveryWakeAt(database, state.redriveBudget, nowMs, fallbackAt);
  const rows = (await database.prepare(`SELECT id,source_id,created_at,counts,attempts,next_at,failure,
    redrive_attempts,redrive_policy,redrive_next_at,quarantined_at FROM source_change_outbox
    WHERE ${PENDING_SQL} ORDER BY id LIMIT ?`).bind(PAGE_SIZE + 1).all<OutboxRow>()).results;
  if (!rows.length) return wake(nowMs + IDLE_POLL_MS);
  const batch: OutboxRow[] = [];
  for (const row of rows) {
    if (row.next_at > nowMs || batch.length === PAGE_SIZE) break;
    batch.push(row);
  }
  if (!batch.length) return wake(rows[0].next_at);
  const invalid = batch.filter(row => {
    const counts = normalizeChangeCounts(parseJSON(row.counts, null));
    return !counts || !/^[\w-]{1,128}$/.test(row.source_id) || !Number.isSafeInteger(row.created_at) ||
      row.created_at < 0 || row.created_at > 8_640_000_000_000_000;
  });
  if (invalid.length) {
    await database.batch(invalid.map(row => database.prepare(`UPDATE source_change_outbox
      SET attempts=attempts+1,next_at=0,failure='INVALID_NOTICE',redrive_next_at=0,quarantined_at=?
      WHERE id=? AND delivered_at IS NULL`).bind(nowMs, row.id)));
    await recordRedriveOutcome(state, invalid.filter(isRedriven), 'quarantined', persist, nowMs);
  }
  const deliverable = batch.filter(row => !invalid.includes(row));
  const nextPending = rows.length > batch.length ? Math.max(nowMs + 1000, rows[batch.length].next_at) : nowMs + IDLE_POLL_MS;
  if (!deliverable.length) return wake(nextPending);
  const redriven = deliverable.filter(isRedriven);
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
      const next = { ...state, changes: changes.slice(-SOURCE_SYNC_LIMIT), lastDeliveryId: lastId };
      await persist(next);
      state = next;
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
      const failureCode = deadLetter ? `DEAD_LETTER_${reason}` : row.failure?.startsWith(MANUAL_REDRIVE) ? MANUAL_REDRIVE + reason : reason;
      const autoRedriveScheduled = deadLetter && row.redrive_attempts < SOURCE_AUTO_REDRIVE_MAX_ATTEMPTS;
      const redriveNextAt = autoRedriveScheduled
        ? nowMs + Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** Math.min(7, row.redrive_attempts)) : 0;
      const quarantinedAt = deadLetter && !autoRedriveScheduled ? nowMs : null;
      return { row, attempts, nextAt, failureCode, redriveNextAt, quarantinedAt };
    });
    await database.batch(failures.map(({ row, attempts, nextAt, failureCode, redriveNextAt, quarantinedAt }) => database.prepare(`UPDATE source_change_outbox
      SET attempts=?,next_at=?,failure=?,redrive_next_at=?,quarantined_at=? WHERE id=? AND ${PENDING_SQL}`)
      .bind(attempts, nextAt, failureCode, redriveNextAt, quarantinedAt, row.id)));
    await recordRedriveOutcome(state, redriven, 'delivery_failed', persist, nowMs);
    const pending = failures.find(entry => entry.nextAt > nowMs);
    return wake(pending?.nextAt ?? nextPending);
  }
  await recordRedriveOutcome(state, redriven, 'delivered', persist, nowMs);
  return wake(nextPending);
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

export async function replaySourceDeadLetter(database: D1Database, id: number, input: SyncObservationsState,
  persist: PersistInbox, nowMs = Date.now()) {
  const row = await database.prepare(`SELECT id,source_id,failure,redrive_next_at FROM source_change_outbox
    WHERE id=? AND delivered_at IS NULL AND failure IN ${AUTO_REDRIVE_FAILURES_SQL}`).bind(id).first<OutboxRow>();
  if (!row) throw new PublicError('该死信不存在或不可重投');
  const state = normalizeSyncObservations(input, nowMs);
  const retryAt = reserveRedrive(state.redriveBudget, row.source_id, nowMs);
  if (retryAt !== null) return { retryAt };
  const [result] = await requeueReserved(database, state, persist, [row], false, nowMs);
  const deliveryId = result.results[0]?.id;
  if (!deliveryId) throw new PublicError('该死信不存在或不可重投');
  return { originalDeliveryId: id, deliveryId, status: 'requeued' as const };
}

export async function discardSourceDeadLetter(database: D1Database, id: number) {
  const result = await database.prepare(`DELETE FROM source_change_outbox WHERE id=? AND ${DEAD_SQL} RETURNING id`)
    .bind(id).first<{ id: number }>();
  if (!result) throw new PublicError('该死信不存在或已处理');
  return { deliveryId: result.id, status: 'discarded' as const };
}

function publicDeliveryFailure(value: string | null) {
  const code = value?.startsWith(MANUAL_REDRIVE) ? value.slice(MANUAL_REDRIVE.length) : value;
  return ['INBOX_UNAVAILABLE', 'ACK_UNAVAILABLE', ...DEAD_CODES].includes(code ?? '') ? code : null;
}

export async function sourceDeliveryStatus(database: D1Database, params: URLSearchParams) {
  const sourceId = params.get('sourceId');
  if (params.size && (params.size !== 1 || !sourceId || !/^[\w-]{1,128}$/.test(sourceId))) throw new PublicError('投递状态筛选无效');
  const projection = `SELECT id,source_id,created_at,attempts,next_at,delivered_at,failure,redrive_attempts,redrive_next_at,
    redrive_policy,quarantined_at FROM source_change_outbox`;
  const query = sourceId ? database.prepare(`${projection} WHERE source_id=? ORDER BY id DESC LIMIT 100`).bind(sourceId)
    : database.prepare(`${projection} ORDER BY id DESC LIMIT 100`);
  const rows = (await query.all<OutboxRow>()).results;
  return { channel: 'coordinator_inbox', deliveries: rows.map(row => ({ deliveryId: row.id, sourceId: row.source_id,
    createdAt: row.created_at, attempts: row.attempts, deliveredAt: row.delivered_at,
    nextAttemptAt: row.next_at || row.redrive_next_at || null,
    status: row.delivered_at !== null ? 'delivered' : row.failure === 'INVALID_NOTICE' || row.quarantined_at !== null ? 'failed'
        : DEAD_CODES.includes(row.failure ?? '') ? row.redrive_next_at ? 'retrying' : 'failed'
          : row.attempts ? 'retrying' : 'pending',
    failure: publicDeliveryFailure(row.failure),
    redrivePolicy: readReservationPolicy(row.redrive_policy),
    automaticRedriveAttempts: row.redrive_attempts, nextAutomaticRedriveAt: row.redrive_next_at || null,
    quarantinedAt: row.quarantined_at,
  })) };
}
