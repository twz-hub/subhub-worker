import { normalizeScoreSnapshots, SCORE_SNAPSHOT_LIMITS, type ScoreSnapshot } from './score-explanations';
import { PublicError, sha256 } from './util';

const WINDOWS = [1, 7, 14, 30] as const;
const METRICS = ['score-drop', 'success-rate-drop'] as const;
const HOUR_MS = 3_600_000;
const MAX_TIMESTAMP = 8_640_000_000_000_000;
const MAX_RULES = 8;
const MAX_ACTIVE_INCIDENTS = SCORE_SNAPSHOT_LIMITS.maxNodes * MAX_RULES;

export type ScoreSnapshotDeltaMetric = typeof METRICS[number];
export type ScoreSnapshotDeltaWindowDays = typeof WINDOWS[number];

export interface ScoreSnapshotDeltaAlertRule {
  id: string;
  metric: ScoreSnapshotDeltaMetric;
  windowDays: ScoreSnapshotDeltaWindowDays;
  threshold: number;
  recoveryThreshold: number;
  minSamples: number;
  maxAgeHours: number;
  maxGapHours: number;
  suppressSeconds: number;
}

export interface ScoreSnapshotDeltaAlertRules {
  enabled: boolean;
  rules: ScoreSnapshotDeltaAlertRule[];
}

export interface ScoreSnapshotDeltaAlertRulesState {
  version: 1;
  revision: number;
  config: ScoreSnapshotDeltaAlertRules;
}

interface ActiveIncident {
  ruleId: string;
  nodeId: string;
  windowDays: ScoreSnapshotDeltaWindowDays;
  signature: string;
  openedAt: number;
  lastNotifiedAt: number;
  lastObservedThrough: number;
  lastDelta: number;
}

export interface ScoreSnapshotDeltaAlertState {
  version: 1;
  incidents: ActiveIncident[];
}

type UnknownReason = 'missing_snapshot' | 'missing_baseline' | 'insufficient_samples' | 'stale_snapshot' |
  'observation_gap_too_large' | 'legacy_evidence_unavailable';
type EvaluationStatus = 'clear' | 'opened' | 'ongoing' | 'recovery_pending' | 'recovered' | 'unknown';
type NotificationKind = 'opened' | 'reminder' | 'recovered';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function isTimestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP;
}

function validRuleId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

function parseRule(value: unknown): ScoreSnapshotDeltaAlertRule {
  const keys = ['id', 'metric', 'windowDays', 'threshold', 'recoveryThreshold', 'minSamples', 'maxAgeHours', 'maxGapHours',
    'suppressSeconds'];
  if (!isRecord(value) || !exactKeys(value, keys) || !validRuleId(value.id) ||
      !METRICS.includes(value.metric as ScoreSnapshotDeltaMetric) || !WINDOWS.includes(value.windowDays as ScoreSnapshotDeltaWindowDays) ||
      typeof value.threshold !== 'number' || !Number.isFinite(value.threshold) || value.threshold <= 0 || value.threshold > 100 ||
      typeof value.recoveryThreshold !== 'number' || !Number.isFinite(value.recoveryThreshold) ||
      value.recoveryThreshold < 0 || value.recoveryThreshold >= value.threshold ||
      !Number.isSafeInteger(value.minSamples) || Number(value.minSamples) < 3 || Number(value.minSamples) > 40 ||
      !Number.isSafeInteger(value.maxAgeHours) || Number(value.maxAgeHours) < 1 || Number(value.maxAgeHours) > 720 ||
      !Number.isSafeInteger(value.maxGapHours) || Number(value.maxGapHours) < 1 || Number(value.maxGapHours) > 720 ||
      !Number.isSafeInteger(value.suppressSeconds) || Number(value.suppressSeconds) < 60 || Number(value.suppressSeconds) > 86_400 ||
      value.metric === 'score-drop' && (!Number.isInteger(value.threshold) || !Number.isInteger(value.recoveryThreshold)) ||
      Number(value.threshold.toFixed(2)) !== value.threshold ||
      Number(value.recoveryThreshold.toFixed(2)) !== value.recoveryThreshold) {
    throw new PublicError('评分快照差异告警规则无效');
  }
  return { id: value.id, metric: value.metric as ScoreSnapshotDeltaMetric,
    windowDays: value.windowDays as ScoreSnapshotDeltaWindowDays, threshold: value.threshold,
    recoveryThreshold: value.recoveryThreshold, minSamples: Number(value.minSamples), maxAgeHours: Number(value.maxAgeHours),
    maxGapHours: Number(value.maxGapHours), suppressSeconds: Number(value.suppressSeconds) };
}

