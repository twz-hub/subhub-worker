import { AUDIT_RETENTION_MS } from './audit-log';
import { normalizeProbeFairness, PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS, type ProbeFairness } from './probe-fairness';
import { PublicError } from './util';

const REVIEW_LIMIT = 48;
const REVIEW_ROUNDS = 2;
const REVIEW_TAGS = ['confirmed', 'false_positive', 'needs_follow_up', 'policy_tuning', 'resolved'] as const;
type ReviewTag = typeof REVIEW_TAGS[number];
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
  return { version: 1, entries: state.entries.filter(entry => retained(entry.at, nowMs)) };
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
  return { version: 1, entries: entries.sort((left, right) => left.auditId - right.auditId) };
}

export function recordProbeRecoveryReview(state: ProbeRecoveryReviews, fairnessBefore: ProbeFairness | undefined,
  expectedDecisionAt: number, expectedCooldownUntil: number, approved: boolean, auditId: number, nowMs = Date.now()): ProbeRecoveryReviews {
  const current = prune(state, nowMs);
  if (!Number.isSafeInteger(auditId) || auditId < 1 || current.entries.some(entry => entry.auditId === auditId)) return current;
  const entry: RecoveryReview = { auditId, at: nowMs, status: approved ? 200 : 409, expectedDecisionAt, expectedCooldownUntil,
    decision: evidence(fairnessBefore?.recent.at(-1)), rounds: [], tags: [], revision: 0, taggedAt: null };
  return { version: 1, entries: [...current.entries, entry].slice(-REVIEW_LIMIT) };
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
    return { version: 1, entries };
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
  if (expectedRevision !== entry.revision || entry.revision === Number.MAX_SAFE_INTEGER) return null;
  const updated = { ...entry, tags, revision: entry.revision + 1, taggedAt: nowMs };
  return { version: 1, entries: current.entries.map(item => item === entry ? updated : item) };
}

function reviewFilters(params: URLSearchParams) {
  const allowed = new Set(['tag', 'outcome']);
  params.forEach((_value, key) => { if (!allowed.delete(key)) throw new PublicError('紧急恢复复盘查询参数无效'); });
  const tag = params.get('tag'), outcome = params.get('outcome');
  if (tag !== null && tag !== 'untagged' && !REVIEW_TAGS.some(value => value === tag) ||
      outcome !== null && !Object.hasOwn(outcomeCounts(), outcome)) throw new PublicError('紧急恢复复盘筛选条件无效');
  return { tag, outcome };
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

export function probeRecoveryReviewView(state: ProbeRecoveryReviews, nowMs = Date.now(), params = new URLSearchParams()) {
  const filters = reviewFilters(params);
  const entries = normalizeProbeRecoveryReviews(state, nowMs).entries.reverse().map(entry => ({ ...entry,
    reason: reviewReason(entry), waivedMs: entry.status === 200 ? entry.expectedCooldownUntil - entry.at : 0,
    outcome: reviewOutcome(entry) })).filter(entry => {
      if (filters.outcome && filters.outcome !== entry.outcome) return false;
      if (filters.tag === 'untagged') return !entry.tags.length;
      return !filters.tag || entry.tags.some(tag => tag === filters.tag);
    });
  return { version: 1, generatedAt: nowMs, retentionMs: AUDIT_RETENTION_MS, limit: REVIEW_LIMIT,
    availableTags: [...REVIEW_TAGS], filters, statistics: reviewStatistics(entries), entries };
}
