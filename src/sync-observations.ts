import { DAY_MS, utcDay } from './free-policy';

export const SOURCE_SYNC_LIMIT = 100;
export const SOURCE_MUTATION_LIMIT = 20;
export const SOURCE_MUTATION_WINDOW_MS = 60_000;
export const SOURCE_REDRIVE_GLOBAL_LIMIT = 24;
export const SOURCE_REDRIVE_SOURCE_LIMIT = 3;
export const SOURCE_REDRIVE_WINDOW = 12;
export const SOURCE_REDRIVE_MIN_SAMPLES = 6;
export const SOURCE_REDRIVE_MAX_GLOBAL_LIMIT = 36;
export const SOURCE_REDRIVE_MAX_SOURCE_LIMIT = 6;
export const SOURCE_REDRIVE_HISTORY_MS = 7 * DAY_MS;
export const SOURCE_REDRIVE_FAILURE_LIMIT = 2;
export const SOURCE_REDRIVE_CIRCUIT_MS = 15 * 60_000;
const MAX_TIMESTAMP = 8_640_000_000_000_000;

export type SourceSyncOutcome = 'changed' | 'unchanged' | 'parse_failed' | 'fetch_failed' | 'quota_limited' | 'sync_failed';
export type SourceSyncErrorCode = Extract<SourceSyncOutcome, 'parse_failed' | 'fetch_failed' | 'quota_limited' | 'sync_failed'>;

export interface SourceSyncObservation {
  attempts: number;
  successes: number;
  lastHashHit: number;
  lastSyncAt: number | null;
  lastAttemptAt: number | null;
  lastHashHitAt: number | null;
  observedSince: number | null;
  lastError: { code: SourceSyncErrorCode; at: number } | null;
}

export interface SourceMutationWindow {
  startedAt: number;
  count: number;
}

interface RedriveWindow {
  outcomes: boolean[];
  lastOutcomeAt: number | null;
  before?: string;
  after?: string;
}

export interface SourceRedriveBudgetEntry extends RedriveWindow {
  used: number;
  failures: number;
  blockedUntil: number;
  lastAttemptAt: number | null;
}

export interface SourceRedriveBudget extends RedriveWindow {
  day: string;
  globalUsed: number;
  sources: Record<string, SourceRedriveBudgetEntry>;
}

const redriveLimits = {
  global: { normal: SOURCE_REDRIVE_GLOBAL_LIMIT, restricted: 12, reduced: 18, expanded: SOURCE_REDRIVE_MAX_GLOBAL_LIMIT },
  source: { normal: SOURCE_REDRIVE_SOURCE_LIMIT, restricted: 1, reduced: 2, expanded: SOURCE_REDRIVE_MAX_SOURCE_LIMIT },
};

export function redriveAllowance(window: RedriveWindow, scope: keyof typeof redriveLimits) {
  const limits = redriveLimits[scope];
  const samples = window.outcomes.length;
  const successes = window.outcomes.filter(Boolean).length;
  const tier = samples < SOURCE_REDRIVE_MIN_SAMPLES ? 'collecting' : successes * 2 < samples ? 'restricted' :
    successes * 4 < samples * 3 ? 'reduced' : successes === samples ? 'expanded' : 'normal';
  return { limit: tier === 'collecting' ? limits.normal : limits[tier], tier, samples, successes,
    successRate: samples ? successes / samples : null, lastOutcomeAt: window.lastOutcomeAt };
}

function redriveCohort(history = '') {
  const samples = history.length;
  const successes = history.replaceAll('0', '').length;
  return { samples, successes, successRate: samples ? successes / samples : null };
}

export function compareRedriveRates(before: ReturnType<typeof redriveCohort>, after: ReturnType<typeof redriveCohort>) {
  const ready = Math.min(before.samples, after.samples) >= SOURCE_REDRIVE_MIN_SAMPLES;
  const difference = after.successes * before.samples - before.successes * after.samples;
  const deltaPercentagePoints = ready ? Math.round(difference * 10_000 / (after.samples * before.samples)) / 100 : null;
  const verdict = !ready ? 'insufficient' : difference > 0 ? 'improved' : difference < 0 ? 'regressed' : 'unchanged';
  return { deltaPercentagePoints, verdict };
}