export function normalizeScoreSnapshotDeltaAlertRules(input: unknown): ScoreSnapshotDeltaAlertRules {
  if (!isRecord(input) || !exactKeys(input, ['enabled', 'rules']) || typeof input.enabled !== 'boolean' ||
      !Array.isArray(input.rules) || input.rules.length > MAX_RULES) throw new PublicError('评分快照差异告警配置无效');
  const rules = input.rules.map(parseRule);
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new PublicError('评分快照差异告警规则编号重复');
  return { enabled: input.enabled, rules };
}

export function readScoreSnapshotDeltaAlertRules(input: unknown) {
  const empty = (): ScoreSnapshotDeltaAlertRulesState => ({ version: 1, revision: 0,
    config: { enabled: false, rules: [] } });
  if (input === undefined || input === null) return { state: empty(), degraded: false };
  if (!isRecord(input) || !exactKeys(input, ['version', 'revision', 'config']) || input.version !== 1 ||
      !Number.isSafeInteger(input.revision) || Number(input.revision) < 0) return { state: empty(), degraded: true };
  try {
    return { state: { version: 1 as const, revision: Number(input.revision),
      config: normalizeScoreSnapshotDeltaAlertRules(input.config) }, degraded: false };
  } catch {
    return { state: empty(), degraded: true };
  }
}

export function updateScoreSnapshotDeltaAlertRules(input: unknown, commandInput: unknown) {
  const read = readScoreSnapshotDeltaAlertRules(input);
  if (read.degraded) throw new PublicError('评分快照差异告警配置存储损坏');
  if (!isRecord(commandInput) || !exactKeys(commandInput, ['action', 'expectedRevision', 'config']) ||
      commandInput.action !== 'configure' || !Number.isSafeInteger(commandInput.expectedRevision) ||
      Number(commandInput.expectedRevision) < 0) throw new PublicError('评分快照差异告警更新参数无效');
  if (read.state.revision !== commandInput.expectedRevision) throw new PublicError('评分快照差异告警版本冲突');
  if (read.state.revision >= Number.MAX_SAFE_INTEGER) throw new PublicError('评分快照差异告警版本已达上限');
  const config = normalizeScoreSnapshotDeltaAlertRules(commandInput.config);
  if (JSON.stringify(config) === JSON.stringify(read.state.config)) return { changed: false, state: read.state };
  return { changed: true, state: { version: 1 as const, revision: read.state.revision + 1, config } };
}

function normalizeSnapshotInput(input: unknown, nowMs: number): ScoreSnapshot[] {
  if (input === undefined || input === null) return [];
  if (!isRecord(input) || !exactKeys(input, ['version', 'snapshots']) || input.version !== 1 ||
      !Array.isArray(input.snapshots) || input.snapshots.length > SCORE_SNAPSHOT_LIMITS.maxSnapshots) {
    throw new PublicError('评分快照存储损坏');
  }
  const normalized = normalizeScoreSnapshots(input, nowMs, Number.MAX_SAFE_INTEGER);
  if (normalized.snapshots.length !== input.snapshots.length) throw new PublicError('评分快照存储损坏');
  const allowedKeys = ['nodeId', 'score', 'samples', 'coverage', 'at', 'observedThrough', 'windowDays'];
  for (const value of input.snapshots) {
    if (!isRecord(value) || Object.keys(value).some(key => !allowedKeys.includes(key) && key !== 'successes' && key !== 'failures') ||
        Object.hasOwn(value, 'successes') !== Object.hasOwn(value, 'failures')) throw new PublicError('评分快照存储损坏');
  }
  return normalized.snapshots;
}

