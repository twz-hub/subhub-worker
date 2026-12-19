import type { buildHealthTrends } from './health-trends';
import { PublicError } from './util';

export type HealthAlertMetric = 'success-rate-below' | 'latency-above' | 'decline-at-least';
export interface HealthAlertRule {
  id: string;
  metric: HealthAlertMetric;
  threshold: number;
  minSamples: number;
  suppressSeconds: number;
  minMatchedPercent?: number;
  recoveryThreshold?: number;
}
export interface HealthAlertRules { enabled: boolean; rules: HealthAlertRule[] }
export interface HealthAlertState {
  version: 2;
  rules: Array<{ id: string; signature: string; lastNotifiedAt: number; active: boolean }>;
}
type TrendReport = ReturnType<typeof buildHealthTrends>;
const CODES: Record<HealthAlertMetric, string> = {
  'success-rate-below': 'HEALTH_SUCCESS_RATE_LOW',
  'latency-above': 'HEALTH_LATENCY_HIGH',
  'decline-at-least': 'HEALTH_SUCCESS_RATE_DECLINING',
};
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const timestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8_640_000_000_000_000;
const HOUR_MS = 60 * 60_000;
const ALERT_EVIDENCE_MAX_AGE_MS = 24 * HOUR_MS;
const diagnosticPrecision = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
type HealthAlertUnknownReason = 'insufficient_samples' | 'unusable_evidence_time' | 'insufficient_successes' | 'metric_unavailable';
type HealthAlertIncidentStatus = 'opened' | 'ongoing' | 'recovery_pending' | 'recovered' | 'clear' | 'unknown';
type HealthAlertPolicyResetReason = 'alerts_disabled' | 'rule_removed' | 'rule_changed';

function validRecoveryThreshold(metric: HealthAlertMetric, threshold: number, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (metric === 'success-rate-below') return value > threshold && value <= 100;
  if (metric === 'latency-above') return value >= 0 && value < threshold;
  return value > 0 && value < threshold;
}

export function normalizeHealthAlertRules(value: unknown = { enabled: false, rules: [] }): HealthAlertRules {
  const invalid = () => new PublicError('health_alert_rules 配置无效');
  if (!record(value) || Object.keys(value).length !== 2 || typeof value.enabled !== 'boolean' ||
      !Array.isArray(value.rules) || value.rules.length > 8) throw invalid();
  const rules: HealthAlertRule[] = [];
  for (const input of value.rules) {
    if (!record(input) || Object.keys(input).length < 5 || Object.keys(input).length > 7 ||
        Object.keys(input).some(key => !['id', 'metric', 'threshold', 'minSamples', 'suppressSeconds', 'minMatchedPercent', 'recoveryThreshold'].includes(key)) || !validId(input.id) ||
        typeof input.metric !== 'string' || !Object.hasOwn(CODES, input.metric) || !Number.isFinite(input.threshold) ||
        !Number.isInteger(input.minSamples) || Number(input.minSamples) < 3 || Number(input.minSamples) > 40 ||
        !Number.isInteger(input.suppressSeconds) || Number(input.suppressSeconds) < 60 || Number(input.suppressSeconds) > 86_400) throw invalid();
    const metric = input.metric as HealthAlertMetric;
    const threshold = Number(input.threshold);
    if (typeof input.threshold !== 'number' || threshold < 0 || threshold > (metric === 'latency-above' ? 120_000 : 100) ||
        metric === 'decline-at-least' && (threshold === 0 || Number(input.minSamples) < 6) ||
        input.minMatchedPercent !== undefined && (typeof input.minMatchedPercent !== 'number' || !Number.isFinite(input.minMatchedPercent) ||
          input.minMatchedPercent < 0 || input.minMatchedPercent > 100) ||
        input.recoveryThreshold !== undefined && !validRecoveryThreshold(metric, threshold, input.recoveryThreshold)) throw invalid();
    if (rules.some(rule => rule.id === input.id)) throw invalid();
    rules.push({ id: input.id, metric, threshold, minSamples: Number(input.minSamples), suppressSeconds: Number(input.suppressSeconds),
      ...(input.minMatchedPercent === undefined ? {} : { minMatchedPercent: input.minMatchedPercent }),
      ...(input.recoveryThreshold === undefined ? {} : { recoveryThreshold: input.recoveryThreshold }) });
  }
  return { enabled: value.enabled, rules };
}

