import type { Env } from './types';
import { normalizeAuditLog } from './audit-log';
import { normalizeRegionalProbes } from './regional-probes';
import { normalizeScoreSnapshots } from './score-explanations';
import { normalizeSignedLinks } from './signed-link-state';
import { normalizeDeviceSessions } from './device-sessions';
import { PublicError } from './util';

const DAY_MS = 86_400_000;
export const RETENTION_BATCH_SIZE = 50;
export const RETENTION_SCAN_INTERVAL_MS = DAY_MS;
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

export function pruneRetainedMetadata(input: RetainedMetadataInput, policy: unknown = DEFAULT_RETENTION_POLICY, nowMs = Date.now()) {
  const limits = retentionLimits(policy);
  const auditLog = normalizeAuditLog(input.auditLog, nowMs);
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
  if (typeof value !== 'string' || value.length > 64 ||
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
