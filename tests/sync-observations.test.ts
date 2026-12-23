import assert from 'node:assert/strict';
import test from 'node:test';
import { SOURCE_MUTATION_LIMIT, SOURCE_REDRIVE_GLOBAL_LIMIT, SOURCE_REDRIVE_SOURCE_LIMIT, SOURCE_REDRIVE_HISTORY_MS,
  admitSourceMutation, forgetSourceSync, normalizeSyncObservations, recordRedriveSample, recordSourceSync, redriveAllowance, redriveEffect,
  sourceSyncObservation } from '../src/sync-observations.ts';

test('normalization bounds sources, sanitizes outcomes, and safely retains special identifiers', () => {
  const sources = Object.fromEntries(Array.from({ length: 105 }, (_, index) => [`source-${index}`, {
    attempts: index, successes: index, lastAttemptAt: index, lastError: { code: 'https://secret.invalid', at: index },
  }]));
  Object.defineProperty(sources, '__proto__', { value: { attempts: 4, successes: 3, lastAttemptAt: 999, lastError: { code: 'fetch_failed', at: 998 } }, enumerable: true });
  const normalized = normalizeSyncObservations({ sources, mutationWindow: { startedAt: -1, count: 999 } });
  assert.equal(Object.keys(normalized.sources).length, 100);
  assert.equal(Object.hasOwn(normalized.sources, '__proto__'), true);
  assert.equal(normalized.sources['__proto__'].lastError?.code, 'fetch_failed');
  assert.equal(normalized.sources['__proto__'].attempts, 4);
  assert.deepEqual(normalized.sources['source-10'].lastError, null);
  assert.equal(normalized.mutationWindow.startedAt, 0);
  assert.equal(normalized.mutationWindow.count, SOURCE_MUTATION_LIMIT);
});

test('source outcomes track attempts, successes, hash hits, and fixed error codes', () => {
  let state = normalizeSyncObservations(undefined);
  state = recordSourceSync(state, 'source-a', 'changed', 1000);
  state = recordSourceSync(state, 'source-a', 'unchanged', 2000);
  state = recordSourceSync(state, 'source-a', 'fetch_failed', 3000);
  const observation = sourceSyncObservation(state, 'source-a');
  assert.deepEqual(observation, { attempts: 3, successes: 2, lastHashHit: 1, lastSyncAt: 2000,
    lastAttemptAt: 3000, lastHashHitAt: 2000, observedSince: 1000,
    lastError: { code: 'fetch_failed', at: 3000 } });
  assert.deepEqual(sourceSyncObservation(state, 'absent'), { attempts: 0, successes: 0, lastHashHit: 0,
    lastSyncAt: null, lastAttemptAt: null, lastHashHitAt: null, observedSince: null, lastError: null });
});

test('source mutation admission is a persisted fixed-window global limit', () => {
  let state = normalizeSyncObservations(undefined);
  for (let count = 0; count < SOURCE_MUTATION_LIMIT; count++) {
    const result = admitSourceMutation(state, 10_000 + count);
    assert.equal(result.retrySeconds, null);
    state = result.state;
  }
  assert.equal(admitSourceMutation(state, 10_020).retrySeconds, 60);
  const restored = normalizeSyncObservations(JSON.parse(JSON.stringify(state)));
  assert.equal(admitSourceMutation(restored, 70_000).retrySeconds, null);
});

test('normalization clamps counters to consistent relationships and rejects out-of-range timestamps', () => {
  const state = normalizeSyncObservations({ sources: { sample: {
    attempts: 2, successes: 9, lastHashHit: 8,
    lastSyncAt: 8_640_000_000_000_001, lastAttemptAt: 8_640_000_000_000_001,
    lastHashHitAt: -1, observedSince: 8_640_000_000_000_001,
    lastError: { code: 'sync_failed', at: 8_640_000_000_000_001 },
  } }, mutationWindow: { startedAt: 8_640_000_000_000_001, count: 3 } });
  assert.deepEqual(state.sources.sample, { attempts: 2, successes: 2, lastHashHit: 2,
    lastSyncAt: null, lastAttemptAt: null, lastHashHitAt: null, observedSince: null, lastError: null });
  assert.equal(state.mutationWindow.startedAt, 0);
});

