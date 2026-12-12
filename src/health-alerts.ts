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
  version: 1;
  rules: Array<{ id: string; signature: string; lastNotifiedAt: number }>;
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
  const entries = record(value) && value.version === 1 && Array.isArray(value.rules) ? value.rules.slice(0, 8) : [];
  const rules: HealthAlertState['rules'] = [];
  for (const entry of entries) {
    let parsed: unknown;
    try { parsed = typeof entry === 'object' && entry && typeof (entry as { signature?: unknown }).signature === 'string'
      ? JSON.parse((entry as { signature: string }).signature) : null; } catch { parsed = null; }
    const validSignature = Array.isArray(parsed) && parsed.length === 4 &&
      Object.hasOwn(CODES, String(parsed[0])) && typeof parsed[1] === 'number' && Number.isFinite(parsed[1]) &&
      Number.isInteger(parsed[2]) && Number.isInteger(parsed[3]);
    if (!record(entry) || !validId(entry.id) || typeof entry.signature !== 'string' || entry.signature.length > 128 || !validSignature ||
        !timestamp(entry.lastNotifiedAt) || entry.lastNotifiedAt > now || rules.some(rule => rule.id === entry.id)) continue;
    rules.push({ id: entry.id, signature: entry.signature, lastNotifiedAt: entry.lastNotifiedAt });
  }
  return { version: 1, rules };
}

function matches(rule: HealthAlertRule, node: TrendReport['nodes'][number]): boolean {
  if (node.coverage.state !== 'measured' || !Number.isSafeInteger(node.samples) || node.samples < rule.minSamples) return false;
  if (rule.metric === 'success-rate-below') return typeof node.successRatePercent === 'number' &&
    Number.isFinite(node.successRatePercent) && node.successRatePercent < rule.threshold;
  if (rule.metric === 'latency-above') return node.successes >= rule.minSamples && typeof node.medianLatencyMs === 'number' &&
    Number.isFinite(node.medianLatencyMs) && node.medianLatencyMs > rule.threshold;
  return typeof node.trend.deltaPercentagePoints === 'number' && Number.isFinite(node.trend.deltaPercentagePoints) &&
    node.trend.deltaPercentagePoints <= -rule.threshold;
}

export function evaluateHealthAlerts(config: unknown, trends: TrendReport, inputState?: unknown, nowMs = Date.now()) {
  const settings = normalizeHealthAlertRules(config);
  const now = timestamp(nowMs) ? nowMs : Date.now();
  const previous = normalizeHealthAlertState(inputState, now);
  const state: HealthAlertState = { version: 1, rules: [] };
  const active: Array<{ ruleId: string; code: string; matchedNodes: number; suppressed: boolean; notify: boolean }> = [];
  const notifications: string[] = [];
  for (const rule of settings.rules) {
    const policySignature = signature(rule);
    const retained = previous.rules.find(entry => entry.id === rule.id && entry.signature === policySignature);
    if (retained) state.rules.push(retained);
    if (!settings.enabled) continue;
    const matchedNodes = trends.nodes.slice(0, 100).filter(node => matches(rule, node)).length;
    if (!matchedNodes) continue;
    const suppressed = retained !== undefined && now - retained.lastNotifiedAt < rule.suppressSeconds * 1000;
    active.push({ ruleId: rule.id, code: CODES[rule.metric], matchedNodes, suppressed, notify: !suppressed });
    if (!suppressed) {
      if (retained) retained.lastNotifiedAt = now;
      else state.rules.push({ id: rule.id, signature: policySignature, lastNotifiedAt: now });
      if (!notifications.includes(CODES[rule.metric])) notifications.push(CODES[rule.metric]);
    }
  }
  return { state, report: { enabled: settings.enabled, evaluatedAt: new Date(now).toISOString(),
    scope: 'selected_nodes_retained_tcp_observations', nodeCount: Math.min(100, trends.nodes.length), active, notifications } };
}
