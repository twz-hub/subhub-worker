import { AUDIT_RETENTION_MS } from './audit-log';
import { DAY_MS, utcDay } from './free-policy';
import { normalizeProbeFairness, PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS, type ProbeFairness } from './probe-fairness';
import { PublicError } from './util';

const REVIEW_LIMIT = 48;
const REVIEW_ROUNDS = 2;
const TAG_EDIT_LIMIT = 128;
const FLIP_WINDOW_MS = 10 * 60_000;
const SPIKE_BASELINE_DAYS = 3;
const CALIBRATION_DAYS = 6;
const ROLLBACK_LIMIT = 16;
const DEFAULT_SENSITIVITY = { revision: 0, rapidFlipThreshold: 4, spikeMinimum: 4, spikePeakMargin: 2 };
const SENSITIVITY_BOUNDS = { rapidFlipThreshold: [2, 10], spikeMinimum: [2, 16], spikePeakMargin: [1, 8] } as const;
type ReviewSensitivity = typeof DEFAULT_SENSITIVITY;
interface CalibrationRollback {
  at: number;
  appliedAt: number;
  before: ReviewSensitivity;
  after: ReviewSensitivity;
}
type CalibrationOutcome = 'applied' | 'unchanged' | 'insufficient_history' | 'partial_history';
interface AutoCalibration {
  nextAt: number;
  lastRun: { at: number; outcome: CalibrationOutcome; previous: ReviewSensitivity } | null;
  applied?: { at: number; previous: ReviewSensitivity; current: ReviewSensitivity } | null;
}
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
  autoCalibration?: AutoCalibration;
  calibrationRollbacks?: CalibrationRollback[];
  calibrationIncompleteThrough?: number;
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
  if (state.calibrationRollbacks?.some(item => !retained(item.at, nowMs))) {
    const { calibrationRollbacks = [], ...rest } = state;
    const remaining = calibrationRollbacks.filter(item => retained(item.at, nowMs));
    state = remaining.length ? { ...rest, calibrationRollbacks: remaining } : rest;
  }
  if (state.entries.every(entry => retained(entry.at, nowMs))) return state;
  return retainEntries(state, state.entries.filter(entry => retained(entry.at, nowMs)), nowMs);
}

function calibrationCoverage(state: Partial<ProbeRecoveryReviews>, retainedIds: Set<number>, nowMs: number) {
  let lostAt = state.calibrationIncompleteThrough;
  if (Array.isArray(state.entries)) for (const entry of state.entries) {
    if (!entry || retainedIds.has(entry.auditId) || !Number.isSafeInteger(entry.revision) || entry.revision < 1 || entry.taggedAt === null ||
        !Number.isSafeInteger(entry.taggedAt) || entry.taggedAt > nowMs) continue;
    lostAt = Math.max(lostAt ?? 0, entry.taggedAt);
  }
  return typeof lostAt === 'number' && retained(lostAt, nowMs) ? lostAt : undefined;
}

function retainEntries(state: ProbeRecoveryReviews, entries: RecoveryReview[], nowMs: number): ProbeRecoveryReviews {
  const retainedIds = new Set(entries.map(entry => entry.auditId));
  const { calibrationIncompleteThrough: _previous, ...current } = state;
  const calibrationIncompleteThrough = calibrationCoverage(state, retainedIds, nowMs);
  return { ...current, entries, tagEdits: state.tagEdits.filter(([auditId]) => retainedIds.has(auditId)),
    ...(calibrationIncompleteThrough !== undefined && { calibrationIncompleteThrough }) };
}

function boundedThreshold(field: keyof typeof SENSITIVITY_BOUNDS, value: number) {
  const [minimum, maximum] = SENSITIVITY_BOUNDS[field];
  return Math.max(minimum, Math.min(maximum, value));
}

function validThreshold(field: keyof typeof SENSITIVITY_BOUNDS, value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && boundedThreshold(field, value) === value;
}