test('epoch zero remains a valid observed-since timestamp and source deletion forgets observations', () => {
  let state = recordSourceSync(normalizeSyncObservations(undefined), '__proto__', 'changed', 0);
  state = recordSourceSync(state, '__proto__', 'fetch_failed', 1000);
  assert.equal(sourceSyncObservation(state, '__proto__').observedSince, 0);
  state = forgetSourceSync(state, '__proto__');
  assert.equal(Object.hasOwn(state.sources, '__proto__'), false);
});

test('source counters saturate at the safe integer ceiling and reject clock rollback events', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const state = normalizeSyncObservations({ sources: { source: {
    attempts: max, successes: max, lastHashHit: max, lastSyncAt: 2_000, lastAttemptAt: 2_000,
    lastHashHitAt: 2_000, observedSince: 1_000, lastError: null,
  } } }, 2_000);
  const saturated = recordSourceSync(state, 'source', 'unchanged', 2_000);
  assert.deepEqual(sourceSyncObservation(saturated, 'source'), {
    attempts: max, successes: max, lastHashHit: max, lastSyncAt: 2_000, lastAttemptAt: 2_000,
    lastHashHitAt: 2_000, observedSince: 1_000, lastError: null,
  });
  assert.deepEqual(recordSourceSync(saturated, 'source', 'fetch_failed', 1_000), saturated);
});

test('redrive budgets normalize per UTC day, bound source entries, and preserve circuit cooldowns', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const input = { redriveBudget: {
    day: '2026-12-15', globalUsed: 999,
    sources: {
      source: { used: 999, blockedUntil: now + 60_000, lastAttemptAt: now },
      invalid: { used: -1, blockedUntil: 'later', lastAttemptAt: -1 },
    },
  } };
  const normalized = normalizeSyncObservations(input, now);
  assert.equal(normalized.redriveBudget?.globalUsed, SOURCE_REDRIVE_GLOBAL_LIMIT);
  assert.equal(normalized.redriveBudget?.sources.source.used, SOURCE_REDRIVE_SOURCE_LIMIT);
  assert.equal(normalized.redriveBudget?.sources.source.blockedUntil, now + 60_000);
  assert.equal(normalized.redriveBudget?.sources.invalid.used, 0);
  const reset = normalizeSyncObservations(JSON.parse(JSON.stringify(normalized)), now + 86_400_000);
  assert.equal(reset.redriveBudget?.day, '2026-12-16');
  assert.equal(reset.redriveBudget?.globalUsed, 0);
  assert.deepEqual(Object.keys(reset.redriveBudget?.sources ?? {}), []);
});

test('redrive success tiers honor sample, half, three-quarter and perfect boundaries at both scopes', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  for (const [samples, successes, tier, globalLimit, sourceLimit] of [
    [0, 0, 'collecting', 24, 3], [5, 5, 'collecting', 24, 3], [6, 2, 'restricted', 12, 1],
    [6, 3, 'reduced', 18, 2], [12, 8, 'reduced', 18, 2], [12, 9, 'normal', 24, 3],
    [12, 11, 'normal', 24, 3], [6, 6, 'expanded', 36, 6],
  ] as const) {
    const outcomes = Array.from({ length: samples }, (_, index) => index < successes);
    const budget = normalizeSyncObservations({ redriveBudget: { day: '2026-12-15', outcomes, lastOutcomeAt: now,
      sources: { source: { outcomes, lastOutcomeAt: now } } } }, now).redriveBudget;
    const global = redriveAllowance(budget, 'global');
    const source = redriveAllowance(budget.sources.source, 'source');
    assert.equal(global.tier, tier);
    assert.equal(source.tier, tier);
    assert.equal(global.limit, globalLimit);
    assert.equal(source.limit, sourceLimit);
    assert.equal(global.successRate, samples ? successes / samples : null);
  }
});

