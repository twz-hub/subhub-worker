import { PublicError, validCalendarDate } from './util';

export const AUDIT_MAX_ENTRIES = 200;
export const AUDIT_RETENTION_MS = 7 * 86_400_000;
const actions = new Set([
  'POST /api/nodes/tag-rules', 'POST /api/audit/alerts/policy',
  'POST /api/audit/filter-presets', 'POST /api/audit/filter-presets/import', 'GET /api/audit/filter-presets/export',
  'POST /api/audit/trends/profiles',
  'POST /api/audit/trends/profiles/comparisons',
  'POST /api/health/report/profiles',
  'POST /api/distribution/template', 'POST /api/config/rollback',
  'POST /api/distribution/groups',
  'POST /api/nodes/import', 'POST /api/nodes/import/statistics/prune', 'POST /api/nodes/delete', 'POST /api/nodes/clear', 'POST /api/nodes/test',
  'POST /api/nodes/rename', 'POST /api/nodes/set-group', 'POST /api/nodes/batch-group', 'POST /api/nodes/batch-disable',
  'POST /api/nodes/toggle-pin', 'POST /api/nodes/pin', 'POST /api/nodes/toggle-disable',
  'POST /api/subs/sync', 'POST /api/subs/sync/preview', 'POST /api/subs/update', 'POST /api/subs/delete', 'POST /api/settings',
  'POST /api/tokens/create', 'POST /api/tokens/delete', 'POST /api/restore', 'POST /api/backups/restore', 'POST /api/backups/delete', 'POST /api/backups/refresh',
  'POST /api/clash/sync', 'POST /api/sample/load', 'POST /api/users/create', 'POST /api/users/password',
  'POST /api/users/delete', 'POST /api/users/wipe', 'POST /api/security/revoke-sessions',
  'POST /api/subscription-requests/review', 'GET /api/subscription-requests/history',
  'POST /api/my/subscription/request', 'POST /api/my/subscription/rotate',
  'POST /api/subscriptions/signed-link', 'POST /api/subscriptions/signed-link/revoke',
  'POST /api/subscriptions/signed-link/revoke-token',
  'POST /api/me/password', 'POST /api/me/sessions/revoke-all', 'GET /api/backup', 'GET /api/backups/download',
  'GET /api/backups',
  'POST /api/subs/labels', 'POST /api/subs/governance', 'POST /api/health/regional',
  'POST /api/ops/consistency-repair',
  'GET /api/backups/protections', 'POST /api/backups/protections',
  'POST /api/nodes/failed-cleanup',
  'ALARM /api/retention',
  'POST /api/backups/recovery-drill',
  'GET /api/backups/recovery-drill/events',
  'POST /api/backups/compare/evidence/apply', 'GET /api/backups/compare/evidence',
  'GET /api/backups/compare/evidence/verify',
  'GET /api/backups/compare/evidence/attestation', 'GET /api/backups/compare/evidence/attestation/keys',
  'POST /api/backups/compare/evidence/attestation/verify',
  'POST /api/health/alerts/inbox/actions',
  'GET /api/health/alerts/inbox/export', 'GET /api/health/alerts/inbox/audit', 'GET /api/health/alerts/inbox/audit/export',
  'GET /api/health/alerts/inbox/integrity',
  'POST /api/ops/observability',
  'POST /api/health/scores/snapshot', 'POST /api/me/sessions/revoke',
  'POST /api/health/scores/snapshot-retention', 'POST /api/health/alert-subscriptions',
  'GET /api/health/alert-subscriptions/audit/export', 'GET /api/audit/retention-policy/audit/export',
  'GET /api/audit/export-templates/audit/export', 'GET /api/rate-limits/report/export',
  'POST /api/distribution/order', 'POST /api/retention',
  'POST /api/subs/sync/staged', 'POST /api/subs/sync/staged/cancel', 'POST /api/subs/sync/circuit/repair',
  'GET /api/subs/sync/staged/history/export', 'GET /api/subs/sync/history/export', 'GET /api/audit/export',
  'POST /api/audit/filter-presets/shares', 'POST /api/audit/filter-presets/shares/revoke',
  'POST /api/audit/filter-presets/shares/update', 'POST /api/audit/filter-presets/shares/redeem',
  'GET /api/export/validation-rules/audit', 'POST /api/export/validation-rules',
  'POST /api/export/plans/execute',
  'POST /api/export/plans/history/prune',
  'POST /api/export/plans/history/retention-profiles',
  'POST /api/export/plans/history/retention-profiles/rollback',
  'GET /api/export/plans/history/retention-profiles/export',
  'POST /api/export/plans/history/retention-profiles/import',
  'POST /api/export/plans/history/retention-alerts/batch',
  'POST /api/export/plans/history/retention-alert-strategies',
  'POST /api/export/plans/history/retention-alert-strategies/apply',
  'POST /api/export/plans/history/retention-integrity/scheduler',
  'POST /api/export/plans/history/retention-integrity/run',
  'GET /api/export/plans/history/retention-integrity/history/download',
  'POST /api/export/plans/history/retention-integrity/recover',
  'POST /api/export/plans/history/retention-evaluations/run',
  'POST /api/ops/capacity-alerts',
  'POST /api/ops/capacity-alerts/idempotency/cleanup',
  'POST /api/health/probe-fairness/emergency-recovery',
  'POST /api/health/probe-fairness/emergency-recovery/review',
  'ALARM /api/health/probe-fairness/emergency-recovery/review',
  'POST /api/audit/export-templates', 'POST /api/audit/export-templates/rollback', 'GET /api/audit/export-templates/execute',
  'GET /api/audit/export/integrity-report', 'POST /api/audit/export/signature/rotation-notices/ack',
  'POST /api/rate-limits/alerts/report-groups/permissions',
  'POST /api/rate-limits/alerts/report-subscriptions/retry-policy',
  'POST /api/rate-limits/alerts/report-subscriptions',
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/retry',
  'POST /api/rate-limits/alerts/report-subscriptions/dead-letters/discard',
  'POST /api/audit/retention-policy/audit/repair', 'POST /api/rate-limits/report',
  'POST /api/health/scores/snapshot-delta-alerts', 'POST /api/health/scores/snapshot-delta-alerts/evaluate',
  'POST /api/rate-limits/alerts',
  'GET /api/audit/alerts/history/export', 'POST /api/audit/retention-policy',
  'POST /api/subs/changes/redrive-budget/subscriptions',
  'GET /api/export/profiles/audit/archive/export',
  'POST /api/subs/changes/dead-letters/replay', 'POST /api/subs/changes/dead-letters/discard',
  'POST /api/audit/filter-presets/restore',
]);
const readOnlyPostActions = new Set(['POST /api/backups/compare/evidence/attestation/verify']);

