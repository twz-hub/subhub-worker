import { AUDIT_RETENTION_MS } from './audit-log';
import { DAY_MS, utcDay } from './free-policy';
import { normalizeProbeFairness, PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS, type ProbeFairness } from './probe-fairness';
import { PublicError } from './util';

const REVIEW_LIMIT = 48;
const REVIEW_ROUNDS = 2;
const TAG_EDIT_LIMIT = 128;
const FLIP_WINDOW_MS = 10 * 60_000;
const SPIKE_BASELINE_DAYS = 3;
const DEFAULT_SENSITIVITY = { revision: 0, rapidFlipThreshold: 4, spikeMinimum: 4, spikePeakMargin: 2 };
type ReviewSensitivity = typeof DEFAULT_SENSITIVITY;
const REVIEW_TAGS = ['confirmed', 'false_positive', 'needs_follow_up', 'policy_tuning', 'resolved'] as const;
type ReviewTag = typeof REVIEW_TAGS[number];
type TagEdit = [auditId: number, revision: number, at: number, before: number, after: number];
type TagAnomaly = { day: string; tag: ReviewTag; observed: number; threshold: number } & (
  { kind: 'rapid_flip'; windowMs: number } | { kind: 'added_spike' | 'removed_spike'; baseline: number[] }
);
const outcomeCounts = () => ({ rejected: 0, pending: 0, stable: 0, regressed: 0, rolled_back: 0 });
type ReviewOutcome = keyof ReturnType<typeof outcomeCounts>;
type Decision = ProbeFairness['recent'][number];
type Evidence = Pick<Decision, 'at' | 'budget' | 'selected' | 'sources' | 'recoveryLimit'> & {
  weightEffect: NonNullable<Decision['weightEffect']>;
};

interface RecoveryReview {
  auditId: number;
  at: number;
  status: 200 | 409;
  expectedDecisionAt: number;
  expectedCooldownUntil: number;
  decision: Evidence | null;
  rounds: Evidence[];
  tags: ReviewTag[];
  revision: number;
  taggedAt: number | null;
}

export interface ProbeRecoveryReviews {
  version: 1;
  entries: RecoveryReview[];
  tagEdits: TagEdit[];
  sensitivity: ReviewSensitivity;
}

function evidence(input: unknown): Evidence | null {
  const raw = input as Partial<Decision> | undefined;
  if (!raw?.weightEffect) return null;
  const decision = normalizeProbeFairness({ recent: [{ at: raw.at, budget: raw.budget, selected: raw.selected,
    sources: raw.sources, recoveryLimit: raw.recoveryLimit, weightEffect: raw.weightEffect, quotas: [], picks: [] }] }).recent[0];
  if (!decision?.weightEffect || decision.selected > decision.budget || decision.recoveryLimit > decision.budget ||
      decision.selected && !decision.sources) return null;
  const { at, budget, selected, sources, recoveryLimit, weightEffect } = decision;
  return { at, budget, selected, sources, recoveryLimit, weightEffect };
}

function reviewReason({ decision, expectedDecisionAt, expectedCooldownUntil, at }: RecoveryReview) {
  if (!decision) return 'no_decision';
  const effect = decision.weightEffect;
  if (decision.at !== expectedDecisionAt) return 'decision_changed';
  if (effect.weighting !== 'equal_surplus') return 'not_in_fallback';
  if (effect.rollbackCooldownUntil !== expectedCooldownUntil) return 'cooldown_changed';
  if (decision.at > at) return 'decision_in_future';
  if (effect.emergencyApprovedAt !== undefined) return 'already_approved';
  if (effect.rollbackCooldownUntil <= at) return 'cooldown_elapsed';
  if (effect.rollbackRoundsRemaining) return 'rounds_incomplete';
  if (effect.shadowRecoveryRounds !== PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS) return 'shadow_incomplete';
  return 'approved';
}

function reviewOutcome(entry: RecoveryReview): ReviewOutcome {
  if (entry.status === 409) return 'rejected';
  if (entry.rounds.some(round => round.weightEffect.rollbackRoundsRemaining > 0)) return 'rolled_back';
  if (entry.rounds.length < REVIEW_ROUNDS) return 'pending';
  return entry.rounds.some(round => round.weightEffect.regressionRounds) ? 'regressed' : 'stable';
}