function signature(rule: HealthAlertRule): string {
  const base = [rule.metric, rule.threshold, rule.minSamples, rule.suppressSeconds];
  const matchedPercent = rule.minMatchedPercent === undefined || rule.minMatchedPercent === 0 ? undefined : rule.minMatchedPercent;
  return JSON.stringify(rule.recoveryThreshold === undefined
    ? [...base, ...(matchedPercent === undefined ? [] : [matchedPercent])]
    : [...base, matchedPercent ?? null, rule.recoveryThreshold]);
}

export function normalizeHealthAlertState(value: unknown, nowMs = Date.now()): HealthAlertState {
  const now = timestamp(nowMs) ? nowMs : Date.now();
  const version = record(value) ? value.version : undefined;
  const entries = record(value) && (version === 1 || version === 2) && Array.isArray(value.rules) ? value.rules.slice(0, 8) : [];
  const rules: HealthAlertState['rules'] = [];
  for (const entry of entries) {
    let parsed: unknown;
    try { parsed = typeof entry === 'object' && entry && typeof (entry as { signature?: unknown }).signature === 'string'
      ? JSON.parse((entry as { signature: string }).signature) : null; } catch { parsed = null; }
    const validSignature = Array.isArray(parsed) && (parsed.length === 4 || parsed.length === 5 || parsed.length === 6) &&
      typeof parsed[0] === 'string' && Object.hasOwn(CODES, parsed[0]) && typeof parsed[1] === 'number' && Number.isFinite(parsed[1]) &&
      parsed[1] >= 0 && parsed[1] <= (parsed[0] === 'latency-above' ? 120_000 : 100) &&
      Number.isInteger(parsed[2]) && parsed[2] >= 3 && parsed[2] <= 40 &&
      Number.isInteger(parsed[3]) && parsed[3] >= 60 && parsed[3] <= 86_400 &&
      (parsed.length === 4 || parsed.length === 5 && typeof parsed[4] === 'number' && Number.isFinite(parsed[4]) && parsed[4] >= 0 && parsed[4] <= 100 ||
        parsed.length === 6 && (parsed[4] === null || typeof parsed[4] === 'number' && Number.isFinite(parsed[4]) && parsed[4] >= 0 && parsed[4] <= 100) &&
          validRecoveryThreshold(parsed[0] as HealthAlertMetric, parsed[1], parsed[5]));
    if (!record(entry) || !validId(entry.id) || typeof entry.signature !== 'string' || entry.signature.length > 128 || !validSignature ||
        !timestamp(entry.lastNotifiedAt) || entry.lastNotifiedAt > now || version === 2 && typeof entry.active !== 'boolean' ||
        rules.some(rule => rule.id === entry.id)) continue;
    rules.push({ id: entry.id, signature: entry.signature, lastNotifiedAt: entry.lastNotifiedAt,
      // Version 1 state only recorded a notification, so treat it as an ongoing incident during migration.
      active: version === 1 ? true : entry.active as boolean });
  }
  return { version: 2, rules };
}

function recoveryCode(metric: HealthAlertMetric): string {
  return metric === 'latency-above' ? 'HEALTH_LATENCY_RECOVERED' : 'HEALTH_SUCCESS_RATE_RECOVERED';
}

function minimumRetests(rule: HealthAlertRule, node: TrendReport['nodes'][number], reason: HealthAlertUnknownReason, nowMs: number) {
  const { samples, successes, coverage } = node;
  if (coverage.historyOversized || !Number.isSafeInteger(samples) || samples < 0 || samples > 40 ||
      !Number.isSafeInteger(successes) || successes < 0 || successes > samples) return null;
  if (samples > 0) {
    const latest = Date.parse(coverage.lastMeasuredAt ?? '');
    if (!Number.isFinite(latest) || latest > nowMs) return null;
  }
  if (reason === 'metric_unavailable') return null;
  const required = rule.metric === 'decline-at-least' ? Math.max(rule.minSamples, 6) : rule.minSamples;
  const evidence = rule.metric === 'latency-above' ? successes : samples;
  if (reason === 'insufficient_samples' && samples >= rule.minSamples) return null;
  return Math.max(1, required - evidence);
}

