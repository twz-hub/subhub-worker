import type { Context, Env, Handler } from './types';
import { acquireLease, allNodes, backupPayload, exportNodes, findNode, getSettings, insertNodes, listNodes, prepareNodeInsert, previewSubscriptionContent,
  releaseLease, setSettings, SubscriptionSyncPreviewStaleError, SubscriptionSyncStateError, SUBSCRIPTION_SYNC_PREVIEW_LIMITS, syncSubscription,
  syncSubscriptionContent, updateNode } from './store';
import { countryLabel, detectCountry, fingerprint, normalizeNodeName, parsePayload, parseSubscriptionResponse } from './parser';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from './exporter';
import { exportPreflight, negotiateExport, parseExportPreflight, selectExportNodes, serializeExport } from './export-preflight';
import { migrateExportClientProfile, parseExportNegotiation } from './export-client-profiles';
import { confirmedDeadLetterId, discardSourceDeadLetter, sourceDeadLetterQueue, sourceDeliveryStatus } from './source-change-delivery';
import { CapacityRevisionConflict } from './capacity-alerts';
import { CapacityKeyConflict, capacityRetryIdentity } from './capacity-retries';
import { cleanupEffectQuery, cleanupEscalationComparison, cleanupEscalationComparisonCsv, cleanupEscalationEffect } from './cleanup-effectiveness';
import { templateShareActions } from './cleanup-template-shares';
import { previewRedriveDigest } from './redrive-digest';
import { redactionEvent, redriveAuditQuery, redriveConflictStats } from './redrive-audit';
import { signAuditExportAttachment, verifyAuditExportAttachmentContent } from './audit-export-signature';
import { parseSigningRotationReportQuery } from './audit-signing-rotation';
import { exportAuditExportIntegrityReport, buildAuditExportIntegrityReport,
  type AuditExportIntegrityReportFormat } from './audit-export-integrity-report';
import { fetchSubscription, parseTraffic, publicURL } from './fetch';
import { backupRestoreTargetFingerprint, inspectRecoveryPoints, normalizeSettings, parseRecoveryPointPageRequest, previewStoredBackupRestore,
  loadVerifiedBackup, readVerifiedBackup, restoreBackup, restoreStoredBackup, saveAutoBackup } from './backups';
import { backupProtectionRegistry, changeBackupProtection, deleteBackupIfUnprotected,
  parseBackupProtectionCommand } from './backup-protection';
import { compareBackups, exportBackupComparison, parseBackupComparisonFormat, parseBackupComparisonRequest } from './backup-comparison';
import { BACKUP_COMPARISON_EVIDENCE_LIMITS, parseBackupComparisonEvidenceQuery } from './backup-comparison-evidence';
import { backupComparisonEvidenceSigningKeyManifest, signBackupComparisonEvidenceAttestation,
  verifyBackupComparisonEvidenceAttestationWithManifest, verifyBackupComparisonEvidenceAttestationWithoutManifest } from './backup-comparison-evidence-signature';
import { advanceChecks, queueChecks, runtime } from './health';
import { markManualDisable } from './node-health-history';
import { healthTrends } from './health-trends';
import { evaluateHealthAlerts, normalizeHealthAlertRules, previewHealthAlerts } from './health-alerts';
import { parseHealthAlertInboxAuditExportQuery, parseHealthAlertInboxAuditQuery, parseHealthAlertInboxExportQuery,
  parseHealthAlertInboxQuery } from './health-alert-inbox';
import { exportHealthAlertInboxIntegrityReport, parseHealthAlertInboxIntegrityQuery } from './health-alert-inbox-integrity';
import { isSignedSubscriptionRequest, issueSignedSubscription, verifySignedSubscription } from './signed-subscriptions';
import { SignedLinksStorageCorruptionError } from './signed-link-state';
import { evaluateSourcePreflight, readSourcePreflightPolicy } from './source-preflight';
import { normalizeSourceLabelsValue } from './source-labels';
import { parseRegionalProbeBatch } from './regional-probes';
import { validateMetadataBackup } from './metadata-backup';
import { explainHealthScores, SCORE_SNAPSHOT_LIMITS } from './score-explanations';
import { parseDistributionOrderHints, orderDistributionNodes, validateDistributionOrderPolicy } from './distribution-order';
import { normalizeRetentionPolicy, retentionLimits } from './retention-policy';
import { exportAuditRetentionSimulation, type AuditRetentionSimulationFormat } from './audit-retention';
import { protocolCompatibilityMatrix } from './protocol-matrix';
import { healthBudgetReport } from './health-budget-report';
import { getFreePolicy } from './free-policy';
import { applySmartGroups, validateSmartGroupsPolicy } from './smart-groups';
import { clashStatus, syncClash } from './clash';
import { AppSignal, PublicError, cleanIds, fail, id, now, ok, parseJSON, randomHex, sha256, str, textEncoder, timestamp } from './util';
import { nodeView } from './node-view';
import { queryNodes } from './node-query';
import { serializeBackup } from './backup-format';
import { ensureIdentity } from './identity';
import { aggregateSubscriptionUserinfo, matchesSubscriptionETag, profileTitleHeader, protocolDistribution, subscriptionTarget, summarizeSubscriptionTraffic, type SubscriptionTarget } from './subscription-distribution';
import { batchDisable, batchGroup } from './node-batch';
import { createImportSource, importSourceLabel } from './source-groups';
import { predictSourceQuality } from './source-quality-prediction';
import { buildDedupPreview } from './dedup-preview';
import { applyExportTemplate, validateExportTemplatePolicy, type ExportTemplateTarget } from './export-templates';
import { subscriptionAnomalyReport } from './subscription-anomalies';
import { nodeHistoryReplay } from './node-history-replay';
import { previewSyncConflicts } from './sync-conflicts';
import { conflictTrendExport, conflictTrendReport, parseConflictTrendQuery } from './conflict-trends';
import { configRollbackAuditQuery } from './config-rollback-audit';
import { parseAuditFilterPresetBundleExportQuery, parseAuditFilterPresetListQuery,
  parseAuditFilterPresetStatisticsQuery, readAuditFilterPresetHistory } from './audit-filter-presets';
import { parseAuditFilterPresetShareExportQuery, parseAuditFilterPresetShareListQuery,
  auditFilterPresetShareListingDownload, parseAuditFilterPresetShareStatisticsQuery } from './audit-filter-preset-shares';
import { parseAuditTrendQuery } from './audit-trends';
import { auditTrendProfileQueryParams, filterAuditTrendProfiles, limitAuditTrendProfileStatisticsDays,
  auditTrendProfileBundleExport, parseAuditTrendProfileBatchStatisticsQuery, parseAuditTrendProfileBundleExportQuery,
  parseAuditTrendProfileListQuery, parseAuditTrendProfileStatisticsQuery, selectAuditTrendProfileStatistics,
  type AuditTrendProfileBundleImportOptions,
  previewAuditTrendProfileBundleImport } from './audit-trend-profiles';
import { auditTrendProfileBatchStatisticsDownload, auditTrendProfileStatisticsDownload } from './audit-trend-profile-statistics-export';
import { auditTrendProfileComparisonDownload, parseAuditTrendProfileComparisonQuery,
  type AuditTrendProfileComparisonReport } from './audit-trend-profile-comparison';
import { parseAuditTrendComparisonListQuery } from './audit-trend-comparison-management';
import { exportHealthReportProfiles, healthReportProfileQueryParams, parseHealthReportProfileListQuery } from './health-report-profiles';
import { healthReport, healthReportText } from './health-report';
import { compareSourceSla, evaluateSourceSla, validateSourceSlaPolicy } from './source-sla';
import { duplicateSourcePairs, readDuplicateSourcePlan, resolveDuplicateSourcePlan, sealDuplicateSourcePlan,
  sourceGovernanceProfile } from './source-governance';
import { canTokenReadTarget, normalizeTokenTier, tokenAllowedTargets } from './token-permissions';
import { applyNodeTagRules, validateNodeTagPolicy } from './node-tag-rules';
import { buildNodeExportManifest, pageExportManifest } from './export-incremental';
import { validateAuditAlertPolicy } from './audit-alerts';
import type { AuditAlertCode } from './audit-alerts';
import { parseStagedSyncHistoryExportQuery, parseStagedSyncHistoryQuery,
  StagedSyncHistoryCursorError, StagedSyncStorageCorruptionError } from './staged-sync';
import { parseSourceSyncHistoryExportQuery, parseSourceSyncHistoryQuery, SourceSyncHistoryCursorError,
  SourceSyncHistoryStorageCorruptionError } from './source-sync-history';
import { parseAuditRetentionHistoryExportQuery, parseAuditRetentionHistoryQuery } from './audit-retention-history';
import { parseAuditExportTemplateAuditQuery } from './audit-export-template-audit';
import { parseAlertSubscriptionAuditExportQuery, parseAlertSubscriptionAuditQuery } from './alert-subscription-audit';
import { parseScoreSnapshotComparisonExportQuery } from './score-snapshot-export';
import { parseApiRateLimitReportQuery, parseApiRateLimitReportTrendQuery } from './api-rate-limit-reports';
import { parseApiRateLimitAlertEscalationReportQuery, parseApiRateLimitAlertHistoryQuery } from './api-rate-limit-alerts';
import { exportApiRateLimitSilenceAuditReport, parseApiRateLimitSilenceAuditQuery,
  parseApiRateLimitSilenceAuditReportQuery } from './api-rate-limit-alert-silence-audit';
import { exportApiRateLimitAlertReportDeliveryAudit, parseApiRateLimitAlertReportDeliveryAuditQuery,
  parseApiRateLimitAlertReportSubscriptionQuery } from './api-rate-limit-alert-report-subscriptions';
import { exportApiRateLimitAlertReportGroupPermissionAudit,
  parseApiRateLimitAlertReportGroupPermissionAuditQuery } from './api-rate-limit-alert-report-group-permissions';
import { parseApiRateLimitAlertDeliveryDeadLetterAuditQuery,
  parseApiRateLimitAlertDeliveryDeadLetterQuery } from './api-rate-limit-alert-delivery-dead-letters';
import { AUDIT_ALERT_HISTORY_LIMITS } from './audit-alert-history';
import { sourceHealthForecastReport } from './source-health-forecast';
import { parseNodePoolMaxAge, parseNodePoolMaxStale, parseNodePoolPinned, parseNodePoolPriority, parseNodePoolStrategy, planNodePoolBatch } from './node-pool-optimizer';
import { planSourceFailover, validateSourceFailoverPolicy } from './source-failover-v2';
import { buildDedupPolicyV2 } from './dedup-policy-v2';
import { buildExportCompatibilityPlan, compareFormatReadiness, EXPORT_COMPATIBILITY_FORMATS, hasExportIssue,
  filterExportReadyNodes, planExportFormatAssignments, recommendExportFallbacks, type ExportCompatibilityFormat, type ExportCompatibilityPlan } from './export-compatibility-v2';
import { validateExportText } from './export-validation';
import { evaluateExportValidationRule, findExportValidationRule } from './export-validation-rules';
import { parseExportValidationStatisticsQuery } from './export-validation-statistics';
import { parseImportStatisticsQuery, type ImportKind } from './import-statistics';
import { parseExportExecutionHistoryQuery } from './export-execution-history';
import { parseExportHistoryPruneCommand } from './export-history-management';
import { parseExportRetentionProfileCommand, parseExportRetentionProfileQuery,
  parseExportRetentionEvaluationTrendQuery } from './export-retention-profiles';
import { parseExportRetentionProfileHistoryQuery, parseExportRetentionProfileRollbackCommand } from './export-retention-profile-history';
import { parseExportRetentionAuditExportQuery, parseExportRetentionAuditQuery } from './export-retention-audit';
import { parseExportRetentionIntegrityReportExportQuery, parseExportRetentionIntegrityReportQuery } from './export-retention-integrity-report';
import { exportRuleAuditQuery } from './export-rule-audit';
import { buildExportExecutionPlan, executeExportExecutionPlan } from './export-execution-plan';
import { ALERT_CHANNEL_CODES, readConfiguredAlertChannelPolicy, routeAlertChannels, type AlertChannelCode } from './alert-channels-v2';
import { buildCrossDomainAudit } from './cross-domain-audit';
import { auditActionCoverage } from './audit-log';
import type { SchedulerState } from './scheduler';
import { buildRecoveryPlan, parseRecoveryDrillListQuery, parseRecoveryDrillTimelineQuery } from './recovery-plan';
import { simulatePoolFairness } from './pool-fairness';
import { planAlertDedup } from './alert-dedup';
import { applyConsistencyRepairPlan, createConsistencyRepairPlan, createConsistencyRollbackToken,
  readConfirmedConsistencyRepair } from './consistency-repair';
import { FAILED_NODE_CLEANUP_LIMITS, failedNodeCleanupMatchesSnapshot, normalizeFailedNodeCleanupPolicy,
  planFailedNodeCleanup, readConfirmedFailedNodeCleanupPlan, sealFailedNodeCleanupPlan,
  type FailedNodeCleanupNode } from './failed-node-cleanup';
export { nodeView } from './node-view';

function sourceMutationLimited(retry: number): Response {
  return new Response(JSON.stringify({ ok: false, error: '手动同步请求过于频繁，请稍后重试', retry_after: retry }), {
    status: 429, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, private', 'Retry-After': String(retry) },
  });
}

function textResponse(ctx: Context, text: string, contentType: string, filename: string, download?: boolean) {
  if (download === undefined) {
    const downloadValues = ctx.url.searchParams.getAll('download');
    if (downloadValues.length > 1) throw new PublicError('下载选项参数无效');
    download = downloadValues[0] === '1';
  }
  const type = /(?:^|;)\s*charset=/i.test(contentType) ? contentType : contentType + '; charset=utf-8';
  return new Response(text, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store, private',
    ...(download ? { 'Content-Disposition': `attachment; filename="${filename}"` } : {}) } });
}

async function auditAttachment(ctx: Context, text: string, contentType: string, filename: string) {
  if (!ctx.env.SESSION_SECRET && !ctx.env.AUDIT_EXPORT_SIGNING_KEYS) {
    return fail('审计附件签名需要配置签名密钥', 503);
  }
  let signature;
  try {
    signature = await signAuditExportAttachment(text, filename, ctx.env.SESSION_SECRET ?? '', ctx.env.AUDIT_EXPORT_SIGNING_KEYS);
  } catch (error) {
    if (error instanceof PublicError && error.message.includes('审计导出签名')) return fail('审计附件签名密钥配置不可用', 503);
    throw error;
  }
  if (ctx.env.CLOUD?.recordAuditSigningRotationEvent) {
    try {
      await ctx.env.CLOUD.recordAuditSigningRotationEvent({ kind: 'signed', keyId: signature.keyId,
        disposition: 'current', valid: true, contentIntegrity: null });
    } catch {
      return fail('签名轮换审计暂不可用', 503);
    }
  }
  const response = textResponse(ctx, text, contentType, filename, true);
  response.headers.set('X-Subhub-Audit-SHA256', signature.sha256);
  response.headers.set('X-Subhub-Audit-Bytes', String(signature.bytes));
  response.headers.set('X-Subhub-Audit-Filename', signature.filename);
  response.headers.set('X-Subhub-Audit-Signature-Algorithm', signature.algorithm);
  response.headers.set('X-Subhub-Audit-Signature-Version', String(signature.version));
  response.headers.set('X-Subhub-Audit-Key-Id', signature.keyId);
  response.headers.set('X-Subhub-Audit-Signature', signature.signature);
  return response;
}

async function subscriptions(env: Env) {
  const result = await env.DB.prepare('SELECT * FROM subscriptions ORDER BY created,id').all();
  return result.results.map((s: any) => ({ ...s, node_ids: parseJSON<string[]>(s.node_ids, []), traffic: parseJSON<Record<string, number>>(s.traffic, {}) }));
}
async function summary(ctx: Context) {
  const load = async () => {
  const [counts, subs, tokenCount] = await Promise.all([
    ctx.env.DB.prepare('SELECT status,country,disabled,COUNT(*) AS n FROM nodes GROUP BY status,country,disabled').all(),
    ctx.env.DB.prepare('SELECT id,name,traffic FROM subscriptions').all().then(result => result.results.map((s: any) => ({ ...s, traffic: parseJSON<Record<string, number>>(s.traffic, {}) }))),
    ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM tokens').first<any>(),
  ]);
  const totals: Record<string, number> = { total: 0, alive: 0, dead: 0, unknown: 0, checking: 0, disabled: 0 };
  const countryStats: Record<string, any> = {};
  for (const row of counts.results) {
    const n = Number(row.n), status = str(row.status), country = str(row.country);
    totals.total += n; totals[status] = (totals[status] || 0) + n;
    if (row.disabled) totals.disabled += n;
    const countryTotal = countryStats[country] ||= { alive: 0, dead: 0, unknown: 0, total: 0 };
    countryTotal.total += n; countryTotal[status] = (countryTotal[status] || 0) + n;
  }
  const traffic = summarizeSubscriptionTraffic(subs);
  return { ...totals, countries: Object.keys(countryStats).length, country_stats: countryStats, tokens: tokenCount.n, subs: subs.length,
    version: ctx.env.APP_VERSION || '3.1.0-cf-free', lan_ip: '',
    traffic: { subs: subs.length, tracked: traffic.items.length, ...traffic } };
  };
  const value = ctx.env.CLOUD ? await ctx.env.CLOUD.memo('summary', 300_000, load) : await load();
  return ok({ ...value, runtime: await runtime(ctx.env) });
}

async function parsedImport(ctx: Context, allowEmpty = false) {
  // Previews need the parser's full error list even if no nodes were valid.
  // Confirmed imports still require at least one node before planning writes.
  const parse = allowEmpty ? parsePayload : parseSubscriptionResponse;
  if (ctx.data.mode !== undefined && !['text', 'sub'].includes(ctx.data.mode)) throw new PublicError('导入模式需为 text 或 sub');
  if (typeof ctx.data.value !== 'string') throw new PublicError('导入内容需为文本');
  if (ctx.data.mode === 'sub') {
    const url = publicURL(str(ctx.data.value)).href;
    const response = await fetchSubscription(ctx.env, url);
    return { ...parse(response.text), traffic: parseTraffic(response.headers.get('subscription-userinfo')), url, contentHash: await sha256(response.text) };
  }
  if (ctx.data.source_url !== undefined && typeof ctx.data.source_url !== 'string') throw new PublicError('订阅来源地址需为文本');
  if (ctx.data.subscription_userinfo !== undefined && typeof ctx.data.subscription_userinfo !== 'string') throw new PublicError('订阅流量头需为文本');
  const text = str(ctx.data.value);
  return { ...parse(text), traffic: parseTraffic(ctx.data.subscription_userinfo || null),
    url: ctx.data.source_url ? publicURL(ctx.data.source_url).href : '', contentHash: await sha256(text) };
}

export async function withDataLock<T>(env: Env, fn: (leaseToken: string) => Promise<T>, allowSerialized = false): Promise<T> {
  if (allowSerialized && env.CLOUD?.dataWriteSerialized) return fn('');
  const lease = await acquireLease(env, 'data-write', 180);
  if (!lease) throw new AppSignal('BUSY_DATA_WRITE');
  try { return await fn(lease); } finally { await releaseLease(env, 'data-write', lease); }
}

function previewRequest(plan: (input: unknown) => Record<string, unknown>): Handler {
  return async ctx => {
    if (ctx.url.search) throw new PublicError('预览接口不接受查询参数');
    return ok(plan(ctx.data));
  };
}

type TokenTierSnapshot = Map<string, string | undefined>;

async function captureTokenTierSnapshot(env: Env): Promise<TokenTierSnapshot> {
  const rows = (await env.DB.prepare('SELECT id FROM tokens ORDER BY id LIMIT 501').all<{ id: string }>()).results;
  return new Map(rows.map(row => [row.id, env.CLOUD?.tokenPermissionTier?.(row.id)]));
}

function restoreTokenTierSnapshot(env: Env, snapshot: TokenTierSnapshot, restoredTokenIds: string[]) {
  const originalIds = new Set(snapshot.keys());
  for (const id of restoredTokenIds) {
    if (!originalIds.has(id)) env.CLOUD?.forgetTokenPermissionTier?.(id);
  }
  for (const [id, tier] of snapshot) {
    if (tier === undefined) env.CLOUD?.forgetTokenPermissionTier?.(id);
    else env.CLOUD?.setTokenPermissionTier?.(id, tier);
  }
}

async function sourceSlaRows(env: Env) {
  const [rows, settings] = await Promise.all([
    env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>(), getSettings(env),
  ]);
  const enabled = env.REMOTE_HTTP_ENABLED === 'true' && settings.auto_sync_min > 0;
  return rows.results.map(row => ({ id: row.id, observation: env.CLOUD?.sourceSyncStatus?.(row.id), enabled }));
}

async function failedNodeCleanupInventory(env: Env) {
  const [nodeRows, subscriptionRows] = await Promise.all([
    env.DB.prepare(`SELECT id,fingerprint,status,fail_streak,last_check,source,pinned FROM nodes ORDER BY id LIMIT ?`)
      .bind(FAILED_NODE_CLEANUP_LIMITS.nodes + 1).all<Record<string, unknown>>(),
    env.DB.prepare(`SELECT id,CASE WHEN length(node_ids)<=131072 THEN node_ids END AS node_ids FROM subscriptions ORDER BY id LIMIT ?`)
      .bind(FAILED_NODE_CLEANUP_LIMITS.subscriptions + 1).all<{ id: string; node_ids: string | null }>(),
  ]);
  if (nodeRows.results.length > FAILED_NODE_CLEANUP_LIMITS.nodes ||
      subscriptionRows.results.length > FAILED_NODE_CLEANUP_LIMITS.subscriptions) throw new PublicError('失效节点清理超出库存上限');
  const nodes: FailedNodeCleanupNode[] = nodeRows.results.map(row => ({ id: str(row.id), fingerprint: str(row.fingerprint),
    status: str(row.status), fail_streak: Number(row.fail_streak), last_check: typeof row.last_check === 'string' ? row.last_check : null,
    source: str(row.source), pinned: !!row.pinned }));
  const subscriptions = subscriptionRows.results.map(row => {
    if (!/^[\w-]{1,128}$/.test(row.id) || typeof row.node_ids !== 'string') throw new PublicError('订阅节点引用损坏或超限');
    let nodeIds: unknown;
    try { nodeIds = JSON.parse(row.node_ids); } catch { throw new PublicError('订阅节点引用损坏或超限'); }
    if (!Array.isArray(nodeIds) || nodeIds.length > FAILED_NODE_CLEANUP_LIMITS.nodes ||
        nodeIds.some(value => typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value))) throw new PublicError('订阅节点引用损坏或超限');
    return { id: row.id, node_ids: nodeIds as string[], rawNodeIds: row.node_ids };
  });
  const subscriptionSnapshot = await sha256(JSON.stringify(subscriptions.map(({ id, rawNodeIds }) => [id, rawNodeIds])));
  return { nodes, subscriptions, subscriptionSnapshot };
}