test('redrive evidence outlives daily reservations but expires after inactivity and slides off earlier failures', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const history = { lastOutcomeAt: now, outcomes: Array(12).fill(false) };
  const state = normalizeSyncObservations({ redriveBudget: { day: '2026-12-15', globalUsed: 30, ...history,
    sources: { source: { used: 6, ...history } } } }, now);
  assert.equal(state.redriveBudget.globalUsed, 30);
  assert.equal(state.redriveBudget.sources.source.used, 6);
  const next = normalizeSyncObservations(JSON.parse(JSON.stringify(state)), now + 86_400_000).redriveBudget;
  assert.equal(next.globalUsed, 0);
  assert.equal(next.sources.source.used, 0);
  assert.equal(redriveAllowance(next, 'global').limit, 12);
  for (let index = 0; index < 12; index++) recordRedriveSample(next, true, now + 86_400_000);
  assert.equal(redriveAllowance(next, 'global').limit, 36);
  assert.equal(next.outcomes.length, 12);
  assert.equal(state.redriveBudget.outcomes[0], false);
  const expired = normalizeSyncObservations(state, now + SOURCE_REDRIVE_HISTORY_MS).redriveBudget;
  assert.equal(redriveAllowance(expired, 'global').tier, 'collecting');
  assert.deepEqual(Object.keys(expired.sources), []);
});

test('malformed, undated and future evidence cannot grant expanded budgets', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const successes = Array(6).fill(true);
  for (const evidence of [{ outcomes: successes }, { outcomes: successes, lastOutcomeAt: now + 1 },
    { outcomes: [...successes, 'false'], lastOutcomeAt: now }, { outcomes: 'true', lastOutcomeAt: now }]) {
    const budget = normalizeSyncObservations({ redriveBudget: { day: '2026-12-15', ...evidence,
      sources: { source: evidence } } }, now).redriveBudget;
    assert.equal(redriveAllowance(budget, 'global').limit, 24);
    assert.equal(redriveAllowance(budget.sources.source, 'source').limit, 3);
  }
});

test('redrive effect compares disjoint cohorts, waits for evidence and rolls the adaptive sample independently', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const state = normalizeSyncObservations(undefined, now);
  const window = state.redriveBudget;
  for (let index = 0; index < 6; index++) recordRedriveSample(window, index < 2, now, false);
  for (let index = 0; index < 5; index++) recordRedriveSample(window, true, now, true);
  assert.deepEqual(redriveEffect(window), {
    before: { samples: 6, successes: 2, successRate: 1 / 3 },
    after: { samples: 5, successes: 5, successRate: 1 }, deltaPercentagePoints: null, verdict: 'insufficient',
  });
  recordRedriveSample(window, true, now, true);
  const restored = normalizeSyncObservations(JSON.parse(JSON.stringify(state)), now + 86_400_000);
  const improved = redriveEffect(restored.redriveBudget);
  assert.equal(improved.deltaPercentagePoints, 66.67);
  assert.equal(improved.verdict, 'improved');
  for (let index = 0; index < 8; index++) recordRedriveSample(restored.redriveBudget, false, now + 86_400_000, true);
  const neutral = redriveEffect(restored.redriveBudget);
  assert.equal(neutral.after.samples, 12);
  assert.equal(neutral.after.successes, 4);
  assert.equal(neutral.verdict, 'unchanged');
  recordRedriveSample(restored.redriveBudget, false, now + 86_400_000, true);
  const worse = redriveEffect(restored.redriveBudget);
  assert.equal(worse.verdict, 'regressed');
  assert.equal(worse.deltaPercentagePoints, -8.33);
  assert.deepEqual(worse.before, improved.before);
  const expired = normalizeSyncObservations(restored, now + 86_400_000 + SOURCE_REDRIVE_HISTORY_MS);
  assert.deepEqual(redriveEffect(expired.redriveBudget), redriveEffect(normalizeSyncObservations(null).redriveBudget));
});

test('legacy results and malformed cohort histories never manufacture a before-after comparison', () => {
  const now = Date.now();
  const history = { outcomes: Array(12).fill(true), lastOutcomeAt: now };
  for (const fields of [{}, { before: '1'.repeat(13), after: 'private' }, { before: [1], after: 100101 }]) {
    const window = normalizeSyncObservations({ redriveBudget: { ...history, ...fields } }, now).redriveBudget;
    recordRedriveSample(window, true, now);
    assert.equal(redriveAllowance(window, 'global').tier, 'expanded');
    const effect = redriveEffect(window);
    assert.equal(effect.before.samples, 0);
    assert.equal(effect.after.successRate, null);
    assert.equal(effect.deltaPercentagePoints, null);
  }
});