export function evaluateHealthAlertNode(rule: HealthAlertRule, node: TrendReport['nodes'][number], nowMs: number, threshold = rule.threshold):
  { matched: boolean; evidenceAgeMs: number; value: number } | { matched: null; unknownReason: HealthAlertUnknownReason } {
  if (node.coverage.state !== 'measured' || !Number.isSafeInteger(node.samples) || node.samples < rule.minSamples) {
    return { matched: null, unknownReason: 'insufficient_samples' };
  }
  const latestAt = typeof node.coverage.lastMeasuredAt === 'string' ? Date.parse(node.coverage.lastMeasuredAt) : NaN;
  if (!Number.isFinite(latestAt) || latestAt > nowMs || nowMs - latestAt > ALERT_EVIDENCE_MAX_AGE_MS) {
    return { matched: null, unknownReason: 'unusable_evidence_time' };
  }
  if (rule.metric === 'latency-above' && !(node.successes >= rule.minSamples)) {
    return { matched: null, unknownReason: 'insufficient_successes' };
  }
  const value = rule.metric === 'success-rate-below' ? node.successRatePercent :
    rule.metric === 'latency-above' ? node.medianLatencyMs : node.trend.deltaPercentagePoints;
  if (typeof value !== 'number' || !Number.isFinite(value)) return { matched: null, unknownReason: 'metric_unavailable' };
  const matched = rule.metric === 'success-rate-below' ? value < threshold :
    rule.metric === 'latency-above' ? value > threshold : value <= -threshold;
  return { matched, evidenceAgeMs: nowMs - latestAt, value };
}

