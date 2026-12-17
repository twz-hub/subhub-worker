import { API_RATE_LIMITS } from './api-rate-limits';
import { readApiRateLimitReports, type ApiRateLimitReportClass, type ApiRateLimitReportCategory,
  type ApiRateLimitReportEntry } from './api-rate-limit-reports';
import { PublicError } from './util';

const MAX_RULES = 8;
const MAX_HISTORY = 256;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_SILENCE_MS = 30 * 86_400_000;
const PAGE_LIMIT = 50;
const categories = Object.keys(API_RATE_LIMITS).filter(category => category !== 'external_auth') as ApiRateLimitReportCategory[];
const pressures = ['normal', 'fairness', 'exhausted'] as const;
const severities = ['warning', 'critical'] as const;
const eventKinds = ['opened', 'escalated', 'reminder', 'recovered'] as const;
const fields = ['utilizationPercent', 'blockedByGlobal', 'blockedByOwner', 'blockedByFairness', 'globalPressure'] as const;

export type ApiRateLimitAlertPressure = typeof pressures[number];
export type ApiRateLimitAlertSeverity = typeof severities[number];
export type ApiRateLimitAlertEventKind = typeof eventKinds[number];

export interface ApiRateLimitAlertThresholds {
  utilizationPercent: number | null;
  blockedByGlobal: number | null;
  blockedByOwner: number | null;
  blockedByFairness: number | null;
  globalPressure: ApiRateLimitAlertPressure | null;
}

export interface ApiRateLimitAlertRule {
  id: string;
  category: ApiRateLimitReportCategory;
  warning: ApiRateLimitAlertThresholds;
  critical: ApiRateLimitAlertThresholds;
  recovery: ApiRateLimitAlertThresholds;
  reminderSeconds: number;
  silenceUntil: number | null;
}

export interface ApiRateLimitAlertConfig {
  enabled: boolean;
  rules: ApiRateLimitAlertRule[];
}

export interface ApiRateLimitAlertConfigState {
  version: 1;
  revision: number;
  config: ApiRateLimitAlertConfig;
}

export interface ApiRateLimitAlertObservation {
  utilizationPercent: number;
  globalPressure: ApiRateLimitAlertPressure;
  blockedByGlobal: number;
  blockedByOwner: number;
  blockedByFairness: number;
}

export interface ApiRateLimitAlertIncident {
  ruleId: string;
  category: ApiRateLimitReportCategory;
  severity: ApiRateLimitAlertSeverity;
  openedAt: number;
  lastNotifiedAt: number;
  updatedAt: number;
  lastReportId: number;
  observation: ApiRateLimitAlertObservation;
}

export interface ApiRateLimitAlertHistoryEntry {
  id: number;
  at: number;
  reportId: number;
  ruleId: string;
  category: ApiRateLimitReportCategory;
  kind: ApiRateLimitAlertEventKind;
  severity: ApiRateLimitAlertSeverity;
  reason: 'threshold_reached' | 'threshold_cleared' | 'rules_disabled' | 'rule_removed';
  delivery: 'sent' | 'silenced';
  observation: ApiRateLimitAlertObservation;
}

export interface ApiRateLimitAlertState {
  version: 1;
  lastReportId: number;
  sequence: number;
  incidents: ApiRateLimitAlertIncident[];
  history: ApiRateLimitAlertHistoryEntry[];
}

const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
const timestamp = (value: unknown): value is number => integer(value, 0, MAX_TIMESTAMP);
const validCategory = (value: unknown): value is ApiRateLimitReportCategory => categories.includes(value as ApiRateLimitReportCategory);
const validRuleId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const pressureRank = (value: ApiRateLimitAlertPressure) => pressures.indexOf(value);
const emptyThresholds = (): ApiRateLimitAlertThresholds => ({ utilizationPercent: null, blockedByGlobal: null,
  blockedByOwner: null, blockedByFairness: null, globalPressure: null });
const emptyConfig = (): ApiRateLimitAlertConfig => ({ enabled: false, rules: [] });
const emptyConfigState = (): ApiRateLimitAlertConfigState => ({ version: 1, revision: 0, config: emptyConfig() });
const emptyState = (): ApiRateLimitAlertState => ({ version: 1, lastReportId: 0, sequence: 0, incidents: [], history: [] });

