import type { Env } from './types';
import { AUDIT_RETENTION_MS, normalizeAuditLog } from './audit-log';
import { normalizeRegionalProbes } from './regional-probes';
import { normalizeScoreSnapshots } from './score-explanations';
import { normalizeSignedLinks } from './signed-link-state';
import { normalizeDeviceSessions } from './device-sessions';
import { PublicError, sha256, textEncoder, validCalendarDate } from './util';

const DAY_MS = 86_400_000;
export const RETENTION_BATCH_SIZE = 50;
export const RETENTION_SCAN_INTERVAL_MS = DAY_MS;
export const RETENTION_PLAN_LIMITS = Object.freeze({ rows: RETENTION_BATCH_SIZE, rollbackBytes: 96 * 1024 });
export interface RetentionPolicy { mode: 'standard' | 'compact' }
export const DEFAULT_RETENTION_POLICY: RetentionPolicy = { mode: 'standard' };

export function normalizeRetentionPolicy(input: unknown = DEFAULT_RETENTION_POLICY): RetentionPolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'mode') || !['standard', 'compact'].includes((input as RetentionPolicy).mode)) {
    throw new PublicError('数据保留策略无效');
  }
  return { mode: (input as RetentionPolicy).mode };
}

export function retentionLimits(input: unknown = DEFAULT_RETENTION_POLICY) {
  const policy = normalizeRetentionPolicy(input);
  return { mode: policy.mode, historyDays: policy.mode === 'compact' ? 7 : 30,
    regionalDays: policy.mode === 'compact' ? 1 : 7, scoreSnapshotDays: policy.mode === 'compact' ? 7 : 30,
    auditDays: 7, historyBatchSize: RETENTION_BATCH_SIZE, completeScanIntervalMs: RETENTION_SCAN_INTERVAL_MS,
    securityExpiry: 'unchanged' as const, syncSummaryExpiry: 'source_lifetime' as const };
}

export interface RetainedMetadataInput {
  auditLog: unknown;
  regionalProbes: unknown;
  scoreSnapshots: unknown;
  signedLinks: unknown;
  deviceSessions: unknown;
}

export function pruneRetainedMetadata(input: RetainedMetadataInput, policy: unknown = DEFAULT_RETENTION_POLICY, nowMs = Date.now(),
  auditRetentionMs = AUDIT_RETENTION_MS) {
  const limits = retentionLimits(policy);
  const auditLog = normalizeAuditLog(input.auditLog, nowMs, auditRetentionMs);
  const regionalProbes = normalizeRegionalProbes(input.regionalProbes, nowMs);
  regionalProbes.observations = regionalProbes.observations.filter(row => row.observedAt >= nowMs - limits.regionalDays * DAY_MS);
  const scoreSnapshots = normalizeScoreSnapshots(input.scoreSnapshots, nowMs);
  scoreSnapshots.snapshots = scoreSnapshots.snapshots.filter(row => row.at > nowMs - limits.scoreSnapshotDays * DAY_MS);
  const signedLinks = normalizeSignedLinks(input.signedLinks, nowMs);
  const deviceSessions = normalizeDeviceSessions(input.deviceSessions, nowMs);
  return { auditLog, regionalProbes, scoreSnapshots, signedLinks, deviceSessions,
    retained: { auditEntries: auditLog.entries.length, regionalObservations: regionalProbes.observations.length,
      scoreSnapshots: scoreSnapshots.snapshots.length, signedLinks: Object.keys(signedLinks.active).length,
      deviceSessions: deviceSessions.length } };
}

function historyTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 64 || !validCalendarDate(value) ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:[zZ]|[+-]\d{2}:\d{2})?$/.test(value)) return null;
  const normalized = value.replace(' ', 'T');
  const result = Date.parse(normalized + (/(?:z|[+-]\d{2}:\d{2})$/i.test(normalized) ? '' : '+08:00'));
  return Number.isFinite(result) ? result : null;
}

export function retainedNodeHistory(text: string, policy: unknown = DEFAULT_RETENTION_POLICY, nowMs = Date.now()): string {
  const cutoff = nowMs - retentionLimits(policy).historyDays * DAY_MS;
  if (text.length > 65_536) return text;
  let values: unknown;
  try { values = JSON.parse(text); } catch { return text; }
  if (!Array.isArray(values)) return text;
  const retained = values.filter(value => {
    const at = value && typeof value === 'object' && !Array.isArray(value) ? historyTimestamp(value.t) : null;
    return at === null || at >= cutoff;
  });
  return retained.length === values.length ? text : JSON.stringify(retained);
}