function readSensitivity(input: unknown, revision: unknown): ReviewSensitivity | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null;
  const { rapidFlipThreshold, spikeMinimum, spikePeakMargin } = input as Record<string, unknown>;
  if (!validThreshold('rapidFlipThreshold', rapidFlipThreshold) || !validThreshold('spikeMinimum', spikeMinimum) ||
      !validThreshold('spikePeakMargin', spikePeakMargin)) return null;
  return { revision, rapidFlipThreshold, spikeMinimum, spikePeakMargin };
}

const nextMidnight = (nowMs: number) => (Math.floor(nowMs / DAY_MS) + 1) * DAY_MS;

function sameThresholds(left: ReviewSensitivity, right: ReviewSensitivity) {
  return left.rapidFlipThreshold === right.rapidFlipThreshold && left.spikeMinimum === right.spikeMinimum &&
    left.spikePeakMargin === right.spikePeakMargin;
}

function readAppliedCalibration(raw: AutoCalibration['applied'], current: ReviewSensitivity,
  lastRun: NonNullable<AutoCalibration['lastRun']>): AutoCalibration['applied'] {
  if (raw === undefined && lastRun.outcome === 'applied') raw = { at: lastRun.at, previous: lastRun.previous, current };
  if (!raw || !Number.isSafeInteger(raw.at) || raw.at < 0 || raw.at > lastRun.at) return;
  const previous = readSensitivity(raw.previous, raw.previous?.revision);
  const applied = readSensitivity(raw.current, raw.current?.revision);
  if (!previous?.revision || previous.revision + 1 !== current.revision || sameThresholds(previous, current) ||
      !applied || applied.revision !== current.revision || !sameThresholds(applied, current)) return;
  if (lastRun.outcome === 'applied') {
    if (raw.at !== lastRun.at || !sameThresholds(previous, lastRun.previous)) return;
  } else if (nextMidnight(raw.at) > lastRun.at || !sameThresholds(current, lastRun.previous)) return;
  return { at: raw.at, previous, current };
}

function readAutoCalibration(raw: AutoCalibration | undefined, current: ReviewSensitivity, nowMs: number): AutoCalibration | undefined {
  if (!raw || !current.revision || !Number.isSafeInteger(raw.nextAt) || raw.nextAt < DAY_MS ||
      raw.nextAt % DAY_MS !== 0 || raw.nextAt > nextMidnight(nowMs)) return;
  const { nextAt, lastRun } = raw;
  if (lastRun === null) return { nextAt, lastRun };
  if (!lastRun || !Number.isSafeInteger(lastRun.at) || lastRun.at < 0 || lastRun.at > nowMs || nextMidnight(lastRun.at) !== nextAt) return;
  const { at, outcome } = lastRun;
  if (outcome !== 'applied' && outcome !== 'unchanged' && outcome !== 'insufficient_history' && outcome !== 'partial_history') return;
  const previous = readSensitivity(lastRun.previous, lastRun.previous?.revision);
  if (!previous || previous.revision + Number(outcome === 'applied') !== current.revision) return;
  const applied = readAppliedCalibration(raw.applied, current, lastRun);
  return { nextAt, lastRun: { at, outcome, previous },
    ...(applied || outcome === 'applied' ? { applied: applied ?? null } : {}) };
}

function calibrationRollback(auto: AutoCalibration | undefined) {
  const applied = auto?.applied;
  if (!applied || applied.current.revision === Number.MAX_SAFE_INTEGER) return null;
  const expectedRevision = applied.current.revision;
  return { appliedAt: applied.at, expectedRevision, restore: { ...applied.previous, revision: expectedRevision + 1 } };
}

