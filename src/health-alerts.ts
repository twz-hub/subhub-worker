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

export function normalizeHealthAlertRules(value: unknown = { enabled: false, rules: [] }): HealthAlertRules {
  const invalid = () => new PublicError('health_alert_rules 配置无效');
  if (!record(value) || Object.keys(value).length !== 2 || typeof value.enabled !== 'boolean' ||
      !Array.isArray(value.rules) || value.rules.length > 8) throw invalid();
  const rules: HealthAlertRule[] = [];
  for (const input of value.rules) {
    if (!record(input) || Object.keys(input).length !== 5 || !validId(input.id) ||
        !Object.hasOwn(CODES, String(input.metric)) || !Number.isFinite(input.threshold) ||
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
      Object.hasOwn(CODES, String(parsed[0])) && typeof parsed[1] === 'number' && Number.isFinite(parsed[1]) &&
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

function matches(rule: HealthAlertRule, node: TrendReport['nodes'][number], nowMs: number): boolean {
  if (!hasEvidence(rule, node, nowMs)) return false;
  if (rule.metric === 'success-rate-below') return typeof node.successRatePercent === 'number' &&
    Number.isFinite(node.successRatePercent) && node.successRatePercent < rule.threshold;
  if (rule.metric === 'latency-above') return node.successes >= rule.minSamples && typeof node.medianLatencyMs === 'number' &&
    Number.isFinite(node.medianLatencyMs) && node.medianLatencyMs > rule.threshold;
  return typeof node.trend.deltaPercentagePoints === 'number' && Number.isFinite(node.trend.deltaPercentagePoints) &&
    node.trend.deltaPercentagePoints <= -rule.threshold;
}

function hasEvidence(rule: HealthAlertRule, node: TrendReport['nodes'][number], nowMs: number): boolean {
  if (node.coverage.state !== 'measured' || !Number.isSafeInteger(node.samples) || node.samples < rule.minSamples) return false;
  const latestAt = typeof node.coverage.lastMeasuredAt === 'string' ? Date.parse(node.coverage.lastMeasuredAt) : NaN;
  if (!Number.isFinite(latestAt) || latestAt > nowMs || nowMs - latestAt > ALERT_EVIDENCE_MAX_AGE_MS) return false;
  if (rule.metric === 'success-rate-below') return typeof node.successRatePercent === 'number' && Number.isFinite(node.successRatePercent);
  if (rule.metric === 'latency-above') return node.successes >= rule.minSamples &&
    typeof node.medianLatencyMs === 'number' && Number.isFinite(node.medianLatencyMs);
  return typeof node.trend.deltaPercentagePoints === 'number' && Number.isFinite(node.trend.deltaPercentagePoints);
}

export function evaluateHealthAlerts(config: unknown, trends: TrendReport, inputState?: unknown, nowMs = Date.now()) {
  const settings = normalizeHealthAlertRules(config);
  const now = timestamp(nowMs) ? nowMs : Date.now();
  const previous = normalizeHealthAlertState(inputState, now);
  const state: HealthAlertState = { version: 2, rules: [] };
  const active: Array<{ ruleId: string; code: string; matchedNodes: number; suppressed: boolean; notify: boolean }> = [];
  const evaluations: Array<{ ruleId: string; eligibleNodes: number; unknownNodes: number; eligiblePercent: number | null; complete: boolean }> = [];
  const notifications: string[] = [];
  for (const rule of settings.rules) {
    const policySignature = signature(rule);
    const retained = previous.rules.find(entry => entry.id === rule.id && entry.signature === policySignature);
    if (!settings.enabled) continue;
    const nodes = trends.nodes.slice(0, 100);
    const eligibleNodes = nodes.filter(node => hasEvidence(rule, node, now)).length;
    const unknownNodes = nodes.length - eligibleNodes;
    const complete = nodes.length > 0 && unknownNodes === 0;
    const eligiblePercent = nodes.length ? Math.round(eligibleNodes * 1000 / nodes.length) / 10 : null;
    evaluations.push({ ruleId: rule.id, eligibleNodes, unknownNodes, eligiblePercent, complete });
    const matchedNodes = nodes.filter(node => matches(rule, node, now)).length;
    if (matchedNodes) {
      const ongoing = retained?.active === true;
      const suppressed = ongoing && now - retained.lastNotifiedAt < rule.suppressSeconds * 1000;
      active.push({ ruleId: rule.id, code: CODES[rule.metric], matchedNodes, suppressed, notify: !suppressed });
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