export interface RetentionHistoryChange { id: string; before: string; after: string }
export interface RetentionHistoryPlan {
  version: 1;
  policy: RetentionPolicy;
  createdAt: number;
  changes: RetentionHistoryChange[];
  digest: string;
}

export async function createRetentionHistoryPlan(rows: Array<{ id: string; history: string }>, policy: unknown = DEFAULT_RETENTION_POLICY,
  nowMs = Date.now()): Promise<RetentionHistoryPlan> {
  const normalized = normalizeRetentionPolicy(policy);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 || !Array.isArray(rows) || rows.length > RETENTION_PLAN_LIMITS.rows) {
    throw new PublicError('数据保留计划无效');
  }
  const ids = new Set<string>(), changes: RetentionHistoryChange[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 128 || ids.has(row.id) ||
        typeof row.history !== 'string' || row.history.length > 65_536) throw new PublicError('数据保留计划无效');
    ids.add(row.id);
    const after = retainedNodeHistory(row.history, normalized, nowMs);
    if (after !== row.history) changes.push({ id: row.id, before: row.history, after });
  }
  const unsigned = { version: 1 as const, policy: normalized, createdAt: nowMs, changes };
  if (textEncoder.encode(JSON.stringify(unsigned)).byteLength > RETENTION_PLAN_LIMITS.rollbackBytes) {
    throw new PublicError('数据保留回滚快照超过 96 KiB 限制');
  }
  return { ...unsigned, digest: await sha256(JSON.stringify(unsigned)) };
}

function unsignedPlan(plan: RetentionHistoryPlan) {
  return { version: plan.version, policy: plan.policy, createdAt: plan.createdAt, changes: plan.changes };
}

async function validateRetentionPlan(plan: RetentionHistoryPlan): Promise<void> {
  let policyValid = false;
  try { policyValid = JSON.stringify(normalizeRetentionPolicy(plan?.policy)) === JSON.stringify(plan?.policy); } catch {}
  if (!plan || plan.version !== 1 || !policyValid || !Number.isSafeInteger(plan.createdAt) || plan.createdAt < 0 ||
      plan.createdAt > 8_640_000_000_000_000 || !Array.isArray(plan.changes) || plan.changes.length > RETENTION_PLAN_LIMITS.rows ||
      !/^[a-f0-9]{64}$/.test(plan.digest) || await sha256(JSON.stringify(unsignedPlan(plan))) !== plan.digest ||
      textEncoder.encode(JSON.stringify(unsignedPlan(plan))).byteLength > RETENTION_PLAN_LIMITS.rollbackBytes) {
    throw new PublicError('数据保留计划校验失败');
  }
  const ids = new Set<string>();
  for (const change of plan.changes) {
    if (!change || typeof change.id !== 'string' || !change.id || change.id.length > 128 || ids.has(change.id) ||
        typeof change.before !== 'string' || typeof change.after !== 'string' || change.before === change.after) {
      throw new PublicError('数据保留计划校验失败');
    }
    ids.add(change.id);
  }
}

function planGuardStatement(changes: RetentionHistoryChange[], historyKey: 'before' | 'after') {
  const conditions = changes.map(() => '(id=? AND history=?)').join(' OR ');
  const bindings = changes.flatMap(change => [change.id, change[historyKey]]);
  return { sql: `SELECT CASE WHEN COUNT(*)=? THEN 1 ELSE json('invalid retention preimage') END AS valid FROM nodes WHERE ${conditions}`,
    bindings: [changes.length, ...bindings] };
}

export async function applyRetentionHistoryPlan(db: Pick<D1Database, 'prepare' | 'batch'>, plan: RetentionHistoryPlan) {
  await validateRetentionPlan(plan);
  if (!plan.changes.length) return { rollback: plan, changed: 0 };
  const current = await readPlanRows(db, plan.changes);
  if (current === 'after') return { rollback: plan, changed: 0 };
  if (current !== 'before') throw new PublicError('数据保留计划前置状态冲突');
  const updates = plan.changes.map(change => db.prepare('UPDATE nodes SET history=? WHERE id=? AND history=?')
    .bind(change.after, change.id, change.before));
  const guard = planGuardStatement(plan.changes, 'after');
  updates.push(db.prepare(guard.sql).bind(...guard.bindings));
  await db.batch(updates);
  return { rollback: plan, changed: plan.changes.length };
}