function observeRounds(entry: RecoveryReview, candidates: unknown[], nowMs: number): RecoveryReview {
  if (reviewOutcome(entry) !== 'pending') return entry;
  let updated = entry;
  for (const candidate of candidates) {
    const round = evidence(candidate);
    if (!round?.selected || round.at > nowMs || round.at < entry.at ||
        round.at <= (updated.rounds.at(-1)?.at ?? entry.expectedDecisionAt) ||
        round.weightEffect.weighting !== 'adaptive_starvation') continue;
    updated = { ...updated, rounds: [...updated.rounds, round] };
    if (reviewOutcome(updated) !== 'pending') break;
  }
  return updated;
}

function retained(at: number, nowMs: number) {
  return Number.isSafeInteger(at) && at >= 0 && at <= nowMs && at > nowMs - AUDIT_RETENTION_MS;
}

function prune(state: ProbeRecoveryReviews, nowMs: number): ProbeRecoveryReviews {
  if (state.entries.every(entry => retained(entry.at, nowMs))) return state;
  return retainEntries(state, state.entries.filter(entry => retained(entry.at, nowMs)));
}

function retainEntries(state: ProbeRecoveryReviews, entries: RecoveryReview[]): ProbeRecoveryReviews {
  const retainedIds = new Set(entries.map(entry => entry.auditId));
  return { ...state, entries, tagEdits: state.tagEdits.filter(([auditId]) => retainedIds.has(auditId)) };
}

function readSensitivity(input: unknown, revision: unknown): ReviewSensitivity | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null;
  const { rapidFlipThreshold, spikeMinimum, spikePeakMargin } = input as Record<string, unknown>;
  if (typeof rapidFlipThreshold !== 'number' || !Number.isInteger(rapidFlipThreshold) || rapidFlipThreshold < 2 || rapidFlipThreshold > 10 ||
      typeof spikeMinimum !== 'number' || !Number.isInteger(spikeMinimum) || spikeMinimum < 2 || spikeMinimum > 16 ||
      typeof spikePeakMargin !== 'number' || !Number.isInteger(spikePeakMargin) || spikePeakMargin < 1 || spikePeakMargin > 8) return null;
  return { revision, rapidFlipThreshold, spikeMinimum, spikePeakMargin };
}

export function updateReviewSensitivity(state: ProbeRecoveryReviews, input: Record<string, unknown>): ProbeRecoveryReviews | null {
  const requested = readSensitivity(input, input.expectedRevision);
  if (!requested || input.action !== 'set_sensitivity' || Object.keys(input).length !== 5) {
    throw new PublicError('复盘异常检测配置无效，请指定版本、快速翻转次数（2–10）、突增下限（2–16）和峰值增量（1–8）');
  }
  const current = state.sensitivity;
  const unchanged = requested.rapidFlipThreshold === current.rapidFlipThreshold &&
    requested.spikeMinimum === current.spikeMinimum && requested.spikePeakMargin === current.spikePeakMargin;
  if (unchanged && (requested.revision === current.revision || requested.revision === current.revision - 1)) return state;
  if (requested.revision !== current.revision || current.revision === Number.MAX_SAFE_INTEGER) return null;
  return { ...state, sensitivity: { ...requested, revision: current.revision + 1 } };
}

function readTags(value: unknown): ReviewTag[] | null {
  if (!Array.isArray(value) || value.length > REVIEW_TAGS.length) return null;
  const tags = REVIEW_TAGS.filter(tag => value.includes(tag));
  return tags.length === value.length ? tags : null;
}

function storedTags(item: RecoveryReview, nowMs: number) {
  const { revision, taggedAt } = item;
  const tags = readTags(item.tags);
  if (!tags || !Number.isSafeInteger(revision) || revision < 1 || taggedAt === null ||
      !Number.isSafeInteger(taggedAt) || taggedAt < item.at || taggedAt > nowMs) {
    return { tags: [], revision: 0, taggedAt: null };
  }
  return { tags, revision, taggedAt };
}