function normalizeIncident(value: unknown, nowMs: number): ActiveIncident {
  const keys = ['ruleId', 'nodeId', 'windowDays', 'signature', 'openedAt', 'lastNotifiedAt', 'lastObservedThrough', 'lastDelta'];
  if (!isRecord(value) || !exactKeys(value, keys) || !validRuleId(value.ruleId) ||
      typeof value.nodeId !== 'string' || !/^[\w-]{1,128}$/.test(value.nodeId) ||
      !WINDOWS.includes(value.windowDays as ScoreSnapshotDeltaWindowDays) || typeof value.signature !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.signature) || !isTimestamp(value.openedAt) || value.openedAt > nowMs ||
      !isTimestamp(value.lastNotifiedAt) || value.lastNotifiedAt < value.openedAt || value.lastNotifiedAt > nowMs ||
      !isTimestamp(value.lastObservedThrough) || value.lastObservedThrough > nowMs ||
      typeof value.lastDelta !== 'number' || !Number.isFinite(value.lastDelta) || value.lastDelta < -100 || value.lastDelta > 100) {
    throw new PublicError('评分快照差异告警状态损坏');
  }
  return { ruleId: value.ruleId, nodeId: value.nodeId, windowDays: value.windowDays as ScoreSnapshotDeltaWindowDays,
    signature: value.signature, openedAt: Number(value.openedAt), lastNotifiedAt: Number(value.lastNotifiedAt),
    lastObservedThrough: Number(value.lastObservedThrough), lastDelta: value.lastDelta };
}

export function normalizeScoreSnapshotDeltaAlertState(input: unknown, nowMs = Date.now()): ScoreSnapshotDeltaAlertState {
  if (!isTimestamp(nowMs)) throw new PublicError('评分快照差异告警状态时间无效');
  if (input === undefined || input === null) return { version: 1, incidents: [] };
  if (!isRecord(input) || !exactKeys(input, ['version', 'incidents']) || input.version !== 1 ||
      !Array.isArray(input.incidents) || input.incidents.length > MAX_ACTIVE_INCIDENTS) {
    throw new PublicError('评分快照差异告警状态损坏');
  }
  const incidents = input.incidents.map(value => normalizeIncident(value, nowMs));
  const keys = incidents.map(value => `${value.ruleId}\u0000${value.nodeId}\u0000${value.windowDays}`);
  if (new Set(keys).size !== keys.length) throw new PublicError('评分快照差异告警状态损坏');
  return { version: 1, incidents };
}

interface SnapshotEvaluation {
  current: ScoreSnapshot;
  baseline: ScoreSnapshot;
  delta: number;
}