export function redriveEffect(window: RedriveWindow) {
  const before = redriveCohort(window.before);
  const after = redriveCohort(window.after);
  return { before, after, ...compareRedriveRates(before, after) };
}

export function recordRedriveSample(window: RedriveWindow, success: boolean, nowMs: number, adaptive?: boolean) {
  window.outcomes.push(success);
  if (window.outcomes.length > SOURCE_REDRIVE_WINDOW) window.outcomes.shift();
  window.lastOutcomeAt = nowMs;
  if (adaptive !== undefined) {
    const cohort = adaptive ? 'after' : 'before';
    window[cohort] = ((window[cohort] ?? '') + (success ? '1' : '0')).slice(-SOURCE_REDRIVE_WINDOW);
  }
}

const changeFields = ['added', 'removed', 'renamed', 'retained', 'linked', 'unlinked', 'nameConflicts'] as const;
export type SourceChangeCounts = Record<typeof changeFields[number], number>;
export interface SourceChangeNotice {
  deliveryId?: number;
  type: 'source_content_changed';
  sourceId: string;
  at: number;
  counts: SourceChangeCounts;
}

export interface SyncObservationsState {
  lastDeliveryId: number;
  sources: Record<string, SourceSyncObservation>;
  mutationWindow: SourceMutationWindow;
  changes: SourceChangeNotice[];
  redriveBudget: SourceRedriveBudget;
}

const outcomes = new Set<SourceSyncOutcome>(['changed', 'unchanged', 'parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed']);
const errors = new Set<SourceSyncErrorCode>(['parse_failed', 'fetch_failed', 'quota_limited', 'sync_failed']);
const validSourceId = (value: string) => /^[\w-]{1,128}$/.test(value);
const safeCounter = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
const validTimestamp = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIMESTAMP;

function emptyObservation(): SourceSyncObservation {
  return { attempts: 0, successes: 0, lastHashHit: 0, lastSyncAt: null, lastAttemptAt: null,
    lastHashHitAt: null, observedSince: null, lastError: null };
}

function safeObject<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function normalizeRedriveWindow(raw: Record<string, unknown>, nowMs: number): RedriveWindow {
  const outcomes = Array.isArray(raw.outcomes) ? raw.outcomes.slice(-SOURCE_REDRIVE_WINDOW) : [];
  if (!outcomes.length || !outcomes.every(item => typeof item === 'boolean') || !validTimestamp(raw.lastOutcomeAt) ||
      raw.lastOutcomeAt > nowMs || raw.lastOutcomeAt <= nowMs - SOURCE_REDRIVE_HISTORY_MS) {
    return { outcomes: [], lastOutcomeAt: null };
  }
  const window: RedriveWindow = { outcomes, lastOutcomeAt: raw.lastOutcomeAt };
  for (const cohort of ['before', 'after'] as const) {
    const samples = raw[cohort];
    if (typeof samples === 'string' && samples.length <= SOURCE_REDRIVE_WINDOW && /^[01]+$/.test(samples)) window[cohort] = samples;
  }
  return window;
}