function tagMask(tags: ReviewTag[]) {
  return tags.reduce((mask, tag) => mask | (1 << REVIEW_TAGS.indexOf(tag)), 0);
}

function normalizeTagEdits(input: unknown, entries: RecoveryReview[]) {
  const edits: TagEdit[] = [];
  if (!Array.isArray(input)) return edits;
  const expected = new Map(entries.map(entry => [entry.auditId, { entry, revision: entry.revision,
    latest: entry.taggedAt, mask: tagMask(entry.tags) }]));
  for (const row of input.slice(-TAG_EDIT_LIMIT).reverse()) {
    if (!Array.isArray(row) || row.length !== 5 || ![...row].every(Number.isSafeInteger)) continue;
    const [auditId, revision, at, before, after] = row;
    const cursor = expected.get(auditId);
    if (!cursor || cursor.latest === null || revision < 1 || revision !== cursor.revision ||
        at < cursor.entry.at || at > cursor.latest || revision === cursor.entry.revision && at !== cursor.latest ||
        before < 0 || before >= 2 ** REVIEW_TAGS.length || revision === 1 && before !== 0 ||
        after !== cursor.mask || before === after) continue;
    edits.push([auditId, revision, at, before, after]);
    cursor.latest = at;
    cursor.mask = before;
    cursor.revision--;
  }
  return edits.reverse();
}

export function normalizeProbeRecoveryReviews(input: unknown, nowMs = Date.now()): ProbeRecoveryReviews {
  const raw = input as Partial<ProbeRecoveryReviews> | undefined;
  const entries: RecoveryReview[] = [];
  if (raw?.version === 1 && Array.isArray(raw.entries)) for (const item of raw.entries.slice(-REVIEW_LIMIT)) {
    if (!item || !retained(item.at, nowMs) || !Number.isSafeInteger(item.auditId) || item.auditId < 1 ||
        entries.some(entry => entry.auditId === item.auditId) || item.status !== 200 && item.status !== 409 ||
        !Number.isSafeInteger(item.expectedDecisionAt) || item.expectedDecisionAt < 0 ||
        !Number.isSafeInteger(item.expectedCooldownUntil) || item.expectedCooldownUntil <= item.expectedDecisionAt) continue;
    const { auditId, at, status, expectedDecisionAt, expectedCooldownUntil } = item;
    const entry = { auditId, at, status, expectedDecisionAt, expectedCooldownUntil, decision: evidence(item.decision),
      rounds: [], ...storedTags(item, nowMs) };
    if ((reviewReason(entry) === 'approved') !== (status === 200)) continue;
    entries.push(observeRounds(entry, Array.isArray(item.rounds) ? item.rounds.slice(0, REVIEW_ROUNDS) : [], nowMs));
  }
  const stored = raw?.version === 1 ? raw.sensitivity : undefined;
  return { version: 1, entries: entries.sort((left, right) => left.auditId - right.auditId),
    tagEdits: normalizeTagEdits(raw?.tagEdits, entries),
    sensitivity: readSensitivity(stored, stored?.revision) ?? { ...DEFAULT_SENSITIVITY } };
}

export function recordProbeRecoveryReview(state: ProbeRecoveryReviews, fairnessBefore: ProbeFairness | undefined,
  expectedDecisionAt: number, expectedCooldownUntil: number, approved: boolean, auditId: number, nowMs = Date.now()): ProbeRecoveryReviews {
  const current = prune(state, nowMs);
  if (!Number.isSafeInteger(auditId) || auditId < 1 || current.entries.some(entry => entry.auditId === auditId)) return current;
  const entry: RecoveryReview = { auditId, at: nowMs, status: approved ? 200 : 409, expectedDecisionAt, expectedCooldownUntil,
    decision: evidence(fairnessBefore?.recent.at(-1)), rounds: [], tags: [], revision: 0, taggedAt: null };
  return retainEntries(current, [...current.entries, entry].slice(-REVIEW_LIMIT));
}

