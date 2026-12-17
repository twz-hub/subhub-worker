import type { buildHealthTrends } from './health-trends';
import { PublicError, sha256 } from './util';

type Trends = ReturnType<typeof buildHealthTrends>;
export interface ScoreSnapshot {
  nodeId: string;
  score: number | null;
  samples: number;
  successes?: number;
  failures?: number;
  coverage: 'measured' | 'insufficient';
  at: number;
  observedThrough: number;
  windowDays: number;
}
export interface ScoreSnapshotsState { version: 1; snapshots: ScoreSnapshot[] }
export const SCORE_SNAPSHOT_LIMITS = Object.freeze({ maxNodes: 100, maxSnapshots: 500, maxPerNode: 10,
  minimumIntervalMs: 3_600_000, retentionMs: 30 * 86_400_000, maxReportAgeMs: 300_000 });
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const days = [1, 7, 14, 30];

function sampleShares({ samples, coverage }: Trends['nodes'][number]) {
  const total = samples + coverage.skippedSamples + coverage.invalidSamples;
  const share = (count: number) => coverage.historyOversized || !total ? null : Math.round(count * 1000 / total) / 10;
  return { measuredSampleSharePercent: share(samples), invalidSampleSharePercent: share(coverage.invalidSamples),
    skippedSampleSharePercent: share(coverage.skippedSamples) };
}

function scoreChange(current: number | null, previous: number | null) {
  if (previous === null) return current === null ? 'bothUnscored' : 'newlyScored';
  if (current === null) return 'noLongerScored';
  return current > previous ? 'higher' : current < previous ? 'lower' : 'unchanged';
}

function summarizeSnapshotHistory(current: number | null, snapshots: ScoreSnapshot[]) {
  const scores = snapshots.map(item => item.score).filter(score => score !== null);
  let consecutiveDrops = 0, consecutiveGains = 0;
  let newer = current;
  for (const { score } of snapshots) {
    if (newer === null || score === null || newer === score) break;
    if (newer < score && !consecutiveGains) consecutiveDrops++;
    else if (newer > score && !consecutiveDrops) consecutiveGains++;
    else break;
    newer = score;
  }
  return { priorSnapshots: snapshots.length, scoredSnapshots: scores.length,
    minimumScore: scores.length ? Math.min(...scores) : null, maximumScore: scores.length ? Math.max(...scores) : null,
    consecutiveDrops, consecutiveGains };
}

