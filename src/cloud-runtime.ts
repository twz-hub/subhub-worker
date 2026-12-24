import type { Settings } from './types';
import { nextUtcDay, utcDay } from './free-policy';
import { AppSignal } from './util';
import type { SourceChangeCounts, SourceChangeNotice, SourceSyncOutcome, SourceSyncObservation } from './sync-observations';
import type { SignedSubscriptionClaims } from './signed-subscriptions';
import type { SignedLinkRevocationPreview, SignedLinkRevocationResponse } from './signed-link-state';
import type { evaluateHealthAlerts, previewHealthAlerts } from './health-alerts';
import type { buildHealthTrends } from './health-trends';
import type { RegionalProbe, regionalProbeReport } from './regional-probes';
import type { sourceLabelsView } from './source-labels';
import type { MetadataBackup } from './metadata-backup';
import type { BackupComparisonEvidenceFormat, BackupComparisonEvidenceQuery, applyBackupComparisonEvidence,
  BackupComparisonEvidenceIntegrityReport, BackupComparisonEvidenceView, exportBackupComparisonEvidence,
  exportBackupComparisonEvidenceAttestation,
  previewBackupComparisonEvidence } from './backup-comparison-evidence';
import type { applyScoreSnapshotRetention, captureScoreSnapshots, previewScoreSnapshotRetention, scoreSnapshotReport } from './score-explanations';
import type { DeviceSession, DeviceSessionView } from './device-sessions';
import type { StagedSync, StagedSyncHistoryExportQuery, StagedSyncHistoryQuery } from './staged-sync';
import type { SourceSyncHistoryExportQuery, SourceSyncHistoryQuery } from './source-sync-history';
import type { DistributionOrderPolicy } from './distribution-order';
import type { RetentionPolicy } from './retention-policy';
import type { auditExport } from './audit-export';
import type { AuditExportEvidenceReport, verifyAuditExportEvidence, verifyAuditExportEvidenceBatch } from './audit-export-evidence';
import type { SigningRotationReportQuery, SigningRotationEvent, signingRotationReport } from './audit-signing-rotation';
import type { AuditChainVerificationRange, AuditChainVerificationReport } from './audit-chain';
import type { AuditAlertHistoryQuery, queryAuditAlertHistory } from './audit-alert-history';
import type { AuditFilterPresetBundleExportQuery, AuditFilterPresetListQuery, AuditFilterPresetStatisticsQuery,
  auditFilterPresetBundleDownload, auditFilterPresetStatistics, auditFilterPresetStatisticsDownload,
  exportAuditFilterPresetBundle, importAuditFilterPresetBundle, readAuditFilterPresets, readAuditFilterPresetHistory,
  restoreAuditFilterPresetRevision, updateAuditFilterPresets } from './audit-filter-presets';
import type { AuditFilterPresetShareListQuery, auditFilterPresetShareListing, createAuditFilterPresetShare,
  redeemAuditFilterPresetShare, revokeAuditFilterPresetShare, AuditFilterPresetShareUpdateResult } from './audit-filter-preset-shares';
import type { auditFilterPresetShareStatisticsDownload, AuditFilterPresetShareStatisticsQuery } from './audit-filter-preset-shares';
import type { diffAuditExportTemplateRevisions, planAuditExportTemplateRollback, readAuditExportTemplates,
  updateAuditExportTemplates } from './audit-export-templates';
import type { AuditExportTemplateAuditFormat, AuditExportTemplateAuditQuery, queryAuditExportTemplateAudit,
  exportAuditExportTemplateAudit } from './audit-export-template-audit';
import type { AuditRetentionPolicy, auditRetentionStatus, previewAuditRetention } from './audit-retention';
import type { AuditRetentionIntegrity } from './audit-retention-integrity';
import type { ScoreSnapshotComparisonExportQuery, exportScoreSnapshotComparison } from './score-snapshot-export';
import type { AuditRetentionHistoryExportFormat, AuditRetentionHistoryQuery, queryAuditRetentionHistory,
  exportAuditRetentionHistory } from './audit-retention-history';
import type { previewAuditRetentionLedgerRepair, applyAuditRetentionLedgerRepair } from './audit-retention-repair';
import type { AlertSubscriptionEvent, matchAlertSubscriptions, readAlertSubscriptions, updateAlertSubscriptions } from './alert-subscriptions';
import type { HealthAlertInboxAuditFormat, HealthAlertInboxAuditQuery, HealthAlertInboxExportFormat, HealthAlertInboxQuery,
  exportHealthAlertInbox, exportHealthAlertInboxAudit, queryHealthAlertInbox, queryHealthAlertInboxAudit, updateHealthAlertInbox } from './health-alert-inbox';
import type { buildHealthAlertInboxIntegrityReport } from './health-alert-inbox-integrity';
import type { AlertChannelEvent, AlertChannelPolicy, routeAlertChannels } from './alert-channels-v2';
import type { AlertSubscriptionAuditFormat, AlertSubscriptionAuditQuery, exportAlertSubscriptionMatchAudit,
  queryAlertSubscriptionMatchAudit } from './alert-subscription-audit';
import type { AuditAlertHistoryExportFilters, auditAlertHistoryDownload } from './audit-alert-history-export';
import type { SmartGroupsPolicy } from './smart-groups';
import type { ExportTemplatePolicy } from './export-templates';
import type { configHistoryView } from './config-history';
import type { configRollbackAuditExport, configRollbackAuditQuery, configRollbackAuditView } from './config-rollback-audit';
import type { readExportValidationRules, updateExportValidationRules } from './export-validation-rules';
import type { appendExportValidationStatistic, exportValidationStatistics } from './export-validation-statistics';
import type { appendExportExecutionHistory, exportExecutionHistoryDownload, exportExecutionHistoryView } from './export-execution-history';
import type { manageExportExecutionHistory } from './export-history-management';
import type { evaluateExportRetentionProfiles, exportRetentionEvaluationReport, readExportRetentionProfiles,
  exportRetentionEvaluationTrends, updateExportRetentionProfiles } from './export-retention-profiles';
import type { queryExportRetentionProfileHistory, rollbackExportRetentionProfileVersion } from './export-retention-profile-history';
import type { applyExportRetentionProfileImport, exportRetentionProfileBundle,
  inspectExportRetentionProfileBundle, previewExportRetentionProfileImport } from './export-retention-profile-bundles';
import type { applyExportRetentionAlertAction, previewExportRetentionAlertAction } from './export-retention-alert-actions';
import type { ExportRetentionAuditFormat, ExportRetentionAuditQuery, exportExportRetentionAudit,
  queryExportRetentionAudit } from './export-retention-audit';
import type { previewExportRetentionAlertStrategy, readExportRetentionAlertStrategies,
  updateExportRetentionAlertStrategies } from './export-retention-alert-strategies';
import type { applyExportRetentionIntegrityLeaseRecovery, previewExportRetentionIntegrityLeaseRecovery,
  readExportRetentionIntegrityScheduler, updateExportRetentionIntegrityScheduler } from './export-retention-integrity-scheduler';