function parseThresholds(value: unknown, label: string): ApiRateLimitAlertThresholds {
  if (!isRecord(value) || !exactKeys(value, fields)) throw new PublicError(`限流预警${label}阈值无效`);
  const utilizationPercent = value.utilizationPercent;
  const blockedByGlobal = value.blockedByGlobal;
  const blockedByOwner = value.blockedByOwner;
  const blockedByFairness = value.blockedByFairness;
  const globalPressure = value.globalPressure;
  if (utilizationPercent !== null && (typeof utilizationPercent !== 'number' || !Number.isFinite(utilizationPercent) ||
      utilizationPercent < 0 || utilizationPercent > 100 || Number(utilizationPercent.toFixed(2)) !== utilizationPercent) ||
      blockedByGlobal !== null && !integer(blockedByGlobal, 0, 128) ||
      blockedByOwner !== null && !integer(blockedByOwner, 0, 128) ||
      blockedByFairness !== null && !integer(blockedByFairness, 0, 128) ||
      globalPressure !== null && !pressures.includes(globalPressure as ApiRateLimitAlertPressure)) {
    throw new PublicError(`限流预警${label}阈值无效`);
  }
  return { utilizationPercent: utilizationPercent as number | null, blockedByGlobal: blockedByGlobal as number | null,
    blockedByOwner: blockedByOwner as number | null, blockedByFairness: blockedByFairness as number | null,
    globalPressure: globalPressure as ApiRateLimitAlertPressure | null };
}

function anyThreshold(thresholds: ApiRateLimitAlertThresholds): boolean {
  return fields.some(field => thresholds[field] !== null);
}

function parseRule(value: unknown): ApiRateLimitAlertRule {
  const baseKeys = ['id', 'category', 'warning', 'critical', 'recovery', 'reminderSeconds'];
  if (!isRecord(value) || !(exactKeys(value, baseKeys) || exactKeys(value, [...baseKeys, 'silenceUntil'])) ||
      !validRuleId(value.id) || !validCategory(value.category) || !integer(value.reminderSeconds, 60, 86_400)) {
    throw new PublicError('限流预警规则无效');
  }
  const silenceUntil = Object.hasOwn(value, 'silenceUntil') ? value.silenceUntil : null;
  if (silenceUntil !== null && !timestamp(silenceUntil)) throw new PublicError('限流预警静默截止时间无效');
  const warning = parseThresholds(value.warning, '警告');
  const critical = parseThresholds(value.critical, '严重');
  const recovery = parseThresholds(value.recovery, '恢复');
  if (!anyThreshold(warning) && !anyThreshold(critical)) throw new PublicError('限流预警规则必须设置触发阈值');
  for (const field of fields) {
    const warningValue = warning[field], criticalValue = critical[field], recoveryValue = recovery[field];
    if ((warningValue !== null || criticalValue !== null) && recoveryValue === null) {
      throw new PublicError('限流预警触发阈值必须配置恢复阈值');
    }
    if (field === 'globalPressure') {
      if (warningValue === 'normal' || criticalValue === 'normal' || recoveryValue === 'exhausted' ||
          typeof warningValue === 'string' && typeof recoveryValue === 'string' &&
            pressureRank(recoveryValue) >= pressureRank(warningValue) ||
          typeof criticalValue === 'string' && typeof recoveryValue === 'string' &&
            pressureRank(recoveryValue) >= pressureRank(criticalValue) ||
          typeof warningValue === 'string' && typeof criticalValue === 'string' &&
            pressureRank(criticalValue) < pressureRank(warningValue)) {
        throw new PublicError('限流预警压力阈值顺序无效');
      }
    } else {
      if (typeof recoveryValue === 'number' && typeof warningValue === 'number' && recoveryValue >= warningValue ||
          typeof recoveryValue === 'number' && typeof criticalValue === 'number' && recoveryValue >= criticalValue ||
          typeof warningValue === 'number' && typeof criticalValue === 'number' && criticalValue < warningValue) {
        throw new PublicError('限流预警恢复阈值必须低于触发阈值');
      }
    }
  }
  return { id: value.id, category: value.category, warning, critical, recovery,
    reminderSeconds: Number(value.reminderSeconds), silenceUntil: silenceUntil as number | null };
}

export function normalizeApiRateLimitAlertConfig(input: unknown): ApiRateLimitAlertConfig {
  if (!isRecord(input) || !exactKeys(input, ['enabled', 'rules']) || typeof input.enabled !== 'boolean' ||
      !Array.isArray(input.rules) || input.rules.length > MAX_RULES) throw new PublicError('限流预警配置无效');
  const rules = input.rules.map(parseRule);
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new PublicError('限流预警规则编号重复');
  return { enabled: input.enabled, rules };
}