export function observeProbeRecovery(state: ProbeRecoveryReviews, fairnessAfter: ProbeFairness | undefined,
  nowMs = Date.now()): ProbeRecoveryReviews {
  const current = prune(state, nowMs);
  if (!fairnessAfter?.recent.length) return current;
  for (let index = current.entries.length - 1; index >= 0; index--) {
    const entry = current.entries[index];
    if (entry.status !== 200) continue;
    const observed = observeRounds(entry, fairnessAfter.recent, nowMs);
    if (entry === observed) return current;
    const entries = current.entries.slice();
    entries[index] = observed;
    return { ...current, entries };
  }
  return current;
}

export function updateProbeRecoveryTags(state: ProbeRecoveryReviews, input: Record<string, unknown>,
  nowMs = Date.now()): ProbeRecoveryReviews | null {
  const { auditId, expectedRevision } = input;
  const tags = readTags(input.tags);
  if (Object.keys(input).length !== 3 || !tags || typeof auditId !== 'number' || !Number.isSafeInteger(auditId) || auditId < 1 ||
      typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new PublicError('紧急恢复复盘编号、版本或结论标签无效');
  }
  const current = prune(state, nowMs);
  const entry = current.entries.find(item => item.auditId === auditId);
  if (!entry) return null;
  const unchanged = entry.tags.length === tags.length && tags.every((tag, index) => tag === entry.tags[index]);
  if (unchanged && (expectedRevision === entry.revision || expectedRevision === entry.revision - 1)) return current;
  if (expectedRevision !== entry.revision || entry.revision === Number.MAX_SAFE_INTEGER ||
      entry.taggedAt !== null && entry.taggedAt > nowMs) return null;
  const updated = { ...entry, tags, revision: entry.revision + 1, taggedAt: nowMs };
  const edit: TagEdit = [auditId, updated.revision, nowMs, tagMask(entry.tags), tagMask(tags)];
  return { ...current, entries: current.entries.map(item => item === entry ? updated : item),
    tagEdits: [...current.tagEdits, edit].slice(-TAG_EDIT_LIMIT) };
}

function reviewFilters(params: URLSearchParams) {
  const allowed = new Set(['tag', 'outcome', 'trendDays']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('紧急恢复复盘查询参数无效'); });
  const tag = params.get('tag'), outcome = params.get('outcome');
  if (tag !== null && tag !== 'untagged' && !REVIEW_TAGS.some(value => value === tag) ||
      outcome !== null && !Object.hasOwn(outcomeCounts(), outcome)) throw new PublicError('紧急恢复复盘筛选条件无效');
  const days = params.get('trendDays');
  if (days !== null && !/^[1-7]$/.test(days)) throw new PublicError('复盘标签趋势天数无效');
  return { filters: { tag, outcome }, trendDays: Number(days) };
}

function reviewStatistics(entries: { tags: ReviewTag[]; outcome: ReviewOutcome }[]) {
  const byOutcome = outcomeCounts();
  const byTag = Object.fromEntries(REVIEW_TAGS.map(tag => [tag, { total: 0, byOutcome: outcomeCounts() }]));
  let untagged = 0;
  for (const entry of entries) {
    byOutcome[entry.outcome]++;
    if (!entry.tags.length) untagged++;
    for (const tag of entry.tags) {
      byTag[tag].total++;
      byTag[tag].byOutcome[entry.outcome]++;
    }
  }
  return { total: entries.length, untagged, byOutcome, byTag };
}