export function explainHealthScores(trends: Trends, history: ReturnType<typeof scoreSnapshotReport> | null = null) {
  const observedThrough = Date.parse(trends.generatedAt);
  const byNode = new Map(history?.nodes.map(node => [node.id, node.snapshots]));
  const snapshotSummary = history ? { higher: 0, lower: 0, unchanged: 0, newlyScored: 0,
    noLongerScored: 0, bothUnscored: 0, noBaseline: 0 } : null;
  const nodes = trends.nodes.slice(0, SCORE_SNAPSHOT_LIMITS.maxNodes).map(node => {
    const prior = byNode.get(node.id)?.slice(0, SCORE_SNAPSHOT_LIMITS.maxPerNode).filter(item =>
      item.nodeId === node.id && item.windowDays === trends.window.days && item.observedThrough < observedThrough) ?? [];
    const previous = prior[0];
    const snapshotComparison = previous ? {
      state: scoreChange(node.score, previous.score), previousObservedThrough: previous.observedThrough,
      observationIntervalMs: observedThrough - previous.observedThrough,
      previousScore: previous.score, previousSamples: previous.samples, sampleDelta: node.samples - previous.samples,
      scoreDelta: node.score === null || previous.score === null ? null : node.score - previous.score,
      evidenceDelta: previous.successes === undefined || previous.failures === undefined ? null : {
        successes: node.successes - previous.successes, failures: node.failures - previous.failures,
        successRatePercentagePoints: node.samples === 0 || previous.samples === 0 ? null :
          Math.round((node.successes * 10_000 / node.samples - previous.successes * 10_000 / previous.samples)) / 100,
      },
    } as const : null;
    if (snapshotSummary) snapshotSummary[snapshotComparison?.state ?? 'noBaseline']++;
    return { id: node.id, score: node.score, snapshotComparison,
      snapshotHistory: history ? summarizeSnapshotHistory(node.score, prior) : null,
      samplesUntilScored: Math.max(0, trends.scoring.minimumSamples - node.samples),
      samplesUntilTrend: Math.max(0, trends.scoring.trendMinimumSamples - node.samples),
      ...sampleShares(node),
      evidence: { samples: node.samples, successes: node.successes, failures: node.failures,
        successRatePercent: node.successRatePercent, skippedSamples: node.coverage.skippedSamples,
        invalidSamples: node.coverage.invalidSamples, historyOversized: node.coverage.historyOversized,
        firstMeasuredAt: node.coverage.firstMeasuredAt, lastMeasuredAt: node.coverage.lastMeasuredAt },
      scoreDerivation: { numerator: node.successes, denominator: node.samples,
        unroundedSuccessRatePercent: node.samples ? node.successes * 100 / node.samples : null,
        roundedSuccessRatePercent: node.successRatePercent, integerScore: node.score,
        integerRoundingDelta: node.score === null || node.successRatePercent === null ? null :
          Math.round((node.score - node.successRatePercent) * 10) / 10,
        roundingRule: 'Math.round_non_negative_half_up' },
      explanation: node.score === null ? 'INSUFFICIENT_MEASURED_SAMPLES' : 'RETAINED_TCP_SUCCESS_PERCENTAGE',
      trend: { direction: node.trend.direction, deltaPercentagePoints: node.trend.deltaPercentagePoints,
        explanation: node.trend.deltaPercentagePoints === null ? 'INSUFFICIENT_TREND_SAMPLES' : 'EARLY_LATE_SUCCESS_RATE_COMPARISON' } };
  });
  return { version: 1, scope: 'selected_nodes_retained_tcp_score_explanations', generatedAt: trends.generatedAt,
    window: { days: trends.window.days, from: trends.window.from, through: trends.window.through, timezone: 'UTC' },
    method: { name: trends.scoring.method, expression: 'round(round(successes / samples * 1000) / 10)',
      minimumSamples: trends.scoring.minimumSamples, maximumRetainedSamplesPerNode: 40, latencyAffectsScore: false,
      regionalObservationsAffectScore: false, notAnSla: true },
    snapshotSummary, nodes };
}

function snapshot(value: unknown, nowMs: number, maxAgeMs = SCORE_SNAPSHOT_LIMITS.retentionMs): ScoreSnapshot | null {
  if (!record(value) || !validId(value.nodeId) || !Number.isSafeInteger(value.samples) || Number(value.samples) < 0 || Number(value.samples) > 40 ||
      !Number.isSafeInteger(value.at) || Number(value.at) > nowMs || Number(value.at) <= nowMs - maxAgeMs ||
      !Number.isSafeInteger(value.observedThrough) || Number(value.observedThrough) < 0 || Number(value.observedThrough) > Number(value.at) ||
      Number(value.at) - Number(value.observedThrough) > SCORE_SNAPSHOT_LIMITS.maxReportAgeMs || !days.includes(Number(value.windowDays)) ||
      typeof value.windowDays !== 'number') return null;
  const measured = Number(value.samples) >= 3;
  if (value.coverage !== (measured ? 'measured' : 'insufficient') || (measured
    ? !Number.isInteger(value.score) || Number(value.score) < 0 || Number(value.score) > 100 : value.score !== null)) return null;
  const hasSuccesses = Object.hasOwn(value, 'successes');
  const hasFailures = Object.hasOwn(value, 'failures');
  if (hasSuccesses !== hasFailures) return null;
  if (hasSuccesses) {
    if (!Number.isSafeInteger(value.successes) || Number(value.successes) < 0 || Number(value.successes) > Number(value.samples) ||
        !Number.isSafeInteger(value.failures) || Number(value.failures) < 0 || Number(value.failures) > Number(value.samples) ||
        Number(value.successes) + Number(value.failures) !== Number(value.samples)) return null;
    const expectedScore = measured ? Math.round(Math.round(Number(value.successes) * 1000 / Number(value.samples)) / 10) : null;
    if (value.score !== expectedScore) return null;
  }
  return { nodeId: value.nodeId, score: measured ? Number(value.score) : null, samples: Number(value.samples),
    ...(hasSuccesses ? { successes: Number(value.successes), failures: Number(value.failures) } : {}),
    coverage: measured ? 'measured' : 'insufficient', at: Number(value.at), observedThrough: Number(value.observedThrough), windowDays: value.windowDays };
}