export function readApiRateLimitAlertConfig(input: unknown) {
  if (input === undefined || input === null) return { state: emptyConfigState(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'config']) || input.version !== 1 || !integer(input.revision)) {
    return { state: emptyConfigState(), degraded: true };
  }
  try {
    return { state: { version: 1 as const, revision: input.revision, config: normalizeApiRateLimitAlertConfig(input.config) }, degraded: false };
  } catch {
    return { state: emptyConfigState(), degraded: true };
  }
}

export function updateApiRateLimitAlertConfig(input: unknown, command: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('限流预警配置更新时间无效');
  const read = readApiRateLimitAlertConfig(input);
  if (read.degraded) throw new PublicError('限流预警配置存储损坏');
  if (!isRecord(command) || !exactKeys(command, ['action', 'expectedRevision', 'config']) || command.action !== 'configure' ||
      !integer(command.expectedRevision)) throw new PublicError('限流预警配置更新参数无效');
  if (command.expectedRevision !== read.state.revision) throw new PublicError('限流预警配置版本冲突');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警配置版本已达上限');
  const config = normalizeApiRateLimitAlertConfig(command.config);
  if (config.rules.some(rule => rule.silenceUntil !== null && rule.silenceUntil > nowMs && rule.silenceUntil - nowMs > MAX_SILENCE_MS)) {
    throw new PublicError('限流预警静默期最多 30 日');
  }
  if (JSON.stringify(config) === JSON.stringify(read.state.config)) return { changed: false, state: read.state };
  return { changed: true, state: { version: 1 as const, revision: read.state.revision + 1, config } };
}

function observation(input: unknown): ApiRateLimitAlertObservation | null {
  if (!isRecord(input) || !exactKeys(input, fields) || typeof input.utilizationPercent !== 'number' ||
      !Number.isFinite(input.utilizationPercent) || input.utilizationPercent < 0 || input.utilizationPercent > 100 ||
      !pressures.includes(input.globalPressure as ApiRateLimitAlertPressure) || !integer(input.blockedByGlobal, 0, 128) ||
      !integer(input.blockedByOwner, 0, 128) || !integer(input.blockedByFairness, 0, 128)) return null;
  return { utilizationPercent: input.utilizationPercent, globalPressure: input.globalPressure as ApiRateLimitAlertPressure,
    blockedByGlobal: input.blockedByGlobal, blockedByOwner: input.blockedByOwner, blockedByFairness: input.blockedByFairness };
}

function observedClass(item: ApiRateLimitReportClass): ApiRateLimitAlertObservation {
  return { utilizationPercent: item.utilizationPercent, globalPressure: item.globalPressure,
    blockedByGlobal: item.blockedByGlobal, blockedByOwner: item.blockedByOwner, blockedByFairness: item.blockedByFairness };
}

function normalizeIncident(value: unknown, nowMs: number): ApiRateLimitAlertIncident | null {
  if (!isRecord(value) || !exactKeys(value, ['ruleId', 'category', 'severity', 'openedAt', 'lastNotifiedAt', 'updatedAt',
    'lastReportId', 'observation']) || !validRuleId(value.ruleId) || !validCategory(value.category) ||
      !severities.includes(value.severity as ApiRateLimitAlertSeverity) || !timestamp(value.openedAt) || value.openedAt > nowMs ||
      !timestamp(value.lastNotifiedAt) || value.lastNotifiedAt < value.openedAt || value.lastNotifiedAt > nowMs ||
      !timestamp(value.updatedAt) || value.updatedAt < value.openedAt || value.updatedAt > nowMs ||
      !integer(value.lastReportId, 1) || !observation(value.observation)) return null;
  return { ruleId: value.ruleId, category: value.category, severity: value.severity as ApiRateLimitAlertSeverity,
    openedAt: value.openedAt, lastNotifiedAt: value.lastNotifiedAt, updatedAt: value.updatedAt,
    lastReportId: value.lastReportId, observation: observation(value.observation)! };
}