export interface AdminAuditEvent { action: string; status: number }
export interface AuditEntry extends AdminAuditEvent {
  id: number; at: string; actor: 'admin'; outcome: 'success' | 'rejected' | 'failed';
}
export interface AuditLogState { version: 1; sequence: number; entries: AuditEntry[] }
export function isAuditedAction(action: string): boolean { return actions.has(action); }
export function isAuditedActionPrefix(prefix: string): boolean {
  return [...actions].some(action => action.startsWith(prefix));
}

export const AUDIT_COVERAGE_VERSION = 1 as const;

export function auditActionCoverage(nowMs = Date.now()) {
  const entries = [...actions].sort().map(action => {
    const method = action.slice(0, action.indexOf(' '));
    const kind = method === 'POST' && !readOnlyPostActions.has(action) || method === 'ALARM'
      ? 'mutation' as const : 'read' as const;
    return { action, method, kind, records: 'admin_session_only' as const,
      payload: 'fixed_action_status_only' as const };
  });
  const mutationActions = entries.filter(entry => entry.kind === 'mutation');
  return {
    version: AUDIT_COVERAGE_VERSION,
    scope: 'admin_audit_action_coverage' as const,
    generatedAt: new Date(nowMs).toISOString(),
    totalActions: entries.length,
    mutationActions: mutationActions.length,
    readActions: entries.length - mutationActions.length,
    guarantees: {
      statusRecordedOnSuccessAndFailure: true,
      queryAndRequestBodyExcluded: true,
      aliasesShareCanonicalAction: true,
      rateLimitDenialsCanBeRecorded: true,
      retention: { maxEntries: AUDIT_MAX_ENTRIES, maxAgeDays: AUDIT_RETENTION_MS / 86_400_000 },
    },
    actions: entries,
  };
}
const validStatus = (status: unknown): status is number => Number.isInteger(status) && Number(status) >= 100 && Number(status) <= 599;
const outcome = (status: number) => status < 400 ? 'success' as const : status < 500 ? 'rejected' as const : 'failed' as const;

