import { DurableObject } from 'cloudflare:workers';
import type { Env, Settings } from './types';
import { applicationFetch, cancelledRequestResponse, isApplicationRoute, preauthorizeApplicationRequest, prepareApplicationRequestBody, secureResponse } from './application';
import { ApplicationCache, CACHE_TTL_MS, D1UsageGuard, invalidateHealthViews, meteredDatabase, type Usage } from './cloud-runtime';
import { SubscriptionDownloads, type DownloadBudget } from './subscription-downloads';
import { normalizeSignedLinks, registerSignedLink, revokeSignedLink, isSignedLinkActive,
  previewSignedLinkRevocation, revokeSignedLinksForToken, SignedLinksStorageCorruptionError, type SignedLinksState } from './signed-link-state';
import { evaluateHealthAlerts, normalizeHealthAlertState, previewHealthAlerts, type HealthAlertState } from './health-alerts';
import { readAlertChannelState, readConfiguredAlertChannelPolicy,
  routeAlertChannels as planAlertChannels, type AlertChannelEvent } from './alert-channels-v2';
import { appendAuditLog, auditLogPage, normalizeAuditLog, AUDIT_MAX_ENTRIES, AUDIT_RETENTION_MS, type AuditLogState } from './audit-log';
import { auditRetentionDuration, auditRetentionStatus, previewAuditRetention, readAuditRetentionPolicy,
  updateAuditRetentionPolicy, DEFAULT_AUDIT_RETENTION_POLICY, type AuditRetentionPolicy } from './audit-retention';
import { sealAuditRetentionLedger, verifyAuditRetentionLedger } from './audit-retention-integrity';
import { appendAuditRetentionHistory, exportAuditRetentionHistory, queryAuditRetentionHistory,
  type AuditRetentionHistoryQuery } from './audit-retention-history';
import { applyAuditRetentionLedgerRepair, createAuditRetentionLedgerCheckpoint, previewAuditRetentionLedgerRepair } from './audit-retention-repair';
import { appendAuditExportTemplateAudit, exportAuditExportTemplateAudit, queryAuditExportTemplateAudit,
  type AuditExportTemplateAuditQuery } from './audit-export-template-audit';
import { exportScoreSnapshotComparison } from './score-snapshot-export';
import { matchAlertSubscriptions, readAlertSubscriptions, updateAlertSubscriptions,
  type AlertSubscriptionEvent, type AlertSubscriptionsState } from './alert-subscriptions';
import { appendAlertSubscriptionMatchAudit, exportAlertSubscriptionMatchAudit, queryAlertSubscriptionMatchAudit,
  readAlertSubscriptionAudit, type AlertSubscriptionAuditState } from './alert-subscription-audit';
import { applyAuditFilterPreset, auditFilterPresetBundleDownload, exportAuditFilterPresetBundle as exportPresetsBundle,
  auditFilterPresetStatistics, auditFilterPresetStatisticsDownload, filterAuditFilterPresets, importAuditFilterPresetBundle as importPresetsBundle,
  readAuditFilterPresets, readAuditFilterPresetHistory, restoreAuditFilterPresetRevision, updateAuditFilterPresets,
  type AuditFilterPresetListQuery, type AuditFilterPresetStatisticsQuery } from './audit-filter-presets';
import { auditFilterPresetShareListing, auditFilterPresetShareStatisticsDownload, createAuditFilterPresetShare,
  redeemAuditFilterPresetShare, revokeAuditFilterPresetShare, updateAuditFilterPresetShareCommand } from './audit-filter-preset-shares';
import { auditExportTemplateExecutionUrl, diffAuditExportTemplateRevisions, readAuditExportTemplates,
  planAuditExportTemplateRollback, resolveAuditExportTemplate, updateAuditExportTemplates } from './audit-export-templates';
import { appendAuditAlertHistory, queryAuditAlertHistory, readAuditAlertHistory, type AuditAlertHistoryQuery,
  type AuditAlertHistoryState } from './audit-alert-history';
import { exportHealthAlertInbox, exportHealthAlertInboxAudit, queryHealthAlertInbox, queryHealthAlertInboxAudit,
  readHealthAlertInbox, recordHealthAlertInboxEvaluation, updateHealthAlertInbox, type HealthAlertInboxQuery } from './health-alert-inbox';
import { buildHealthAlertInboxIntegrityReport } from './health-alert-inbox-integrity';
import { auditAlertHistoryDownload, type AuditAlertHistoryExportFilters } from './audit-alert-history-export';
import { normalizeSourceLabels, setSourceLabels, pruneSourceLabels, sourceLabelsView, type SourceLabelsState } from './source-labels';
import { normalizeRegionalProbes, applyRegionalProbes, regionalProbeReport, type RegionalProbesState } from './regional-probes';
import { validateMetadataBackup } from './metadata-backup';
import { applyBackupComparisonEvidence, exportBackupComparisonEvidence, exportBackupComparisonEvidenceAttestation,
  previewBackupComparisonEvidence,
  queryVerifiedBackupComparisonEvidence, readBackupComparisonEvidence, verifyBackupComparisonEvidenceIntegrity } from './backup-comparison-evidence';
import { auditExport } from './audit-export';
import { canonicalApiRequest } from './api-version';
import { normalizeSmartGroupsPolicy, type SmartGroupsPolicy } from './smart-groups';
import { normalizeExportTemplatePolicy, type ExportTemplatePolicy } from './export-templates';
import { normalizeConfigHistory, recordConfigChange, rollbackConfig, configHistoryView, type ConfigHistory, type ConfigPolicyBundle } from './config-history';
import { appendConfigRollbackAudit, configRollbackAuditExport, configRollbackAuditView, normalizeConfigRollbackAudit,
  type ConfigRollbackAuditState } from './config-rollback-audit';
import { readExportValidationRules, updateExportValidationRules } from './export-validation-rules';
import { appendExportRuleAudit, exportRuleAuditDownload, exportRuleAuditView, type ExportRuleAuditAction,
  readExportRuleAudit, type ExportRuleAuditReason } from './export-rule-audit';
import { appendExportValidationStatistic, exportValidationStatistics, readExportValidationStatistics } from './export-validation-statistics';
import { appendExportExecutionHistory, exportExecutionHistoryDownload, exportExecutionHistoryView } from './export-execution-history';
import { manageExportExecutionHistory } from './export-history-management';
import { evaluateExportRetentionProfiles, exportRetentionEvaluationReport, exportRetentionEvaluationTrends, nextExportRetentionEvaluationAt,
  readExportRetentionEvaluations, readExportRetentionProfiles, updateExportRetentionProfiles,
  type ExportRetentionEvaluationState, type ExportRetentionProfileState } from './export-retention-profiles';
import { appendExportRetentionProfileHistory, queryExportRetentionProfileHistory,
  rollbackExportRetentionProfileVersion } from './export-retention-profile-history';
import { applyExportRetentionProfileImport, exportRetentionProfileBundle, inspectExportRetentionProfileBundle,
  previewExportRetentionProfileImport } from './export-retention-profile-bundles';
import { alertActionEventCode, alertActionEventDetails, applyExportRetentionAlertAction,
  previewExportRetentionAlertAction, readExportRetentionAlertActionState, retentionAlertIncidentKey } from './export-retention-alert-actions';
import { advanceExportRetentionEvaluationAlerts, readExportRetentionAlertState, recordExportRetentionEvaluationFailure } from './export-retention-alerts';
import { exportExportRetentionAudit, queryExportRetentionAudit } from './export-retention-audit';
import { previewExportRetentionAlertStrategy, readExportRetentionAlertStrategies, strategySelections,
  updateExportRetentionAlertStrategies, type ExportRetentionAlertStrategyState } from './export-retention-alert-strategies';
import { applyExportRetentionIntegrityLeaseRecovery, claimExportRetentionIntegrityInspection,
  nextExportRetentionIntegrityInspectionAt, previewExportRetentionIntegrityLeaseRecovery,
  readExportRetentionIntegrityScheduler, updateExportRetentionIntegrityScheduler,
  type ExportRetentionIntegritySchedulerState } from './export-retention-integrity-scheduler';
import { exportExportRetentionIntegrityReport, queryExportRetentionIntegrityReport } from './export-retention-integrity-report';
import { normalizeUsageRollup, recordUsageSnapshot, usageRollupView, type UsageRollup } from './usage-rollup';
import { normalizeNodeTagPolicy, type NodeTagPolicy } from './node-tag-rules';
import { auditAlertPolicyDefaults, evaluateAuditAlerts, normalizeAuditAlertSuppression, validateAuditAlertPolicy,
  type AuditAlertPolicy, type AuditAlertSuppression } from './audit-alerts';
import { compareConfigSnapshots } from './config-snapshot-diff';
import { StagedSync } from './staged-sync';
import { ResumableSubscriptionSync } from './resumable-subscription-sync';
import { advanceRecoveryDrill, confirmRecoveryDrill, createRecoveryDrill, getRecoveryDrill,
  exportRecoveryDrillTimeline, listRecoveryDrills, type RecoveryDrillStore } from './recovery-plan';
import { normalizeDistributionOrderPolicy, type DistributionOrderPolicy } from './distribution-order';
import { applyRetentionHistoryPlan, createRetentionHistoryPlan, normalizeRetentionPolicy, pruneRetainedMetadata,
  retentionPlanView, RETENTION_BATCH_SIZE, RETENTION_SCAN_INTERVAL_MS, rollbackRetentionHistoryPlan,
  type RetentionHistoryPlan, type RetentionPolicy } from './retention-policy';
import { admitApiRequest, apiRateLimitView, normalizeApiRateLimits, type ApiRateLimitState } from './api-rate-limits';
import { apiRateLimitReportTrends, captureApiRateLimitReport, exportApiRateLimitReports, queryApiRateLimitReports,
  type ApiRateLimitReportFormat, type ApiRateLimitReportQuery, type ApiRateLimitReportTrendQuery } from './api-rate-limit-reports';
import { apiRateLimitAlertEscalationReport, evaluateApiRateLimitAlerts, parseApiRateLimitAlertHistoryQuery,
  queryApiRateLimitAlertHistory,
  readApiRateLimitAlertConfig, readApiRateLimitAlertState, updateApiRateLimitAlertConfig } from './api-rate-limit-alerts';
import { apiRateLimitSilenceAuditReport, queryApiRateLimitSilenceAudit, readApiRateLimitSilenceAudit,
  recordApiRateLimitSilenceChanges, type ApiRateLimitSilenceAuditQuery, type ApiRateLimitSilenceAuditReportQuery }
  from './api-rate-limit-alert-silence-audit';
import { apiRateLimitAlertReportSubscriptionsView, deliverApiRateLimitAlertReports,
  nextApiRateLimitAlertReportSubscriptionAt, queryApiRateLimitAlertReportDeliveryAudit, readApiRateLimitAlertReportSubscriptions,
  updateApiRateLimitAlertReportSubscriptions, type ApiRateLimitAlertReportSubscriptions,
  type ApiRateLimitAlertReportSubscriptionQuery } from './api-rate-limit-alert-report-subscriptions';
import { apiRateLimitAlertDeliveryRetryView, readApiRateLimitAlertDeliveryRetryState,
  recordApiRateLimitAlertDeliveryFailure, recordApiRateLimitAlertDeliverySuccess,
  updateApiRateLimitAlertDeliveryRetryPolicy, type ApiRateLimitAlertDeliveryRetryState } from './api-rate-limit-alert-delivery-retry';
import { completeApiRateLimitAlertDeliveryDeadLetterRetry, discardApiRateLimitAlertDeliveryDeadLetter,
  parseApiRateLimitAlertDeliveryDeadLetterQuery, queryApiRateLimitAlertDeliveryDeadLetterAudit,
  queryApiRateLimitAlertDeliveryDeadLetters, readApiRateLimitAlertDeliveryDeadLetters,
  recordApiRateLimitAlertDeliveryDeadLetter, requestApiRateLimitAlertDeliveryDeadLetterRetry } from './api-rate-limit-alert-delivery-dead-letters';
import { apiRateLimitAlertReportGroupPermissionsView, canReadApiRateLimitAlertReportGroup,
  queryApiRateLimitAlertReportGroupPermissionAudit, readApiRateLimitAlertReportGroupPermissionState,
  updateApiRateLimitAlertReportGroupPermission } from './api-rate-limit-alert-report-group-permissions';
import { verifyAuditExportEvidence, verifyAuditExportEvidenceBatch } from './audit-export-evidence';
import { appendSigningRotationAudit, signingRotationReport, type SigningRotationEvent, type SigningRotationReportQuery } from './audit-signing-rotation';
import { acknowledgeAuditSigningRotationNotice, claimAuditSigningRotationNotices,
  enqueueAuditSigningRotationNotices, previewAuditSigningRotationNotices,
  readAuditSigningRotationNoticeSchedule, readAuditSigningRotationNoticeState,
  settleAuditSigningRotationNotice, type AuditSigningRotationNoticeSchedule, type AuditSigningRotationNoticeState }
  from './audit-signing-rotation-notices';
import { evaluateScoreSnapshotDeltaAlerts, normalizeScoreSnapshotDeltaAlertState, readScoreSnapshotDeltaAlertRules,
  updateScoreSnapshotDeltaAlertRules } from './score-snapshot-delta-alerts';
import { normalizeDeviceSessions, registerSession, checkSession, listSessions, revokeSession, type DeviceSession } from './device-sessions';
import { applyScoreSnapshotRetention, captureScoreSnapshots, normalizeScoreSnapshots, previewScoreSnapshotRetention,
  scoreSnapshotReport, type ScoreSnapshotsState } from './score-explanations';
import { isSmallJsonPost, prepareSmallJsonRequest } from './request-body';
import { invalidateSchedulerInventory, normalizeSchedulerState, reserveHealthQueue,
  extendQuotaPause, isValidSchedulerTimestamp, runScheduledStep, safeAlarmTimestamp, schedulerAlarmRepairAt,
  type SchedulerState } from './scheduler';
import { FREE_HEALTH_DAILY_WRITES, getFreePolicy, nextUtcDay } from './free-policy';
import { AppSignal, json, PublicError, sha256 } from './util';
import { admitSourceMutation, forgetSourceSync, normalizeSyncObservations, recordSourceSync, sourceSyncObservation,
  type SyncObservationsState } from './sync-observations';
import { appendSourceSyncHistory, emptySourceSyncHistory, hasLegacySourceSyncObservations, querySourceSyncHistory,
  readSourceSyncHistory, SourceSyncHistoryStorageCorruptionError, sourceSyncHistoryDownload,
  type SourceSyncHistoryExportQuery, type SourceSyncHistoryQuery, type SourceSyncHistoryState } from './source-sync-history';
import { forgetSourceGovernance, normalizeSourceGovernance, recordSourceGovernance, sourceGovernanceProfile,
  type SourceGovernanceState } from './source-governance';
import { normalizeTokenTier } from './token-permissions';
import { admitSecurityPrincipal, normalizeApiSecurityState, recordApiSecurityOutcome, type ApiSecurityState } from './api-security-anomalies';
import { appendChainedAuditEntry, AUDIT_CHAIN_GENESIS, hashAuditEntry, verifyAuditChain, verifyAuditChainRange,
  type ChainedAuditEntry } from './audit-chain';
import { normalizeOperationsState, normalizeOperationsPolicy, operationsObservabilityView, recordOperationObservation,
  type OperationsState } from './operations-observability';
import { deliverSourceChanges, replaySourceDeadLetter, sourceRedriveBudgetView } from './source-change-delivery';
import { normalizeRedriveHistory, pruneRedriveHistory, recordRedriveBatch, redriveReport, type RedriveHistory,
  type RedriveResultBatch } from './redrive-history';
import { deliverRedriveReports, nextSubscriptionAt, normalizeRedriveSubscriptions, planRedriveMerge, redrivePreviewData, redriveSubscriptionView,
  removeRedriveSubscriptions, updateRedriveSubscriptions, type RedriveSubscriptions } from './redrive-subscriptions';
import { appendRedriveAudit, redriveAuditDownload, redriveAuditKeys, redriveAuditPage, resolutionEvent } from './redrive-audit';
import { auditTrendDownload, auditTrendReport, type AuditTrendQuery } from './audit-trends';
import { auditTrendProfileBatchStatistics, auditTrendProfileStatistics, readAuditTrendProfiles,
  updateAuditTrendProfiles } from './audit-trend-profiles';
import { auditTrendProfileComparison } from './audit-trend-profile-comparison';
import { findAuditTrendComparison, listAuditTrendComparisons, manageAuditTrendComparisons,
  type AuditTrendComparisonListQuery } from './audit-trend-comparison-management';
import { filterHealthReportProfiles, updateHealthReportProfiles } from './health-report-profiles';
import { appendImportStatistic, importStatisticsDownload, importStatisticsView, manageImportStatistics } from './import-statistics';
import { recordTemplateShareAccess, sharedTemplateQuery, templateShareStats, templateShares, updateTemplateShares } from './cleanup-template-shares';
import { applyCapacityAction, capacityAlertView, capacityLimits, normalizeCapacityAlertState, type CapacityAction, type CapacityAlertState } from './capacity-alerts';
import { advanceCleanupEscalation, CAPACITY_CLEANUP_METRICS, CAPACITY_RETRY_INDEX, capacityCleanupView,
  cleanupAlarmAt, cleanupEscalationAt, cleanupFailed, updateCleanupEscalation,
  logCleanupTransitions, nextCapacityExpiry, normalizeCapacityCleanup, prepareCapacityRetry, pruneCapacityRetries,
  type CapacityCleanupMetrics, type CapacityRetryIdentity } from './capacity-retries';
import { authorizeProbeRecovery, normalizeProbeFairness, probeFairnessAudit } from './probe-fairness';
import { calibrateReviewSensitivity, calibrationRollbackHistory, normalizeProbeRecoveryReviews, observeProbeRecovery, probeRecoveryReviewView, recordProbeRecoveryReview,
  runReviewCalibration, updateProbeRecoveryTags, updateReviewSensitivity, type ProbeRecoveryReviews } from './probe-recovery-review';
import { negotiationAuditArchiveExport, negotiationAuditArchiveView, negotiationAuditView, normalizeNegotiationAudit,
  pruneNegotiationAudit, recordNegotiation, type NegotiationAuditState } from './export-negotiation-audit';

const AUTHENTICATION_QUEUE_LIMIT = 4;
const SMALL_BODY_REQUEST_LIMIT = 4;
const BUFFERED_BODY_REQUEST_LIMIT = 1;
const RETENTION_ROLLBACK_TTL_MS = 24 * 60 * 60_000;
const AUDIT_CHAIN_MAX_ENTRIES = 4096;
const CLEANUP_TEMPLATE_SHARES = 'cleanup-template-shares';
const CLEANUP_TEMPLATE_SHARE_STATS = 'cleanup-template-share-stats';
const EXPORT_VALIDATION_RULES = 'export-validation-rules';
const EXPORT_VALIDATION_RULE_AUDIT = 'export-validation-rule-audit';
const AUDIT_FILTER_PRESETS = 'audit-filter-presets';
const AUDIT_EXPORT_TEMPLATES = 'audit-export-templates';
const AUDIT_ALERT_HISTORY = 'audit-alert-history';
const HEALTH_ALERT_INBOX = 'health-alert-inbox';
const AUDIT_RETENTION_POLICY = 'audit-retention-policy';
const AUDIT_RETENTION_HISTORY = 'audit-retention-history';
const AUDIT_RETENTION_CHECKSUM = 'audit-retention-history-sha256';
const AUDIT_RETENTION_CHECKPOINT = 'audit-retention-history-checkpoint';
const AUDIT_EXPORT_TEMPLATE_AUDIT = 'audit-export-template-audit';
const AUDIT_SIGNING_ROTATION = 'audit-export-signing-rotation';
const API_RATE_LIMIT_REPORTS = 'api-rate-limit-reports';
const API_RATE_LIMIT_ALERT_CONFIG = 'api-rate-limit-alert-config';
const API_RATE_LIMIT_ALERT_STATE = 'api-rate-limit-alert-state';
const API_RATE_LIMIT_ALERT_SILENCE_AUDIT = 'api-rate-limit-alert-silence-audit';
const API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS = 'api-rate-limit-alert-report-subscriptions';
const API_RATE_LIMIT_ALERT_DELIVERY_RETRY = 'api-rate-limit-alert-delivery-retry';
const API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS = 'api-rate-limit-alert-delivery-dead-letters';
const API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS = 'api-rate-limit-alert-report-group-permissions';
const AUDIT_SIGNING_ROTATION_NOTICES = 'audit-export-signing-rotation-notices';
const SCORE_SNAPSHOT_DELTA_ALERT_RULES = 'score-snapshot-delta-alert-rules';
const SCORE_SNAPSHOT_DELTA_ALERT_STATE = 'score-snapshot-delta-alert-state';
const ALERT_SUBSCRIPTION_MATCH_AUDIT = 'alert-subscription-match-audit';
const ALERT_CHANNEL_ROUTING_STATE = 'alert-channel-routing-state';
const EXPORT_RETENTION_ALERT_STATE = 'export-retention-alert-state';
const EXPORT_RETENTION_ALERT_ACTIONS = 'export-retention-alert-actions';
const EXPORT_RETENTION_ALERT_STRATEGIES = 'export-retention-alert-strategies';
const EXPORT_RETENTION_INTEGRITY_SCHEDULER = 'export-retention-integrity-scheduler';
const AUDIT_FILTER_PRESET_SHARES = 'audit-filter-preset-shares';
const AUDIT_TREND_PROFILES = 'audit-trend-profiles';
const AUDIT_TREND_COMPARISONS = 'audit-trend-comparisons';
const HEALTH_REPORT_PROFILES = 'health-report-profiles';
const EXPORT_VALIDATION_STATISTICS = 'export-validation-statistics';
const EXPORT_EXECUTION_HISTORY = 'export-execution-history';
const EXPORT_RETENTION_PROFILES = 'export-retention-profiles';
const EXPORT_RETENTION_PROFILE_HISTORY = 'export-retention-profile-history';
const EXPORT_RETENTION_EVALUATIONS = 'export-retention-evaluations';
const BACKUP_COMPARISON_EVIDENCE = 'backup-comparison-evidence';
const BACKUP_COMPARISON_EVIDENCE_CHAIN = 'backup-comparison-evidence-chain';
const BACKUP_COMPARISON_EVIDENCE_HEAD = 'backup-comparison-evidence-head';
const BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER = 'backup-comparison-evidence-chain-marker';
const IMPORT_STATISTICS = 'import-statistics';

function exportRuleAuditFailure(error: PublicError): ExportRuleAuditReason {
  if (error.message.includes('版本冲突')) return 'revision_conflict';
  if (error.message.includes('存储损坏')) return 'storage_corrupt';
  if (error.message.includes('没有任何变更') || error.message.includes('已经启用') || error.message.includes('已经停用')) return 'no_change';
  return 'invalid_request';
}

function exportRuleCommandAction(command: unknown): ExportRuleAuditAction {
  if (!command || typeof command !== 'object' || Array.isArray(command)) return 'invalid';
  const action = (command as Record<string, unknown>).action;
  return ['create', 'update', 'enable', 'disable', 'delete'].includes(String(action))
    ? action as ExportRuleAuditAction : 'invalid';
}

function exportRuleCommandId(command: unknown): string | null {
  if (!command || typeof command !== 'object' || Array.isArray(command)) return null;
  const id = (command as Record<string, unknown>).id;
  return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null;
}

function retainedAuditChainMatches(chain: ChainedAuditEntry[], auditLog: AuditLogState, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS) {
  const offset = chain.length - auditLog.entries.length;
  if (offset < 0) return false;
  const expiredBefore = nowMs - retentionMs;
  for (let index = 0; index < offset; index++) {
    const at = Date.parse(chain[index]?.at);
    if (auditLog.entries.length < AUDIT_MAX_ENTRIES && (!Number.isFinite(at) || at > expiredBefore)) return false;
  }
  return auditLog.entries.every((entry, index) => {
    const chained = chain[offset + index];
    return chained && chained.id === entry.id && chained.action === entry.action && chained.status === entry.status &&
      chained.at === entry.at && chained.actor === entry.actor && chained.outcome === entry.outcome;
  });
}

function retainedAuditChainRangeMatches(chain: ChainedAuditEntry[], auditLog: AuditLogState,
  fromIndex: number, throughIndex: number, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS) {
  const offset = chain.length - auditLog.entries.length;
  if (offset < 0) return false;
  const expiredBefore = nowMs - retentionMs;
  for (let index = fromIndex; index <= throughIndex; index++) {
    const auditIndex = index - offset;
    if (auditIndex < 0) {
      const at = Date.parse(chain[index]?.at);
      if (auditLog.entries.length < AUDIT_MAX_ENTRIES && (!Number.isFinite(at) || at > expiredBefore)) return false;
      continue;
    }
    const entry = auditLog.entries[auditIndex];
    const chained = chain[index];
    if (!entry || !chained || chained.id !== entry.id || chained.action !== entry.action || chained.status !== entry.status ||
        chained.at !== entry.at || chained.actor !== entry.actor || chained.outcome !== entry.outcome) return false;
  }
  return true;
}