import type { ExportRetentionIntegrityReportQuery, exportExportRetentionIntegrityReport,
  queryExportRetentionIntegrityReport } from './export-retention-integrity-report';
import type { exportRuleAuditDownload, exportRuleAuditQuery, exportRuleAuditView } from './export-rule-audit';
import type { usageRollupView } from './usage-rollup';
import type { OperationsPolicy, operationsObservabilityView } from './operations-observability';
import type { ProbeFairness, probeFairnessAudit } from './probe-fairness';
import type { calibrateReviewSensitivity, calibrationRollbackHistory, probeRecoveryReviewView } from './probe-recovery-review';
import type { apiRateLimitView } from './api-rate-limits';
import type { ApiRateLimitReportFormat, ApiRateLimitReportQuery, captureApiRateLimitReport,
  exportApiRateLimitReports, queryApiRateLimitReports, ApiRateLimitReportTrendQuery, apiRateLimitReportTrends } from './api-rate-limit-reports';
import type { ApiRateLimitAlertHistoryQuery, ApiRateLimitAlertEscalationReportQuery,
  apiRateLimitAlertEscalationReport, evaluateApiRateLimitAlerts, queryApiRateLimitAlertHistory,
  readApiRateLimitAlertConfig, readApiRateLimitAlertState, updateApiRateLimitAlertConfig } from './api-rate-limit-alerts';
import type { ApiRateLimitSilenceAuditQuery, ApiRateLimitSilenceAuditReportQuery,
  apiRateLimitSilenceAuditReport, queryApiRateLimitSilenceAudit, readApiRateLimitSilenceAudit } from './api-rate-limit-alert-silence-audit';
import type { apiRateLimitAlertReportSubscriptionsView, queryApiRateLimitAlertReportDeliveryAudit,
  updateApiRateLimitAlertReportSubscriptions, ApiRateLimitAlertReportDeliveryAuditQuery,
  ApiRateLimitAlertReportSubscriptionQuery } from './api-rate-limit-alert-report-subscriptions';
import type { apiRateLimitAlertDeliveryRetryView, updateApiRateLimitAlertDeliveryRetryPolicy } from './api-rate-limit-alert-delivery-retry';
import type { ApiRateLimitAlertDeliveryDeadLetterAuditQuery, ApiRateLimitAlertDeliveryDeadLetterQuery,
  queryApiRateLimitAlertDeliveryDeadLetterAudit,
  queryApiRateLimitAlertDeliveryDeadLetters } from './api-rate-limit-alert-delivery-dead-letters';
import type { ApiRateLimitAlertReportGroupPermissionAuditQuery,
  apiRateLimitAlertReportGroupPermissionsView, queryApiRateLimitAlertReportGroupPermissionAudit } from './api-rate-limit-alert-report-group-permissions';
import type { AuditSigningRotationNoticeSchedule } from './audit-signing-rotation-notices';
import type { evaluateScoreSnapshotDeltaAlerts, normalizeScoreSnapshotDeltaAlertState, readScoreSnapshotDeltaAlertRules,
  updateScoreSnapshotDeltaAlertRules } from './score-snapshot-delta-alerts';
import type { NodeTagPolicy } from './node-tag-rules';
import type { AuditAlertPolicy } from './audit-alerts';
import type { evaluateAuditAlerts } from './audit-alerts';
import type { compareConfigSnapshots } from './config-snapshot-diff';
import type { advanceRecoveryDrill, confirmRecoveryDrill, createRecoveryDrill, getRecoveryDrill,
  exportRecoveryDrillTimeline, listRecoveryDrills, RecoveryDrillListQuery, RecoveryDrillTimelineQuery } from './recovery-plan';
import type { ResumableSubscriptionSync } from './resumable-subscription-sync';
import type { CapacityAction } from './capacity-alerts';
import type { capacityCleanupView, CapacityReport, CapacityRetryIdentity } from './capacity-retries';
import type { sharedTemplateQuery, templateShares, templateShareStats, TemplateShareResult } from './cleanup-template-shares';
import type { NegotiationReport, negotiationAuditArchiveExport, negotiationAuditArchiveView, negotiationAuditView } from './export-negotiation-audit';
import type { replaySourceDeadLetter, sourceRedriveBudgetView } from './source-change-delivery';
import type { redriveReport } from './redrive-history';
import type { planRedriveMerge, redrivePreviewData, redriveSubscriptionView } from './redrive-subscriptions';
import type { redactionEvent, redriveAuditDownload, redriveAuditPage, redriveAuditQuery } from './redrive-audit';
import type { auditTrendDownload, auditTrendReport, AuditTrendQuery } from './audit-trends';
import type { auditTrendProfileBatchStatistics, auditTrendProfileStatistics, readAuditTrendProfiles,
  updateAuditTrendProfiles } from './audit-trend-profiles';
import type { auditTrendProfileComparison, AuditTrendProfileComparisonQuery } from './audit-trend-profile-comparison';
import type { listAuditTrendComparisons, manageAuditTrendComparisons, AuditTrendComparisonListQuery } from './audit-trend-comparison-management';
import type { filterHealthReportProfiles, HealthReportProfileListQuery, updateHealthReportProfiles } from './health-report-profiles';
import type { appendImportStatistic, ImportStatisticsQuery, importStatisticsDownload, importStatisticsView,
  manageImportStatistics } from './import-statistics';

export const READ_SOFT_LIMIT = 4_000_000;
export const WRITE_SOFT_LIMIT = 45_000;
export const DEFAULT_D1_LIMITS = Object.freeze({ rows_read: READ_SOFT_LIMIT, rows_written: WRITE_SOFT_LIMIT });
export const MAX_D1_LIMITS = Object.freeze({ rows_read: 4_700_000, rows_written: 85_000 });
export type D1SoftLimits = Pick<Usage, 'rows_read' | 'rows_written'>;
export const CACHE_TTL_MS = 300_000;

export interface Usage {
  day: string;
  rows_read: number;
  rows_written: number;
}

export function freshUsage(nowMs = Date.now()): Usage {
  return { day: utcDay(nowMs), rows_read: 0, rows_written: 0 };
}