const routes: Record<string, Handler> = {
  'GET /api/nodes/pool-plan': async ctx => {
    const params = ctx.url.searchParams;
    let invalid = false;
    params.forEach((_value, key) => { if (!['limit', 'after', 'wrap', 'priority', 'maxAgeMinutes', 'maxStaleMinutes', 'pinned', 'strategy'].includes(key) || params.getAll(key).length !== 1) invalid = true; });
    const limit = params.get('limit') ?? '3';
    const after = params.get('after');
    const wrap = params.get('wrap') ?? '1';
    if (invalid || !/^(?:[1-9]|[1-9]\d|100)$/.test(limit) || after !== null && !/^[\w-]{1,128}$/.test(after) ||
        wrap !== '0' && wrap !== '1') {
      throw new PublicError('节点池计划参数无效');
    }
    const priority = parseNodePoolPriority(params.get('priority'));
    const maxAgeMinutes = parseNodePoolMaxAge(params.get('maxAgeMinutes'));
    const maxStaleMinutes = parseNodePoolMaxStale(params.get('maxStaleMinutes'), maxAgeMinutes);
    const pinned = parseNodePoolPinned(params.get('pinned'));
    const strategy = parseNodePoolStrategy(params.get('strategy'));
    const rows = await ctx.env.DB.prepare('SELECT id,last_check,pinned FROM nodes ORDER BY id LIMIT 5001').all<any>();
    const nowMs = Date.now();
    return ok({ ...planNodePoolBatch(rows.results.map(row => {
      const measured = timestamp(str(row.last_check)) * 1000;
      return { id: row.id, pinned: !!row.pinned, lastCheckAt: measured > 0 && measured <= nowMs ? measured : null };
    }), Number(limit), after, wrap === '1', priority,
    maxAgeMinutes === null ? undefined : { nowMs, maxAgeMinutes, ...(maxStaleMinutes === null ? {} : { maxStaleMinutes }) }, pinned, strategy),
    scope: 'read_only_pool_selection_plan', schedulerChanged: false });
  },
  'POST /api/nodes/pool-fairness': previewRequest(simulatePoolFairness),
  'POST /api/alerts/dedup/preview': previewRequest(planAlertDedup),
  'GET /api/backups/recovery-drill': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const cloud = ctx.env.CLOUD;
    if (ctx.url.searchParams.has('id')) {
      if (ctx.url.searchParams.size !== 1) throw new PublicError('恢复演练查询参数无效');
      if (!cloud?.getRecoveryDrill) return fail('恢复演练需要可用协调器', 503);
      try {
        const state = await cloud.getRecoveryDrill(ctx.url.searchParams.get('id') || '');
        return state ? ok({ ...state }) : fail('恢复演练不存在', 404);
      } catch (error) {
        if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
        throw error;
      }
    }
    if (!cloud?.listRecoveryDrills) return fail('恢复演练需要可用协调器', 503);
    try { return ok(await cloud.listRecoveryDrills(parseRecoveryDrillListQuery(ctx.url.searchParams))); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && error.message.includes('游标已过期')) return fail(error.message, 409);
      throw error;
    }
  },
  'GET /api/backups/recovery-drill/events': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseRecoveryDrillTimelineQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRecoveryDrillTimeline) return fail('恢复演练时间线需要可用协调器', 503);
    try {
      const result = await ctx.env.CLOUD.exportRecoveryDrillTimeline(query);
      if (!result) return fail('恢复演练不存在', 404);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Recovery-Drill-Timeline-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Recovery-Drill-Timeline-Bytes', String(textEncoder.encode(result.text).byteLength));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/backups/recovery-drill': async ctx => {
    if (ctx.url.search) throw new PublicError('恢复演练不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const cloud = ctx.env.CLOUD;
    if (!cloud?.createRecoveryDrill || !cloud.confirmRecoveryDrill || !cloud.advanceRecoveryDrill || !cloud.getRecoveryDrill) {
      return fail('恢复演练需要可用协调器', 503);
    }
    if (ctx.data.action === 'create' && Object.keys(ctx.data).every(key => ['action', 'plan', 'requestId'].includes(key)) && ctx.data.plan !== undefined) {
      if (ctx.data.requestId !== undefined && typeof ctx.data.requestId !== 'string') throw new PublicError('恢复演练请求编号无效');
      try { return ok({ ...await cloud.createRecoveryDrill(ctx.data.plan, ctx.data.requestId) }); }
      catch (error) {
        if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
        throw error;
      }
    }
    if (ctx.data.action === 'confirm' && Object.keys(ctx.data).every(key => ['action', 'id', 'confirmed'].includes(key)) && typeof ctx.data.id === 'string') {
      try { return ok({ ...await cloud.confirmRecoveryDrill(ctx.data.id, ctx.data.confirmed) }); }
      catch (error) {
        if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
        throw error;
      }
    }
    if (ctx.data.action === 'advance' && Object.keys(ctx.data).every(key => ['action', 'id', 'expectedNextStep'].includes(key)) &&
        typeof ctx.data.id === 'string' && (Object.keys(ctx.data).length === 2 ||
          Object.keys(ctx.data).length === 3 && typeof ctx.data.expectedNextStep === 'number')) {
      try { return ok({ ...await cloud.advanceRecoveryDrill(ctx.data.id,
        typeof ctx.data.expectedNextStep === 'number' ? ctx.data.expectedNextStep : undefined) }); }
      catch (error) {
        if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
        if (error instanceof PublicError && error.message.includes('步骤游标冲突')) return fail(error.message, 409);
        throw error;
      }
    }
    throw new PublicError('恢复演练请求无效');
  },
  'POST /api/ops/consistency-repair': async ctx => {
    if (ctx.url.search) throw new PublicError('一致性修复不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.data.action === 'plan' && Object.keys(ctx.data).length === 1) {
      if (!ctx.env.SESSION_SECRET) throw new PublicError('一致性修复暂不可用');
      return ok(await createConsistencyRepairPlan(ctx.env.DB, ctx.env.SESSION_SECRET));
    }
    const action = ctx.data.action;
    if (!['apply', 'rollback'].includes(action) || ctx.data.confirmed !== true || typeof ctx.data.planToken !== 'string' ||
        Object.keys(ctx.data).some(key => !['action', 'confirmed', 'planToken'].includes(key))) {
      throw new PublicError('一致性修复必须提交有效计划并明确确认');
    }
    if (!ctx.env.SESSION_SECRET) throw new PublicError('一致性修复暂不可用');
    const planToken = ctx.data.planToken;
    if (typeof planToken !== 'string') throw new PublicError('一致性修复计划无效');
    const secret = ctx.env.SESSION_SECRET;
    const plan = await readConfirmedConsistencyRepair(planToken, secret);
    if (plan.action !== action) throw new PublicError('一致性修复计划与操作不符');
    return withDataLock(ctx.env, async () => {
      const rollbackToken = action === 'apply' ? await createConsistencyRollbackToken(plan, secret) : null;
      try { await applyConsistencyRepairPlan(ctx.env.DB, plan); }
      catch (error) {
        if (error instanceof PublicError || error instanceof AppSignal && (error.code === 'FREE_D1_BUDGET' || error.code === 'FREE_D1_QUOTA')) throw error;
        throw new PublicError('一致性修复发生并发冲突或事务失败，请重新审计');
      }
      return ok({ applied: action === 'apply', rolledBack: action === 'rollback', affectedSubscriptions: plan.updates.length,
        removedMissingReferences: plan.updates.reduce((sum, update) => sum + update.removedMissingReferences, 0),
        removedDuplicateReferences: plan.updates.reduce((sum, update) => sum + update.removedDuplicateReferences, 0),
        rollbackToken, auditRecorded: true });
    });
  },
  'POST /api/nodes/failed-cleanup': async ctx => {
    if (ctx.url.search) throw new PublicError('失效节点清理不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.SESSION_SECRET) throw new PublicError('失效节点清理暂不可用');
    if (ctx.data.action === 'plan' && Object.keys(ctx.data).every(key => ['action', 'policy'].includes(key))) {
      const policy = normalizeFailedNodeCleanupPolicy(ctx.data.policy);
      const inventory = await failedNodeCleanupInventory(ctx.env);
      const plan = await planFailedNodeCleanup({ nodes: inventory.nodes,
        subscriptions: inventory.subscriptions.map(({ node_ids }) => ({ node_ids })) }, policy);
      const expiresAt = Date.now() + 5 * 60_000;
      const token = await sealFailedNodeCleanupPlan({ version: 1, expiresAt, subscriptionSnapshot: inventory.subscriptionSnapshot,
        candidates: plan.candidates }, ctx.env.SESSION_SECRET);
      return ok({ version: plan.version, scope: plan.scope, dryRun: true, policy: plan.policy,
        expiresAt: new Date(expiresAt).toISOString(), candidates: plan.candidates.map(({ id: nodeId, reason }) => ({ id: nodeId, reason })),
        retained: plan.retained, planToken: token });
    }
    if (ctx.data.action !== 'apply' || ctx.data.confirmed !== true || typeof ctx.data.planToken !== 'string' ||
        Object.keys(ctx.data).some(key => !['action', 'confirmed', 'planToken'].includes(key))) {
      throw new PublicError('失效节点清理必须提交有效计划并明确确认');
    }
    const confirmed = await readConfirmedFailedNodeCleanupPlan(ctx.data.planToken, ctx.env.SESSION_SECRET);
    return withDataLock(ctx.env, async () => {
      const inventory = await failedNodeCleanupInventory(ctx.env);
      if (inventory.subscriptionSnapshot !== confirmed.subscriptionSnapshot) throw new PublicError('订阅引用已变化，请重新生成清理计划');
      const nodes = new Map(inventory.nodes.map(node => [node.id, node]));
      const matched: FailedNodeCleanupNode[] = [];
      for (const candidate of confirmed.candidates) {
        const current = nodes.get(candidate.id);
        if (!current || !await failedNodeCleanupMatchesSnapshot(current, candidate)) throw new PublicError('节点状态已变化，请重新生成清理计划');
        matched.push(current);
      }
      if (confirmed.expiresAt <= Date.now()) throw new PublicError('失效节点清理计划已过期，请重新生成清理计划');
      if (!matched.length) return ok({ applied: true, deleted: 0 });
      const snapshots = JSON.stringify(matched);
      const result = await ctx.env.DB.prepare(`DELETE FROM nodes
        WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
          AND (SELECT COUNT(*) FROM nodes AS n JOIN json_each(?) AS c ON n.id=json_extract(c.value,'$.id')
            WHERE n.fingerprint=json_extract(c.value,'$.fingerprint')
              AND n.status=json_extract(c.value,'$.status')
              AND n.fail_streak=json_extract(c.value,'$.fail_streak')
              AND n.last_check IS json_extract(c.value,'$.last_check')
              AND n.source=json_extract(c.value,'$.source')
              AND n.pinned=json_extract(c.value,'$.pinned'))=json_array_length(?)
          AND NOT EXISTS (SELECT 1 FROM subscriptions AS s, json_each(s.node_ids) AS refs
            JOIN json_each(?) AS c ON refs.value=json_extract(c.value,'$.id'))`)
        .bind(snapshots, snapshots, snapshots, snapshots).run();
      if (result.meta.changes !== confirmed.candidates.length) throw new PublicError('清理条件已变化，请重新生成计划');
      ctx.env.CLOUD?.invalidate();
      return ok({ applied: true, deleted: result.meta.changes });
    });
  },
  'GET /api/ops/consistency-audit': async ctx => {
    if (ctx.url.search) throw new PublicError('跨域一致性审计不接受查询参数');
    const nowMs = Date.now();
    const [settings, subscriptionRows, nodeRows, backup, trends] = await Promise.all([
      getSettings(ctx.env),
      ctx.env.DB.prepare('SELECT id,CASE WHEN length(node_ids)<=131072 THEN node_ids END AS node_ids FROM subscriptions ORDER BY id LIMIT 101')
        .all<{ id: string; node_ids: string | null }>(),
      ctx.env.DB.prepare('SELECT id,last_check FROM nodes ORDER BY id LIMIT 5001').all<{ id: string; last_check: string | null }>(),
      ctx.env.DB.prepare('SELECT COUNT(*) AS retained,MAX(created) AS created FROM backups').first<{ retained: number; created: string | null }>(),
      healthTrends(ctx.env, new URL('/api/health/trends?limit=100', ctx.url), nowMs),
    ]);
    const enabled = ctx.env.REMOTE_HTTP_ENABLED === 'true' && settings.auto_sync_min > 0;
    const status = ctx.env.CLOUD?.status(settings).backup as SchedulerState['backupStatus'] | null;
    return ok(buildCrossDomainAudit({ nowMs, nodes: nodeRows.results,
      subscriptions: subscriptionRows.results.map(row => ({ ...row, enabled, observation: ctx.env.CLOUD?.sourceSyncStatus?.(row.id) })),
      backup: { retained: backup?.retained ?? 0, created: backup?.created ?? null,
        lastSuccessAt: status?.lastSuccessAt, lastErrorAt: status?.lastError?.at },
      alertRules: normalizeHealthAlertRules(settings.health_alert_rules), alertNodes: trends.nodes }));
  },
  'GET /api/subs/sla': async ctx => {
    if (ctx.url.search) throw new PublicError('来源 SLA 查询参数无效');
    return ok(evaluateSourceSla(await sourceSlaRows(ctx.env)));
  },
  'POST /api/subs/sla/preview': async ctx => {
    if (ctx.url.search) throw new PublicError('来源 SLA 查询参数无效');
    const policy = validateSourceSlaPolicy(ctx.data);
    const rows = await sourceSlaRows(ctx.env);
    return ok(compareSourceSla(rows, policy, Date.now()));
  },
  'GET /api/nodes/tag-rules': async ctx => ctx.env.CLOUD?.nodeTagPolicy
    ? ok({ policy: ctx.env.CLOUD.nodeTagPolicy() }) : fail('节点标签规则需要云端协调器', 503),
  'POST /api/nodes/tag-rules': async ctx => {
    if (!ctx.env.CLOUD?.setNodeTagPolicy) return fail('节点标签规则需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('节点标签规则无效');
    const policy = validateNodeTagPolicy(ctx.data.policy);
    ctx.env.CLOUD.setNodeTagPolicy(policy);
    return ok({ policy });
  },
  'GET /api/nodes/tag-rules/preview': async ctx => {
    if (ctx.url.search) throw new PublicError('节点标签预览查询参数无效');
    const policy = ctx.env.CLOUD?.nodeTagPolicy?.();
    if (!policy) return fail('节点标签规则需要云端协调器', 503);
    const nodes = await exportNodes(ctx.env);
    return ok({ version: 1, scope: 'current_node_rule_tag_preview', nodeCount: nodes.length,
      nodes: applyNodeTagRules(nodes, policy).map(node => ({ id: node.id, tags: node.rule_tags || [] })) });
  },
  'GET /api/export/manifest': async ctx => {
    const target = ctx.url.searchParams.get('format') || 'clash';
    if (!['clash', 'singbox', 'base64', 'links'].includes(target)) throw new PublicError('导出清单格式无效');
    const after = ctx.url.searchParams.get('after') || '', limitText = ctx.url.searchParams.get('limit') || '100';
    let unknown = false;
    ctx.url.searchParams.forEach((_value, key) => { if (!['format', 'after', 'limit'].includes(key)) unknown = true; });
    if (ctx.url.searchParams.getAll('format').length > 1 || ctx.url.searchParams.getAll('after').length > 1 ||
        ctx.url.searchParams.getAll('limit').length > 1 || unknown ||
        !/^(?:[1-9]|[1-9][0-9]|100)$/.test(limitText)) throw new PublicError('导出清单查询参数无效');
    const nodes = await exportNodes(ctx.env);
    const template = ctx.env.CLOUD?.exportTemplate?.();
    const templated = template ? applyExportTemplate(nodes, template, target as ExportTemplateTarget) : nodes;
    const groups = ctx.env.CLOUD?.smartGroups?.();
    const selected = groups ? applySmartGroups(templated, groups) : templated;
    const policyVersion = await sha256(JSON.stringify({ groups, template, order: ctx.env.CLOUD?.distributionOrder?.() }));
    const manifest = await buildNodeExportManifest(selected, target as 'clash' | 'singbox' | 'base64' | 'links', policyVersion);
    return ok(pageExportManifest(manifest, after, Number(limitText)));
  },
  'GET /api/subs/conflicts/preview': async ctx => ok(await previewSyncConflicts(ctx.env, ctx.url)),
  'GET /api/subs/conflicts/trends': async ctx => {
    if (!ctx.env.CLOUD?.sourceChanges) return fail('冲突趋势需要云端协调器', 503);
    const query = parseConflictTrendQuery(ctx.url.searchParams);
    if (query.format) {
      const result = conflictTrendExport(ctx.env.CLOUD.sourceChanges(), query);
      return textResponse(ctx, result.text, result.contentType, result.filename, true);
    }
    return ok(conflictTrendReport(ctx.env.CLOUD.sourceChanges(), query));
  },
  'GET /api/health/report': async ctx => {
    let reportUrl = ctx.url;
    const profileIds = ctx.url.searchParams.getAll('profileId');
    if (profileIds.length) {
      if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
      let invalidQuery = profileIds.length !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(profileIds[0]);
      ctx.url.searchParams.forEach((_value, key) => { if (key !== 'profileId' && key !== 'format') invalidQuery = true; });
      if (invalidQuery) throw new PublicError('健康报告档案参数无效');
      if (!ctx.env.CLOUD?.healthReportProfiles) return fail('健康报告档案需要云端协调器', 503);
      const stored = await ctx.env.CLOUD.healthReportProfiles(parseHealthReportProfileListQuery(new URLSearchParams()));
      if (stored.degraded) return fail('健康报告档案存储损坏', 503);
      const profile = stored.state.profiles.find(item => item.id === profileIds[0]);
      if (!profile) return fail('健康报告档案不存在', 404);
      reportUrl = new URL(ctx.url);
      reportUrl.search = healthReportProfileQueryParams(profile).toString();
      for (const format of ctx.url.searchParams.getAll('format')) reportUrl.searchParams.append('format', format);
    }
    const result = await healthReport(ctx.env, reportUrl);
    if (result.format === 'json') return ok(result.report);
    const response = textResponse(ctx, healthReportText(result.report), 'text/plain', 'subhub-health-report.txt');
    response.headers.set('Content-Disposition', 'attachment; filename="subhub-health-report.txt"');
    return response;
  },
  'GET /api/health/report/profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseHealthReportProfileListQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.healthReportProfiles) return fail('健康报告档案需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.healthReportProfiles(query));
  },
  'GET /api/health/report/profiles/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('健康报告档案导出不接受查询参数');
    if (!ctx.env.CLOUD?.healthReportProfiles) return fail('健康报告档案需要云端协调器', 503);
    const profiles = await ctx.env.CLOUD.healthReportProfiles(parseHealthReportProfileListQuery(new URLSearchParams()));
    if (profiles.degraded) return fail('健康报告档案存储损坏', 503);
    const latestProfileTime = Math.max(Date.now(), ...profiles.state.profiles.flatMap(profile => [profile.createdAt, profile.updatedAt]));
    const body = JSON.stringify(exportHealthReportProfiles(profiles.state, latestProfileTime));
    const response = textResponse(ctx, body, 'application/json; charset=utf-8', 'subhub-health-report-profiles.json', true);
    response.headers.set('X-Subhub-Health-Report-Profiles-SHA256', await sha256(body));
    response.headers.set('X-Subhub-Health-Report-Profiles-Bytes', String(textEncoder.encode(body).byteLength));
    return response;
  },
  'GET /api/nodes/import/statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseImportStatisticsQuery(ctx.url.searchParams, Date.now());
    if (ctx.url.searchParams.has('format') || query.download) {
      if (!ctx.env.CLOUD?.downloadImportStatistics) return fail('导入统计需要云端协调器', 503);
      const result = await ctx.env.CLOUD.downloadImportStatistics(query);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Import-Statistics-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Import-Statistics-Bytes', String(textEncoder.encode(result.text).byteLength));
      return response;
    }
    return ctx.env.CLOUD?.importStatistics ? ok(await ctx.env.CLOUD.importStatistics(query)) : fail('导入统计需要云端协调器', 503);
  },
  'POST /api/nodes/import/statistics/prune': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导入统计清理不接受查询参数');
    if (!ctx.env.CLOUD?.manageImportStatistics) return fail('导入统计清理需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageImportStatistics(ctx.data));
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('预览已变更'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/health/report/profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('健康报告档案不接受查询参数');
    if (!ctx.env.CLOUD?.updateHealthReportProfiles) return fail('健康报告档案需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateHealthReportProfiles(ctx.data);
      return change ? ok(change) : fail('健康报告档案不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('编号已存在') ||
          error.message.includes('编号冲突'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/anomalies': async ctx => {
    if (ctx.url.search) throw new PublicError('订阅异常查询参数无效');
    const [rows, settings] = await Promise.all([
      ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>(), getSettings(ctx.env),
    ]);
    const autoSyncEnabled = ctx.env.REMOTE_HTTP_ENABLED === 'true' && settings.auto_sync_min > 0;
    return ok({ ...subscriptionAnomalyReport(rows.results.map(row => ({ id: row.id,
      observation: ctx.env.CLOUD?.sourceSyncStatus?.(row.id), autoSyncEnabled }))) });
  },
  'GET /api/nodes/history/replay': async ctx => ok(await nodeHistoryReplay(ctx.env, ctx.url)),
  'GET /api/rate-limits': async ctx => {
    if (ctx.url.search) throw new PublicError('限流状态查询参数无效');
    return ctx.env.CLOUD?.rateLimitStatus ? ok(ctx.env.CLOUD.rateLimitStatus()) : fail('限流状态需要云端协调器', 503);
  },
  'GET /api/rate-limits/report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { query } = parseApiRateLimitReportQuery(ctx.url.searchParams);
    return ctx.env.CLOUD?.rateLimitReports ? ok(await ctx.env.CLOUD.rateLimitReports(query)) : fail('限流报表需要云端协调器', 503);
  },
  'GET /api/rate-limits/alerts': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流预警状态查询不接受查询参数');
    return ctx.env.CLOUD?.rateLimitAlerts ? ok(await ctx.env.CLOUD.rateLimitAlerts()) : fail('限流预警需要云端协调器', 503);
  },
  'POST /api/rate-limits/alerts': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流预警配置不接受查询参数');
    if (!ctx.env.CLOUD?.configureRateLimitAlerts) return fail('限流预警需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.configureRateLimitAlerts(ctx.data));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/rate-limits/alerts/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertHistory) return fail('限流预警历史需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.rateLimitAlertHistory(parseApiRateLimitAlertHistoryQuery(ctx.url.searchParams)));
  },
  'GET /api/rate-limits/alerts/escalations/report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertEscalationReport) return fail('限流升级报表需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.rateLimitAlertEscalationReport(
      parseApiRateLimitAlertEscalationReportQuery(ctx.url.searchParams)));
  },
  'GET /api/rate-limits/alerts/silence-audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertSilenceAudit) return fail('限流预警静默审计需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.rateLimitAlertSilenceAudit(parseApiRateLimitSilenceAuditQuery(ctx.url.searchParams)));
  },
  'GET /api/rate-limits/alerts/silence-audit/report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertSilenceReport) return fail('限流预警静默报表需要云端协调器', 503);
    const query = parseApiRateLimitSilenceAuditReportQuery(ctx.url.searchParams);
    const report = await ctx.env.CLOUD.rateLimitAlertSilenceReport(query);
    if (!query.format) return ok({ ...report });
    const attachment = await exportApiRateLimitSilenceAuditReport(report, query.format);
    const response = textResponse(ctx, attachment.text, attachment.contentType, attachment.filename, true);
    response.headers.set('X-Subhub-Rate-Limit-Silence-Report-SHA256', attachment.sha256);
    response.headers.set('X-Subhub-Rate-Limit-Silence-Report-Bytes', String(attachment.bytes));
    return response;
  },
  'GET /api/rate-limits/alerts/report-subscriptions': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    const query = parseApiRateLimitAlertReportSubscriptionQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.rateLimitAlertReportSubscriptions) return fail('限流预警报表订阅需要云端协调器', 503);
    if (ctx.session.role !== 'admin') {
      if (!query.groupId) return fail('需要明确选择已授权的报表分组', 403);
      if (!ctx.env.CLOUD.rateLimitAlertReportSubscriptionsForUser) return fail('限流预警报表分组权限需要云端协调器', 503);
      const view = await ctx.env.CLOUD.rateLimitAlertReportSubscriptionsForUser(query, ctx.session.id);
      if (!view) return fail('当前账号无权读取该报表分组', 403);
      return ok({ version: view.version, scope: view.scope, generatedAt: view.generatedAt, subscriptions: view.subscriptions });
    }
    return ok(await ctx.env.CLOUD.rateLimitAlertReportSubscriptions(query));
  },
  'GET /api/rate-limits/alerts/report-subscriptions/delivery-audit': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    if (!ctx.env.CLOUD?.rateLimitAlertReportDeliveryAudit) return fail('限流预警报表投递审计需要云端协调器', 503);
    const query = parseApiRateLimitAlertReportDeliveryAuditQuery(ctx.url.searchParams);
    let report: Awaited<ReturnType<NonNullable<typeof ctx.env.CLOUD.rateLimitAlertReportDeliveryAudit>>> | null;
    if (ctx.session.role !== 'admin') {
      if (!query.groupId) return fail('需要明确选择已授权的报表分组', 403);
      if (!ctx.env.CLOUD.rateLimitAlertReportDeliveryAuditForUser) return fail('限流预警报表分组权限需要云端协调器', 503);
      report = await ctx.env.CLOUD.rateLimitAlertReportDeliveryAuditForUser(query, ctx.session.id);
      if (!report) return fail('当前账号无权读取该报表分组', 403);
      if (!query.format) {
        const { sequence: _sequence, ...scopedReport } = report;
        return ok(scopedReport);
      }
    } else {
      report = await ctx.env.CLOUD.rateLimitAlertReportDeliveryAudit(query);
    }
    if (!query.format) return ok(report);
    const attachment = exportApiRateLimitAlertReportDeliveryAudit(report, query.format);
    return auditAttachment(ctx, attachment.text, attachment.contentType, attachment.filename);
  },
  'GET /api/rate-limits/alerts/report-subscriptions/retry-policy': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流报表投递重试策略查询不接受参数');
    return ctx.env.CLOUD?.rateLimitAlertDeliveryRetryPolicy
      ? ok(await ctx.env.CLOUD.rateLimitAlertDeliveryRetryPolicy()) : fail('限流报表投递重试策略需要云端协调器', 503);
  },
  'POST /api/rate-limits/alerts/report-subscriptions/retry-policy': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流报表投递重试策略更新不接受参数');
    if (!ctx.env.CLOUD?.updateRateLimitAlertDeliveryRetryPolicy) return fail('限流报表投递重试策略需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.updateRateLimitAlertDeliveryRetryPolicy(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/rate-limits/alerts/report-groups/permissions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流报表分组权限查询不接受参数');
    return ctx.env.CLOUD?.rateLimitAlertReportGroupPermissions
      ? ok(await ctx.env.CLOUD.rateLimitAlertReportGroupPermissions()) : fail('限流报表分组权限需要云端协调器', 503);
  },
  'POST /api/rate-limits/alerts/report-groups/permissions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流报表分组权限更新不接受参数');
    if (!ctx.env.CLOUD?.updateRateLimitAlertReportGroupPermission) return fail('限流报表分组权限需要云端协调器', 503);
    if (!ctx.data || typeof ctx.data.userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(ctx.data.userId)) {
      throw new PublicError('限流报表分组权限目标用户无效');
    }
    const user = await ctx.env.DB.prepare("SELECT id FROM users WHERE id=? AND role='user'")
      .bind(ctx.data.userId).first<{ id: string }>();
    if (!user) return fail('普通用户不存在', 404);
    try {
      return ok(await ctx.env.CLOUD.updateRateLimitAlertReportGroupPermission(ctx.data, ctx.session.id));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/rate-limits/alerts/report-groups/permissions/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertReportGroupPermissionAudit) return fail('限流报表分组权限审计需要云端协调器', 503);
    const query = parseApiRateLimitAlertReportGroupPermissionAuditQuery(ctx.url.searchParams);
    const report = await ctx.env.CLOUD.rateLimitAlertReportGroupPermissionAudit(query);
    if (!query.format) return ok(report);
    const attachment = exportApiRateLimitAlertReportGroupPermissionAudit(report, query.format);
    return auditAttachment(ctx, attachment.text, attachment.contentType, attachment.filename);
  },
  'GET /api/rate-limits/alerts/report-subscriptions/dead-letters': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertDeliveryDeadLetters) return fail('限流预警死信队列需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.rateLimitAlertDeliveryDeadLetters(parseApiRateLimitAlertDeliveryDeadLetterQuery(ctx.url.searchParams)));
  },
  'GET /api/rate-limits/alerts/report-subscriptions/dead-letters/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.rateLimitAlertDeliveryDeadLetterAudit) return fail('限流预警死信审计需要云端协调器', 503);
    if (ctx.url.searchParams.has('format')) throw new PublicError('限流预警死信审计不支持该导出格式');
    const query = parseApiRateLimitAlertDeliveryDeadLetterAuditQuery(ctx.url.searchParams);
    return ok(await ctx.env.CLOUD.rateLimitAlertDeliveryDeadLetterAudit(query));
  },
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/retry': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流预警死信重投不接受参数');
    if (!ctx.env.CLOUD?.retryRateLimitAlertDeliveryDeadLetter) return fail('限流预警死信队列需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.retryRateLimitAlertDeliveryDeadLetter(ctx.data, ctx.session.id));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('当前不可重投') || error.message.includes('还未到期')) {
        return fail(error.message, 409);
      }
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/discard': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流预警死信丢弃不接受参数');
    if (!ctx.env.CLOUD?.discardRateLimitAlertDeliveryDeadLetter) return fail('限流预警死信队列需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.discardRateLimitAlertDeliveryDeadLetter(ctx.data, ctx.session.id));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('当前不可丢弃')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/rate-limits/alerts/report-subscriptions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('限流预警报表订阅更新不接受参数');
    if (!ctx.env.CLOUD?.updateRateLimitAlertReportSubscriptions) return fail('限流预警报表订阅需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.updateRateLimitAlertReportSubscriptions(ctx.data));
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('编号冲突'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/rate-limits/report/trends': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseApiRateLimitReportTrendQuery(ctx.url.searchParams);
    return ctx.env.CLOUD?.rateLimitReportTrends
      ? ok(await ctx.env.CLOUD.rateLimitReportTrends(query)) : fail('限流趋势需要云端协调器', 503);
  },
  'GET /api/rate-limits/report/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { format, query } = parseApiRateLimitReportQuery(ctx.url.searchParams, true);
    if (!ctx.env.CLOUD?.exportRateLimitReports) return fail('限流报表导出需要云端协调器', 503);
    const result = await ctx.env.CLOUD.exportRateLimitReports(query, format!);
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Rate-Limit-Report-SHA256', result.sha256);
    response.headers.set('X-Subhub-Rate-Limit-Report-Bytes', String(result.bytes));
    return response;
  },
  'POST /api/rate-limits/report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).sort().join(',') !== 'action,confirmed,expectedSequence' ||
        ctx.data.action !== 'capture' || ctx.data.confirmed !== true || !Number.isSafeInteger(ctx.data.expectedSequence) ||
        ctx.data.expectedSequence < 0) throw new PublicError('限流报表捕获参数无效');
    if (!ctx.env.CLOUD?.captureRateLimitReport) return fail('限流报表需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.captureRateLimitReport(ctx.data.expectedSequence));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/quality': async ctx => {
    const rows = await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>();
    const generatedAt = Date.now();
    return ok({ version: 1, generatedAt, scope: 'bounded_source_sync_quality_prediction', sources: rows.results.map(row =>
      predictSourceQuality(row.id, ctx.env.CLOUD?.sourceSyncStatus?.(row.id), generatedAt)) });
  },
  'GET /api/subs/forecast': async ctx => {
    if (ctx.url.search) throw new PublicError('来源健康预测查询参数无效');
    const rows = await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>();
    return ok(sourceHealthForecastReport(rows.results.map(row => ({ id: row.id,
      observation: ctx.env.CLOUD?.sourceSyncStatus?.(row.id) }))));
  },
  'POST /api/subs/failover/preview': async ctx => {
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('来源故障转移参数无效');
    const policy = validateSourceFailoverPolicy(ctx.data.policy);
    const rows = await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>();
    const observations = { sources: Object.fromEntries(rows.results.map(row => [row.id, ctx.env.CLOUD?.sourceSyncStatus?.(row.id)])) };
    return ok({ ...planSourceFailover(policy, observations, undefined, Date.now()) });
  },
  'GET /api/nodes/dedup-preview': async ctx => {
    const rows = await ctx.env.DB.prepare('SELECT id,fingerprint,source,created,pinned,type,server,port FROM nodes ORDER BY id LIMIT 5001').all<any>();
    if (rows.results.length > 5000) throw new PublicError('去重节点数量超过限制');
    const nodes = await Promise.all(rows.results.map(async row => ({ id: row.id, fingerprint: row.fingerprint,
      source: row.source, created: row.created, pinned: !!row.pinned,
      endpointFingerprint: await sha256(JSON.stringify([row.type, String(row.server).toLowerCase(), row.port])) })));
    return ok({ ...buildDedupPreview(nodes) });
  },
  'GET /api/nodes/dedup-plan-v2': async ctx => {
    if (ctx.url.search) throw new PublicError('去重计划不接受查询参数');
    const rows = await ctx.env.DB.prepare('SELECT id,name,source,created,pinned,country,node_group,type,server,port,fingerprint FROM nodes ORDER BY id LIMIT 5001').all<any>();
    if (rows.results.length > 5000) throw new PublicError('节点库存超过去重计划上限');
    const memberships = await ctx.env.DB.prepare('SELECT id,node_ids FROM subscriptions ORDER BY created,id LIMIT 100').all<any>();
    const sourceByNode = new Map<string, string[]>();
    for (const subscription of memberships.results) {
      if (!/^[\w-]{1,128}$/.test(str(subscription.id))) continue;
      const ids = parseJSON<unknown>(subscription.node_ids, []);
      if (!Array.isArray(ids)) continue;
      for (const nodeId of ids) if (typeof nodeId === 'string') {
        const sources = sourceByNode.get(nodeId) || [];
        sources.push(subscription.id);
        sourceByNode.set(nodeId, sources);
      }
    }
    const nodes = await Promise.all(rows.results.map(async row => {
      const rawSource = str(row.source), mappedSources = sourceByNode.get(str(row.id)) || [];
      const directSubscription = /^sub:([\w-]{1,128})$/.exec(rawSource)?.[1];
      const manualOwned = /^(?:manual|text)$/.test(rawSource) || rawSource.startsWith('batch:');
      const sourceIds = [...new Set([...mappedSources, ...(directSubscription ? [directSubscription] : []),
        ...(manualOwned ? ['manual'] : []), ...(!mappedSources.length && !directSubscription && !manualOwned ? ['legacy'] : [])])];
      return { id: row.id, fingerprint: row.fingerprint, sourceIds,
      created: row.created, pinned: !!row.pinned, name: row.name, country: row.country, node_group: row.node_group,
      type: row.type, server: row.server, port: row.port,
      endpointFingerprint: await sha256(JSON.stringify([row.type, String(row.server).toLowerCase(), row.port])) };
    }));
    const plan = buildDedupPolicyV2(nodes);
    return ok({ ...plan, scope: 'complete_bounded_inventory_dedup_plan', metrics: { inventoryNodeCount: rows.results.length } });
  },
  'GET /api/export/preflight': async ctx => {
    const query = parseExportPreflight(ctx.url.searchParams, ctx.request.headers.get('User-Agent'));
    const [settings, inventory] = await Promise.all([getSettings(ctx.env), exportNodes(ctx.env, 5000)]);
    return ok(exportPreflight(inventory, query, settings, ctx.env.CLOUD?.exportTemplate?.(), ctx.env.CLOUD?.smartGroups?.()));
  },
  'POST /api/export/plans': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出执行计划不接受查询参数');
    const [settings, inventory] = await Promise.all([getSettings(ctx.env), exportNodes(ctx.env, 5000)]);
    return ok({ plan: await buildExportExecutionPlan(inventory, ctx.data, settings,
      ctx.env.CLOUD?.exportTemplate?.(), ctx.env.CLOUD?.smartGroups?.()) });
  },
  'POST /api/export/plans/execute': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const startedAt = Date.now();
    const candidate = ctx.data.plan && typeof ctx.data.plan === 'object' && !Array.isArray(ctx.data.plan)
      ? ctx.data.plan as Record<string, unknown> : null;
    const intent = candidate?.intent && typeof candidate.intent === 'object' && !Array.isArray(candidate.intent)
      ? candidate.intent as Record<string, unknown> : null;
    const format = typeof intent?.format === 'string' && EXPORT_COMPATIBILITY_FORMATS.includes(intent.format as ExportCompatibilityFormat)
      ? intent.format as ExportCompatibilityFormat : null;
    const selectedCount = Array.isArray(candidate?.selectedNodeIds)
      ? Math.min(5000, candidate.selectedNodeIds.length) : 0;
    let result: Awaited<ReturnType<typeof executeExportExecutionPlan>>;
    try {
      if (ctx.url.search || Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'plan')) {
        throw new PublicError('导出执行请求无效');
      }
      const [settings, inventory] = await Promise.all([getSettings(ctx.env), exportNodes(ctx.env, 5000)]);
      result = await executeExportExecutionPlan(inventory, ctx.data.plan, settings,
        ctx.env.CLOUD?.exportTemplate?.(), ctx.env.CLOUD?.smartGroups?.());
    } catch (error) {
      if (format && ctx.env.CLOUD?.recordExportExecutionHistory) {
        const message = error instanceof Error ? error.message : '';
        const reason = /过期|已变化|重新预检/.test(message) ? 'stale_plan' as const :
          /需要确认有损/.test(message) ? 'review_required' as const :
            /没有可导出/.test(message) ? 'empty_selection' as const :
              /不能安全序列化/.test(message) ? 'blocked_plan' as const :
                /请求无效|参数无效/.test(message) ? 'invalid_request' as const :
                  error instanceof PublicError ? 'serialization_failed' as const : 'internal_error' as const;
        const outcome = reason === 'review_required' ? 'review_required' as const :
          reason === 'empty_selection' ? 'empty' as const : 'blocked' as const;
        const durationMs = Math.min(3_600_000, Math.max(0, Date.now() - startedAt));
        const recorded = await ctx.env.CLOUD.recordExportExecutionHistory({ format, status: 'rejected', outcome,
          selectedCount, bytes: null, durationMs, reason });
        if (!recorded) return fail('导出执行记录存储不可用', 503);
      }
      throw error;
    }
    if (ctx.env.CLOUD?.recordExportExecutionHistory) {
      const durationMs = Math.min(3_600_000, Math.max(0, Date.now() - startedAt));
      const recorded = await ctx.env.CLOUD.recordExportExecutionHistory({ format: result.plan.intent.format, status: 'completed',
        outcome: 'ready', selectedCount: result.plan.selectedNodeIds.length, bytes: result.bytes, durationMs });
      if (!recorded) return fail('导出执行记录存储不可用', 503);
    }
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Export-Plan-SHA256', result.sha256);
    response.headers.set('X-Subhub-Export-Plan-Bytes', String(result.bytes));
    return response;
  },
  'POST /api/export/profiles/migrate': async ctx => {
    if (ctx.url.search || Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'profile')) {
      throw new PublicError('导出档案迁移参数无效');
    }
    return ok({ clientProfile: migrateExportClientProfile(ctx.data.profile) });
  },
  'POST /api/export/profiles/negotiate': async ctx => {
    if (ctx.url.search) throw new PublicError('导出能力协商不接受查询参数');
    const request = parseExportNegotiation(ctx.data, ctx.request.headers.get('User-Agent'));
    const [settings, inventory] = await Promise.all([getSettings(ctx.env), exportNodes(ctx.env, 5000)]);
    const { report, nodes } = negotiateExport(inventory, request, settings, ctx.env.CLOUD?.exportTemplate?.(), ctx.env.CLOUD?.smartGroups?.());
    ctx.env.CLOUD?.recordNegotiationAudit?.({ ...report, download: request.download });
    if (!request.download) return ok(report);
    if (!nodes.length) return fail('没有可按协商策略导出的节点', 409, { report });
    const singbox = report.format === 'singbox';
    const response = textResponse(ctx, serializeExport(nodes, report.format, settings), singbox ? 'application/json' : 'text/yaml',
      `subhub-${report.profileId}.${singbox ? 'json' : 'yaml'}`, true);
    response.headers.set('X-Subhub-Export-Selection', report.outcome);
    response.headers.set('X-Subhub-Export-Excluded', String(report.excluded.length));
    return response;
  },
  'GET /api/export/validation-rules': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出校验规则不接受查询参数');
    if (!ctx.env.CLOUD?.exportValidationRules) return fail('导出校验规则需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.exportValidationRules() });
  },
  'GET /api/export/validation-rules/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = exportRuleAuditQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportValidationRuleAudit) return fail('导出规则审计需要云端协调器', 503);
    if (query.format !== null) {
      if (!ctx.env.CLOUD.downloadExportValidationRuleAudit) return fail('导出规则审计需要云端协调器', 503);
      const result = await ctx.env.CLOUD.downloadExportValidationRuleAudit(query);
      return auditAttachment(ctx, result.text, result.contentType, result.filename);
    }
    return ok(await ctx.env.CLOUD.exportValidationRuleAudit(query));
  },
  'POST /api/export/validation-rules': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出校验规则不接受查询参数');
    if (!ctx.env.CLOUD?.updateExportValidationRules) return fail('导出校验规则需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateExportValidationRules(ctx.data);
      return change ? ok(change) : fail('导出校验规则不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message === '校验规则版本冲突') return fail(error.message, 409);
      throw error;
    }
  },
  'POST /api/export/validate': async ctx => {
    if (ctx.url.search || Object.keys(ctx.data).some(key => !['format', 'text', 'expected', 'ruleId'].includes(key)) ||
        typeof ctx.data.format !== 'string' || typeof ctx.data.text !== 'string' ||
        (ctx.data.expected !== undefined && !Array.isArray(ctx.data.expected)) ||
        (ctx.data.ruleId !== undefined && typeof ctx.data.ruleId !== 'string')) {
      throw new PublicError('导出校验参数无效');
    }
    const report = validateExportText(ctx.data.text, ctx.data.format as ExportCompatibilityFormat, ctx.data.expected);
    let response = { ...report } as typeof report & { rule?: ReturnType<typeof evaluateExportValidationRule> };
    let ruleId = 'default', ruleRevision = 1;
    let violations: Array<{ code: 'RULE_DISABLED' | 'RULE_FORMAT_NOT_ALLOWED' | 'RULE_EXPECTED_REQUIRED' | 'RULE_NODE_LIMIT' |
      'RULE_LOSSY_REJECTED' | 'RULE_DUPLICATE_REJECTED'; count: number }> = [];
    if (ctx.data.ruleId !== undefined) {
      if (!ctx.env.CLOUD?.exportValidationRules) return fail('导出校验规则需要云端协调器', 503);
      const rules = await ctx.env.CLOUD.exportValidationRules();
      if (rules.degraded) return fail('导出校验规则存储损坏', 503);
      const rule = findExportValidationRule(rules.state, ctx.data.ruleId);
      if (!rule) return fail('导出校验规则不存在', 404);
      const evaluation = evaluateExportValidationRule(rule, ctx.data.format as ExportCompatibilityFormat, report);
      response = { ...report, valid: evaluation.valid, rule: evaluation };
      ruleId = rule.id;
      ruleRevision = rule.revision;
      violations = evaluation.violations;
    }
    if (ctx.env.CLOUD?.recordExportValidationStatistic) {
      const recorded = await ctx.env.CLOUD.recordExportValidationStatistic({ ruleId, ruleRevision,
        format: ctx.data.format as ExportCompatibilityFormat, valid: response.valid, violations });
      if (!recorded) return fail('导出校验统计存储不可用', 503);
    }
    return ok({ ...response });
  },
  'GET /api/export/validation/statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportValidationStatisticsQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportValidationStatistics) return fail('导出校验统计需要云端协调器', 503);
    const result = await ctx.env.CLOUD.exportValidationStatistics(query);
    if (!ctx.url.searchParams.has('format')) return ok(JSON.parse(result.text));
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Statistics-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Statistics-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'GET /api/export/plans/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportExecutionHistoryQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportExecutionHistory) return fail('导出执行记录需要云端协调器', 503);
    if (!ctx.url.searchParams.has('format')) return ok(await ctx.env.CLOUD.exportExecutionHistory(query));
    if (!ctx.env.CLOUD.downloadExportExecutionHistory) return fail('导出执行记录需要云端协调器', 503);
    const result = await ctx.env.CLOUD.downloadExportExecutionHistory(query);
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-History-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-History-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'POST /api/export/plans/history/prune': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史清理不接受查询参数');
    const command = parseExportHistoryPruneCommand(ctx.data);
    if (!ctx.env.CLOUD?.manageExportExecutionHistory) return fail('导出历史清理需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportExecutionHistory(command));
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('预览已变更'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史保留档案查询不接受查询参数');
    if (!ctx.env.CLOUD?.exportRetentionProfiles) return fail('导出历史保留档案需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.exportRetentionProfiles());
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-profiles/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportRetentionProfileHistoryQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRetentionProfileHistory) return fail('导出历史保留档案版本历史需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.exportRetentionProfileHistory(query));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-profiles/rollback': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史保留档案回滚不接受查询参数');
    const command = parseExportRetentionProfileRollbackCommand(ctx.data);
    if (!ctx.env.CLOUD?.rollbackExportRetentionProfileVersion) return fail('导出历史保留档案回滚需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.rollbackExportRetentionProfileVersion(command));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('名称已存在')) return fail(error.message, 409);
      if (error.message.includes('存储损坏') || error.message.includes('容量超限') || error.message.includes('已达上限')) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-profiles/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史保留档案导出不接受查询参数');
    if (!ctx.env.CLOUD?.downloadExportRetentionProfileBundle) return fail('导出历史保留档案导出需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.downloadExportRetentionProfileBundle();
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Retention-Profile-Bundle-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Retention-Profile-Bundle-Bytes', String(textEncoder.encode(result.text).byteLength));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-profiles/integrity': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).length !== 1 || typeof ctx.data.bundle !== 'string') {
      throw new PublicError('导出历史保留档案完整性校验参数无效');
    }
    if (!ctx.env.CLOUD?.inspectExportRetentionProfileBundle) return fail('导出历史保留档案完整性校验需要云端协调器', 503);
    const report = await ctx.env.CLOUD.inspectExportRetentionProfileBundle(ctx.data.bundle);
    const response = ok({ report });
    if (report.sha256 !== null) response.headers.set('X-Subhub-Retention-Profile-Bundle-SHA256', report.sha256);
    if (report.bytes !== null) response.headers.set('X-Subhub-Retention-Profile-Bundle-Bytes', String(report.bytes));
    return response;
  },
  'POST /api/export/plans/history/retention-profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史保留档案更新不接受查询参数');
    const command = parseExportRetentionProfileCommand(ctx.data);
    if (!ctx.env.CLOUD?.manageExportRetentionProfiles) return fail('导出历史保留档案需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportRetentionProfiles(command));
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('名称已存在'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-profiles/import': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史保留档案导入不接受查询参数');
    if (!ctx.env.CLOUD?.manageExportRetentionProfileImport) return fail('导出历史保留档案导入需要云端协调器', 503);
    try {
      return ok({ ...await ctx.env.CLOUD.manageExportRetentionProfileImport(ctx.data) });
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('预览已变更'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-alerts/batch': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史评估告警批量处置不接受查询参数');
    if (!ctx.env.CLOUD?.manageExportRetentionAlertAction) return fail('导出历史评估告警批量处置需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportRetentionAlertAction(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('预览已变更')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('状态损坏') || error.message.includes('记录损坏') || error.message.includes('渠道状态')) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-alerts/rollback-preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || ctx.data.action !== 'rollback-preview') throw new PublicError('导出历史评估告警回滚预览参数无效');
    if (!ctx.env.CLOUD?.manageExportRetentionAlertAction) return fail('导出历史评估告警回滚预览需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportRetentionAlertAction(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('状态损坏') || error.message.includes('记录损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-alert-strategies': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史评估告警策略查询不接受查询参数');
    if (!ctx.env.CLOUD?.exportRetentionAlertStrategies) return fail('导出历史评估告警策略需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.exportRetentionAlertStrategies());
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-alert-strategies': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('导出历史评估告警策略更新不接受查询参数');
    if (!ctx.env.CLOUD?.manageExportRetentionAlertStrategies) return fail('导出历史评估告警策略需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportRetentionAlertStrategies(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('名称重复')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('存储损坏') || error.message.includes('容量超限') || error.message.includes('数量超限')) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-alert-strategies/preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || !ctx.data || typeof ctx.data !== 'object' || Array.isArray(ctx.data) ||
        Object.keys(ctx.data).sort().join(',') !== 'action,confirmed,expectedActionRevision,expectedStateRevision,strategyId' ||
        ctx.data.action !== 'preview' || ctx.data.confirmed !== true || typeof ctx.data.strategyId !== 'string' ||
        !Number.isSafeInteger(ctx.data.expectedStateRevision) || ctx.data.expectedStateRevision < 0 ||
        !Number.isSafeInteger(ctx.data.expectedActionRevision) || ctx.data.expectedActionRevision < 0) {
      throw new PublicError('导出历史评估告警策略预览参数无效');
    }
    if (!ctx.env.CLOUD?.previewExportRetentionAlertStrategy) return fail('导出历史评估告警策略预览需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.previewExportRetentionAlertStrategy(ctx.data.strategyId,
        ctx.data.expectedStateRevision, ctx.data.expectedActionRevision));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('状态损坏') || error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-alert-strategies/apply': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || !ctx.data || typeof ctx.data !== 'object' || Array.isArray(ctx.data) ||
        ctx.data.action !== 'apply' || ctx.data.confirmed !== true) {
      throw new PublicError('导出历史评估告警策略应用参数无效');
    }
    if (!ctx.env.CLOUD?.manageExportRetentionAlertStrategyAction) return fail('导出历史评估告警策略应用需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageExportRetentionAlertStrategyAction(ctx.data) as Record<string, unknown>);
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('预览已变更')) return fail(error.message, 409);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('状态损坏') || error.message.includes('记录损坏') || error.message.includes('渠道状态')) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-alert-audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportRetentionAuditQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRetentionAlertAudit) return fail('导出历史评估告警审计需要云端协调器', 503);
    try {
      return ok({ ...await ctx.env.CLOUD.exportRetentionAlertAudit(query) });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-alert-audit/download': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { format, query } = parseExportRetentionAuditExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.downloadExportRetentionAlertAudit) return fail('导出历史评估告警审计导出需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.downloadExportRetentionAlertAudit(query, format);
      const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
      response.headers.set('X-Subhub-Retention-Alert-Audit-SHA256', result.sha256);
      response.headers.set('X-Subhub-Retention-Alert-Audit-Bytes', String(result.bytes));
      response.headers.set('X-Subhub-Retention-Alert-Audit-Sequence', String(result.sequence));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-integrity/scheduler': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('保留包完整性巡检调度查询不接受查询参数');
    if (!ctx.env.CLOUD?.exportRetentionIntegrityScheduler) return fail('保留包完整性巡检调度需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.exportRetentionIntegrityScheduler());
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-integrity/scheduler': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('保留包完整性巡检调度更新不接受查询参数');
    if (!ctx.env.CLOUD?.configureExportRetentionIntegrityScheduler) return fail('保留包完整性巡检调度需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.configureExportRetentionIntegrityScheduler(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error.message.includes('状态损坏') || error.message.includes('容量超限')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-integrity/run': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).length) throw new PublicError('保留包完整性巡检运行不接受参数');
    if (!ctx.env.CLOUD?.runExportRetentionIntegrityInspection) return fail('保留包完整性巡检需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.runExportRetentionIntegrityInspection() as Record<string, unknown>);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-integrity/recover': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('保留包完整性巡检租约回收不接受查询参数');
    const action = !!ctx.data && typeof ctx.data === 'object' && !Array.isArray(ctx.data) ?
      (ctx.data as { action?: unknown }).action : undefined;
    if (action === 'preview') {
      if (!ctx.env.CLOUD?.previewExportRetentionIntegrityLeaseRecovery) return fail('保留包完整性巡检租约回收需要云端协调器', 503);
      try {
        return ok(await ctx.env.CLOUD.previewExportRetentionIntegrityLeaseRecovery(ctx.data) as unknown as Record<string, unknown>);
      } catch (error) {
        if (!(error instanceof PublicError)) throw error;
        if (error.message.includes('版本冲突') || error.message.includes('没有可回收')) {
          return fail(error.message, 409);
        }
        if (error.message.includes('状态损坏') || error.message.includes('版本已达上限')) return fail(error.message, 503);
        throw error;
      }
    }
    if (action === 'apply') {
      if (!ctx.env.CLOUD?.applyExportRetentionIntegrityLeaseRecovery) return fail('保留包完整性巡检租约回收需要云端协调器', 503);
      try {
        return ok(await ctx.env.CLOUD.applyExportRetentionIntegrityLeaseRecovery(ctx.data) as unknown as Record<string, unknown>);
      } catch (error) {
        if (!(error instanceof PublicError)) throw error;
        if (error.message.includes('版本冲突') || error.message.includes('租约已变更') || error.message.includes('预览已变更') ||
            error.message.includes('没有可回收') || error.message.includes('时间无效')) {
          return fail(error.message, 409);
        }
        if (error.message.includes('状态损坏') || error.message.includes('版本已达上限')) return fail(error.message, 503);
        throw error;
      }
    }
    throw new PublicError('保留包完整性巡检租约回收命令无效');
  },
  'GET /api/export/plans/history/retention-integrity/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportRetentionIntegrityReportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRetentionIntegrityReport) return fail('保留包完整性巡检报告需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.exportRetentionIntegrityReport(query) as unknown as Record<string, unknown>);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-integrity/history/download': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { format, query } = parseExportRetentionIntegrityReportExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.downloadExportRetentionIntegrityReport) return fail('保留包完整性巡检报告导出需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.downloadExportRetentionIntegrityReport(query, format);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Retention-Integrity-SHA256', result.sha256);
      response.headers.set('X-Subhub-Retention-Integrity-Bytes', String(result.bytes));
      response.headers.set('X-Subhub-Retention-Integrity-Sequence', String(result.sequence));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-evaluations': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportRetentionProfileQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRetentionEvaluations) return fail('导出历史评估报告需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.exportRetentionEvaluations(query);
      if (!ctx.url.searchParams.has('format')) return ok(JSON.parse(result.text));
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Retention-Evaluation-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Retention-Evaluation-Bytes', String(textEncoder.encode(result.text).byteLength));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/export/plans/history/retention-evaluations/trends': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseExportRetentionEvaluationTrendQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportRetentionEvaluationTrends) return fail('导出历史评估趋势需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.exportRetentionEvaluationTrends(query);
      if (!ctx.url.searchParams.has('format')) return ok(JSON.parse(result.text));
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Retention-Trend-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Retention-Trend-Bytes', String(textEncoder.encode(result.text).byteLength));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/export/plans/history/retention-evaluations/run': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).length) throw new PublicError('导出历史评估运行不接受参数');
    if (!ctx.env.CLOUD?.evaluateExportRetentionProfiles) return fail('导出历史评估需要云端协调器', 503);
    try {
      return ok({ ...await ctx.env.CLOUD.evaluateExportRetentionProfiles() });
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('损坏') || error.message.includes('超限'))) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'GET /api/export/profiles/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.negotiationAudit) return fail('导出协商审计需要云端协调器', 503);
    return ok(ctx.env.CLOUD.negotiationAudit(ctx.url.searchParams));
  },
  'GET /api/export/profiles/audit/archive': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.negotiationAuditArchive) return fail('导出协商审计归档需要云端协调器', 503);
    return ok(ctx.env.CLOUD.negotiationAuditArchive(ctx.url.searchParams));
  },
  'GET /api/export/profiles/audit/archive/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.exportNegotiationArchive) return fail('导出协商审计归档需要云端协调器', 503);
    const result = ctx.env.CLOUD.exportNegotiationArchive(ctx.url.searchParams);
    const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
    response.headers.set('X-Subhub-Archive-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Archive-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'GET /api/export/compatibility': async ctx => {
    const params = ctx.url.searchParams;
    const format = params.get('format');
    const summaryOnly = params.get('summary') === '1';
    const issuesOnly = params.get('issues') === '1';
    const assignmentOnly = params.get('assignment') === '1';
    const formatOrderText = params.get('formatOrder');
    const allowed = new Set(['format', 'limit', 'summary', 'issues', 'assignment', 'formatOrder']);
    params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('导出兼容性查询参数无效'); });
    const limitText = params.get('limit') ?? '500';
    if ((params.has('summary') && !summaryOnly) || (params.has('issues') && !issuesOnly) || (issuesOnly && summaryOnly) ||
        (params.has('assignment') && !assignmentOnly) || (formatOrderText !== null && !assignmentOnly) ||
        (format !== null && !EXPORT_COMPATIBILITY_FORMATS.includes(format as ExportCompatibilityFormat)) ||
        !/^(?:[1-9]\d?|[1-4]\d\d|500)$/.test(limitText)) throw new PublicError('导出兼容性查询参数无效');
    const limit = Number(limitText);
    const formats = format ? [format as ExportCompatibilityFormat] : EXPORT_COMPATIBILITY_FORMATS;
    const formatOrder = formatOrderText === null ? formats : formatOrderText.split(',');
    if (assignmentOnly && (format !== null && formatOrderText !== null || !formatOrder.length ||
        formatOrder.some(target => !EXPORT_COMPATIBILITY_FORMATS.includes(target as ExportCompatibilityFormat)) ||
        new Set(formatOrder).size !== formatOrder.length)) throw new PublicError('导出兼容性查询参数无效');
    const [settings, inventory] = await Promise.all([getSettings(ctx.env), exportNodes(ctx.env)]);
    const template = ctx.env.CLOUD?.exportTemplate?.(), smartGroups = ctx.env.CLOUD?.smartGroups?.();
    const assignmentPlan = assignmentOnly ? planExportFormatAssignments(
      selectExportNodes(inventory, formatOrder[0] as ExportCompatibilityFormat, settings, template, smartGroups)
        .slice(0, limit).map(node => ({ id: node.id, detail: node.detail })), formatOrder as ExportCompatibilityFormat[]) : undefined;
    const nodesById = new Map<string, ExportCompatibilityPlan['nodes'][number]>();
    const samples: Array<{ format: ExportCompatibilityFormat; ready: Map<string, boolean> }> = [];
    const summary = { lossless: 0, partial: 0, unsupported: 0 };
    const byFormat = formats.map(target => {
      const selected = selectExportNodes(inventory, target, settings, template, smartGroups);
      const plan = buildExportCompatibilityPlan(selected.slice(0, limit), [target]);
      if (formats.length > 1) samples.push({ format: target,
        ready: new Map(plan.nodes.map(node => [node.id, !hasExportIssue(node.diagnostics[0])])) });
      summary.lossless += plan.summary.lossless;
      summary.partial += plan.summary.partial;
      summary.unsupported += plan.summary.unsupported;
      if (!summaryOnly) for (const node of plan.nodes) {
        if (issuesOnly && !hasExportIssue(node.diagnostics[0])) continue;
        const current = nodesById.get(node.id);
        if (current) current.diagnostics.push(...node.diagnostics);
        else nodesById.set(node.id, node);
      }
      return { ...plan.byFormat[0], selectedNodes: selected.length, truncated: selected.length > limit };
    });
    return ok({ version: 1, scope: 'current_export_selection_first_page', formats: [...formats], summary, byFormat,
      formatReadinessComparisons: compareFormatReadiness(samples),
      fallbackRecommendations: recommendExportFallbacks(samples),
      ...(assignmentPlan ? { assignmentPlan } : {}),
      ...(issuesOnly ? { issuesOnly: true } : {}),
      ...(summaryOnly ? { summaryOnly: true } : { nodes: [...nodesById.values()] }),
      limits: { perFormatNodes: limit, truncated: inventory.length > limit } });
  },
  'POST /api/alerts/channels/preview': async ctx => {
    if (Object.keys(ctx.data).length !== 2 || !Object.hasOwn(ctx.data, 'policy') || !Object.hasOwn(ctx.data, 'events')) throw new PublicError('告警渠道预览参数无效');
    return ok({ ...routeAlertChannels(ctx.data.policy, ctx.data.events) });
  },
  'GET /api/distribution/template': async ctx => ctx.env.CLOUD?.exportTemplate
    ? ok({ policy: ctx.env.CLOUD.exportTemplate() }) : fail('导出模板需要云端协调器', 503),
  'POST /api/distribution/template': async ctx => {
    if (!ctx.env.CLOUD?.setExportTemplate) return fail('导出模板需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('导出模板策略无效');
    const policy = validateExportTemplatePolicy(ctx.data.policy);
    ctx.env.CLOUD.setExportTemplate(policy);
    return ok({ policy });
  },
  'GET /api/config/history': async ctx => ctx.env.CLOUD?.configHistory
    ? ok(ctx.env.CLOUD.configHistory()) : fail('配置历史需要云端协调器', 503),
  'GET /api/config/compare': async ctx => {
    if (!ctx.env.CLOUD?.compareConfigSnapshots) return fail('配置快照比较需要云端协调器', 503);
    let invalid = false;
    ctx.url.searchParams.forEach((_value, key) => { if (!['fromRevision', 'toRevision'].includes(key) || ctx.url.searchParams.getAll(key).length !== 1) invalid = true; });
    if (invalid || ctx.url.searchParams.getAll('fromRevision').length !== 1 || ctx.url.searchParams.getAll('toRevision').length !== 1) throw new PublicError('配置快照比较参数无效');
    const parseRevision = (value: string) => /^(?:0|[1-9]\d{0,15})$/.test(value) ? Number(value) : NaN;
    const from = parseRevision(ctx.url.searchParams.get('fromRevision')!), to = parseRevision(ctx.url.searchParams.get('toRevision')!);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) throw new PublicError('配置快照版本无效');
    return ok(ctx.env.CLOUD.compareConfigSnapshots(from, to));
  },
  'POST /api/config/rollback': async ctx => {
    if (!ctx.env.CLOUD?.rollbackConfig) return fail('配置回滚需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 2 || !Object.hasOwn(ctx.data, 'targetRevision') || !Object.hasOwn(ctx.data, 'expectedRevision')) throw new PublicError('配置回滚参数无效');
    return ok(await ctx.env.CLOUD.rollbackConfig(ctx.data.targetRevision, ctx.data.expectedRevision));
  },
  'GET /api/config/rollback/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.configRollbackAudit) return fail('配置回滚审计需要云端协调器', 503);
    const query = configRollbackAuditQuery(ctx.url.searchParams);
    if (query.format) {
      if (!ctx.env.CLOUD.exportConfigRollbackAudit) return fail('配置回滚审计导出需要云端协调器', 503);
      const result = ctx.env.CLOUD.exportConfigRollbackAudit(query);
      const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
      if (result.nextBefore !== null) response.headers.set('X-Next-Before', result.nextBefore);
      return response;
    }
    return ok(ctx.env.CLOUD.configRollbackAudit(query));
  },
  'GET /api/usage': async ctx => {
    const days = ctx.url.searchParams.get('days') || '7';
    let unknown = false;
    ctx.url.searchParams.forEach((_value, key) => { if (key !== 'days') unknown = true; });
    if (!/^(?:[1-9]|[12][0-9]|30)$/.test(days) || unknown || ctx.url.searchParams.getAll('days').length > 1) throw new PublicError('用量查询参数无效');
    return ctx.env.CLOUD?.usageReport ? ok(ctx.env.CLOUD.usageReport(Number(days))) : fail('用量统计需要云端协调器', 503);
  },
  'GET /api/ops/observability': async ctx => {
    const params = ctx.url.searchParams;
    const minutes = params.size ? params.get('windowMinutes') : '60';
    if (params.size > 1 || !minutes || !/^[1-9]\d{0,3}$/.test(minutes) || Number(minutes) > 1440) throw new PublicError('运维观测窗口无效');
    return ctx.env.CLOUD?.operationsObservability ? ok(ctx.env.CLOUD.operationsObservability(Number(minutes) * 60_000)) : fail('运维观测需要云端协调器', 503);
  },
  'GET /api/ops/capacity-alerts': async ctx => {
    const params = ctx.url.searchParams;
    const days = params.get('days') ?? '30';
    if (params.size > 0 && (params.size !== 1 || !params.has('days') || params.getAll('days').length !== 1) ||
        !/^(?:[1-9]|[12]\d|30)$/.test(days)) throw new PublicError('容量告警历史窗口无效');
    if (!ctx.env.CLOUD?.capacityAlerts) return fail('容量告警需要云端协调器', 503);
    const report = ctx.env.CLOUD.capacityAlerts();
    const cutoff = new Date(Date.now() - (Number(days) - 1) * 86_400_000).toISOString().slice(0, 10);
    return ok({ ...report, history: report.history.filter(row => row.day >= cutoff), requestedDays: Number(days) });
  },
  'GET /api/ops/capacity-alerts/idempotency/cleanup': async ctx => {
    const params = ctx.url.searchParams;
    let query: ReturnType<typeof cleanupEffectQuery>;
    if (params.has('shares') || params.has('shareId') || params.has('shareStats') || params.has('shareTrend')) {
      if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
      if (params.has('shares')) {
        if (!ctx.env.CLOUD?.cleanupTemplateShares) return fail('模板分享需要云端协调器', 503);
        return ok({ shares: await ctx.env.CLOUD.cleanupTemplateShares(params) });
      }
      if (params.has('shareStats')) {
        if (!ctx.env.CLOUD?.cleanupTemplateShareStats) return fail('模板分享统计需要云端协调器', 503);
        return ok({ stats: await ctx.env.CLOUD.cleanupTemplateShareStats(params) });
      }
      if (params.has('shareTrend')) {
        if (!ctx.env.CLOUD?.cleanupTemplateShareStats) return fail('模板分享趋势需要云端协调器', 503);
        return ok({ trend: await ctx.env.CLOUD.cleanupTemplateShareStats(params) });
      }
      if (!ctx.env.CLOUD?.sharedCleanupTemplate) return fail('模板分享需要云端协调器', 503);
      const shareId = params.get('shareId')!;
      query = await ctx.env.CLOUD.sharedCleanupTemplate(shareId);
      const validRequest = params.size === 1;
      await ctx.env.CLOUD.recordCleanupTemplateShareAccess?.(shareId, !!query && validRequest);
      if (!validRequest) throw new PublicError('模板分享编号查询不接受附加参数');
      if (!query) return fail('模板分享不存在、已撤销或已过期', 404);
    } else query = cleanupEffectQuery(params);
    if (!ctx.env.CLOUD?.capacityCleanupMetrics) return fail('幂等清理指标需要云端协调器', 503);
    const view = await ctx.env.CLOUD.capacityCleanupMetrics();
    if (!query) return ok(view);
    const escalationEffect = cleanupEscalationEffect(view, query.days);
    const escalationComparison = query.compare ? cleanupEscalationComparison(view, escalationEffect) : null;
    if (query.format === 'csv') {
      if (!escalationComparison) throw new PublicError('对比报告导出需要 compare=previous');
      const filename = `capacity-cleanup-comparison-${query.days}d.csv`;
      return textResponse(ctx, cleanupEscalationComparisonCsv(escalationEffect, escalationComparison, query.metrics), 'text/csv', filename, true);
    }
    return ok({ ...view, escalationEffect, ...(escalationComparison && { escalationComparison }) });
  },
  'POST /api/ops/capacity-alerts/idempotency/cleanup': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('清理积压升级策略不接受查询参数');
    if (templateShareActions.includes(ctx.data.action)) {
      if (!ctx.env.CLOUD?.updateCleanupTemplateShare) return fail('模板分享需要云端协调器', 503);
      const result = await ctx.env.CLOUD.updateCleanupTemplateShare(ctx.data);
      if (!result) return fail('模板分享已变更或不存在，请刷新后重试', 409);
      if ('share' in result) return ok({ ...result, downloadPath: `${ctx.url.pathname}?shareId=${result.share.shareId}` });
      return ok(result);
    }
    if (!ctx.env.CLOUD?.updateCleanupEscalation) return fail('清理积压升级策略需要云端协调器', 503);
    const escalationPolicy = await ctx.env.CLOUD.updateCleanupEscalation(ctx.data);
    if (!escalationPolicy) return fail('清理积压升级策略版本冲突，请刷新后重试', 409);
    return ok({ escalationPolicy });
  },
  'POST /api/ops/capacity-alerts': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('容量告警操作不接受查询参数');
    if (!ctx.env.CLOUD?.capacityAlertAction) return fail('容量告警需要云端协调器', 503);
    const action = ctx.data.action;
    const id = ctx.data.id;
    if (!['acknowledge', 'silence', 'resume', 'apply_scale', 'rollback'].includes(action) || typeof id !== 'string') throw new PublicError('容量告警操作无效');
    const expected = ['action', 'id'];
    if (action === 'silence') expected.push('minutes');
    if (action === 'apply_scale' || action === 'rollback') {
      if (ctx.data.confirmed !== true) throw new PublicError('容量处置需要显式确认');
      expected.push('confirmed');
      if (action === 'apply_scale') expected.push('limit');
    }
    const { expectedRevision, idempotencyKey } = ctx.data;
    if (idempotencyKey !== undefined) expected.push('idempotencyKey');
    if (expectedRevision !== undefined) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new PublicError('容量处置版本无效');
      expected.push('expectedRevision');
    }
    if (Object.keys(ctx.data).length !== expected.length || Object.keys(ctx.data).some(key => !expected.includes(key))) {
      throw new PublicError('容量告警操作字段无效');
    }
    const value = action === 'apply_scale' ? ctx.data.limit : ctx.data.minutes;
    const identity = await capacityRetryIdentity(ctx.session.id, ctx.request.headers.get('Idempotency-Key'), idempotencyKey,
      action, id, value, expectedRevision);
    try {
      const { replayed, ...report } = await ctx.env.CLOUD.capacityAlertAction(action, id, value, expectedRevision, identity);
      const response = ok(report);
      if (identity) response.headers.set('Idempotency-Replayed', replayed ? 'true' : 'false');
      return response;
    } catch (error) {
      if (error instanceof CapacityKeyConflict) return fail(error.message, 409, {
        guidance: { code: 'CAPACITY_IDEMPOTENCY_CONFLICT', retryable: false },
      });
      if (error instanceof CapacityRevisionConflict) return fail(error.message, 409, {
        currentRevision: error.currentRevision,
        guidance: { code: 'CAPACITY_REVISION_STALE', retryable: error.retryable },
        retry: { method: 'GET', path: '/api/ops/capacity-alerts', expectedRevisionField: 'expectedRevision',
          instruction: error.retryable ? '刷新并复核处置目标，仍适用时使用最新 revision 重试' : '刷新并重新选择处置目标，请勿重放原请求' },
      });
      throw error;
    }
  },
  'POST /api/ops/observability': async ctx => {
    if (ctx.url.search) throw new PublicError('运维策略不接受查询参数');
    if (!ctx.env.CLOUD?.setOperationsPolicy) return fail('运维策略需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('运维策略参数无效');
    try { return ok({ policy: ctx.env.CLOUD.setOperationsPolicy(ctx.data.policy) }); }
    catch { throw new PublicError('运维阈值策略无效'); }
  },
  'GET /api/distribution/groups': async ctx => ctx.env.CLOUD?.smartGroups
    ? ok({ policy: ctx.env.CLOUD.smartGroups() }) : fail('智能分组需要云端协调器', 503),
  'POST /api/distribution/groups': async ctx => {
    if (!ctx.env.CLOUD?.setSmartGroups) return fail('智能分组需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('智能分组策略无效');
    const policy = validateSmartGroupsPolicy(ctx.data.policy);
    ctx.env.CLOUD.setSmartGroups(policy);
    return ok({ policy });
  },
  'GET /api/version': async () => ok({ version: 1, current: 'v1', legacyAlias: '/api', versionedPrefix: '/api/v1',
    supported: [1], responseHeader: 'X-Subhub-API-Version' }),
  'GET /api/protocols/matrix': async () => ok(protocolCompatibilityMatrix()),
  'GET /api/health/probe-decisions': async ctx => {
    if (ctx.url.search) throw new PublicError('探测决策查询不接受参数');
    if (!ctx.env.CLOUD?.probeDecisions) return fail('探测决策需要云端协调器', 503);
    const decisions = ctx.env.CLOUD.probeDecisions();
    return ok({ strategy: 'source_round_robin', weighting: decisions[0]?.weightEffect?.weighting ?? 'adaptive_starvation',
      withinSource: 'rotating_lanes_oldest_first', decisions });
  },
  'GET /api/health/probe-fairness': async ctx => {
    if (ctx.url.search) throw new PublicError('探测公平性查询不接受参数');
    if (!ctx.env.CLOUD?.probeFairnessAudit) return fail('探测公平性审计需要云端协调器', 503);
    return ok(ctx.env.CLOUD.probeFairnessAudit());
  },
  'GET /api/health/probe-fairness/emergency-recovery/review': async ctx => {
    if (ctx.url.searchParams.has('history')) {
      if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
      if (!ctx.env.CLOUD?.calibrationRollbackHistory) return fail('校准回滚记录需要云端协调器', 503);
      return ok(ctx.env.CLOUD.calibrationRollbackHistory(ctx.url.searchParams));
    }
    if (!ctx.env.CLOUD?.probeRecoveryReview) return fail('紧急恢复复盘需要云端协调器', 503);
    return ok(ctx.env.CLOUD.probeRecoveryReview(ctx.url.searchParams));
  },
  'POST /api/health/probe-fairness/emergency-recovery/review': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('复盘更新不接受查询参数');
    if (ctx.data.action === 'calibrate_sensitivity') {
      if (Object.keys(ctx.data).length !== 1) throw new PublicError('异常检测校准请求无效');
      if (!ctx.env.CLOUD?.calibrateReviewSensitivity) return fail('异常检测校准需要云端协调器', 503);
      return ok(ctx.env.CLOUD.calibrateReviewSensitivity());
    }
    if (!ctx.env.CLOUD?.updateProbeRecoveryReview || !ctx.env.CLOUD.probeRecoveryReview) return fail('紧急恢复复盘需要云端协调器', 503);
    if (!await ctx.env.CLOUD.updateProbeRecoveryReview(ctx.data)) {
      if (ctx.data.action === 'rollback_calibration') return fail('校准已变更或没有可回滚的校准，请刷新复盘后重试', 409);
      return fail(ctx.data.action === 'set_sensitivity' || ctx.data.action === 'set_auto_calibration'
        ? '异常检测配置版本已变更，请刷新后重试' : '复盘已过期或标签版本已变更，请刷新后重试', 409);
    }
    return ok(ctx.env.CLOUD.probeRecoveryReview());
  },
  'POST /api/health/probe-fairness/emergency-recovery': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.authorizeProbeRecovery) return fail('探测权重紧急恢复需要云端协调器', 503);
    const { expectedDecisionAt, expectedCooldownUntil, confirmed } = ctx.data;
    if (ctx.url.search || Object.keys(ctx.data).length !== 3 || confirmed !== true ||
        !Number.isSafeInteger(expectedDecisionAt) || expectedDecisionAt < 0 ||
        !Number.isSafeInteger(expectedCooldownUntil) || expectedCooldownUntil <= expectedDecisionAt) {
      throw new PublicError('紧急恢复需要最新决策时间、冷却截止时间和显式确认');
    }
    const weightRollback = await ctx.env.CLOUD.authorizeProbeRecovery(expectedDecisionAt, expectedCooldownUntil);
    if (!weightRollback) return fail('探测决策已变化或不满足紧急恢复条件，请刷新公平性审计', 409);
    return ok({ weightRollback });
  },
  'GET /api/health/budget': async ctx => {
    if (ctx.url.search) throw new PublicError('测活预算查询参数无效');
    const [settings, row] = await Promise.all([getSettings(ctx.env),
      ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM nodes').first<{n: number}>()]);
    const policy = getFreePolicy(Number(row?.n || 0), settings.check_interval_min, settings.check_concurrency);
    return ok({ scope: 'conservative_application_projection', policy,
      projection: healthBudgetReport(policy.node_count, policy.effective_check_interval_min, settings.check_concurrency) });
  },
  'GET /api/audit/export': async ctx => {
    if (!ctx.env.CLOUD?.exportAdminAudit) return fail('审计导出需要云端协调器', 503);
    const result = await ctx.env.CLOUD.exportAdminAudit(ctx.url);
    const filename = 'subhub-audit.' + result.format;
    return auditAttachment(ctx, result.text, result.contentType, filename);
  },
  'GET /api/audit/export/verify': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计导出证据校验不接受查询参数');
    if (!ctx.env.CLOUD?.verifyAdminAuditEvidence) return fail('审计证据校验需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.verifyAdminAuditEvidence() });
  },
  'GET /api/audit/export/integrity-report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const allowed = new Set(['format']);
    let invalid = false;
    ctx.url.searchParams.forEach((_value, key) => {
      if (!allowed.delete(key) || ctx.url.searchParams.getAll(key).length !== 1) invalid = true;
    });
    const formatText = ctx.url.searchParams.get('format');
    const format = formatText === null ? null : ['json', 'ndjson', 'csv'].includes(formatText)
      ? formatText as AuditExportIntegrityReportFormat : undefined;
    if (invalid || format === undefined) throw new PublicError('审计完整性报表格式无效');
    const cloud = ctx.env.CLOUD;
    if (!cloud?.verifyAdminAuditEvidence || !cloud.verifyAuditChain || !cloud.verifyAuditRetentionHistory) {
      return fail('审计完整性报表需要云端协调器', 503);
    }
    const [rawAuditEvidence, auditChain, retentionLedger] = await Promise.all([
      cloud.verifyAdminAuditEvidence(), cloud.verifyAuditChain(), cloud.verifyAuditRetentionHistory(),
    ]);
    const report = buildAuditExportIntegrityReport(rawAuditEvidence, auditChain, retentionLedger, Date.now());
    if (!format) return ok({ ...report });
    const attachment = await exportAuditExportIntegrityReport(report, format);
    return auditAttachment(ctx, attachment.text, attachment.contentType, attachment.filename);
  },
  'POST /api/audit/export/signature/verify': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计附件签名校验不接受查询参数');
    if (!ctx.env.SESSION_SECRET && !ctx.env.AUDIT_EXPORT_SIGNING_KEYS) {
      return fail('审计附件签名校验需要配置签名密钥', 503);
    }
    try {
      const wrapped = ctx.data && typeof ctx.data === 'object' && !Array.isArray(ctx.data) &&
        Object.keys(ctx.data).sort().join(',') === 'content,signature';
      const signature = wrapped ? ctx.data.signature : ctx.data;
      const content = wrapped ? ctx.data.content : undefined;
      const verification = await verifyAuditExportAttachmentContent(signature, content, ctx.env.SESSION_SECRET ?? '',
        ctx.env.AUDIT_EXPORT_SIGNING_KEYS);
      if (ctx.env.CLOUD?.recordAuditSigningRotationEvent) {
        try {
          await ctx.env.CLOUD.recordAuditSigningRotationEvent({ kind: 'verified', keyId: verification.keyId,
            disposition: verification.keyDisposition, valid: verification.valid, contentIntegrity: verification.contentIntegrity });
        } catch {
          return fail('签名轮换审计暂不可用', 503);
        }
      }
      return ok({ ...verification });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('审计导出签名')) return fail('审计附件签名密钥配置不可用', 503);
      throw error;
    }
  },
  'GET /api/audit/export/signature/rotation-report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.auditSigningRotationReport) return fail('签名轮换报表需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.auditSigningRotationReport(parseSigningRotationReportQuery(ctx.url.searchParams)));
  },
  'GET /api/audit/export/signature/rotation-notices': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('签名轮换预告收件箱查询不接受参数');
    return ctx.env.CLOUD?.auditSigningRotationNotices
      ? ok(await ctx.env.CLOUD.auditSigningRotationNotices()) : fail('签名轮换预告需要云端协调器', 503);
  },
  'POST /api/audit/export/signature/rotation-notices/ack': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('签名轮换预告确认不接受参数');
    if (!ctx.env.CLOUD?.acknowledgeAuditSigningRotationNotice) return fail('签名轮换预告需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Number.isSafeInteger(ctx.data.id) || ctx.data.id < 1) {
      throw new PublicError('签名轮换预告编号无效');
    }
    try {
      return ok(await ctx.env.CLOUD.acknowledgeAuditSigningRotationNotice(Number(ctx.data.id)));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('不可确认')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && error.message.includes('不存在')) return fail(error.message, 404);
      throw error;
    }
  },
  'POST /api/audit/export/verify/batch': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计证据批量校验不接受查询参数');
    if (!ctx.env.CLOUD?.verifyAdminAuditEvidenceBatch) return fail('审计证据批量校验需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.verifyAdminAuditEvidenceBatch(ctx.data) });
  },
  'GET /api/audit/export-templates': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计导出模板列表不接受查询参数');
    return ctx.env.CLOUD?.auditExportTemplates
      ? ok({ ...await ctx.env.CLOUD.auditExportTemplates() }) : fail('审计导出模板需要云端协调器', 503);
  },
  'GET /api/audit/export-templates/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.auditExportTemplateAudit) return fail('审计导出模板审计需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.auditExportTemplateAudit(parseAuditExportTemplateAuditQuery(ctx.url.searchParams).query));
  },
  'GET /api/audit/export-templates/audit/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { format, query } = parseAuditExportTemplateAuditQuery(ctx.url.searchParams, true);
    if (!ctx.env.CLOUD?.exportAuditExportTemplateAudit) return fail('审计导出模板审计导出需要云端协调器', 503);
    const result = await ctx.env.CLOUD.exportAuditExportTemplateAudit(query, format!);
    const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
    response.headers.set('X-Subhub-Audit-Template-Audit-SHA256', result.sha256);
    response.headers.set('X-Subhub-Audit-Template-Audit-Bytes', String(result.bytes));
    response.headers.set('X-Subhub-Audit-Template-Audit-Sequence', String(result.sequence));
    return response;
  },
  'GET /api/audit/export-templates/diff': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const params = ctx.url.searchParams;
    const allowed = new Set(['id', 'fromRevision', 'toRevision']);
    let invalid = false;
    params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
    const idValue = params.get('id');
    const parseRevision = (value: string | null) => value !== null && /^[1-9]\d{0,15}$/.test(value) &&
      Number.isSafeInteger(Number(value)) ? Number(value) : null;
    const fromRevision = parseRevision(params.get('fromRevision'));
    const toRevision = parseRevision(params.get('toRevision'));
    if (invalid || params.size !== 3 || !idValue || fromRevision === null || toRevision === null) {
      throw new PublicError('审计导出模板差异参数无效');
    }
    if (!ctx.env.CLOUD?.auditExportTemplateDiff) return fail('审计导出模板差异需要云端协调器', 503);
    try {
      return ok({ ...await ctx.env.CLOUD.auditExportTemplateDiff(idValue, fromRevision, toRevision) });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/export-templates/rollback-preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const params = ctx.url.searchParams;
    const allowed = new Set(['id', 'targetRevision', 'fields']);
    let invalid = false;
    params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
    const targetText = params.get('targetRevision');
    const targetRevision = targetText !== null && /^[1-9]\d{0,15}$/.test(targetText) && Number.isSafeInteger(Number(targetText))
      ? Number(targetText) : null;
    const fieldsText = params.get('fields');
    const fields = fieldsText === null ? undefined : fieldsText.split(',');
    if (invalid || !params.has('id') || !params.get('id') || targetRevision === null) {
      throw new PublicError('审计导出模板回滚预览参数无效');
    }
    if (!ctx.env.CLOUD?.auditExportTemplateRollback) return fail('审计导出模板回滚预览需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.auditExportTemplateRollback({ action: 'preview', id: params.get('id'),
        targetRevision, ...(fields === undefined ? {} : { fields }) }));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && error.message.includes('不存在')) return fail(error.message, 404);
      throw error;
    }
  },
  'POST /api/audit/export-templates/rollback': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计导出模板回滚不接受查询参数');
    if (!ctx.env.CLOUD?.auditExportTemplateRollback) return fail('审计导出模板回滚需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.auditExportTemplateRollback(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('预览已变更')) return fail(error.message, 409);
      if (error.message.includes('扩大访问权限')) return fail(error.message, 403);
      if (error.message.includes('存储损坏')) return fail(error.message, 503);
      if (error.message.includes('不存在')) return fail(error.message, 404);
      throw error;
    }
  },
  'POST /api/audit/export-templates': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计导出模板更新不接受查询参数');
    if (!ctx.env.CLOUD?.updateAuditExportTemplates) return fail('审计导出模板需要云端协调器', 503);
    if (ctx.data.action === 'restore') throw new PublicError('审计导出模板回滚必须先预览并确认');
    try {
      const change = await ctx.env.CLOUD.updateAuditExportTemplates(ctx.data);
      return change ? ok(change) : fail('审计导出模板不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('编号冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/export-templates/execute': async ctx => {
    if (!ctx.session) return fail('请先登录', 401);
    if (!ctx.env.CLOUD?.executeAuditExportTemplate) return fail('审计导出模板需要云端协调器', 503);
    let result: Awaited<ReturnType<NonNullable<typeof ctx.env.CLOUD.executeAuditExportTemplate>>>;
    try {
      result = await ctx.env.CLOUD.executeAuditExportTemplate(ctx.url, ctx.session.role);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('模板不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('模板历史版本不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && error.message.includes('权限不足')) return fail(error.message, 403);
      throw error;
    }
    const id = ctx.url.searchParams.get('id') ?? 'template';
    const response = await auditAttachment(ctx, result.text, result.contentType, `subhub-audit-${id}.${result.format}`);
    response.headers.set('X-Subhub-Audit-Template-Id', result.templateId);
    response.headers.set('X-Subhub-Audit-Template-Revision', String(result.templateRevision));
    return response;
  },
  'GET /api/audit/trends/profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendProfileListQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfiles) return fail('审计趋势档案需要云端协调器', 503);
    const read = await ctx.env.CLOUD.auditTrendProfiles();
    const filtered = filterAuditTrendProfiles(read.state.profiles, query);
    return ok({ ...read, state: { ...read.state, profiles: filtered.profiles },
      total: filtered.total, offset: filtered.offset, limit: filtered.limit, nextOffset: filtered.nextOffset });
  },
  'GET /api/audit/trends/profiles/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendProfileBundleExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfiles) return fail('审计趋势档案需要云端协调器', 503);
    const stored = await ctx.env.CLOUD.auditTrendProfiles();
    if (stored.degraded) return fail('审计趋势档案存储损坏，拒绝导出', 503);
    const stateTime = stored.state.profiles.reduce((time, profile) => Math.max(time, profile.updatedAt), Date.now());
    let result: ReturnType<typeof auditTrendProfileBundleExport>;
    try {
      result = auditTrendProfileBundleExport(stored.state, query.format, stateTime,
        { profileIds: query.profileIds, q: query.q });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('编号不存在')) return fail(error.message, 404);
      throw error;
    }
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Audit-Profile-Bundle-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Audit-Profile-Bundle-Bytes', String(textEncoder.encode(result.text).byteLength));
    response.headers.set('X-Subhub-Audit-Profile-Bundle-Selected', String(result.selectedCount));
    return response;
  },
  'POST /api/audit/trends/profiles/import/preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计趋势档案导入预览不接受查询参数');
    if (!ctx.env.CLOUD?.auditTrendProfiles) return fail('审计趋势档案需要云端协调器', 503);
    const stored = await ctx.env.CLOUD.auditTrendProfiles();
    if (stored.degraded) return fail('审计趋势档案存储损坏', 503);
    const { bundle, ...options } = ctx.data;
    const stateTime = stored.state.profiles.reduce((time, profile) => Math.max(time, profile.updatedAt), Date.now());
    return ok({ ...previewAuditTrendProfileBundleImport(stored.state, bundle,
      options as AuditTrendProfileBundleImportOptions, stateTime) });
  },
  'GET /api/audit/trends/profiles/statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendProfileStatisticsQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfileStatistics) return fail('审计趋势档案统计需要云端协调器', 503);
    const statistics = await ctx.env.CLOUD.auditTrendProfileStatistics();
    const anomaly = query.anomalyDirection === null ? null : { direction: query.anomalyDirection,
      outcome: query.anomalyOutcome, thresholdPercentagePoints: query.anomalyThresholdPercentagePoints,
      minEntries: query.anomalyMinEntries };
    const limited = limitAuditTrendProfileStatisticsDays(statistics,
      query.days, query.trendFilter, query.trendMetric, query.trendMethod, anomaly, Date.parse(statistics.generatedAt));
    const selection = selectAuditTrendProfileStatistics(limited.statistics, query, Date.parse(statistics.generatedAt));
    const result = { ...limited, ...selection, filters: { days: query.days, profileIds: query.profileIds,
      minMatchingEntries: query.minMatchingEntries, maxMatchingEntries: query.maxMatchingEntries,
      minSuccessEntries: query.minSuccessEntries, minRejectedEntries: query.minRejectedEntries,
      minFailedEntries: query.minFailedEntries, minFailureRatePercentage: query.minFailureRatePercentage,
      minReliabilityScore: query.minReliabilityScore ?? null,
      minCompleteDays: query.minCompleteDays,
      dailyRateOutcome: query.dailyRate?.outcome ?? null,
      dailyRateMinPercentage: query.dailyRate?.minimumPercentage ?? null,
      dailyRateMinDays: query.dailyRate?.minimumDays ?? null,
      statusClass: query.statusClass,
      minStatusEntries: query.minStatusEntries, partial: query.partial,
      trendDirection: query.trendFilter?.direction ?? null,
      thresholdPercentagePoints: query.trendFilter?.thresholdPercentagePoints ?? null,
      trendMetric: query.trendMetric, trendMethod: query.trendMethod, sortBy: query.sortBy, order: query.order,
      anomalyDirection: query.anomalyDirection, anomalyOutcome: query.anomalyOutcome,
      anomalyThresholdPercentagePoints: query.anomalyThresholdPercentagePoints, anomalyMinEntries: query.anomalyMinEntries,
      minAnomalies: query.minAnomalies,
      offset: query.offset, limit: query.limit, view: query.view } };
    if (query.format === null) return ok(result);
    const download = auditTrendProfileStatisticsDownload(result, query.format, query.view ?? 'full');
    const response = textResponse(ctx, download.text, download.contentType, download.filename, true);
    response.headers.set('X-Subhub-Audit-Trend-Profile-Statistics-SHA256', await sha256(download.text));
    response.headers.set('X-Subhub-Audit-Trend-Profile-Statistics-Bytes', String(textEncoder.encode(download.text).byteLength));
    return response;
  },
  'GET /api/audit/trends/profiles/batch-statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendProfileBatchStatisticsQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfileBatchStatistics) return fail('审计趋势档案批量统计需要云端协调器', 503);
    const result = await ctx.env.CLOUD.auditTrendProfileBatchStatistics(query.profileIds, query.days);
    if (query.format === null) return ok(result);
    const download = auditTrendProfileBatchStatisticsDownload(result, query.format, query.view ?? 'full');
    const response = textResponse(ctx, download.text, download.contentType, download.filename, true);
    response.headers.set('X-Subhub-Audit-Trend-Profile-Batch-SHA256', await sha256(download.text));
    response.headers.set('X-Subhub-Audit-Trend-Profile-Batch-Bytes', String(textEncoder.encode(download.text).byteLength));
    return response;
  },
  'GET /api/audit/trends/profiles/comparisons': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendComparisonListQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfileComparisons) return fail('审计趋势比较管理需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.auditTrendProfileComparisons(query));
  },
  'POST /api/audit/trends/profiles/comparisons': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计趋势比较管理不接受查询参数');
    if (!ctx.env.CLOUD?.manageAuditTrendComparisons) return fail('审计趋势比较管理需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.manageAuditTrendComparisons(ctx.data));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('编号不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/trends/profiles/compare': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditTrendProfileComparisonQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditTrendProfileComparison) return fail('审计趋势档案比较需要云端协调器', 503);
    let report: AuditTrendProfileComparisonReport;
    try {
      report = await ctx.env.CLOUD.auditTrendProfileComparison(query);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('编号不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
    const download = auditTrendProfileComparisonDownload(report, query.format, query.view);
    const response = textResponse(ctx, download.text, download.contentType, download.filename, true);
    response.headers.set('X-Subhub-Audit-Trend-Profile-Comparison-SHA256', await sha256(download.text));
    response.headers.set('X-Subhub-Audit-Trend-Profile-Comparison-Bytes', String(textEncoder.encode(download.text).byteLength));
    return response;
  },
  'POST /api/audit/trends/profiles': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计趋势档案不接受查询参数');
    if (!ctx.env.CLOUD?.updateAuditTrendProfiles) return fail('审计趋势档案需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateAuditTrendProfiles(ctx.data);
      return change ? ok(change) : fail('审计趋势档案不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('编号已存在') ||
          error.message.includes('编号与现有档案冲突'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('编号不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/trends': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const formatValues = ctx.url.searchParams.getAll('format');
    if (formatValues.length > 1 || formatValues[0] !== undefined && !['json', 'ndjson', 'csv'].includes(formatValues[0])) {
      throw new PublicError('审计趋势查询参数无效');
    }
    const trendParams = new URLSearchParams(ctx.url.searchParams);
    trendParams.delete('format');
    const profileIds = trendParams.getAll('profileId');
    if (profileIds.length > 1) throw new PublicError('审计趋势档案参数无效');
    let queryParams = trendParams;
    if (profileIds.length) {
      const profileId = profileIds[0];
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(profileId)) throw new PublicError('审计趋势档案编号无效');
      trendParams.delete('profileId');
      let hasManualFilter = false;
      trendParams.forEach(() => { hasManualFilter = true; });
      if (hasManualFilter) throw new PublicError('审计趋势档案不能与手动筛选并用');
      if (!ctx.env.CLOUD?.auditTrendProfiles) return fail('审计趋势档案需要云端协调器', 503);
      const stored = await ctx.env.CLOUD.auditTrendProfiles();
      if (stored.degraded) return fail('审计趋势档案存储损坏', 503);
      const profile = stored.state.profiles.find(item => item.id === profileId);
      if (!profile) return fail('审计趋势档案不存在', 404);
      queryParams = auditTrendProfileQueryParams(profile);
    }
    const query = parseAuditTrendQuery(queryParams);
    if (!ctx.env.CLOUD?.auditTrends) return fail('审计趋势需要云端协调器', 503);
    if (!formatValues.length) return ok({ ...await ctx.env.CLOUD.auditTrends(query) });
    if (!ctx.env.CLOUD.downloadAuditTrends) return fail('审计趋势需要云端协调器', 503);
    const result = await ctx.env.CLOUD.downloadAuditTrends(query, formatValues[0] as 'json' | 'ndjson' | 'csv');
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Audit-Trend-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Audit-Trend-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'GET /api/subs/sync/staged': async ctx => {
    if (!ctx.env.CLOUD?.stagedSyncStatus) return fail('分片同步需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.stagedSyncStatus()); }
    catch (error) {
      if (error instanceof StagedSyncStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/sync/staged/history': async ctx => {
    if (!ctx.env.CLOUD?.stagedSyncHistory) return fail('分片同步历史需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.stagedSyncHistory(parseStagedSyncHistoryQuery(ctx.url.searchParams))); }
    catch (error) {
      if (error instanceof StagedSyncHistoryCursorError) return fail(error.message, 409);
      if (error instanceof StagedSyncStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/sync/staged/history/export': async ctx => {
    if (!ctx.env.CLOUD?.stagedSyncHistoryExport) return fail('分片同步历史导出需要云端协调器', 503);
    const parsed = parseStagedSyncHistoryExportQuery(ctx.url.searchParams);
    try {
      const result = await ctx.env.CLOUD.stagedSyncHistoryExport(parsed);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Staged-Sync-History-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Staged-Sync-History-Bytes', String(textEncoder.encode(result.text).byteLength));
      response.headers.set('X-Subhub-Staged-Sync-History-Partial', String(result.partial));
      response.headers.set('X-Subhub-Staged-Sync-History-Total', String(result.total));
      return response;
    } catch (error) {
      if (error instanceof StagedSyncHistoryCursorError) return fail(error.message, 409);
      if (error instanceof StagedSyncStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/sync/history': async ctx => {
    if (!ctx.env.CLOUD?.sourceSyncHistory) return fail('订阅同步历史需要云端协调器', 503);
    try { return ok(ctx.env.CLOUD.sourceSyncHistory(parseSourceSyncHistoryQuery(ctx.url.searchParams))); }
    catch (error) {
      if (error instanceof SourceSyncHistoryCursorError) return fail(error.message, 409);
      if (error instanceof SourceSyncHistoryStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/subs/sync/history/export': async ctx => {
    if (!ctx.env.CLOUD?.sourceSyncHistoryExport) return fail('订阅同步历史导出需要云端协调器', 503);
    try {
      const result = ctx.env.CLOUD.sourceSyncHistoryExport(parseSourceSyncHistoryExportQuery(ctx.url.searchParams));
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Source-Sync-History-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Source-Sync-History-Bytes', String(textEncoder.encode(result.text).byteLength));
      response.headers.set('X-Subhub-Source-Sync-History-Partial', String(result.partial));
      response.headers.set('X-Subhub-Source-Sync-History-Total', String(result.total));
      return response;
    } catch (error) {
      if (error instanceof SourceSyncHistoryCursorError) return fail(error.message, 409);
      if (error instanceof SourceSyncHistoryStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/subs/sync/staged': async ctx => {
    if (!ctx.env.CLOUD?.enqueueStagedSync) return fail('分片同步需要云端协调器', 503);
    if (Object.keys(ctx.data).some(key => !['id', 'value', 'subscription_userinfo'].includes(key)) ||
        typeof ctx.data.id !== 'string' || !/^[\w-]{1,128}$/.test(ctx.data.id) || typeof ctx.data.value !== 'string' ||
        !ctx.data.value.trim() || ctx.data.subscription_userinfo !== undefined &&
        (typeof ctx.data.subscription_userinfo !== 'string' || ctx.data.subscription_userinfo.length > 4096)) throw new PublicError('分片同步参数无效');
    const retry = ctx.env.CLOUD.admitSourceMutation?.() || 0;
    if (retry) return fail('导入请求过于频繁，请稍后重试', 429, { retry_after: retry });
    const sub = await ctx.env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(ctx.data.id).first<Record<string, any>>();
    if (!sub) return fail('订阅源不存在', 404);
    try { return ok(await ctx.env.CLOUD.enqueueStagedSync(sub, ctx.data.value, ctx.data.subscription_userinfo || null)); }
    catch (error) {
      if (error instanceof StagedSyncStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/subs/sync/staged/cancel': async ctx => {
    if (Object.keys(ctx.data).length) throw new PublicError('取消正文需为空对象');
    if (!ctx.env.CLOUD?.cancelStagedSync) return fail('分片同步需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.cancelStagedSync()); }
    catch (error) {
      if (error instanceof StagedSyncStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/subs/sync/circuit/repair': async ctx => {
    if (ctx.url.search) throw new PublicError('同步熔断修复不接受查询参数');
    const action = ctx.data.action, sourceId = ctx.data.sourceId;
    if (typeof sourceId !== 'string' || !/^[\w-]{1,128}$/.test(sourceId)) throw new PublicError('订阅来源编号无效');
    if (!ctx.env.CLOUD?.resumableSyncCircuitRepairPreview || !ctx.env.CLOUD.repairResumableSyncCircuit) {
      return fail('同步熔断修复需要云端协调器', 503);
    }
    const source = await ctx.env.DB.prepare('SELECT id FROM subscriptions WHERE id=?').bind(sourceId).first<{ id: string }>();
    if (!source) return fail('订阅来源不存在', 404);
    try {
      if (action === 'preview' && Object.keys(ctx.data).length === 2) {
        return ok({ ...await ctx.env.CLOUD.resumableSyncCircuitRepairPreview(sourceId) });
      }
      if (action === 'apply' && Object.keys(ctx.data).length === 4 && ctx.data.confirmed === true &&
          typeof ctx.data.expectedStateSha256 === 'string' && /^[a-f0-9]{64}$/.test(ctx.data.expectedStateSha256)) {
        return ok(await ctx.env.CLOUD.repairResumableSyncCircuit(sourceId, ctx.data.expectedStateSha256));
      }
      throw new PublicError('同步熔断修复必须先预览再明确确认');
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && (error.message.includes('预览已过期') || error.message.includes('已恢复或变化'))) {
        return fail(error.message, 409);
      }
      throw error;
    }
  },
  'GET /api/distribution/order': async ctx => {
    if (!ctx.env.CLOUD?.distributionOrder) return fail('分发排序需要云端协调器', 503);
    return ok({ policy: ctx.env.CLOUD.distributionOrder() });
  },
  'POST /api/distribution/order': async ctx => {
    if (!ctx.env.CLOUD?.setDistributionOrder) return fail('分发排序需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1) throw new PublicError('分发排序配置无效');
    const policy = validateDistributionOrderPolicy(ctx.data.policy);
    const ids = new Set((await ctx.env.DB.prepare('SELECT id FROM nodes').all<{id: string}>()).results.map(row => row.id));
    if (Object.keys(policy.nodeAffinities).some(id => !ids.has(id))) throw new PublicError('分发排序节点不存在');
    ctx.env.CLOUD.setDistributionOrder(policy);
    return ok({ policy });
  },
  'GET /api/retention': async ctx => ok({ policy: ctx.env.CLOUD?.retentionPolicy?.() || { mode: 'standard' },
    limits: retentionLimits(ctx.env.CLOUD?.retentionPolicy?.()) }),
  'POST /api/retention': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('数据保留操作不接受查询参数');
    if (ctx.data.action === 'plan' && Object.keys(ctx.data).length === 1) {
      if (!ctx.env.CLOUD?.previewRetentionCleanup) return fail('数据保留计划需要云端协调器', 503);
      return ok({ dryRun: true, ...(await ctx.env.CLOUD.previewRetentionCleanup()) });
    }
    if (ctx.data.action === 'apply' && Object.keys(ctx.data).length === 3 && ctx.data.confirmed === true &&
        typeof ctx.data.digest === 'string' && /^[a-f0-9]{64}$/.test(ctx.data.digest)) {
      if (!ctx.env.CLOUD?.applyRetentionCleanup) return fail('数据保留执行需要云端协调器', 503);
      return ok({ applied: true, ...(await ctx.env.CLOUD.applyRetentionCleanup(ctx.data.digest)) });
    }
    if (ctx.data.action === 'rollback' && Object.keys(ctx.data).length === 3 && ctx.data.confirmed === true &&
        typeof ctx.data.digest === 'string' && /^[a-f0-9]{64}$/.test(ctx.data.digest)) {
      if (!ctx.env.CLOUD?.rollbackRetentionCleanup) return fail('数据保留回滚需要云端协调器', 503);
      return ok({ rollbackComplete: true, ...(await ctx.env.CLOUD.rollbackRetentionCleanup(ctx.data.digest)) });
    }
    if (Object.keys(ctx.data).length !== 1 || ctx.data.action !== undefined) throw new PublicError('数据保留操作无效');
    if (!ctx.env.CLOUD?.setRetentionPolicy) return fail('数据保留策略需要云端协调器', 503);
    const policy = normalizeRetentionPolicy(ctx.data.policy);
    await ctx.env.CLOUD.setRetentionPolicy(policy);
    return ok({ policy, limits: retentionLimits(policy) });
  },
  'GET /api/health/scores': async ctx => {
    const selection = new URL(ctx.url);
    const values = selection.searchParams.getAll('minDrops');
    const minDrops = values.length ? Number(values[0]) : null;
    if (minDrops !== null) {
      if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]) || minDrops > SCORE_SNAPSHOT_LIMITS.maxPerNode) {
        throw new PublicError('连续降分次数无效');
      }
      if (!ctx.env.CLOUD?.scoreSnapshots) return fail('连续降分筛选需要评分快照服务', 503);
      selection.searchParams.delete('minDrops');
    }
    const trends = await healthTrends(ctx.env, selection);
    const history = ctx.env.CLOUD?.scoreSnapshots?.(trends.nodes.map(node => node.id)) ?? null;
    const scores = explainHealthScores(trends, history);
    if (minDrops === null) return ok({ ...scores, history, nextCursor: trends.nextCursor });
    const nodes = scores.nodes.filter(node => (node.snapshotHistory?.consecutiveDrops ?? 0) >= minDrops);
    const matches = new Set(nodes.map(node => node.id));
    return ok({ ...scores, nodes, history: history && { ...history, nodes: history.nodes.filter(node => matches.has(node.id)) },
      filter: { minDrops, selectedNodes: scores.nodes.length, matchingNodes: nodes.length }, nextCursor: trends.nextCursor });
  },
  'GET /api/health/scores/snapshot-delta-alerts': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('评分快照差异告警查询不接受参数');
    if (!ctx.env.CLOUD?.scoreSnapshotDeltaAlertRules) return fail('评分快照差异告警需要云端协调器', 503);
    const status = await ctx.env.CLOUD.scoreSnapshotDeltaAlertRules();
    return ok({ ...status, degraded: status.configuration.degraded || status.alertStateDegraded });
  },
  'POST /api/health/scores/snapshot-delta-alerts': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('评分快照差异告警更新不接受查询参数');
    if (!ctx.env.CLOUD?.configureScoreSnapshotDeltaAlertRules) return fail('评分快照差异告警需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.configureScoreSnapshotDeltaAlertRules(ctx.data)); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/health/scores/snapshot-delta-alerts/evaluate': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).length) throw new PublicError('评分快照差异告警评估参数无效');
    if (!ctx.env.CLOUD?.evaluateScoreSnapshotDeltaAlerts) return fail('评分快照差异告警需要云端协调器', 503);
    try {
      const report = await ctx.env.CLOUD.evaluateScoreSnapshotDeltaAlerts();
      const severityByKind = new Map<string, 'notice' | 'alert'>([['recovered', 'notice'], ['opened', 'alert'], ['reminder', 'alert']]);
      const events = [...new Map(report.notifications.map(item => [String(item.code) + ':' + String(item.kind),
        { code: item.code as AlertChannelCode, severity: severityByKind.get(String(item.kind)) ?? 'alert' as const }])).values()];
      return ok({ ...report, subscriptionRouting: ctx.env.CLOUD.matchAlertSubscriptions?.(events) ?? null });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/scores/snapshot-comparison': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.exportScoreSnapshotComparison) return fail('评分快照比较导出需要云端协调器', 503);
    const { format, ...query } = parseScoreSnapshotComparisonExportQuery(ctx.url.searchParams);
    const result = await ctx.env.CLOUD.exportScoreSnapshotComparison({ format, ...query });
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Score-Snapshot-Comparison-SHA256', result.sha256);
    response.headers.set('X-Subhub-Score-Snapshot-Comparison-Bytes', String(result.bytes));
    return response;
  },
  'POST /api/health/scores/snapshot': async ctx => {
    if (!ctx.env.CLOUD?.captureScoreSnapshots) return fail('评分快照需要云端协调器', 503);
    if (Object.keys(ctx.data).length) throw new PublicError('快照正文需为空对象');
    const trends = await healthTrends(ctx.env, ctx.url);
    return ok(ctx.env.CLOUD.captureScoreSnapshots(trends));
  },
  'POST /api/health/scores/snapshot-retention': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('评分快照保留不接受查询参数');
    const action = ctx.data.action;
    const keys = Object.keys(ctx.data).sort().join(',');
    try {
      if (action === 'preview' && keys === 'action,keepPerNode,maxAgeDays') {
        if (!ctx.env.CLOUD?.previewScoreSnapshotRetention) return fail('评分快照保留预览需要云端协调器', 503);
        return ok({ dryRun: true, ...await ctx.env.CLOUD.previewScoreSnapshotRetention({ maxAgeDays: ctx.data.maxAgeDays,
          keepPerNode: ctx.data.keepPerNode }) });
      }
      if (action === 'apply' && keys === 'action,confirmed,fingerprint,keepPerNode,maxAgeDays') {
        if (!ctx.env.CLOUD?.applyScoreSnapshotRetention) return fail('评分快照保留应用需要云端协调器', 503);
        return ok(await ctx.env.CLOUD.applyScoreSnapshotRetention({ confirmed: ctx.data.confirmed,
          fingerprint: ctx.data.fingerprint, maxAgeDays: ctx.data.maxAgeDays, keepPerNode: ctx.data.keepPerNode }));
      }
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('预览已变更')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
    throw new PublicError('评分快照保留操作无效');
  },
  'GET /api/subs/labels': async ctx => {
    if (!ctx.env.CLOUD?.sourceLabels) return fail('来源标签需要云端协调器', 503);
    if (ctx.url.search) throw new PublicError('来源标签查询参数无效');
    const ids = (await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>()).results.map(row => row.id);
    return ok({ labels: ctx.env.CLOUD.sourceLabels(ids) });
  },
  'POST /api/subs/labels': async ctx => {
    if (!ctx.env.CLOUD?.setSourceLabels) return fail('来源标签需要云端协调器', 503);
    if (Object.keys(ctx.data).some(key => !['id', 'group', 'tags'].includes(key)) || typeof ctx.data.id !== 'string' || !/^[\w-]{1,128}$/.test(ctx.data.id)) throw new PublicError('来源标签参数无效');
    const value = normalizeSourceLabelsValue({ group: ctx.data.group, tags: ctx.data.tags });
    const ids = (await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY id LIMIT 100').all<{ id: string }>()).results.map(row => row.id);
    if (!ids.includes(ctx.data.id)) return fail('订阅不存在', 404);
    ctx.env.CLOUD.setSourceLabels(ctx.data.id, value, ids);
    return ok({ updated: true });
  },
  'GET /api/health/regional': async ctx => {
    if (!ctx.env.CLOUD?.regionalProbes) return fail('地区结果需要云端协调器', 503);
    ctx.url.searchParams.forEach((_value, key) => { if (key !== 'ids' || ctx.url.searchParams.getAll(key).length !== 1) throw new PublicError('地区结果查询无效'); });
    const selected = ctx.url.searchParams.has('ids') ? ctx.url.searchParams.get('ids')!.split(',') : [];
    if (selected.length > 100 || selected.some(id => !/^[\w-]{1,128}$/.test(id)) || new Set(selected).size !== selected.length) throw new PublicError('地区结果查询无效');
    const query = selected.length ? ctx.env.DB.prepare('SELECT id FROM nodes WHERE id IN(SELECT value FROM json_each(?)) ORDER BY id LIMIT 100').bind(JSON.stringify(selected))
      : ctx.env.DB.prepare('SELECT id FROM nodes ORDER BY id LIMIT 100');
    return ok(ctx.env.CLOUD.regionalProbes((await query.all<{ id: string }>()).results.map(row => row.id)));
  },
  'POST /api/health/regional': async ctx => {
    if (!ctx.env.CLOUD?.recordRegionalProbes) return fail('地区结果需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'observations')) throw new PublicError('地区结果参数无效');
    const batch = parseRegionalProbeBatch(ctx.data.observations);
    const ids = [...new Set(batch.map(item => item.nodeId))];
    const existing = (await ctx.env.DB.prepare('SELECT id FROM nodes WHERE id IN(SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{ id: string }>()).results;
    if (existing.length !== ids.length) return fail('节点不存在', 404);
    ctx.env.CLOUD.recordRegionalProbes(batch);
    return ok({ accepted: batch.length });
  },
  'GET /api/audit/filter-presets': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetListQuery(ctx.url.searchParams);
    return ctx.env.CLOUD?.auditFilterPresets
      ? ok({ ...await ctx.env.CLOUD.auditFilterPresets(query) }) : fail('审计筛选预设需要云端协调器', 503);
  },
  'GET /api/audit/filter-presets/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const ids = ctx.url.searchParams.getAll('id');
    let invalid = ids.length !== 1;
    ctx.url.searchParams.forEach((_value, key) => { if (key !== 'id') invalid = true; });
    if (invalid) throw new PublicError('预设版本历史查询无效');
    return ctx.env.CLOUD?.auditFilterPresetHistory
      ? ok(await ctx.env.CLOUD.auditFilterPresetHistory(ids[0])) : fail('预设版本历史需要云端协调器', 503);
  },
  'GET /api/audit/filter-presets/statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetStatisticsQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditFilterPresetStatistics) return fail('审计筛选预设统计需要云端协调器', 503);
    if (!ctx.url.searchParams.has('format')) return ok(await ctx.env.CLOUD.auditFilterPresetStatistics(query));
    if (!ctx.env.CLOUD.downloadAuditFilterPresetStatistics) return fail('审计筛选预设统计需要云端协调器', 503);
    const result = await ctx.env.CLOUD.downloadAuditFilterPresetStatistics(query);
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Preset-Statistics-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Preset-Statistics-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'POST /api/audit/filter-presets': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计筛选预设不接受查询参数');
    if (!ctx.env.CLOUD?.updateAuditFilterPresets) return fail('审计筛选预设需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateAuditFilterPresets(ctx.data);
      return change ? ok(change) : fail('审计筛选预设不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('编号不存在')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/audit/filter-presets/restore': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('预设版本恢复不接受查询参数');
    if (!ctx.env.CLOUD?.restoreAuditFilterPresetRevision) return fail('预设版本恢复需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.restoreAuditFilterPresetRevision(ctx.data);
      return change ? ok(change) : fail('预设目标版本不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/filter-presets/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetBundleExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.downloadAuditFilterPresetBundle) return fail('审计筛选预设需要云端协调器', 503);
    const result = await ctx.env.CLOUD.downloadAuditFilterPresetBundle(query);
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Preset-Bundle-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Preset-Bundle-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'POST /api/audit/filter-presets/import': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计筛选预设导入不接受查询参数');
    if (!ctx.env.CLOUD?.importAuditFilterPresetBundle) return fail('审计筛选预设需要云端协调器', 503);
    try {
      return ok({ result: await ctx.env.CLOUD.importAuditFilterPresetBundle(ctx.data) });
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('编号冲突'))) {
        return fail(error.message, 409);
      }
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/filter-presets/shares': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetShareListQuery(ctx.url.searchParams);
    return ctx.env.CLOUD?.auditFilterPresetShares
      ? ok(await ctx.env.CLOUD.auditFilterPresetShares(query)) : fail('预设分享需要云端协调器', 503);
  },
  'GET /api/audit/filter-presets/shares/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetShareExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditFilterPresetShares) return fail('预设分享需要云端协调器', 503);
    const { format, ...filters } = query;
    const listing = await ctx.env.CLOUD.auditFilterPresetShares(filters);
    const result = auditFilterPresetShareListingDownload(listing, { ...filters, format });
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Share-Export-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Share-Export-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'GET /api/audit/filter-presets/shares/statistics': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditFilterPresetShareStatisticsQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.downloadAuditFilterPresetShareStatistics) return fail('预设分享统计需要云端协调器', 503);
    const result = await ctx.env.CLOUD.downloadAuditFilterPresetShareStatistics(query);
    const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
    response.headers.set('X-Subhub-Share-Statistics-SHA256', await sha256(result.text));
    response.headers.set('X-Subhub-Share-Statistics-Bytes', String(textEncoder.encode(result.text).byteLength));
    return response;
  },
  'POST /api/audit/filter-presets/shares': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('预设分享不接受查询参数');
    if (!ctx.env.CLOUD?.createAuditFilterPresetShare) return fail('预设分享需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.createAuditFilterPresetShare(ctx.data);
      return ok({ token: result.token, share: result.share, stateRevision: result.state.revision });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/audit/filter-presets/shares/update': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('预设分享更新不接受查询参数');
    if (!ctx.data || typeof ctx.data !== 'object' || Array.isArray(ctx.data) ||
        ctx.data.action !== 'update' && ctx.data.action !== 'update-many') throw new PublicError('预设分享更新命令无效');
    if (!ctx.env.CLOUD?.updateAuditFilterPresetShare) return fail('预设分享需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateAuditFilterPresetShare(ctx.data);
      if ('shares' in change) return ok({ updated: change.updated, shares: change.shares,
        stateRevision: change.stateRevision });
      return ok({ updated: change.updated, share: change.share, stateRevision: change.state.revision });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('不存在或已过期')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/audit/filter-presets/shares/revoke': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('预设分享撤销不接受查询参数');
    if (!ctx.env.CLOUD?.revokeAuditFilterPresetShare) return fail('预设分享需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.revokeAuditFilterPresetShare(ctx.data);
      if ('shares' in change) return ok({ revoked: change.revoked, shares: change.shares,
        stateRevision: change.stateRevision });
      return change.revoked ? ok({ revoked: true, share: change.share, stateRevision: change.state!.revision })
        : fail('预设分享不存在或已撤销', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('不存在或已过期')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/audit/filter-presets/shares/redeem': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search || Object.keys(ctx.data).length !== 1 || typeof ctx.data.token !== 'string') {
      throw new PublicError('预设分享兑换参数无效');
    }
    if (!ctx.env.CLOUD?.redeemAuditFilterPresetShare) return fail('预设分享需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.redeemAuditFilterPresetShare(ctx.data.token);
      return ok({ bundle: result.bundle, share: result.share, stateRevision: result.state.revision });
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('令牌')) return fail(error.message, 404);
      if (error instanceof PublicError && error.message.includes('存储')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit': async ctx => ctx.env.CLOUD?.adminAuditLog
    ? ok(await ctx.env.CLOUD.adminAuditLog(ctx.url)) : fail('审计记录需要云端协调器', 503),
  'GET /api/audit/coverage': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计覆盖矩阵查询不接受查询参数');
    return ok(auditActionCoverage(Date.now()));
  },
  'GET /api/audit/retention-policy': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const allowed = new Set(['maxAgeDays', 'horizonDays', 'format']);
    let invalid = false;
    ctx.url.searchParams.forEach((_value, key) => {
      if (!allowed.delete(key) || ctx.url.searchParams.getAll(key).length !== 1) invalid = true;
    });
    const values = ctx.url.searchParams.getAll('maxAgeDays');
    const horizonText = ctx.url.searchParams.get('horizonDays') ?? '30';
    const horizonDays = /^(?:[1-9]|[12]\d|30)$/.test(horizonText) ? Number(horizonText) : NaN;
    const formatText = ctx.url.searchParams.get('format');
    const format = formatText === null ? undefined : ['json', 'ndjson', 'csv'].includes(formatText)
      ? formatText as AuditRetentionSimulationFormat : undefined;
    if (invalid || values.length > 1 || !Number.isInteger(horizonDays) ||
        formatText !== null && format === undefined || !values.length && ctx.url.searchParams.size) {
      throw new PublicError('审计保留策略查询参数无效');
    }
    if (!ctx.env.CLOUD?.auditRetentionPolicy) return fail('审计保留策略需要云端协调器', 503);
    if (!values.length) return ok(ctx.env.CLOUD.auditRetentionPolicy());
    const maxAgeDays = /^(?:1|3|7)$/.test(values[0]) ? Number(values[0]) : NaN;
    if (!Number.isInteger(maxAgeDays)) throw new PublicError('审计保留策略查询参数无效');
    if (!ctx.env.CLOUD.previewAuditRetentionPolicy) return fail('审计保留预览需要云端协调器', 503);
    try {
      const preview = { dryRun: true as const, ...ctx.env.CLOUD.previewAuditRetentionPolicy(maxAgeDays, horizonDays) };
      if (format) {
        const attachment = exportAuditRetentionSimulation(preview, format);
        return textResponse(ctx, attachment.text, attachment.contentType, attachment.filename, true);
      }
      return ok(preview);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/audit/retention-policy': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计保留策略更新不接受查询参数');
    if (!ctx.env.CLOUD?.updateAuditRetentionPolicy) return fail('审计保留策略需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.updateAuditRetentionPolicy(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('预览已过期')) return fail(error.message, 409);
      if (error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/retention-policy/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const query = parseAuditRetentionHistoryQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.auditRetentionHistory) return fail('审计保留策略审计需要云端协调器', 503);
    return ok(await ctx.env.CLOUD.auditRetentionHistory(query));
  },
  'GET /api/audit/retention-policy/audit/verify': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计保留策略账本校验不接受查询参数');
    if (!ctx.env.CLOUD?.verifyAuditRetentionHistory) return fail('审计保留策略账本校验需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.verifyAuditRetentionHistory() });
  },
  'GET /api/audit/retention-policy/audit/repair-preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计保留策略账本修复预览不接受查询参数');
    if (!ctx.env.CLOUD?.auditRetentionRepairPreview) return fail('审计保留策略账本修复需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.auditRetentionRepairPreview() });
  },
  'POST /api/audit/retention-policy/audit/repair': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('审计保留策略账本修复不接受查询参数');
    if (!ctx.env.CLOUD?.repairAuditRetentionLedger) return fail('审计保留策略账本修复需要云端协调器', 503);
    try {
      return ok(await ctx.env.CLOUD.repairAuditRetentionLedger(ctx.data));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('预览已变更') || error.message.includes('没有可验证的修复来源')) return fail(error.message, 409);
      if (error.message.includes('存储') || error.message.includes('检查点不可用')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/audit/retention-policy/audit/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const { format, query } = parseAuditRetentionHistoryExportQuery(ctx.url.searchParams);
    if (!ctx.env.CLOUD?.exportAuditRetentionHistory) return fail('审计保留策略账本导出需要云端协调器', 503);
    const result = await ctx.env.CLOUD.exportAuditRetentionHistory(query, format);
    const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
    response.headers.set('X-Subhub-Audit-Retention-History-SHA256', result.sha256);
    response.headers.set('X-Subhub-Audit-Retention-History-Bytes', String(result.bytes));
    response.headers.set('X-Subhub-Audit-Retention-History-Sequence', String(result.sequence));
    return response;
  },
  'GET /api/audit/chain/verify': async ctx => {
    const allowed = new Set(['fromId', 'throughId']);
    ctx.url.searchParams.forEach((_value, key) => {
      if (!allowed.delete(key)) throw new PublicError('审计链校验参数无效');
    });
    const fromText = ctx.url.searchParams.get('fromId');
    const throughText = ctx.url.searchParams.get('throughId');
    const parseBoundary = (value: string | null) => value !== null && /^[1-9]\d{0,15}$/.test(value) &&
      Number.isSafeInteger(Number(value)) ? Number(value) : null;
    const fromId = parseBoundary(fromText);
    const throughId = parseBoundary(throughText);
    if ((fromText === null) !== (throughText === null) ||
        fromText !== null && fromId === null || throughText !== null && throughId === null ||
        fromId !== null && throughId !== null && fromId > throughId) {
      throw new PublicError('审计链校验范围无效');
    }
    const range = fromId === null || throughId === null ? undefined : { fromId, throughId };
    return ctx.env.CLOUD?.verifyAuditChain ? ok({ ...(await ctx.env.CLOUD.verifyAuditChain(range)) }) :
      fail('审计链校验需要云端协调器', 503);
  },
  'GET /api/audit/alerts/policy': async ctx => ctx.env.CLOUD?.auditAlertPolicy
    ? ok({ policy: ctx.env.CLOUD.auditAlertPolicy() }) : fail('审计告警需要云端协调器', 503),
  'POST /api/audit/alerts/policy': async ctx => {
    if (!ctx.env.CLOUD?.setAuditAlertPolicy) return fail('审计告警需要云端协调器', 503);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'policy')) throw new PublicError('审计告警策略参数无效');
    const policy = validateAuditAlertPolicy(ctx.data.policy);
    ctx.env.CLOUD.setAuditAlertPolicy(policy);
    return ok({ policy });
  },
  'GET /api/audit/alerts': async ctx => {
    if (ctx.url.search) throw new PublicError('审计告警查询参数无效');
    return ctx.env.CLOUD?.auditAlerts ? ok(ctx.env.CLOUD.auditAlerts()) : fail('审计告警需要云端协调器', 503);
  },
  'GET /api/audit/alerts/history': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const params = ctx.url.searchParams;
    const allowed = new Set(['beforeId', 'code', 'from', 'through', 'limit']);
    let invalid = false;
    params.forEach((_value, key) => {
      if (!allowed.has(key) || params.getAll(key).length !== 1) invalid = true;
    });
    const beforeText = params.get('beforeId');
    const beforeId = beforeText === null ? null : /^[1-9]\d{0,15}$/.test(beforeText) && Number.isSafeInteger(Number(beforeText))
      ? Number(beforeText) : undefined;
    const codeText = params.get('code');
    const codes: AuditAlertCode[] = ['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS',
      'FAILED_RATE_SPIKE', 'ACTION_FAILURE_THRESHOLD'];
    const code = codeText === null ? null : codes.includes(codeText as AuditAlertCode) ? codeText as AuditAlertCode : undefined;
    const parseTime = (value: string | null) => {
      if (value === null) return null;
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
      const at = Date.parse(value);
      return Number.isSafeInteger(at) && new Date(at).toISOString() === value && at <= Date.now() ? at : undefined;
    };
    const fromAt = parseTime(params.get('from'));
    const throughAt = parseTime(params.get('through'));
    const limitText = params.get('limit') ?? '50';
    const limit = /^(?:[1-9]|[1-9]\d|100)$/.test(limitText) ? Number(limitText) : undefined;
    if (invalid || beforeId === undefined || code === undefined || fromAt === undefined || throughAt === undefined ||
        limit === undefined || fromAt !== null && throughAt !== null && fromAt > throughAt) {
      throw new PublicError('审计告警历史查询无效');
    }
    if (limit > AUDIT_ALERT_HISTORY_LIMITS.maxPage) throw new PublicError('审计告警历史查询无效');
    return ctx.env.CLOUD?.auditAlertHistory ? ok(ctx.env.CLOUD.auditAlertHistory({ beforeId, code, fromAt, throughAt, limit }))
      : fail('审计告警历史需要云端协调器', 503);
  },
  'GET /api/audit/alerts/history/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const params = ctx.url.searchParams;
    const allowed = new Set(['code', 'fromAt', 'throughAt', 'format']);
    let invalid = false;
    params.forEach((_value, key) => {
      if (!allowed.has(key) || params.getAll(key).length !== 1) invalid = true;
    });
    const codeText = params.get('code');
    const codes: AuditAlertCode[] = ['REPEATED_ADMIN_FAILURES', 'REPEATED_DESTRUCTIVE_OPERATIONS',
      'FAILED_RATE_SPIKE', 'ACTION_FAILURE_THRESHOLD'];
    const code = codeText === null ? null : codes.includes(codeText as AuditAlertCode) ? codeText as AuditAlertCode : undefined;
    const parseTime = (value: string | null) => {
      if (value === null) return null;
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
      const at = Date.parse(value);
      return Number.isSafeInteger(at) && new Date(at).toISOString() === value && at <= Date.now() ? at : undefined;
    };
    const fromAt = parseTime(params.get('fromAt'));
    const throughAt = parseTime(params.get('throughAt'));
    const format = params.get('format') ?? 'json';
    if (invalid || code === undefined || fromAt === undefined || throughAt === undefined ||
        fromAt !== null && throughAt !== null && fromAt > throughAt || !['json', 'ndjson', 'csv'].includes(format)) {
      throw new PublicError('审计告警历史导出参数无效');
    }
    if (!ctx.env.CLOUD?.exportAuditAlertHistory) return fail('审计告警历史导出需要云端协调器', 503);
    const result = ctx.env.CLOUD.exportAuditAlertHistory({ code, fromAt, throughAt }, format as 'json' | 'ndjson' | 'csv');
    return auditAttachment(ctx, result.text, result.contentType, result.filename);
  },
  'POST /api/subscriptions/signed-link': async ctx => {
    if (ctx.url.search || Object.keys(ctx.data).some(key => !['token', 'target', 'ttlSeconds'].includes(key))) {
      throw new PublicError('签名订阅参数无效');
    }
    if (!ctx.env.CLOUD?.registerSignedLink) return fail('签名订阅需要云端协调器', 503);
    const { token, target, ttlSeconds } = ctx.data;
    if (typeof token !== 'string' || typeof target !== 'string' || typeof ttlSeconds !== 'number') throw new PublicError('签名订阅参数无效');
    const allowed = token.startsWith('uk-')
      ? Boolean(await ctx.env.DB.prepare("SELECT s.user_id FROM user_subscriptions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.status='approved' AND u.role='user'").bind(token).first())
      : await ctx.env.DB.prepare('SELECT id FROM tokens WHERE token=?').bind(token).first<{ id: string }>();
    if (!allowed) return fail('无效的订阅密钥', 403);
    if (token.startsWith('sk-') && typeof allowed === 'object' &&
        !canTokenReadTarget(ctx.env.CLOUD?.tokenPermissionTier?.(allowed.id) || 'full', target)) {
      return fail('订阅密钥权限不允许所选格式', 403);
    }
    const issuedAt = Date.now();
    const signed = await issueSignedSubscription(ctx.env.SESSION_SECRET, token, target as SubscriptionTarget, ttlSeconds, issuedAt);
    try { ctx.env.CLOUD.registerSignedLink(signed, await sha256(token), issuedAt); }
    catch (error) {
      if (error instanceof SignedLinksStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
    return ok({ ...signed });
  },
  'POST /api/subscriptions/signed-link/revoke': async ctx => {
    if (ctx.url.search || Object.keys(ctx.data).some(key => key !== 'nonce')) throw new PublicError('签名订阅撤销参数无效');
    if (!ctx.env.CLOUD?.revokeSignedLink) return fail('签名订阅需要云端协调器', 503);
    if (typeof ctx.data.nonce !== 'string') throw new PublicError('签名订阅标识无效');
    try {
      ctx.env.CLOUD.revokeSignedLink(ctx.data.nonce);
      return ok({ revoked: true });
    } catch (error) {
      if (error instanceof SignedLinksStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/subscriptions/signed-link/revoke-token': async ctx => {
    if (ctx.url.search || !ctx.env.CLOUD?.previewSignedLinkRevocation || !ctx.env.CLOUD.applySignedLinkRevocation) {
      if (ctx.url.search) throw new PublicError('签名订阅批量撤销不接受查询参数');
      return fail('签名订阅需要云端协调器', 503);
    }
    const { action, token, confirmed, expectedRevision, expectedCount } = ctx.data;
    if (typeof token !== 'string' || !/^(?:uk-[a-f0-9]{48}|sk-[\w-]{16,128})$/.test(token)) {
      throw new PublicError('签名订阅令牌无效');
    }
    if (action === 'preview' && Object.keys(ctx.data).length === 2) {
      try { return ok({ ...ctx.env.CLOUD.previewSignedLinkRevocation(await sha256(token)) }); }
      catch (error) {
        if (error instanceof SignedLinksStorageCorruptionError) return fail(error.message, 503);
        throw error;
      }
    }
    if (action !== 'apply' || Object.keys(ctx.data).length !== 5 || confirmed !== true ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
        !Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount > 1024) {
      throw new PublicError('签名订阅批量撤销参数无效');
    }
    try {
      const result = ctx.env.CLOUD.applySignedLinkRevocation(await sha256(token), expectedRevision, expectedCount);
      if (result.conflict) return fail('签名订阅链接在预览后发生变化，请重新预览', 409, { preview: result.preview });
      return ok({ changed: result.changed, revoked: result.revoked, stateRevision: result.stateRevision,
        preview: result.preview });
    } catch (error) {
      if (error instanceof SignedLinksStorageCorruptionError) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alerts': async ctx => {
    const selection = new URL(ctx.url);
    const preview = selection.searchParams.get('preview') ?? '0';
    if (selection.searchParams.getAll('preview').length > 1 || (preview !== '0' && preview !== '1')) {
      throw new PublicError('健康告警预览参数无效');
    }
    if (preview === '0') {
      const origin = ctx.request.headers.get('Origin');
      const fetchSite = ctx.request.headers.get('Sec-Fetch-Site');
      if (origin && origin !== ctx.url.origin || fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        return fail('不允许跨站请求', 403);
      }
    }
    selection.searchParams.delete('preview');
    let channelPolicy: ReturnType<typeof readConfiguredAlertChannelPolicy>;
    try { channelPolicy = readConfiguredAlertChannelPolicy(ctx.env.ALERT_CHANNEL_POLICY_JSON); }
    catch { return fail('告警渠道策略配置无效', 503); }
    if (channelPolicy.enabled && !ctx.env.CLOUD?.routeAlertChannels) return fail('启用告警渠道需要云端协调器', 503);
    if (channelPolicy.enabled && preview === '0') {
      try { await ctx.env.CLOUD!.routeAlertChannels!(channelPolicy, [], false); }
      catch (error) {
        if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
        throw error;
      }
    }
    const settings = await getSettings(ctx.env);
    const config = normalizeHealthAlertRules(settings.health_alert_rules);
    const available = preview === '1' ? ctx.env.CLOUD?.previewHealthAlerts : ctx.env.CLOUD?.evaluateHealthAlertsWithInbox;
    if (config.enabled && !available) return fail('健康告警需要云端协调器', 503);
    const trends = await healthTrends(ctx.env, selection);
    let report;
    if (preview === '1') {
      report = ctx.env.CLOUD?.previewHealthAlerts?.(config, trends) ?? previewHealthAlerts(config, trends);
    } else if (ctx.env.CLOUD?.evaluateHealthAlertsWithInbox) {
      try { report = await ctx.env.CLOUD.evaluateHealthAlertsWithInbox(config, trends); }
      catch (error) {
        if (error instanceof PublicError && (error.message.includes('收件箱') || error.message.includes('告警事件'))) {
          return fail(error.message, 503);
        }
        throw error;
      }
    } else report = ctx.env.CLOUD?.evaluateHealthAlerts?.(config, trends) || evaluateHealthAlerts(config, trends).report;
    const codes = new Set<string>(ALERT_CHANNEL_CODES);
    const pending: string[] = 'wouldNotify' in report && Array.isArray(report.wouldNotify)
      ? report.wouldNotify : report.notifications;
    const criticalCodes = new Set(['WORKER_UNAVAILABLE', 'PUBLIC_SMOKE_FAILED', 'BACKUP_LAST_ATTEMPT_FAILED']);
    const events = pending.filter(code => codes.has(code)).map(code => ({ code: code as typeof ALERT_CHANNEL_CODES[number],
      severity: criticalCodes.has(code) ? 'critical' as const : 'alert' as const }));
    const subscriptionRouting = ctx.env.CLOUD?.matchAlertSubscriptions?.(events, preview === '0') ?? null;
    let channelRouting;
    try {
      const channelEvents = events.map(({ code }) => ({ code }));
      const routed = channelPolicy.enabled
        ? await ctx.env.CLOUD?.routeAlertChannels?.(channelPolicy, channelEvents, preview === '0')
        : routeAlertChannels(channelPolicy, channelEvents);
      if (!routed) return fail('启用告警渠道需要云端协调器', 503);
      const { state: _state, ...visible } = routed;
      channelRouting = visible;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
    return ok({ ...report, subscriptionRouting, channelRouting });
  },
  'GET /api/health/alerts/inbox': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.healthAlertInbox) return fail('健康告警收件箱需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.healthAlertInbox(parseHealthAlertInboxQuery(ctx.url.searchParams))); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('收件箱存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alerts/inbox/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.exportHealthAlertInbox) return fail('健康告警收件箱导出需要云端协调器', 503);
    const parsed = parseHealthAlertInboxExportQuery(ctx.url.searchParams);
    try {
      const result = await ctx.env.CLOUD.exportHealthAlertInbox(parsed.query, parsed.format);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Health-Alert-Inbox-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Bytes', String(textEncoder.encode(result.text).byteLength));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Sequence', String(result.sequence));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Revision', String(result.revision));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('收件箱存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alerts/inbox/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.healthAlertInboxAudit) return fail('健康告警收件箱审计需要云端协调器', 503);
    try { return ok(await ctx.env.CLOUD.healthAlertInboxAudit(parseHealthAlertInboxAuditQuery(ctx.url.searchParams))); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('审计游标已失效')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('收件箱存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alerts/inbox/audit/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.exportHealthAlertInboxAudit) return fail('健康告警收件箱审计导出需要云端协调器', 503);
    const parsed = parseHealthAlertInboxAuditExportQuery(ctx.url.searchParams);
    try {
      const result = await ctx.env.CLOUD.exportHealthAlertInboxAudit(parsed.query, parsed.format);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Health-Alert-Inbox-Audit-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Audit-Bytes', String(textEncoder.encode(result.text).byteLength));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Audit-Sequence', String(result.sequence));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Audit-Revision', String(result.revision));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('审计游标已失效')) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('收件箱存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alerts/inbox/integrity': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.healthAlertInboxIntegrity) return fail('健康告警收件箱完整性报表需要云端协调器', 503);
    const parsed = parseHealthAlertInboxIntegrityQuery(ctx.url.searchParams);
    try {
      const report = await ctx.env.CLOUD.healthAlertInboxIntegrity();
      if (report.integrity === 'invalid') return fail('健康告警收件箱完整性校验失败', 503, { report });
      if (parsed.format === null) return ok({ ...report });
      const result = exportHealthAlertInboxIntegrityReport(report, parsed.format);
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Health-Alert-Inbox-Integrity-SHA256', await sha256(result.text));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Integrity-Bytes', String(result.bytes));
      response.headers.set('X-Subhub-Health-Alert-Inbox-Integrity', report.integrity);
      return response;
    } catch (error) {
      throw error;
    }
  },
  'POST /api/health/alerts/inbox/actions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('健康告警收件箱处置不接受查询参数');
    if (!ctx.env.CLOUD?.updateHealthAlertInbox) return fail('健康告警收件箱需要云端协调器', 503);
    try {
      const result = await ctx.env.CLOUD.updateHealthAlertInbox(ctx.data);
      return result ? ok(result) : fail('健康告警事件不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('版本冲突')) return fail(error.message, 409);
      if (error instanceof PublicError && (error.message.includes('收件箱存储损坏') || error.message.includes('容量已达上限'))) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'GET /api/health/alert-subscriptions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('告警订阅查询不接受参数');
    return ctx.env.CLOUD?.alertSubscriptions ? ok(await ctx.env.CLOUD.alertSubscriptions()) : fail('告警订阅需要云端协调器', 503);
  },
  'POST /api/health/alert-subscriptions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('告警订阅更新不接受参数');
    if (!ctx.env.CLOUD?.updateAlertSubscriptions) return fail('告警订阅需要云端协调器', 503);
    try {
      const change = await ctx.env.CLOUD.updateAlertSubscriptions(ctx.data);
      return change ? ok(change) : fail('告警订阅不存在，请刷新后重试', 404);
    } catch (error) {
      if (error instanceof PublicError && (error.message.includes('版本冲突') || error.message.includes('编号冲突'))) return fail(error.message, 409);
      if (error instanceof PublicError && error.message.includes('存储损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'GET /api/health/alert-subscriptions/audit': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.alertSubscriptionMatchAudit) return fail('告警订阅匹配审计需要云端协调器', 503);
    return ok(ctx.env.CLOUD.alertSubscriptionMatchAudit(parseAlertSubscriptionAuditQuery(ctx.url.searchParams)));
  },
  'GET /api/health/alert-subscriptions/audit/export': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.exportAlertSubscriptionMatchAudit) return fail('告警订阅匹配审计导出需要云端协调器', 503);
    const { format, query } = parseAlertSubscriptionAuditExportQuery(ctx.url.searchParams);
    const result = await ctx.env.CLOUD.exportAlertSubscriptionMatchAudit(query, format);
    const response = await auditAttachment(ctx, result.text, result.contentType, result.filename);
    response.headers.set('X-Subhub-Alert-Subscription-Audit-SHA256', result.sha256);
    response.headers.set('X-Subhub-Alert-Subscription-Audit-Bytes', String(result.bytes));
    response.headers.set('X-Subhub-Alert-Subscription-Audit-Sequence', String(result.sequence));
    return response;
  },
  'POST /api/health/alerts/preview': async ctx => {
    if (ctx.url.search) throw new PublicError('健康告警规则预览不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const config = normalizeHealthAlertRules(ctx.data);
    const trends = await healthTrends(ctx.env, new URL(ctx.request.url));
    return ok(previewHealthAlerts(config, trends));
  },
  'POST /api/subs/preflight': async ctx => {
    const retry = ctx.env.CLOUD?.admitSourceMutation?.();
    if (retry) return sourceMutationLimited(retry);
    if (typeof ctx.data.value !== 'string' || typeof ctx.data.id !== 'string') throw new PublicError('预检参数无效');
    const sub = await ctx.env.DB.prepare('SELECT node_ids FROM subscriptions WHERE id=?').bind(ctx.data.id).first<{ node_ids: string }>();
    if (!sub) return fail('订阅不存在', 404);
    const parsed = parsePayload(ctx.data.value);
    const fingerprints = await Promise.all(parsed.nodes.map(node => fingerprint(node.detail)));
    return ok(evaluateSourcePreflight({ errors: parsed.errors, nodeCount: new Set(fingerprints).size,
      previousCount: parseJSON<string[]>(sub.node_ids, []).length, kind: parsed.kind },
    readSourcePreflightPolicy((await getSettings(ctx.env)).source_preflight_policy)));
  },
  'GET /api/health/trends': async ctx => ok(await healthTrends(ctx.env, ctx.url)),
  'GET /api/summary': summary,
  'GET /api/runtime': async ctx => ok({ runtime: await runtime(ctx.env) }),
  'GET /api/nodes': async ctx => {
    const inventory = await listNodes(ctx.env);
    const nodes = queryNodes(inventory, ctx.url.searchParams);
    return ok({ nodes: nodes.map(n => nodeView(n)), total: inventory.length, runtime: await runtime(ctx.env) });
  },
  'GET /api/nodes/full': async ctx => {
    const ids = ctx.url.searchParams.getAll('id');
    if (ids.length > 1) throw new PublicError('节点查询参数无效');
    const node = await findNode(ctx.env, ids[0] || '');
    return node ? ok({ node: nodeView(node, true) }) : fail('节点不存在', 404);
  },
  'GET /api/nodes/link': async ctx => {
    const ids = ctx.url.searchParams.getAll('id');
    if (ids.length > 1) throw new PublicError('节点查询参数无效');
    const node = await findNode(ctx.env, ids[0] || '');
    const link = node ? toLink(node.detail, node.name) : null;
    return link ? ok({ link }) : fail('节点不存在或此类型不支持分享链接', 404);
  },
  'GET /api/countries': async ctx => {
    const load = async () => {
    const rows = (await ctx.env.DB.prepare('SELECT country,node_group,COUNT(*) AS n FROM nodes GROUP BY country,node_group').all()).results;
    const countries = new Map<string, number>(), groups = new Map<string, number>();
    for (const r of rows) {
      countries.set(str(r.country), (countries.get(str(r.country)) || 0) + Number(r.n));
      if (r.node_group) groups.set(str(r.node_group), (groups.get(str(r.node_group)) || 0) + Number(r.n));
    }
    return { countries: [...[...groups.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ['group:' + key, '🏷️', key, count]),
      ...[...countries.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => [key, ...countryLabel(key), count])] };
    };
    return ok(ctx.env.CLOUD ? await ctx.env.CLOUD.memo('countries', 300_000, load) : await load());
  },
  'POST /api/nodes/preview-import': async ctx => {
    const retry = ctx.env.CLOUD?.admitSourceMutation?.();
    if (retry) return sourceMutationLimited(retry);
    const parsed = await parsedImport(ctx, true);
    const seen = new Set((await ctx.env.DB.prepare('SELECT fingerprint FROM nodes').all()).results.map(r => r.fingerprint));
    const items: any[] = []; let duplicates = 0;
    for (const pair of parsed.nodes) {
      const fp = await fingerprint(pair.detail), dup = seen.has(fp); if (dup) duplicates++; seen.add(fp);
      if (items.length < 60) items.push({ name: pair.name, type: pair.detail.type, server: pair.detail.server, port: pair.detail.port, country: detectCountry(pair.name), dup });
    }
    return ok({ kind: parsed.kind, count: parsed.nodes.length, new_count: parsed.nodes.length - duplicates, dup_count: duplicates, items, errors: parsed.errors, traffic: parsed.traffic });
  },
  'POST /api/nodes/import': async ctx => {
    if (ctx.data.group !== undefined && (typeof ctx.data.group !== 'string' || ctx.data.group.trim().length > 40)) {
      return fail('分组名称需为不超过 40 个字符的文本');
    }
    if (ctx.env.CLOUD?.admitSourceMutation) {
      const retry = ctx.env.CLOUD.admitSourceMutation();
      if (retry) return sourceMutationLimited(retry);
    }
    const parsed = await parsedImport(ctx);
    if (parsed.url && parsed.errors.length) {
      throw new PublicError(`订阅内容未能完整解析，已取消导入：${parsed.errors[0]}`);
    }
    let sub = parsed.url ? await ctx.env.DB.prepare('SELECT * FROM subscriptions WHERE url=?').bind(parsed.url).first<any>() : null;
    if (sub) return fail('此订阅源已存在，请使用同步操作', 409);
    if (parsed.url && Number((await ctx.env.DB.prepare('SELECT COUNT(*) AS n FROM subscriptions').first<any>())!.n) >= 100) return fail('订阅源上限为 100 条');
    const subId = parsed.url ? id() : '', source = subId ? 'sub:' + subId : createImportSource();
    const result = await prepareNodeInsert(ctx.env, parsed.nodes, source);
    if (ctx.data.group) for (const node of result.nodes) node.node_group = str(ctx.data.group).trim().slice(0, 40);
    const statements = result.statements();
    if (parsed.url) {
      const name = str(ctx.data.name).trim().slice(0, 128) || new URL(parsed.url).hostname;
      statements.push(ctx.env.DB.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,last_sync,traffic,traffic_updated,content_hash) VALUES(?,?,?,?,?,?,?,?,?)')
        .bind(subId, name, parsed.url, JSON.stringify(result.matchedIds), now(), now(), JSON.stringify(parsed.traffic || {}), parsed.traffic ? now() : null, parsed.contentHash));
      sub = { id: subId, name };
    }
    if (statements.length) await ctx.env.DB.batch(statements);
    let statisticsRecorded = false;
    try {
      statisticsRecorded = await ctx.env.CLOUD?.recordImportStatistic?.({ kind: parsed.kind as ImportKind,
        sourceType: parsed.url ? 'subscription' : 'manual', added: result.added, skipped: result.skipped,
        total: parsed.nodes.length, errorCount: parsed.errors.length }) ?? false;
    } catch { statisticsRecorded = false; }
    return ok({ added: result.added, skipped: result.skipped, kind: parsed.kind, errors: parsed.errors,
      statistics_recorded: statisticsRecorded, node_ids: result.nodes.map(n => n.id),
      sub_id: sub?.id, sub_name: sub?.name, group: str(ctx.data.group).trim() || (sub ? '订阅 · ' + sub.name : importSourceLabel(source)) });
  },
  'POST /api/nodes/delete': async ctx => {
    const ids = cleanIds(ctx.data.ids); if (!ids.length) return fail('未选择节点');
    const encodedIds = JSON.stringify(ids);
    const result = await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM nodes WHERE id IN(SELECT value FROM json_each(?))').bind(encodedIds),
      ctx.env.DB.prepare(`UPDATE subscriptions SET node_ids=(
        SELECT json_group_array(value) FROM json_each(subscriptions.node_ids)
        WHERE value NOT IN (SELECT value FROM json_each(?))
      ),content_hash=NULL WHERE EXISTS (
        SELECT 1 FROM json_each(node_ids) WHERE value IN (SELECT value FROM json_each(?))
      )`).bind(encodedIds, encodedIds),
    ]);
    return ok({ deleted: result[0].meta.changes });
  },
  'POST /api/nodes/clear': async ctx => {
    const result = await ctx.env.DB.batch([ctx.env.DB.prepare("UPDATE health_jobs SET state='cancelled',lease_token=NULL,lease_until=0 WHERE state='running'"),
      ctx.env.DB.prepare('DELETE FROM nodes'), ctx.env.DB.prepare("UPDATE subscriptions SET node_ids='[]',content_hash=NULL")]);
    return ok({ deleted: result[1].meta.changes });
  },
  'POST /api/nodes/test': async ctx => {
    const ids = 'ids' in ctx.data ? cleanIds(ctx.data.ids) : undefined;
    if (ids && !ids.length) return fail('未选择节点');
    const result = await queueChecks(ctx.env, 'manual', ids);
    return result.queued ? ok(result) : fail('已有测活任务进行中', 409);
  },
  'POST /api/health/advance': async ctx => ctx.env.CLOUD
    ? ok({ advanced: false, cloud_managed: true, runtime: await runtime(ctx.env) })
    : ok(await advanceChecks(ctx.env)),
  'POST /api/nodes/rename': async ctx => {
    const name = normalizeNodeName(str(ctx.data.name).trim()), nodeId = str(ctx.data.id);
    if (!name || !await findNode(ctx.env, nodeId)) return fail('节点不存在或名称为空');
    const country = detectCountry(name);
    await updateNode(ctx.env, nodeId, { name, country }); return ok({ country });
  },
  'POST /api/nodes/set-group': async ctx => {
    const group = str(ctx.data.group).trim().slice(0, 40);
    if (!await findNode(ctx.env, str(ctx.data.id))) return fail('节点不存在', 404);
    await updateNode(ctx.env, str(ctx.data.id), { node_group: group }); return ok({ group });
  },
  'POST /api/nodes/batch-group': batchGroup,
  'POST /api/nodes/batch-disable': batchDisable,
  'POST /api/nodes/toggle-pin': async ctx => {
    const row = await ctx.env.DB.prepare('UPDATE nodes SET pinned=1-pinned WHERE id=? RETURNING pinned').bind(str(ctx.data.id)).first<any>();
    return row ? ok({ pinned: Boolean(row.pinned) }) : fail('节点不存在', 404);
  },
  'POST /api/nodes/pin': async ctx => {
    const ids = cleanIds(ctx.data.ids);
    if (!ids.length || typeof ctx.data.pinned !== 'boolean') return fail('请选择节点并指定置顶状态');
    const result = await ctx.env.DB.prepare('UPDATE nodes SET pinned=? WHERE id IN(SELECT value FROM json_each(?))').bind(ctx.data.pinned ? 1 : 0, JSON.stringify(ids)).run();
    return ok({ updated: result.meta.changes, pinned: ctx.data.pinned });
  },
  'POST /api/nodes/toggle-disable': async ctx => {
    if (typeof ctx.data.disabled !== 'boolean') return fail('禁用状态必须为布尔值');
    if (!await findNode(ctx.env, str(ctx.data.id))) return fail('节点不存在', 404);
    const nodeId = str(ctx.data.id);
    const row = ctx.data.disabled ? await ctx.env.DB.prepare('SELECT history FROM nodes WHERE id=?').bind(nodeId).first<{ history: string }>() : null;
    await updateNode(ctx.env, nodeId, { disabled: ctx.data.disabled,
      ...(ctx.data.disabled ? { history: markManualDisable(parseJSON<unknown>(row?.history, null)) } : { fail_streak: 0 }) });
    return ok({ disabled: ctx.data.disabled });
  },
  'GET /api/subs': async ctx => {
    const [subs, nodes] = await Promise.all([subscriptions(ctx.env), ctx.env.DB.prepare('SELECT id FROM nodes').all()]);
    const ids = new Set(nodes.results.map(n => n.id));
    return ok({ subs: subs.map(s => ({ ...s, node_count: s.node_ids.filter((i: string) => ids.has(i)).length })) });
  },
  'GET /api/overview/protocol-distribution': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const rows = (await ctx.env.DB.prepare('SELECT type FROM nodes WHERE disabled=0 LIMIT 5000').all<{ type: string }>()).results;
    return ok(protocolDistribution(rows.map(row => row.type)));
  },
  'GET /api/subs/status': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const [rows, settings] = await Promise.all([
      ctx.env.DB.prepare('SELECT id,last_sync,last_attempt FROM subscriptions ORDER BY id LIMIT 100').all<any>(),
      getSettings(ctx.env),
    ]);
    const sources = rows.results.map(row => {
      const observation = ctx.env.CLOUD?.sourceSyncStatus?.(str(row.id));
      const remoteEnabled = ctx.env.REMOTE_HTTP_ENABLED === 'true';
      const autoEnabled = settings.auto_sync_min > 0;
      const scheduleReason = !remoteEnabled ? 'remote_disabled' : !autoEnabled ? 'auto_sync_disabled'
        : observation?.quotaPausedUntil && observation.quotaPausedUntil > Date.now() ? 'quota_paused' : 'scheduled';
      const interval = Math.max(60, Number(settings.auto_sync_min) || 0) * 60_000;
      const attempt = Math.max(observation?.scheduledAttemptAt || 0, timestamp(str(row.last_attempt || row.last_sync)) * 1000);
      const nextMs = scheduleReason === 'scheduled' || scheduleReason === 'quota_paused'
        ? Math.max(Date.now(), attempt + interval, observation?.quotaPausedUntil || 0) : null;
      const epoch = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8_640_000_000_000_000
        ? new Date(value).toISOString() : null;
      const successes = observation?.successes || 0, attempts = observation?.attempts || 0;
      return {
        id: str(row.id), lastSyncAt: epoch(observation?.lastSyncAt) || (timestamp(str(row.last_sync)) ? epoch(timestamp(str(row.last_sync)) * 1000) : null),
        lastContentChangedAt: timestamp(str(row.last_sync)) ? epoch(timestamp(str(row.last_sync)) * 1000) : null,
        lastAttemptAt: epoch(observation?.lastAttemptAt), lastHashHit: observation?.lastHashHit || 0,
        lastHashHitAt: epoch(observation?.lastHashHitAt), attempts, successes,
        hashHitRate: successes ? (observation?.lastHashHit || 0) / successes : null,
        observedSince: epoch(observation?.observedSince), lastError: observation?.lastError
          ? { code: observation.lastError.code, at: epoch(observation.lastError.at) } : null,
        nextSyncAt: nextMs === null ? null : epoch(nextMs), scheduleReason,
        observationAvailable: observation?.observedSince != null,
      };
    });
    return ok({ sources });
  },
  'GET /api/subs/governance': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('来源治理不接受查询参数');
    const rows = await ctx.env.DB.prepare('SELECT id FROM subscriptions ORDER BY created,id LIMIT 101').all<{ id: string }>();
    if (rows.results.length > 100) throw new PublicError('来源治理超出库存上限');
    const nowMs = Date.now();
    return ok({ version: 1, generatedAt: new Date(nowMs).toISOString(), sources: rows.results.map(row => ({ id: row.id,
      ...(ctx.env.CLOUD?.sourceGovernanceStatus?.(row.id) || sourceGovernanceProfile({ version: 1, sources: {} }, row.id, nowMs)) })) });
  },
  'POST /api/subs/governance': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('来源治理不接受查询参数');
    if (ctx.data.action === 'suggest' && Object.keys(ctx.data).length === 1) {
      const rows = await ctx.env.DB.prepare('SELECT id,name,url,node_ids FROM subscriptions ORDER BY created,id LIMIT 101').all<any>();
      if (rows.results.length > 100) throw new PublicError('来源治理超出库存上限');
      return ok({ version: 1, dryRun: true, suggestions: duplicateSourcePairs(rows.results.map(row => ({ id: str(row.id),
        name: str(row.name), url: str(row.url), node_ids: str(row.node_ids) }))) });
    }
    if (ctx.data.action === 'plan' && Object.keys(ctx.data).length === 3 && typeof ctx.data.keepId === 'string' && typeof ctx.data.removeId === 'string') {
      if (!ctx.env.SESSION_SECRET) throw new PublicError('来源合并暂不可用');
      const rows = await ctx.env.DB.prepare('SELECT id,name,url,node_ids FROM subscriptions WHERE id IN(?,?) ORDER BY id')
        .bind(ctx.data.keepId, ctx.data.removeId).all<any>();
      if (rows.results.length !== 2) throw new PublicError('来源已变化，请重新生成建议');
      const [keep, remove] = [ctx.data.keepId, ctx.data.removeId].map(id => rows.results.find(row => row.id === id));
      const pairs = duplicateSourcePairs(rows.results.map(row => ({ id: str(row.id), name: str(row.name), url: str(row.url), node_ids: str(row.node_ids) })));
      if (!pairs.some(pair => pair.sources.some(source => source.id === keep.id) && pair.sources.some(source => source.id === remove.id))) {
        throw new PublicError('所选来源并非重复来源');
      }
      const planToken = await sealDuplicateSourcePlan(keep, remove, ctx.env.SESSION_SECRET);
      return ok({ version: 1, dryRun: true, keepId: keep.id, removeId: remove.id, planToken });
    }
    if (ctx.data.action === 'apply' && Object.keys(ctx.data).length === 3 && ctx.data.confirmed === true && typeof ctx.data.planToken === 'string') {
      if (!ctx.env.SESSION_SECRET) throw new PublicError('来源合并暂不可用');
      const plan = await readDuplicateSourcePlan(ctx.data.planToken, ctx.env.SESSION_SECRET);
      const rows = await ctx.env.DB.prepare('SELECT id,name,url,node_ids FROM subscriptions WHERE id IN(?,?) ORDER BY id')
        .bind(plan.keepId, plan.removeId).all<any>();
      const keep = rows.results.find(row => row.id === plan.keepId), remove = rows.results.find(row => row.id === plan.removeId);
      if (!keep || !remove) throw new PublicError('订阅来源已变化，请重新生成合并计划');
      const merge = await resolveDuplicateSourcePlan(plan, keep, remove);
      const pairs = duplicateSourcePairs(rows.results.map(row => ({ id: str(row.id), name: str(row.name), url: str(row.url), node_ids: str(row.node_ids) })));
      if (!pairs.some(pair => pair.sources.some(source => source.id === keep.id) && pair.sources.some(source => source.id === remove.id))) {
        throw new PublicError('来源不再重复，请重新生成建议');
      }
      const statements = [
        ctx.env.DB.prepare(`UPDATE subscriptions SET node_ids=?,content_hash=NULL WHERE id=? AND node_ids=?
          AND url=? AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND node_ids=? AND url=?)`)
          .bind(merge.afterKeep, plan.keepId, merge.beforeKeep, str(keep.url), plan.removeId, merge.beforeRemove, str(remove.url)),
        ctx.env.DB.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('source merge update conflict') END AS valid"),
        ctx.env.DB.prepare(`UPDATE nodes SET source=? WHERE source=?
          AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND node_ids=? AND url=?)
          AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND node_ids=? AND url=?)`)
          .bind('sub:' + plan.keepId, 'sub:' + plan.removeId, plan.keepId, merge.afterKeep, str(keep.url),
            plan.removeId, merge.beforeRemove, str(remove.url)),
        ctx.env.DB.prepare(`DELETE FROM subscriptions WHERE id=? AND node_ids=? AND url=?
          AND EXISTS(SELECT 1 FROM subscriptions WHERE id=? AND node_ids=? AND url=?)`)
          .bind(plan.removeId, merge.beforeRemove, str(remove.url), plan.keepId, merge.afterKeep, str(keep.url)),
        ctx.env.DB.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json('source merge delete conflict') END AS valid"),
      ];
      let result: Awaited<ReturnType<typeof ctx.env.DB.batch>>;
      try {
        result = await ctx.env.DB.batch(statements);
      } catch (error) {
        const current = await ctx.env.DB.prepare('SELECT id,node_ids,url FROM subscriptions WHERE id IN(?,?)')
          .bind(plan.keepId, plan.removeId).all<{ id: string; node_ids: string; url: string }>();
        const currentKeep = current.results.find(row => row.id === plan.keepId);
        const currentRemove = current.results.find(row => row.id === plan.removeId);
        if (!currentKeep || !currentRemove || str(currentKeep.node_ids) !== merge.beforeKeep ||
            str(currentRemove.node_ids) !== merge.beforeRemove || str(currentKeep.url) !== str(keep.url) ||
            str(currentRemove.url) !== str(remove.url)) {
          return fail('来源状态已变化，请重新生成合并计划', 409);
        }
        throw error;
      }
      if (Number(result[0]?.meta?.changes) !== 1 || Number(result[3]?.meta?.changes) !== 1) {
        return fail('来源状态已变化，请重新生成合并计划', 409);
      }
      await ctx.env.CLOUD?.discardResumableSyncSource?.(plan.removeId);
      ctx.env.CLOUD?.forgetSourceSync?.(plan.removeId);
      ctx.env.CLOUD?.forgetSourceLabels?.(plan.removeId);
      return ok({ applied: true, keepId: plan.keepId, removedSourceId: plan.removeId,
        mergedNodeReferences: JSON.parse(merge.afterKeep).length });
    }
    throw new PublicError('来源治理请求无效');
  },
  'GET /api/subs/changes/delivery': async ctx => ok(await sourceDeliveryStatus(ctx.env.DB, ctx.url.searchParams)),
  'GET /api/subs/changes/redrive-budget': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.sourceRedriveBudget) return fail('死信预算需要云端协调器', 503);
    const params = ctx.url.searchParams;
    const sourceId = params.get('sourceId');
    if (params.size && (params.size !== 1 || !sourceId || !/^[\w-]{1,128}$/.test(sourceId))) {
      throw new PublicError('死信预算来源筛选无效');
    }
    return ok(ctx.env.CLOUD.sourceRedriveBudget(sourceId ?? undefined));
  },
  'GET /api/subs/changes/redrive-budget/report': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.sourceRedriveReport) return fail('重投预算报告需要云端协调器', 503);
    return ok(ctx.env.CLOUD.sourceRedriveReport(ctx.url.searchParams));
  },
  'GET /api/subs/changes/redrive-budget/subscriptions': async ctx => {
    if (ctx.url.search) {
      if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
      const query = redriveAuditQuery(ctx.url.searchParams);
      if (query.format) {
        if (!ctx.env.CLOUD?.exportRedriveAudit) return fail('重投订阅审计导出需要云端协调器', 503);
        const result = await ctx.env.CLOUD.exportRedriveAudit(query);
        if (!result) return fail('审计记录或筛选条件已变更，请从第一页重新导出', 409);
        const file = await auditAttachment(ctx, result.text, result.contentType, result.filename);
        file.headers.set('X-Subhub-Audit-Snapshot', result.snapshot);
        if (result.nextBefore !== null) file.headers.set('X-Next-Before', String(result.nextBefore));
        return file;
      }
      if (!ctx.env.CLOUD?.redriveAudit) return fail('重投订阅历史需要云端协调器', 503);
      const page = await ctx.env.CLOUD.redriveAudit(query);
      return ok(query.view === 'stats' ? redriveConflictStats(page) : page);
    }
    if (!ctx.env.CLOUD?.redriveSubscriptions) return fail('重投报告订阅需要云端协调器', 503);
    return ok(ctx.env.CLOUD.redriveSubscriptions());
  },
  'POST /api/subs/changes/redrive-budget/subscriptions': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('重投报告订阅不接受查询参数');
    if (!ctx.env.CLOUD?.updateRedriveSubscriptions) return fail('重投报告订阅需要云端协调器', 503);
    if (ctx.data.action === 'preview_template' || ctx.data.action === 'validate_template') {
      if (!ctx.env.CLOUD.recordRedactionAudit) return fail('脱敏规则审计需要云端协调器', 503);
      let preview;
      try { preview = previewRedriveDigest(ctx.data, Date.now(), ctx.env.CLOUD.redrivePreviewData); }
      catch (error) {
        if (error instanceof PublicError) await ctx.env.CLOUD.recordRedactionAudit(redactionEvent(ctx.data));
        throw error;
      }
      await ctx.env.CLOUD.recordRedactionAudit(redactionEvent(ctx.data, preview));
      return ok(preview);
    }
    if (ctx.data.action === 'preview_merge' || ctx.data.action === 'resolve_merge') {
      if (!ctx.env.CLOUD.reviewRedriveMerge) return fail('订阅冲突处理需要云端协调器', 503);
      const { plan, stale, view } = await ctx.env.CLOUD.reviewRedriveMerge(ctx.data);
      if (ctx.data.action === 'preview_merge') return ok({ plan });
      if (!view) return fail(stale ? '订阅状态已变更，请重新预览' : '存在无法安全合并的订阅冲突', 409, { plan, stale });
      return ok({ ...view, plan });
    }
    return ok(await ctx.env.CLOUD.updateRedriveSubscriptions(ctx.data));
  },
  'GET /api/subs/changes/dead-letters': async ctx => ok(await sourceDeadLetterQueue(ctx.env.DB, ctx.url.searchParams)),
  'POST /api/subs/changes/dead-letters/replay': async ctx => {
    const id = confirmedDeadLetterId(ctx.data, ctx.url.search);
    if (!ctx.env.CLOUD?.deliverSourceChanges || !ctx.env.CLOUD.replaySourceDeadLetter || !ctx.env.CLOUD.recordAdminAudit) {
      return fail('死信重投需要云端协调器', 503);
    }
    const result = await ctx.env.CLOUD.replaySourceDeadLetter(id);
    if (result.retryAt !== undefined) {
      const seconds = Math.max(1, Math.ceil((result.retryAt - Date.now()) / 1000));
      const response = fail('重投预算已用尽或来源熔断，请稍后重试', 429, { retryAt: result.retryAt });
      response.headers.set('Retry-After', String(seconds));
      return response;
    }
    await ctx.env.CLOUD.deliverSourceChanges();
    return ok(result);
  },
  'POST /api/subs/changes/dead-letters/discard': async ctx => {
    const id = confirmedDeadLetterId(ctx.data, ctx.url.search);
    if (!ctx.env.CLOUD?.recordAdminAudit) return fail('死信丢弃需要云端协调器', 503);
    return ok(await discardSourceDeadLetter(ctx.env.DB, id));
  },
  'GET /api/subs/changes': async ctx => {
    const params = ctx.url.searchParams, sourceId = params.get('sourceId');
    if (params.size && (params.size !== 1 || !sourceId || !/^[\w-]{1,128}$/.test(sourceId))) throw new PublicError('来源变更筛选无效');
    if (!ctx.env.CLOUD?.sourceChanges) return fail('来源变更通知需要云端协调器', 503);
    return ok({ changes: ctx.env.CLOUD.sourceChanges().filter(change => !sourceId || change.sourceId === sourceId) });
  },
  'POST /api/subs/sync/preview': async ctx => {
    if (ctx.url.search) throw new PublicError('订阅同步预览不接受查询参数');
    if (Object.keys(ctx.data).some(key => !['id', 'value', 'subscription_userinfo'].includes(key)) ||
        typeof ctx.data.id !== 'string' || !/^[\w-]{1,128}$/.test(ctx.data.id) || typeof ctx.data.value !== 'string' ||
        ctx.data.subscription_userinfo !== undefined && typeof ctx.data.subscription_userinfo !== 'string') {
      throw new PublicError('订阅同步预览参数无效');
    }
    const retry = ctx.env.CLOUD?.admitSourceMutation?.();
    if (retry) return sourceMutationLimited(retry);
    const sub = await ctx.env.DB.prepare(`SELECT id,name,url,CASE WHEN length(CAST(node_ids AS BLOB))<=? THEN node_ids END AS node_ids,
      last_sync,last_attempt,traffic,traffic_updated,content_hash FROM subscriptions WHERE id=?`)
      .bind(SUBSCRIPTION_SYNC_PREVIEW_LIMITS.maxMembershipBytes, ctx.data.id).first<Record<string, any>>();
    if (!sub) return fail('订阅源不存在', 404);
    try {
      return ok(await previewSubscriptionContent(ctx.env, sub, ctx.data.value, ctx.data.subscription_userinfo || null));
    } catch (error) {
      if (error instanceof SubscriptionSyncStateError) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/subs/sync': async ctx => {
    if (ctx.env.CLOUD?.admitSourceMutation) {
      const retry = ctx.env.CLOUD.admitSourceMutation();
      if (retry) return sourceMutationLimited(retry);
    }
    const sub = await ctx.env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(str(ctx.data.id)).first<Record<string, any>>();
    if (!sub) return fail('订阅源不存在', 404);
    if ('expectedFingerprint' in ctx.data && (typeof ctx.data.value !== 'string' ||
        typeof ctx.data.expectedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(ctx.data.expectedFingerprint))) {
      throw new PublicError('订阅同步预览指纹无效');
    }
    if ('value' in ctx.data) {
      if (typeof ctx.data.value !== 'string' || ctx.data.subscription_userinfo !== undefined && typeof ctx.data.subscription_userinfo !== 'string') return fail('订阅正文与流量头需为文本');
      try {
        return ok(await syncSubscriptionContent(ctx.env, sub, ctx.data.value, ctx.data.subscription_userinfo || null,
          ctx.data.expectedFingerprint as string | undefined, ctx.dataWriteLeaseToken));
      } catch (error) {
        if (error instanceof SubscriptionSyncPreviewStaleError) return fail(error.message, 409);
        if (error instanceof SubscriptionSyncStateError) return fail(error.message, 503);
        throw error;
      }
    }
    return ok(await syncSubscription(ctx.env, sub, ctx.dataWriteLeaseToken));
  },
  'POST /api/subs/update': async ctx => {
    const sub = await ctx.env.DB.prepare('SELECT * FROM subscriptions WHERE id=?').bind(str(ctx.data.id)).first<any>();
    if (!sub) return fail('订阅源不存在', 404);
    const name = str(ctx.data.name).trim().slice(0, 128) || sub.name, url = ctx.data.url ? publicURL(str(ctx.data.url)).href : sub.url;
    if (await ctx.env.DB.prepare('SELECT id FROM subscriptions WHERE url=? AND id!=?').bind(url, sub.id).first()) return fail('订阅地址已存在', 409);
    await ctx.env.DB.prepare('UPDATE subscriptions SET name=?,url=?,content_hash=NULL WHERE id=?').bind(name, url, sub.id).run();
    return ok({ name, url });
  },
  'POST /api/subs/delete': async ctx => {
    const sourceId = str(ctx.data.id);
    await ctx.env.DB.prepare('DELETE FROM subscriptions WHERE id=?').bind(sourceId).run();
    await ctx.env.CLOUD?.discardResumableSyncSource?.(sourceId);
    ctx.env.CLOUD?.forgetSourceSync?.(sourceId);
    ctx.env.CLOUD?.forgetSourceLabels?.(sourceId);
    return ok();
  },
  'GET /api/settings': async ctx => {
    const { clash_api_secret, ...settings } = await getSettings(ctx.env);
    return ok({ settings: { ...settings, panel_protected: true, clash_secret_set: Boolean(clash_api_secret) }, runtime: await runtime(ctx.env) });
  },
  'POST /api/settings': async ctx => {
    const patch = normalizeSettings(ctx.data);
    if (!Object.keys(patch).length) return fail('没有可更新的设置');
    await setSettings(ctx.env, patch); return routes['GET /api/settings'](ctx);
  },
  'GET /api/tokens': async ctx => {
    const rows = (await ctx.env.DB.prepare('SELECT * FROM tokens ORDER BY created DESC,id').all<any>()).results;
    return ok({ tokens: rows.map(token => ({ ...token, permissionTier: normalizeTokenTier(ctx.env.CLOUD?.tokenPermissionTier?.(token.id)) })) });
  },
  'POST /api/tokens/create': async ctx => {
    if (Object.hasOwn(ctx.data, 'permissionTier') && !['basic', 'standard', 'full'].includes(String(ctx.data.permissionTier))) {
      throw new PublicError('密钥权限等级无效');
    }
    const permissionTier = normalizeTokenTier(ctx.data.permissionTier);
    const token = { id: id(), token: 'sk-' + randomHex(24), remark: str(ctx.data.remark).trim().slice(0, 128), created: now(), hits: 0, last_hit: null };
    const result = await ctx.env.DB.prepare('INSERT INTO tokens(id,token,remark,created) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM tokens)<500')
      .bind(token.id, token.token, token.remark, token.created).run();
    if (result.meta.changes) ctx.env.CLOUD?.setTokenPermissionTier?.(token.id, permissionTier);
    return result.meta.changes ? ok({ token: { ...token, permissionTier, allowedTargets: tokenAllowedTargets(permissionTier) } }) : fail('密钥上限为 500 条');
  },
  'POST /api/tokens/delete': async ctx => { const tokenId = str(ctx.data.id); await ctx.env.DB.prepare('DELETE FROM tokens WHERE id=?').bind(tokenId).run(); ctx.env.CLOUD?.forgetTokenPermissionTier?.(tokenId); return ok(); },
  'GET /api/preview': async ctx => {
    const targets = ctx.url.searchParams.getAll('target');
    if (targets.length > 1) throw new PublicError('预览目标参数无效');
    const target = targets[0];
    const load = async () => {
      const settings = await getSettings(ctx.env), inventory = await exportNodes(ctx.env);
      const template = ctx.env.CLOUD?.exportTemplate?.(), groups = ctx.env.CLOUD?.smartGroups?.();
      const select = (format: SubscriptionTarget) => {
        const nodes = selectExportNodes(inventory, format, settings, template, groups);
        const excluded = inventory.length - nodes.filter(node => node.detail?.server && node.detail.port).length;
        return { nodes, excluded };
      };
      const structured = (format: 'clash' | 'singbox') => {
        try {
          const { nodes, excluded } = select(format);
          return { nodes, excluded, built: buildConfig(nodes, settings.exclude_dead_in_sub, settings.clash_dns) };
        } catch (error) {
          if (!(error instanceof PublicError)) throw error;
          return { error: error.message };
        }
      };
      const clash = structured('clash');
      const source = template?.enabled && (template.target === 'clash' || template.target === 'singbox')
        ? structured('singbox') : clash;
      const singbox = source.built && toSingboxConfig(source.nodes, settings.exclude_dead_in_sub, source.built);
      const base64 = select('base64');
      const links = exportLinks(base64.nodes, settings.exclude_dead_in_sub);
      const common = { links_skipped: links.skipped, singbox_skipped: singbox?.info.skipped ?? null };
      return {
        clash: !clash.built ? { error: clash.error } : { target: 'clash', info: { ...clash.built.info, ...common, excluded_count: clash.excluded },
          groups: clash.built.config['proxy-groups'].map((group: any) => ({ name: group.name, type: group.type, count: group.proxies.length })) },
        singbox: !singbox ? { error: source.error } : { target: 'singbox', info: { ...singbox.info, ...common, excluded_count: source.excluded },
          groups: singbox.config.outbounds.filter(group => ['selector', 'urltest'].includes(group.type))
            .map(group => ({ name: group.tag, type: group.type, count: group.outbounds.length })) },
        base64: { target: 'base64', info: { ...common, excluded_count: base64.excluded,
          proxy_count: links.proxy_count, group_count: 0, countries: [] }, groups: [] },
      };
    };
    // Cache all formats together so switching clients shares one inventory read.
    const previews = ctx.env.CLOUD ? await ctx.env.CLOUD.memo('preview', 300_000, load) : await load();
    const preview = previews[target === 'singbox' || target === 'base64' ? target : 'clash'];
    if ('error' in preview && typeof preview.error === 'string') throw new PublicError(preview.error);
    return ok(preview);
  },
  'GET /api/export/yaml': async ctx => exportResponse(ctx, 'clash', false, true),
  'GET /api/export/singbox': async ctx => exportResponse(ctx, 'singbox', false, true),
  'GET /api/export/links': async ctx => {
    const formats = ctx.url.searchParams.getAll('format');
    if (formats.length > 1) throw new PublicError('导出格式参数无效');
    const response = await exportResponse(ctx, formats[0] === 'base64' ? 'base64' : 'links', false, true);
    return response.headers.get('Content-Length') === '0' ? fail('没有可导出的节点', 409) : response;
  },
  'GET /api/backup': async ctx => {
    const payload = await backupPayload(ctx.env);
    if (ctx.url.searchParams.has('metadata')) {
      if (ctx.url.searchParams.getAll('metadata').length !== 1 || ctx.url.searchParams.get('metadata') !== '1') throw new PublicError('元数据备份选项无效');
      if (!ctx.env.CLOUD?.exportMetadataBackup) return fail('元数据备份需要云端协调器', 503);
      return textResponse(ctx, serializeBackup({ ...payload, metadata: ctx.env.CLOUD.exportMetadataBackup() }), 'application/json', 'subhub-backup-' + now().slice(0, 10) + '.json');
    }
    return textResponse(ctx, serializeBackup(payload), 'application/json', 'subhub-backup-' + now().slice(0, 10) + '.json');
  },
  'POST /api/restore': async ctx => {
    const applyMetadata = ctx.url.searchParams.has('metadata');
    if (applyMetadata && (ctx.url.searchParams.getAll('metadata').length !== 1 || ctx.url.searchParams.get('metadata') !== '1')) throw new PublicError('元数据恢复选项无效');
    const metadata = ctx.data.metadata === undefined ? undefined : validateMetadataBackup(ctx.data.metadata);
    if (applyMetadata && (!metadata || !ctx.env.CLOUD?.restoreMetadataBackup || !ctx.env.CLOUD.exportMetadataBackup)) {
      return fail('元数据恢复需要有效备份段与云端协调器', 400);
    }
    const rollbackPayload = applyMetadata ? await backupPayload(ctx.env) : null;
    const previousTokenTiers = applyMetadata ? await captureTokenTierSnapshot(ctx.env) : null;
    const rollbackJobs = applyMetadata ? (await ctx.env.DB.prepare("SELECT * FROM health_jobs WHERE state='running' ORDER BY id LIMIT 2")
      .all<Record<string, unknown>>()).results : [];
    const rollbackMetadata = applyMetadata ? ctx.env.CLOUD!.exportMetadataBackup!() : null;
    let committedTokenIds: string[] = [];
    const resetRestoredPermissions = (tokenIds: string[]) => {
      committedTokenIds = tokenIds;
      ctx.env.CLOUD?.resetTokenPermissionTiers?.(tokenIds);
    };
    const result = await restoreBackup(ctx.env, ctx.data, [], resetRestoredPermissions);
    if (applyMetadata) {
      let restoredTargetSha256: string | null = null;
      try {
        restoredTargetSha256 = await backupRestoreTargetFingerprint(ctx.env);
        const sources = new Set((await ctx.env.DB.prepare('SELECT id FROM subscriptions').all<{ id: string }>()).results.map(row => row.id));
        const nodes = new Set((await ctx.env.DB.prepare('SELECT id FROM nodes').all<{ id: string }>()).results.map(row => row.id));
        const filtered = validateMetadataBackup({ ...metadata!, sourceLabels: { version: 1,
          entries: Object.fromEntries(Object.entries(metadata!.sourceLabels.entries).filter(([id]) => sources.has(id))) },
          regionalProbes: { version: 1, observations: metadata!.regionalProbes.observations.filter(row => nodes.has(row.nodeId)) } });
        await ctx.env.CLOUD!.restoreMetadataBackup!(filtered, rollbackMetadata!);
      } catch {
        let rollbackComplete = false;
        try {
          const currentTargetSha256 = await backupRestoreTargetFingerprint(ctx.env);
          if (!restoredTargetSha256 || currentTargetSha256 === restoredTargetSha256) {
            const jobRestores = rollbackJobs.map(job => ctx.env.DB.prepare("UPDATE health_jobs SET state=?,updated_at=?,done=?,alive=?,dead=?,skipped=?,newly_disabled=?,lease_token=?,lease_until=? WHERE id=?")
              .bind(job.state, job.updated_at, job.done, job.alive, job.dead, job.skipped, job.newly_disabled, job.lease_token, job.lease_until, job.id));
            await restoreBackup(ctx.env, rollbackPayload!, jobRestores);
            rollbackComplete = true;
          }
        } catch {}
        if (rollbackComplete && previousTokenTiers) {
          const restoredIds = (await ctx.env.DB.prepare('SELECT id FROM tokens ORDER BY id LIMIT 501').all<{ id: string }>()).results.map(row => row.id);
          restoreTokenTierSnapshot(ctx.env, previousTokenTiers, [...committedTokenIds, ...restoredIds]);
        }
        return fail(rollbackComplete ? '元数据未能持久化，业务数据已回滚' : '元数据未能持久化，业务回滚也未完成；请立即检查状态', 503,
          { businessRestored: !rollbackComplete, metadataApplied: false, rollbackComplete });
      }
    }
    return ok({ ...result, ...(applyMetadata ? { metadataApplied: true, atomicity: 'business-d1-then-coordinator-storage' } : {}) });
  },
  'GET /api/backups': async ctx => {
    const page = parseRecoveryPointPageRequest(ctx.url.searchParams);
    const { points, retained, limit, nextBefore } = await inspectRecoveryPoints(ctx.env, page);
    return ok({ backups: points, recoveryPoints: points, retained, limit, nextBefore });
  },
  'GET /api/backups/protections': async ctx => {
    if (ctx.url.search) throw new PublicError('备份保护查询不接受参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    try {
      const report = await backupProtectionRegistry(ctx.env.DB);
      for (const protection of report.protections) if (protection.active) {
        const backup = await loadVerifiedBackup(ctx.env, protection.name);
        if (!backup || backup.contentSha256 !== protection.contentSha256) {
          return fail('备份保护内容完整性不匹配，拒绝报告受保护状态', 503);
        }
      }
      return ok(report);
    } catch (error) {
      if (error instanceof PublicError && /保护持久状态损坏|保护功能尚未迁移|完整性校验/u.test(error.message)) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/backups/protections': async ctx => {
    if (ctx.url.search) throw new PublicError('备份保护操作不接受参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const command = parseBackupProtectionCommand(ctx.data);
    let digest: string | null = null;
    if (command.action === 'protect') {
      try {
        const backup = await loadVerifiedBackup(ctx.env, command.name);
        if (!backup) return fail('备份不存在', 404);
        if (backup.integrity !== 'sha256') return fail('旧备份缺少正文摘要，请先刷新备份后再保护', 409);
        digest = backup.contentSha256;
      } catch (error) {
        if (error instanceof PublicError && error.message.includes('完整性校验')) return fail(error.message, 503);
        throw error;
      }
    }
    try {
      return ok(await changeBackupProtection(ctx.env.DB, command, digest));
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('不存在')) return fail(error.message, 404);
      if (error.message.includes('冲突') || error.message.includes('数量已达上限')) return fail(error.message, 409);
      if (/持久状态损坏|功能尚未迁移|摘要不匹配|内容完整性/u.test(error.message)) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/backups/compare': async ctx => {
    const request = parseBackupComparisonRequest(ctx.data);
    const format = parseBackupComparisonFormat(ctx.url.searchParams);
    let report: Awaited<ReturnType<typeof compareBackups>>;
    try {
      report = await compareBackups(ctx.env, request.left, request.right);
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('完整性校验')) return fail(error.message, 503);
      throw error;
    }
    if (!report) return fail('备份不存在', 404);
    if (!format) return ok(report);
    const attachment = exportBackupComparison(report, format);
    const response = textResponse(ctx, attachment.text, attachment.contentType, attachment.filename, true);
    response.headers.set('X-Subhub-Backup-Comparison-SHA256', await sha256(attachment.text));
    response.headers.set('X-Subhub-Backup-Comparison-Bytes', String(textEncoder.encode(attachment.text).byteLength));
    return response;
  },
  'POST /api/backups/compare/evidence/preview': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (ctx.url.search) throw new PublicError('备份比较证据预览不接受查询参数');
    const request = parseBackupComparisonRequest(ctx.data);
    if (!ctx.env.CLOUD?.previewBackupComparisonEvidence) return fail('备份比较证据需要云端协调器', 503);
    let report: Awaited<ReturnType<typeof compareBackups>>;
    try { report = await compareBackups(ctx.env, request.left, request.right); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('完整性校验')) return fail(error.message, 503);
      throw error;
    }
    if (!report) return fail('备份不存在', 404);
    try { return ok({ plan: await ctx.env.CLOUD.previewBackupComparisonEvidence(report) }); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      throw error;
    }
  },
  'POST /api/backups/compare/evidence/apply': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const expectedKeys = ['action', 'confirmed', 'entry', 'expectedChainHead', 'expectedChainRevision', 'expectedRevision', 'fingerprint', 'left', 'right'];
    if (ctx.url.search || Object.keys(ctx.data).sort().join(',') !== expectedKeys.join(',') ||
        ctx.data.action !== 'apply' || ctx.data.confirmed !== true || !Number.isSafeInteger(ctx.data.expectedRevision) ||
        ctx.data.expectedRevision < 0 || !Number.isSafeInteger(ctx.data.expectedChainRevision) || ctx.data.expectedChainRevision < 0 ||
        typeof ctx.data.expectedChainHead !== 'string' || !/^[a-f0-9]{64}$/.test(ctx.data.expectedChainHead) ||
        typeof ctx.data.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(ctx.data.fingerprint) ||
        !ctx.data.entry || typeof ctx.data.entry !== 'object' || Array.isArray(ctx.data.entry)) {
      throw new PublicError('备份比较证据应用参数无效');
    }
    const request = parseBackupComparisonRequest({ left: ctx.data.left, right: ctx.data.right });
    if (!ctx.env.CLOUD?.applyBackupComparisonEvidence) return fail('备份比较证据需要云端协调器', 503);
    let report: Awaited<ReturnType<typeof compareBackups>>;
    try { report = await compareBackups(ctx.env, request.left, request.right); }
    catch (error) {
      if (error instanceof PublicError && error.message.includes('完整性校验')) return fail(error.message, 503);
      throw error;
    }
    if (!report) return fail('备份不存在', 404);
    try {
      const result = await ctx.env.CLOUD.applyBackupComparisonEvidence(report, { action: ctx.data.action,
        confirmed: ctx.data.confirmed, expectedRevision: ctx.data.expectedRevision,
        expectedChainRevision: ctx.data.expectedChainRevision, expectedChainHead: ctx.data.expectedChainHead,
        fingerprint: ctx.data.fingerprint, entry: ctx.data.entry });
      return ok({ applied: true, ...result });
    } catch (error) {
      if (!(error instanceof PublicError)) throw error;
      if (error.message.includes('版本冲突') || error.message.includes('预览已变更')) return fail(error.message, 409);
      if (error.message.includes('状态损坏') || error.message.includes('存储损坏') || error.message.includes('容量超限')) {
        return fail(error.message, 503);
      }
      throw error;
    }
  },
  'GET /api/backups/compare/evidence': async ctx => {
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    const params = new URLSearchParams(ctx.url.searchParams);
    const formatValues = params.getAll('format');
    if (formatValues.length > 1 || formatValues.some(format => !['json', 'ndjson', 'csv'].includes(format))) {
      throw new PublicError('备份比较证据查询参数无效');
    }
    params.delete('format');
    const query = parseBackupComparisonEvidenceQuery(params);
    if (!ctx.env.CLOUD?.backupComparisonEvidence) return fail('备份比较证据需要云端协调器', 503);
    try {
      if (!formatValues.length) return ok({ ...await ctx.env.CLOUD.backupComparisonEvidence(query) });
      if (!ctx.env.CLOUD.downloadBackupComparisonEvidence) return fail('备份比较证据下载需要云端协调器', 503);
      const result = await ctx.env.CLOUD.downloadBackupComparisonEvidence(query, formatValues[0] as 'json' | 'ndjson' | 'csv');
      const response = textResponse(ctx, result.text, result.contentType, result.filename, true);
      response.headers.set('X-Subhub-Backup-Comparison-Evidence-SHA256', result.sha256);
      response.headers.set('X-Subhub-Backup-Comparison-Evidence-Bytes', String(result.bytes));
      response.headers.set('X-Subhub-Backup-Comparison-Evidence-Sequence', String(result.sequence));
      return response;
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('状态损坏')) return fail(error.message, 503);
      if (error instanceof PublicError && error.message.includes('序号不存在')) return fail(error.message, 404);
      throw error;
    }
  },
  'GET /api/backups/compare/evidence/verify': async ctx => {
    if (ctx.url.search) throw new PublicError('备份比较证据完整性查询不接受参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.backupComparisonEvidenceIntegrity) return fail('备份比较证据校验需要云端协调器', 503);
    return ok({ ...await ctx.env.CLOUD.backupComparisonEvidenceIntegrity() });
  },
  'GET /api/backups/compare/evidence/attestation': async ctx => {
    if (ctx.url.search) throw new PublicError('备份比较证据验证包导出不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.CLOUD?.downloadBackupComparisonEvidenceAttestation) return fail('备份比较证据验证包需要云端协调器', 503);
    try {
      const attachment = await ctx.env.CLOUD.downloadBackupComparisonEvidenceAttestation();
      const attestation = ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS
        ? await signBackupComparisonEvidenceAttestation(attachment.attestation, ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS)
        : attachment.attestation;
      const text = attestation.signature ? JSON.stringify(attestation) + '\n' : attachment.text;
      const bytes = textEncoder.encode(text).byteLength;
      if (bytes > BACKUP_COMPARISON_EVIDENCE_LIMITS.outputBytes) return fail('备份比较证据验证包超出大小限制', 503);
      const response = textResponse(ctx, text, 'application/json; charset=utf-8',
        'subhub-backup-comparison-evidence-attestation.json', true);
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-SHA256', await sha256(text));
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-Bytes', String(bytes));
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-Sequence', String(attachment.sequence));
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-Head', attachment.head);
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-Integrity', attachment.integrity);
      response.headers.set('X-Subhub-Backup-Comparison-Attestation-Authenticity', attestation.signature ? 'signed' : 'unsigned_legacy');
      return response;
    } catch (error) {
      if (error instanceof PublicError) return fail(/状态损坏|容量超限|大小限制/u.test(error.message)
        ? error.message : '备份比较证据签名配置无效或签名失败', 503);
      throw error;
    }
  },
  'GET /api/backups/compare/evidence/attestation/keys': async ctx => {
    if (ctx.url.search) throw new PublicError('备份比较证据签名密钥查询不接受参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (!ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS) return ok({ configured: false, manifest: null });
    try {
      return ok({ configured: true, manifest: await backupComparisonEvidenceSigningKeyManifest(
        ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS) });
    } catch (error) {
      if (error instanceof PublicError) return fail('备份比较证据签名配置无效', 503);
      throw error;
    }
  },
  'POST /api/backups/compare/evidence/attestation/verify': async ctx => {
    if (ctx.url.search) throw new PublicError('备份比较证据验证包校验不接受查询参数');
    if (ctx.session?.role !== 'admin') return fail(ctx.session ? '需要管理员权限' : '请先登录', ctx.session ? 403 : 401);
    if (Object.keys(ctx.data).length !== 1 || !Object.hasOwn(ctx.data, 'attestation')) {
      throw new PublicError('备份比较证据验证包校验参数无效');
    }
    if (!ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS) {
      return ok({ ...await verifyBackupComparisonEvidenceAttestationWithoutManifest(ctx.data.attestation) });
    }
    try {
      const manifest = await backupComparisonEvidenceSigningKeyManifest(ctx.env.BACKUP_COMPARISON_EVIDENCE_SIGNING_KEYS);
      return ok({ ...await verifyBackupComparisonEvidenceAttestationWithManifest(ctx.data.attestation, manifest) });
    } catch (error) {
      if (error instanceof PublicError) return fail('备份比较证据签名配置无效', 503);
      throw error;
    }
  },
  'POST /api/backups/refresh': async ctx => {
    if (ctx.url.search) throw new PublicError('备份刷新不接受查询参数');
    if (Object.keys(ctx.data).length !== 1 || ctx.data.confirmed !== true) throw new PublicError('必须明确确认备份刷新');
    const refreshed = await saveAutoBackup(ctx.env);
    return ok({ refreshed: refreshed.changed, name: refreshed.name });
  },
  'POST /api/backups/recovery-plan': previewRequest(buildRecoveryPlan),
  'POST /api/backups/restore-preview': async ctx => {
    const { name } = ctx.data;
    if (ctx.url.search || Object.keys(ctx.data).length !== 1 || typeof name !== 'string' || !/^subhub-[\w-]{1,128}\.json$/.test(name)) {
      throw new PublicError('恢复预检参数无效');
    }
    const preview = await previewStoredBackupRestore(ctx.env, name);
    return preview ? ok(preview) : fail('备份不存在', 404);
  },
  'POST /api/backups/restore': async ctx => {
    if (ctx.url.search || Object.keys(ctx.data).length !== 4 || typeof ctx.data.name !== 'string' ||
        !/^subhub-[\w-]{1,128}\.json$/.test(ctx.data.name)) throw new PublicError('恢复预检确认参数无效');
    let result: Awaited<ReturnType<typeof restoreStoredBackup>>;
    try {
      result = await restoreStoredBackup(ctx.env, ctx.data.name,
        { confirmed: ctx.data.confirmed, expectedSha256: ctx.data.expectedSha256,
          expectedTargetSha256: ctx.data.expectedTargetSha256 },
        tokenIds => ctx.env.CLOUD?.resetTokenPermissionTiers?.(tokenIds));
    } catch (error) {
      if (error instanceof PublicError && error.message.includes('目标数据已变化')) return fail(error.message, 409);
      throw error;
    }
    return ok(result);
  },
  'GET /api/backups/download': async ctx => {
    const names = ctx.url.searchParams.getAll('name');
    if (names.length > 1) throw new PublicError('备份名称参数无效');
    const name = names[0] || '';
    if (!/^subhub-[\w-]+\.json$/.test(name)) return fail('备份名称无效');
    const backup = await readVerifiedBackup(ctx.env, name);
    if (!backup) return fail('备份不存在', 404);
    const response = textResponse(ctx, backup.body, 'application/json', name, true);
    response.headers.set('X-Backup-Integrity', backup.integrity);
    return response;
  },
  'POST /api/backups/delete': async ctx => {
    const name = str(ctx.data.name);
    const result = await deleteBackupIfUnprotected(ctx.env.DB, name);
    if (result.deleted) return ok({ deleted: name });
    if (result.reason === 'protected') return fail('备份仍在保护期内，先显式释放保护再删除', 409);
    return fail('备份不存在', 404);
  },
  'GET /api/clash/status': async ctx => ok(await clashStatus(ctx.env)),
  'POST /api/clash/sync': async ctx => ok(await syncClash(ctx.env)),
  'POST /api/sample/load': async ctx => {
    const pairs = ['HK', 'JP', 'SG', 'US'].map((country, i) => ({ name: countryLabel(country)[1] + ' 示例 ' + (i + 1),
      detail: { type: 'trojan', server: `${country.toLowerCase()}.example.invalid`, port: 443, password: 'example-only', tls: true, udp: true } }));
    const result = await insertNodes(ctx.env, pairs, 'sample'); return ok({ added: result.added, skipped: result.skipped, errors: [] });
  },
};

export async function exportResponse(ctx: Context, target: string, conditional = false, allowReadyOnly = false) {
  target = ['singbox', 'base64', 'links'].includes(target) ? target : 'clash';
  const downloadValues = ctx.url.searchParams.getAll('download');
  if (downloadValues.length > 1) throw new PublicError('下载选项参数无效');
  const readyOnlyValues = ctx.url.searchParams.getAll('readyOnly');
  if (!allowReadyOnly && readyOnlyValues.length || readyOnlyValues.length > 1 ||
      readyOnlyValues.length && readyOnlyValues[0] !== '1') throw new PublicError('无损导出筛选参数无效');
  const readyOnly = allowReadyOnly && readyOnlyValues[0] === '1';
  const hints = conditional ? parseDistributionOrderHints(ctx.url) : { region: null, carrier: null };
  const hinted = Boolean(hints.region || hints.carrier);
  const load = async () => {
  const st = await getSettings(ctx.env), inventory = await exportNodes(ctx.env);
  const policy = ctx.env.CLOUD?.distributionOrder?.();
  const groups = ctx.env.CLOUD?.smartGroups?.();
  const template = ctx.env.CLOUD?.exportTemplate?.();
  const grouped = selectExportNodes(inventory, target as ExportTemplateTarget, st, template, groups);
  const selectedNodes = policy && hinted ? orderDistributionNodes(grouped, policy, hints) : grouped;
  const readiness = readyOnly ? filterExportReadyNodes(selectedNodes, target as 'clash' | 'singbox' | 'links' | 'base64') : null;
  const nodes = readiness?.nodes ?? selectedNodes;
  const text = serializeExport(nodes, target as ExportTemplateTarget, st, { clashDownload: target === 'clash' });
  const trafficRows = (await ctx.env.DB.prepare('SELECT traffic FROM subscriptions LIMIT 500').all<{ traffic: string }>()).results
    .map(row => { try { return JSON.parse(row.traffic || '{}'); } catch { return null; } });
  const userinfo = aggregateSubscriptionUserinfo(trafficRows);
  return { userinfo, text, etag: '"' + await sha256(target + '\n' + (readyOnly ? 'ready-only\n' : '') + (userinfo || '') + '\n' + text) + '"',
    bytes: textEncoder.encode(text).byteLength, excluded: readiness?.excluded ?? null };
  };
  const representation = ctx.env.CLOUD && !hinted ? await ctx.env.CLOUD.memo('export-' + target + (readyOnly ? ':ready-only' : ''), 300_000, load) : await load();
  const kind = target === 'singbox' ? ['application/json', 'subhub-singbox.json'] : target === 'clash'
    ? ['text/yaml', 'subhub-clash.yaml'] : ['text/plain', target === 'base64' ? 'subhub-base64.txt' : 'subhub-links.txt'];
  const response = textResponse(ctx, representation.text, kind[0], kind[1], downloadValues[0] === '1');
  response.headers.set('ETag', representation.etag);
  response.headers.set('Content-Length', String(representation.bytes));
  if (readyOnly && representation.excluded) {
    response.headers.set('X-Subhub-Export-Selection', 'ready-only');
    response.headers.set('X-Subhub-Export-Excluded', JSON.stringify(representation.excluded));
  }
  if (target === 'clash') response.headers.set('profile-update-interval', '6');
  response.headers.set('profile-title', profileTitleHeader('WZ PROXY 订阅管家'));
  if (representation.userinfo) response.headers.set('subscription-userinfo', representation.userinfo);
  if (conditional && (!(target === 'links' || target === 'base64') || representation.bytes > 0) &&
      matchesSubscriptionETag(ctx.request.headers.get('If-None-Match'), representation.etag)) {
    const headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return new Response(null, { status: 304, headers });
  }
  return response;
}

export async function subscriptionResponse(ctx: Context) {
  const record = ctx.env.CLOUD?.recordDistributionOutcome;
  try {
  const token = ctx.url.pathname.slice(5);
  const denied = await ctx.env.CLOUD?.subscriptionDownload?.('request:' + token, false);
  if (denied) return denied;
  if (isSignedSubscriptionRequest(ctx.url)) {
    const claims = await verifySignedSubscription(ctx.env.SESSION_SECRET, token, ctx.url);
    if (!claims || !ctx.env.CLOUD?.isSignedLinkActive?.(claims)) {
      record?.('denied'); return fail('签名订阅无效或已过期', 403);
    }
  }
  if (!/^uk-[a-f0-9]{48}$/.test(token) && !/^sk-[\w-]{16,128}$/.test(token)) {
    record?.('denied'); return fail('无效的订阅密钥', 403);
  }
  let row: { id?: string; user_id?: string } | null = null;
  if (/^uk-[a-f0-9]{48}$/.test(token)) {
    // Authorization must be checked before serving any shared export cache.
    const access = await ctx.env.DB.prepare(`SELECT s.user_id FROM user_subscriptions s JOIN users u ON u.id=s.user_id
      WHERE s.token=? AND s.status='approved' AND u.role='user'`).bind(token).first<{ user_id: string }>();
    row = access;
    if (access && ctx.env.CLOUD?.subscriptionDownload) {
      // Token admission already counted this request against the global limit.
      const denied = await ctx.env.CLOUD.subscriptionDownload('user:' + access.user_id, false, false);
      if (denied) return denied;
    }
  } else if (/^sk-[\w-]{16,128}$/.test(token)) {
    row = await ctx.env.DB.prepare('SELECT id FROM tokens WHERE token=?').bind(token).first<{ id: string }>();
    if (row) await ctx.env.CLOUD?.recordSubscriptionDownload?.(row.id!);
  }
  if (!row) { record?.('denied'); return fail('无效的订阅密钥', 403); }
  const target = subscriptionTarget(ctx.url, ctx.request.headers.get('User-Agent'));
  if (token.startsWith('sk-') && row.id && !canTokenReadTarget(ctx.env.CLOUD?.tokenPermissionTier?.(row.id) || 'full', target)) {
    record?.('denied'); return fail('订阅密钥权限不允许所选格式', 403);
  }
  await ensureIdentity(ctx.env);
  const response = await exportResponse(ctx, target, true);
  if ((target === 'links' || target === 'base64') && response.headers.get('Content-Length') === '0') {
    record?.('failed', target, { bytes: 0, notModified: false });
    return fail('没有可导出的节点', 409);
  }
  response.headers.set('Vary', 'User-Agent');
  record?.('served', target, { bytes: response.status === 304 ? 0 : Number(response.headers.get('Content-Length')),
    notModified: response.status === 304 });
  return response;
  } catch (error) { record?.('failed'); throw error; }
}

// Coordinate mutations across Worker isolates, including imports, restores and Cron.
// Health progress uses its own lease and checks the active job in every write.
const unlockedPosts = new Set(['POST /api/nodes/tag-rules', 'POST /api/audit/alerts/policy', 'POST /api/audit/filter-presets',
  'POST /api/subs/sync/circuit/repair',
  'POST /api/audit/export-templates', 'POST /api/audit/export-templates/rollback', 'POST /api/audit/retention-policy',
  'POST /api/audit/retention-policy/audit/repair', 'POST /api/audit/export/verify/batch',
  'POST /api/audit/export/signature/verify', 'POST /api/rate-limits/report',
  'POST /api/rate-limits/alerts/report-subscriptions',
  'POST /api/rate-limits/alerts/report-subscriptions/retry-policy',
  'POST /api/rate-limits/alerts/report-groups/permissions',
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/retry',
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/discard',
  'POST /api/audit/export/signature/rotation-notices/ack',
  'POST /api/health/scores/snapshot-delta-alerts', 'POST /api/health/scores/snapshot-delta-alerts/evaluate',
  'POST /api/health/alerts/inbox/actions',
  'POST /api/nodes/import/statistics/prune',
  'POST /api/audit/trends/profiles', 'POST /api/audit/trends/profiles/comparisons', 'POST /api/audit/trends/profiles/import/preview',
  'POST /api/health/report/profiles',
  'POST /api/audit/filter-presets/restore',
  'POST /api/audit/filter-presets/import', 'POST /api/audit/filter-presets/shares',
  'POST /api/audit/filter-presets/shares/update',
  'POST /api/audit/filter-presets/shares/revoke', 'POST /api/audit/filter-presets/shares/redeem',
  'POST /api/distribution/template', 'POST /api/config/rollback',
  'POST /api/export/validation-rules', 'POST /api/nodes/preview-import', 'POST /api/health/advance', 'POST /api/subs/preflight',
  'POST /api/export/profiles/migrate', 'POST /api/export/profiles/negotiate',
  'POST /api/export/validate', 'POST /api/export/plans', 'POST /api/export/plans/execute', 'POST /api/export/plans/history/prune',
  'POST /api/export/plans/history/retention-profiles', 'POST /api/export/plans/history/retention-evaluations/run',
  'POST /api/export/plans/history/retention-profiles/rollback',
  'POST /api/export/plans/history/retention-profiles/integrity',
  'POST /api/export/plans/history/retention-alerts/batch', 'POST /api/export/plans/history/retention-alerts/rollback-preview',
  'POST /api/export/plans/history/retention-alert-strategies',
  'POST /api/export/plans/history/retention-alert-strategies/preview',
  'POST /api/export/plans/history/retention-alert-strategies/apply',
  'POST /api/export/plans/history/retention-integrity/scheduler',
  'POST /api/export/plans/history/retention-integrity/run',
  'POST /api/export/plans/history/retention-integrity/recover',
  'POST /api/subs/failover/preview', 'POST /api/alerts/channels/preview',
  'POST /api/backups/recovery-plan', 'POST /api/nodes/pool-fairness', 'POST /api/alerts/dedup/preview',
  'POST /api/backups/restore-preview', 'POST /api/subs/sla/preview',
  'POST /api/health/alerts/preview',
  'POST /api/health/alert-subscriptions',
  'POST /api/health/scores/snapshot-retention',
  'POST /api/distribution/groups',
  'POST /api/subs/sync/staged', 'POST /api/subs/sync/staged/cancel', 'POST /api/distribution/order', 'POST /api/retention',
  'POST /api/health/scores/snapshot',
  'POST /api/health/probe-fairness/emergency-recovery',
  'POST /api/health/probe-fairness/emergency-recovery/review',
  'POST /api/subs/changes/redrive-budget/subscriptions',
  'POST /api/subs/labels', 'POST /api/health/regional',
  'POST /api/subscriptions/signed-link', 'POST /api/subscriptions/signed-link/revoke', 'POST /api/ops/consistency-repair',
  'POST /api/nodes/failed-cleanup', 'POST /api/ops/capacity-alerts',
  'POST /api/ops/capacity-alerts/idempotency/cleanup',
  'POST /api/subs/changes/dead-letters/replay', 'POST /api/subs/changes/dead-letters/discard']);
export const apiRoutes: Record<string, Handler> = Object.fromEntries(Object.entries(routes).map(([key, handler]) =>
  [key, key.startsWith('POST ') && !unlockedPosts.has(key) ? (ctx: Context) => withDataLock(ctx.env, async leaseToken => {
    const previous = ctx.dataWriteLeaseToken;
    ctx.dataWriteLeaseToken = leaseToken || undefined;
    try { return await handler(ctx); } finally { ctx.dataWriteLeaseToken = previous; }
  },
    key === 'POST /api/subs/sync' || key === 'POST /api/subs/sync/preview' || key === 'POST /api/nodes/import') : handler]));