interface StoredRetentionPlan {
  plan: RetentionHistoryPlan;
  stage: 'preview' | 'scheduled-pending' | 'applying' | 'applied' | 'rolled-back';
  createdAt: number;
  expiresAt: number;
  cursorBefore: string;
  cursorAfter: string;
  complete: boolean;
  scanned: number;
}
const authenticationPaths = new Set([
  '/api/login', '/api/register', '/api/setup', '/api/me/password', '/api/users/create', '/api/users/password',
]);
const essentialPaths = new Set(['/api/login', '/api/logout', '/api/users/password', '/api/me/password', '/api/me/sessions/revoke-all',
  '/api/me/sessions', '/api/me/sessions/revoke',
  '/api/setup', '/api/me', '/api/panel/status', '/api/security/summary', '/api/security/revoke-sessions',
  '/api/tokens/delete', '/api/subscription-requests/review', '/api/ops/capacity-alerts', '/api/ops/capacity-alerts/idempotency/cleanup']);

function discardUnreadBody(request: Request): void {
  const body = request.body;
  if (!body || body.locked) return;
  try { void body.cancel().catch(() => {}); } catch {}
}

export class SubHubCoordinator extends DurableObject<Env> {
  private ready: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private scheduler!: SchedulerState;
  private syncObservations!: SyncObservationsState;
  private sourceSyncHistory!: SourceSyncHistoryState;
  private sourceSyncHistoryDegraded = false;
  private redriveHistory!: RedriveHistory;
  private savedRedriveHistory?: RedriveHistory;
  private subscriptions!: RedriveSubscriptions;
  private savedSubscriptions?: RedriveSubscriptions;
  private subscriptionRetryAt = 0;
  private nextDeliveryAt = 0;
  private capacityExpiry = Infinity;
  private capacityCleanup!: CapacityCleanupMetrics;
  private escalationRetryAt = 0;
  private guard!: D1UsageGuard;
  private application!: Env;
  private cache = new ApplicationCache();
  private savedScheduler = '';
  private savedProbeFairness = '';
  private recoveryReviews!: ProbeRecoveryReviews;
  private savedRecoveryReviews?: ProbeRecoveryReviews;
  private calibrationRetryAt = 0;
  private savedUsage = '';
  private downloads!: SubscriptionDownloads;
  private resumableSync!: ResumableSubscriptionSync;
  private savedDownloadBudget = '';
  private savedSyncObservations = '';
  private savedSourceSyncHistory = '';
  private sourceGovernance!: SourceGovernanceState;
  private savedSourceGovernance = '';
  private tokenPermissionTiers: Record<string, string> = {};
  private savedTokenPermissionTiers = '';
  private securityState!: ApiSecurityState;
  private savedApiSecurity = '';
  private operationsState!: OperationsState;
  private savedOperationsState!: OperationsState;
  private capacityState!: CapacityAlertState;
  private savedCapacityState = '';
  private negotiationAudit!: NegotiationAuditState;
  private savedNegotiationAudit?: NegotiationAuditState;
  private signedLinks!: SignedLinksState;
  private signedLinksDegraded = false;
  private healthAlerts!: HealthAlertState;
  private savedSignedLinks = '';
  private savedHealthAlerts = '';
  private auditLog!: AuditLogState;
  private savedAuditLog = '';
  private auditPersistence: Promise<void> = Promise.resolve();
  private auditPendingWrite: Promise<void> = Promise.resolve();
  private queuedAuditLog = '';
  private auditChainEntries: ChainedAuditEntry[] = [];
  private auditChainAnchor = AUDIT_CHAIN_GENESIS;
  private auditChainHead = AUDIT_CHAIN_GENESIS;
  private auditChainHealthy = true;
  private auditRetentionPolicy: AuditRetentionPolicy = { ...DEFAULT_AUDIT_RETENTION_POLICY };
  private auditRetentionPolicyDegraded = false;
  private alertSubscriptions!: AlertSubscriptionsState;
  private alertSubscriptionsDegraded = false;
  private alertSubscriptionMatchAudit!: AlertSubscriptionAuditState;
  private alertSubscriptionMatchAuditDegraded = false;
  private savedAlertSubscriptionMatchAudit?: AlertSubscriptionAuditState;
  private sourceLabelState!: SourceLabelsState;
  private regionalState!: RegionalProbesState;
  private savedSourceLabels = '';
  private savedRegionalProbes = '';
  private scoreSnapshots!: ScoreSnapshotsState;
  private savedScoreSnapshots = '';
  private deviceSessionState: DeviceSession[] = [];
  private savedDeviceSessions = '';
  private staged!: StagedSync;
  private orderPolicy!: DistributionOrderPolicy;
  private retention: RetentionPolicy = { mode: 'standard' };
  private cleanupState = { nextAt: 0, cursor: '', metadataAt: 0 };
  private rateLimits!: ApiRateLimitState;
  private savedExtra = '';
  private groupPolicy!: SmartGroupsPolicy;
  private templatePolicy!: ExportTemplatePolicy;
  private policyHistory!: ConfigHistory;
  private configRollbackAudits!: ConfigRollbackAuditState;
  private savedConfigRollbackAudits = '';
  private usageHistory!: UsageRollup;
  private savedHistory = '';
  private savedUsageHistory = '';
  private nodeTagPolicy!: NodeTagPolicy;
  private auditAlertPolicy!: AuditAlertPolicy;
  private auditAlertSuppression!: AuditAlertSuppression;
  private savedAuditAlertSuppression = '';
  private auditAlertHistory!: AuditAlertHistoryState;
  private savedAuditAlertHistory = '';
  private auditAlertHistoryDegraded = false;
  private auditAlertActiveKeys = new Set<string>();
  private savedAuditAlertActiveKeys = '';
  private savedRateLimits = '';
  private rateLimitAlertReportSubscriptions!: ApiRateLimitAlertReportSubscriptions;
  private rateLimitAlertDeliveryRetry!: ApiRateLimitAlertDeliveryRetryState;
  private rateLimitAlertDeliveryRetryDegraded = false;
  private exportRetentionProfiles!: ExportRetentionProfileState;
  private exportRetentionProfilesDegraded = false;
  private exportRetentionEvaluations!: ExportRetentionEvaluationState;
  private exportRetentionEvaluationsDegraded = false;
  private exportRetentionAlertStrategies!: ExportRetentionAlertStrategyState;
  private exportRetentionAlertStrategiesDegraded = false;
  private exportRetentionIntegrityScheduler!: ExportRetentionIntegritySchedulerState;
  private exportRetentionIntegritySchedulerDegraded = false;
  private retentionEvaluationRequestedAt = Number.POSITIVE_INFINITY;
  private retentionEvaluationRetryAt = Number.POSITIVE_INFINITY;
  private rotationNoticeSchedule: AuditSigningRotationNoticeSchedule | null = null;
  private rotationNoticeConfigDegraded = false;
  private rotationNoticeState!: AuditSigningRotationNoticeState;
  private rotationNoticeDegraded = false;
  private rotationNoticeRetryAt = Infinity;
  private authenticationPending = 0;
  private smallBodyPending = 0;
  private bufferedBodyPending = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (env.AUDIT_EXPORT_SIGNING_ROTATION_SCHEDULE) {
      try {
        this.rotationNoticeSchedule = readAuditSigningRotationNoticeSchedule(env.AUDIT_EXPORT_SIGNING_ROTATION_SCHEDULE);
      } catch {
        this.rotationNoticeConfigDegraded = true;
      }
    }
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get<unknown>(['usage', 'scheduler', 'probe-fairness', 'probe-source-ledger', 'download-budget',
        'sync-observations', 'source-sync-history', 'redrive-history', 'source-governance', 'token-permission-tiers', 'api-security-anomalies', 'signed-links',
        'health-alerts', 'audit-log', 'audit-chain', 'audit-chain-head', 'audit-chain-initialized', AUDIT_RETENTION_POLICY,
        'alert-subscriptions', ALERT_SUBSCRIPTION_MATCH_AUDIT,
        'source-labels', 'regional-probes',
        'score-snapshots', 'device-sessions', 'backend-policies', 'api-rate-limits', API_RATE_LIMIT_ALERT_CONFIG,
        API_RATE_LIMIT_ALERT_STATE, API_RATE_LIMIT_ALERT_SILENCE_AUDIT, API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS,
        API_RATE_LIMIT_ALERT_DELIVERY_RETRY, API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS,
        API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS, AUDIT_SIGNING_ROTATION_NOTICES,
        'config-history', 'usage-history', 'audit-alert-suppression',
        AUDIT_ALERT_HISTORY, 'audit-alert-active', EXPORT_RETENTION_ALERT_ACTIONS, EXPORT_RETENTION_ALERT_STRATEGIES,
        EXPORT_RETENTION_INTEGRITY_SCHEDULER,
        'retention-pending-plan', 'operation-observations', 'capacity-alerts', CAPACITY_RETRY_INDEX, CAPACITY_CLEANUP_METRICS,
        'probe-recovery-reviews', 'redrive-subscriptions', 'export-negotiation-audit', 'export-negotiation-archive', 'config-rollback-audit',
        CLEANUP_TEMPLATE_SHARE_STATS, EXPORT_VALIDATION_RULES, AUDIT_FILTER_PRESETS, AUDIT_FILTER_PRESET_SHARES,
        AUDIT_TREND_PROFILES, HEALTH_REPORT_PROFILES, EXPORT_EXECUTION_HISTORY, EXPORT_RETENTION_PROFILES,
        EXPORT_RETENTION_EVALUATIONS]);
      const retentionProfiles = readExportRetentionProfiles(stored.get(EXPORT_RETENTION_PROFILES));
      this.exportRetentionProfiles = retentionProfiles.state;
      this.exportRetentionProfilesDegraded = retentionProfiles.degraded;
      const retentionEvaluations = readExportRetentionEvaluations(stored.get(EXPORT_RETENTION_EVALUATIONS));
      this.exportRetentionEvaluations = retentionEvaluations.state;
      this.exportRetentionEvaluationsDegraded = retentionEvaluations.degraded;
      const retentionStrategies = readExportRetentionAlertStrategies(stored.get(EXPORT_RETENTION_ALERT_STRATEGIES));
      this.exportRetentionAlertStrategies = retentionStrategies.state;
      this.exportRetentionAlertStrategiesDegraded = retentionStrategies.degraded;
      const integrityScheduler = readExportRetentionIntegrityScheduler(stored.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER));
      this.exportRetentionIntegrityScheduler = integrityScheduler.state;
      this.exportRetentionIntegritySchedulerDegraded = integrityScheduler.degraded;
      this.capacityExpiry = nextCapacityExpiry(stored.get(CAPACITY_RETRY_INDEX));
      this.capacityCleanup = normalizeCapacityCleanup(stored.get(CAPACITY_CLEANUP_METRICS));
      const reviews = stored.get('probe-recovery-reviews');
      this.recoveryReviews = normalizeProbeRecoveryReviews(reviews);
      if (reviews === undefined || JSON.stringify(reviews) === JSON.stringify(this.recoveryReviews)) this.savedRecoveryReviews = this.recoveryReviews;
      const subscriptions = stored.get('redrive-subscriptions');
      this.subscriptions = normalizeRedriveSubscriptions(subscriptions);
      if (subscriptions === undefined || JSON.stringify(subscriptions) === JSON.stringify(this.subscriptions)) this.savedSubscriptions = this.subscriptions;
      this.operationsState = normalizeOperationsState(stored.get('operation-observations'), isApplicationRoute);
      this.savedOperationsState = this.operationsState;
      this.capacityState = normalizeCapacityAlertState(stored.get('capacity-alerts'));
      this.savedCapacityState = JSON.stringify(stored.get('capacity-alerts') ?? this.capacityState);
      const storedNegotiations = stored.get('export-negotiation-audit');
      const storedArchive = stored.get('export-negotiation-archive');
      const active = storedNegotiations && typeof storedNegotiations === 'object' ? storedNegotiations : { version: 1, sequence: 0, entries: [] };
      this.negotiationAudit = normalizeNegotiationAudit(storedArchive === undefined ? active : { ...active, archive: storedArchive });
      const { archive, ...normalizedActive } = this.negotiationAudit;
      if ((storedNegotiations === undefined && !archive || JSON.stringify(storedNegotiations) === JSON.stringify(normalizedActive)) &&
          JSON.stringify(storedArchive ?? []) === JSON.stringify(archive ?? [])) {
        this.savedNegotiationAudit = this.negotiationAudit;
      }
      this.policyHistory = normalizeConfigHistory(stored.get('config-history'));
      this.usageHistory = normalizeUsageRollup(stored.get('usage-history'));
      this.savedHistory = JSON.stringify(this.policyHistory);
      this.savedUsageHistory = JSON.stringify(this.usageHistory);
      this.scoreSnapshots = normalizeScoreSnapshots(stored.get('score-snapshots'), Date.now(), Number.MAX_SAFE_INTEGER);
      this.savedScoreSnapshots = JSON.stringify(this.scoreSnapshots);
      this.deviceSessionState = normalizeDeviceSessions(stored.get('device-sessions'));
      this.savedDeviceSessions = JSON.stringify(this.deviceSessionState);
      const extra = stored.get('backend-policies') as Record<string, unknown> | undefined;
      this.orderPolicy = normalizeDistributionOrderPolicy(extra?.distributionOrder);
      this.groupPolicy = normalizeSmartGroupsPolicy(extra?.smartGroups);
      this.templatePolicy = normalizeExportTemplatePolicy(extra?.exportTemplate);
      this.nodeTagPolicy = normalizeNodeTagPolicy(extra?.nodeTags);
      this.auditAlertPolicy = validateAuditAlertPolicy(extra?.auditAlerts ?? auditAlertPolicyDefaults());
      this.auditAlertSuppression = normalizeAuditAlertSuppression(stored.get('audit-alert-suppression'));
      this.savedAuditAlertSuppression = JSON.stringify(this.auditAlertSuppression);
      const historyRead = readAuditAlertHistory(stored.get(AUDIT_ALERT_HISTORY));
      this.auditAlertHistory = historyRead.state;
      this.auditAlertHistoryDegraded = historyRead.degraded;
      this.savedAuditAlertHistory = JSON.stringify(historyRead.degraded ? stored.get(AUDIT_ALERT_HISTORY) : historyRead.state);
      const storedActiveKeys = stored.get('audit-alert-active');
      if (Array.isArray(storedActiveKeys) && storedActiveKeys.length <= 11 && storedActiveKeys.every(value =>
        typeof value === 'string' && /^(?:REPEATED_ADMIN_FAILURES|REPEATED_DESTRUCTIVE_OPERATIONS|FAILED_RATE_SPIKE|ACTION_FAILURE_THRESHOLD)(?::[A-Za-z0-9_-]{1,32})?$/.test(value))) {
        this.auditAlertActiveKeys = new Set(storedActiveKeys as string[]);
      }
      this.savedAuditAlertActiveKeys = JSON.stringify([...this.auditAlertActiveKeys].sort());
      try { this.retention = normalizeRetentionPolicy(extra?.retention); } catch {}
      const cleanup = extra?.cleanup as typeof this.cleanupState | undefined;
      if (cleanup && Number.isSafeInteger(cleanup.nextAt) && cleanup.nextAt >= 0 && Number.isSafeInteger(cleanup.metadataAt) &&
          cleanup.metadataAt >= 0 && typeof cleanup.cursor === 'string' && /^[\w-]{0,128}$/.test(cleanup.cursor)) this.cleanupState = cleanup;
      this.rateLimits = normalizeApiRateLimits(stored.get('api-rate-limits'));
      this.savedRateLimits = JSON.stringify(this.rateLimits);
      this.rateLimitAlertReportSubscriptions = readApiRateLimitAlertReportSubscriptions(
        stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS)).state;
      const deliveryRetry = readApiRateLimitAlertDeliveryRetryState(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY));
      this.rateLimitAlertDeliveryRetry = deliveryRetry.state;
      this.rateLimitAlertDeliveryRetryDegraded = deliveryRetry.degraded;
      const rotationNotices = readAuditSigningRotationNoticeState(stored.get(AUDIT_SIGNING_ROTATION_NOTICES));
      this.rotationNoticeState = rotationNotices.state;
      this.rotationNoticeDegraded = rotationNotices.degraded;
      if (rotationNotices.degraded) this.rotationNoticeRetryAt = Date.now() + 60_000;
      if (this.rotationNoticeSchedule && !this.rotationNoticeConfigDegraded && !this.rotationNoticeDegraded) {
        await this.reconcileAuditSigningRotationNotices(Date.now()).catch(() => console.error('audit_rotation_notice_reconcile_failed'));
      }
      this.staged = new StagedSync({
        get: async <Value>(key: string) => (await ctx.storage.get<Value>([key])).get(key) as Value | undefined,
        put: values => ctx.storage.put(values), delete: keys => ctx.storage.delete(keys),
      });
      this.resumableSync = new ResumableSubscriptionSync({
        get: async <Value>(key: string) => (await ctx.storage.get<Value>([key])).get(key) as Value | undefined,
        put: values => ctx.storage.put(values), delete: keys => ctx.storage.delete(keys),
      });
      this.sourceLabelState = normalizeSourceLabels(stored.get('source-labels'));
      this.regionalState = normalizeRegionalProbes(stored.get('regional-probes'));
      const auditRetentionRead = readAuditRetentionPolicy(stored.get(AUDIT_RETENTION_POLICY));
      this.auditRetentionPolicy = auditRetentionRead.policy;
      this.auditRetentionPolicyDegraded = auditRetentionRead.degraded;
      const alertSubscriptionsRead = readAlertSubscriptions(stored.get('alert-subscriptions'));
      this.alertSubscriptions = alertSubscriptionsRead.state;
      this.alertSubscriptionsDegraded = alertSubscriptionsRead.degraded;
      const subscriptionAuditRead = readAlertSubscriptionAudit(stored.get(ALERT_SUBSCRIPTION_MATCH_AUDIT));
      this.alertSubscriptionMatchAudit = subscriptionAuditRead.state;
      this.alertSubscriptionMatchAuditDegraded = subscriptionAuditRead.degraded;
      this.savedAlertSubscriptionMatchAudit = subscriptionAuditRead.state;
      this.auditLog = normalizeAuditLog(stored.get('audit-log'), Date.now(),
        auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
      this.configRollbackAudits = normalizeConfigRollbackAudit(stored.get('config-rollback-audit'));
      this.savedConfigRollbackAudits = JSON.stringify(this.configRollbackAudits);
      const lastRecoveryAuditId = this.recoveryReviews.entries.at(-1)?.auditId ?? 0;
      this.auditLog.sequence = Math.max(this.auditLog.sequence, lastRecoveryAuditId);
      const storedChain = stored.get('audit-chain') as { anchor?: unknown; entries?: unknown } | undefined;
      const expectedHead = stored.get('audit-chain-head');
      if (storedChain && typeof storedChain.anchor === 'string' && Array.isArray(storedChain.entries) &&
          typeof expectedHead === 'string' && /^[a-f0-9]{64}$/.test(expectedHead)) {
        this.auditChainAnchor = storedChain.anchor;
        this.auditChainEntries = storedChain.entries as ChainedAuditEntry[];
        this.auditChainHead = expectedHead;
        this.auditChainHealthy = await verifyAuditChain(this.auditChainEntries, expectedHead, this.auditChainAnchor) &&
          this.auditChainEntries.length <= AUDIT_CHAIN_MAX_ENTRIES &&
          retainedAuditChainMatches(this.auditChainEntries, this.auditLog, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        if (this.auditChainHealthy) {
          if (!this.auditLog.entries.length) {
            this.auditChainAnchor = this.auditChainEntries.at(-1)?.hash ?? this.auditChainAnchor;
            this.auditChainEntries = [];
          }
          await ctx.storage.put({ 'audit-chain': { anchor: this.auditChainAnchor, entries: this.auditChainEntries },
            'audit-chain-head': this.auditChainHead, 'audit-chain-initialized': true });
        }
      } else if (storedChain || expectedHead !== undefined || stored.get('audit-chain-initialized') === true) {
        this.auditChainHealthy = false;
      } else {
        for (const entry of this.auditLog.entries) {
          const chained = await appendChainedAuditEntry(this.auditChainEntries, entry, this.auditChainAnchor);
          this.auditChainEntries.push(chained);
        }
        this.auditChainHead = this.auditChainEntries.at(-1)?.hash ?? AUDIT_CHAIN_GENESIS;
        await ctx.storage.put({ 'audit-chain': { anchor: this.auditChainAnchor, entries: this.auditChainEntries },
          'audit-chain-head': this.auditChainHead, 'audit-chain-initialized': true });
      }
      const tokenTiers = stored.get('token-permission-tiers');
      if (tokenTiers && typeof tokenTiers === 'object' && !Array.isArray(tokenTiers)) {
        this.tokenPermissionTiers = Object.fromEntries(Object.entries(tokenTiers as Record<string, unknown>)
          .filter(([id]) => /^[\w-]{1,128}$/.test(id))
          .map(([id, tier]) => [id, tier === 'basic' || tier === 'standard' || tier === 'full' ? tier : 'basic']));
      }
      this.securityState = normalizeApiSecurityState(stored.get('api-security-anomalies'));
      this.savedTokenPermissionTiers = JSON.stringify(this.tokenPermissionTiers);
      this.savedApiSecurity = JSON.stringify(this.securityState);
      try {
        this.signedLinks = normalizeSignedLinks(stored.get('signed-links'));
        this.savedSignedLinks = stored.has('signed-links') ? JSON.stringify(stored.get('signed-links')) : JSON.stringify(this.signedLinks);
      } catch (error) {
        if (!(error instanceof SignedLinksStorageCorruptionError)) throw error;
        this.signedLinks = normalizeSignedLinks(undefined);
        this.signedLinksDegraded = true;
      }
      this.healthAlerts = normalizeHealthAlertState(stored.get('health-alerts'));
      this.savedHealthAlerts = JSON.stringify(this.healthAlerts);
      const persistedScheduler = stored.get('scheduler') as SchedulerState | undefined;
      this.scheduler = normalizeSchedulerState(stored.has('scheduler') ? persistedScheduler ?? {} : undefined);
      const fairness = stored.get('probe-fairness');
      if (persistedScheduler?.version === 1 && !this.scheduler.probeFairness && fairness && typeof fairness === 'object') {
        this.scheduler.probeFairness = normalizeProbeFairness({ ...fairness, sourceLedger: stored.get('probe-source-ledger') }, Date.now());
        this.savedProbeFairness = JSON.stringify(this.scheduler.probeFairness);
      }
      this.guard = new D1UsageGuard(stored.get('usage') as Usage | undefined, Date.now, () => capacityLimits(this.capacityState));
      this.syncObservations = normalizeSyncObservations(stored.get('sync-observations'));
      const storedSyncHistory = stored.get('source-sync-history');
      try {
        const legacyCoverageUnknown = storedSyncHistory === undefined && hasLegacySourceSyncObservations(stored.get('sync-observations'));
        this.sourceSyncHistory = readSourceSyncHistory(storedSyncHistory, legacyCoverageUnknown);
        this.savedSourceSyncHistory = legacyCoverageUnknown ? '' : JSON.stringify(this.sourceSyncHistory);
      } catch (error) {
        if (!(error instanceof SourceSyncHistoryStorageCorruptionError)) throw error;
        this.sourceSyncHistory = emptySourceSyncHistory();
        this.sourceSyncHistoryDegraded = true;
        this.savedSourceSyncHistory = '';
      }
      const history = stored.get('redrive-history');
      this.redriveHistory = normalizeRedriveHistory(history);
      if (history === undefined || JSON.stringify(history) === JSON.stringify(this.redriveHistory)) this.savedRedriveHistory = this.redriveHistory;
      this.sourceGovernance = normalizeSourceGovernance(stored.get('source-governance'));
      if (stored.has('source-governance')) this.savedSourceGovernance = JSON.stringify(this.sourceGovernance);
      if (stored.has('scheduler')) this.savedScheduler = JSON.stringify(stored.get('scheduler'));
      if (stored.has('usage')) this.savedUsage = JSON.stringify(stored.get('usage'));
      if (stored.has('download-budget')) this.savedDownloadBudget = JSON.stringify(stored.get('download-budget'));
      if (stored.has('sync-observations')) this.savedSyncObservations = JSON.stringify(stored.get('sync-observations'));
      if (stored.has('scheduler')) {
        const alarm = await ctx.storage.getAlarm();
        const repaired = schedulerAlarmRepairAt(this.scheduler, alarm);
        if (repaired !== null) await ctx.storage.setAlarm(repaired);
      }
      const stagedStatus = await this.staged.status();
      const pendingRetention = stored.get('retention-pending-plan') as StoredRetentionPlan | undefined;
      const startupAlarm = stagedStatus.active && stagedStatus.job?.nextAt
        ? stagedStatus.job.nextAt : pendingRetention?.stage === 'scheduled-pending' || pendingRetention?.stage === 'applying'
          ? Date.now() + 1000 : this.cleanupState.nextAt > 0 ? this.cleanupState.nextAt : null;
      const nextStartupAlarm = Math.min(startupAlarm ?? Infinity, this.maintenanceAt());
      if (Number.isFinite(nextStartupAlarm)) {
        const alarm = await ctx.storage.getAlarm();
        if (alarm === null || alarm > nextStartupAlarm) await ctx.storage.setAlarm(safeAlarmTimestamp(nextStartupAlarm));
      }
      const database = meteredDatabase(env.DB, this.guard);
      const recoveryDrillStore: RecoveryDrillStore = {
        get: async <Value>(key: string) => (await ctx.storage.get<Value>([key])).get(key) as Value | undefined,
        list: options => ctx.storage.list<unknown>(options),
        put: values => ctx.storage.put(values),
        delete: keys => ctx.storage.delete(keys),
        transaction: work => ctx.storage.transaction(transaction => work({
          get: async <Value>(key: string) => await transaction.get<Value>(key),
          list: options => transaction.list<unknown>(options),
          put: values => transaction.put(values),
          delete: keys => transaction.delete(keys),
        })),
      };
      this.downloads = new SubscriptionDownloads(async (id, count, at) => {
        await database.prepare('UPDATE tokens SET hits=hits+?,last_hit=? WHERE id=?').bind(count, at, id).run();
      }, () => this.guard.view().rows_written < capacityLimits(this.capacityState).rows_written - 5_000,
      stored.get('download-budget') as DownloadBudget | undefined);
      this.application = { ...env, DB: database, CLOUD: {
        previewBackupComparisonEvidence: async report => {
          const stored = await ctx.storage.get<unknown>([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
            BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]);
          return (await previewBackupComparisonEvidence(stored.get(BACKUP_COMPARISON_EVIDENCE), report, Date.now(), {
            chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN), head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD),
            marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER),
          })).plan;
        },
        applyBackupComparisonEvidence: async (report, command) => {
          const result = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
              BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER, ALERT_CHANNEL_ROUTING_STATE]);
            const current = stored.get(BACKUP_COMPARISON_EVIDENCE);
            const sealInput = { chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN),
              head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD), marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER) };
            const candidate = command && typeof command === 'object' && !Array.isArray(command)
              ? command as Record<string, unknown> : {};
            const entry = candidate.entry && typeof candidate.entry === 'object' && !Array.isArray(candidate.entry)
              ? candidate.entry as Record<string, unknown> : {};
            const before = readBackupComparisonEvidence(current);
            if (before.degraded) throw new PublicError('备份比较证据状态损坏，拒绝覆盖');
            if (!Number.isSafeInteger(candidate.expectedRevision) || before.state.revision !== candidate.expectedRevision) {
              throw new PublicError('备份比较证据版本冲突，请重新预览');
            }
            if (Number.isSafeInteger(entry.at) && Number(entry.at) >= 0 && Number(entry.at) <= 8_640_000_000_000_000) {
              const expected = await previewBackupComparisonEvidence(current, report, Number(entry.at), sealInput);
              if (expected.plan.fingerprint !== candidate.fingerprint ||
                  JSON.stringify(expected.plan.entry) !== JSON.stringify(entry)) {
                throw new PublicError('备份比较证据预览已变更，请重新预览');
              }
            }
            const update = await applyBackupComparisonEvidence(current, command, Date.now(), sealInput);
            const routingState = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), Date.now());
            if (routingState.degraded) throw new PublicError('告警渠道状态存储损坏，拒绝覆盖');
            const previous = before.state.entries.at(-1) ?? null;
            const details = { evidenceSequence: update.entry.sequence, evidenceAnomaly: 'change_spike' as const,
              addedCount: update.entry.summary.totals.added, removedCount: update.entry.summary.totals.removed,
              changedCount: update.entry.summary.totals.changed, integrityFailures: update.entry.summary.integrityFailures,
              bytesDelta: update.entry.trend.bytesDelta ?? 0 };
            const events: AlertChannelEvent[] = update.entry.anomalies.map(anomaly => ({
              code: 'BACKUP_COMPARISON_ANOMALY', fingerprint: undefined,
              details: { ...details, evidenceAnomaly: anomaly },
            }));
            for (const anomaly of previous?.anomalies ?? []) if (!update.entry.anomalies.includes(anomaly)) {
              events.push({ code: 'BACKUP_COMPARISON_RECOVERED', details: { ...details, evidenceAnomaly: anomaly,
                resolvedCode: 'BACKUP_COMPARISON_ANOMALY' } });
            }
            const routedEvents = await Promise.all(events.map(async event => ({ ...event,
              fingerprint: await sha256(`backup-comparison:${event.code}:${event.details?.evidenceAnomaly ?? 'unknown'}`) })));
            const routing = planAlertChannels(this.readRetentionAlertPolicy(), routedEvents, routingState.state, Date.now());
            await transaction.put({ [BACKUP_COMPARISON_EVIDENCE]: update.state,
              [BACKUP_COMPARISON_EVIDENCE_CHAIN]: update.chain,
              [BACKUP_COMPARISON_EVIDENCE_HEAD]: update.head,
              [BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]: update.marker,
              ...(JSON.stringify(routing.state) === JSON.stringify(routingState.state) ? {} :
                { [ALERT_CHANNEL_ROUTING_STATE]: routing.state }) });
            return { entry: update.entry, channelRouting: { enabled: routing.enabled, notifications: routing.notifications,
              routes: routing.routes.map(route => ({ code: route.code, action: route.action, details: route.details })) } };
          });
          return result;
        },
        backupComparisonEvidence: async query => {
          const stored = await ctx.storage.get<unknown>([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
            BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]);
          return queryVerifiedBackupComparisonEvidence(stored.get(BACKUP_COMPARISON_EVIDENCE), {
            chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN), head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD),
            marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER),
          }, query);
        },
        downloadBackupComparisonEvidence: async (query, format) => {
          const stored = await ctx.storage.get<unknown>([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
            BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]);
          return exportBackupComparisonEvidence(stored.get(BACKUP_COMPARISON_EVIDENCE), query, format, Date.now(), {
            chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN), head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD),
            marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER),
          });
        },
        downloadBackupComparisonEvidenceAttestation: async () => {
          const stored = await ctx.storage.get<unknown>([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
            BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]);
          return exportBackupComparisonEvidenceAttestation(stored.get(BACKUP_COMPARISON_EVIDENCE), {
            chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN), head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD),
            marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER),
          });
        },
        backupComparisonEvidenceIntegrity: async () => {
          const stored = await ctx.storage.get<unknown>([BACKUP_COMPARISON_EVIDENCE, BACKUP_COMPARISON_EVIDENCE_CHAIN,
            BACKUP_COMPARISON_EVIDENCE_HEAD, BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER]);
          return verifyBackupComparisonEvidenceIntegrity(stored.get(BACKUP_COMPARISON_EVIDENCE), {
            chain: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN), head: stored.get(BACKUP_COMPARISON_EVIDENCE_HEAD),
            marker: stored.get(BACKUP_COMPARISON_EVIDENCE_CHAIN_MARKER),
          });
        },
        createRecoveryDrill: (input, requestId) => createRecoveryDrill(recoveryDrillStore, input, requestId),
        confirmRecoveryDrill: (id, confirmed) => confirmRecoveryDrill(recoveryDrillStore, id, confirmed),
        getRecoveryDrill: id => getRecoveryDrill(recoveryDrillStore, id),
        listRecoveryDrills: query => listRecoveryDrills(recoveryDrillStore, query),
        exportRecoveryDrillTimeline: query => exportRecoveryDrillTimeline(recoveryDrillStore, query),
        advanceRecoveryDrill: (id, expectedNextStep) => advanceRecoveryDrill(recoveryDrillStore, id, Date.now(), expectedNextStep),
        stagedSyncStatus: () => this.staged.status(),
        stagedSyncHistory: query => this.staged.history(query),
        stagedSyncHistoryExport: query => this.staged.historyExport(query),
        resumableSyncSourceId: async () => {
          await this.resumableSync.discardExpired();
          const stored = await ctx.storage.get<unknown>(['remote-sync:job']);
          const job = stored.get('remote-sync:job') as { sourceId?: unknown; expiresAt?: unknown; phase?: unknown } | undefined;
          return typeof job?.sourceId === 'string' && Number.isSafeInteger(job.expiresAt) && Number(job.expiresAt) > Date.now() &&
            ['fetching', 'committing'].includes(String(job.phase)) ? job.sourceId : null;
        },
        syncSubscriptionResumable: (env, sub) => this.resumableSync.advance(env, sub),
        resumableSyncCircuitRepairPreview: sourceId => this.resumableSync.circuitRepairPreview(sourceId),
        repairResumableSyncCircuit: (sourceId, expectedStateSha256) => this.resumableSync.repairCircuit(sourceId, expectedStateSha256),
        discardResumableSyncSource: sourceId => this.resumableSync.discardSource(sourceId),
        enqueueStagedSync: async (sub, value, userinfo) => {
          const result = await this.staged.enqueue(sub, value, userinfo);
          await this.ensureAlarm(Date.now() + 1000, true);
          return result;
        },
        cancelStagedSync: () => this.staged.cancel(),
        distributionOrder: () => structuredClone(this.orderPolicy),
        exportTemplate: () => structuredClone(this.templatePolicy),
        setExportTemplate: policy => this.changePolicies({ ...this.policyBundle(), exportTemplate: policy }),
        configHistory: () => configHistoryView(this.policyHistory),
        configRollbackAudit: query => configRollbackAuditView(this.configRollbackAudits, query),
        exportConfigRollbackAudit: query => configRollbackAuditExport(this.configRollbackAudits, query),
        exportValidationRules: async () => readExportValidationRules(await ctx.storage.get(EXPORT_VALIDATION_RULES)),
        updateExportValidationRules: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const rulesInput = await transaction.get(EXPORT_VALIDATION_RULES);
            const before = readExportValidationRules(rulesInput);
            const auditInput = await transaction.get(EXPORT_VALIDATION_RULE_AUDIT);
            const audit = readExportRuleAudit(auditInput);
            if (audit.degraded) return { change: null, error: '导出规则审计存储损坏，拒绝写入' };
            const action = exportRuleCommandAction(command);
            const ruleId = exportRuleCommandId(command);
            const stateRevisionBefore = before.state.revision;
            const ruleRevisionBefore = ruleId ? before.state.rules.find(rule => rule.id === ruleId)?.revision ?? null : null;
            try {
              const change = updateExportValidationRules(rulesInput, command);
              if (!change) {
                const nextAudit = appendExportRuleAudit(auditInput, { action, status: 'rejected', ruleId,
                  stateRevisionBefore, stateRevisionAfter: null, ruleRevisionBefore, ruleRevisionAfter: null, reason: 'not_found' });
                await transaction.put({ [EXPORT_VALIDATION_RULE_AUDIT]: nextAudit });
                return { change: null, error: null };
              }
              const nextAudit = appendExportRuleAudit(auditInput, { action: change.result.action, status: 'success', ruleId,
                stateRevisionBefore, stateRevisionAfter: change.state.revision, ruleRevisionBefore,
                ruleRevisionAfter: change.result.action === 'delete' ? null : change.result.rule.revision });
              await transaction.put({ [EXPORT_VALIDATION_RULES]: change.state, [EXPORT_VALIDATION_RULE_AUDIT]: nextAudit });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              const nextAudit = appendExportRuleAudit(auditInput, { action, status: 'rejected', ruleId,
                stateRevisionBefore, stateRevisionAfter: null, ruleRevisionBefore, ruleRevisionAfter: null,
                reason: exportRuleAuditFailure(error) });
              await transaction.put({ [EXPORT_VALIDATION_RULE_AUDIT]: nextAudit });
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        exportValidationRuleAudit: async query => exportRuleAuditView(await ctx.storage.get(EXPORT_VALIDATION_RULE_AUDIT), query),
        downloadExportValidationRuleAudit: async query => exportRuleAuditDownload(await ctx.storage.get(EXPORT_VALIDATION_RULE_AUDIT), query),
        exportValidationStatistics: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_VALIDATION_STATISTICS]);
          return exportValidationStatistics(stored.get(EXPORT_VALIDATION_STATISTICS), query);
        },
        recordExportValidationStatistic: async event => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(EXPORT_VALIDATION_STATISTICS);
          const next = appendExportValidationStatistic(current, event);
          if (next.degraded || !next.appended) return false;
          await transaction.put({ [EXPORT_VALIDATION_STATISTICS]: next.state });
          return true;
        }),
        importStatistics: async query => importStatisticsView(await ctx.storage.get(IMPORT_STATISTICS), query),
        downloadImportStatistics: async query => importStatisticsDownload(await ctx.storage.get(IMPORT_STATISTICS), query),
        recordImportStatistic: async event => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(IMPORT_STATISTICS);
          const next = appendImportStatistic(current, event);
          if (next.degraded || !next.appended) return false;
          await transaction.put({ [IMPORT_STATISTICS]: next.state });
          return true;
        }),
        manageImportStatistics: async command => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(IMPORT_STATISTICS);
          const change = await manageImportStatistics(current, command);
          if (change.changed) await transaction.put({ [IMPORT_STATISTICS]: change.state });
          return change.result;
        }),
        exportExecutionHistory: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_EXECUTION_HISTORY]);
          return exportExecutionHistoryView(stored.get(EXPORT_EXECUTION_HISTORY), query);
        },
        downloadExportExecutionHistory: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_EXECUTION_HISTORY]);
          return exportExecutionHistoryDownload(stored.get(EXPORT_EXECUTION_HISTORY), query);
        },
        recordExportExecutionHistory: async event => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(EXPORT_EXECUTION_HISTORY);
          const next = appendExportExecutionHistory(current, event);
          if (next.degraded || !next.appended) return false;
          await transaction.put({ [EXPORT_EXECUTION_HISTORY]: next.state });
          return true;
        }),
        manageExportExecutionHistory: async command => ctx.storage.transaction(async transaction => {
          const storedState = await transaction.get([EXPORT_EXECUTION_HISTORY, EXPORT_RETENTION_PROFILES]);
          const change = await manageExportExecutionHistory(storedState.get(EXPORT_EXECUTION_HISTORY), command, Date.now(),
            storedState.get(EXPORT_RETENTION_PROFILES));
          if (change.changed) await transaction.put({ [EXPORT_EXECUTION_HISTORY]: change.state });
          return change.result;
        }),
        exportRetentionProfiles: async () => {
          const storedState = await ctx.storage.get<unknown>([EXPORT_RETENTION_PROFILES]);
          const read = readExportRetentionProfiles(storedState.get(EXPORT_RETENTION_PROFILES));
          if (read.degraded) throw new PublicError('导出历史保留档案存储损坏，拒绝读取');
          return { state: read.state, degraded: false };
        },
        exportRetentionProfileHistory: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_PROFILES, EXPORT_RETENTION_PROFILE_HISTORY]);
          return queryExportRetentionProfileHistory(stored.get(EXPORT_RETENTION_PROFILES),
            stored.get(EXPORT_RETENTION_PROFILE_HISTORY), query);
        },
        rollbackExportRetentionProfileVersion: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([EXPORT_RETENTION_PROFILES, EXPORT_RETENTION_PROFILE_HISTORY]);
            const update = rollbackExportRetentionProfileVersion(stored.get(EXPORT_RETENTION_PROFILES),
              stored.get(EXPORT_RETENTION_PROFILE_HISTORY), command);
            await transaction.put({ [EXPORT_RETENTION_PROFILES]: update.state,
              [EXPORT_RETENTION_PROFILE_HISTORY]: update.historyState });
            return update;
          });
          this.exportRetentionProfiles = change.state;
          this.exportRetentionProfilesDegraded = false;
          this.retentionEvaluationRequestedAt = Date.now() + 1000;
          await this.ensureAlarm(this.retentionEvaluationRequestedAt, true);
          return change.result;
        },
        downloadExportRetentionProfileBundle: async () => {
          const storedState = await ctx.storage.get<unknown>([EXPORT_RETENTION_PROFILES]);
          return exportRetentionProfileBundle(storedState.get(EXPORT_RETENTION_PROFILES));
        },
        inspectExportRetentionProfileBundle: async input => inspectExportRetentionProfileBundle(input),
        exportRetentionAlertStrategies: async () => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_ALERT_STRATEGIES]);
          const read = readExportRetentionAlertStrategies(stored.get(EXPORT_RETENTION_ALERT_STRATEGIES));
          if (read.degraded) throw new PublicError('导出历史评估告警策略存储损坏，拒绝读取');
          return { state: read.state, degraded: false };
        },
        manageExportRetentionAlertStrategies: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(EXPORT_RETENTION_ALERT_STRATEGIES);
            const update = updateExportRetentionAlertStrategies(current, command);
            if (update.changed) await transaction.put({ [EXPORT_RETENTION_ALERT_STRATEGIES]: update.state });
            return update;
          });
          this.exportRetentionAlertStrategies = change.state;
          this.exportRetentionAlertStrategiesDegraded = false;
          return change.result;
        },
        exportRetentionAlertAudit: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_ALERT_ACTIONS]);
          return queryExportRetentionAudit(stored.get(EXPORT_RETENTION_ALERT_ACTIONS), query,
            this.retentionIntegritySnapshot());
        },
        downloadExportRetentionAlertAudit: async (query, format) => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_ALERT_ACTIONS]);
          return exportExportRetentionAudit(stored.get(EXPORT_RETENTION_ALERT_ACTIONS), query, format,
            this.retentionIntegritySnapshot());
        },
        manageExportRetentionProfiles: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([EXPORT_RETENTION_PROFILES, EXPORT_RETENTION_PROFILE_HISTORY]);
            const current = stored.get(EXPORT_RETENTION_PROFILES);
            const update = updateExportRetentionProfiles(current, command);
            const history = update.changed ? appendExportRetentionProfileHistory(stored.get(EXPORT_RETENTION_PROFILE_HISTORY),
              current, update.state, update.result.action) : null;
            if (update.changed && history) await transaction.put({ [EXPORT_RETENTION_PROFILES]: update.state,
              [EXPORT_RETENTION_PROFILE_HISTORY]: history.state });
            return update;
          });
          if (change.changed) {
            this.exportRetentionProfiles = change.state;
            this.exportRetentionProfilesDegraded = false;
            this.retentionEvaluationRequestedAt = Date.now() + 1000;
            await this.ensureAlarm(this.retentionEvaluationRequestedAt, true);
          }
          return change.result;
        },
        manageExportRetentionProfileImport: async command => {
          const applying = !!command && typeof command === 'object' && !Array.isArray(command) &&
            (command as { action?: unknown }).action === 'apply';
          const change = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([EXPORT_RETENTION_PROFILES, EXPORT_RETENTION_PROFILE_HISTORY]);
            const current = stored.get(EXPORT_RETENTION_PROFILES);
            if (!applying) return { action: 'preview' as const,
              result: await previewExportRetentionProfileImport(current, command) };
            const update = await applyExportRetentionProfileImport(current, command);
            const history = update.changed ? appendExportRetentionProfileHistory(stored.get(EXPORT_RETENTION_PROFILE_HISTORY),
              current, update.state, 'import') : null;
            if (update.changed && history) await transaction.put({ [EXPORT_RETENTION_PROFILES]: update.state,
              [EXPORT_RETENTION_PROFILE_HISTORY]: history.state });
            return { action: 'apply' as const, ...update };
          });
          if (change.action === 'apply' && change.changed) {
            this.exportRetentionProfiles = change.state;
            this.exportRetentionProfilesDegraded = false;
            this.retentionEvaluationRequestedAt = Date.now() + 1000;
            await this.ensureAlarm(this.retentionEvaluationRequestedAt, true);
          }
          return change.result;
        },
        manageExportRetentionAlertAction: async command => {
          const applying = !!command && typeof command === 'object' && !Array.isArray(command) &&
            ['apply', 'rollback'].includes(String((command as { action?: unknown }).action));
          const change = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([EXPORT_RETENTION_ALERT_STATE, EXPORT_RETENTION_ALERT_ACTIONS,
              ALERT_CHANNEL_ROUTING_STATE]);
            if (!applying) return { action: 'preview' as const,
              result: await previewExportRetentionAlertAction(stored.get(EXPORT_RETENTION_ALERT_STATE),
                stored.get(EXPORT_RETENTION_ALERT_ACTIONS), command) };
            const currentAlert = readExportRetentionAlertState(stored.get(EXPORT_RETENTION_ALERT_STATE));
            if (currentAlert.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
            const update = await applyExportRetentionAlertAction(stored.get(EXPORT_RETENTION_ALERT_STATE),
              stored.get(EXPORT_RETENTION_ALERT_ACTIONS), command);
            const currentRouting = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), Date.now());
            if (currentRouting.degraded) throw new PublicError('告警渠道状态存储损坏，拒绝覆盖');
            const commandAction = (command as { action?: unknown }).action;
            const beforeKeys = new Set(currentAlert.state.incidents.map(incident => retentionAlertIncidentKey(incident)));
            const afterIncidents = update.alertState.incidents;
            const changedIncidents = commandAction === 'apply'
              ? currentAlert.state.incidents.filter(incident => !(command as { selection: unknown[] }).selection.some(selection =>
                retentionAlertIncidentKey(selection as any) === retentionAlertIncidentKey(incident)))
              : afterIncidents.filter(incident => !beforeKeys.has(retentionAlertIncidentKey(incident)));
            const events = await Promise.all(changedIncidents.map(async incident => ({
              code: alertActionEventCode(incident, commandAction === 'rollback'),
              fingerprint: await sha256(`manual-retention-action:${update.result.operationId}:${retentionAlertIncidentKey(incident)}`),
              details: alertActionEventDetails(incident),
            })));
            const routing = planAlertChannels(this.readRetentionAlertPolicy(), events, currentRouting.state, Date.now());
            await transaction.put({ [EXPORT_RETENTION_ALERT_STATE]: update.alertState,
              [EXPORT_RETENTION_ALERT_ACTIONS]: update.actionState,
              ...(JSON.stringify(routing.state) === JSON.stringify(currentRouting.state) ? {} :
                { [ALERT_CHANNEL_ROUTING_STATE]: routing.state }) });
            return { action: 'apply' as const, result: { ...update.result,
              channelRouting: { enabled: routing.enabled, notifications: routing.notifications,
                routes: routing.routes.map(route => ({ code: route.code, action: route.action, details: route.details })) } } };
          });
          return change.result;
        },
        previewExportRetentionAlertStrategy: async (strategyId, expectedStateRevision, expectedActionRevision) => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_ALERT_STATE, EXPORT_RETENTION_ALERT_ACTIONS,
            EXPORT_RETENTION_ALERT_STRATEGIES]);
          const strategies = readExportRetentionAlertStrategies(stored.get(EXPORT_RETENTION_ALERT_STRATEGIES));
          if (strategies.degraded) throw new PublicError('导出历史评估告警策略存储损坏，拒绝读取');
          if (strategies.state.revision !== expectedStateRevision) throw new PublicError('导出历史评估告警策略版本冲突，请重新读取');
          const actions = readExportRetentionAlertActionState(stored.get(EXPORT_RETENTION_ALERT_ACTIONS));
          if (actions.degraded) throw new PublicError('导出历史评估告警处置记录损坏，拒绝读取');
          if (actions.state.revision !== expectedActionRevision) throw new PublicError('导出历史评估告警处置版本冲突，请重新读取');
          const plan = await previewExportRetentionAlertStrategy(stored.get(EXPORT_RETENTION_ALERT_STATE),
            stored.get(EXPORT_RETENTION_ALERT_STRATEGIES), strategyId);
          if (plan.disposition === 'rollback' &&
              !actions.state.history.some(record => record.id === plan.rollbackOperationId)) {
            throw new PublicError('导出历史评估告警处置记录不存在');
          }
          return plan;
        },
        manageExportRetentionAlertStrategyAction: async command => {
          const applying = !!command && typeof command === 'object' && !Array.isArray(command) &&
            (command as { action?: unknown }).action === 'apply';
          const change = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([EXPORT_RETENTION_ALERT_STATE, EXPORT_RETENTION_ALERT_ACTIONS,
              EXPORT_RETENTION_ALERT_STRATEGIES, ALERT_CHANNEL_ROUTING_STATE]);
            const request = command as Record<string, unknown>;
            const expectedKeys = applying
              ? ['action', 'confirmed', 'expectedActionRevision', 'expectedStateRevision', 'fingerprint', 'strategyId']
              : ['action', 'confirmed', 'expectedActionRevision', 'expectedStateRevision', 'strategyId'];
            if (!request || Object.keys(request).sort().join(',') !== expectedKeys.join(',') ||
                typeof request.strategyId !== 'string' || !Number.isSafeInteger(request.expectedStateRevision) ||
                !Number.isSafeInteger(request.expectedActionRevision) || request.confirmed !== true ||
                (request.action !== 'preview' && request.action !== 'apply')) {
              throw new PublicError('导出历史评估告警策略处置命令无效');
            }
            if (applying && (typeof request.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(request.fingerprint))) {
              throw new PublicError('导出历史评估告警策略处置命令无效');
            }
            const strategies = readExportRetentionAlertStrategies(stored.get(EXPORT_RETENTION_ALERT_STRATEGIES));
            if (strategies.degraded) throw new PublicError('导出历史评估告警策略存储损坏，拒绝读取');
            if (strategies.state.revision !== request.expectedStateRevision) throw new PublicError('导出历史评估告警策略版本冲突，请重新读取');
            const actions = readExportRetentionAlertActionState(stored.get(EXPORT_RETENTION_ALERT_ACTIONS));
            if (actions.degraded) throw new PublicError('导出历史评估告警处置记录损坏，拒绝读取');
            if (actions.state.revision !== request.expectedActionRevision) throw new PublicError('导出历史评估告警处置版本冲突，请重新读取');
            const plan = await previewExportRetentionAlertStrategy(stored.get(EXPORT_RETENTION_ALERT_STATE),
              stored.get(EXPORT_RETENTION_ALERT_STRATEGIES), request.strategyId);
            if (!applying) return { action: 'preview' as const, result: plan };
            if (!plan.canApply) throw new PublicError('导出历史评估告警策略处置计划不可应用');
            if (typeof request.fingerprint !== 'string' || request.fingerprint !== plan.fingerprint) {
              throw new PublicError('导出历史评估告警策略预览已变更，请重新预览');
            }
            const selection = strategySelections(plan);
            const actionPreviewCommand = plan.disposition === 'resolve'
              ? { action: 'preview' as const, confirmed: true as const, expectedRevision: actions.state.revision,
                operation: 'resolve' as const, selection }
              : { action: 'rollback-preview' as const, confirmed: true as const, expectedRevision: actions.state.revision,
                operationId: plan.rollbackOperationId! };
            const actionPlan = await previewExportRetentionAlertAction(stored.get(EXPORT_RETENTION_ALERT_STATE),
              stored.get(EXPORT_RETENTION_ALERT_ACTIONS), actionPreviewCommand);
            if (!actionPlan.canApply) throw new PublicError('导出历史评估告警策略处置计划不可应用');
            const actionCommand = plan.disposition === 'resolve'
              ? { ...actionPreviewCommand, action: 'apply' as const, fingerprint: actionPlan.fingerprint }
              : { ...actionPreviewCommand, action: 'rollback' as const, fingerprint: actionPlan.fingerprint };
            const currentAlert = readExportRetentionAlertState(stored.get(EXPORT_RETENTION_ALERT_STATE));
            if (currentAlert.degraded) throw new PublicError('导出历史评估告警状态损坏，拒绝覆盖');
            const update = await applyExportRetentionAlertAction(stored.get(EXPORT_RETENTION_ALERT_STATE),
              stored.get(EXPORT_RETENTION_ALERT_ACTIONS), actionCommand);
            const currentRouting = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), Date.now());
            if (currentRouting.degraded) throw new PublicError('告警渠道状态存储损坏，拒绝覆盖');
            const commandAction = actionCommand.action;
            const beforeKeys = new Set(currentAlert.state.incidents.map(incident => retentionAlertIncidentKey(incident)));
            const afterIncidents = update.alertState.incidents;
            const changedIncidents = commandAction === 'apply'
              ? currentAlert.state.incidents.filter(incident => selection.some(item =>
                retentionAlertIncidentKey(item) === retentionAlertIncidentKey(incident)))
              : afterIncidents.filter(incident => !beforeKeys.has(retentionAlertIncidentKey(incident)));
            const events = await Promise.all(changedIncidents.map(async incident => ({
              code: alertActionEventCode(incident, commandAction === 'rollback'),
              fingerprint: await sha256(`strategy-retention-action:${update.result.operationId}:${retentionAlertIncidentKey(incident)}`),
              details: alertActionEventDetails(incident),
            })));
            const routing = planAlertChannels(this.readRetentionAlertPolicy(), events, currentRouting.state, Date.now());
            await transaction.put({ [EXPORT_RETENTION_ALERT_STATE]: update.alertState,
              [EXPORT_RETENTION_ALERT_ACTIONS]: update.actionState,
              ...(JSON.stringify(routing.state) === JSON.stringify(currentRouting.state) ? {} :
                { [ALERT_CHANNEL_ROUTING_STATE]: routing.state }) });
            return { action: 'apply' as const, result: { strategy: plan, action: update.result,
              channelRouting: { enabled: routing.enabled, notifications: routing.notifications,
                routes: routing.routes.map(route => ({ code: route.code, action: route.action, details: route.details })) } } };
          });
          return change.result;
        },
        exportRetentionIntegrityScheduler: async () => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_INTEGRITY_SCHEDULER]);
          const read = readExportRetentionIntegrityScheduler(stored.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER));
          if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝读取');
          return { state: read.state, degraded: false };
        },
        exportRetentionIntegrityReport: async query => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_INTEGRITY_SCHEDULER]);
          return queryExportRetentionIntegrityReport(stored.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER), query);
        },
        downloadExportRetentionIntegrityReport: async (query, format) => {
          const stored = await ctx.storage.get<unknown>([EXPORT_RETENTION_INTEGRITY_SCHEDULER]);
          return exportExportRetentionIntegrityReport(stored.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER), query, format);
        },
        previewExportRetentionIntegrityLeaseRecovery: async command => {
          const current = await ctx.storage.get<unknown>(EXPORT_RETENTION_INTEGRITY_SCHEDULER);
          return previewExportRetentionIntegrityLeaseRecovery(current, command);
        },
        applyExportRetentionIntegrityLeaseRecovery: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER);
            const update = await applyExportRetentionIntegrityLeaseRecovery(current, command);
            await transaction.put({ [EXPORT_RETENTION_INTEGRITY_SCHEDULER]: update.state });
            return update;
          });
          this.exportRetentionIntegrityScheduler = change.state;
          this.exportRetentionIntegritySchedulerDegraded = false;
          await this.ensureAlarm(Date.now() + 1000, true);
          return change.result;
        },
        configureExportRetentionIntegrityScheduler: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER);
            const update = updateExportRetentionIntegrityScheduler(current, command);
            if (update.changed) await transaction.put({ [EXPORT_RETENTION_INTEGRITY_SCHEDULER]: update.state });
            return update;
          });
          this.exportRetentionIntegrityScheduler = change.state;
          this.exportRetentionIntegritySchedulerDegraded = false;
          await this.ensureAlarm(Date.now() + 1000, true);
          return change.result;
        },
        runExportRetentionIntegrityInspection: async () => this.runExportRetentionIntegrityInspection(Date.now(), true),
        exportRetentionEvaluations: async query => {
          const storedState = await ctx.storage.get<unknown>([EXPORT_RETENTION_EVALUATIONS]);
          return exportRetentionEvaluationReport(storedState.get(EXPORT_RETENTION_EVALUATIONS), query);
        },
        exportRetentionEvaluationTrends: async query => {
          const storedState = await ctx.storage.get<unknown>([EXPORT_RETENTION_EVALUATIONS]);
          return exportRetentionEvaluationTrends(storedState.get(EXPORT_RETENTION_EVALUATIONS), query);
        },
        evaluateExportRetentionProfiles: async () => this.evaluateExportRetentionState(Date.now()),
        rollbackConfig: async (target, expected) => {
          const targetRevision = Number(target), expectedRevision = Number(expected);
          try {
            const result = rollbackConfig(this.policyHistory, target, expected, this.policyBundle());
            if (result.policies.retention.mode !== this.retention.mode) {
              await this.assertRetentionPolicyChangeAllowed();
            }
            this.policyHistory = result.state;
            this.applyPolicies(result.policies);
            this.configRollbackAudits = appendConfigRollbackAudit(this.configRollbackAudits,
              { targetRevision, expectedRevision, resultingRevision: result.state.revision, status: 'success' });
            return configHistoryView(this.policyHistory);
          } catch (error) {
            const validTarget = Number.isSafeInteger(targetRevision) && targetRevision >= 0;
            const validExpected = Number.isSafeInteger(expectedRevision) && expectedRevision >= 0;
            const reason = !validTarget || !validExpected ? 'invalid_request' :
              this.policyHistory.revision !== expectedRevision ? 'stale_revision' : 'missing_target';
            this.configRollbackAudits = appendConfigRollbackAudit(this.configRollbackAudits,
              { targetRevision: validTarget ? targetRevision : 0, expectedRevision: validExpected ? expectedRevision : 0,
                resultingRevision: null, status: 'rejected', reason });
            throw error;
          }
        },
        usageReport: days => usageRollupView(recordUsageSnapshot(this.usageHistory, this.guard.view()), days, Date.now(), capacityLimits(this.capacityState)),
        operationsObservability: windowMs => {
          const report = operationsObservabilityView(this.operationsState, this.guard.view(), Date.now(), windowMs, capacityLimits(this.capacityState));
          const capacity = this.capacityAlertView();
          const silencedResources = new Set<string>(capacity.incidents.filter(incident => incident.status === 'silenced')
            .map(incident => incident.resource));
          return { ...report, capacity: { ...report.capacity,
            alerts: report.capacity.alerts.filter(alert => !silencedResources.has(alert.resource)),
            incidents: capacity.incidents, history: capacity.history, suggestions: capacity.suggestions } };
        },
        setOperationsPolicy: input => {
          const policy = normalizeOperationsPolicy(input);
          this.operationsState = { ...this.operationsState, policy };
          return policy;
        },
        capacityAlerts: () => this.capacityAlertView(),
        capacityCleanupMetrics: async () => capacityCleanupView(await this.ctx.storage.get(CAPACITY_RETRY_INDEX),
          this.capacityCleanup, Date.now(), this.escalationRetryAt),
        cleanupTemplateShares: async params => templateShares(await this.ctx.storage.get(CLEANUP_TEMPLATE_SHARES), Date.now(), params),
        sharedCleanupTemplate: async shareId => sharedTemplateQuery(await this.ctx.storage.get(CLEANUP_TEMPLATE_SHARES), shareId),
        cleanupTemplateShareStats: async params => templateShareStats(await this.ctx.storage.get(CLEANUP_TEMPLATE_SHARE_STATS),
          await this.ctx.storage.get(CLEANUP_TEMPLATE_SHARES), Date.now(), params),
        recordCleanupTemplateShareAccess: async (shareId, success) => {
          await this.ctx.storage.transaction(async transaction => {
            const next = recordTemplateShareAccess(await transaction.get(CLEANUP_TEMPLATE_SHARE_STATS), shareId, success);
            if (next !== undefined) await transaction.put({ [CLEANUP_TEMPLATE_SHARE_STATS]: next });
          });
        },
        updateCleanupTemplateShare: async input => {
          const change = updateTemplateShares(await this.ctx.storage.get(CLEANUP_TEMPLATE_SHARES), input);
          if (!change) return null;
          if (change.state) await this.ctx.storage.put({ [CLEANUP_TEMPLATE_SHARES]: change.state });
          return change.result;
        },
        updateCleanupEscalation: async input => {
          const next = updateCleanupEscalation(this.capacityCleanup, input);
          if (!next) return null;
          if (next !== this.capacityCleanup) {
            await this.ctx.storage.put({ [CAPACITY_CLEANUP_METRICS]: next });
            this.capacityCleanup = next;
          }
          return next.escalationPolicy;
        },
        capacityAlertAction: (action, id, value, expected, identity) => this.capacityAlertAction(action, id, value, expected, identity),
        negotiationAudit: query => {
          this.negotiationAudit = pruneNegotiationAudit(this.negotiationAudit);
          return negotiationAuditView(this.negotiationAudit, query);
        },
        negotiationAuditArchive: query => {
          this.negotiationAudit = pruneNegotiationAudit(this.negotiationAudit);
          return negotiationAuditArchiveView(this.negotiationAudit, query);
        },
        exportNegotiationArchive: query => negotiationAuditArchiveExport(this.negotiationAudit, query),
        recordNegotiationAudit: report => { this.negotiationAudit = recordNegotiation(this.negotiationAudit, report); },
        smartGroups: () => ({ ...this.groupPolicy }),
        setSmartGroups: policy => this.changePolicies({ ...this.policyBundle(), smartGroups: policy }),
        setDistributionOrder: policy => this.changePolicies({ ...this.policyBundle(), distributionOrder: policy }),
        retentionPolicy: () => ({ ...this.retention }),
        setRetentionPolicy: async policy => {
          if (policy.mode === this.retention.mode) return;
          await this.assertRetentionPolicyChangeAllowed();
          this.changePolicies({ ...this.policyBundle(), retention: policy });
        },
        auditRetentionPolicy: () => auditRetentionStatus(this.auditRetentionPolicy, this.auditLog),
        alertSubscriptions: async () => {
          const stored = await ctx.storage.get<unknown>(['alert-subscriptions']);
          const read = readAlertSubscriptions(stored.get('alert-subscriptions'));
          if (!read.degraded) this.alertSubscriptions = read.state;
          this.alertSubscriptionsDegraded = read.degraded;
          return read;
        },
        updateAlertSubscriptions: async command => {
          if (this.alertSubscriptionsDegraded) throw new PublicError('告警订阅存储损坏');
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get('alert-subscriptions');
            try {
              const change = updateAlertSubscriptions(current, command);
              if (!change) return { change: null, state: null, error: null };
              await transaction.put({ 'alert-subscriptions': change.state });
              return { change, state: change.state, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, state: null, error: error.message };
            }
          });
          if (result.error) {
            if (result.error.includes('存储损坏')) this.alertSubscriptionsDegraded = true;
            throw new PublicError(result.error);
          }
          if (result.state) this.alertSubscriptions = result.state;
          return result.change;
        },
        matchAlertSubscriptions: (events: AlertSubscriptionEvent[], recordAudit = true) => {
          const report = matchAlertSubscriptions(this.alertSubscriptionsDegraded ? { version: 2 } : this.alertSubscriptions, events);
          if (!recordAudit) return { ...report, audit: { recorded: false, degraded: this.alertSubscriptionMatchAuditDegraded } };
          if (this.alertSubscriptionMatchAuditDegraded) return { ...report, audit: { recorded: false, degraded: true } };
          try {
            const appended = appendAlertSubscriptionMatchAudit(this.alertSubscriptionMatchAudit, events, report);
            this.alertSubscriptionMatchAudit = appended.state;
            return { ...report, audit: { recorded: true, sequence: appended.appended.id, degraded: false } };
          } catch (error) {
            if (error instanceof PublicError && error.message.includes('存储损坏')) this.alertSubscriptionMatchAuditDegraded = true;
            return { ...report, audit: { recorded: false, degraded: true } };
          }
        },
        alertSubscriptionMatchAudit: query => queryAlertSubscriptionMatchAudit(
          this.alertSubscriptionMatchAuditDegraded ? { version: 2 } : this.alertSubscriptionMatchAudit, query),
        exportAlertSubscriptionMatchAudit: (query, format) => exportAlertSubscriptionMatchAudit(
          this.alertSubscriptionMatchAuditDegraded ? { version: 2 } : this.alertSubscriptionMatchAudit, query, format),
        verifyAuditRetentionHistory: async () => (await this.readRetentionLedger()).report,
        auditRetentionHistory: async (query: AuditRetentionHistoryQuery) =>
          queryAuditRetentionHistory((await this.readRetentionLedger()).state ?? { version: 0 }, query),
        exportAuditRetentionHistory: async (query, format) =>
          exportAuditRetentionHistory((await this.readRetentionLedger()).state ?? { version: 0 }, query, format),
        auditRetentionRepairPreview: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_RETENTION_HISTORY, AUDIT_RETENTION_CHECKSUM,
            AUDIT_RETENTION_POLICY, AUDIT_RETENTION_CHECKPOINT]);
          return previewAuditRetentionLedgerRepair(stored.get(AUDIT_RETENTION_HISTORY), stored.get(AUDIT_RETENTION_CHECKSUM),
            stored.get(AUDIT_RETENTION_POLICY), stored.get(AUDIT_RETENTION_CHECKPOINT));
        },
        repairAuditRetentionLedger: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const primary = await transaction.get(AUDIT_RETENTION_HISTORY);
            const primaryChecksum = await transaction.get(AUDIT_RETENTION_CHECKSUM);
            const policy = await transaction.get(AUDIT_RETENTION_POLICY);
            const checkpoint = await transaction.get(AUDIT_RETENTION_CHECKPOINT);
            const repaired = await applyAuditRetentionLedgerRepair(primary, primaryChecksum, policy, checkpoint, command);
            await transaction.put({ [AUDIT_RETENTION_HISTORY]: repaired.ledger, [AUDIT_RETENTION_CHECKSUM]: repaired.checksum });
            return { repaired: repaired.repaired, expectedPolicyRevision: repaired.expectedPolicyRevision,
              fingerprint: repaired.fingerprint, restoredEntries: repaired.restoredEntries };
          });
          return result;
        },
        previewAuditRetentionPolicy: (maxAgeDays, horizonDays) =>
          previewAuditRetention(this.auditRetentionPolicy, this.auditLog, maxAgeDays, Date.now(), horizonDays),
        updateAuditRetentionPolicy: async command => {
          if (this.auditRetentionPolicyDegraded) throw new PublicError('审计保留策略存储损坏');
          await this.auditPersistence;
          const nowMs = Date.now();
          const committed = await ctx.storage.transaction(async transaction => {
            const storedPolicy = readAuditRetentionPolicy(await transaction.get(AUDIT_RETENTION_POLICY));
            if (storedPolicy.degraded) throw new PublicError('审计保留策略存储损坏');
            if (storedPolicy.policy.revision !== this.auditRetentionPolicy.revision ||
                storedPolicy.policy.maxAgeDays !== this.auditRetentionPolicy.maxAgeDays) {
              throw new PublicError('审计保留策略版本冲突');
            }
            const historyRead = await verifyAuditRetentionLedger(await transaction.get(AUDIT_RETENTION_HISTORY), storedPolicy.policy,
              await transaction.get(AUDIT_RETENTION_CHECKSUM), nowMs);
            if (!historyRead.state) throw new PublicError('审计保留策略账本存储损坏');
            const updated = updateAuditRetentionPolicy(this.auditRetentionPolicy, this.auditLog, command, nowMs);
            const history = appendAuditRetentionHistory(historyRead.state, { policyRevision: updated.policy.revision,
              previousMaxAgeDays: updated.result.previousMaxAgeDays, maxAgeDays: updated.result.maxAgeDays,
              expectedSequence: updated.result.expectedSequence, entriesBeforeApply: updated.result.entriesBeforeApply,
              prunedEntries: updated.result.prunedEntries, retainedEntries: updated.result.retainedEntries }, nowMs);
            const sealed = await sealAuditRetentionLedger(history.state, updated.policy);
            const checkpoint = await createAuditRetentionLedgerCheckpoint(sealed.ledger, sealed.checksum, updated.policy, nowMs);
            const compacted = this.auditChainHealthy && updated.auditLog.entries.length === 0;
            await transaction.put({ [AUDIT_RETENTION_POLICY]: updated.policy, [AUDIT_RETENTION_HISTORY]: sealed.ledger,
              [AUDIT_RETENTION_CHECKSUM]: sealed.checksum, [AUDIT_RETENTION_CHECKPOINT]: checkpoint,
              'audit-log': updated.auditLog,
              ...(compacted ? { 'audit-chain': { anchor: this.auditChainHead, entries: [] },
                'audit-chain-head': this.auditChainHead, 'audit-chain-initialized': true } : {}) });
            return { updated, compacted, history: history.state };
          });
          const { updated: change, compacted, history } = committed;
          this.auditRetentionPolicy = change.policy;
          this.auditLog = change.auditLog;
          this.savedAuditLog = JSON.stringify(change.auditLog);
          if (compacted) {
            this.auditChainAnchor = this.auditChainHead;
            this.auditChainEntries = [];
          }
          return { ...change.result, policy: change.policy, status: auditRetentionStatus(change.policy, change.auditLog, nowMs).status,
            auditRevision: history.sequence };
        },
        previewRetentionCleanup: () => this.previewRetentionCleanup(),
        applyRetentionCleanup: digest => this.applyRetentionCleanup(digest),
        rollbackRetentionCleanup: digest => this.rollbackRetentionCleanup(digest),
        admitApiRequest: (method, path, owner) => {
          if (owner) {
            const security = admitSecurityPrincipal(this.securityState, owner);
            this.securityState = security.state;
            if (!security.allowed) return security.retryAfterSeconds;
          }
          const result = admitApiRequest(this.rateLimits, method, path, owner);
          this.rateLimits = result.state;
          return result.retrySeconds;
        },
        rateLimitStatus: () => apiRateLimitView(this.rateLimits),
        rateLimitReports: async (query: ApiRateLimitReportQuery) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_REPORTS]);
          return queryApiRateLimitReports(stored.get(API_RATE_LIMIT_REPORTS), query);
        },
        rateLimitAlerts: async () => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_CONFIG, API_RATE_LIMIT_ALERT_STATE,
            API_RATE_LIMIT_ALERT_SILENCE_AUDIT]);
          const nowMs = Date.now();
          return { configuration: readApiRateLimitAlertConfig(stored.get(API_RATE_LIMIT_ALERT_CONFIG)),
            state: readApiRateLimitAlertState(stored.get(API_RATE_LIMIT_ALERT_STATE), nowMs),
            silenceAudit: readApiRateLimitSilenceAudit(stored.get(API_RATE_LIMIT_ALERT_SILENCE_AUDIT), nowMs) };
        },
        configureRateLimitAlerts: async command => ctx.storage.transaction(async transaction => {
          const currentConfig = await transaction.get(API_RATE_LIMIT_ALERT_CONFIG);
          const update = updateApiRateLimitAlertConfig(currentConfig, command);
          const reports = await transaction.get(API_RATE_LIMIT_REPORTS);
          const alertState = await transaction.get(API_RATE_LIMIT_ALERT_STATE);
          const silenceAudit = recordApiRateLimitSilenceChanges(await transaction.get(API_RATE_LIMIT_ALERT_SILENCE_AUDIT),
            currentConfig, update.state);
          const evaluation = evaluateApiRateLimitAlerts(update.state, reports, alertState, Date.now());
          const writes: Record<string, unknown> = { [API_RATE_LIMIT_ALERT_CONFIG]: update.state };
          if (evaluation.state) writes[API_RATE_LIMIT_ALERT_STATE] = evaluation.state;
          if (silenceAudit.changed) writes[API_RATE_LIMIT_ALERT_SILENCE_AUDIT] = silenceAudit.state;
          await transaction.put(writes);
          return { configuration: readApiRateLimitAlertConfig(update.state), evaluation,
            silenceAudit: { recorded: silenceAudit.recorded, sequence: silenceAudit.state.sequence } };
        }),
        rateLimitAlertSilenceAudit: async (query: ApiRateLimitSilenceAuditQuery) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_SILENCE_AUDIT]);
          return queryApiRateLimitSilenceAudit(stored.get(API_RATE_LIMIT_ALERT_SILENCE_AUDIT), query, Date.now());
        },
        rateLimitAlertSilenceReport: async (query: ApiRateLimitSilenceAuditReportQuery) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_SILENCE_AUDIT]);
          return apiRateLimitSilenceAuditReport(stored.get(API_RATE_LIMIT_ALERT_SILENCE_AUDIT), query, Date.now());
        },
        rateLimitAlertReportSubscriptions: async (query?: ApiRateLimitAlertReportSubscriptionQuery) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS]);
          return apiRateLimitAlertReportSubscriptionsView(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), Date.now(), query);
        },
        rateLimitAlertReportSubscriptionsForUser: async (query, userId) => {
          if (!query.groupId) return null;
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS,
            API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS]);
          if (!canReadApiRateLimitAlertReportGroup(stored.get(API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS),
            query.groupId, userId)) return null;
          return apiRateLimitAlertReportSubscriptionsView(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), Date.now(), query);
        },
        updateRateLimitAlertReportSubscriptions: async command => {
          let nextState: ApiRateLimitAlertReportSubscriptions | undefined;
          const view = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS);
            const update = updateApiRateLimitAlertReportSubscriptions(stored, command, Date.now());
            if (update.changed) await transaction.put({ [API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS]: update.state });
            nextState = update.state;
            return apiRateLimitAlertReportSubscriptionsView(update.state, Date.now());
          });
          if (nextState) this.rateLimitAlertReportSubscriptions = nextState;
          return view;
        },
        rateLimitAlertReportDeliveryAudit: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS]);
          return queryApiRateLimitAlertReportDeliveryAudit(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), query, Date.now());
        },
        rateLimitAlertReportDeliveryAuditForUser: async (query, userId) => {
          if (!query.groupId) return null;
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS,
            API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS]);
          if (!canReadApiRateLimitAlertReportGroup(stored.get(API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS),
            query.groupId, userId)) return null;
          return queryApiRateLimitAlertReportDeliveryAudit(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), query, Date.now());
        },
        rateLimitAlertDeliveryRetryPolicy: async () => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_DELIVERY_RETRY]);
          return apiRateLimitAlertDeliveryRetryView(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY), Date.now());
        },
        updateRateLimitAlertDeliveryRetryPolicy: async command => {
          let nextState: ApiRateLimitAlertDeliveryRetryState | undefined;
          const view = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY);
            const update = updateApiRateLimitAlertDeliveryRetryPolicy(stored, command, Date.now());
            if (update.changed) await transaction.put({ [API_RATE_LIMIT_ALERT_DELIVERY_RETRY]: update.state });
            nextState = update.state;
            return apiRateLimitAlertDeliveryRetryView(update.state, Date.now());
          });
          if (nextState) {
            this.rateLimitAlertDeliveryRetry = nextState;
            this.rateLimitAlertDeliveryRetryDegraded = false;
          }
          return view;
        },
        rateLimitAlertDeliveryDeadLetters: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS]);
          return queryApiRateLimitAlertDeliveryDeadLetters(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS), query, Date.now());
        },
        rateLimitAlertDeliveryDeadLetterAudit: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS]);
          return queryApiRateLimitAlertDeliveryDeadLetterAudit(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS), query, Date.now());
        },
        retryRateLimitAlertDeliveryDeadLetter: async (command, actorId) => {
          const nowMs = Date.now();
          const result = await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get([API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS,
              API_RATE_LIMIT_ALERT_DELIVERY_RETRY, API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS]);
            const deadLetterRead = readApiRateLimitAlertDeliveryDeadLetters(
              stored.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS), nowMs);
            if (deadLetterRead.degraded) throw new PublicError('限流预警死信队列存储损坏');
            if (!command || typeof command !== 'object' || Array.isArray(command)) {
              throw new PublicError('限流预警死信重投参数或版本无效');
            }
            const mutation = requestApiRateLimitAlertDeliveryDeadLetterRetry(
              deadLetterRead.state, { ...(command as Record<string, unknown>), actorId }, nowMs);
            const entry = mutation.entry;
            const subscriptions = readApiRateLimitAlertReportSubscriptions(
              stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), nowMs);
            if (subscriptions.degraded) throw new PublicError('限流预警报表订阅存储损坏');
            const target = subscriptions.state.subscriptions.find(subscription => subscription.id === entry.subscriptionId);
            if (!target || (target.groupId ?? 'default') !== entry.groupId || target.nextAt !== entry.scheduledAt ||
                target.nextAt > nowMs) throw new PublicError('限流预警死信还未到期或订阅已变化');
            const retry = updateApiRateLimitAlertDeliveryRetryPolicy(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY),
              { action: 'retry-now', expectedRevision: readApiRateLimitAlertDeliveryRetryState(
                stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY), nowMs).state.revision }, nowMs);
            await transaction.put({ [API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS]: mutation.state,
              [API_RATE_LIMIT_ALERT_DELIVERY_RETRY]: retry.state });
            return { entry: mutation.entry, retry: retry.state, changed: mutation.changed };
          });
          this.rateLimitAlertDeliveryRetry = result.retry;
          this.rateLimitAlertDeliveryRetryDegraded = false;
          await this.ensureAlarm(Date.now() + 1000, true);
          return { changed: result.changed, entry: result.entry };
        },
        discardRateLimitAlertDeliveryDeadLetter: async (command, actorId) => {
          const nowMs = Date.now();
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS);
            const read = readApiRateLimitAlertDeliveryDeadLetters(current, nowMs);
            if (read.degraded) throw new PublicError('限流预警死信队列存储损坏');
            if (!command || typeof command !== 'object' || Array.isArray(command)) {
              throw new PublicError('限流预警死信丢弃参数或版本无效');
            }
            const mutation = discardApiRateLimitAlertDeliveryDeadLetter(read.state,
              { ...(command as Record<string, unknown>), actorId }, nowMs);
            await transaction.put({ [API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS]: mutation.state });
            return { changed: mutation.changed, entry: mutation.entry };
          });
          return result;
        },
        rateLimitAlertReportGroupPermissions: async () => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS]);
          return apiRateLimitAlertReportGroupPermissionsView(stored.get(API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS), Date.now());
        },
        updateRateLimitAlertReportGroupPermission: async (command, actorId) => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS);
            const update = updateApiRateLimitAlertReportGroupPermission(current, command, actorId, Date.now());
            if (update.changed) await transaction.put({ [API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS]: update.state });
            return update;
          });
          return apiRateLimitAlertReportGroupPermissionsView(result.state, Date.now());
        },
        rateLimitAlertReportGroupPermissionAudit: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS]);
          return queryApiRateLimitAlertReportGroupPermissionAudit(
            stored.get(API_RATE_LIMIT_ALERT_REPORT_GROUP_PERMISSIONS), query, Date.now());
        },
        rateLimitAlertHistory: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_STATE]);
          return queryApiRateLimitAlertHistory(stored.get(API_RATE_LIMIT_ALERT_STATE), query);
        },
        rateLimitAlertEscalationReport: async query => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_ALERT_STATE]);
          return apiRateLimitAlertEscalationReport(stored.get(API_RATE_LIMIT_ALERT_STATE), query, Date.now());
        },
        rateLimitReportTrends: async (query: ApiRateLimitReportTrendQuery) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_REPORTS]);
          return apiRateLimitReportTrends(stored.get(API_RATE_LIMIT_REPORTS), query);
        },
        exportRateLimitReports: async (query: ApiRateLimitReportQuery, format: ApiRateLimitReportFormat) => {
          const stored = await ctx.storage.get<unknown>([API_RATE_LIMIT_REPORTS]);
          return exportApiRateLimitReports(stored.get(API_RATE_LIMIT_REPORTS), query, format);
        },
        captureRateLimitReport: async expectedSequence => ctx.storage.transaction(async transaction => {
          const stored = await transaction.get(API_RATE_LIMIT_REPORTS);
          const nowMs = Date.now();
          const captured = captureApiRateLimitReport(stored, expectedSequence, this.rateLimits, nowMs);
          const configuration = await transaction.get(API_RATE_LIMIT_ALERT_CONFIG);
          const alertState = await transaction.get(API_RATE_LIMIT_ALERT_STATE);
          const evaluation = evaluateApiRateLimitAlerts(configuration, captured.state, alertState, nowMs);
          const writes: Record<string, unknown> = { [API_RATE_LIMIT_REPORTS]: captured.state };
          if (evaluation.state) writes[API_RATE_LIMIT_ALERT_STATE] = evaluation.state;
          await transaction.put(writes);
          return { ...captured.result, alerts: { degraded: evaluation.degraded, skipped: evaluation.skipped,
            notifications: evaluation.notifications, incidents: evaluation.incidents } };
        }),
        scoreSnapshotDeltaAlertRules: async () => {
          const stored = await ctx.storage.get<unknown>([SCORE_SNAPSHOT_DELTA_ALERT_RULES, SCORE_SNAPSHOT_DELTA_ALERT_STATE]);
          const configuration = readScoreSnapshotDeltaAlertRules(stored.get(SCORE_SNAPSHOT_DELTA_ALERT_RULES));
          try {
            return { configuration, alertState: normalizeScoreSnapshotDeltaAlertState(
              stored.get(SCORE_SNAPSHOT_DELTA_ALERT_STATE)), alertStateDegraded: false };
          } catch {
            return { configuration, alertState: { version: 1 as const, incidents: [] }, alertStateDegraded: true };
          }
        },
        configureScoreSnapshotDeltaAlertRules: async command => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(SCORE_SNAPSHOT_DELTA_ALERT_RULES);
          const updated = updateScoreSnapshotDeltaAlertRules(current, command);
          if (updated.changed) await transaction.put({ [SCORE_SNAPSHOT_DELTA_ALERT_RULES]: updated.state });
          return updated;
        }),
        evaluateScoreSnapshotDeltaAlerts: async () => ctx.storage.transaction(async transaction => {
          const snapshots = await transaction.get('score-snapshots');
          const rules = readScoreSnapshotDeltaAlertRules(await transaction.get(SCORE_SNAPSHOT_DELTA_ALERT_RULES));
          if (rules.degraded) throw new PublicError('评分快照差异告警配置存储损坏');
          const state = await transaction.get(SCORE_SNAPSHOT_DELTA_ALERT_STATE);
          const result = await evaluateScoreSnapshotDeltaAlerts(rules.state.config, snapshots, state);
          await transaction.put({ [SCORE_SNAPSHOT_DELTA_ALERT_STATE]: result.state });
          return result;
        }),
        nodeTagPolicy: () => structuredClone(this.nodeTagPolicy),
        setNodeTagPolicy: policy => { this.nodeTagPolicy = policy; this.cache.clear(); },
        auditAlertPolicy: () => structuredClone(this.auditAlertPolicy),
        updateAuditAlertPolicy: policy => { this.auditAlertPolicy = policy; },
        setAuditAlertPolicy: policy => { this.auditAlertPolicy = policy; },
        auditAlerts: () => {
          const result = evaluateAuditAlerts(this.auditLog, this.auditAlertPolicy, this.auditAlertSuppression, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          this.auditAlertSuppression = result.suppression;
          if (!this.auditAlertHistoryDegraded) {
            const activeKeys = result.alerts.map(alert => `${alert.code}${'ruleId' in alert ? `:${alert.ruleId}` : ''}`);
            const activeSet = new Set(activeKeys);
            const newlyActive = result.alerts.filter(alert => !this.auditAlertActiveKeys.has(
              `${alert.code}${'ruleId' in alert ? `:${alert.ruleId}` : ''}`));
            const appended = appendAuditAlertHistory(this.auditAlertHistory, newlyActive, result.generatedAt);
            if (!newlyActive.length || appended.appended) this.auditAlertActiveKeys = activeSet;
            if (appended.appended) this.auditAlertHistory = appended.state;
          }
          return result;
        },
        auditAlertHistory: query => {
          const result = queryAuditAlertHistory(this.auditAlertHistory, query);
          return this.auditAlertHistoryDegraded ? { ...result, degraded: true, entries: [], nextBefore: null } : result;
        },
        exportAuditAlertHistory: (filters: AuditAlertHistoryExportFilters, format: 'json' | 'ndjson' | 'csv') =>
          auditAlertHistoryDownload(this.auditAlertHistory, filters, format),
        compareConfigSnapshots: (fromRevision, toRevision) => {
          const from = this.policyHistory.entries.find(entry => entry.revision === fromRevision);
          const to = this.policyHistory.entries.find(entry => entry.revision === toRevision);
          if (!from || !to) throw new PublicError('配置快照版本无效');
          return compareConfigSnapshots(from, to);
        },
        registerDeviceSession: async entry => registerSession(this.deviceSessionState, entry),
        checkDeviceSession: async (userId, version, sid) => checkSession(this.deviceSessionState, userId, version, sid),
        deviceSessions: async (userId, version, sid) => listSessions(this.deviceSessionState, userId, version, sid),
        revokeDeviceSession: async (userId, version, sid) => revokeSession(this.deviceSessionState, userId, version, sid),
        exportMetadataBackup: () => validateMetadataBackup({ version: 1, sourceLabels: normalizeSourceLabels(this.sourceLabelState), regionalProbes: normalizeRegionalProbes(this.regionalState) }),
        restoreMetadataBackup: async (metadata, expectedCurrent) => {
          const validated = validateMetadataBackup(metadata);
          const expected = expectedCurrent === undefined ? undefined : validateMetadataBackup(expectedCurrent);
          await this.ctx.storage.transaction(async transaction => {
            if (expected) {
              const stored = await transaction.get<unknown>(['source-labels', 'regional-probes']);
              const current = validateMetadataBackup({ version: 1,
                sourceLabels: normalizeSourceLabels(stored.get('source-labels')),
                regionalProbes: normalizeRegionalProbes(stored.get('regional-probes')) });
              if (JSON.stringify(current) !== JSON.stringify(expected)) throw new PublicError('备份元数据目标已变化');
            }
            await transaction.put({ 'source-labels': validated.sourceLabels, 'regional-probes': validated.regionalProbes });
          });
          this.sourceLabelState = validated.sourceLabels;
          this.regionalState = validated.regionalProbes;
          this.savedSourceLabels = JSON.stringify(this.sourceLabelState);
          this.savedRegionalProbes = JSON.stringify(this.regionalState);
        },
        scoreSnapshots: ids => scoreSnapshotReport(this.scoreSnapshots, ids),
        exportScoreSnapshotComparison: query => exportScoreSnapshotComparison(this.scoreSnapshots, query),
        previewScoreSnapshotRetention: async policy => {
          const stored = await ctx.storage.get<unknown>(['score-snapshots']);
          return previewScoreSnapshotRetention(stored.get('score-snapshots'), policy);
        },
        applyScoreSnapshotRetention: async request => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get<unknown>('score-snapshots');
            const applied = await applyScoreSnapshotRetention(current, request);
            if (applied.changed) await transaction.put({ 'score-snapshots': applied.state });
            return applied;
          });
          this.scoreSnapshots = result.state;
          this.savedScoreSnapshots = JSON.stringify(result.state);
          return { applied: result.applied, changed: result.changed, removedSnapshots: result.removedSnapshots,
            removedBy: result.removedBy, fingerprint: result.fingerprint, retainedSnapshots: result.state.snapshots.length };
        },
        captureScoreSnapshots: trends => {
          const result = captureScoreSnapshots(this.scoreSnapshots, trends);
          this.scoreSnapshots = result.state;
          return { captured: result.captured, skipped: result.skipped };
        },
        syncWriteBudget: () => {
          const usage = this.guard.view();
          return { remaining: Math.max(0, usage.write_soft_limit - usage.rows_written), limit: usage.write_soft_limit };
        },
        recordAdminAudit: event => {
          this.auditLog = appendAuditLog(this.auditLog, event, Date.now(), auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          this.persistAuditLog();
        },
        tokenPermissionTier: id => this.tokenPermissionTiers[id],
        setTokenPermissionTier: (id, tier) => { this.tokenPermissionTiers[id] = normalizeTokenTier(tier); },
        forgetTokenPermissionTier: id => { delete this.tokenPermissionTiers[id]; },
        resetTokenPermissionTiers: tokenIds => {
          this.tokenPermissionTiers = Object.fromEntries(tokenIds.slice(0, 500).filter(id => /^[\w-]{1,128}$/.test(id)).map(id => [id, 'basic']));
        },
        recordApiSecurityOutcome: (owner, status) => {
          if (!owner) return;
          const result = recordApiSecurityOutcome(this.securityState, owner, status);
          this.securityState = result.state;
        },
        auditFilterPresets: async (query?: AuditFilterPresetListQuery) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return query ? filterAuditFilterPresets(stored.get(AUDIT_FILTER_PRESETS), query) : readAuditFilterPresets(stored.get(AUDIT_FILTER_PRESETS));
        },
        auditFilterPresetHistory: async id => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return readAuditFilterPresetHistory(stored.get(AUDIT_FILTER_PRESETS), id);
        },
        auditFilterPresetStatistics: async (query?: AuditFilterPresetStatisticsQuery) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return auditFilterPresetStatistics(stored.get(AUDIT_FILTER_PRESETS), this.auditLog, Date.now(), query,
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        downloadAuditFilterPresetStatistics: async (query: AuditFilterPresetStatisticsQuery) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return auditFilterPresetStatisticsDownload(stored.get(AUDIT_FILTER_PRESETS), this.auditLog, query, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        updateAuditFilterPresets: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESETS);
            try {
              const change = updateAuditFilterPresets(current, command);
              if (!change) return { change: null, error: null };
              await transaction.put({ [AUDIT_FILTER_PRESETS]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        restoreAuditFilterPresetRevision: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESETS);
            try {
              const change = restoreAuditFilterPresetRevision(current, command);
              if (change) await transaction.put({ [AUDIT_FILTER_PRESETS]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        exportAuditFilterPresetBundle: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return exportPresetsBundle(stored.get(AUDIT_FILTER_PRESETS));
        },
        downloadAuditFilterPresetBundle: async query => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          return auditFilterPresetBundleDownload(stored.get(AUDIT_FILTER_PRESETS), query);
        },
        importAuditFilterPresetBundle: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESETS);
            try {
              const change = importPresetsBundle(current, command);
              await transaction.put({ [AUDIT_FILTER_PRESETS]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change!.result;
        },
        auditFilterPresetShares: async query => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESET_SHARES]);
          return auditFilterPresetShareListing(stored.get(AUDIT_FILTER_PRESET_SHARES), Date.now(), query);
        },
        downloadAuditFilterPresetShareStatistics: async query => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESET_SHARES]);
          return auditFilterPresetShareStatisticsDownload(stored.get(AUDIT_FILTER_PRESET_SHARES), query);
        },
        createAuditFilterPresetShare: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESET_SHARES);
            try {
              const change = await createAuditFilterPresetShare(current, command);
              await transaction.put({ [AUDIT_FILTER_PRESET_SHARES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change!;
        },
        revokeAuditFilterPresetShare: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESET_SHARES);
            try {
              const change = revokeAuditFilterPresetShare(current, command);
              if (change.state) await transaction.put({ [AUDIT_FILTER_PRESET_SHARES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change!;
        },
        updateAuditFilterPresetShare: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESET_SHARES);
            try {
              const change = await updateAuditFilterPresetShareCommand(current, command);
              await transaction.put({ [AUDIT_FILTER_PRESET_SHARES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change!;
        },
        redeemAuditFilterPresetShare: async token => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_FILTER_PRESET_SHARES);
            try {
              const change = await redeemAuditFilterPresetShare(current, token);
              await transaction.put({ [AUDIT_FILTER_PRESET_SHARES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change!;
        },
        adminAuditLog: async url => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          const urlWithPreset = applyAuditFilterPreset(url, stored.get(AUDIT_FILTER_PRESETS));
          return { ...auditLogPage(this.auditLog, urlWithPreset, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays)), chainIntegrity: this.auditChainHealthy ? 'verified' : 'invalid' };
        },
        verifyAuditChain: async range => {
          if (range) {
            const verification = await verifyAuditChainRange(this.auditChainEntries, this.auditChainHead, this.auditChainAnchor,
              range.fromId, range.throughId, AUDIT_CHAIN_MAX_ENTRIES);
            if (!verification) throw new PublicError('审计链校验范围无效');
            const retainedMatches = retainedAuditChainRangeMatches(this.auditChainEntries, this.auditLog,
              verification.fromIndex, verification.throughIndex, Date.now(), auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
            const rangeIntegrity = verification.prefixVerified && retainedMatches ? 'verified' : 'invalid';
            const globalHeadChecked = verification.globalHeadChecked;
            const fullIntegrity = globalHeadChecked && rangeIntegrity === 'verified' && verification.globalHeadMatches &&
              this.auditChainEntries.length <= AUDIT_CHAIN_MAX_ENTRIES &&
              (this.auditLog.entries.length > 0 || this.auditChainHead === this.auditChainAnchor) &&
              retainedAuditChainMatches(this.auditChainEntries, this.auditLog, Date.now(),
                auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
            return { integrity: globalHeadChecked ? (fullIntegrity ? 'verified' : 'invalid') :
              rangeIntegrity === 'verified' ? 'partial' : 'invalid',
            rangeIntegrity, globalHeadChecked, range: { fromId: range.fromId, throughId: range.throughId,
              entries: verification.selectedEntries }, verifiedPrefixEntries: verification.verifiedPrefixEntries,
            retainedMatches, chainEntries: this.auditChainEntries.length, retainedEntries: this.auditLog.entries.length,
            head: this.auditChainHead };
          }
          const consistent = await verifyAuditChain(this.auditChainEntries, this.auditChainHead, this.auditChainAnchor) &&
            this.auditChainEntries.length <= AUDIT_CHAIN_MAX_ENTRIES &&
            (this.auditLog.entries.length > 0 || this.auditChainHead === this.auditChainAnchor) &&
            retainedAuditChainMatches(this.auditChainEntries, this.auditLog, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          return { integrity: consistent ? 'verified' : 'invalid', chainEntries: this.auditChainEntries.length,
            retainedEntries: this.auditLog.entries.length, head: this.auditChainHead };
        },
        exportAdminAudit: async url => {
          const stored = await ctx.storage.get<unknown>([AUDIT_FILTER_PRESETS]);
          const exportUrl = applyAuditFilterPreset(url, stored.get(AUDIT_FILTER_PRESETS));
          if (exportUrl.searchParams.get('scope') !== 'proof') return auditExport(this.auditLog, exportUrl, Date.now(), undefined,
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          const integrity = await verifyAuditChain(this.auditChainEntries, this.auditChainHead, this.auditChainAnchor) &&
            this.auditChainEntries.length <= AUDIT_CHAIN_MAX_ENTRIES &&
            (this.auditLog.entries.length > 0 || this.auditChainHead === this.auditChainAnchor) &&
            retainedAuditChainMatches(this.auditChainEntries, this.auditLog, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          const retainedCount = Math.min(this.auditLog.entries.length, this.auditChainEntries.length);
          return auditExport(this.auditLog, exportUrl, Date.now(), { integrity: integrity ? 'verified' : 'invalid',
            globalHead: this.auditChainHead, chainEntries: this.auditChainEntries.length,
            expectedRetainedEntries: this.auditLog.entries.length,
            entries: retainedCount ? this.auditChainEntries.slice(-retainedCount) : [] },
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        verifyAdminAuditEvidence: async () => {
          const stored = await ctx.storage.get<unknown>(['audit-log', AUDIT_RETENTION_POLICY]);
          const nowMs = Date.now();
          const retention = readAuditRetentionPolicy(stored.get(AUDIT_RETENTION_POLICY));
          const retentionMs = auditRetentionDuration(retention.policy.maxAgeDays);
          return { ...verifyAuditExportEvidence(stored.get('audit-log'), nowMs, retentionMs), retentionPolicy: {
            ...retention.policy, retentionMs, degraded: retention.degraded } };
        },
        verifyAdminAuditEvidenceBatch: async input => {
          const stored = await ctx.storage.get<unknown>([AUDIT_RETENTION_POLICY]);
          const retention = readAuditRetentionPolicy(stored.get(AUDIT_RETENTION_POLICY));
          const retentionMs = auditRetentionDuration(retention.policy.maxAgeDays);
          return { ...verifyAuditExportEvidenceBatch(input, Date.now(), retentionMs), retentionPolicy: {
            ...retention.policy, retentionMs, degraded: retention.degraded } };
        },
        recordAuditSigningRotationEvent: async (event: Omit<SigningRotationEvent, 'id' | 'at'>) => {
          await ctx.storage.transaction(async transaction => {
            const stored = await transaction.get(AUDIT_SIGNING_ROTATION);
            const next = appendSigningRotationAudit(stored, event, Date.now());
            await transaction.put({ [AUDIT_SIGNING_ROTATION]: next });
          });
        },
        auditSigningRotationReport: async (query: SigningRotationReportQuery) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_SIGNING_ROTATION]);
          return signingRotationReport(stored.get(AUDIT_SIGNING_ROTATION), query, Date.now());
        },
        auditSigningRotationNotices: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_SIGNING_ROTATION_NOTICES]);
          const read = readAuditSigningRotationNoticeState(stored.get(AUDIT_SIGNING_ROTATION_NOTICES), Date.now());
          this.rotationNoticeState = read.state;
          this.rotationNoticeDegraded = read.degraded;
          return { schedule: this.rotationNoticeSchedule,
            preview: this.rotationNoticeSchedule ? previewAuditSigningRotationNotices(this.rotationNoticeSchedule) : null,
            notices: read.degraded ? [] : read.state.notices, degraded: read.degraded || this.rotationNoticeConfigDegraded };
        },
        acknowledgeAuditSigningRotationNotice: async id => {
          const nowMs = Date.now();
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_SIGNING_ROTATION_NOTICES);
            const update = acknowledgeAuditSigningRotationNotice(current, id, nowMs);
            if (update.changed) await transaction.put({ [AUDIT_SIGNING_ROTATION_NOTICES]: update.state });
            return update;
          });
          this.rotationNoticeState = result.state;
          this.rotationNoticeDegraded = false;
          this.rotationNoticeRetryAt = Infinity;
          return { changed: result.changed, notice: result.notice };
        },
        auditExportTemplates: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATES]);
          return readAuditExportTemplates(stored.get(AUDIT_EXPORT_TEMPLATES));
        },
        auditExportTemplateDiff: async (id, fromRevision, toRevision) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATES]);
          return diffAuditExportTemplateRevisions(stored.get(AUDIT_EXPORT_TEMPLATES), id, fromRevision, toRevision);
        },
        auditExportTemplateAudit: async (query: AuditExportTemplateAuditQuery) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATE_AUDIT]);
          return queryAuditExportTemplateAudit(stored.get(AUDIT_EXPORT_TEMPLATE_AUDIT), query);
        },
        exportAuditExportTemplateAudit: async (query: AuditExportTemplateAuditQuery, format) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATE_AUDIT]);
          return exportAuditExportTemplateAudit(stored.get(AUDIT_EXPORT_TEMPLATE_AUDIT), query, format);
        },
        auditExportTemplateRollback: async request => {
          const isApply = !!request && typeof request === 'object' && !Array.isArray(request) &&
            (request as Record<string, unknown>).action === 'apply';
          if (!isApply) {
            const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATES]);
            return (await planAuditExportTemplateRollback(stored.get(AUDIT_EXPORT_TEMPLATES), request)).result;
          }
          return ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_EXPORT_TEMPLATES);
            const auditInput = await transaction.get(AUDIT_EXPORT_TEMPLATE_AUDIT);
            const currentRead = readAuditExportTemplates(current);
            const previous = currentRead.state.templates.find(template => template.id ===
              ((request as Record<string, unknown>).id as string));
            const planned = await planAuditExportTemplateRollback(current, request);
            if (!planned.state) throw new PublicError('审计导出模板回滚未生成变更');
            const audit = appendAuditExportTemplateAudit(auditInput, { action: 'rollback', templateId: planned.result.id,
              previousRevision: previous?.revision ?? null, revision: planned.result.newRevision,
              targetRevision: planned.result.targetRevision, stateRevision: planned.result.newStateRevision,
              changedFields: planned.result.changes.map(change => change.field),
              ...(planned.result.changes.some(change => change.field === 'access')
                ? { accessBefore: previous?.access ?? null, accessAfter: planned.result.template.access } : {}) }, Date.now());
            await transaction.put({ [AUDIT_EXPORT_TEMPLATES]: planned.state, [AUDIT_EXPORT_TEMPLATE_AUDIT]: audit.state });
            return planned.result;
          });
        },
        updateAuditExportTemplates: async command => {
          if (command && typeof command === 'object' && !Array.isArray(command) &&
              (command as Record<string, unknown>).action === 'restore') {
            throw new PublicError('审计导出模板回滚必须先预览并确认');
          }
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_EXPORT_TEMPLATES);
            const auditInput = await transaction.get(AUDIT_EXPORT_TEMPLATE_AUDIT);
            try {
              const change = updateAuditExportTemplates(current, command);
              if (!change) return { change: null, error: null };
              const parsed = readAuditExportTemplates(current);
              const action = change.result.action === 'created' ? 'create' :
                change.result.action === 'deleted' ? 'delete' : 'update';
              const requestedId = command && typeof command === 'object' && !Array.isArray(command) &&
                typeof (command as Record<string, unknown>).id === 'string' ? (command as Record<string, unknown>).id : '';
              const previous = parsed.state.templates.find(template => template.id === requestedId);
              const next = 'template' in change.result ? change.result.template : null;
              const templateId = next?.id ?? previous?.id;
              if (!templateId) throw new PublicError('审计导出模板变更目标不存在');
              const changedFields = action === 'create' || action === 'delete' ? ['name', 'filters', 'output', 'access'] as const :
                (['name', 'filters', 'output', 'access'] as const).filter(field =>
                  JSON.stringify(previous?.[field]) !== JSON.stringify(next?.[field]));
              const permissionChanged = action === 'create' || action === 'delete' || changedFields.includes('access');
              const audit = appendAuditExportTemplateAudit(auditInput, { action, templateId,
                previousRevision: previous?.revision ?? null, revision: next?.revision ?? null, targetRevision: null,
                stateRevision: change.state.revision, changedFields: [...changedFields],
                ...(permissionChanged ? { accessBefore: previous?.access ?? null, accessAfter: next?.access ?? null } : {}) }, Date.now());
              await transaction.put({ [AUDIT_EXPORT_TEMPLATES]: change.state, [AUDIT_EXPORT_TEMPLATE_AUDIT]: audit.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        executeAuditExportTemplate: async (url, requesterRole = 'admin') => {
          const stored = await ctx.storage.get<unknown>([AUDIT_EXPORT_TEMPLATES]);
          const nowMs = Date.now();
          const templates = stored.get(AUDIT_EXPORT_TEMPLATES);
          const revisionText = url.searchParams.get('revision');
          const revision = revisionText === null ? undefined : Number(revisionText);
          const templateId = url.searchParams.get('id') || '';
          const template = resolveAuditExportTemplate(templates, templateId, nowMs, revision);
          const exportUrl = auditExportTemplateExecutionUrl(url, templates, nowMs, requesterRole);
          const result = auditExport(this.auditLog, exportUrl, nowMs, undefined,
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          if (!template) throw new PublicError('审计导出模板不存在');
          return { ...result, templateId: template.id, templateRevision: template.revision };
        },
        auditTrends: async (query: AuditTrendQuery) => auditTrendReport(this.auditLog, query, Date.now(),
          auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays)),
        downloadAuditTrends: async (query: AuditTrendQuery, format: 'json' | 'ndjson' | 'csv') =>
          auditTrendDownload(this.auditLog, query, format, Date.now(), auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays)),
        auditTrendProfiles: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_TREND_PROFILES]);
          return readAuditTrendProfiles(stored.get(AUDIT_TREND_PROFILES));
        },
        auditTrendProfileStatistics: async () => {
          const stored = await ctx.storage.get<unknown>([AUDIT_TREND_PROFILES]);
          return auditTrendProfileStatistics(stored.get(AUDIT_TREND_PROFILES), this.auditLog, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        auditTrendProfileBatchStatistics: async (profileIds, days) => {
          const stored = await ctx.storage.get<unknown>([AUDIT_TREND_PROFILES]);
          return auditTrendProfileBatchStatistics(stored.get(AUDIT_TREND_PROFILES), this.auditLog,
            { profileIds, days, format: null, view: null }, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        auditTrendProfileComparison: async query => {
          const stored = await ctx.storage.get<unknown>([AUDIT_TREND_PROFILES, AUDIT_TREND_COMPARISONS]);
          const comparison = query.comparisonId === undefined ? null :
            findAuditTrendComparison(stored.get(AUDIT_TREND_COMPARISONS), query.comparisonId);
          const resolved = comparison === null ? query : { ...query, leftId: comparison.leftId, rightId: comparison.rightId };
          return auditTrendProfileComparison(stored.get(AUDIT_TREND_PROFILES), this.auditLog, resolved, Date.now(),
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
        },
        auditTrendProfileComparisons: async query => {
          const stored = await ctx.storage.get<unknown>([AUDIT_TREND_COMPARISONS]);
          return listAuditTrendComparisons(stored.get(AUDIT_TREND_COMPARISONS), query);
        },
        manageAuditTrendComparisons: async command => {
          const change = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_TREND_COMPARISONS);
            try {
              const result = manageAuditTrendComparisons(current, command);
              if (result.changed) await transaction.put({ [AUDIT_TREND_COMPARISONS]: result.state });
              return { change: result, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (change.error) throw new PublicError(change.error);
          return change.change!;
        },
        updateAuditTrendProfiles: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(AUDIT_TREND_PROFILES);
            try {
              const change = updateAuditTrendProfiles(current, command);
              if (!change) return { change: null, error: null };
              await transaction.put({ [AUDIT_TREND_PROFILES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        healthReportProfiles: async query => {
          const stored = await ctx.storage.get<unknown>([HEALTH_REPORT_PROFILES]);
          return filterHealthReportProfiles(stored.get(HEALTH_REPORT_PROFILES), query);
        },
        updateHealthReportProfiles: async command => {
          const result = await ctx.storage.transaction(async transaction => {
            const current = await transaction.get(HEALTH_REPORT_PROFILES);
            try {
              const change = updateHealthReportProfiles(current, command);
              if (!change) return { change: null, error: null };
              await transaction.put({ [HEALTH_REPORT_PROFILES]: change.state });
              return { change, error: null };
            } catch (error) {
              if (!(error instanceof PublicError)) throw error;
              return { change: null, error: error.message };
            }
          });
          if (result.error) throw new PublicError(result.error);
          return result.change;
        },
        sourceLabels: ids => sourceLabelsView(this.sourceLabelState, ids),
        setSourceLabels: (id, value, existingIds) => {
          this.sourceLabelState = setSourceLabels(pruneSourceLabels(this.sourceLabelState, existingIds), id, value);
        },
        forgetSourceLabels: id => { delete this.sourceLabelState.entries[id]; },
        regionalProbes: ids => regionalProbeReport(this.regionalState, ids),
        recordRegionalProbes: batch => { this.regionalState = applyRegionalProbes(this.regionalState, batch); },
        registerSignedLink: (claims, tokenSha256, issuedAt) => {
          if (this.signedLinksDegraded) throw new SignedLinksStorageCorruptionError();
          this.signedLinks = registerSignedLink(this.signedLinks, claims, tokenSha256, issuedAt);
        },
        revokeSignedLink: nonce => {
          if (this.signedLinksDegraded) throw new SignedLinksStorageCorruptionError();
          this.signedLinks = revokeSignedLink(this.signedLinks, nonce);
        },
        isSignedLinkActive: claims => !this.signedLinksDegraded && isSignedLinkActive(this.signedLinks, claims),
        previewSignedLinkRevocation: tokenSha256 => {
          if (this.signedLinksDegraded) throw new SignedLinksStorageCorruptionError();
          return previewSignedLinkRevocation(this.signedLinks, tokenSha256);
        },
        applySignedLinkRevocation: (tokenSha256, expectedRevision, expectedCount) => {
          if (this.signedLinksDegraded) throw new SignedLinksStorageCorruptionError();
          const result = revokeSignedLinksForToken(this.signedLinks, tokenSha256, expectedRevision, expectedCount);
          if (result.conflict) return result;
          this.signedLinks = result.state;
          return { conflict: false as const, changed: result.changed, revoked: result.revoked,
            stateRevision: result.stateRevision, preview: result.preview };
        },
        previewHealthAlerts: (config, trends) => previewHealthAlerts(config, trends, this.healthAlerts),
        evaluateHealthAlerts: (config, trends) => {
          const result = evaluateHealthAlerts(config, trends, this.healthAlerts);
          this.healthAlerts = result.state;
          return result.report;
        },
        evaluateHealthAlertsWithInbox: async (config, trends) => {
          const result = evaluateHealthAlerts(config, trends, this.healthAlerts);
          await ctx.storage.transaction(async transaction => {
            const inbox = recordHealthAlertInboxEvaluation(await transaction.get(HEALTH_ALERT_INBOX), result.report);
            const writes: Record<string, unknown> = { 'health-alerts': result.state };
            if (inbox.changed || inbox.migrated) writes[HEALTH_ALERT_INBOX] = inbox.state;
            await transaction.put(writes);
          });
          this.healthAlerts = result.state;
          this.savedHealthAlerts = JSON.stringify(result.state);
          return result.report;
        },
        healthAlertInbox: async (query: HealthAlertInboxQuery) => {
          const storedInbox = await ctx.storage.get<unknown>(HEALTH_ALERT_INBOX);
          return queryHealthAlertInbox(storedInbox, query);
        },
        exportHealthAlertInbox: async (query, format) => {
          const storedInbox = await ctx.storage.get<unknown>(HEALTH_ALERT_INBOX);
          return exportHealthAlertInbox(storedInbox, query, format);
        },
        healthAlertInboxAudit: async query => {
          const storedInbox = await ctx.storage.get<unknown>(HEALTH_ALERT_INBOX);
          return queryHealthAlertInboxAudit(storedInbox, query);
        },
        exportHealthAlertInboxAudit: async (query, format) => {
          const storedInbox = await ctx.storage.get<unknown>(HEALTH_ALERT_INBOX);
          return exportHealthAlertInboxAudit(storedInbox, query, format);
        },
        healthAlertInboxIntegrity: async () => {
          const storedInbox = await ctx.storage.get<unknown>(HEALTH_ALERT_INBOX);
          return buildHealthAlertInboxIntegrityReport(storedInbox);
        },
        updateHealthAlertInbox: async command => ctx.storage.transaction(async transaction => {
          const current = await transaction.get(HEALTH_ALERT_INBOX);
          const update = updateHealthAlertInbox(current, command);
          if (!update) return null;
          if (update.changed) await transaction.put({ [HEALTH_ALERT_INBOX]: update.state });
          return update;
        }),
        routeAlertChannels: async (policy, events, persistState) => {
          const nowMs = Date.now();
          if (persistState) {
            return ctx.storage.transaction(async transaction => {
              const current = readAlertChannelState(await transaction.get(ALERT_CHANNEL_ROUTING_STATE), nowMs);
              if (current.degraded) throw new PublicError('告警渠道状态存储损坏');
              const report = planAlertChannels(policy, events, current.state, nowMs);
              if (JSON.stringify(report.state) !== JSON.stringify(current.state)) {
                await transaction.put({ [ALERT_CHANNEL_ROUTING_STATE]: report.state });
              }
              return report;
            });
          }
          const stored = await ctx.storage.get<unknown>([ALERT_CHANNEL_ROUTING_STATE]);
          const current = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), nowMs);
          if (current.degraded) throw new PublicError('告警渠道状态存储损坏');
          return planAlertChannels(policy, events, current.state, nowMs);
        },
        dataWriteSerialized: true,
        memo: (key, ttl, load) => this.cache.memo(key, ttl, load),
        invalidate: key => key ? this.cache.delete(key) : this.cache.clear(),
        status: settings => this.status(settings),
        sourceChanges: () => [...this.syncObservations.changes].reverse(),
        sourceRedriveBudget: sourceId => sourceRedriveBudgetView(this.syncObservations, Date.now(), sourceId),
        sourceRedriveReport: params => redriveReport(this.redriveHistory, params),
        redriveSubscriptions: () => redriveSubscriptionView(this.subscriptions),
        redriveAudit: async query => redriveAuditPage(await this.ctx.storage.get(redriveAuditKeys[query.history]), query),
        exportRedriveAudit: async query => redriveAuditDownload(await this.ctx.storage.get(redriveAuditKeys[query.history]), query),
        recordRedactionAudit: async event => {
          const key = redriveAuditKeys.redaction;
          await this.ctx.storage.put({ [key]: appendRedriveAudit(await this.ctx.storage.get(key), event) });
        },
        redrivePreviewData: (input, nowMs) => redrivePreviewData(this.subscriptions, input, nowMs),
        reviewRedriveMerge: async input => {
          const result = await planRedriveMerge(this.subscriptions, input);
          const { plan, stale, next } = result;
          if (input.action === 'resolve_merge') {
            const key = redriveAuditKeys.resolutions;
            const history = appendRedriveAudit(await this.ctx.storage.get(key), resolutionEvent(result));
            if (next) await this.persistSubscriptions(next, history);
            else await this.ctx.storage.put({ [key]: history });
          }
          return { plan, stale, view: next ? redriveSubscriptionView(next) : null };
        },
        updateRedriveSubscriptions: async input => {
          await this.persistSubscriptions(updateRedriveSubscriptions(this.subscriptions, input));
          return redriveSubscriptionView(this.subscriptions);
        },
        replaySourceDeadLetter: id => replaySourceDeadLetter(database, id, this.syncObservations, this.persistInbox),
        probeDecisions: () => [...(this.scheduler.probeFairness?.recent ?? [])].reverse(),
        probeFairnessAudit: () => probeFairnessAudit(this.scheduler.probeFairness, Date.now()),
        probeRecoveryReview: params => {
          const report = probeRecoveryReviewView(this.recoveryReviews, Date.now(), params);
          const audit = new Map(this.auditLog.entries.map(entry => [entry.id, entry]));
          return { ...report, entries: report.entries.map(entry => {
            const event = audit.get(entry.auditId);
            const auditRetained = event?.action === 'POST /api/health/probe-fairness/emergency-recovery' && event.status === entry.status &&
              Date.parse(event.at) >= entry.at;
            return { ...entry, auditRetained };
          }) };
        },
        calibrationRollbackHistory: params => calibrationRollbackHistory(this.recoveryReviews, params),
        calibrateReviewSensitivity: () => calibrateReviewSensitivity(this.recoveryReviews),
        updateProbeRecoveryReview: async input => {
          const reviews = input.action === 'set_sensitivity' || input.action === 'set_auto_calibration' || input.action === 'rollback_calibration'
            ? updateReviewSensitivity(this.recoveryReviews, input) : updateProbeRecoveryTags(this.recoveryReviews, input);
          if (!reviews) return false;
          if (reviews !== this.recoveryReviews) await this.persistScheduledState({}, this.scheduler.probeFairness, reviews);
          return true;
        },
        authorizeProbeRecovery: async (decisionAt, cooldownUntil) => {
          const now = Date.now();
          const current = this.scheduler.probeFairness;
          const approved = authorizeProbeRecovery(current, decisionAt, cooldownUntil, now);
          const reviews = recordProbeRecoveryReview(this.recoveryReviews, current, decisionAt, cooldownUntil,
            approved !== null, this.auditLog.sequence + 1, now);
          await this.persistScheduledState({}, approved ?? current, reviews);
          if (!approved) return null;
          this.scheduler.probeFairness = approved;
          return probeFairnessAudit(approved, now).weightRollback;
        },
        deliverSourceChanges: () => this.flushSourceChanges(),
        recordSourceSync: (sourceId, outcome, counts) => {
          const at = Date.now();
          this.syncObservations = recordSourceSync(this.syncObservations, sourceId, outcome, at, counts);
          this.sourceGovernance = recordSourceGovernance(this.sourceGovernance, sourceId, outcome, at);
          if (!this.sourceSyncHistoryDegraded) {
            try { this.sourceSyncHistory = appendSourceSyncHistory(this.sourceSyncHistory, sourceId, outcome, at, counts); }
            catch (error) {
              if (!(error instanceof SourceSyncHistoryStorageCorruptionError)) throw error;
              this.sourceSyncHistoryDegraded = true;
            }
          }
        },
        forgetSourceSync: (sourceId: string) => {
          this.syncObservations = forgetSourceSync(this.syncObservations, sourceId);
          this.sourceGovernance = forgetSourceGovernance(this.sourceGovernance, sourceId);
          this.subscriptions = removeRedriveSubscriptions(this.subscriptions, item => item.sourceId === sourceId);
        },
        sourceGovernanceStatus: (sourceId: string) => sourceGovernanceProfile(this.sourceGovernance, sourceId),
        sourceSyncStatus: (sourceId: string) => ({ ...sourceSyncObservation(this.syncObservations, sourceId),
          scheduledAttemptAt: Object.hasOwn(this.scheduler.syncAttempts || {}, sourceId)
            ? this.scheduler.syncAttempts![sourceId] : null,
          quotaPausedUntil: this.scheduler.quotaPausedUntil }),
        sourceSyncHistory: (query: SourceSyncHistoryQuery) => {
          if (this.sourceSyncHistoryDegraded) throw new SourceSyncHistoryStorageCorruptionError();
          return querySourceSyncHistory(this.sourceSyncHistory, query);
        },
        sourceSyncHistoryExport: (query: SourceSyncHistoryExportQuery) => {
          if (this.sourceSyncHistoryDegraded) throw new SourceSyncHistoryStorageCorruptionError();
          return sourceSyncHistoryDownload(this.sourceSyncHistory, query);
        },
        admitSourceMutation: () => {
          const result = admitSourceMutation(this.syncObservations);
          this.syncObservations = result.state;
          return result.retrySeconds;
        },
        subscriptionDownload: (id, recordStatistics = true, countGlobal = true) => this.downloads.admit(id, recordStatistics, countGlobal),
        recordSubscriptionDownload: id => this.downloads.recordDownload(id),
        recordDistributionOutcome: (outcome, format, transfer) => this.downloads.recordOutcome(outcome, format, transfer),
        reserveHealthQueue: async count => {
          const reservation = reserveHealthQueue(this.scheduler, count);
          this.scheduler = reservation.state;
          await this.persistScheduledState({});
          if (!reservation.allowed) throw new AppSignal('FREE_HEALTH_BUDGET');
        },
      } };
    });
  }

  private async serialized<T>(work: () => Promise<T>): Promise<T> {
    await this.ready;
    const operation = this.tail.then(work, work);
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private status(settings: Settings): Record<string, unknown> {
    const policy = getFreePolicy(this.scheduler.nodeCount, settings.check_interval_min, settings.check_concurrency);
    const paused = Math.max(this.scheduler.healthPausedUntil, this.scheduler.quotaPausedUntil);
    return { ...policy, limited_reason: policy.explanation,
      health_budget_remaining: Math.max(0, FREE_HEALTH_DAILY_WRITES - this.scheduler.healthWrites),
      health_paused_until: paused > Date.now() ? paused : null,
      usage: this.guard.view(), cache_ttl_s: CACHE_TTL_MS / 1000,
      backup: this.scheduler.backupStatus || null,
      distribution: this.downloads.view(),
      scheduler: { next_health_at: this.scheduler.due.health, last_phase: this.scheduler.lastPhase,
        last_error: this.scheduler.lastError || null },
    };
  }

  private policyBundle(): ConfigPolicyBundle {
    return structuredClone({ distributionOrder: this.orderPolicy, smartGroups: this.groupPolicy, retention: this.retention, exportTemplate: this.templatePolicy });
  }

  private async previewRetentionCleanup() {
    const current = Date.now();
    let pending = await this.ctx.storage.get<StoredRetentionPlan>('retention-pending-plan');
    let preview = await this.ctx.storage.get<StoredRetentionPlan>('retention-preview-plan');
    if (pending && pending.stage !== 'applying' && !this.retentionPlanUsesCurrentPolicy(pending)) {
      await this.ctx.storage.delete('retention-pending-plan');
      pending = undefined;
    }
    if (preview && preview.stage !== 'applying' && !this.retentionPlanUsesCurrentPolicy(preview)) {
      await this.ctx.storage.delete('retention-preview-plan');
      preview = undefined;
    }
    if (pending?.stage === 'applying' || preview?.stage === 'applying') throw new PublicError('数据保留计划正在执行');
    if (preview?.stage === 'preview' && preview.expiresAt > current) return this.retentionPlanSummary(preview);
    if (pending?.stage === 'scheduled-pending' && pending.expiresAt > current) return this.retentionPlanSummary(pending);
    const stored = await this.buildRetentionPlan('preview');
    await this.ctx.storage.put({ 'retention-preview-plan': stored });
    return this.retentionPlanSummary(stored);
  }

  private async scheduleRetentionCleanup() {
    const current = Date.now();
    let pending = await this.ctx.storage.get<StoredRetentionPlan>('retention-pending-plan');
    if (pending && pending.stage !== 'applying' && !this.retentionPlanUsesCurrentPolicy(pending)) {
      await this.ctx.storage.delete('retention-pending-plan');
      pending = undefined;
    }
    if (pending?.stage === 'applying') return pending;
    if (pending?.stage === 'scheduled-pending' && pending.expiresAt > current) return pending;
    const stored = await this.buildRetentionPlan('scheduled-pending');
    await this.ctx.storage.put({ 'retention-pending-plan': stored });
    return stored;
  }

  private retentionPlanUsesCurrentPolicy(stored: StoredRetentionPlan): boolean {
    return stored?.plan?.policy?.mode === this.retention.mode;
  }

  private async assertRetentionPolicyChangeAllowed() {
    const stored = await this.ctx.storage.get<unknown>(['retention-pending-plan', 'retention-preview-plan']);
    for (const key of ['retention-pending-plan', 'retention-preview-plan']) {
      if ((stored.get(key) as StoredRetentionPlan | undefined)?.stage === 'applying') {
        throw new PublicError('数据保留计划正在执行，暂不能切换策略');
      }
    }
  }

  private async buildRetentionPlan(stage: StoredRetentionPlan['stage']): Promise<StoredRetentionPlan> {
    const current = Date.now();
    const rows = (await this.application.DB.prepare('SELECT id,CASE WHEN length(history)<=65536 AND length(CAST(history AS BLOB))<=65536 THEN history ELSE NULL END AS history FROM nodes WHERE id>? ORDER BY id LIMIT ?')
      .bind(this.cleanupState.cursor, RETENTION_BATCH_SIZE).all<{ id: string; history: string | null }>()).results;
    let selectedRows = rows;
    let plan: RetentionHistoryPlan;
    for (;;) {
      const usableRows = selectedRows.filter((row): row is { id: string; history: string } => typeof row.history === 'string');
      try {
        plan = await createRetentionHistoryPlan(usableRows, this.retention, current);
        break;
      } catch (error) {
        if (!(error instanceof PublicError) || !error.message.includes('回滚快照超过 96 KiB 限制')) throw error;
        if (selectedRows.length <= 1) {
          plan = await createRetentionHistoryPlan([], this.retention, current);
          return { plan, stage, createdAt: current, expiresAt: current + RETENTION_ROLLBACK_TTL_MS,
            cursorBefore: this.cleanupState.cursor, cursorAfter: rows.length === 1 ? '' : selectedRows[0].id,
            complete: rows.length === 1, scanned: 1 };
        }
        selectedRows = selectedRows.slice(0, Math.max(1, Math.floor(selectedRows.length / 2)));
      }
    }
    const complete = selectedRows.length === rows.length && rows.length < RETENTION_BATCH_SIZE;
    return { plan, stage, createdAt: current, expiresAt: current + RETENTION_ROLLBACK_TTL_MS,
      cursorBefore: this.cleanupState.cursor, cursorAfter: complete ? '' : selectedRows.length ? selectedRows[selectedRows.length - 1].id : '',
      complete, scanned: selectedRows.length };
  }

  private retentionPlanSummary(stored: StoredRetentionPlan) {
    return { ...retentionPlanView(stored.plan), digest: stored.plan.digest, expiresAt: stored.expiresAt,
      scanned: stored.scanned, complete: stored.complete };
  }

  private async applyRetentionCleanup(digest: string) {
    const current = Date.now();
    const candidates = [
      ['retention-pending-plan', await this.ctx.storage.get<StoredRetentionPlan>('retention-pending-plan')],
      ['retention-preview-plan', await this.ctx.storage.get<StoredRetentionPlan>('retention-preview-plan')],
    ] as const;
    const selected = candidates.find(([, value]) => value && ['preview', 'scheduled-pending', 'applying'].includes(value.stage) &&
      (value.stage === 'applying' || value.expiresAt > current) && value.plan.digest === digest);
    if (!selected) {
      const rollback = await this.ctx.storage.get<StoredRetentionPlan>('retention-rollback-plan');
      if (rollback?.stage === 'applied' && rollback.expiresAt > current && rollback.plan.digest === digest) {
        return { changed: 0, digest, expiresAt: rollback.expiresAt, scanned: rollback.scanned, complete: rollback.complete };
      }
      throw new PublicError('数据保留计划已失效或摘要不匹配');
    }
    const [sourceKey, pending] = selected;
    if (!pending) throw new PublicError('数据保留计划不存在');
    if (pending.stage !== 'applying' && !this.retentionPlanUsesCurrentPolicy(pending)) {
      await this.ctx.storage.delete(sourceKey);
      throw new PublicError('数据保留策略已变化，请重新生成计划');
    }
    if (pending.stage !== 'applying') await this.ctx.storage.put({ [sourceKey]: { ...pending, stage: 'applying' } });
    let result;
    try { result = await applyRetentionHistoryPlan(this.application.DB, pending.plan); }
    catch (error) {
      await this.ctx.storage.put({ [sourceKey]: { ...pending, stage: pending.stage } });
      throw error;
    }
    const applied = { ...pending, stage: 'applied' as const, createdAt: current, expiresAt: current + RETENTION_ROLLBACK_TTL_MS };
    await this.ctx.storage.put({ 'retention-rollback-plan': applied });
    await this.ctx.storage.delete(sourceKey);
    this.cleanupState.cursor = pending.cursorAfter;
    this.cleanupState.nextAt = current + (pending.complete ? RETENTION_SCAN_INTERVAL_MS : 60_000);
    if (result.changed) this.cache.clear();
    return { changed: result.changed, digest, expiresAt: applied.expiresAt, scanned: pending.scanned, complete: pending.complete };
  }

  private async rollbackRetentionCleanup(digest: string) {
    const current = Date.now();
    const rollback = await this.ctx.storage.get<StoredRetentionPlan>('retention-rollback-plan');
    if (rollback?.stage === 'rolled-back' && rollback.expiresAt > current && rollback.plan.digest === digest) return { rolledBack: 0, digest };
    if (!rollback || rollback.stage !== 'applied' || rollback.expiresAt <= current || rollback.plan.digest !== digest) {
      throw new PublicError('数据保留回滚快照已失效或摘要不匹配');
    }
    const result = await rollbackRetentionHistoryPlan(this.application.DB, rollback.plan);
    this.cleanupState.cursor = rollback.cursorBefore;
    this.cleanupState.nextAt = current + 60_000;
    await this.ctx.storage.put({ 'retention-rollback-plan': { ...rollback, stage: 'rolled-back' } });
    if (result.rolledBack) this.cache.clear();
    return { rolledBack: result.rolledBack, digest };
  }

  private applyPolicies(policies: ConfigPolicyBundle) {
    const retentionChanged = JSON.stringify(this.retention) !== JSON.stringify(policies.retention);
    this.orderPolicy = structuredClone(policies.distributionOrder);
    this.groupPolicy = structuredClone(policies.smartGroups);
    this.retention = structuredClone(policies.retention);
    this.templatePolicy = structuredClone(policies.exportTemplate);
    this.cache.clear();
    if (retentionChanged) this.cleanupState = { nextAt: 0, cursor: '', metadataAt: 0 };
  }

  private changePolicies(policies: ConfigPolicyBundle) {
    this.policyHistory = recordConfigChange(this.policyHistory, this.policyBundle(), policies);
    this.applyPolicies(policies);
  }

  private persistAuditLog(): Promise<void> {
    const snapshot = structuredClone(this.auditLog);
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.savedAuditLog) return Promise.resolve();
    if (serialized === this.queuedAuditLog) return this.auditPendingWrite;
    this.queuedAuditLog = serialized;
    const write = this.auditPersistence.then(async () => {
      try {
        if (serialized === this.savedAuditLog) return;
        let chainEntries = [...this.auditChainEntries];
        let chainAnchor = this.auditChainAnchor;
        let chainHealthy = this.auditChainHealthy;
        if (chainHealthy) {
          for (const entry of snapshot.entries) {
            const existing = chainEntries.find(candidate => candidate.id === entry.id);
            if (existing) {
              if (existing.hash !== await hashAuditEntry(entry, existing.previousHash)) {
                chainHealthy = false;
                break;
              }
            } else if (entry.id > (chainEntries.at(-1)?.id ?? 0)) {
              chainEntries.push(await appendChainedAuditEntry(chainEntries, entry, chainAnchor));
            } else {
              chainHealthy = false;
              break;
            }
          }
          while (chainEntries.length > AUDIT_CHAIN_MAX_ENTRIES) chainAnchor = chainEntries.shift()!.hash;
          let expected = chainEntries.at(-1)?.hash ?? chainAnchor;
          chainHealthy = chainHealthy && await verifyAuditChain(chainEntries, expected, chainAnchor) &&
            retainedAuditChainMatches(chainEntries, { ...this.auditLog, entries: snapshot.entries }, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          if (chainHealthy) {
            if (!snapshot.entries.length && chainEntries.length) {
              chainAnchor = expected;
              chainEntries = [];
              expected = chainAnchor;
            }
            this.auditChainEntries = chainEntries;
            this.auditChainAnchor = chainAnchor;
            this.auditChainHead = expected;
          }
        }
        this.auditChainHealthy = chainHealthy;
        let failure: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const update: Record<string, unknown> = { 'audit-log': snapshot };
            if (chainHealthy) {
              update['audit-chain'] = { anchor: chainAnchor, entries: chainEntries };
              update['audit-chain-head'] = this.auditChainHead;
              update['audit-chain-initialized'] = true;
            }
            await this.ctx.storage.put(update);
            this.savedAuditLog = serialized;
            return;
          } catch (error) {
            failure = error;
            if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
          }
        }
        throw failure ?? new Error('audit_persistence_failed');
      } finally {
        if (this.queuedAuditLog === serialized) this.queuedAuditLog = '';
      }
    });
    this.auditPendingWrite = write;
    this.auditPersistence = write.catch(error => { console.error('audit_persistence_failed', error); });
    if (typeof this.ctx.waitUntil === 'function') this.ctx.waitUntil(this.auditPersistence);
    return write;
  }

  private persistInbox = async (next: SyncObservationsState, batch?: RedriveResultBatch) => {
    if (batch) {
      this.redriveHistory = recordRedriveBatch(this.redriveHistory, batch);
      this.syncObservations = next;
      await this.ctx.storage.put({ 'sync-observations': next, 'redrive-history': this.redriveHistory });
      this.savedRedriveHistory = this.redriveHistory;
    } else {
      await this.ctx.storage.put({ 'sync-observations': next });
      this.syncObservations = next;
    }
    this.savedSyncObservations = JSON.stringify(next);
  };

  private async flushSourceChanges() {
    try {
      this.nextDeliveryAt = await deliverSourceChanges(this.application.DB, this.syncObservations, this.persistInbox);
    } catch {
      this.nextDeliveryAt = Date.now() + 60_000;
    }
  }

  private nextAuditSigningRotationNoticeAt(nowMs = Date.now()) {
    if (!this.rotationNoticeSchedule || this.rotationNoticeConfigDegraded) return Infinity;
    if (this.rotationNoticeDegraded) return this.rotationNoticeRetryAt;
    const scheduled = this.rotationNoticeSchedule.grace.flatMap(key => {
      const existing = this.rotationNoticeState.notices.find(notice => notice.keyId === key.keyId && notice.expiresAt === key.expiresAt);
      if (existing && existing.status !== 'cancelled') return [];
      return [Math.max(0, key.expiresAt - this.rotationNoticeSchedule!.warningBeforeMs)];
    });
    return Math.min(...scheduled, Infinity);
  }

  private async reconcileAuditSigningRotationNotices(nowMs: number) {
    if (!this.rotationNoticeSchedule || this.rotationNoticeConfigDegraded) return;
    try {
      const result = await this.ctx.storage.transaction(async transaction => {
        const current = await transaction.get(AUDIT_SIGNING_ROTATION_NOTICES);
        const update = enqueueAuditSigningRotationNotices(current, this.rotationNoticeSchedule, nowMs);
        if (update.changed) await transaction.put({ [AUDIT_SIGNING_ROTATION_NOTICES]: update.state });
        return update;
      });
      this.rotationNoticeState = result.state;
      this.rotationNoticeDegraded = false;
      this.rotationNoticeRetryAt = Infinity;
    } catch (error) {
      this.rotationNoticeDegraded = true;
      this.rotationNoticeRetryAt = nowMs + 60_000;
      throw error;
    }
  }

  private async evaluateExportRetentionState(asOf: number) {
    try {
      const change = await this.ctx.storage.transaction(async transaction => {
        const stored = await transaction.get([EXPORT_EXECUTION_HISTORY, EXPORT_RETENTION_PROFILES, EXPORT_RETENTION_EVALUATIONS,
          EXPORT_RETENTION_ALERT_STATE, ALERT_CHANNEL_ROUTING_STATE]);
        const result = evaluateExportRetentionProfiles(stored.get(EXPORT_EXECUTION_HISTORY),
          stored.get(EXPORT_RETENTION_PROFILES), stored.get(EXPORT_RETENTION_EVALUATIONS), asOf);
        const alertTransition = advanceExportRetentionEvaluationAlerts(stored.get(EXPORT_RETENTION_ALERT_STATE), result.result);
        const policy = this.readRetentionAlertPolicy();
        const routingState = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), asOf);
        if (routingState.degraded) throw new PublicError('告警渠道状态存储损坏，拒绝覆盖');
        const events = await Promise.all(alertTransition.events.map(async event => ({ code: event.code,
          fingerprint: await sha256(event.fingerprintSeed), details: event.details })));
        const routing = planAlertChannels(policy, events, routingState.state, asOf);
        const writes: Record<string, unknown> = {};
        if (result.changed) writes[EXPORT_RETENTION_EVALUATIONS] = result.state;
        if (alertTransition.changed) writes[EXPORT_RETENTION_ALERT_STATE] = alertTransition.state;
        if (JSON.stringify(routing.state) !== JSON.stringify(routingState.state)) writes[ALERT_CHANNEL_ROUTING_STATE] = routing.state;
        if (Object.keys(writes).length) await transaction.put(writes);
        return { ...result, result: { ...result.result,
          alerts: alertTransition.events.map(event => ({ code: event.code,
            profileId: event.details.profileId ?? null, issue: event.details.issue ?? null })),
          channelRouting: { enabled: routing.enabled, notifications: routing.notifications,
            routes: routing.routes.map(route => ({ code: route.code, action: route.action, details: route.details })) } } };
      });
      this.exportRetentionEvaluations = change.state;
      this.exportRetentionEvaluationsDegraded = false;
      this.retentionEvaluationRequestedAt = Number.POSITIVE_INFINITY;
      this.retentionEvaluationRetryAt = Number.POSITIVE_INFINITY;
      return change.result;
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('导出执行历史存储损坏') ||
          error.message.includes('导出历史保留档案存储损坏') || error.message.includes('导出历史评估报告存储损坏') ||
          error.message.includes('导出历史评估告警状态损坏') || error.message.includes('告警渠道状态存储损坏'))) {
        this.exportRetentionEvaluationsDegraded = true;
        this.retentionEvaluationRequestedAt = Number.POSITIVE_INFINITY;
        this.retentionEvaluationRetryAt = Number.POSITIVE_INFINITY;
      } else {
        this.retentionEvaluationRequestedAt = Number.POSITIVE_INFINITY;
        this.retentionEvaluationRetryAt = asOf + 60_000;
        await this.recordExportRetentionEvaluationFailure(asOf).catch(() => undefined);
      }
      throw error;
    }
  }

  private readRetentionAlertPolicy() {
    try { return readConfiguredAlertChannelPolicy(this.env.ALERT_CHANNEL_POLICY_JSON); }
    catch {
      console.error('export_retention_alert_policy_invalid');
      return { version: 1 as const, enabled: false, channels: [] };
    }
  }

  private retentionIntegritySnapshot() {
    const last = this.exportRetentionIntegrityScheduler?.last;
    if (!last) return null;
    return {
      schema: 'subhub.export-retention-profile-bundle.v1',
      version: 1,
      scope: 'export_retention_profiles',
      integrity: last.status,
      sha256: last.digest,
      bytes: last.bytes,
      profileCount: last.profileCount,
      issues: last.status === 'verified' ? [] : last.status === 'failed' ? ['inspection_failed'] : ['invalid_bundle'],
    };
  }

  private async runExportRetentionIntegrityInspection(nowMs: number, force = false) {
    const claimed = await this.ctx.storage.transaction(async transaction => {
      const stored = await transaction.get([EXPORT_RETENTION_INTEGRITY_SCHEDULER, EXPORT_RETENTION_PROFILES]);
      const storedScheduler = stored.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER);
      const update = claimExportRetentionIntegrityInspection(storedScheduler, nowMs, force);
      if (update.claimed || storedScheduler !== undefined && JSON.stringify(update.state) !== JSON.stringify(storedScheduler)) {
        await transaction.put({ [EXPORT_RETENTION_INTEGRITY_SCHEDULER]: update.state });
      }
      return { update, profiles: stored.get(EXPORT_RETENTION_PROFILES) };
    });
    if (!claimed.update.claimed || !claimed.update.lease) {
      this.exportRetentionIntegrityScheduler = claimed.update.state;
      return { claimed: false, state: claimed.update.state, result: claimed.update.state.last };
    }
    const lease = claimed.update.lease;
    let result: { at: number; status: 'verified' | 'invalid' | 'failed'; digest: string | null; bytes: number | null;
      profileCount: number | null; issueCount: number };
    try {
      const bundle = exportRetentionProfileBundle(claimed.profiles, nowMs);
      const report = await inspectExportRetentionProfileBundle(bundle.text, nowMs);
      result = { at: nowMs, status: report.integrity === 'verified' ? 'verified' : 'invalid',
        digest: report.sha256, bytes: report.bytes, profileCount: report.profileCount, issueCount: report.issues.length };
    } catch {
      result = { at: nowMs, status: 'failed', digest: null, bytes: null, profileCount: null, issueCount: 1 };
    }
    const completed = await this.ctx.storage.transaction(async transaction => {
      const current = await transaction.get(EXPORT_RETENTION_INTEGRITY_SCHEDULER);
      const read = readExportRetentionIntegrityScheduler(current, nowMs);
      if (read.degraded) throw new PublicError('保留包完整性巡检调度状态损坏，拒绝覆盖');
      const update = updateExportRetentionIntegrityScheduler(current, { action: 'complete',
        expectedRevision: read.state.revision, inspectionId: lease.id, result }, nowMs);
      await transaction.put({ [EXPORT_RETENTION_INTEGRITY_SCHEDULER]: update.state });
      return update;
    });
    this.exportRetentionIntegrityScheduler = completed.state;
    this.exportRetentionIntegritySchedulerDegraded = false;
    return { claimed: true, state: completed.state, result };
  }

  private async recordExportRetentionEvaluationFailure(asOf: number) {
    return this.ctx.storage.transaction(async transaction => {
      const stored = await transaction.get([EXPORT_RETENTION_ALERT_STATE, ALERT_CHANNEL_ROUTING_STATE]);
      const transition = recordExportRetentionEvaluationFailure(stored.get(EXPORT_RETENTION_ALERT_STATE));
      const routingState = readAlertChannelState(stored.get(ALERT_CHANNEL_ROUTING_STATE), asOf);
      if (routingState.degraded) throw new PublicError('告警渠道状态存储损坏，拒绝覆盖');
      const events = await Promise.all(transition.events.map(async event => ({ code: event.code,
        fingerprint: await sha256(event.fingerprintSeed), details: event.details })));
      const routing = planAlertChannels(this.readRetentionAlertPolicy(), events, routingState.state, asOf);
      const writes: Record<string, unknown> = {};
      if (transition.changed) writes[EXPORT_RETENTION_ALERT_STATE] = transition.state;
      if (JSON.stringify(routing.state) !== JSON.stringify(routingState.state)) writes[ALERT_CHANNEL_ROUTING_STATE] = routing.state;
      if (Object.keys(writes).length) await transaction.put(writes);
      return { failureCount: transition.state.consecutiveFailures, notifications: routing.notifications };
    });
  }

  private maintenanceAt(nowMs = Date.now()) {
    const reportRetryAt = this.rateLimitAlertDeliveryRetryDegraded || this.rateLimitAlertDeliveryRetry.exhausted
      ? Infinity : this.rateLimitAlertDeliveryRetry.nextAt ?? nextApiRateLimitAlertReportSubscriptionAt(this.rateLimitAlertReportSubscriptions);
    const retentionEvaluationAt = this.exportRetentionProfilesDegraded || this.exportRetentionEvaluationsDegraded ? Infinity :
      Math.min(this.retentionEvaluationRequestedAt, this.retentionEvaluationRetryAt,
        nextExportRetentionEvaluationAt(this.exportRetentionProfiles, this.exportRetentionEvaluations, nowMs,
          this.retentionEvaluationRetryAt));
    const retentionIntegrityAt = this.exportRetentionIntegritySchedulerDegraded ? Infinity :
      nextExportRetentionIntegrityInspectionAt(this.exportRetentionIntegrityScheduler, nowMs) ?? Infinity;
    return Math.min(cleanupAlarmAt(this.capacityExpiry, this.capacityCleanup),
      Math.max(this.calibrationRetryAt, this.recoveryReviews.autoCalibration?.nextAt ?? Infinity),
      cleanupEscalationAt(this.capacityCleanup, this.escalationRetryAt),
      Math.max(this.subscriptionRetryAt, nextSubscriptionAt(this.subscriptions)),
      reportRetryAt, this.nextAuditSigningRotationNoticeAt(), retentionEvaluationAt, retentionIntegrityAt);
  }

  private async deliverRateLimitAlertReportSubscriptions(nowMs: number) {
    let nextState: ApiRateLimitAlertReportSubscriptions | undefined;
    let nextRetry: ApiRateLimitAlertDeliveryRetryState | undefined;
    await this.ctx.storage.transaction(async transaction => {
      const stored = await transaction.get([API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS, API_RATE_LIMIT_ALERT_STATE,
        API_RATE_LIMIT_ALERT_DELIVERY_RETRY, API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS]);
      const result = deliverApiRateLimitAlertReports(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS),
        stored.get(API_RATE_LIMIT_ALERT_STATE), nowMs);
      const prior = readApiRateLimitAlertReportSubscriptions(stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), nowMs).state;
      const retryRead = readApiRateLimitAlertDeliveryRetryState(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY), nowMs);
      if (retryRead.degraded) throw new PublicError('限流报表投递重试状态损坏');
      const retry = recordApiRateLimitAlertDeliverySuccess(retryRead.state, nowMs);
      const writes: Record<string, unknown> = {};
      if (JSON.stringify(result) !== JSON.stringify(prior)) writes[API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS] = result;
      if (JSON.stringify(retry) !== JSON.stringify(retryRead.state)) writes[API_RATE_LIMIT_ALERT_DELIVERY_RETRY] = retry;
      const deadLettersRead = readApiRateLimitAlertDeliveryDeadLetters(
        stored.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS), nowMs);
      if (!deadLettersRead.degraded) {
        let deadLetters = deadLettersRead.state;
        for (const entry of deadLetters.entries.filter(item => item.status === 'pending' || item.status === 'retrying')) {
          const subscription = result.subscriptions.find(item => item.id === entry.subscriptionId);
          if (subscription && subscription.nextAt > entry.scheduledAt) {
            deadLetters = completeApiRateLimitAlertDeliveryDeadLetterRetry(deadLetters, { id: entry.id,
              expectedRevision: deadLetters.revision, expectedEntryRevision: entry.revision, outcome: 'delivered' }, nowMs).state;
          }
        }
        if (JSON.stringify(deadLetters) !== JSON.stringify(deadLettersRead.state)) {
          writes[API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS] = deadLetters;
        }
      }
      if (Object.keys(writes).length) await transaction.put(writes);
      nextState = result;
      nextRetry = retry;
    });
    if (nextState) this.rateLimitAlertReportSubscriptions = nextState;
    if (nextRetry) this.rateLimitAlertDeliveryRetry = nextRetry;
    this.rateLimitAlertDeliveryRetryDegraded = false;
  }

  private async recordRateLimitAlertReportDeliveryFailure(nowMs: number) {
    const result = await this.ctx.storage.transaction(async transaction => {
      const stored = await transaction.get([API_RATE_LIMIT_ALERT_DELIVERY_RETRY,
        API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS, API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS]);
      const retryRead = readApiRateLimitAlertDeliveryRetryState(stored.get(API_RATE_LIMIT_ALERT_DELIVERY_RETRY), nowMs);
      if (retryRead.degraded) throw new PublicError('限流报表投递重试状态损坏');
      const failed = recordApiRateLimitAlertDeliveryFailure(retryRead.state, nowMs);
      const deadLetterRead = readApiRateLimitAlertDeliveryDeadLetters(
        stored.get(API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS), nowMs);
      let deadLetters = deadLetterRead.state;
      if (!deadLetterRead.degraded) {
        for (const entry of deadLetters.entries.filter(item => item.status === 'retrying')) {
          deadLetters = completeApiRateLimitAlertDeliveryDeadLetterRetry(deadLetters, { id: entry.id,
            expectedRevision: deadLetters.revision, expectedEntryRevision: entry.revision,
            outcome: 'failed', failureKind: 'delivery_rejected' }, nowMs).state;
        }
      }
      if (failed.exhausted && !deadLetterRead.degraded) {
        const subscriptions = readApiRateLimitAlertReportSubscriptions(
          stored.get(API_RATE_LIMIT_ALERT_REPORT_SUBSCRIPTIONS), nowMs);
        if (!subscriptions.degraded) {
          for (const subscription of subscriptions.state.subscriptions.filter(item => item.nextAt <= nowMs)) {
            const existing = deadLetters.entries.find(entry => entry.subscriptionId === subscription.id &&
              entry.scheduledAt === subscription.nextAt);
            if (existing) continue;
            deadLetters = recordApiRateLimitAlertDeliveryDeadLetter(deadLetters, { subscriptionId: subscription.id,
              groupId: subscription.groupId ?? 'default', scheduledAt: subscription.nextAt,
              attempts: Math.max(1, failed.attempts), failureKind: 'attempts_exhausted' }, nowMs).state;
          }
        }
      }
      const writes: Record<string, unknown> = { [API_RATE_LIMIT_ALERT_DELIVERY_RETRY]: failed };
      if (!deadLetterRead.degraded && JSON.stringify(deadLetters) !== JSON.stringify(deadLetterRead.state)) {
        writes[API_RATE_LIMIT_ALERT_DELIVERY_DEAD_LETTERS] = deadLetters;
      }
      await transaction.put(writes);
      return failed;
    });
    this.rateLimitAlertDeliveryRetry = result;
    this.rateLimitAlertDeliveryRetryDegraded = false;
  }

  private async calibrateReviews(nowMs: number) {
    if (nowMs < this.calibrationRetryAt) return;
    const reviews = runReviewCalibration(this.recoveryReviews, nowMs);
    if (reviews === this.recoveryReviews) return;
    const action = 'ALARM /api/health/probe-fairness/emergency-recovery/review';
    try {
      await this.persistScheduledState({}, this.scheduler.probeFairness, reviews);
      this.calibrationRetryAt = 0;
      this.auditLog = appendAuditLog(this.auditLog, { action, status: 200 }, nowMs,
        auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
    } catch {
      this.calibrationRetryAt = nowMs + 60_000;
      this.auditLog = appendAuditLog(this.auditLog, { action, status: 500 }, nowMs,
        auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
    }
    void this.persistAuditLog().catch(() => console.error('calibration_audit_failed'));
  }

  private async persistSubscriptions(next: RedriveSubscriptions, resolutions?: ReturnType<typeof appendRedriveAudit>) {
    if (next === this.savedSubscriptions) return;
    await this.ctx.storage.put({ 'redrive-subscriptions': next, ...(resolutions && { [redriveAuditKeys.resolutions]: resolutions }) });
    this.subscriptions = this.savedSubscriptions = next;
    this.subscriptionRetryAt = 0;
  }

  private async cleanCapacityRetries(trigger: 'alarm' | 'request', nowMs: number) {
    const previous = this.capacityCleanup;
    try {
      const result = await pruneCapacityRetries(this.ctx.storage, nowMs, trigger, previous);
      this.capacityCleanup = result.metrics;
      this.capacityExpiry = result.nextExpiry;
    } catch (error) {
      const observed = await this.ctx.storage.get(CAPACITY_RETRY_INDEX).then(index => ({ index }), () => undefined);
      this.capacityCleanup = cleanupFailed(previous, trigger, nowMs, observed);
      await this.ctx.storage.put({ [CAPACITY_CLEANUP_METRICS]: this.capacityCleanup })
        .catch(() => console.error('capacity_cleanup_metrics_failed'));
      throw error;
    } finally {
      if (previous.backlogEvents !== this.capacityCleanup.backlogEvents) this.escalationRetryAt = 0;
      logCleanupTransitions(previous, this.capacityCleanup);
    }
  }

  private async escalateCleanupBacklog(nowMs: number) {
    const previous = this.capacityCleanup;
    try {
      const index = await this.ctx.storage.get(CAPACITY_RETRY_INDEX);
      const next = advanceCleanupEscalation(previous, index, nowMs);
      if (next === previous) return;
      await this.ctx.storage.put({ [CAPACITY_CLEANUP_METRICS]: next });
      this.capacityCleanup = next;
      this.escalationRetryAt = 0;
      logCleanupTransitions(previous, next);
    } catch {
      this.escalationRetryAt = nowMs + 60_000;
      console.error('capacity_cleanup_escalation_failed');
    }
  }

  private capacityAlertView() {
    const usage = this.guard.view();
    const view = capacityAlertView(this.capacityState, usage, recordUsageSnapshot(this.usageHistory, usage),
      this.operationsState.policy, Date.now());
    this.capacityState = view.state;
    const { state: _state, ...publicView } = view;
    return publicView;
  }

  private async capacityAlertAction(action: CapacityAction, id: string, value?: unknown, expectedRevision?: number,
    identity?: CapacityRetryIdentity) {
    const startedAt = Date.now();
    const retry = identity && await prepareCapacityRetry(this.ctx.storage, identity, startedAt,
      () => this.cleanCapacityRetries('request', startedAt));
    if (retry?.replay) return { ...retry.replay, replayed: true };
    this.capacityAlertView();
    const now = Date.now();
    const changed = applyCapacityAction(this.capacityState, action, id, value, now, expectedRevision);
    const usage = this.guard.view();
    const { state, ...report } = capacityAlertView(changed, usage, recordUsageSnapshot(this.usageHistory, usage), this.operationsState.policy, now);
    const receipts = retry ? await retry.writes(report) : undefined;
    await this.ctx.storage.put({ 'capacity-alerts': state, ...receipts });
    if (receipts) this.capacityExpiry = nextCapacityExpiry(receipts[CAPACITY_RETRY_INDEX]);
    this.capacityState = state;
    this.savedCapacityState = JSON.stringify(state);
    return report;
  }

  private async persistScheduledState(update: Record<string, unknown>, probeFairness = this.scheduler.probeFairness,
    reviews = this.recoveryReviews) {
    const { probeFairness: _previous, ...scheduler } = this.scheduler;
    const serialized = JSON.stringify(scheduler);
    const fairness = probeFairness ? JSON.stringify(probeFairness) : '';
    const observed = observeProbeRecovery(reviews, probeFairness);
    if (observed !== this.savedRecoveryReviews) update['probe-recovery-reviews'] = observed;
    if (serialized !== this.savedScheduler) update.scheduler = scheduler;
    if (fairness !== this.savedProbeFairness) {
      const { sourceLedger, ...decisions } = probeFairness ?? normalizeProbeFairness(undefined);
      update['probe-fairness'] = decisions;
      update['probe-source-ledger'] = sourceLedger;
    }
    if (Object.keys(update).length) await this.ctx.storage.put(update);
    this.recoveryReviews = this.savedRecoveryReviews = observed;
    this.savedScheduler = serialized;
    this.savedProbeFairness = fairness;
  }

  private async readRetentionLedger() {
    const stored = await this.ctx.storage.get<unknown>([AUDIT_RETENTION_HISTORY, AUDIT_RETENTION_POLICY, AUDIT_RETENTION_CHECKSUM]);
    return verifyAuditRetentionLedger(stored.get(AUDIT_RETENTION_HISTORY), stored.get(AUDIT_RETENTION_POLICY),
      stored.get(AUDIT_RETENTION_CHECKSUM));
  }

  private async saveState() {
    this.usageHistory = recordUsageSnapshot(this.usageHistory, this.guard.view());
    this.capacityAlertView();
    const history = JSON.stringify(this.policyHistory), usageHistory = JSON.stringify(this.usageHistory);
    const configRollbackAudits = JSON.stringify(this.configRollbackAudits);
    const extra = { ...this.policyBundle(), nodeTags: this.nodeTagPolicy, auditAlerts: this.auditAlertPolicy, cleanup: this.cleanupState };
    const serializedExtra = JSON.stringify(extra);
    if (serializedExtra !== this.savedExtra || history !== this.savedHistory || usageHistory !== this.savedUsageHistory ||
        configRollbackAudits !== this.savedConfigRollbackAudits) {
      const update: Record<string, unknown> = {};
      if (serializedExtra !== this.savedExtra || history !== this.savedHistory) {
        update['backend-policies'] = extra;
        update['config-history'] = this.policyHistory;
      }
      if (usageHistory !== this.savedUsageHistory) update['usage-history'] = this.usageHistory;
      if (configRollbackAudits !== this.savedConfigRollbackAudits) update['config-rollback-audit'] = this.configRollbackAudits;
      await this.ctx.storage.put(update);
      this.savedExtra = serializedExtra;
      this.savedHistory = history;
      this.savedUsageHistory = usageHistory;
      this.savedConfigRollbackAudits = configRollbackAudits;
    }
    const serializedLimits = JSON.stringify(this.rateLimits);
    if (serializedLimits !== this.savedRateLimits) {
      await this.ctx.storage.put({ 'api-rate-limits': this.rateLimits });
      this.savedRateLimits = serializedLimits;
    }
    const usage = JSON.stringify(this.guard.usage);
    const downloadBudget = JSON.stringify(this.downloads.budget);
    const syncObservations = JSON.stringify(this.syncObservations);
    const sourceSyncHistory = JSON.stringify(this.sourceSyncHistory);
    const sourceGovernance = JSON.stringify(this.sourceGovernance);
    const tokenPermissionTiers = JSON.stringify(this.tokenPermissionTiers);
    const apiSecurity = JSON.stringify(this.securityState);
    const signedLinks = JSON.stringify(this.signedLinks), healthAlerts = JSON.stringify(this.healthAlerts);
    const auditLog = JSON.stringify(this.auditLog);
    const auditSuppression = JSON.stringify(this.auditAlertSuppression);
    const auditAlertHistory = JSON.stringify(this.auditAlertHistory);
    const auditAlertActiveKeys = JSON.stringify([...this.auditAlertActiveKeys].sort());
    const sourceLabels = JSON.stringify(this.sourceLabelState), regionalProbes = JSON.stringify(this.regionalState);
    const scoreSnapshots = JSON.stringify(this.scoreSnapshots);
    const deviceSessions = JSON.stringify(this.deviceSessionState);
    const update: Record<string, unknown> = {};
    if (deviceSessions !== this.savedDeviceSessions) update['device-sessions'] = this.deviceSessionState;
    if (scoreSnapshots !== this.savedScoreSnapshots) update['score-snapshots'] = this.scoreSnapshots;
    if (!this.alertSubscriptionMatchAuditDegraded && this.alertSubscriptionMatchAudit !== this.savedAlertSubscriptionMatchAudit) {
      update[ALERT_SUBSCRIPTION_MATCH_AUDIT] = this.alertSubscriptionMatchAudit;
    }
    if (sourceLabels !== this.savedSourceLabels) update['source-labels'] = this.sourceLabelState;
    if (regionalProbes !== this.savedRegionalProbes) update['regional-probes'] = this.regionalState;
    if (auditLog !== this.savedAuditLog) void this.persistAuditLog().catch(error => console.error('audit_persistence_failed', error));
    if (auditSuppression !== this.savedAuditAlertSuppression) update['audit-alert-suppression'] = this.auditAlertSuppression;
    if (!this.auditAlertHistoryDegraded && auditAlertHistory !== this.savedAuditAlertHistory) update[AUDIT_ALERT_HISTORY] = this.auditAlertHistory;
    if (auditAlertActiveKeys !== this.savedAuditAlertActiveKeys) update['audit-alert-active'] = [...this.auditAlertActiveKeys].sort();
    if (!this.signedLinksDegraded && signedLinks !== this.savedSignedLinks) update['signed-links'] = this.signedLinks;
    if (healthAlerts !== this.savedHealthAlerts) update['health-alerts'] = this.healthAlerts;
    if (configRollbackAudits !== this.savedConfigRollbackAudits) update['config-rollback-audit'] = this.configRollbackAudits;
    if (usage !== this.savedUsage) update.usage = this.guard.usage;
    if (downloadBudget !== this.savedDownloadBudget) update['download-budget'] = this.downloads.budget;
    if (syncObservations !== this.savedSyncObservations) update['sync-observations'] = this.syncObservations;
    if (!this.sourceSyncHistoryDegraded && sourceSyncHistory !== this.savedSourceSyncHistory) {
      update['source-sync-history'] = this.sourceSyncHistory;
    }
    this.redriveHistory = pruneRedriveHistory(this.redriveHistory);
    if (this.redriveHistory !== this.savedRedriveHistory) update['redrive-history'] = this.redriveHistory;
    if (this.subscriptions !== this.savedSubscriptions) update['redrive-subscriptions'] = this.subscriptions;
    if (sourceGovernance !== this.savedSourceGovernance) update['source-governance'] = this.sourceGovernance;
    if (tokenPermissionTiers !== this.savedTokenPermissionTiers) update['token-permission-tiers'] = this.tokenPermissionTiers;
    if (apiSecurity !== this.savedApiSecurity) update['api-security-anomalies'] = this.securityState;
    const operationsState = this.operationsState;
    if (operationsState !== this.savedOperationsState) update['operation-observations'] = operationsState;
    const capacityState = JSON.stringify(this.capacityState);
    if (capacityState !== this.savedCapacityState) update['capacity-alerts'] = this.capacityState;
    this.negotiationAudit = pruneNegotiationAudit(this.negotiationAudit);
    if (this.negotiationAudit !== this.savedNegotiationAudit) {
      const { archive, ...active } = this.negotiationAudit;
      update['export-negotiation-audit'] = active;
      if (!this.savedNegotiationAudit || archive !== this.savedNegotiationAudit.archive) {
        update['export-negotiation-archive'] = archive ?? [];
      }
    }
    await this.persistScheduledState(update);
    this.savedUsage = usage;
    this.savedDownloadBudget = downloadBudget;
    this.savedSyncObservations = syncObservations;
    if (!this.sourceSyncHistoryDegraded) this.savedSourceSyncHistory = sourceSyncHistory;
    this.savedRedriveHistory = this.redriveHistory;
    this.savedSubscriptions = this.subscriptions;
    this.savedSourceGovernance = sourceGovernance;
    this.savedTokenPermissionTiers = tokenPermissionTiers;
    this.savedApiSecurity = apiSecurity;
    this.savedOperationsState = operationsState;
    this.savedCapacityState = capacityState;
    this.savedNegotiationAudit = this.negotiationAudit;
    if (!this.signedLinksDegraded) this.savedSignedLinks = signedLinks;
    this.savedHealthAlerts = healthAlerts;
    this.savedConfigRollbackAudits = configRollbackAudits;
    this.savedAuditAlertSuppression = auditSuppression;
    if (!this.auditAlertHistoryDegraded) this.savedAuditAlertHistory = auditAlertHistory;
    this.savedAuditAlertActiveKeys = auditAlertActiveKeys;
    this.savedSourceLabels = sourceLabels;
    this.savedRegionalProbes = regionalProbes;
    this.savedScoreSnapshots = scoreSnapshots;
    if (!this.alertSubscriptionMatchAuditDegraded) this.savedAlertSubscriptionMatchAudit = this.alertSubscriptionMatchAudit;
    this.savedDeviceSessions = deviceSessions;
  }

  private async ensureAlarm(at = Date.now() + 1000, expedite = false) {
    const alarm = await this.ctx.storage.getAlarm();
    const repaired = schedulerAlarmRepairAt(this.scheduler, alarm);
    const next = Math.min(repaired ?? Infinity, expedite ? at : Infinity, this.maintenanceAt());
    if (Number.isFinite(next)) {
      const scheduledAt = safeAlarmTimestamp(next);
      if (repaired !== null || alarm === null || alarm > scheduledAt) await this.ctx.storage.setAlarm(scheduledAt);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const canonical = canonicalApiRequest(request);
    if (canonical instanceof Response) return secureResponse(canonical, request.url);
    request = canonical;
    const cancelled = () => cancelledRequestResponse(request);
    if (request.signal.aborted) return cancelled();
    const smallJson = isSmallJsonPost(request);
    if (smallJson && this.smallBodyPending >= SMALL_BODY_REQUEST_LIMIT) {
      discardUnreadBody(request);
      return secureResponse(json({ ok: false, error: '请求体处理中请求过多，请稍后重试', retry_after: 1 }, 429,
        { 'Retry-After': '1' }), request.url);
    }
    if (smallJson) this.smallBodyPending++;
    try {
      const prepared = await prepareSmallJsonRequest(request);
      if (prepared instanceof Response) return prepared;
      request = prepared;
      const path = new URL(request.url).pathname;
      const authentication = request.method === 'POST' && authenticationPaths.has(path);
      // Reserve before joining the serial executor; this includes both waiting and active work.
      if (authentication && this.authenticationPending >= AUTHENTICATION_QUEUE_LIMIT) {
        return secureResponse(json({ ok: false, error: '请求过于频繁，请稍后重试', retry_after: 1 }, 429,
          { 'Retry-After': '1' }), request.url);
      }
      if (authentication) this.authenticationPending++;
      let bodyReserved = false;
      try {
        if (request.method === 'POST' && !isSmallJsonPost(request)) {
          const preflight = await this.serialized(async () => {
            if (request.signal.aborted) return cancelled();
            this.guard.essential = essentialPaths.has(path);
            try {
              const denied = await preauthorizeApplicationRequest(request, this.application);
              if (denied) return denied;
              if (this.bufferedBodyPending >= BUFFERED_BODY_REQUEST_LIMIT) {
                return secureResponse(json({ ok: false, error: '另一个请求体仍在处理中，请稍后重试', retry_after: 1 }, 429,
                  { 'Retry-After': '1' }), request.url);
              }
              this.bufferedBodyPending++;
              bodyReserved = true;
              return null;
            } finally {
              this.guard.essential = false;
              await this.saveState();
            }
          });
          if (preflight) {
            discardUnreadBody(request);
            return preflight;
          }
          const bodyFailure = await prepareApplicationRequestBody(request);
          if (bodyFailure) return bodyFailure;
        }
        return await this.serialized(async () => {
          if (request.signal.aborted) return cancelled();
          const beforeViews = this.guard.viewGeneration;
          const beforeSummary = this.guard.summaryGeneration;
          const beforeScheduler = this.guard.schedulerGeneration;
          // Recovery mutations still pass normal administrator authorization.
          this.guard.essential = essentialPaths.has(path);
          const operationStarted = Date.now();
          let operationStatus = 500;
          try {
            this.usageHistory = recordUsageSnapshot(this.usageHistory, this.guard.view(), 1);
            const response = await applicationFetch(request, this.application);
            operationStatus = response.status;
            return response;
          } finally {
            this.operationsState = recordOperationObservation(this.operationsState, { at: Date.now(),
              method: request.method, path, status: operationStatus, durationMs: Math.min(3_600_000, Math.max(0, Date.now() - operationStarted)) }, isApplicationRoute);
            this.guard.essential = false;
            if (this.guard.viewGeneration !== beforeViews) this.cache.clear();
            else if (this.guard.summaryGeneration !== beforeSummary) this.cache.delete('summary');
            const schedulerChanged = this.guard.schedulerGeneration !== beforeScheduler;
            if (schedulerChanged) {
              this.scheduler = invalidateSchedulerInventory(this.scheduler);
            }
            await this.saveState();
            await this.ensureAlarm(Math.max(Date.now() + 1000, this.scheduler.quotaPausedUntil), schedulerChanged);
          }
        });
      } finally {
        if (bodyReserved) this.bufferedBodyPending--;
        if (authentication) this.authenticationPending--;
      }
    } finally {
      if (smallJson) this.smallBodyPending--;
    }
  }

  async alarm(): Promise<void> {
    return this.serialized(async () => {
      const startedAt = Date.now();
      if (this.maintenanceAt(startedAt) <= startedAt) {
        if (!this.exportRetentionProfilesDegraded && !this.exportRetentionEvaluationsDegraded &&
            (this.retentionEvaluationRequestedAt <= startedAt || this.retentionEvaluationRetryAt <= startedAt ||
              nextExportRetentionEvaluationAt(this.exportRetentionProfiles, this.exportRetentionEvaluations, startedAt,
                this.retentionEvaluationRetryAt) <= startedAt)) {
          await this.evaluateExportRetentionState(startedAt).catch(() => console.error('export_retention_evaluation_failed'));
        }
        if (!this.exportRetentionIntegritySchedulerDegraded &&
            (nextExportRetentionIntegrityInspectionAt(this.exportRetentionIntegrityScheduler, startedAt) ?? Infinity) <= startedAt) {
          await this.runExportRetentionIntegrityInspection(startedAt).catch(() =>
            console.error('export_retention_integrity_inspection_failed'));
        }
        await this.calibrateReviews(startedAt);
        if (cleanupAlarmAt(this.capacityExpiry, this.capacityCleanup) <= startedAt) {
          await this.cleanCapacityRetries('alarm', startedAt).catch(() => console.error('capacity_retry_cleanup_failed'));
        } else if (cleanupEscalationAt(this.capacityCleanup, this.escalationRetryAt) <= startedAt) {
          await this.escalateCleanupBacklog(startedAt);
        }
        if (this.subscriptionRetryAt <= startedAt && nextSubscriptionAt(this.subscriptions) <= startedAt) {
          try {
            await this.persistSubscriptions(deliverRedriveReports(this.subscriptions, this.redriveHistory, startedAt));
          } catch {
            console.error('redrive_report_delivery_failed');
            this.subscriptionRetryAt = startedAt + 60_000;
          }
        }
        if (this.nextAuditSigningRotationNoticeAt(startedAt) <= startedAt) {
          await this.reconcileAuditSigningRotationNotices(startedAt).catch(() =>
            console.error('audit_rotation_notice_reconcile_failed'));
        }
        if (!this.rateLimitAlertDeliveryRetryDegraded && !this.rateLimitAlertDeliveryRetry.exhausted &&
            (this.rateLimitAlertDeliveryRetry.nextAt === null || this.rateLimitAlertDeliveryRetry.nextAt <= startedAt) &&
            nextApiRateLimitAlertReportSubscriptionAt(this.rateLimitAlertReportSubscriptions) <= startedAt) {
          try {
            await this.deliverRateLimitAlertReportSubscriptions(startedAt);
          } catch {
            console.error('rate_limit_alert_report_delivery_failed');
            if (!this.rateLimitAlertDeliveryRetryDegraded) {
              await this.recordRateLimitAlertReportDeliveryFailure(startedAt).catch(() => {
                this.rateLimitAlertDeliveryRetryDegraded = true;
              });
            }
          }
        }
        if (this.scheduler.quotaPausedUntil > startedAt) {
          await this.ctx.storage.setAlarm(safeAlarmTimestamp(Math.min(this.scheduler.quotaPausedUntil, this.maintenanceAt())));
          return;
        }
      }
      const beforeViews = this.guard.viewGeneration;
      const beforeSummary = this.guard.summaryGeneration;
      let cacheInvalidated = false;
      // Keep the currently firing alarm intact while its phase runs. Replacing
      // it here can cancel the active SQLite-backed alarm dispatch locally;
      // save and schedule the next alarm after the phase completes below.
      let next = Date.now() + 60_000;
      try {
        const staged = await this.staged.advance(this.application);
        if (staged.changed) {
          this.cache.clear();
          this.scheduler = invalidateSchedulerInventory(this.scheduler);
        }
        const current = Date.now();
        if (this.cleanupState.metadataAt <= current) {
          const pruned = pruneRetainedMetadata({ auditLog: this.auditLog, regionalProbes: this.regionalState,
            scoreSnapshots: this.scoreSnapshots, signedLinks: this.signedLinks, deviceSessions: this.deviceSessionState }, this.retention, current,
            auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          this.auditLog = pruned.auditLog; this.regionalState = pruned.regionalProbes; this.scoreSnapshots = pruned.scoreSnapshots;
          this.signedLinks = pruned.signedLinks; this.deviceSessionState = pruned.deviceSessions;
          this.cleanupState.metadataAt = current + RETENTION_SCAN_INTERVAL_MS;
        }
        const allowance = this.guard.view();
        const pendingPlan = await this.ctx.storage.get<StoredRetentionPlan>('retention-pending-plan');
        const previewPlan = await this.ctx.storage.get<StoredRetentionPlan>('retention-preview-plan');
        const applyPlan = pendingPlan && (pendingPlan.stage === 'applying' ||
          pendingPlan.stage === 'scheduled-pending' && pendingPlan.expiresAt > current)
          ? pendingPlan : previewPlan?.stage === 'applying' ? previewPlan : null;
        if (applyPlan) {
          try {
            const result = await this.applyRetentionCleanup(applyPlan.plan.digest);
            this.auditLog = appendAuditLog(this.auditLog, { action: 'ALARM /api/retention', status: 200 }, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
            if (result.changed) cacheInvalidated = true;
          } catch {
            this.auditLog = appendAuditLog(this.auditLog, { action: 'ALARM /api/retention', status: 500 }, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
            this.cleanupState.nextAt = current + 60_000;
          }
        } else if (this.cleanupState.nextAt <= current && allowance.rows_written < allowance.write_soft_limit - 1000 &&
            allowance.rows_read < allowance.read_soft_limit - 1000) {
          try {
            await this.scheduleRetentionCleanup();
            this.cleanupState.nextAt = current + 60_000;
            this.auditLog = appendAuditLog(this.auditLog, { action: 'ALARM /api/retention', status: 200 }, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
          } catch {
            this.auditLog = appendAuditLog(this.auditLog, { action: 'ALARM /api/retention', status: 500 }, Date.now(),
              auditRetentionDuration(this.auditRetentionPolicy.maxAgeDays));
            this.cleanupState.nextAt = current + 3600_000;
          }
        }
        const result = await runScheduledStep(this.application, this.scheduler);
        this.scheduler = result.state; next = result.nextAlarmMs;
        if (staged.active && staged.nextAt !== null) next = Math.min(next, staged.nextAt);
        if (this.cleanupState.nextAt > 0) next = Math.min(next, this.cleanupState.nextAt);
        if (result.changed || result.error) {
          if (result.phase === 'health' && result.state.due.health <= Date.now() + 2000) {
            invalidateHealthViews(this.cache);
          }
          else this.cache.clear();
          cacheInvalidated = true;
        }
      } catch {
        this.scheduler.lastError = { phase: this.scheduler.lastPhase || 'inventory', code: 'scheduler_failed', at: Date.now() };
      } finally {
        if (this.nextDeliveryAt <= Date.now() && this.scheduler.quotaPausedUntil <= Date.now()) await this.flushSourceChanges();
        if (this.nextDeliveryAt > 0) next = Math.min(next, this.nextDeliveryAt);
        if (!cacheInvalidated) {
          if (this.guard.viewGeneration !== beforeViews) this.cache.clear();
          else if (this.guard.summaryGeneration !== beforeSummary) this.cache.delete('summary');
        }
        const usage = this.guard.view();
        if (usage.rows_read >= usage.read_soft_limit) {
          this.scheduler.quotaPausedUntil = extendQuotaPause(this.scheduler.quotaPausedUntil, nextUtcDay());
          next = this.scheduler.quotaPausedUntil;
        }
        await this.saveState();
        const now = Date.now();
        const fallbackAt = Math.max(now + 60_000, this.scheduler.quotaPausedUntil);
        const requestedAt = Math.max(isValidSchedulerTimestamp(next) ? next : fallbackAt,
          this.scheduler.quotaPausedUntil);
        await this.ctx.storage.setAlarm(safeAlarmTimestamp(Math.min(requestedAt, this.maintenanceAt()), now));
      }
    });
  }

  // Bound RPC only: no public URL/header can invoke internal scheduler work.
  async wake(): Promise<void> {
    return this.serialized(async () => { await this.ensureAlarm(Math.max(Date.now() + 1000, this.scheduler.quotaPausedUntil)); });
  }
}