/** An application circuit breaker, not an account-wide Cloudflare quota meter. */
export class D1UsageGuard {
  usage: Usage;
  writeGeneration = 0;
  viewGeneration = 0;
  summaryGeneration = 0;
  schedulerGeneration = 0;
  essential = false;
  constructor(usage?: Usage, private clock: () => number = Date.now,
    private limits: () => D1SoftLimits = () => DEFAULT_D1_LIMITS) {
    const now = clock();
    const hard = { rows_read: 4_800_000, rows_written: 90_000 };
    const validCounter = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
    this.usage = usage && usage.day === utcDay(now) ? {
      day: usage.day,
      rows_read: validCounter(usage.rows_read) ? usage.rows_read : hard.rows_read,
      rows_written: validCounter(usage.rows_written) ? usage.rows_written : hard.rows_written,
    } : freshUsage(now);
  }
  private refresh() {
    if (this.usage.day !== utcDay(this.clock())) this.usage = freshUsage(this.clock());
  }
  check(write: boolean, essentialWrite = false, essentialRead = essentialWrite) {
    this.refresh();
    const limits = this.limits();
    const readLimit = this.essential || essentialRead ? 4_800_000 : limits.rows_read;
    const writeLimit = this.essential || essentialWrite ? 90_000 : limits.rows_written;
    if (this.usage.rows_read >= readLimit || write && this.usage.rows_written >= writeLimit) {
      throw new AppSignal('FREE_D1_BUDGET');
    }
  }
  record(result: { meta?: { rows_read?: number; rows_written?: number } },
    effects: { views?: boolean; summary?: boolean; scheduler?: boolean } = {}) {
    this.refresh();
    this.usage.rows_read += Math.max(0, Number(result.meta?.rows_read) || 0);
    const written = Math.max(0, Number(result.meta?.rows_written) || 0);
    this.usage.rows_written += written;
    if (written) {
      this.writeGeneration++;
      if (effects.views) this.viewGeneration++;
      if (effects.summary) this.summaryGeneration++;
      if (effects.scheduler) this.schedulerGeneration++;
    }
  }
  view() {
    this.refresh();
    const limits = this.limits();
    return { ...this.usage, read_soft_limit: limits.rows_read, write_soft_limit: limits.rows_written,
      resets_at: nextUtcDay(this.clock()), scope: 'this_application_observed_d1' };
  }
}

// Retain native statements for batch(): D1 rejects arbitrary wrapper objects.
export function meteredDatabase(database: D1Database, guard: D1UsageGuard): D1Database {
  const originals = new WeakMap<object, D1PreparedStatement>();
  const writes = new WeakMap<object, boolean>();
  const essentialWrites = new WeakMap<object, boolean>();
  const effects = new WeakMap<object, { views: boolean; summary: boolean; scheduler: boolean }>();
  const isWrite = (sql: string) => /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql);
  // Releasing a held data lease is cleanup; keep acquisition under the normal write budget.
  const isEssentialWrite = (sql: string) =>
    /^\s*DELETE\s+FROM\s+(?:main\.)?leases\s+WHERE\s+name\s*=\s*\?\s+AND\s+token\s*=\s*\?\s*;?\s*$/i.test(sql);
  const mutationEffects = (sql: string) => {
    const target = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:main\.)?([a-z_]+)/i.exec(sql)?.[1]?.toLowerCase();
    const tokenMembershipChange = target === 'tokens' && /^\s*(?:INSERT|REPLACE|DELETE)\b/i.test(sql);
    return {
      views: ['nodes', 'subscriptions', 'settings'].includes(target || ''),
      summary: ['nodes', 'subscriptions'].includes(target || '') || tokenMembershipChange,
      scheduler: ['nodes', 'subscriptions', 'settings', 'health_jobs'].includes(target || ''),
    };
  };
  const isQuotaFailure = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return /FREE_D1_(?:BUDGET|QUOTA)|D1[^\n]*(?:daily|quota|read limit|write limit)|daily[^\n]*(?:limit|quota)/i.test(message);
  };
  const databaseOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
    try { return await operation(); }
    catch (error) { throw new AppSignal(isQuotaFailure(error) ? 'FREE_D1_QUOTA' : 'DATABASE_OPERATION_FAILED'); }
  };
  function statement(native: D1PreparedStatement, write: boolean, sql: string): D1PreparedStatement {
    const effect = mutationEffects(sql);
    const essentialWrite = isEssentialWrite(sql);
    const wrapped = {
      bind(...values: unknown[]) { return statement(native.bind(...values), write, sql); },
      async all<T>() {
        guard.check(write, essentialWrite);
        const result = await databaseOperation(() => native.all<T>()); guard.record(result, effect); return result;
      },
      async run<T>() {
        guard.check(write, essentialWrite);
        const result = await databaseOperation(() => native.run<T>()); guard.record(result, effect); return result;
      },
      async first<T>(column?: string): Promise<T | null> {
        guard.check(write, essentialWrite);
        // Native first() omits metadata. all() has the same one-statement SQL
        // semantics, and lets the guard include auth and token UPDATE RETURNING.
        const result = await databaseOperation(() => native.all<Record<string, unknown>>()); guard.record(result, effect);
        const row = result.results[0];
        if (!row) return null;
        if (column !== undefined && !Object.hasOwn(row, column)) throw new AppSignal('D1_COLUMN_NOTFOUND');
        return (column === undefined ? row : row[column]) as T;
      },
      async raw<T>(_options?: { columnNames?: boolean }): Promise<T[]> {
        // raw() omits D1 scan/write metadata. Returned row count is not rows
        // scanned, and UPDATE RETURNING may also have modified many rows.
        throw new AppSignal('UNMETERED_D1_OPERATION');
      },
    } as D1PreparedStatement;
    originals.set(wrapped, native); writes.set(wrapped, write); essentialWrites.set(wrapped, essentialWrite);
    effects.set(wrapped, effect); return wrapped;
  }
  return new Proxy(database, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => statement(target.prepare(sql), isWrite(sql), sql);
      if (property === 'batch') return async <T>(batch: D1PreparedStatement[]) => {
        const writeItems = batch.filter(item => writes.get(item) !== false);
        const leaseOnly = batch.length > 0 && batch.every(item => essentialWrites.get(item) === true);
        const essentialWrite = writeItems.length > 0 && writeItems.every(item => essentialWrites.get(item) === true);
        guard.check(writeItems.length > 0, essentialWrite, leaseOnly);
        const result = await databaseOperation(() => target.batch<T>(batch.map(item => originals.get(item) || item)));
        result.forEach((item, index) => guard.record(item, effects.get(batch[index]) || {}));
        return result;
      };
      // exec()/sessions would bypass accounting; require explicit integration.
      if (property === 'exec' || property === 'withSession' || property === 'dump') {
        return () => { throw new AppSignal('UNMETERED_D1_OPERATION'); };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Bounded allowlisted keys only; never cache authentication or token checks. */
export class ApplicationCache {
  private entries = new Map<string, { expires: number; value: unknown }>();
  private generation = 0;
  clear() { this.generation++; this.entries.clear(); }
  deletePrefix(prefix: string) {
    this.generation++;
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
  }
  delete(key: string, ...otherKeys: string[]) {
    this.generation++;
    this.entries.delete(key);
    for (const otherKey of otherKeys) this.entries.delete(otherKey);
  }
  async memo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > Date.now()) return hit.value as T;
    if (hit) this.entries.delete(key);
    const generation = this.generation;
    const value = await load();
    // Keep large export/backup bodies out of the object's persistent cache.
    // An invalidation while load() was in flight must not reintroduce old data.
    const body = typeof value === 'string' ? value : value && typeof value === 'object' &&
      'text' in value && typeof value.text === 'string' ? value.text : null;
    if (generation === this.generation && ttlMs > 0 && (body === null || body.length <= 2_000_000)) {
      const current = Date.now();
      for (const [entryKey, entry] of this.entries) if (entry.expires <= current) this.entries.delete(entryKey);
      if (!this.entries.has(key) && this.entries.size >= 12) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, { value, expires: Date.now() + ttlMs });
    }
    return value;
  }
}