export function normalizeScoreSnapshots(input: unknown, nowMs = Date.now(), maxAgeMs = SCORE_SNAPSHOT_LIMITS.retentionMs): ScoreSnapshotsState {
  if (!record(input) || input.version !== 1 || !Array.isArray(input.snapshots) || input.snapshots.length > SCORE_SNAPSHOT_LIMITS.maxSnapshots) {
    return { version: 1, snapshots: [] };
  }
  const candidates = input.snapshots.map(value => snapshot(value, nowMs, maxAgeMs)).filter((value): value is ScoreSnapshot => value !== null)
    .sort((first, second) => second.at - first.at || first.nodeId.localeCompare(second.nodeId));
  const counts = new Map<string, number>(), snapshots: ScoreSnapshot[] = [];
  for (const value of candidates) {
    if (!counts.has(value.nodeId) && counts.size >= SCORE_SNAPSHOT_LIMITS.maxNodes) continue;
    const previous = snapshots.filter(item => item.nodeId === value.nodeId);
    if (previous.length >= SCORE_SNAPSHOT_LIMITS.maxPerNode || previous.some(item => item.at - value.at < SCORE_SNAPSHOT_LIMITS.minimumIntervalMs)) continue;
    counts.set(value.nodeId, (counts.get(value.nodeId) || 0) + 1);
    snapshots.push(value);
  }
  return { version: 1, snapshots };
}

export interface ScoreSnapshotRetentionPolicy { maxAgeDays: 7 | 14 | 30; keepPerNode: number }
export interface ScoreSnapshotRetentionPreview {
  version: 1;
  scope: 'score_snapshot_retention';
  generatedAt: number;
  policy: ScoreSnapshotRetentionPolicy;
  sourceSnapshots: number;
  retainedSnapshots: number;
  removedSnapshots: number;
  removedBy: { age: number; perNodeLimit: number };
  removals: Array<{ nodeId: string; at: number; reason: 'age' | 'perNodeLimit' }>;
  fingerprint: string;
}

const retentionDayMs = 86_400_000;

function parseScoreSnapshotRetentionPolicy(value: unknown): ScoreSnapshotRetentionPolicy {
  if (!record(value) || Object.keys(value).sort().join(',') !== 'keepPerNode,maxAgeDays' ||
      (value.maxAgeDays !== 7 && value.maxAgeDays !== 14 && value.maxAgeDays !== 30) || !Number.isSafeInteger(value.keepPerNode) ||
      Number(value.keepPerNode) < 1 || Number(value.keepPerNode) > SCORE_SNAPSHOT_LIMITS.maxPerNode) {
    throw new PublicError('评分快照保留策略无效');
  }
  return { maxAgeDays: value.maxAgeDays, keepPerNode: Number(value.keepPerNode) };
}