export function normalizeAuditLog(input: unknown, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS): AuditLogState {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const entries: AuditEntry[] = [];
  let sequence = Number.isSafeInteger(raw.sequence) && Number(raw.sequence) >= 0 ? Number(raw.sequence) : 0;
  if (raw.version === 1 && Array.isArray(raw.entries)) for (const value of raw.entries.slice(-AUDIT_MAX_ENTRIES)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>, at = typeof entry.at === 'string' && validCalendarDate(entry.at) ? Date.parse(entry.at) : NaN;
    if (!Number.isSafeInteger(entry.id) || Number(entry.id) < 1 || entries.some(previous => previous.id === entry.id) ||
        typeof entry.action !== 'string' || !actions.has(entry.action) || !validStatus(entry.status) ||
        !Number.isFinite(at) || at > nowMs || at <= nowMs - retentionMs) continue;
    entries.push({ id: Number(entry.id), at: new Date(at).toISOString(), action: entry.action, status: entry.status,
      actor: 'admin', outcome: outcome(entry.status) });
    sequence = Math.max(sequence, Number(entry.id));
  }
  entries.sort((first, second) => first.id - second.id);
  return { version: 1, sequence, entries };
}

export function appendAuditLog(input: unknown, event: AdminAuditEvent, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS): AuditLogState {
  const state = normalizeAuditLog(input, nowMs, retentionMs);
  if (!actions.has(event.action) || !validStatus(event.status) || state.sequence >= Number.MAX_SAFE_INTEGER) return state;
  state.sequence++;
  state.entries.push({ id: state.sequence, at: new Date(nowMs).toISOString(), actor: 'admin',
    action: event.action, status: event.status, outcome: outcome(event.status) });
  state.entries = state.entries.slice(-AUDIT_MAX_ENTRIES);
  return state;
}

export function auditActionCounts(entries: AuditEntry[]) {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.action, (counts.get(entry.action) ?? 0) + 1);
  return [...counts].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
    .map(([action, count]) => ({ action, count }));
}

type FailureRun = { count: number; from: string; through: string };
type FailureRuns = { current: FailureRun | null; longest: FailureRun | null };
type TimedFailureRun = { count: number; from: string; through: string; elapsedMs: number };
type TimedFailureRuns = { current: TimedFailureRun | null; longest: TimedFailureRun | null };

function trackFailureRun(runs: FailureRuns, entry: AuditEntry) {
  if (entry.outcome !== 'failed') {
    runs.current = null;
    return;
  }
  runs.current = { count: (runs.current?.count ?? 0) + 1, from: runs.current?.from ?? entry.at, through: entry.at };
  if (!runs.longest || runs.current.count > runs.longest.count) runs.longest = runs.current;
}

function trackTimedFailureRun(runs: TimedFailureRuns, entry: AuditEntry) {
  if (entry.outcome !== 'failed') {
    runs.current = null;
    return;
  }
  const current = runs.current ??= { count: 0, from: entry.at, through: entry.at, elapsedMs: 0 };
  current.count++;
  const at = Date.parse(entry.at);
  if (at < Date.parse(current.from)) current.from = entry.at;
  if (at > Date.parse(current.through)) current.through = entry.at;
  current.elapsedMs = Date.parse(current.through) - Date.parse(current.from);
  if (!runs.longest || current.elapsedMs > runs.longest.elapsedMs) runs.longest = current;
}