function compareSnapshots(rule: ScoreSnapshotDeltaAlertRule, snapshots: ScoreSnapshot[], nodeId: string, nowMs: number):
  { result: SnapshotEvaluation; reason?: never } | { result?: never; reason: UnknownReason } {
  const matching = snapshots.filter(snapshot => snapshot.nodeId === nodeId && snapshot.windowDays === rule.windowDays)
    .sort((first, second) => second.observedThrough - first.observedThrough || second.at - first.at);
  const current = matching[0];
  if (!current) return { reason: 'missing_snapshot' };
  const baseline = matching.find(snapshot => snapshot.observedThrough < current.observedThrough);
  if (!baseline) return { reason: 'missing_baseline' };
  if (current.coverage !== 'measured' || baseline.coverage !== 'measured' || current.score === null || baseline.score === null ||
      current.samples < rule.minSamples || baseline.samples < rule.minSamples) return { reason: 'insufficient_samples' };
  if (nowMs - current.observedThrough > rule.maxAgeHours * HOUR_MS) return { reason: 'stale_snapshot' };
  if (current.observedThrough - baseline.observedThrough > rule.maxGapHours * HOUR_MS) return { reason: 'observation_gap_too_large' };
  if (rule.metric === 'success-rate-drop' && (current.successes === undefined || baseline.successes === undefined)) {
    return { reason: 'legacy_evidence_unavailable' };
  }
  const delta = rule.metric === 'score-drop'
    ? current.score - baseline.score
    : Math.round((current.successes! / current.samples - baseline.successes! / baseline.samples) * 10_000) / 100;
  return { result: { current, baseline, delta } };
}

function incidentKey(ruleId: string, nodeId: string, windowDays: number): string {
  return `${ruleId}\u0000${nodeId}\u0000${windowDays}`;
}