function detectTagAnomalies(series: { day: string; edits: number }[], edits: TagEdit[], start: number, partial: boolean,
  { rapidFlipThreshold, spikeMinimum, spikePeakMargin }: ReviewSensitivity) {
  const anomalies: TagAnomaly[] = [];
  const spikeDays: string[] = [];
  if (partial) return { anomalies, spikeDays };
  for (let index = SPIKE_BASELINE_DAYS; index < series.length; index++) {
    const prior = series.slice(index - SPIKE_BASELINE_DAYS, index);
    if (prior.filter(day => day.edits > 0).length >= 2) spikeDays.push(series[index].day);
  }
  for (const [position, tag] of REVIEW_TAGS.entries()) {
    const bit = 1 << position;
    const windows = new Map<number, number[]>();
    const activity = series.map(() => ({ added: new Set<number>(), removed: new Set<number>(), peak: 0 }));
    for (const [auditId, , at, before, after] of edits) {
      if (!((before ^ after) & bit)) continue;
      const current = activity[Math.floor((at - start) / DAY_MS)];
      current[after & bit ? 'added' : 'removed'].add(auditId);
      const times = windows.get(auditId) ?? [];
      while (times.length && times[0] < at - FLIP_WINDOW_MS) times.shift();
      times.push(at);
      windows.set(auditId, times);
      current.peak = Math.max(current.peak, times.length);
    }
    for (const [index, current] of activity.entries()) {
      const { day } = series[index];
      if (current.peak >= rapidFlipThreshold) {
        anomalies.push({ day, tag, kind: 'rapid_flip', observed: current.peak, threshold: rapidFlipThreshold, windowMs: FLIP_WINDOW_MS });
      }
      if (!spikeDays.includes(day)) continue;
      const prior = activity.slice(index - SPIKE_BASELINE_DAYS, index);
      for (const direction of ['added', 'removed'] as const) {
        const baseline = prior.map(row => row[direction].size);
        const threshold = Math.max(spikeMinimum, baseline.reduce((total, count) => total + count, 0),
          Math.max(...baseline) + spikePeakMargin);
        const observed = current[direction].size;
        if (observed >= threshold) anomalies.push({ day, tag, kind: `${direction}_spike`, observed, threshold, baseline });
      }
    }
  }
  anomalies.sort((left, right) => left.day.localeCompare(right.day));
  return { anomalies, spikeDays };
}

function reviewTagTrend(entries: RecoveryReview[], { tagEdits, sensitivity }: ProbeRecoveryReviews, days: number, nowMs: number) {
  const start = (Math.floor(nowMs / DAY_MS) - days + 1) * DAY_MS;
  const series = Array.from({ length: days }, (_, index) => ({
    day: utcDay(start + index * DAY_MS), edits: 0, cleared: 0,
    byTag: Object.fromEntries(REVIEW_TAGS.map(tag => [tag, { added: 0, removed: 0, net: 0 }])),
  }));
  const selected = new Set(entries.filter(entry => entry.taggedAt !== null && entry.taggedAt >= start)
    .map(entry => entry.auditId));
  const missing = new Set(selected);
  const inRange: TagEdit[] = [];
  for (const edit of tagEdits) {
    const [auditId, revision, at, before, after] = edit;
    if (!selected.has(auditId)) continue;
    if (revision === 1 || at < start) missing.delete(auditId);
    if (at < start) continue;
    inRange.push(edit);
    const bucket = series[Math.floor((at - start) / DAY_MS)];
    bucket.edits++;
    if (!after) bucket.cleared++;
    for (const [index, tag] of REVIEW_TAGS.entries()) {
      const bit = 1 << index;
      if (!((before ^ after) & bit)) continue;
      const counts = bucket.byTag[tag];
      if (after & bit) counts.added++;
      else counts.removed++;
      counts.net = counts.added - counts.removed;
    }
  }
  const partial = missing.size > 0;
  return { days, series, partial, limit: TAG_EDIT_LIMIT, ...detectTagAnomalies(series, inRange, start, partial, sensitivity) };
}

export function probeRecoveryReviewView(state: ProbeRecoveryReviews, nowMs = Date.now(), params = new URLSearchParams()) {
  const { filters, trendDays } = reviewFilters(params);
  const normalized = normalizeProbeRecoveryReviews(state, nowMs);
  const entries = normalized.entries.reverse().map(entry => ({ ...entry,
    reason: reviewReason(entry), waivedMs: entry.status === 200 ? entry.expectedCooldownUntil - entry.at : 0,
    outcome: reviewOutcome(entry) })).filter(entry => {
      if (filters.outcome && filters.outcome !== entry.outcome) return false;
      if (filters.tag === 'untagged') return !entry.tags.length;
      return !filters.tag || entry.tags.some(tag => tag === filters.tag);
    });
  return { version: 1, generatedAt: nowMs, retentionMs: AUDIT_RETENTION_MS, limit: REVIEW_LIMIT,
    availableTags: [...REVIEW_TAGS], sensitivity: normalized.sensitivity, filters, statistics: reviewStatistics(entries), entries,
    ...(trendDays ? { tagTrend: reviewTagTrend(entries, normalized, trendDays, nowMs) } : {}) };
}