export function summarizeAuditEntries(entries: AuditEntry[]) {
  const byStatus = new Map<number, number>();
  const byOutcome = { success: 0, rejected: 0, failed: 0 };
  const byAction = new Map<string, { outcomes: typeof byOutcome; runs: FailureRuns; timedRuns: TimedFailureRuns;
    followedBySuccess: number; followedByRejection: number }>();
  const byUtcDay = new Map<string, { count: number; byOutcome: typeof byOutcome }>();
  const runs: FailureRuns = { current: null, longest: null };
  for (const entry of entries) {
    byStatus.set(entry.status, (byStatus.get(entry.status) || 0) + 1);
    byOutcome[entry.outcome]++;
    const actionStats = byAction.get(entry.action) ?? {
      outcomes: { success: 0, rejected: 0, failed: 0 }, runs: { current: null, longest: null },
      timedRuns: { current: null, longest: null },
      followedBySuccess: 0, followedByRejection: 0,
    };
    actionStats.outcomes[entry.outcome]++;
    if (actionStats.runs.current) {
      if (entry.outcome === 'success') actionStats.followedBySuccess++;
      if (entry.outcome === 'rejected') actionStats.followedByRejection++;
    }
    trackFailureRun(actionStats.runs, entry);
    trackTimedFailureRun(actionStats.timedRuns, entry);
    trackFailureRun(runs, entry);
    byAction.set(entry.action, actionStats);
    const day = entry.at.slice(0, 10);
    const daily = byUtcDay.get(day) || { count: 0, byOutcome: { success: 0, rejected: 0, failed: 0 } };
    daily.count++;
    daily.byOutcome[entry.outcome]++;
    byUtcDay.set(day, daily);
  }
  const sortedActions = [...byAction].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0);
  const byActionOutcome = sortedActions.map(([action, { outcomes }]) =>
    ({ action, ...outcomes, total: outcomes.success + outcomes.rejected + outcomes.failed }));
  return {
    byAction: byActionOutcome.map(({ action, total }) => ({ action, count: total })),
    byActionOutcome,
    byStatus: [...byStatus.entries()].sort(([first], [second]) => first - second)
      .map(([status, count]) => ({ status, count })),
    byOutcome,
    byUtcDay: [...byUtcDay.entries()].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
      .map(([day, totals]) => ({ day, ...totals })),
    longestFailureRun: runs.longest,
    longestFailureRunByAction: sortedActions.flatMap(([action, stats]) =>
      stats.runs.longest ? [{ action, ...stats.runs.longest }] : []),
    longestFailureRunElapsedByAction: sortedActions.flatMap(([action, stats]) =>
      stats.timedRuns.longest ? [{ action, ...stats.timedRuns.longest }] : []),
    failureRunOutcomesByAction: sortedActions.flatMap(([action, stats]) => stats.runs.longest ? [{ action,
      followedBySuccess: stats.followedBySuccess, followedByRejection: stats.followedByRejection,
      trailing: stats.runs.current }] : []),
  };
}

export function auditTimeRange(since: string | null, until: string | null, nowMs: number, invalid: () => PublicError) {
  const parseBound = (text: string | null) => {
    if (text === null) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text)) throw invalid();
    const timestamp = Date.parse(text);
    if (!Number.isFinite(timestamp) || timestamp > nowMs || new Date(timestamp).toISOString() !== text) throw invalid();
    return timestamp;
  };
  const sinceMs = parseBound(since), untilMs = parseBound(until);
  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs) throw invalid();
  return { sinceMs, untilMs };
}