export async function evaluateScoreSnapshotDeltaAlerts(configInput: unknown, snapshotsInput: unknown,
  stateInput?: unknown, nowMs = Date.now()) {
  if (!isTimestamp(nowMs)) throw new PublicError('评分快照差异告警时间无效');
  const config = normalizeScoreSnapshotDeltaAlertRules(configInput);
  const snapshots = normalizeSnapshotInput(snapshotsInput, nowMs);
  const previous = normalizeScoreSnapshotDeltaAlertState(stateInput, nowMs);
  const generatedAt = new Date(nowMs).toISOString();
  if (!config.enabled || !config.rules.length) {
    return { version: 1 as const, scope: 'score_snapshot_delta_alerts' as const, generatedAt,
      evaluations: [] as Array<Record<string, unknown>>, notifications: [] as Array<Record<string, unknown>>,
      incidents: [] as Array<Record<string, unknown>>, state: { version: 1 as const, incidents: [] } };
  }
  const signatures = new Map<string, string>();
  for (const rule of config.rules) signatures.set(rule.id, await sha256(JSON.stringify(rule)));
  const priorByKey = new Map(previous.incidents.map(incident => [incidentKey(incident.ruleId, incident.nodeId,
    incident.windowDays), incident]));
  const nextIncidents: ActiveIncident[] = [];
  const evaluations: Array<Record<string, unknown>> = [];
  const notifications: Array<Record<string, unknown>> = [];
  const activeViews: Array<Record<string, unknown>> = [];
  for (const rule of config.rules) {
    const signature = signatures.get(rule.id)!;
    const priorNodeIds = previous.incidents.filter(incident => incident.ruleId === rule.id && incident.windowDays === rule.windowDays)
      .map(incident => incident.nodeId);
    const currentNodeIds = snapshots.filter(snapshot => snapshot.windowDays === rule.windowDays).map(snapshot => snapshot.nodeId);
    const nodeIds = [...new Set([...priorNodeIds, ...currentNodeIds])].sort();
    for (const nodeId of nodeIds) {
      const key = incidentKey(rule.id, nodeId, rule.windowDays);
      const stored = priorByKey.get(key);
      const prior = stored?.signature === signature ? stored : undefined;
      const evaluated = compareSnapshots(rule, snapshots, nodeId, nowMs);
      if (!evaluated.result) {
        evaluations.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays, metric: rule.metric,
          status: 'unknown' as EvaluationStatus,
          reason: evaluated.reason, delta: null, threshold: rule.threshold, active: !!prior,
          lastKnownDelta: prior?.lastDelta ?? null });
        if (prior) {
          nextIncidents.push(prior);
          activeViews.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays, metric: rule.metric,
            status: 'evidence_unknown' as const, reason: evaluated.reason, lastKnownDelta: prior.lastDelta,
            threshold: rule.threshold, recoveryThreshold: rule.recoveryThreshold,
            openedAt: new Date(prior.openedAt).toISOString(), lastNotifiedAt: new Date(prior.lastNotifiedAt).toISOString() });
        }
        continue;
      }
      const { current, baseline, delta } = evaluated.result;
      const meetsThreshold = delta <= -rule.threshold;
      const hasRecovered = delta >= -rule.recoveryThreshold;
      let status: EvaluationStatus;
      if (meetsThreshold) {
        const notify = !prior || current.observedThrough > prior.lastObservedThrough &&
          nowMs - prior.lastNotifiedAt >= rule.suppressSeconds * 1000;
        const next: ActiveIncident = { ruleId: rule.id, nodeId, windowDays: rule.windowDays, signature,
          openedAt: prior?.openedAt ?? nowMs, lastNotifiedAt: notify ? nowMs : prior.lastNotifiedAt,
          lastObservedThrough: current.observedThrough, lastDelta: delta };
        nextIncidents.push(next);
        status = prior ? 'ongoing' : 'opened';
        if (notify) notifications.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays,
          code: rule.metric === 'score-drop' ? 'SCORE_SNAPSHOT_SCORE_DROP' : 'SCORE_SNAPSHOT_SUCCESS_RATE_DROP',
          kind: prior ? 'reminder' as NotificationKind : 'opened' as NotificationKind,
          delta, threshold: rule.threshold, currentObservedThrough: new Date(current.observedThrough).toISOString(),
          baselineObservedThrough: new Date(baseline.observedThrough).toISOString() });
      } else if (prior && !hasRecovered) {
        nextIncidents.push({ ...prior, lastObservedThrough: current.observedThrough, lastDelta: delta });
        status = 'recovery_pending';
      } else if (prior) {
        status = 'recovered';
        notifications.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays,
          code: rule.metric === 'score-drop' ? 'SCORE_SNAPSHOT_SCORE_RECOVERED' : 'SCORE_SNAPSHOT_SUCCESS_RATE_RECOVERED',
          kind: 'recovered' as NotificationKind, delta, threshold: rule.threshold,
          currentObservedThrough: new Date(current.observedThrough).toISOString(),
          baselineObservedThrough: new Date(baseline.observedThrough).toISOString() });
      } else {
        status = 'clear';
      }
      evaluations.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays, metric: rule.metric, status,
        reason: null, delta,
        threshold: rule.threshold, active: nextIncidents.some(incident => incidentKey(incident.ruleId, incident.nodeId,
          incident.windowDays) === key) });
      const active = nextIncidents.find(incident => incidentKey(incident.ruleId, incident.nodeId, incident.windowDays) === key);
      if (active) activeViews.push({ ruleId: rule.id, nodeId, windowDays: rule.windowDays, metric: rule.metric,
        status: status === 'recovery_pending' ? status : 'active', delta, threshold: rule.threshold,
        recoveryThreshold: rule.recoveryThreshold, openedAt: new Date(active.openedAt).toISOString(),
        lastNotifiedAt: new Date(active.lastNotifiedAt).toISOString(), currentObservedThrough: new Date(current.observedThrough).toISOString(),
        baselineObservedThrough: new Date(baseline.observedThrough).toISOString() });
    }
  }

  if (nextIncidents.length > MAX_ACTIVE_INCIDENTS) throw new PublicError('评分快照差异告警事件超过容量限制');
  nextIncidents.sort((first, second) => first.ruleId.localeCompare(second.ruleId) || first.nodeId.localeCompare(second.nodeId));
  evaluations.sort((first, second) => String(first.ruleId).localeCompare(String(second.ruleId)) ||
    String(first.nodeId).localeCompare(String(second.nodeId)));
  return { version: 1 as const, scope: 'score_snapshot_delta_alerts' as const, generatedAt,
    evaluations, notifications, incidents: activeViews, state: { version: 1 as const, incidents: nextIncidents } };
}