function normalizeHistoryEntry(value: unknown, expectedId: number, nowMs: number, previousAt: number): ApiRateLimitAlertHistoryEntry | null {
  const baseKeys = ['id', 'at', 'reportId', 'ruleId', 'category', 'kind', 'severity', 'reason', 'observation'];
  if (!isRecord(value) || !(exactKeys(value, baseKeys) || exactKeys(value, [...baseKeys, 'delivery'])) ||
      value.id !== expectedId || !timestamp(value.at) || value.at < previousAt || value.at > nowMs ||
      !integer(value.reportId, 1) || !validRuleId(value.ruleId) || !validCategory(value.category) ||
      !eventKinds.includes(value.kind as ApiRateLimitAlertEventKind) || !severities.includes(value.severity as ApiRateLimitAlertSeverity) ||
      !['threshold_reached', 'threshold_cleared', 'rules_disabled', 'rule_removed'].includes(String(value.reason)) ||
      Object.hasOwn(value, 'delivery') && !['sent', 'silenced'].includes(String(value.delivery)) ||
      !observation(value.observation)) return null;
  if ((value.kind === 'opened' || value.kind === 'escalated' || value.kind === 'reminder') && value.reason !== 'threshold_reached' ||
      value.kind === 'recovered' && !['threshold_cleared', 'rules_disabled', 'rule_removed'].includes(String(value.reason))) return null;
  return { id: expectedId, at: value.at, reportId: value.reportId, ruleId: value.ruleId,
    category: value.category, kind: value.kind as ApiRateLimitAlertEventKind,
    severity: value.severity as ApiRateLimitAlertSeverity,
    reason: value.reason as ApiRateLimitAlertHistoryEntry['reason'],
    delivery: value.delivery === 'silenced' ? 'silenced' : 'sent', observation: observation(value.observation)! };
}

export function readApiRateLimitAlertState(input: unknown, nowMs = Date.now()) {
  const fail = () => ({ state: emptyState(), degraded: true, partial: false });
  if (!timestamp(nowMs)) return fail();
  if (input === undefined || input === null) return { state: emptyState(), degraded: false, partial: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'lastReportId', 'sequence', 'incidents', 'history']) || input.version !== 1 ||
      !integer(input.lastReportId) || !integer(input.sequence) || !Array.isArray(input.incidents) || input.incidents.length > MAX_RULES ||
      !Array.isArray(input.history) || input.history.length > MAX_HISTORY || input.history.length > input.sequence) return fail();
  const incidents = input.incidents.map(value => normalizeIncident(value, nowMs));
  if (incidents.some(value => !value) || new Set(incidents.map(value => `${value!.ruleId}\u0000${value!.category}`)).size !== incidents.length ||
      incidents.some(value => value!.lastReportId > Number(input.lastReportId))) return fail();
  const firstId = input.sequence - input.history.length + 1;
  const history: ApiRateLimitAlertHistoryEntry[] = [];
  let previousAt = -1;
  for (const [index, value] of input.history.entries()) {
    const entry = normalizeHistoryEntry(value, firstId + index, nowMs, previousAt);
    if (!entry) return fail();
    history.push(entry);
    previousAt = entry.at;
  }
  return { state: { version: 1 as const, lastReportId: input.lastReportId, sequence: input.sequence,
    incidents: incidents as ApiRateLimitAlertIncident[], history }, degraded: false, partial: input.sequence > history.length };
}

function incidentKey(ruleId: string, category: ApiRateLimitReportCategory): string {
  return `${ruleId}\u0000${category}`;
}

function matchesWarning(value: ApiRateLimitAlertObservation, thresholds: ApiRateLimitAlertThresholds): boolean {
  return fields.some(field => {
    const limit = thresholds[field];
    if (limit === null) return false;
    if (field === 'globalPressure') return pressureRank(value.globalPressure) >= pressureRank(limit as ApiRateLimitAlertPressure);
    return value[field] >= Number(limit);
  });
}

function matchesRecovery(value: ApiRateLimitAlertObservation, thresholds: ApiRateLimitAlertThresholds): boolean {
  return fields.every(field => {
    const limit = thresholds[field];
    if (limit === null) return true;
    if (field === 'globalPressure') return pressureRank(value.globalPressure) <= pressureRank(limit as ApiRateLimitAlertPressure);
    return value[field] <= Number(limit);
  });
}

function triggeredSeverity(value: ApiRateLimitAlertObservation, rule: ApiRateLimitAlertRule): ApiRateLimitAlertSeverity | null {
  if (matchesWarning(value, rule.critical)) return 'critical';
  if (matchesWarning(value, rule.warning)) return 'warning';
  return null;
}

function severityRank(value: ApiRateLimitAlertSeverity): number { return severities.indexOf(value); }