export function evaluateHealthAlerts(config: unknown, trends: TrendReport, inputState?: unknown, nowMs = Date.now()) {
  const settings = normalizeHealthAlertRules(config);
  const now = timestamp(nowMs) ? nowMs : Date.now();
  const previous = normalizeHealthAlertState(inputState, now);
  const state: HealthAlertState = { version: 2, rules: [] };
  const currentRules = new Map(settings.rules.map(rule => [rule.id, rule]));
  const policyResets: Array<{ ruleId: string; code: string; reason: HealthAlertPolicyResetReason }> = [];
  for (const prior of previous.rules) {
    if (!prior.active) continue;
    const metric = JSON.parse(prior.signature)[0] as HealthAlertMetric;
    const currentRule = currentRules.get(prior.id);
    const reason = !settings.enabled ? 'alerts_disabled' : !currentRule ? 'rule_removed' :
      signature(currentRule) !== prior.signature ? 'rule_changed' : null;
    if (reason) policyResets.push({ ruleId: prior.id, code: CODES[metric], reason });
  }
  const active: Array<{ ruleId: string; code: string; matchedNodes: number; suppressed: boolean;
    suppressionRemainingMs: number | null; suppressionUntil: string | null;
    suppressionEndProjection: { afterMs: number; matchedEvidenceValid: number; matchedEvidenceExpired: number };
    matchedEvidenceAgeMs: { oldest: number; median: number; p90: number };
    notify: boolean }> = [];
  const evaluations: Array<{ ruleId: string; code: string; eligibleNodes: number; unknownNodes: number; matchedNodes: number;
    retestPlan: { minimumMeasurements: number; unestimatedNodes: number; byMinimum: Array<{ measurements: number; nodes: number }> };
    evidenceExpiry: { withinHour: number; matchedWithinHour: number; firstInMs: number | null };
    thresholdApproach: { margin: number; approachingNodes: number; closestGap: number | null };
    matchedThresholdExcess: { max: number; median: number; p90: number } | null;
    incidentStatus: HealthAlertIncidentStatus; incidentLastNotifiedAt: string | null; incidentResetByRuleChange: boolean;
    unknownReasons: Record<HealthAlertUnknownReason, number>;
    eligiblePercent: number | null; matchedPercent: number | null; oldestEligibleEvidenceAgeMs: number | null;
    medianEligibleEvidenceAgeMs: number | null; p90EligibleEvidenceAgeMs: number | null;
    matchedSelectedPercent: number | null; freshEligibleNodes: number; freshEligiblePercent: number | null; complete: boolean }> = [];
  const notifications: string[] = [];
  const nodes = trends.nodes.slice(0, 100);
  const nodeResults = nodes.map(() => ({ matches: 0, incomplete: false }));
  for (const rule of settings.rules) {
    if (!settings.enabled) continue;
    const policySignature = signature(rule);
    const prior = previous.rules.find(entry => entry.id === rule.id);
    const retained = prior?.signature === policySignature ? prior : undefined;
    const incidentResetByRuleChange = prior?.active === true && !retained;
    let eligibleNodes = 0, approachingNodes = 0, recoveryMatchedNodes = 0;
    const margin = diagnosticPrecision(Math.max(1, rule.threshold / 10));
    const boundary = rule.metric === 'decline-at-least' ? -rule.threshold : rule.threshold;
    let closestGap: number | null = null;
    const unknownReasons: Record<HealthAlertUnknownReason, number> = {
      insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0,
    };
    const eligibleEvidenceAges: number[] = [];
    const matchedEvidenceAges: number[] = [];
    const matchedThresholdExcesses: number[] = [];
    const retests = new Map<number, number>();
    let minimumMeasurements = 0, unestimatedNodes = 0;
    for (const [index, node] of nodes.entries()) {
      const evaluation = evaluateHealthAlertNode(rule, node, now);
      if (retained?.active === true && rule.recoveryThreshold !== undefined &&
          evaluateHealthAlertNode(rule, node, now, rule.recoveryThreshold).matched === true) recoveryMatchedNodes++;
      if (evaluation.matched !== null) {
        eligibleNodes++;
        eligibleEvidenceAges.push(evaluation.evidenceAgeMs);
        if (evaluation.matched) {
          nodeResults[index].matches++;
          matchedEvidenceAges.push(evaluation.evidenceAgeMs);
          const excess = rule.metric === 'success-rate-below' ? rule.threshold - evaluation.value :
            rule.metric === 'latency-above' ? evaluation.value - rule.threshold : -rule.threshold - evaluation.value;
          matchedThresholdExcesses.push(diagnosticPrecision(excess));
        } else {
          const gap = diagnosticPrecision(Math.abs(evaluation.value - boundary));
          closestGap = closestGap === null ? gap : Math.min(closestGap, gap);
          if (gap <= margin) approachingNodes++;
        }
      } else {
        nodeResults[index].incomplete = true;
        unknownReasons[evaluation.unknownReason]++;
        const additional = minimumRetests(rule, node, evaluation.unknownReason, now);
        if (additional === null) unestimatedNodes++;
        else {
          minimumMeasurements += additional;
          retests.set(additional, (retests.get(additional) ?? 0) + 1);
        }
      }
    }
    const matchedNodes = matchedEvidenceAges.length;
    const incidentThresholdMet = matchedNodes > 0 && (rule.minMatchedPercent === undefined ||
      matchedNodes * 100 / Math.max(1, nodes.length) >= rule.minMatchedPercent);
    const unknownNodes = nodes.length - eligibleNodes;
    const complete = nodes.length > 0 && unknownNodes === 0;
    const eligiblePercent = nodes.length ? Math.round(eligibleNodes * 1000 / nodes.length) / 10 : null;
    const matchedPercent = eligibleNodes ? Math.round(matchedNodes * 1000 / eligibleNodes) / 10 : null;
    const matchedSelectedPercent = nodes.length ? Math.round(matchedNodes * 1000 / nodes.length) / 10 : null;
    const oldestEligibleEvidenceAgeMs = eligibleEvidenceAges.length ? Math.max(...eligibleEvidenceAges) : null;
    const sortedEvidenceAges = eligibleEvidenceAges.slice().sort((first, second) => first - second);
    const middleEvidenceAge = Math.floor(sortedEvidenceAges.length / 2);
    const medianEligibleEvidenceAgeMs = sortedEvidenceAges.length
      ? Math.round(sortedEvidenceAges.length % 2 ? sortedEvidenceAges[middleEvidenceAge]
        : (sortedEvidenceAges[middleEvidenceAge - 1] + sortedEvidenceAges[middleEvidenceAge]) / 2)
      : null;
    const p90EligibleEvidenceAgeMs = sortedEvidenceAges.length
      ? sortedEvidenceAges[Math.ceil(sortedEvidenceAges.length * 0.9) - 1] : null;
    const sortedThresholdExcesses = matchedThresholdExcesses.sort((first, second) => first - second);
    const middleThresholdExcess = Math.floor(sortedThresholdExcesses.length / 2);
    const matchedThresholdExcess = sortedThresholdExcesses.length ? {
      max: sortedThresholdExcesses[sortedThresholdExcesses.length - 1],
      median: diagnosticPrecision(sortedThresholdExcesses.length % 2 ? sortedThresholdExcesses[middleThresholdExcess]
        : (sortedThresholdExcesses[middleThresholdExcess - 1] + sortedThresholdExcesses[middleThresholdExcess]) / 2),
      p90: sortedThresholdExcesses[Math.ceil(sortedThresholdExcesses.length * 0.9) - 1],
    } : null;
    const expiresWithinHour = (age: number) => age + HOUR_MS > ALERT_EVIDENCE_MAX_AGE_MS;
    const evidenceExpiry = {
      withinHour: eligibleEvidenceAges.filter(expiresWithinHour).length,
      matchedWithinHour: matchedEvidenceAges.filter(expiresWithinHour).length,
      firstInMs: oldestEligibleEvidenceAgeMs === null ? null : ALERT_EVIDENCE_MAX_AGE_MS - oldestEligibleEvidenceAgeMs + 1,
    };
    const freshEligibleCount = eligibleEvidenceAges.filter(age => age < HOUR_MS).length;
    const freshEligiblePercent = eligibleEvidenceAges.length
      ? Math.round(freshEligibleCount * 1000 / eligibleEvidenceAges.length) / 10 : null;
    const ongoing = retained?.active === true;
    let incidentStatus: HealthAlertIncidentStatus = complete ? 'clear' : 'unknown';
    let lastNotifiedAt = ongoing ? retained.lastNotifiedAt : null;
    if (incidentThresholdMet) {
      incidentStatus = ongoing ? 'ongoing' : 'opened';
      const suppressed = ongoing && now - retained.lastNotifiedAt < rule.suppressSeconds * 1000;
      const suppressionEnd = suppressed ? retained.lastNotifiedAt + rule.suppressSeconds * 1000 : null;
      const suppressionRemainingMs = suppressionEnd === null ? null : suppressionEnd - now;
      const suppressionUntil = timestamp(suppressionEnd) ? new Date(suppressionEnd).toISOString() : null;
      const projectionAfterMs = suppressionRemainingMs ?? rule.suppressSeconds * 1000;
      const matchedEvidenceValid = matchedEvidenceAges.filter(age => age + projectionAfterMs <= ALERT_EVIDENCE_MAX_AGE_MS).length;
      const sortedMatchedEvidenceAges = matchedEvidenceAges.slice().sort((first, second) => first - second);
      const matchedMiddle = Math.floor(sortedMatchedEvidenceAges.length / 2);
      const matchedMedianAge = Math.round(sortedMatchedEvidenceAges.length % 2 ? sortedMatchedEvidenceAges[matchedMiddle]
        : (sortedMatchedEvidenceAges[matchedMiddle - 1] + sortedMatchedEvidenceAges[matchedMiddle]) / 2);
      active.push({ ruleId: rule.id, code: CODES[rule.metric], matchedNodes, suppressed,
        suppressionRemainingMs, suppressionUntil,
        suppressionEndProjection: { afterMs: projectionAfterMs, matchedEvidenceValid,
          matchedEvidenceExpired: matchedNodes - matchedEvidenceValid },
        matchedEvidenceAgeMs: { oldest: sortedMatchedEvidenceAges[sortedMatchedEvidenceAges.length - 1],
          median: matchedMedianAge, p90: sortedMatchedEvidenceAges[Math.ceil(sortedMatchedEvidenceAges.length * 0.9) - 1] },
        notify: !suppressed });
      lastNotifiedAt = suppressed ? retained.lastNotifiedAt : now;
      state.rules.push({ id: rule.id, signature: policySignature, lastNotifiedAt, active: true });
      if (!suppressed && !notifications.includes(CODES[rule.metric])) notifications.push(CODES[rule.metric]);
    } else if (ongoing && (!complete || recoveryMatchedNodes > 0)) {
      incidentStatus = 'recovery_pending';
      state.rules.push(retained);
    } else if (retained) {
      if (ongoing) {
        incidentStatus = 'recovered';
        const code = recoveryCode(rule.metric);
        if (!notifications.includes(code)) notifications.push(code);
      }
      state.rules.push({ ...retained, active: false });
    }
    evaluations.push({ ruleId: rule.id, code: CODES[rule.metric], eligibleNodes, unknownNodes, matchedNodes, unknownReasons, eligiblePercent, matchedPercent, matchedSelectedPercent,
      retestPlan: { minimumMeasurements, unestimatedNodes, byMinimum: [...retests].sort(([left], [right]) => left - right)
        .map(([measurements, nodes]) => ({ measurements, nodes })) },
      thresholdApproach: { margin, approachingNodes, closestGap },
      matchedThresholdExcess,
      incidentStatus, incidentLastNotifiedAt: lastNotifiedAt === null ? null : new Date(lastNotifiedAt).toISOString(), incidentResetByRuleChange,
      oldestEligibleEvidenceAgeMs, medianEligibleEvidenceAgeMs, p90EligibleEvidenceAgeMs, evidenceExpiry,
      freshEligibleNodes: freshEligibleCount, freshEligiblePercent, complete });
  }
  const nodeImpact = { matched: 0, multipleRules: 0, unknownWithoutMatch: 0, clear: 0, unevaluated: 0 };
  for (const result of nodeResults) {
    if (!evaluations.length) nodeImpact.unevaluated++;
    else if (result.matches) {
      nodeImpact.matched++;
      if (result.matches > 1) nodeImpact.multipleRules++;
    } else if (result.incomplete) nodeImpact.unknownWithoutMatch++;
    else nodeImpact.clear++;
  }
  const summary = {
    nodeImpact,
    rules: evaluations.length,
    matchedRules: evaluations.filter(entry => entry.matchedNodes > 0).length,
    matchedRuleNodePairs: evaluations.reduce((total, entry) => total + entry.matchedNodes, 0),
    unknownRules: evaluations.filter(entry => entry.incidentStatus === 'unknown').length,
    recoveryPendingRules: evaluations.filter(entry => entry.incidentStatus === 'recovery_pending').length,
    suppressedRules: active.filter(entry => entry.suppressed).length,
    notifyingRules: active.filter(entry => entry.notify).length,
    notificationCodes: notifications.length,
  };
  return { state, report: { enabled: settings.enabled, evaluatedAt: new Date(now).toISOString(), policyResets,
    scope: 'selected_nodes_retained_tcp_observations', nodeCount: nodes.length, summary, evaluations, active, notifications } };
}

export function previewHealthAlerts(config: unknown, trends: TrendReport, inputState?: unknown, nowMs = Date.now()) {
  const { report } = evaluateHealthAlerts(config, trends, inputState, nowMs);
  return { ...report, preview: true as const, notifications: [] as string[], wouldNotify: report.notifications,
    active: report.active.map(entry => ({ ...entry, notify: false as const, wouldNotify: entry.notify })) };
}