export async function rollbackRetentionHistoryPlan(db: Pick<D1Database, 'prepare' | 'batch'>, plan: RetentionHistoryPlan) {
  await validateRetentionPlan(plan);
  if (!plan.changes.length) return { rolledBack: 0 };
  const current = await readPlanRows(db, plan.changes);
  if (current === 'before') return { rolledBack: 0 };
  if (current !== 'after') throw new PublicError('数据保留回滚前置状态冲突');
  const updates = plan.changes.map(change => db.prepare('UPDATE nodes SET history=? WHERE id=? AND history=?')
    .bind(change.before, change.id, change.after));
  const guard = planGuardStatement(plan.changes, 'before');
  updates.push(db.prepare(guard.sql).bind(...guard.bindings));
  await db.batch(updates);
  return { rolledBack: plan.changes.length };
}

async function readPlanRows(db: Pick<D1Database, 'prepare'>, changes: RetentionHistoryChange[]): Promise<'before' | 'after' | 'mixed'> {
  const rows = (await db.prepare(`SELECT id,history FROM nodes WHERE id IN (${changes.map(() => '?').join(',')})`)
    .bind(...changes.map(change => change.id)).all<{ id: string; history: string }>()).results;
  if (rows.length !== changes.length) return 'mixed';
  const byId = new Map(rows.map(row => [row.id, row.history]));
  let beforeCount = 0, afterCount = 0;
  for (const change of changes) {
    const value = byId.get(change.id);
    if (value === change.before) beforeCount++;
    else if (value === change.after) afterCount++;
    else return 'mixed';
  }
  if (beforeCount === changes.length) return 'before';
  if (afterCount === changes.length) return 'after';
  return 'mixed';
}

export function retentionPlanView(plan: RetentionHistoryPlan) {
  return { version: plan.version, policy: plan.policy, createdAt: plan.createdAt, digest: plan.digest,
    affectedNodes: plan.changes.length,
    removedSamples: plan.changes.reduce((sum, change) => {
      try { return sum + Math.max(0, JSON.parse(change.before).length - JSON.parse(change.after).length); }
      catch { return sum; }
    }, 0), rollbackBytes: textEncoder.encode(JSON.stringify(unsignedPlan(plan))).byteLength };
}

export async function cleanupNodeHistoryBatch(env: Pick<Env, 'DB'>, after = '', policy: unknown = DEFAULT_RETENTION_POLICY, nowMs = Date.now()) {
  normalizeRetentionPolicy(policy);
  if (typeof after !== 'string' || after.length > 128 || /[\x00-\x1f\x7f]/.test(after)) throw new PublicError('数据清理游标无效');
  const rows = (await env.DB.prepare('SELECT id,CASE WHEN length(history)<=65536 THEN history ELSE NULL END AS history FROM nodes WHERE id>? ORDER BY id LIMIT ?')
    .bind(after, RETENTION_BATCH_SIZE).all<{ id: string; history: string }>()).results;
  const statements: D1PreparedStatement[] = [];
  let expiredSamples = 0;
  for (const row of rows) {
    if (typeof row.history !== 'string') continue;
    const retained = retainedNodeHistory(row.history, policy, nowMs);
    if (retained === row.history) continue;
    expiredSamples += (JSON.parse(row.history) as unknown[]).length - (JSON.parse(retained) as unknown[]).length;
    statements.push(env.DB.prepare('UPDATE nodes SET history=? WHERE id=? AND history=?').bind(retained, row.id, row.history));
  }
  const results = statements.length ? await env.DB.batch(statements) : [];
  return { scanned: rows.length, changed: results.reduce((sum, result) => sum + Number(result.meta.changes || 0), 0),
    plannedExpiredSamples: expiredSamples, complete: rows.length < RETENTION_BATCH_SIZE,
    nextCursor: rows.length === RETENTION_BATCH_SIZE ? rows[rows.length - 1].id : '' };
}
