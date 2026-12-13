import type { buildHealthTrends } from './health-trends';
import { PublicError } from './util';

export type HealthAlertMetric = 'success-rate-below' | 'latency-above' | 'decline-at-least';
export interface HealthAlertRule {
  id: string;
  metric: HealthAlertMetric;
  threshold: number;
  minSamples: number;
  suppressSeconds: number;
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
const ALERT_EVIDENCE_MAX_AGE_MS = 24 * 60 * 60_000;
type HealthAlertUnknownReason = 'insufficient_samples' | 'unusable_evidence_time' | 'insufficient_successes' | 'metric_unavailable';

export function normalizeHealthAlertRules(value: unknown = { enabled: false, rules: [] }): HealthAlertRules {
  const invalid = () => new PublicError('health_alert_rules 配置无效');
  if (!record(value) || Object.keys(value).length !== 2 || typeof value.enabled !== 'boolean' ||
      !Array.isArray(value.rules) || value.rules.length > 8) throw invalid();
  const rules: HealthAlertRule[] = [];
  for (const input of value.rules) {
    if (!record(input) || Object.keys(input).length !== 5 || !validId(input.id) ||
        typeof input.metric !== 'string' || !Object.hasOwn(CODES, input.metric) || !Number.isFinite(input.threshold) ||
        !Number.isInteger(input.minSamples) || Number(input.minSamples) < 3 || Number(input.minSamples) > 40 ||
        !Number.isInteger(input.suppressSeconds) || Number(input.suppressSeconds) < 60 || Number(input.suppressSeconds) > 86_400) throw invalid();
    const metric = input.metric as HealthAlertMetric;
    const threshold = Number(input.threshold);
    if (typeof input.threshold !== 'number' || threshold < 0 || threshold > (metric === 'latency-above' ? 120_000 : 100) ||
        metric === 'decline-at-least' && (threshold === 0 || Number(input.minSamples) < 6)) throw invalid();
    if (rules.some(rule => rule.id === input.id)) throw invalid();
    rules.push({ id: input.id, metric, threshold, minSamples: Number(input.minSamples), suppressSeconds: Number(input.suppressSeconds) });
  }
  return { enabled: value.enabled, rules };
}

function signature(rule: HealthAlertRule): string {
  return JSON.stringify([rule.metric, rule.threshold, rule.minSamples, rule.suppressSeconds]);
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
    const validSignature = Array.isArray(parsed) && parsed.length === 4 &&
      typeof parsed[0] === 'string' && Object.hasOwn(CODES, parsed[0]) && typeof parsed[1] === 'number' && Number.isFinite(parsed[1]) &&
      parsed[1] >= 0 && parsed[1] <= (parsed[0] === 'latency-above' ? 120_000 : 100) &&
      Number.isInteger(parsed[2]) && parsed[2] >= 3 && parsed[2] <= 40 &&
      Number.isInteger(parsed[3]) && parsed[3] >= 60 && parsed[3] <= 86_400;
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

function evaluateNode(rule: HealthAlertRule, node: TrendReport['nodes'][number], nowMs: number):
  { matched: boolean; evidenceAgeMs: number } | { matched: null; unknownReason: HealthAlertUnknownReason } {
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
  const matched = rule.metric === 'success-rate-below' ? value < rule.threshold :
    rule.metric === 'latency-above' ? value > rule.threshold : value <= -rule.threshold;
  return { matched, evidenceAgeMs: nowMs - latestAt };
}

export function evaluateHealthAlerts(config: unknown, trends: TrendReport, inputState?: unknown, nowMs = Date.now()) {
  const settings = normalizeHealthAlertRules(config);
  const now = timestamp(nowMs) ? nowMs : Date.now();
  const previous = normalizeHealthAlertState(inputState, now);
  const state: HealthAlertState = { version: 2, rules: [] };
  const active: Array<{ ruleId: string; code: string; matchedNodes: number; suppressed: boolean;
    suppressionRemainingMs: number | null; suppressionUntil: string | null; notify: boolean }> = [];
  const evaluations: Array<{ ruleId: string; eligibleNodes: number; unknownNodes: number; matchedNodes: number;
    unknownReasons: Record<HealthAlertUnknownReason, number>;
    eligiblePercent: number | null; matchedPercent: number | null; oldestEligibleEvidenceAgeMs: number | null;
    medianEligibleEvidenceAgeMs: number | null; p90EligibleEvidenceAgeMs: number | null;
    matchedSelectedPercent: number | null; freshEligibleNodes: number; freshEligiblePercent: number | null; complete: boolean }> = [];
  const notifications: string[] = [];
  for (const rule of settings.rules) {
    const policySignature = signature(rule);
    const retained = previous.rules.find(entry => entry.id === rule.id && entry.signature === policySignature);
    if (!settings.enabled) continue;
    const nodes = trends.nodes.slice(0, 100);
    let eligibleNodes = 0, matchedNodes = 0;
    const unknownReasons: Record<HealthAlertUnknownReason, number> = {
      insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0,
    };
    const eligibleEvidenceAges: number[] = [];
    for (const node of nodes) {
      const evaluation = evaluateNode(rule, node, now);
      if (evaluation.matched !== null) {
        eligibleNodes++;
        eligibleEvidenceAges.push(evaluation.evidenceAgeMs);
        if (evaluation.matched) matchedNodes++;
      } else unknownReasons[evaluation.unknownReason]++;
    }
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
    const freshEligibleCount = eligibleEvidenceAges.filter(age => age < 3_600_000).length;
    const freshEligiblePercent = eligibleEvidenceAges.length
      ? Math.round(freshEligibleCount * 1000 / eligibleEvidenceAges.length) / 10 : null;
    evaluations.push({ ruleId: rule.id, eligibleNodes, unknownNodes, matchedNodes, unknownReasons, eligiblePercent, matchedPercent, matchedSelectedPercent,
      oldestEligibleEvidenceAgeMs, medianEligibleEvidenceAgeMs, p90EligibleEvidenceAgeMs,
      freshEligibleNodes: freshEligibleCount, freshEligiblePercent, complete });
    if (matchedNodes) {
      const ongoing = retained?.active === true;
      const suppressed = ongoing && now - retained.lastNotifiedAt < rule.suppressSeconds * 1000;
      const suppressionRemainingMs = suppressed
        ? Math.max(0, rule.suppressSeconds * 1000 - (now - retained.lastNotifiedAt)) : null;
      const suppressionUntil = suppressed
        ? new Date(retained.lastNotifiedAt + rule.suppressSeconds * 1000).toISOString() : null;
      active.push({ ruleId: rule.id, code: CODES[rule.metric], matchedNodes, suppressed,
        suppressionRemainingMs, suppressionUntil, notify: !suppressed });
      const lastNotifiedAt = suppressed ? retained.lastNotifiedAt : now;
      state.rules.push({ id: rule.id, signature: policySignature, lastNotifiedAt, active: true });
      if (!suppressed && !notifications.includes(CODES[rule.metric])) notifications.push(CODES[rule.metric]);
    } else if (retained && retained.active && !complete) {
      state.rules.push(retained);
    } else if (retained) {
      if (retained.active) {
        const code = recoveryCode(rule.metric);
        if (!notifications.includes(code)) notifications.push(code);
      }
      state.rules.push({ ...retained, active: false });
    }
  }
  return { state, report: { enabled: settings.enabled, evaluatedAt: new Date(now).toISOString(),
    scope: 'selected_nodes_retained_tcp_observations', nodeCount: Math.min(100, trends.nodes.length), evaluations, active, notifications } };
}