function readScoreSnapshotRetentionState(input: unknown, nowMs: number): ScoreSnapshotsState {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
    throw new PublicError('评分快照保留时间无效');
  }
  if (input === undefined || input === null) return { version: 1, snapshots: [] };
  if (!record(input) || Object.keys(input).length !== 2 || input.version !== 1 || !Array.isArray(input.snapshots) ||
      input.snapshots.length > SCORE_SNAPSHOT_LIMITS.maxSnapshots) {
    throw new PublicError('评分快照存储损坏');
  }
  const snapshots: ScoreSnapshot[] = [];
  for (const candidate of input.snapshots) {
    const value = snapshot(candidate, nowMs, Number.MAX_SAFE_INTEGER);
    if (!value || Object.keys(candidate).length !== Object.keys(value).length) throw new PublicError('评分快照存储损坏');
    snapshots.push(value);
  }
  const nodeIds = new Set(snapshots.map(value => value.nodeId));
  if (nodeIds.size > SCORE_SNAPSHOT_LIMITS.maxNodes) throw new PublicError('评分快照存储损坏');
  snapshots.sort((first, second) => second.at - first.at || first.nodeId.localeCompare(second.nodeId, 'en'));
  const previousAt = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const value of snapshots) {
    const previous = previousAt.get(value.nodeId);
    const count = counts.get(value.nodeId) ?? 0;
    if (count >= SCORE_SNAPSHOT_LIMITS.maxPerNode ||
        previous !== undefined && previous - value.at < SCORE_SNAPSHOT_LIMITS.minimumIntervalMs) {
      throw new PublicError('评分快照存储损坏');
    }
    previousAt.set(value.nodeId, value.at);
    counts.set(value.nodeId, count + 1);
  }
  return { version: 1, snapshots };
}

function retentionSelection(state: ScoreSnapshotsState, policy: ScoreSnapshotRetentionPolicy, nowMs: number) {
  const cutoff = nowMs - policy.maxAgeDays * retentionDayMs;
  const retained: ScoreSnapshot[] = [];
  const removals: ScoreSnapshotRetentionPreview['removals'] = [];
  const retainedPerNode = new Map<string, number>();
  for (const item of state.snapshots) {
    if (item.at <= cutoff) {
      removals.push({ nodeId: item.nodeId, at: item.at, reason: 'age' });
      continue;
    }
    const count = retainedPerNode.get(item.nodeId) ?? 0;
    if (count >= policy.keepPerNode) {
      removals.push({ nodeId: item.nodeId, at: item.at, reason: 'perNodeLimit' });
      continue;
    }
    retainedPerNode.set(item.nodeId, count + 1);
    retained.push(item);
  }
  return { retained, removals };
}

async function scoreSnapshotRetentionPlan(input: unknown, policyInput: unknown, nowMs: number) {
  const policy = parseScoreSnapshotRetentionPolicy(policyInput);
  const state = readScoreSnapshotRetentionState(input, nowMs);
  const selection = retentionSelection(state, policy, nowMs);
  const removedBy = { age: selection.removals.filter(item => item.reason === 'age').length,
    perNodeLimit: selection.removals.filter(item => item.reason === 'perNodeLimit').length };
  const fingerprint = await sha256(JSON.stringify({ operation: 'score_snapshot_retention_v1',
    state: state.snapshots, policy, retained: selection.retained.map(item => [item.nodeId, item.at]),
    removals: selection.removals }));
  const preview: ScoreSnapshotRetentionPreview = { version: 1, scope: 'score_snapshot_retention', generatedAt: nowMs, policy,
    sourceSnapshots: state.snapshots.length, retainedSnapshots: selection.retained.length,
    removedSnapshots: selection.removals.length, removedBy, removals: selection.removals, fingerprint };
  return { preview, retained: selection.retained };
}

export async function previewScoreSnapshotRetention(input: unknown, policyInput: unknown, nowMs = Date.now()) {
  return (await scoreSnapshotRetentionPlan(input, policyInput, nowMs)).preview;
}