export function selectAuditEntries(input: unknown, url: URL, nowMs: number, mode: 'page' | 'export', retentionMs = AUDIT_RETENTION_MS) {
  const invalid = () => new PublicError(mode === 'page' ? '审计查询参数无效' : '审计导出参数无效');
  const allowed = new Set(['since', 'until', 'action', 'actions', 'actionPrefix', 'outcome', 'outcomes', 'status', 'statuses',
    'statusClass', 'method', 'idFrom', 'idThrough', 'gap', 'gapMinMissing', 'gapMaxMissing',
    'failureRunMin', 'failureRunMax',
    ...(mode === 'page' ? ['limit', 'before', 'after', 'around'] : ['format', 'expiring', 'scope'])]);
  url.searchParams.forEach((_value, key) => {
    if (!allowed.delete(key)) throw invalid();
  });
  const since = url.searchParams.get('since'), until = url.searchParams.get('until');
  const action = url.searchParams.get('action'), actionsText = url.searchParams.get('actions');
  const actionPrefix = url.searchParams.get('actionPrefix'), outcome = url.searchParams.get('outcome');
  const outcomesText = url.searchParams.get('outcomes');
  const statusText = url.searchParams.get('status');
  const status = statusText === null ? null : /^(?:[1-5]\d\d)$/.test(statusText) ? Number(statusText) : null;
  const statusesText = url.searchParams.get('statuses');
  const statusClass = url.searchParams.get('statusClass');
  const method = url.searchParams.get('method');
  const gap = url.searchParams.get('gap');
  if (gap !== null && !['before', 'after', 'either'].includes(gap)) throw invalid();
  const expiring = mode === 'export' ? url.searchParams.get('expiring') : null;
  if (expiring !== null && expiring !== '24h') throw invalid();
  const parseIdBound = (value: string | null) => {
    if (value === null) return null;
    if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid();
    return Number(value);
  };
  const idFrom = parseIdBound(url.searchParams.get('idFrom'));
  const idThrough = parseIdBound(url.searchParams.get('idThrough'));
  const gapMinMissing = parseIdBound(url.searchParams.get('gapMinMissing'));
  const gapMaxMissing = parseIdBound(url.searchParams.get('gapMaxMissing'));
  const failureRunMinText = url.searchParams.get('failureRunMin');
  const failureRunMaxText = url.searchParams.get('failureRunMax');
  const failureRunMin = failureRunMinText === null ? null : /^(?:[1-9]|[1-9]\d|1\d\d|200)$/.test(failureRunMinText)
    ? Number(failureRunMinText) : null;
  const failureRunMax = failureRunMaxText === null ? null : /^(?:[1-9]|[1-9]\d|1\d\d|200)$/.test(failureRunMaxText)
    ? Number(failureRunMaxText) : null;
  if ((gapMinMissing !== null || gapMaxMissing !== null) && gap === null ||
      gapMinMissing !== null && gapMaxMissing !== null && gapMinMissing > gapMaxMissing ||
      failureRunMinText !== null && failureRunMin === null || failureRunMaxText !== null && failureRunMax === null ||
      failureRunMinText === null && failureRunMax !== null && failureRunMax < 2 ||
      failureRunMin !== null && failureRunMax !== null && failureRunMin > failureRunMax) throw invalid();
  if (idFrom !== null && idThrough !== null && idFrom > idThrough) throw invalid();
  const { sinceMs, untilMs } = auditTimeRange(since, until, nowMs, invalid);
  const parseSet = <T extends string>(text: string | null, maximum: number, allowedValues: readonly T[]): T[] | null => {
    if (text === null) return null;
    const requested = text.split(',');
    if (requested.length < 1 || requested.length > maximum || requested.some(value => !allowedValues.includes(value as T)) ||
        new Set(requested).size !== requested.length) throw invalid();
    const selected = new Set(requested as T[]);
    return allowedValues.filter(value => selected.has(value));
  };
  const selectedActions = actionsText === null ? null : actionsText.split(',');
  if (selectedActions !== null && (selectedActions.length < 1 || selectedActions.length > 8 ||
      selectedActions.some(action => !isAuditedAction(action)) || new Set(selectedActions).size !== selectedActions.length)) {
    throw invalid();
  }
  selectedActions?.sort();
  const selectedOutcomes = parseSet(outcomesText, 3, ['success', 'rejected', 'failed'] as const);
  const statusValues = statusesText === null ? null : statusesText.split(',');
  const selectedStatuses = statusValues === null ? null : statusValues.map(value => {
    if (!/^(?:[1-5]\d\d)$/.test(value)) throw invalid();
    return Number(value);
  }).sort((first, second) => first - second);
  if (selectedStatuses !== null && (selectedStatuses.length < 1 || selectedStatuses.length > 10 ||
      new Set(selectedStatuses).size !== selectedStatuses.length)) throw invalid();
  const validActionPrefix = actionPrefix === null ||
    /^(?:GET|POST|ALARM) \/api\/[A-Za-z0-9/_-]{0,120}$/.test(actionPrefix) &&
    [...actions].some(candidate => candidate.startsWith(actionPrefix));
  if (action !== null && !actions.has(action) || actionsText !== null && action !== null || !validActionPrefix ||
      outcome !== null && !['success', 'rejected', 'failed'].includes(outcome) ||
      outcomesText !== null && outcome !== null || statusText !== null && status === null ||
      statusesText !== null && status !== null || statusClass !== null && !/^[2-5]xx$/.test(statusClass) ||
      method !== null && !['GET', 'POST', 'ALARM'].includes(method) ||
      status !== null && statusClass !== null && `${Math.floor(status / 100)}xx` !== statusClass) throw invalid();
  const retained = normalizeAuditLog(input, nowMs, retentionMs).entries;
  const gapEntries = new Set<number>();
  if (gap !== null) for (let index = 1; index < retained.length; index++) {
    const previous = retained[index - 1];
    const current = retained[index];
    const missing = current.id - previous.id - 1;
    if (missing < (gapMinMissing ?? 1) || gapMaxMissing !== null && missing > gapMaxMissing) continue;
    if (gap !== 'after') gapEntries.add(previous.id);
    if (gap !== 'before') gapEntries.add(current.id);
  }
  const runMin = failureRunMin === null && failureRunMax === null ? null : failureRunMin ?? 2;
  const failureRunEntries = new Set<number>();
  if (runMin !== null) {
    let run: AuditEntry[] = [];
    const retainRun = () => {
      if (run.length >= runMin && (failureRunMax === null || run.length <= failureRunMax)) {
        for (const entry of run) failureRunEntries.add(entry.id);
      }
      run = [];
    };
    for (const entry of retained) {
      const previous = run.at(-1);
      if (entry.outcome !== 'failed' || previous && entry.id !== previous.id + 1) retainRun();
      if (entry.outcome === 'failed') run.push(entry);
    }
    retainRun();
  }
  const entries = retained.filter(entry => {
    if (gap !== null && !gapEntries.has(entry.id)) return false;
    if (runMin !== null && !failureRunEntries.has(entry.id)) return false;
    if (idFrom !== null && entry.id < idFrom || idThrough !== null && entry.id > idThrough) return false;
    if (action !== null && entry.action !== action || selectedActions !== null && !selectedActions.includes(entry.action) ||
        actionPrefix !== null && !entry.action.startsWith(actionPrefix) || outcome !== null && entry.outcome !== outcome ||
        selectedOutcomes !== null && !selectedOutcomes.includes(entry.outcome) || status !== null && entry.status !== status ||
        selectedStatuses !== null && !selectedStatuses.includes(entry.status) ||
        method !== null && !entry.action.startsWith(`${method} `) ||
        statusClass !== null && Math.floor(entry.status / 100) !== Number(statusClass[0])) return false;
    if (expiring === '24h' && nowMs - Date.parse(entry.at) < retentionMs - 86_400_000) return false;
    if (sinceMs === null && untilMs === null) return true;
    const at = Date.parse(entry.at);
    return (sinceMs === null || at >= sinceMs) && (untilMs === null || at <= untilMs);
  });
  const filters = { ...(mode === 'export' || since !== null ? { since } : {}), ...(until === null ? {} : { until }), action,
    ...(selectedActions === null ? {} : { actions: selectedActions }),
    ...(actionPrefix === null ? {} : { actionPrefix }), outcome,
    ...(selectedOutcomes === null ? {} : { outcomes: selectedOutcomes }),
    ...(status === null ? {} : { status }), ...(statusClass === null ? {} : { statusClass }),
    ...(selectedStatuses === null ? {} : { statuses: selectedStatuses }),
    ...(method === null ? {} : { method }),
    ...(gap === null ? {} : { gap }),
    ...(gapMinMissing === null ? {} : { gapMinMissing }),
    ...(gapMaxMissing === null ? {} : { gapMaxMissing }),
    ...(runMin === null ? {} : { failureRunMin: runMin }),
    ...(failureRunMax === null ? {} : { failureRunMax }),
    ...(idFrom === null ? {} : { idFrom }), ...(idThrough === null ? {} : { idThrough }),
    ...(expiring === null ? {} : { expiring }) };
  return { retained, entries, filters };
}

