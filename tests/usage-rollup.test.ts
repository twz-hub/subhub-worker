import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeUsageRollup, recordUsageSnapshot, usageRollupView } from '../src/usage-rollup';

const now = Date.parse('2026-12-12T12:00:00.000Z');

test('usage snapshots do not double count cumulative D1 usage and preserve request deltas', () => {
  const snapshot = { day: '2026-12-12', rows_read: 100, rows_written: 3 };
  const first = recordUsageSnapshot(undefined, snapshot, 1, now);
  const second = recordUsageSnapshot(first, snapshot, 1, now);
  const third = recordUsageSnapshot(second, { ...snapshot, rows_read: 110, rows_written: 1 }, 0, now);
  assert.deepEqual(third.days, [{ ...snapshot, rows_read: 110, requests: 2 }]);
  assert.equal(first.days[0].requests, 1);
  assert.equal(usageRollupView(third, 7, now).coverage.observedDays, 1);
  assert.deepEqual(usageRollupView(third, 7, now).totals, { requests: 2, rows_read: 110, rows_written: 3 });
});

test('usage normalizer rejects invalid, stale and future days and sanitizes unsafe counters', () => {
  const state = normalizeUsageRollup({ version: 1, secret: 'omit', days: [
    { day: '2026-12-12', requests: Infinity, rows_read: -1, rows_written: 1.5, url: 'secret' },
    { day: '2026-12-12', requests: 2, rows_read: 3, rows_written: 4 },
    { day: '2026-11-12', requests: 10 }, { day: '2026-12-13', requests: 10 },
    { day: '2026-11-31', requests: 10 }, null,
  ] }, now);
  assert.deepEqual(state, { version: 1, days: [{ day: '2026-12-12', requests: 2, rows_read: 3, rows_written: 4 }] });
  assert.equal(JSON.stringify(state).includes('secret'), false);
  assert.deepEqual(normalizeUsageRollup({ version: 2, days: state.days }, now).days, []);
});

test('usage rollover retains at most thirty days without fabricating missing observations', () => {
  let state: unknown;
  for (let index = 0; index < 40; index++) {
    const at = now + index * 86_400_000;
    state = recordUsageSnapshot(state, { day: new Date(at).toISOString().slice(0, 10), rows_read: index, rows_written: 1 }, 1, at);
  }
  const report = usageRollupView(state, 100, now + 39 * 86_400_000);
  assert.equal(report.days.length, 30);
  assert.equal(report.coverage.requestedDays, 30);
  assert.equal(report.totals.requests, 30);
  assert.equal(usageRollupView(undefined, 7, now).coverage.observedDays, 0);
});
