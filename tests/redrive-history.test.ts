import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, utcDay } from '../src/free-policy';
import { normalizeRedriveHistory, pruneRedriveHistory, recordRedriveBatch, redriveReport } from '../src/redrive-history';

const now = Date.parse('2026-12-15T10:00:00Z');

test('daily redrive outcomes use the reservation policy at each scope, including unclassified legacy deliveries', () => {
  const history = normalizeRedriveHistory(null, now);
  const first = recordRedriveBatch(history, { at: now, success: true, results: [
    { sourceId: '__proto__', globalAdaptive: true, sourceAdaptive: false }, { sourceId: '__proto__' },
  ] });
  const updated = recordRedriveBatch(first, { at: now, success: false, results: [
    { sourceId: 'other', globalAdaptive: false, sourceAdaptive: true },
  ] });
  assert.deepEqual(history.days, []);
  assert.equal(first.days[0].total[0], 0);
  const stored = normalizeRedriveHistory(JSON.parse(JSON.stringify(updated)), now);
  const report = redriveReport(stored, new URLSearchParams(), now);
  assert.equal(report.current.series.length, 7);
  assert.equal(report.current.totals?.samples, 3);
  assert.equal(report.current.totals?.successRate, 2 / 3);
  assert.equal(report.current.totals?.before.successRate, 0);
  assert.equal(report.current.totals?.after.successRate, 1);
  assert.equal(report.current.totals?.unclassified.samples, 1);
  assert.equal(report.current.series[0].result?.successRate, null);
  assert.equal(report.trend?.overall.verdict, 'insufficient');
  const scoped = redriveReport(stored, new URLSearchParams('sourceId=__proto__&days=1'), now);
  assert.equal(scoped.current.totals?.before.successes, 1);
  assert.equal(scoped.current.totals?.after.samples, 0);
  assert.equal(scoped.current.totals?.unclassified.samples, 1);
  assert.doesNotMatch(JSON.stringify(scoped), /other/);
});

test('period trends compare weighted totals across consecutive UTC windows including gaps and leap day', () => {
  const current = Date.parse('2028-03-02T00:00:00Z');
  let history = normalizeRedriveHistory(null, current);
  for (const [offset, samples, success, adaptive] of [[4, 6, false, true], [2, 6, false, false], [2, 2, false, true],
    [1, 10, true, true], [0, 5, true, true]] as const) {
    history = recordRedriveBatch(history, { at: current - offset * DAY_MS, success,
      results: Array.from({ length: samples }, () => ({ sourceId: 'sample', globalAdaptive: adaptive, sourceAdaptive: adaptive })) });
  }
  const report = redriveReport(history, new URLSearchParams('days=2&through=2028-03-01'), current);
  assert.equal(report.previous.from, '2028-02-27');
  assert.equal(report.current.from, '2028-02-29');
  assert.equal(report.current.includesToday, false);
  assert.equal(report.current.totals?.samples, 18);
  assert.equal(report.current.totals?.successRate, 10 / 18);
  assert.equal(report.current.totals?.deltaPercentagePoints, 83.33);
  assert.deepEqual(report.trend, { overall: { verdict: 'improved', deltaPercentagePoints: 55.56 },
    adaptive: { verdict: 'improved', deltaPercentagePoints: 83.33 } });
  assert.equal(report.previous.series[1].result?.samples, 0);
  assert.equal(report.previous.series[1].result?.successRate, null);
  const today = redriveReport(history, new URLSearchParams('days=1'), current);
  assert.equal(today.current.includesToday, true);
  assert.equal(today.current.totals?.samples, 5);
  assert.equal(today.trend?.overall.deltaPercentagePoints, null);
});

test('30 UTC days expire at midnight without a new delivery, and invalid ranges never silently truncate comparisons', () => {
  const yesterday = now - DAY_MS;
  const oldest = now - 29 * DAY_MS;
  const start = normalizeRedriveHistory(undefined, oldest);
  const history = recordRedriveBatch(start, { at: oldest, success: true, results: [{ sourceId: 'source' }] });
  const largest = redriveReport(history, new URLSearchParams('days=15'), now);
  assert.equal(largest.previous.from, utcDay(oldest));
  assert.equal(largest.previous.totals?.samples, 1);
  const midnight = Date.parse('2026-12-16T00:00:00Z');
  assert.equal(pruneRedriveHistory(history, midnight - 1), history);
  assert.deepEqual(pruneRedriveHistory(history, midnight).days, []);
  assert.deepEqual(normalizeRedriveHistory(history, midnight).days, []);
  for (const query of ['days=0', 'days=16', 'days=01', 'days=2&days=1', `days=15&through=${utcDay(yesterday)}`,
    'through=2026-12-16', 'through=2026-11-31', 'through=2026-12-01T00:00:00Z', 'sourceId=', 'sourceId=foo+bar', 'filter=all']) {
    assert.throws(() => redriveReport(history, new URLSearchParams(query), now), /周期或来源无效/);
  }
});

test('invalid source breakdowns and bounded storage cannot fabricate a complete per-source trend', () => {
  let history = normalizeRedriveHistory(null, now);
  for (let offset = 29; offset >= 0; offset--) {
    history = recordRedriveBatch(history, { at: now - offset * DAY_MS, success: true,
      results: Array.from({ length: 36 }, (_, index) => ({ sourceId: String(index).padStart(128, 's'),
        globalAdaptive: true, sourceAdaptive: false })) });
  }
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 96 * 1024);
  const restored = normalizeRedriveHistory(structuredClone(history), now);
  const global = redriveReport(restored, new URLSearchParams('days=15'), now);
  assert.equal(global.previous.totals?.samples, 15 * 36);
  assert.equal(global.current.totals?.samples, 15 * 36);
  assert.equal(global.trend?.overall.verdict, 'unchanged');
  const source = redriveReport(restored, new URLSearchParams('days=15&sourceId=' + '0'.padStart(128, 's')), now);
  assert.equal(source.previous.series[0].result, null);
  assert.ok(source.previous.missingSourceDays.length > 0);
  assert.equal(source.previous.totals, null);
  assert.equal(source.trend, null);
  assert.equal(source.current.series.at(-1)?.result?.successRate, 1);
  const damaged = normalizeRedriveHistory({ version: 1, days: [
    { day: utcDay(now), total: [1, 1, 0, 0, 0, 0], sources: { source: [1, 0, 0, 0, 0, 0] } },
    { day: utcDay(now - DAY_MS), total: [1, 2, 3, 4, 0, 0] },
    { day: utcDay(now + DAY_MS), total: [1, 1, 1, 1, 0, 0] },
  ] }, now);
  assert.deepEqual(damaged.days, [{ day: utcDay(now), total: [1, 1, 0, 0, 0, 0], sources: null }]);
});