function normalizeRedriveBudget(value: unknown, nowMs: number): SourceRedriveBudget {
  const current = validTimestamp(nowMs) ? nowMs : Date.now();
  const today = utcDay(current);
  const midnight = Math.floor(current / DAY_MS) * DAY_MS;
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const currentDay = raw.day === today;
  const globalUsed = currentDay ? safeCounter(raw.globalUsed) : 0;
  const window = normalizeRedriveWindow(raw, current);
  const globalCeiling = window.outcomes.length >= SOURCE_REDRIVE_MIN_SAMPLES ? SOURCE_REDRIVE_MAX_GLOBAL_LIMIT : SOURCE_REDRIVE_GLOBAL_LIMIT;
  const rawSources = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources)
    ? raw.sources as Record<string, unknown> : {};
  const entries: [string, SourceRedriveBudgetEntry][] = [];
  let accounted = 0;
  for (const [sourceId, item] of Object.entries(rawSources)) {
    if (!validSourceId(sourceId) || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const history = normalizeRedriveWindow(row, current);
    const sourceCeiling = history.outcomes.length >= SOURCE_REDRIVE_MIN_SAMPLES ? SOURCE_REDRIVE_MAX_SOURCE_LIMIT : SOURCE_REDRIVE_SOURCE_LIMIT;
    const used = currentDay ? Math.min(sourceCeiling, safeCounter(row.used)) : 0;
    const blockedUntil = validTimestamp(row.blockedUntil) && row.blockedUntil >= midnight
      ? Math.min(current + SOURCE_REDRIVE_CIRCUIT_MS, row.blockedUntil) : 0;
    if (!currentDay && !blockedUntil && !history.outcomes.length) continue;
    const failures = blockedUntil ? SOURCE_REDRIVE_FAILURE_LIMIT : currentDay ? Math.min(SOURCE_REDRIVE_FAILURE_LIMIT - 1, safeCounter(row.failures)) : 0;
    const lastAttemptAt = validTimestamp(row.lastAttemptAt) ? row.lastAttemptAt : null;
    entries.push([sourceId, { used, failures, blockedUntil, lastAttemptAt, ...history }]);
    accounted += used;
  }
  const sources = safeObject<SourceRedriveBudgetEntry>();
  entries.sort(([, left], [, right]) => Number(!!(right.used || right.blockedUntil)) - Number(!!(left.used || left.blockedUntil)) ||
    (right.lastOutcomeAt ?? 0) - (left.lastOutcomeAt ?? 0));
  for (const [sourceId, entry] of entries.slice(0, SOURCE_SYNC_LIMIT)) sources[sourceId] = entry;
  return { day: today, globalUsed: Math.min(globalCeiling, Math.max(globalUsed, accounted)), ...window, sources };
}

export function normalizeChangeCounts(value: unknown): SourceChangeCounts | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const counts = value as SourceChangeCounts;
  if (!changeFields.every(key => Number.isSafeInteger(counts[key]) && counts[key] >= 0 && counts[key] <= 5000)) return null;
  return Object.fromEntries(changeFields.map(key => [key, counts[key]])) as SourceChangeCounts;
}

export function normalizeSyncObservations(input: unknown, nowMs = Date.now()): SyncObservationsState {
  const state = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : {};
  const rawSources = state.sources && typeof state.sources === 'object' && !Array.isArray(state.sources)
    ? state.sources as Record<string, unknown> : {};
  const sourceEntries = Object.entries(rawSources).filter(([id]) => validSourceId(id))
    .sort(([, left], [, right]) => {
      const a = left && typeof left === 'object' ? (left as Record<string, unknown>).lastAttemptAt : null;
      const b = right && typeof right === 'object' ? (right as Record<string, unknown>).lastAttemptAt : null;
      return (validTimestamp(a) ? a : 0) - (validTimestamp(b) ? b : 0);
    }).slice(-SOURCE_SYNC_LIMIT);
  const sources = safeObject<SourceSyncObservation>();
  for (const [id, value] of sourceEntries) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const raw = value as Record<string, unknown>;
    const attempts = safeCounter(raw.attempts);
    const successes = Math.min(attempts, safeCounter(raw.successes));
    const observation: SourceSyncObservation = {
      attempts, successes,
      lastHashHit: Math.min(successes, safeCounter(raw.lastHashHit)),
      lastSyncAt: validTimestamp(raw.lastSyncAt) ? raw.lastSyncAt : null,
      lastAttemptAt: validTimestamp(raw.lastAttemptAt) ? raw.lastAttemptAt : null,
      lastHashHitAt: validTimestamp(raw.lastHashHitAt) ? raw.lastHashHitAt : null,
      observedSince: validTimestamp(raw.observedSince) ? raw.observedSince : null,
      lastError: raw.lastError && typeof raw.lastError === 'object' && !Array.isArray(raw.lastError) &&
        errors.has((raw.lastError as Record<string, unknown>).code as SourceSyncErrorCode) &&
        validTimestamp((raw.lastError as Record<string, unknown>).at)
        ? { code: (raw.lastError as { code: SourceSyncErrorCode }).code,
          at: (raw.lastError as { at: number }).at } : null,
    };
    Object.defineProperty(sources, id, { value: observation, writable: true, configurable: true, enumerable: true });
  }
  const rawWindow = state.mutationWindow && typeof state.mutationWindow === 'object' && !Array.isArray(state.mutationWindow)
    ? state.mutationWindow as Record<string, unknown> : {};
  const changes: SourceChangeNotice[] = [];
  if (Array.isArray(state.changes)) for (const item of state.changes.slice(-SOURCE_SYNC_LIMIT)) {
    const counts = normalizeChangeCounts(item?.counts);
    if (item?.type !== 'source_content_changed' || typeof item.sourceId !== 'string' || !validSourceId(item.sourceId) ||
        !validTimestamp(item.at) || !counts) continue;
    const deliveryId = safeCounter(item.deliveryId);
    changes.push({ type: 'source_content_changed', sourceId: item.sourceId, at: item.at, counts,
      ...(deliveryId ? { deliveryId } : {}) });
  }
  return { sources, changes, lastDeliveryId: safeCounter(state.lastDeliveryId), mutationWindow: {
    startedAt: validTimestamp(rawWindow.startedAt) ? rawWindow.startedAt : 0,
    count: Math.min(SOURCE_MUTATION_LIMIT, safeCounter(rawWindow.count)),
  }, redriveBudget: normalizeRedriveBudget(state.redriveBudget, nowMs) };
}