function appendEvent(state: ApiRateLimitAlertState, input: Omit<ApiRateLimitAlertHistoryEntry, 'id' | 'delivery'> &
  { delivery?: ApiRateLimitAlertHistoryEntry['delivery'] }): ApiRateLimitAlertHistoryEntry {
  const entry = { id: state.sequence + 1, ...input, delivery: input.delivery ?? 'sent' };
  if (state.sequence >= Number.MAX_SAFE_INTEGER) throw new PublicError('限流预警历史序号已达上限');
  state.sequence = entry.id;
  state.history = [...state.history, entry].slice(-MAX_HISTORY);
  return entry;
}

function recordEvent(state: ApiRateLimitAlertState, notifications: ApiRateLimitAlertHistoryEntry[],
  input: Omit<ApiRateLimitAlertHistoryEntry, 'id' | 'delivery'>, silenceUntil: number | null): ApiRateLimitAlertHistoryEntry {
  const delivery = silenceUntil !== null && input.at < silenceUntil ? 'silenced' : 'sent';
  const entry = appendEvent(state, { ...input, delivery });
  if (delivery === 'sent') notifications.push(entry);
  return entry;
}

function reportClass(entry: ApiRateLimitReportEntry, category: ApiRateLimitReportCategory): ApiRateLimitReportClass | null {
  return entry.classes.find(item => item.category === category) ?? null;
}

function skipped(state: ApiRateLimitAlertState | null, reason: 'config_degraded' | 'report_degraded' | 'state_degraded' | 'report_history_gap', nowMs: number) {
  return { version: 1 as const, scope: 'api_rate_limit_alert_evaluation' as const,
    generatedAt: new Date(nowMs).toISOString(), degraded: reason !== 'report_history_gap', skipped: reason,
    evaluatedReports: 0, notifications: [] as ApiRateLimitAlertHistoryEntry[], incidents: state?.incidents ?? [], state };
}

function readEvaluationConfig(input: unknown) {
  if (input === null || input === undefined || isRecord(input) && ('version' in input || 'revision' in input)) {
    return readApiRateLimitAlertConfig(input);
  }
  try {
    return { state: { version: 1 as const, revision: 0, config: normalizeApiRateLimitAlertConfig(input) }, degraded: false };
  } catch {
    return { state: emptyConfigState(), degraded: true };
  }
}