function readCalibrationRollbacks(input: unknown, current: ReviewSensitivity, nowMs: number) {
  const records: CalibrationRollback[] = [];
  if (!Array.isArray(input)) return records;
  for (const row of input.slice(-ROLLBACK_LIMIT).reverse()) {
    if (!row || !retained(row.at, nowMs) || !Number.isSafeInteger(row.appliedAt) || row.appliedAt < 0 || row.appliedAt > row.at) continue;
    const before = readSensitivity(row.before, row.before?.revision);
    const after = readSensitivity(row.after, row.after?.revision);
    const later = records.at(-1);
    if (!before || !after || before.revision < 2 || after.revision !== before.revision + 1 || sameThresholds(before, after) ||
        after.revision > current.revision || after.revision === current.revision && !sameThresholds(after, current) ||
        later && (after.revision + 1 >= later.before.revision || row.at > later.appliedAt)) continue;
    records.push({ at: row.at, appliedAt: row.appliedAt, before, after });
  }
  return records.reverse();
}

export function calibrationRollbackHistory(state: ProbeRecoveryReviews, params: URLSearchParams, nowMs = Date.now()) {
  const before = params.get('before'), count = params.get('limit');
  if (params.get('history') !== 'rollbacks' || params.size !== 1 + Number(before !== null) + Number(count !== null) ||
      before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))) ||
      count !== null && (!/^[1-9]\d?$/.test(count) || Number(count) > ROLLBACK_LIMIT)) {
    throw new PublicError('校准回滚记录查询参数无效');
  }
  const records = readCalibrationRollbacks(state.calibrationRollbacks, state.sensitivity, nowMs);
  const matches = records.reverse().filter(entry => before === null || entry.after.revision < Number(before));
  const entries = matches.slice(0, count ? Number(count) : ROLLBACK_LIMIT);
  return { history: 'rollbacks' as const, retentionMs: AUDIT_RETENTION_MS, limit: ROLLBACK_LIMIT, entries,
    nextBefore: matches.length > entries.length ? entries.at(-1)!.after.revision : null };
}

