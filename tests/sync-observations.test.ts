import assert from 'node:assert/strict';
import test from 'node:test';
import { SOURCE_MUTATION_LIMIT, SOURCE_REDRIVE_GLOBAL_LIMIT, SOURCE_REDRIVE_SOURCE_LIMIT, admitSourceMutation, forgetSourceSync,
  normalizeSyncObservations, recordSourceSync, sourceSyncObservation } from '../src/sync-observations.ts';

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