const HEALTH_VIEW_CACHE_KEYS = ['settings', 'nodes-list', 'summary', 'preview', 'my-inventory'] as const;

export function invalidateHealthViews(cache: ApplicationCache): void {
  cache.deletePrefix('health-trends:');
  cache.deletePrefix('probe-analytics-');
  // Prefixes cover every variant (e.g. export-clash:ready-only), not just the
  // plain per-format keys; ready-only exports share the same health-dependent
  // node selection as regular exports.
  cache.deletePrefix('export-');
  cache.deletePrefix('health-analytics-');
  cache.deletePrefix('my-check-');
  cache.delete(HEALTH_VIEW_CACHE_KEYS[0], ...HEALTH_VIEW_CACHE_KEYS.slice(1));
}

export interface CloudRuntime {
  previewBackupComparisonEvidence?(report: unknown): Promise<Awaited<ReturnType<typeof previewBackupComparisonEvidence>>['plan']>;
  applyBackupComparisonEvidence?(report: unknown, command: unknown): Promise<{
    entry: Awaited<ReturnType<typeof applyBackupComparisonEvidence>>['entry'];
    channelRouting: { enabled: boolean; notifications: number; routes: Array<{ code: string; action: string; details?: unknown }> };
  }>;
  backupComparisonEvidence?(query: BackupComparisonEvidenceQuery): Promise<BackupComparisonEvidenceView>;
  downloadBackupComparisonEvidence?(query: BackupComparisonEvidenceQuery, format: BackupComparisonEvidenceFormat):
    Promise<Awaited<ReturnType<typeof exportBackupComparisonEvidence>>>;
  downloadBackupComparisonEvidenceAttestation?(): Promise<Awaited<ReturnType<typeof exportBackupComparisonEvidenceAttestation>>>;
  backupComparisonEvidenceIntegrity?(): Promise<BackupComparisonEvidenceIntegrityReport>;
  auditAlertPolicy?(): AuditAlertPolicy;
  setAuditAlertPolicy?(policy: AuditAlertPolicy): void;
  auditAlerts?(): ReturnType<typeof evaluateAuditAlerts>;
  auditAlertHistory?(query: AuditAlertHistoryQuery): ReturnType<typeof queryAuditAlertHistory>;
  updateAuditAlertPolicy?(policy: AuditAlertPolicy): void;
  compareConfigSnapshots?(fromRevision: unknown, toRevision: unknown): ReturnType<typeof compareConfigSnapshots>;
  nodeTagPolicy?(): NodeTagPolicy;
  setNodeTagPolicy?(policy: NodeTagPolicy): void;
  rateLimitStatus?(): ReturnType<typeof apiRateLimitView>;
  rateLimitReports?(query: ApiRateLimitReportQuery): Promise<ReturnType<typeof queryApiRateLimitReports>>;
  rateLimitReportTrends?(query: ApiRateLimitReportTrendQuery): Promise<ReturnType<typeof apiRateLimitReportTrends>>;
  rateLimitAlerts?(): Promise<{ configuration: ReturnType<typeof readApiRateLimitAlertConfig>;
    state: ReturnType<typeof readApiRateLimitAlertState>;
    silenceAudit: ReturnType<typeof readApiRateLimitSilenceAudit> }>;
  configureRateLimitAlerts?(command: unknown): Promise<{ configuration: ReturnType<typeof readApiRateLimitAlertConfig>;
    evaluation: ReturnType<typeof evaluateApiRateLimitAlerts>; silenceAudit: { recorded: number; sequence: number } }>;
  rateLimitAlertHistory?(query: ApiRateLimitAlertHistoryQuery): Promise<ReturnType<typeof queryApiRateLimitAlertHistory>>;
  rateLimitAlertSilenceAudit?(query: ApiRateLimitSilenceAuditQuery): Promise<ReturnType<typeof queryApiRateLimitSilenceAudit>>;
  rateLimitAlertSilenceReport?(query: ApiRateLimitSilenceAuditReportQuery): Promise<ReturnType<typeof apiRateLimitSilenceAuditReport>>;
  rateLimitAlertEscalationReport?(query: ApiRateLimitAlertEscalationReportQuery): Promise<ReturnType<typeof apiRateLimitAlertEscalationReport>>;
  rateLimitAlertReportSubscriptions?(query?: ApiRateLimitAlertReportSubscriptionQuery):
    Promise<ReturnType<typeof apiRateLimitAlertReportSubscriptionsView>>;
  rateLimitAlertReportSubscriptionsForUser?(query: ApiRateLimitAlertReportSubscriptionQuery, userId: string):
    Promise<ReturnType<typeof apiRateLimitAlertReportSubscriptionsView> | null>;
  updateRateLimitAlertReportSubscriptions?(command: unknown): Promise<ReturnType<typeof apiRateLimitAlertReportSubscriptionsView>>;
  rateLimitAlertReportDeliveryAudit?(query: ApiRateLimitAlertReportDeliveryAuditQuery):
    Promise<ReturnType<typeof queryApiRateLimitAlertReportDeliveryAudit>>;
  rateLimitAlertReportDeliveryAuditForUser?(query: ApiRateLimitAlertReportDeliveryAuditQuery, userId: string):
    Promise<ReturnType<typeof queryApiRateLimitAlertReportDeliveryAudit> | null>;
  rateLimitAlertDeliveryRetryPolicy?(): Promise<ReturnType<typeof apiRateLimitAlertDeliveryRetryView>>;
  updateRateLimitAlertDeliveryRetryPolicy?(command: unknown): Promise<ReturnType<typeof apiRateLimitAlertDeliveryRetryView>>;
  rateLimitAlertDeliveryDeadLetters?(query: ApiRateLimitAlertDeliveryDeadLetterQuery):
    Promise<ReturnType<typeof queryApiRateLimitAlertDeliveryDeadLetters>>;
  rateLimitAlertDeliveryDeadLetterAudit?(query: ApiRateLimitAlertDeliveryDeadLetterAuditQuery):
    Promise<ReturnType<typeof queryApiRateLimitAlertDeliveryDeadLetterAudit>>;
  retryRateLimitAlertDeliveryDeadLetter?(command: unknown, actorId: string): Promise<Record<string, unknown>>;
  discardRateLimitAlertDeliveryDeadLetter?(command: unknown, actorId: string): Promise<Record<string, unknown>>;
  rateLimitAlertReportGroupPermissions?(): Promise<ReturnType<typeof apiRateLimitAlertReportGroupPermissionsView>>;
  updateRateLimitAlertReportGroupPermission?(command: unknown, actorId: string):
    Promise<ReturnType<typeof apiRateLimitAlertReportGroupPermissionsView>>;
  rateLimitAlertReportGroupPermissionAudit?(query: ApiRateLimitAlertReportGroupPermissionAuditQuery): Promise<
    ReturnType<typeof queryApiRateLimitAlertReportGroupPermissionAudit>>;
  canReadRateLimitAlertReportGroup?(groupId: string, userId: string): Promise<boolean>;
  exportRateLimitReports?(query: ApiRateLimitReportQuery, format: ApiRateLimitReportFormat):
    Promise<Awaited<ReturnType<typeof exportApiRateLimitReports>>>;
  captureRateLimitReport?(expectedSequence: unknown): Promise<ReturnType<typeof captureApiRateLimitReport>['result']>;
  scoreSnapshotDeltaAlertRules?(): Promise<{ configuration: ReturnType<typeof readScoreSnapshotDeltaAlertRules>;
    alertState: ReturnType<typeof normalizeScoreSnapshotDeltaAlertState>; alertStateDegraded: boolean }>;
  configureScoreSnapshotDeltaAlertRules?(command: unknown): Promise<Awaited<ReturnType<typeof updateScoreSnapshotDeltaAlertRules>>>;
  evaluateScoreSnapshotDeltaAlerts?(): Promise<Awaited<ReturnType<typeof evaluateScoreSnapshotDeltaAlerts>>>;
  exportTemplate?(): ExportTemplatePolicy;
  setExportTemplate?(policy: ExportTemplatePolicy): void;
  configHistory?(): ReturnType<typeof configHistoryView>;
  rollbackConfig?(target: unknown, expected: unknown): Promise<ReturnType<typeof configHistoryView>>;
  configRollbackAudit?(query: ReturnType<typeof configRollbackAuditQuery>): ReturnType<typeof configRollbackAuditView>;
  exportConfigRollbackAudit?(query: ReturnType<typeof configRollbackAuditQuery>): ReturnType<typeof configRollbackAuditExport>;
  exportValidationRules?(): Promise<ReturnType<typeof readExportValidationRules>>;
  updateExportValidationRules?(command: unknown): Promise<ReturnType<typeof updateExportValidationRules>>;
  exportValidationRuleAudit?(query: ReturnType<typeof exportRuleAuditQuery>): Promise<ReturnType<typeof exportRuleAuditView>>;
  downloadExportValidationRuleAudit?(query: ReturnType<typeof exportRuleAuditQuery>): Promise<ReturnType<typeof exportRuleAuditDownload>>;
  exportValidationStatistics?(query: Parameters<typeof exportValidationStatistics>[1]): Promise<ReturnType<typeof exportValidationStatistics>>;
  recordExportValidationStatistic?(event: Parameters<typeof appendExportValidationStatistic>[1]): Promise<boolean>;
  importStatistics?(query: ImportStatisticsQuery): Promise<ReturnType<typeof importStatisticsView>>;
  downloadImportStatistics?(query: ImportStatisticsQuery): Promise<ReturnType<typeof importStatisticsDownload>>;
  recordImportStatistic?(event: Parameters<typeof appendImportStatistic>[1]): Promise<boolean>;
  manageImportStatistics?(command: unknown): Promise<Awaited<ReturnType<typeof manageImportStatistics>>['result']>;
  exportExecutionHistory?(query: Parameters<typeof exportExecutionHistoryView>[1]): Promise<ReturnType<typeof exportExecutionHistoryView>>;
  downloadExportExecutionHistory?(query: Parameters<typeof exportExecutionHistoryDownload>[1]): Promise<ReturnType<typeof exportExecutionHistoryDownload>>;
  recordExportExecutionHistory?(event: Parameters<typeof appendExportExecutionHistory>[1]): Promise<boolean>;
  manageExportExecutionHistory?(command: unknown): Promise<Awaited<ReturnType<typeof manageExportExecutionHistory>>['result']>;
  exportRetentionProfiles?(): Promise<ReturnType<typeof readExportRetentionProfiles>>;
  exportRetentionProfileHistory?(query: Parameters<typeof queryExportRetentionProfileHistory>[2]):
    Promise<ReturnType<typeof queryExportRetentionProfileHistory>>;
  rollbackExportRetentionProfileVersion?(command: unknown): Promise<ReturnType<typeof rollbackExportRetentionProfileVersion>['result']>;
  manageExportRetentionProfiles?(command: unknown): Promise<ReturnType<typeof updateExportRetentionProfiles>['result']>;
  downloadExportRetentionProfileBundle?(): Promise<ReturnType<typeof exportRetentionProfileBundle>>;
  inspectExportRetentionProfileBundle?(input: unknown): Promise<Awaited<ReturnType<typeof inspectExportRetentionProfileBundle>>>;
  manageExportRetentionProfileImport?(command: unknown): Promise<Awaited<ReturnType<typeof previewExportRetentionProfileImport>> |
    Awaited<ReturnType<typeof applyExportRetentionProfileImport>>['result']>;
  manageExportRetentionAlertAction?(command: unknown): Promise<Awaited<ReturnType<typeof previewExportRetentionAlertAction>> |
    Awaited<ReturnType<typeof applyExportRetentionAlertAction>>['result']>;
  exportRetentionAlertStrategies?(): Promise<ReturnType<typeof readExportRetentionAlertStrategies>>;
  manageExportRetentionAlertStrategies?(command: unknown): Promise<ReturnType<typeof updateExportRetentionAlertStrategies>['result']>;
  exportRetentionAlertAudit?(query: ExportRetentionAuditQuery): Promise<ReturnType<typeof queryExportRetentionAudit>>;
  downloadExportRetentionAlertAudit?(query: ExportRetentionAuditQuery, format: ExportRetentionAuditFormat):
    Promise<Awaited<ReturnType<typeof exportExportRetentionAudit>>>;
  previewExportRetentionAlertStrategy?(strategyId: string, expectedStateRevision: number, expectedActionRevision: number):
    Promise<Awaited<ReturnType<typeof previewExportRetentionAlertStrategy>>>;
  manageExportRetentionAlertStrategyAction?(command: unknown): Promise<unknown>;
  exportRetentionIntegrityScheduler?(): Promise<ReturnType<typeof readExportRetentionIntegrityScheduler>>;
  exportRetentionIntegrityReport?(query: ExportRetentionIntegrityReportQuery):
    Promise<ReturnType<typeof queryExportRetentionIntegrityReport>>;
  downloadExportRetentionIntegrityReport?(query: ExportRetentionIntegrityReportQuery, format: 'json' | 'ndjson' | 'csv'):
    Promise<Awaited<ReturnType<typeof exportExportRetentionIntegrityReport>>>;
  previewExportRetentionIntegrityLeaseRecovery?(command: unknown):
    Promise<Awaited<ReturnType<typeof previewExportRetentionIntegrityLeaseRecovery>>>;
  applyExportRetentionIntegrityLeaseRecovery?(command: unknown):
    Promise<Awaited<ReturnType<typeof applyExportRetentionIntegrityLeaseRecovery>>['result']>;
  configureExportRetentionIntegrityScheduler?(command: unknown): Promise<ReturnType<typeof updateExportRetentionIntegrityScheduler>['result']>;
  runExportRetentionIntegrityInspection?(): Promise<unknown>;
  exportRetentionEvaluations?(query: Parameters<typeof exportRetentionEvaluationReport>[1]):
    Promise<ReturnType<typeof exportRetentionEvaluationReport>>;
  exportRetentionEvaluationTrends?(query: Parameters<typeof exportRetentionEvaluationTrends>[1]):
    Promise<ReturnType<typeof exportRetentionEvaluationTrends>>;
  evaluateExportRetentionProfiles?(): Promise<ReturnType<typeof evaluateExportRetentionProfiles>['result']>;
  usageReport?(days: number): ReturnType<typeof usageRollupView>;
  operationsObservability?(windowMs: number): ReturnType<typeof operationsObservabilityView>;
  setOperationsPolicy?(policy: unknown): OperationsPolicy;
  capacityAlerts?(): CapacityReport;
  capacityCleanupMetrics?(): Promise<ReturnType<typeof capacityCleanupView>>;
  cleanupTemplateShares?(params: URLSearchParams): Promise<ReturnType<typeof templateShares>>;
  sharedCleanupTemplate?(shareId: string): Promise<ReturnType<typeof sharedTemplateQuery>>;
  cleanupTemplateShareStats?(params: URLSearchParams): Promise<ReturnType<typeof templateShareStats>>;
  recordCleanupTemplateShareAccess?(shareId: string, success: boolean): Promise<void>;
  updateCleanupTemplateShare?(input: Record<string, unknown>): Promise<TemplateShareResult | null>;
  updateCleanupEscalation?(input: Record<string, unknown>): Promise<ReturnType<typeof capacityCleanupView>['escalationPolicy'] | null>;
  capacityAlertAction?(action: CapacityAction, id: string, value?: unknown, expectedRevision?: number,
    identity?: CapacityRetryIdentity): Promise<CapacityReport & { replayed?: boolean }>;
  negotiationAudit?(query: URLSearchParams): ReturnType<typeof negotiationAuditView>;
  negotiationAuditArchive?(query: URLSearchParams): ReturnType<typeof negotiationAuditArchiveView>;
  exportNegotiationArchive?(query: URLSearchParams): ReturnType<typeof negotiationAuditArchiveExport>;
  recordNegotiationAudit?(report: NegotiationReport): void;
  sourceRedriveBudget?(sourceId?: string): ReturnType<typeof sourceRedriveBudgetView>;
  sourceRedriveReport?(params: URLSearchParams): ReturnType<typeof redriveReport>;
  redriveSubscriptions?(): ReturnType<typeof redriveSubscriptionView>;
  redriveAudit?(query: ReturnType<typeof redriveAuditQuery>): Promise<ReturnType<typeof redriveAuditPage>>;
  exportRedriveAudit?(query: ReturnType<typeof redriveAuditQuery>): ReturnType<typeof redriveAuditDownload>;
  recordRedactionAudit?(event: ReturnType<typeof redactionEvent>): Promise<void>;
  redrivePreviewData?(input: unknown, nowMs: number): ReturnType<typeof redrivePreviewData>;
  reviewRedriveMerge?(input: Record<string, unknown>): Promise<{
    plan: Awaited<ReturnType<typeof planRedriveMerge>>['plan'];
    stale: boolean;
    view: ReturnType<typeof redriveSubscriptionView> | null;
  }>;
  updateRedriveSubscriptions?(input: Record<string, unknown>): Promise<ReturnType<typeof redriveSubscriptionView>>;
  replaySourceDeadLetter?(id: number): ReturnType<typeof replaySourceDeadLetter>;
  smartGroups?(): SmartGroupsPolicy;
  setSmartGroups?(policy: SmartGroupsPolicy): void;
  stagedSyncStatus?(): ReturnType<StagedSync['status']>;
  stagedSyncHistory?(query: StagedSyncHistoryQuery): ReturnType<StagedSync['history']>;
  stagedSyncHistoryExport?(query: StagedSyncHistoryExportQuery): ReturnType<StagedSync['historyExport']>;
  resumableSyncSourceId?(): Promise<string | null>;
  syncSubscriptionResumable?(env: import('./types').Env, sub: Record<string, any>): ReturnType<ResumableSubscriptionSync['advance']>;
  resumableSyncCircuitRepairPreview?(sourceId: string): ReturnType<ResumableSubscriptionSync['circuitRepairPreview']>;
  repairResumableSyncCircuit?(sourceId: string, expectedStateSha256: string): ReturnType<ResumableSubscriptionSync['repairCircuit']>;
  discardResumableSyncSource?(sourceId: string): Promise<boolean>;
  enqueueStagedSync?(sub: Record<string, any>, value: string, userinfo?: string | null): ReturnType<StagedSync['enqueue']>;
  cancelStagedSync?(): ReturnType<StagedSync['cancel']>;
  createRecoveryDrill?(input: unknown, requestId?: unknown): ReturnType<typeof createRecoveryDrill>;
  confirmRecoveryDrill?(id: string, confirmed: unknown): ReturnType<typeof confirmRecoveryDrill>;
  getRecoveryDrill?(id: string): ReturnType<typeof getRecoveryDrill>;
  listRecoveryDrills?(query: RecoveryDrillListQuery): ReturnType<typeof listRecoveryDrills>;
  exportRecoveryDrillTimeline?(query: RecoveryDrillTimelineQuery): ReturnType<typeof exportRecoveryDrillTimeline>;
  advanceRecoveryDrill?(id: string, expectedNextStep?: number): ReturnType<typeof advanceRecoveryDrill>;
  distributionOrder?(): DistributionOrderPolicy;
  setDistributionOrder?(policy: DistributionOrderPolicy): void;
  retentionPolicy?(): RetentionPolicy;
  setRetentionPolicy?(policy: RetentionPolicy): Promise<void>;
  auditRetentionPolicy?(): ReturnType<typeof auditRetentionStatus>;
  verifyAuditRetentionHistory?(): Promise<AuditRetentionIntegrity>;
  auditRetentionHistory?(query: AuditRetentionHistoryQuery): Promise<ReturnType<typeof queryAuditRetentionHistory>>;
  exportAuditRetentionHistory?(query: AuditRetentionHistoryQuery, format: AuditRetentionHistoryExportFormat):
    Promise<Awaited<ReturnType<typeof exportAuditRetentionHistory>>>;
  auditRetentionRepairPreview?(): Promise<Awaited<ReturnType<typeof previewAuditRetentionLedgerRepair>>>;
  repairAuditRetentionLedger?(command: unknown): Promise<Pick<Awaited<ReturnType<typeof applyAuditRetentionLedgerRepair>>,
    'repaired' | 'expectedPolicyRevision' | 'fingerprint' | 'restoredEntries'>>;
  previewAuditRetentionPolicy?(maxAgeDays: number, horizonDays?: number): ReturnType<typeof previewAuditRetention>;
  updateAuditRetentionPolicy?(command: unknown): Promise<{ policy: AuditRetentionPolicy;
    status: ReturnType<typeof auditRetentionStatus>['status']; previousMaxAgeDays: number; maxAgeDays: number;
    entriesBeforeApply: number; expectedSequence: number; prunedEntries: number; retainedEntries: number; irreversible: boolean }>;
  alertSubscriptions?(): Promise<ReturnType<typeof readAlertSubscriptions>>;
  updateAlertSubscriptions?(command: unknown): Promise<ReturnType<typeof updateAlertSubscriptions> | null>;
  matchAlertSubscriptions?(events: AlertSubscriptionEvent[], recordAudit?: boolean): ReturnType<typeof matchAlertSubscriptions> & {
    audit?: { recorded: boolean; sequence?: number; degraded: boolean } };
  routeAlertChannels?(policy: AlertChannelPolicy, events: AlertChannelEvent[], persistState: boolean):
    Promise<ReturnType<typeof routeAlertChannels>>;
  alertSubscriptionMatchAudit?(query: AlertSubscriptionAuditQuery): ReturnType<typeof queryAlertSubscriptionMatchAudit>;
  exportAlertSubscriptionMatchAudit?(query: AlertSubscriptionAuditQuery, format: AlertSubscriptionAuditFormat):
    Promise<Awaited<ReturnType<typeof exportAlertSubscriptionMatchAudit>>>;
  previewRetentionCleanup?(): Promise<{ version: number; policy: RetentionPolicy; createdAt: number; digest: string; affectedNodes: number;
    removedSamples: number; rollbackBytes: number; expiresAt: number; scanned: number; complete: boolean }>;
  applyRetentionCleanup?(digest: string): Promise<{ changed: number; digest: string; expiresAt: number; scanned: number; complete: boolean }>;
  rollbackRetentionCleanup?(digest: string): Promise<{ rolledBack: number; digest: string }>;
  admitApiRequest?(method: string, path: string, owner: string): number;
  exportMetadataBackup?(): MetadataBackup;
  registerDeviceSession?(entry: DeviceSession): Promise<boolean>;
  checkDeviceSession?(userId: string, version: string, sid: string): Promise<boolean>;
  deviceSessions?(userId: string, version: string, currentSid?: string): Promise<DeviceSessionView[]>;
  revokeDeviceSession?(userId: string, version: string, sid: string): Promise<boolean>;
  restoreMetadataBackup?(metadata: MetadataBackup, expectedCurrent?: MetadataBackup): void;
  scoreSnapshots?(ids: string[]): ReturnType<typeof scoreSnapshotReport>;
  exportScoreSnapshotComparison?(query: ScoreSnapshotComparisonExportQuery): Promise<Awaited<ReturnType<typeof exportScoreSnapshotComparison>>>;
  previewScoreSnapshotRetention?(policy: unknown): ReturnType<typeof previewScoreSnapshotRetention>;
  applyScoreSnapshotRetention?(request: unknown): Promise<Pick<Awaited<ReturnType<typeof applyScoreSnapshotRetention>>,
    'applied' | 'changed' | 'removedSnapshots' | 'removedBy' | 'fingerprint'> & { retainedSnapshots: number }>;
  captureScoreSnapshots?(trends: ReturnType<typeof buildHealthTrends>): Pick<ReturnType<typeof captureScoreSnapshots>, 'captured' | 'skipped'>;
  syncWriteBudget?(): { remaining: number; limit: number };
  recordAdminAudit?(event: { action: string; status: number }): void;
  auditFilterPresets?(query?: AuditFilterPresetListQuery): Promise<ReturnType<typeof readAuditFilterPresets>>;
  auditFilterPresetStatistics?(query?: AuditFilterPresetStatisticsQuery): Promise<ReturnType<typeof auditFilterPresetStatistics>>;
  downloadAuditFilterPresetStatistics?(query: AuditFilterPresetStatisticsQuery): Promise<ReturnType<typeof auditFilterPresetStatisticsDownload>>;
  auditFilterPresetHistory?(id: string): Promise<ReturnType<typeof readAuditFilterPresetHistory>>;
  updateAuditFilterPresets?(command: unknown): Promise<ReturnType<typeof updateAuditFilterPresets> | null>;
  restoreAuditFilterPresetRevision?(command: unknown): Promise<ReturnType<typeof restoreAuditFilterPresetRevision> | null>;
  exportAuditFilterPresetBundle?(): Promise<ReturnType<typeof exportAuditFilterPresetBundle>>;
  downloadAuditFilterPresetBundle?(query: AuditFilterPresetBundleExportQuery): Promise<ReturnType<typeof auditFilterPresetBundleDownload>>;
  importAuditFilterPresetBundle?(command: unknown): Promise<ReturnType<typeof importAuditFilterPresetBundle>['result']>;
  auditFilterPresetShares?(query?: AuditFilterPresetShareListQuery): Promise<ReturnType<typeof auditFilterPresetShareListing>>;
  downloadAuditFilterPresetShareStatistics?(query: AuditFilterPresetShareStatisticsQuery): Promise<ReturnType<typeof auditFilterPresetShareStatisticsDownload>>;
  createAuditFilterPresetShare?(command: unknown): Promise<Awaited<ReturnType<typeof createAuditFilterPresetShare>>>;
  updateAuditFilterPresetShare?(command: unknown): Promise<AuditFilterPresetShareUpdateResult>;
  revokeAuditFilterPresetShare?(command: unknown): Promise<ReturnType<typeof revokeAuditFilterPresetShare>>;
  redeemAuditFilterPresetShare?(token: string): Promise<Awaited<ReturnType<typeof redeemAuditFilterPresetShare>>>;
  tokenPermissionTier?(id: string): string | undefined;
  setTokenPermissionTier?(id: string, tier: string): void;
  forgetTokenPermissionTier?(id: string): void;
  resetTokenPermissionTiers?(tokenIds: string[]): void;
  recordApiSecurityOutcome?(owner: string, status: number): void;
  adminAuditLog?(url: URL): Promise<Record<string, unknown>> | Record<string, unknown>;
  verifyAuditChain?(range?: AuditChainVerificationRange): Promise<AuditChainVerificationReport>;
  exportAdminAudit?(url: URL): Promise<ReturnType<typeof auditExport>> | ReturnType<typeof auditExport>;
  verifyAdminAuditEvidence?(): Promise<AuditExportEvidenceReport & { retentionPolicy: AuditRetentionPolicy & { retentionMs: number; degraded: boolean } }>;
  verifyAdminAuditEvidenceBatch?(input: unknown): Promise<ReturnType<typeof verifyAuditExportEvidenceBatch> & {
    retentionPolicy: AuditRetentionPolicy & { retentionMs: number; degraded: boolean }
  }>;
  recordAuditSigningRotationEvent?(event: Omit<SigningRotationEvent, 'id' | 'at'>): Promise<void>;
  auditSigningRotationReport?(query: SigningRotationReportQuery): Promise<ReturnType<typeof signingRotationReport>>;
  auditSigningRotationNotices?(): Promise<{ schedule: AuditSigningRotationNoticeSchedule | null; preview: unknown;
    notices: unknown[]; degraded: boolean }>;
  acknowledgeAuditSigningRotationNotice?(id: number): Promise<Record<string, unknown>>;
  auditExportTemplates?(): Promise<ReturnType<typeof readAuditExportTemplates>>;
  auditExportTemplateDiff?(id: string, fromRevision: number, toRevision: number): Promise<ReturnType<typeof diffAuditExportTemplateRevisions>>;
  auditExportTemplateRollback?(request: unknown): Promise<Awaited<ReturnType<typeof planAuditExportTemplateRollback>>['result']>;
  updateAuditExportTemplates?(command: unknown): Promise<ReturnType<typeof updateAuditExportTemplates> | null>;
  auditExportTemplateAudit?(query: AuditExportTemplateAuditQuery): Promise<ReturnType<typeof queryAuditExportTemplateAudit>>;
  exportAuditExportTemplateAudit?(query: AuditExportTemplateAuditQuery, format: AuditExportTemplateAuditFormat):
    Promise<Awaited<ReturnType<typeof exportAuditExportTemplateAudit>>>;
  executeAuditExportTemplate?(url: URL, requesterRole?: 'admin' | 'user'):
    Promise<ReturnType<typeof auditExport> & { templateId: string; templateRevision: number }>;
  exportAuditAlertHistory?(filters: AuditAlertHistoryExportFilters, format: 'json' | 'ndjson' | 'csv'):
    ReturnType<typeof auditAlertHistoryDownload>;
  auditTrends?(query: AuditTrendQuery): Promise<ReturnType<typeof auditTrendReport>>;
  downloadAuditTrends?(query: AuditTrendQuery, format: 'json' | 'ndjson' | 'csv'): Promise<ReturnType<typeof auditTrendDownload>>;
  auditTrendProfiles?(): Promise<ReturnType<typeof readAuditTrendProfiles>>;
  auditTrendProfileStatistics?(): Promise<ReturnType<typeof auditTrendProfileStatistics>>;
  auditTrendProfileBatchStatistics?(profileIds: string[] | null, days: number):
    Promise<ReturnType<typeof auditTrendProfileBatchStatistics>>;
  auditTrendProfileComparison?(query: AuditTrendProfileComparisonQuery):
    Promise<ReturnType<typeof auditTrendProfileComparison>>;
  auditTrendProfileComparisons?(query: AuditTrendComparisonListQuery):
    Promise<ReturnType<typeof listAuditTrendComparisons>>;
  manageAuditTrendComparisons?(command: unknown): Promise<ReturnType<typeof manageAuditTrendComparisons>>;
  updateAuditTrendProfiles?(command: unknown): Promise<ReturnType<typeof updateAuditTrendProfiles> | null>;
  healthReportProfiles?(query: HealthReportProfileListQuery): Promise<ReturnType<typeof filterHealthReportProfiles>>;
  updateHealthReportProfiles?(command: unknown): Promise<ReturnType<typeof updateHealthReportProfiles> | null>;
  sourceLabels?(ids: string[]): ReturnType<typeof sourceLabelsView>;
  setSourceLabels?(id: string, value: unknown, existingIds: string[]): void;
  forgetSourceLabels?(id: string): void;
  regionalProbes?(ids: string[]): ReturnType<typeof regionalProbeReport>;
  recordRegionalProbes?(batch: RegionalProbe[]): void;
  registerSignedLink?(claims: SignedSubscriptionClaims, tokenSha256: string, issuedAt: number): void;
  revokeSignedLink?(nonce: string): void;
  isSignedLinkActive?(claims: SignedSubscriptionClaims): boolean;
  previewSignedLinkRevocation?(tokenSha256: string): SignedLinkRevocationPreview;
  applySignedLinkRevocation?(tokenSha256: string, expectedRevision: number, expectedCount: number): SignedLinkRevocationResponse;
  evaluateHealthAlerts?(config: unknown, trends: ReturnType<typeof buildHealthTrends>): ReturnType<typeof evaluateHealthAlerts>['report'];
  evaluateHealthAlertsWithInbox?(config: unknown, trends: ReturnType<typeof buildHealthTrends>): Promise<ReturnType<typeof evaluateHealthAlerts>['report']>;
  previewHealthAlerts?(config: unknown, trends: ReturnType<typeof buildHealthTrends>): ReturnType<typeof previewHealthAlerts>;
  healthAlertInbox?(query: HealthAlertInboxQuery): Promise<ReturnType<typeof queryHealthAlertInbox>>;
  exportHealthAlertInbox?(query: HealthAlertInboxQuery, format: HealthAlertInboxExportFormat):
    Promise<ReturnType<typeof exportHealthAlertInbox>>;
  healthAlertInboxAudit?(query: HealthAlertInboxAuditQuery): Promise<ReturnType<typeof queryHealthAlertInboxAudit>>;
  exportHealthAlertInboxAudit?(query: HealthAlertInboxAuditQuery, format: HealthAlertInboxAuditFormat):
    Promise<ReturnType<typeof exportHealthAlertInboxAudit>>;
  healthAlertInboxIntegrity?(): Promise<ReturnType<typeof buildHealthAlertInboxIntegrityReport>>;
  updateHealthAlertInbox?(command: unknown): Promise<Awaited<ReturnType<typeof updateHealthAlertInbox>> | null>;
  dataWriteSerialized?: true;
  memo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T>;
  invalidate(key?: string): void;
  status(settings: Settings): Record<string, unknown>;
  recordSourceSync?(id: string, outcome: SourceSyncOutcome, counts?: SourceChangeCounts): void;
  sourceSyncHistory?(query: SourceSyncHistoryQuery): ReturnType<typeof import('./source-sync-history').querySourceSyncHistory>;
  sourceSyncHistoryExport?(query: SourceSyncHistoryExportQuery): ReturnType<typeof import('./source-sync-history').sourceSyncHistoryDownload>;
  sourceChanges?(): SourceChangeNotice[];
  probeDecisions?(): ProbeFairness['recent'];
  probeFairnessAudit?(): ReturnType<typeof probeFairnessAudit>;
  probeRecoveryReview?(params?: URLSearchParams): ReturnType<typeof probeRecoveryReviewView>;
  calibrationRollbackHistory?(params: URLSearchParams): ReturnType<typeof calibrationRollbackHistory>;
  calibrateReviewSensitivity?(): ReturnType<typeof calibrateReviewSensitivity>;
  updateProbeRecoveryReview?(input: Record<string, unknown>): Promise<boolean>;
  authorizeProbeRecovery?(decisionAt: number, cooldownUntil: number): Promise<ReturnType<typeof probeFairnessAudit>['weightRollback'] | null>;
  deliverSourceChanges?(): Promise<void>;
  forgetSourceSync?(id: string): void;
  sourceSyncStatus?(id: string): SourceSyncObservation & { scheduledAttemptAt: number | null; quotaPausedUntil: number };
  sourceGovernanceStatus?(id: string): { tier: 'trusted' | 'normal' | 'degraded' | 'probation' | 'suspended'; qualityWeight: number;
    intervalMultiplier: number; suspendedUntil: number | null; suspended: boolean; reliability: number | null;
    attempts: number; successes: number; failures: number; consecutiveFailures: number; consecutiveSuccesses: number;
    lastOutcomeAt: number | null; lastSuccessAt: number | null; suspensionCount: number };
  admitSourceMutation?(): number | null;
  reserveHealthQueue(count: number): Promise<void>;
  subscriptionDownload?(id: string, recordStatistics?: boolean, countGlobal?: boolean): Promise<Response | null>;
  recordSubscriptionDownload?(id: string): Promise<void>;
  recordDistributionOutcome?(outcome: 'served' | 'denied' | 'failed', format?: 'clash' | 'singbox' | 'base64' | 'links', transfer?: { bytes: number; notModified: boolean }): void;
}