export function auditLogPage(input: unknown, url: URL, nowMs = Date.now(), retentionMs = AUDIT_RETENTION_MS) {
  const limitText = url.searchParams.get('limit') ?? '50', beforeText = url.searchParams.get('before'),
    afterText = url.searchParams.get('after'), aroundText = url.searchParams.get('around');
  if (!/^(?:[1-9]|[1-9]\d|100)$/.test(limitText) ||
      beforeText !== null && !/^[1-9]\d{0,15}$/.test(beforeText) || afterText !== null && !/^[1-9]\d{0,15}$/.test(afterText) ||
      aroundText !== null && !/^[1-9]\d{0,15}$/.test(aroundText)) {
    throw new PublicError('审计查询参数无效');
  }
  const before = beforeText === null ? null : Number(beforeText);
  const after = afterText === null ? null : Number(afterText);
  const around = aroundText === null ? null : Number(aroundText);
  if (before !== null && !Number.isSafeInteger(before) || after !== null && !Number.isSafeInteger(after) ||
      around !== null && !Number.isSafeInteger(around) || before !== null && after !== null && after >= before ||
      around !== null && (before !== null || after !== null)) throw new PublicError('审计查询参数无效');
  const { retained, entries: matching, filters } = selectAuditEntries(input, url, nowMs, 'page', retentionMs);
  let selected = matching.filter(entry => (before === null || entry.id < before) && (after === null || entry.id > after)).reverse();
  let entries: AuditEntry[];
  let hasOlderPage = false;
  if (around !== null) {
    const anchorIndex = selected.findIndex(entry => entry.id === around);
    if (anchorIndex < 0) throw new PublicError('审计查询参数无效');
    const limit = Number(limitText);
    let start = Math.max(0, anchorIndex - Math.floor((limit - 1) / 2));
    let end = Math.min(selected.length, start + limit);
    start = Math.max(0, end - limit);
    const page = selected.slice(start, end);
    entries = page;
    hasOlderPage = end < selected.length;
  } else {
    entries = selected.slice(0, Number(limitText));
    hasOlderPage = selected.length > entries.length;
  }
  const retainedEntries = retained.length;
  let oldestAt: number | null = null, latestExpiringAt: number | null = null;
  const expiring: AuditEntry[] = [];
  const expiringByOutcome = { success: 0, rejected: 0, failed: 0 };
  const recentActivityByOutcome = { success: 0, rejected: 0, failed: 0 };
  const recentActivityEntries: AuditEntry[] = [];
  const recentActivityStart = nowMs - 86_400_000;
  const expiryByAction = new Map<string, { retained: number; expiringWithin24Hours: number; nextExpiryAt: number }>();
  for (const entry of retained) {
    const at = Date.parse(entry.at);
    if (at >= recentActivityStart) {
      recentActivityEntries.push(entry);
      recentActivityByOutcome[entry.outcome]++;
    }
    if (oldestAt === null || at < oldestAt) oldestAt = at;
    const expiry = expiryByAction.get(entry.action) || { retained: 0, expiringWithin24Hours: 0, nextExpiryAt: at + retentionMs };
    expiry.retained++;
    expiry.nextExpiryAt = Math.min(expiry.nextExpiryAt, at + retentionMs);
    if (nowMs - at >= retentionMs - 86_400_000) {
      expiring.push(entry);
      expiringByOutcome[entry.outcome]++;
      expiry.expiringWithin24Hours++;
      if (latestExpiringAt === null || at > latestExpiringAt) latestExpiringAt = at;
    }
    expiryByAction.set(entry.action, expiry);
  }
  const nextExpiryAt = oldestAt !== null && expiring.length ? new Date(oldestAt + retentionMs).toJSON() : null;
  const expiringThrough = latestExpiringAt === null ? null : new Date(latestExpiringAt).toISOString();
  const oldestEntryAgeMs = oldestAt === null ? null : Math.max(0, nowMs - oldestAt);
  let adjacentGapCount = 0, omittedIdCount = 0, largestGap: number | null = null;
  for (let index = 1; index < retained.length; index++) {
    const gap = retained[index].id - retained[index - 1].id;
    if (gap <= 1) continue;
    adjacentGapCount++;
    omittedIdCount += gap - 1;
    largestGap = largestGap === null ? gap : Math.max(largestGap, gap);
  }
  return { scope: 'this_coordinator_admin_operations', retention: { maxEntries: AUDIT_MAX_ENTRIES, maxAgeDays: retentionMs / 86_400_000,
    retainedEntries, capacityPercent: Math.round(retainedEntries * 1000 / AUDIT_MAX_ENTRIES) / 10,
    sequenceGaps: { adjacentGapCount, omittedIdCount, largestGap },
    expiringWithin24Hours: expiring.length, expiringByOutcome, expiringByAction: auditActionCounts(expiring),
    recentActivity: { since: new Date(recentActivityStart).toISOString(), until: new Date(nowMs).toISOString(),
      entries: recentActivityEntries.length, byOutcome: recentActivityByOutcome,
      byAction: auditActionCounts(recentActivityEntries) },
    expiryByAction: [...expiryByAction].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0)
      .map(([action, details]) => ({ action, retained: details.retained,
        expiringWithin24Hours: details.expiringWithin24Hours, nextExpiryAt: new Date(details.nextExpiryAt).toISOString() })),
    expiringThrough, nextExpiryAt, oldestEntryAgeMs },
    filters, matchingEntries: matching.length, matchingSummary: summarizeAuditEntries(matching),
    entries, nextCursor: hasOlderPage && entries.length ? String(entries[entries.length - 1].id) : null };
}