export function updateReviewSensitivity(state: ProbeRecoveryReviews, input: Record<string, unknown>, nowMs = Date.now()): ProbeRecoveryReviews | null {
  const { autoCalibration, ...manual } = state;
  const current = state.sensitivity;
  if (input.action === 'rollback_calibration') {
    const { expectedRevision, confirmed } = input;
    if (Object.keys(input).length !== 3 || confirmed !== true || typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new PublicError('回滚校准需要版本和明确确认');
    const before = readSensitivity(current, current.revision);
    if (!before) return null;
    const rollback = calibrationRollback(readAutoCalibration(autoCalibration, before, nowMs));
    if (!rollback || rollback.expectedRevision !== expectedRevision) return null;
    const records = readCalibrationRollbacks(state.calibrationRollbacks, before, nowMs);
    records.push({ at: nowMs, appliedAt: rollback.appliedAt, before, after: { ...rollback.restore } });
    return { ...manual, sensitivity: rollback.restore, calibrationRollbacks: records.slice(-ROLLBACK_LIMIT) };
  }
  if (input.action === 'set_auto_calibration') {
    const { expectedRevision, enabled } = input;
    if (Object.keys(input).length !== 3 || typeof enabled !== 'boolean' || typeof expectedRevision !== 'number' ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new PublicError('自动校准需要版本和启用状态');
    if (expectedRevision !== current.revision) return null;
    if (enabled === Boolean(autoCalibration)) return state;
    if (current.revision === Number.MAX_SAFE_INTEGER) return null;
    return { ...manual, sensitivity: { ...current, revision: current.revision + 1 },
      ...(enabled && { autoCalibration: { nextAt: nextMidnight(nowMs), lastRun: null } }) };
  }
  const requested = readSensitivity(input, input.expectedRevision);
  if (!requested || input.action !== 'set_sensitivity' || Object.keys(input).length !== 5) {
    throw new PublicError('复盘异常检测配置无效，请指定版本、快速翻转次数（2–10）、突增下限（2–16）和峰值增量（1–8）');
  }
  const unchanged = sameThresholds(requested, current);
  if (!autoCalibration && unchanged && (requested.revision === current.revision || requested.revision === current.revision - 1)) return state;
  if (requested.revision !== current.revision || current.revision === Number.MAX_SAFE_INTEGER) return null;
  return { ...manual, sensitivity: { ...requested, revision: current.revision + 1 } };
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
  const sensitivity = readSensitivity(stored, stored?.revision) ?? { ...DEFAULT_SENSITIVITY };
  const autoCalibration = readAutoCalibration(raw?.autoCalibration, sensitivity, nowMs);
  const calibrationRollbacks = readCalibrationRollbacks(raw?.calibrationRollbacks, sensitivity, nowMs);
  const calibrationIncompleteThrough = raw?.version === 1 ? calibrationCoverage(raw, new Set(entries.map(entry => entry.auditId)), nowMs) : undefined;
  return { version: 1, entries: entries.sort((left, right) => left.auditId - right.auditId),
    tagEdits: normalizeTagEdits(raw?.tagEdits, entries), sensitivity, ...(autoCalibration && { autoCalibration }),
    ...(calibrationRollbacks.length && { calibrationRollbacks }),
    ...(calibrationIncompleteThrough !== undefined && { calibrationIncompleteThrough }) };
}

export function recordProbeRecoveryReview(state: ProbeRecoveryReviews, fairnessBefore: ProbeFairness | undefined,
  expectedDecisionAt: number, expectedCooldownUntil: number, approved: boolean, auditId: number, nowMs = Date.now()): ProbeRecoveryReviews {
  const current = prune(state, nowMs);
  if (!Number.isSafeInteger(auditId) || auditId < 1 || current.entries.some(entry => entry.auditId === auditId)) return current;
  const entry: RecoveryReview = { auditId, at: nowMs, status: approved ? 200 : 409, expectedDecisionAt, expectedCooldownUntil,
    decision: evidence(fairnessBefore?.recent.at(-1)), rounds: [], tags: [], revision: 0, taggedAt: null };
  return retainEntries(current, [...current.entries, entry].slice(-REVIEW_LIMIT), nowMs);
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
  const allowed = new Set(['tag', 'outcome', 'trendDays', 'calibrationDays']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('紧急恢复复盘查询参数无效'); });
  const tag = params.get('tag'), outcome = params.get('outcome');
  if (tag !== null && tag !== 'untagged' && !REVIEW_TAGS.some(value => value === tag) ||
      outcome !== null && !Object.hasOwn(outcomeCounts(), outcome)) throw new PublicError('紧急恢复复盘筛选条件无效');
  const days = params.get('trendDays');
  if (days !== null && !/^[1-7]$/.test(days)) throw new PublicError('复盘标签趋势天数无效');
  const calibrationDays = params.get('calibrationDays');
  if (calibrationDays !== null && !/^[1-4]$/.test(calibrationDays)) throw new PublicError('校准效果评估天数无效');
  return { filters: { tag, outcome }, trendDays: Number(days), calibrationDays: Number(calibrationDays) };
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

function tagEditWindow(entries: RecoveryReview[], tagEdits: TagEdit[], start: number, through: number) {
  const selected = new Set(entries.filter(entry => entry.at <= through && entry.taggedAt !== null && entry.taggedAt >= start)
    .map(entry => entry.auditId));
  const missing = new Set(selected);
  const edits: TagEdit[] = [];
  for (const edit of tagEdits) {
    const [auditId, revision, at] = edit;
    if (!selected.has(auditId)) continue;
    if (revision === 1 || at < start) missing.delete(auditId);
    if (at >= start && at <= through) edits.push(edit);
  }
  return { edits, partial: missing.size > 0 };
}

function dailyTagActivity(edits: TagEdit[], start: number, days: number) {
  return REVIEW_TAGS.map((tag, position) => {
    const bit = 1 << position;
    const windows = new Map<number, number[]>();
    const buckets = Array.from({ length: days }, () => ({ added: new Set<number>(), removed: new Set<number>(), peak: 0 }));
    for (const [auditId, , at, before, after] of edits) {
      if (!((before ^ after) & bit)) continue;
      const current = buckets[Math.floor((at - start) / DAY_MS)];
      current[after & bit ? 'added' : 'removed'].add(auditId);
      const times = windows.get(auditId) ?? [];
      while (times.length && times[0] < at - FLIP_WINDOW_MS) times.shift();
      times.push(at);
      windows.set(auditId, times);
      current.peak = Math.max(current.peak, times.length);
    }
    return { tag, activity: buckets.map(({ added, removed, peak }) => ({ added: added.size, removed: removed.size, peak })) };
  });
}

function detectTagAnomalies(series: { day: string; edits: number }[], tags: ReturnType<typeof dailyTagActivity>,
  { rapidFlipThreshold, spikeMinimum, spikePeakMargin }: Omit<ReviewSensitivity, 'revision'>, baselineTags = tags) {
  const anomalies: TagAnomaly[] = [];
  const spikeDays: string[] = [];
  for (let index = SPIKE_BASELINE_DAYS; index < series.length; index++) {
    const prior = series.slice(index - SPIKE_BASELINE_DAYS, index);
    if (prior.filter(day => day.edits > 0).length >= 2) spikeDays.push(series[index].day);
  }
  for (const [position, { tag, activity }] of tags.entries()) {
    for (const [index, current] of activity.entries()) {
      const { day } = series[index];
      if (current.peak >= rapidFlipThreshold) {
        anomalies.push({ day, tag, kind: 'rapid_flip', observed: current.peak, threshold: rapidFlipThreshold, windowMs: FLIP_WINDOW_MS });
      }
      if (!spikeDays.includes(day)) continue;
      const prior = baselineTags[position].activity.slice(index - SPIKE_BASELINE_DAYS, index);
      for (const direction of ['added', 'removed'] as const) {
        const baseline = prior.map(row => row[direction]);
        const threshold = Math.max(spikeMinimum, baseline.reduce((total, count) => total + count, 0),
          Math.max(...baseline) + spikePeakMargin);
        const observed = current[direction];
        if (observed >= threshold) anomalies.push({ day, tag, kind: `${direction}_spike`, observed, threshold, baseline });
      }
    }
  }
  anomalies.sort((left, right) => left.day.localeCompare(right.day));
  return { anomalies, spikeDays };
}

function lowerMedian(samples: number[]) {
  return [...samples].sort((left, right) => left - right)[Math.floor((samples.length - 1) / 2)];
}

function calibrationSeries(edits: TagEdit[], from: number, days: number) {
  const series = Array.from({ length: days }, (_, index) => ({ day: utcDay(from + index * DAY_MS), edits: 0 }));
  for (const [, , at] of edits) series[Math.floor((at - from) / DAY_MS)].edits++;
  return series;
}

function calibrationTruncated({ calibrationIncompleteThrough, entries }: ProbeRecoveryReviews, from: number) {
  return calibrationIncompleteThrough !== undefined && calibrationIncompleteThrough >= from ||
    entries.length === REVIEW_LIMIT && entries.every(entry => entry.at >= from);
}

export function calibrateReviewSensitivity(state: ProbeRecoveryReviews, nowMs = Date.now()) {
  const through = Math.floor(nowMs / DAY_MS) * DAY_MS - 1;
  const from = through + 1 - CALIBRATION_DAYS * DAY_MS;
  const normalized = normalizeProbeRecoveryReviews(state, nowMs);
  const { entries, tagEdits, sensitivity: current } = normalized;
  const { edits, partial } = tagEditWindow(entries, tagEdits, from, through);
  const series = calibrationSeries(edits, from, CALIBRATION_DAYS);
  const active = series.flatMap((row, index) => row.edits ? [index] : []);
  const reviews = new Set(edits.map(([auditId]) => auditId)).size;
  const sample = { from, through, activeDays: active.length, edits: edits.length, reviews, current };
  const truncated = calibrationTruncated(normalized, from);
  if (partial || truncated || active.length < SPIKE_BASELINE_DAYS || reviews < 3 || edits.length < 6) {
    const status = partial || truncated ? 'partial_history' as const : 'insufficient_history' as const;
    return { ...sample, status, baseline: null, proposal: null, replay: null };
  }
  const tags = dailyTagActivity(edits, from, CALIBRATION_DAYS);
  const flipPeak = lowerMedian(active.map(index => Math.max(...tags.map(row => row.activity[index].peak))));
  const volumes = active.map(index => Math.max(...tags.map(({ activity }) => Math.max(activity[index].added, activity[index].removed))));
  const tagVolume = lowerMedian(volumes);
  const volumeDeviation = lowerMedian(volumes.map(volume => Math.abs(volume - tagVolume)));
  const proposal = {
    action: 'set_sensitivity' as const,
    expectedRevision: current.revision,
    rapidFlipThreshold: boundedThreshold('rapidFlipThreshold', flipPeak + 1),
    spikeMinimum: boundedThreshold('spikeMinimum', tagVolume + 1),
    spikePeakMargin: boundedThreshold('spikePeakMargin', volumeDeviation + 1),
  };
  const replay = (thresholds: Omit<ReviewSensitivity, 'revision'>) => {
    const counts = { rapid_flip: 0, added_spike: 0, removed_spike: 0 };
    for (const anomaly of detectTagAnomalies(series, tags, thresholds).anomalies) counts[anomaly.kind]++;
    return counts;
  };
  return { ...sample, status: 'ready' as const, baseline: { flipPeak, tagVolume, volumeDeviation }, proposal,
    replay: { current: replay(current), proposed: replay(proposal) } };
}

export function runReviewCalibration(state: ProbeRecoveryReviews, nowMs = Date.now()): ProbeRecoveryReviews {
  if (!state.autoCalibration || state.autoCalibration.nextAt > nowMs) return state;
  const result = calibrateReviewSensitivity(state, nowMs);
  const previous = state.sensitivity;
  let sensitivity = previous;
  let outcome: CalibrationOutcome;
  if (result.status === 'ready') {
    const { rapidFlipThreshold, spikeMinimum, spikePeakMargin } = result.proposal;
    if (previous.rapidFlipThreshold !== rapidFlipThreshold || previous.spikeMinimum !== spikeMinimum ||
        previous.spikePeakMargin !== spikePeakMargin) {
      if (previous.revision === Number.MAX_SAFE_INTEGER) {
        const { autoCalibration: _expired, ...manual } = state;
        return manual;
      }
      sensitivity = { revision: previous.revision + 1, rapidFlipThreshold, spikeMinimum, spikePeakMargin };
    }
    outcome = previous === sensitivity ? 'unchanged' : 'applied';
  } else outcome = result.status;
  const applied = outcome === 'applied' ? { at: nowMs, previous, current: sensitivity } : state.autoCalibration.applied;
  return { ...state, sensitivity, autoCalibration: { nextAt: nextMidnight(nowMs), lastRun: { at: nowMs, outcome, previous },
    ...(applied && { applied }) } };
}

function compareAnomalies(previous: TagAnomaly[], current: TagAnomaly[], spikeDays: number) {
  const keys = (items: TagAnomaly[], kind?: TagAnomaly['kind']) => new Set(items
    .filter(item => !kind || item.kind === kind).map(item => `${item.day}:${item.tag}:${item.kind}`));
  const changes = (kind?: TagAnomaly['kind']) => {
    const before = keys(previous, kind), after = keys(current, kind);
    let retained = 0;
    for (const key of before) if (after.has(key)) retained++;
    return { previous: before.size, current: after.size, introduced: after.size - retained, cleared: before.size - retained, retained };
  };
  return { total: changes(), rapid_flip: changes('rapid_flip'),
    added_spike: spikeDays ? changes('added_spike') : null, removed_spike: spikeDays ? changes('removed_spike') : null };
}

function calibrationEffect(entries: RecoveryReview[], state: ProbeRecoveryReviews, days: number, through: number) {
  const applied = state.autoCalibration?.applied;
  if (!applied) return { days, through, status: 'no_application' as const, appliedAt: null, from: null, comparison: null };
  const from = Math.max(applied.at, nextMidnight(through) - days * DAY_MS);
  const baselineFrom = (Math.floor(from / DAY_MS) - SPIKE_BASELINE_DAYS) * DAY_MS;
  const { edits, partial } = tagEditWindow(entries, state.tagEdits, baselineFrom, through);
  const observations = edits.filter(([, , at]) => at >= from);
  const report = { days, from, through, baselineFrom, appliedAt: applied.at, previous: applied.previous, current: applied.current,
    edits: observations.length, reviews: new Set(observations.map(([auditId]) => auditId)).size };
  if (partial || calibrationTruncated(state, baselineFrom)) {
    return { ...report, status: 'partial_history' as const, comparison: null };
  }
  if (!observations.length) return { ...report, status: 'insufficient_history' as const, comparison: null };
  const count = (nextMidnight(through) - baselineFrom) / DAY_MS;
  const series = calibrationSeries(edits, baselineFrom, count);
  const baseline = dailyTagActivity(edits, baselineFrom, count);
  const observed = dailyTagActivity(observations, baselineFrom, count);
  const previous = detectTagAnomalies(series, observed, applied.previous, baseline);
  const current = detectTagAnomalies(series, observed, applied.current, baseline);
  const spikeDays = current.spikeDays.length;
  return { ...report, status: 'ready' as const, spikeDays,
    comparison: compareAnomalies(previous.anomalies, current.anomalies, spikeDays) };
}

function reviewTagTrend(entries: RecoveryReview[], { tagEdits, sensitivity }: ProbeRecoveryReviews, days: number, nowMs: number) {
  const start = (Math.floor(nowMs / DAY_MS) - days + 1) * DAY_MS;
  const series = Array.from({ length: days }, (_, index) => ({
    day: utcDay(start + index * DAY_MS), edits: 0, cleared: 0,
    byTag: Object.fromEntries(REVIEW_TAGS.map(tag => [tag, { added: 0, removed: 0, net: 0 }])),
  }));
  const { edits, partial } = tagEditWindow(entries, tagEdits, start, nowMs);
  for (const [, , at, before, after] of edits) {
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
  const detection = partial ? { anomalies: [], spikeDays: [] } : detectTagAnomalies(series, dailyTagActivity(edits, start, days), sensitivity);
  return { days, series, partial, limit: TAG_EDIT_LIMIT, ...detection };
}

export function probeRecoveryReviewView(state: ProbeRecoveryReviews, nowMs = Date.now(), params = new URLSearchParams()) {
  const { filters, trendDays, calibrationDays } = reviewFilters(params);
  const normalized = normalizeProbeRecoveryReviews(state, nowMs);
  const auto = normalized.autoCalibration;
  const entries = normalized.entries.reverse().map(entry => ({ ...entry,
    reason: reviewReason(entry), waivedMs: entry.status === 200 ? entry.expectedCooldownUntil - entry.at : 0,
    outcome: reviewOutcome(entry) })).filter(entry => {
      if (filters.outcome && filters.outcome !== entry.outcome) return false;
      if (filters.tag === 'untagged') return !entry.tags.length;
      return !filters.tag || entry.tags.some(tag => tag === filters.tag);
    });
  return { version: 1, generatedAt: nowMs, retentionMs: AUDIT_RETENTION_MS, limit: REVIEW_LIMIT,
    availableTags: [...REVIEW_TAGS], sensitivity: normalized.sensitivity, autoCalibration: auto ? { nextAt: auto.nextAt, lastRun: auto.lastRun } : null,
    calibrationRollback: calibrationRollback(auto), filters, statistics: reviewStatistics(entries), entries,
    ...(calibrationDays && { calibrationEffect: calibrationEffect(entries, normalized, calibrationDays, nowMs) }),
    ...(trendDays ? { tagTrend: reviewTagTrend(entries, normalized, trendDays, nowMs) } : {}) };
}