export function recordSourceSync(stateInput: SyncObservationsState, sourceId: string, outcome: SourceSyncOutcome, at = Date.now(),
  counts?: SourceChangeCounts): SyncObservationsState {
  if (!validSourceId(sourceId) || !outcomes.has(outcome) || !validTimestamp(at)) return stateInput;
  const state = normalizeSyncObservations(stateInput, at);
  const observation = Object.hasOwn(state.sources, sourceId) ? state.sources[sourceId] : emptyObservation();
  if (observation.lastAttemptAt !== null && observation.lastAttemptAt > at) return state;
  if (observation.observedSince === null) observation.observedSince = at;
  observation.attempts = Math.min(Number.MAX_SAFE_INTEGER, observation.attempts + 1);
  observation.lastAttemptAt = at;
  if (outcome === 'changed' || outcome === 'unchanged') {
    observation.successes = Math.min(observation.attempts, observation.successes + 1);
    observation.lastSyncAt = at;
    observation.lastError = null;
    if (outcome === 'changed' && counts) state.changes.push({ type: 'source_content_changed', sourceId, at, counts });
    if (outcome === 'unchanged') {
      observation.lastHashHit = Math.min(observation.successes, observation.lastHashHit + 1);
      observation.lastHashHitAt = at;
    }
  } else {
    observation.lastError = { code: outcome, at };
  }
  Object.defineProperty(state.sources, sourceId, { value: observation, writable: true, configurable: true, enumerable: true });
  return normalizeSyncObservations(state, at);
}

export function sourceSyncObservation(stateInput: SyncObservationsState, sourceId: string) {
  const state = normalizeSyncObservations(stateInput);
  return Object.hasOwn(state.sources, sourceId) ? state.sources[sourceId] : emptyObservation();
}

export function forgetSourceSync(stateInput: SyncObservationsState, sourceId: string): SyncObservationsState {
  if (!validSourceId(sourceId)) return stateInput;
  const state = normalizeSyncObservations(stateInput);
  if (Object.hasOwn(state.sources, sourceId)) delete state.sources[sourceId];
  state.changes = state.changes.filter(change => change.sourceId !== sourceId);
  return state;
}

export function admitSourceMutation(stateInput: SyncObservationsState, at = Date.now()): { state: SyncObservationsState; retrySeconds: number | null } {
  const state = normalizeSyncObservations(stateInput, at);
  if (!validTimestamp(at)) return { state, retrySeconds: 1 };
  const elapsed = at - state.mutationWindow.startedAt;
  if (state.mutationWindow.startedAt <= 0 || elapsed >= SOURCE_MUTATION_WINDOW_MS || elapsed < 0) {
    state.mutationWindow = { startedAt: at, count: 0 };
  }
  if (state.mutationWindow.count >= SOURCE_MUTATION_LIMIT) {
    return { state, retrySeconds: Math.max(1, Math.ceil((SOURCE_MUTATION_WINDOW_MS - (at - state.mutationWindow.startedAt)) / 1000)) };
  }
  state.mutationWindow.count++;
  return { state, retrySeconds: null };
}