export function evaluateApiRateLimitAlerts(configInput: unknown, reportInput: unknown, alertStateInput?: unknown, nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('限流预警评估时间无效');
  const configRead = readEvaluationConfig(configInput);
  if (configRead.degraded) return skipped(null, 'config_degraded', nowMs);
  const reports = readApiRateLimitReports(reportInput, nowMs);
  const alertRead = readApiRateLimitAlertState(alertStateInput, nowMs);
  if (reports.degraded) return skipped(alertRead.degraded ? null : alertRead.state, 'report_degraded', nowMs);
  if (alertRead.degraded) return skipped(null, 'state_degraded', nowMs);
  const state = structuredClone(alertRead.state);
  const ruleByKey = new Map(configRead.state.config.rules.map(rule => [incidentKey(rule.id, rule.category), rule]));
  const notifications: ApiRateLimitAlertHistoryEntry[] = [];
  const newReports = reports.state.entries.filter(entry => entry.id > state.lastReportId);
  if (state.lastReportId > reports.state.sequence) return skipped(state, 'report_history_gap', nowMs);
  if (newReports.length && newReports[0].id > state.lastReportId + 1 || !reports.state.entries.length && reports.state.sequence > state.lastReportId) {
    state.lastReportId = reports.state.sequence;
    return skipped(state, 'report_history_gap', nowMs);
  }
  const active = new Map(state.incidents.map(incident => [incidentKey(incident.ruleId, incident.category), incident]));
  let evaluatedReports = 0;
  for (const entry of newReports) {
    evaluatedReports++;
    if (configRead.state.config.enabled) {
      for (const rule of configRead.state.config.rules) {
        const key = incidentKey(rule.id, rule.category);
        const metric = reportClass(entry, rule.category);
        if (!metric) continue;
        const current = observedClass(metric);
        const severity = triggeredSeverity(current, rule);
        const previous = active.get(key);
        if (!previous) {
          if (severity === null) continue;
          const incident: ApiRateLimitAlertIncident = { ruleId: rule.id, category: rule.category, severity,
            openedAt: entry.capturedAt, lastNotifiedAt: entry.capturedAt, updatedAt: entry.capturedAt,
            lastReportId: entry.id, observation: current };
          active.set(key, incident);
          recordEvent(state, notifications, { at: entry.capturedAt, reportId: entry.id, ruleId: rule.id,
            category: rule.category, kind: 'opened', severity, reason: 'threshold_reached', observation: current }, rule.silenceUntil);
          continue;
        }
        if (matchesRecovery(current, rule.recovery)) {
          active.delete(key);
          recordEvent(state, notifications, { at: entry.capturedAt, reportId: entry.id, ruleId: rule.id,
            category: rule.category, kind: 'recovered', severity: previous.severity,
            reason: 'threshold_cleared', observation: current }, rule.silenceUntil);
          continue;
        }
        const nextSeverity = severity !== null && severityRank(severity) > severityRank(previous.severity)
          ? severity : previous.severity;
        const escalated = nextSeverity !== previous.severity;
        const reminderDue = severity !== null && entry.capturedAt - previous.lastNotifiedAt >= rule.reminderSeconds * 1000;
        let incident = { ...previous, severity: nextSeverity, updatedAt: entry.capturedAt,
          lastReportId: entry.id, observation: current };
        if (escalated || reminderDue) {
          const kind = escalated ? 'escalated' as const : 'reminder' as const;
          incident = { ...incident, lastNotifiedAt: entry.capturedAt };
          recordEvent(state, notifications, { at: entry.capturedAt, reportId: entry.id, ruleId: rule.id,
            category: rule.category, kind, severity: nextSeverity, reason: 'threshold_reached', observation: current }, rule.silenceUntil);
        }
        active.set(key, incident);
      }
    }
    state.lastReportId = entry.id;
  }
  const nextIncidents: ApiRateLimitAlertIncident[] = [];
  for (const [key, incident] of active) {
    if (!configRead.state.config.enabled || !ruleByKey.has(key)) {
      const reason = configRead.state.config.enabled ? 'rule_removed' as const : 'rules_disabled' as const;
      const reportId = Math.max(1, state.lastReportId);
      recordEvent(state, notifications, { at: nowMs, reportId, ruleId: incident.ruleId,
        category: incident.category, kind: 'recovered', severity: incident.severity, reason,
        observation: incident.observation }, ruleByKey.get(key)?.silenceUntil ?? null);
      continue;
    }
    nextIncidents.push(incident);
  }
  state.incidents = nextIncidents;
  return { version: 1 as const, scope: 'api_rate_limit_alert_evaluation' as const,
    generatedAt: new Date(nowMs).toISOString(), degraded: false, skipped: null, evaluatedReports,
    notifications, incidents: state.incidents, state };
}

export interface ApiRateLimitAlertHistoryQuery {
  beforeId: number | null;
  ruleId: string | null;
  category: ApiRateLimitReportCategory | null;
  kind: ApiRateLimitAlertEventKind | null;
  fromAt: number | null;
  throughAt: number | null;
  limit: number;
}