export async function applyScoreSnapshotRetention(input: unknown, request: unknown, nowMs = Date.now()) {
  if (!record(request) || Object.keys(request).sort().join(',') !== 'confirmed,fingerprint,keepPerNode,maxAgeDays' ||
      request.confirmed !== true || typeof request.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(request.fingerprint)) {
    throw new PublicError('评分快照保留确认无效');
  }
  const { preview, retained } = await scoreSnapshotRetentionPlan(input, {
    maxAgeDays: request.maxAgeDays, keepPerNode: request.keepPerNode,
  }, nowMs);
  if (request.fingerprint !== preview.fingerprint) throw new PublicError('评分快照保留预览已变更，请重新预览');
  return { state: { version: 1 as const, snapshots: retained }, applied: true, changed: preview.removedSnapshots > 0,
    removedSnapshots: preview.removedSnapshots, removedBy: preview.removedBy, fingerprint: preview.fingerprint };
}

export function captureScoreSnapshots(input: unknown, trends: Trends, nowMs = Date.now()) {
  const state = normalizeScoreSnapshots(input, nowMs);
  const observedThrough = Date.parse(trends.generatedAt);
  if (!Number.isSafeInteger(observedThrough) || observedThrough > nowMs || nowMs - observedThrough > SCORE_SNAPSHOT_LIMITS.maxReportAgeMs ||
      !days.includes(trends.window.days) || trends.nodes.length > SCORE_SNAPSHOT_LIMITS.maxNodes ||
      trends.nodes.some(node => !validId(node.id)) || new Set(trends.nodes.map(node => node.id)).size !== trends.nodes.length) {
    throw new PublicError('评分快照需要最新的有界健康报告');
  }
  let captured = 0;
  const retainedNodes = new Set(state.snapshots.map(item => item.nodeId));
  for (const node of trends.nodes) {
    if (!retainedNodes.has(node.id) && retainedNodes.size >= SCORE_SNAPSHOT_LIMITS.maxNodes) continue;
    const previous = state.snapshots.find(item => item.nodeId === node.id);
    if (previous && (nowMs - previous.at < SCORE_SNAPSHOT_LIMITS.minimumIntervalMs || previous.observedThrough >= observedThrough)) continue;
    const value = snapshot({ nodeId: node.id, score: node.score, samples: node.samples,
      successes: node.successes, failures: node.failures, coverage: node.coverage.state,
      at: nowMs, observedThrough, windowDays: trends.window.days }, nowMs);
    if (!value) throw new PublicError('评分快照报告无效');
    state.snapshots.unshift(value);
    retainedNodes.add(node.id);
    captured++;
  }
  state.snapshots = state.snapshots.sort((first, second) => second.at - first.at || first.nodeId.localeCompare(second.nodeId)).slice(0, SCORE_SNAPSHOT_LIMITS.maxSnapshots);
  return { state: normalizeScoreSnapshots(state, nowMs), captured, skipped: trends.nodes.length - captured };
}

export function scoreSnapshotReport(input: unknown, nodeIds: string[], nowMs = Date.now()) {
  if (!Array.isArray(nodeIds) || nodeIds.length > SCORE_SNAPSHOT_LIMITS.maxNodes || nodeIds.some(nodeId => !validId(nodeId)) ||
      new Set(nodeIds).size !== nodeIds.length) throw new PublicError('评分快照节点选择无效');
  const state = normalizeScoreSnapshots(input, nowMs);
  const byNode = new Map<string, ScoreSnapshot[]>(nodeIds.map(id => [id, []]));
  for (const item of state.snapshots) byNode.get(item.nodeId)?.push(item);
  return { version: 1, scope: 'explicit_retained_tcp_score_snapshots', limits: SCORE_SNAPSHOT_LIMITS,
    nodes: [...byNode].map(([id, snapshots]) => ({ id, snapshots })) };
}