function positive(value: string | null): number | null | undefined {
  return value === null ? null : /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

function parseTime(value: string | null): number | null | undefined {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return timestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : undefined;
}

export function parseApiRateLimitAlertHistoryQuery(params: URLSearchParams): ApiRateLimitAlertHistoryQuery {
  const allowed = new Set(['beforeId', 'ruleId', 'category', 'kind', 'from', 'through', 'limit']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const beforeId = positive(params.get('beforeId'));
  const ruleIdValue = params.get('ruleId');
  const ruleId = ruleIdValue === null ? null : validRuleId(ruleIdValue) ? ruleIdValue : undefined;
  const categoryValue = params.get('category');
  const category = categoryValue === null ? null : validCategory(categoryValue) ? categoryValue : undefined;
  const kindValue = params.get('kind');
  const kind = kindValue === null ? null : eventKinds.includes(kindValue as ApiRateLimitAlertEventKind)
    ? kindValue as ApiRateLimitAlertEventKind : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  const limitText = params.get('limit') ?? '25';
  const limit = /^(?:[1-9]|[1-4]\d|50)$/.test(limitText) ? Number(limitText) : undefined;
  if (invalid || beforeId === undefined || ruleId === undefined || category === undefined || kind === undefined ||
      fromAt === undefined || throughAt === undefined || limit === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt) throw new PublicError('限流预警历史查询参数无效');
  return { beforeId, ruleId, category, kind, fromAt, throughAt, limit };
}

export function queryApiRateLimitAlertHistory(input: unknown, query: ApiRateLimitAlertHistoryQuery, nowMs = Date.now()) {
  const read = readApiRateLimitAlertState(input, nowMs);
  if (!query || typeof query !== 'object' || query.beforeId !== null && !integer(query.beforeId, 1) ||
      query.ruleId !== null && !validRuleId(query.ruleId) || query.category !== null && !validCategory(query.category) ||
      query.kind !== null && !eventKinds.includes(query.kind) || query.fromAt !== null && !timestamp(query.fromAt) ||
      query.throughAt !== null && !timestamp(query.throughAt) || query.fromAt !== null && query.throughAt !== null &&
      query.fromAt > query.throughAt || !integer(query.limit, 1, PAGE_LIMIT)) throw new PublicError('限流预警历史查询参数无效');
  const selected = read.state.history.filter(entry => (query.ruleId === null || entry.ruleId === query.ruleId) &&
    (query.category === null || entry.category === query.category) && (query.kind === null || entry.kind === query.kind) &&
    (query.fromAt === null || entry.at >= query.fromAt) && (query.throughAt === null || entry.at <= query.throughAt));
  const before = query.beforeId === null ? selected : selected.filter(entry => entry.id < query.beforeId!);
  const entries = before.slice(-query.limit).reverse();
  return { version: 1 as const, scope: 'api_rate_limit_alert_history' as const, generatedAt: nowMs,
    sequence: read.state.sequence, degraded: read.degraded, partial: read.partial,
    total: selected.length, filters: { ruleId: query.ruleId, category: query.category, kind: query.kind,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    entries: read.degraded ? [] : entries,
    nextBefore: !read.degraded && before.length > entries.length ? entries.at(-1)?.id ?? null : null };
}

export interface ApiRateLimitAlertEscalationReportQuery {
  ruleId: string | null;
  category: ApiRateLimitReportCategory | null;
  fromAt: number | null;
  throughAt: number | null;
}

interface ApiRateLimitAlertEscalationDurations {
  paired: number;
  averageMs: number | null;
  maxMs: number | null;
  unpaired: number;
}

interface ApiRateLimitAlertEscalationReportGroup {
  ruleId: string;
  category: ApiRateLimitReportCategory;
  events: number;
  opened: number;
  escalated: number;
  reminders: number;
  recovered: number;
  delivered: number;
  silenced: number;
  escalationDelay: ApiRateLimitAlertEscalationDurations;
  recoveryDuration: ApiRateLimitAlertEscalationDurations;
}

const emptyDurations = (): ApiRateLimitAlertEscalationDurations => ({ paired: 0, averageMs: null, maxMs: null, unpaired: 0 });

function summarizeDurations(values: number[], unpaired: number): ApiRateLimitAlertEscalationDurations {
  return values.length ? { paired: values.length, averageMs: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length),
    maxMs: Math.max(...values), unpaired } : { ...emptyDurations(), unpaired };
}

export function parseApiRateLimitAlertEscalationReportQuery(params: URLSearchParams): ApiRateLimitAlertEscalationReportQuery {
  const allowed = new Set(['ruleId', 'category', 'from', 'through']);
  let invalid = false;
  params.forEach((_value, key) => { if (!allowed.delete(key) || params.getAll(key).length !== 1) invalid = true; });
  const ruleIdValue = params.get('ruleId');
  const ruleId = ruleIdValue === null ? null : validRuleId(ruleIdValue) ? ruleIdValue : undefined;
  const categoryValue = params.get('category');
  const category = categoryValue === null ? null : validCategory(categoryValue) ? categoryValue : undefined;
  const fromAt = parseTime(params.get('from'));
  const throughAt = parseTime(params.get('through'));
  if (invalid || ruleId === undefined || category === undefined || fromAt === undefined || throughAt === undefined ||
      fromAt !== null && throughAt !== null && fromAt > throughAt) {
    throw new PublicError('限流预警升级报表查询参数无效');
  }
  return { ruleId, category, fromAt, throughAt };
}

function validateEscalationQuery(query: ApiRateLimitAlertEscalationReportQuery, nowMs: number): void {
  if (!isRecord(query) || !exactKeys(query, ['ruleId', 'category', 'fromAt', 'throughAt']) ||
      query.ruleId !== null && !validRuleId(query.ruleId) ||
      query.category !== null && !validCategory(query.category) ||
      query.fromAt !== null && !timestamp(query.fromAt) || query.throughAt !== null && !timestamp(query.throughAt) ||
      query.fromAt !== null && query.fromAt > nowMs || query.throughAt !== null && query.throughAt > nowMs ||
      query.fromAt !== null && query.throughAt !== null && query.fromAt > query.throughAt) {
    throw new PublicError('限流预警升级报表查询参数无效');
  }
}

export function apiRateLimitAlertEscalationReport(input: unknown, query: ApiRateLimitAlertEscalationReportQuery,
  nowMs = Date.now()) {
  if (!timestamp(nowMs)) throw new PublicError('限流预警升级报表时间无效');
  validateEscalationQuery(query, nowMs);
  const read = readApiRateLimitAlertState(input, nowMs);
  const allEvents = read.degraded ? [] : read.state.history;
  const selected = allEvents.filter(entry => (query.ruleId === null || entry.ruleId === query.ruleId) &&
    (query.category === null || entry.category === query.category) &&
    (query.fromAt === null || entry.at >= query.fromAt) && (query.throughAt === null || entry.at <= query.throughAt));
  const selectedIds = new Set(selected.map(entry => entry.id));
  const groupKeys = new Set(selected.map(entry => incidentKey(entry.ruleId, entry.category)));
  const groups: ApiRateLimitAlertEscalationReportGroup[] = [];
  for (const key of groupKeys) {
    const events = allEvents.filter(entry => incidentKey(entry.ruleId, entry.category) === key);
    const selectedEvents = events.filter(entry => selectedIds.has(entry.id));
    const first = selectedEvents[0];
    if (!first) continue;
    const escalationDurations: number[] = [];
    const recoveryDurations: number[] = [];
    let escalationUnpaired = 0;
    let recoveryUnpaired = 0;
    let openedAt: number | null = null;
    for (const event of events) {
      if (event.kind === 'opened') {
        openedAt = event.at;
        continue;
      }
      if (event.kind === 'escalated' && selectedIds.has(event.id)) {
        if (openedAt === null) escalationUnpaired++;
        else escalationDurations.push(Math.max(0, event.at - openedAt));
      }
      if (event.kind === 'recovered' && selectedIds.has(event.id)) {
        if (openedAt === null) recoveryUnpaired++;
        else recoveryDurations.push(Math.max(0, event.at - openedAt));
        openedAt = null;
      }
    }
    const counts = { opened: 0, escalated: 0, reminders: 0, recovered: 0, delivered: 0, silenced: 0 };
    for (const event of selectedEvents) {
      if (event.kind === 'opened') counts.opened++;
      else if (event.kind === 'escalated') counts.escalated++;
      else if (event.kind === 'reminder') counts.reminders++;
      else counts.recovered++;
      if (event.delivery === 'silenced') counts.silenced++;
      else counts.delivered++;
    }
    groups.push({ ruleId: first.ruleId, category: first.category, events: selectedEvents.length, ...counts,
      escalationDelay: summarizeDurations(escalationDurations, escalationUnpaired),
      recoveryDuration: summarizeDurations(recoveryDurations, recoveryUnpaired) });
  }
  groups.sort((first, second) => categories.indexOf(first.category) - categories.indexOf(second.category) ||
    (first.ruleId < second.ruleId ? -1 : first.ruleId > second.ruleId ? 1 : 0));
  const total = groups.reduce((aggregate, group) => ({ events: aggregate.events + group.events,
    opened: aggregate.opened + group.opened, escalated: aggregate.escalated + group.escalated,
    reminders: aggregate.reminders + group.reminders, recovered: aggregate.recovered + group.recovered,
    delivered: aggregate.delivered + group.delivered, silenced: aggregate.silenced + group.silenced }),
  { events: 0, opened: 0, escalated: 0, reminders: 0, recovered: 0, delivered: 0, silenced: 0 });
  const history = read.state.history;
  return { version: 1 as const, scope: 'api_rate_limit_alert_escalation_report' as const, generatedAt: nowMs,
    degraded: read.degraded, partial: read.degraded || read.partial,
    coverage: { sequence: read.state.sequence, retainedEvents: history.length,
      retainedFromId: history[0]?.id ?? null, retainedThroughId: history.at(-1)?.id ?? null,
      truncated: read.partial },
    filters: { ruleId: query.ruleId, category: query.category,
      from: query.fromAt === null ? null : new Date(query.fromAt).toISOString(),
      through: query.throughAt === null ? null : new Date(query.throughAt).toISOString() },
    totals: total, groups };
}
