import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthReport, healthReport, healthReportText } from '../src/health-report';
import { buildHealthTrends } from '../src/health-trends';
import type { Env } from '../src/types';

const now = Date.parse('2026-12-12T12:00:00Z');
const sample = (ok: number, index = 0) => ({ t: new Date(Date.parse('2026-12-12T10:00:00Z') + index * 20 * 60_000).toISOString(), ok, ms: 42 });

test('health report retains evidence scope and never claims healthy for missing samples or platform skips', () => {
  const report = buildHealthReport(buildHealthTrends([{ id: 'SECRET_ID', history: [{ ...sample(1), reason: 'udp_unsupported' }] }], 7, now));
  assert.equal(report.status, 'unknown');
  assert.equal(report.statistics.successRatePercent, null);
  assert.equal(report.coverage.skippedSamples, 1);
  assert.equal(report.coverage.completeInventory, false);
  assert.deepEqual(report.coverage.measurementAgeHours, { newest: null, oldest: null, median: null, p90: null });
  assert.equal(report.forecast.projectedNodes, 0);
  assert.equal(report.forecast.states.unknown, 1);
  assert.deepEqual(report.forecast.confidence, { none: 1, low: 0, medium: 0, high: 0 });
  assert.deepEqual(report.recommendations, ['COLLECT_MORE_OBSERVATIONS', 'REVIEW_UNSUPPORTED_PROBES']);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /SECRET_ID|password|server/);
  assert.match(healthReportText(report), /Success rate: unknown/);
});

test('health report summarizes retained failures, trends and daily observations without node identity', () => {
  const trends = buildHealthTrends([{ id: 'PRIVATE_NODE', history: [1, 1, 1, 0, 0, 0, 0].map(sample) }], 1, now);
  const report = buildHealthReport(trends);
  assert.equal(report.status, 'degraded');
  assert.equal(report.coverage.measuredNodes, 1);
  assert.deepEqual(report.coverage.measurementAgeHours, { newest: 0, oldest: 0, median: 0, p90: 0 });
  assert.equal(report.statistics.samples, 7);
  assert.equal(report.statistics.decliningNodes, 1);
  assert.equal(report.forecast.projectedNodes, 1);
  assert.equal(report.forecast.states.declining, 1);
  assert.equal(report.forecast.meanProjectedSuccessRatePercent, 0);
  assert.deepEqual(report.recommendations, ['REVIEW_FAILED_TCP_CHECKS', 'REVIEW_DECLINING_NODES']);
  assert.equal(report.buckets.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_NODE/);
});

test('equal-weight success rates expose poor nodes hidden by a busy one and omit unscored nodes', () => {
  const history = (samples: number, successes: number) => Array.from({ length: samples }, (_, index) => sample(Number(index < successes)));
  const rows = [
    { id: 'PRIVATE_BUSY', history: history(40, 40) },
    { id: 'PRIVATE_FAILED', history: history(3, 0) },
    { id: 'PRIVATE_HALF', history: history(4, 2) },
    { id: 'PRIVATE_EIGHTY', history: history(5, 4) },
    { id: 'PRIVATE_SPARSE', history: history(2, 0) },
    { id: 'PRIVATE_SKIPPED', history: history(3, 0).map(value => ({ ...value, reason: 'platform_restricted' })) },
  ];
  const report = buildHealthReport(buildHealthTrends(rows, 7, now));
  assert.equal(report.statistics.successRatePercent, 85.2);
  assert.deepEqual(report.statistics.perMeasuredNodeSuccessRatePercent,
    { nodes: 4, mean: 57.5, p20: 0, median: 65, p80: 100, below50Nodes: 1, below80Nodes: 2 });
  assert.equal(report.status, 'healthy');
  const text = healthReportText(report);
  assert.match(text, /equal-weight success rate of 57.5%, p20=0%, median=65%, p80=100%/);
  assert.match(text, /below 50%=1, below 80%=2/);
  assert.doesNotMatch(JSON.stringify(report) + text, /PRIVATE/);
  const insufficient = buildHealthReport(buildHealthTrends(rows.slice(4), 7, now));
  assert.deepEqual(insufficient.statistics.perMeasuredNodeSuccessRatePercent,
    { nodes: 0, mean: null, p20: null, median: null, p80: null, below50Nodes: 0, below80Nodes: 0 });
  assert.match(healthReportText(insufficient), /p20=unknown, median=unknown, p80=unknown/);
});

test('node percentiles use nearest rank and the mean is calculated before rounding or converting to scores', () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({ id: `node-${index}`,
    history: Array.from({ length: 3 }, (_, position) => sample(Number(position < Math.floor(index / 20)))) }));
  const distribution = buildHealthReport(buildHealthTrends(rows.reverse(), 7, now)).statistics.perMeasuredNodeSuccessRatePercent;
  assert.deepEqual(distribution, { nodes: 100, mean: 60, p20: 0, median: 66.7, p80: 100, below50Nodes: 40, below80Nodes: 60 });
  const single = buildHealthReport(buildHealthTrends([{ id: 'node', history: [1, 1, 0].map(sample) }], 1, now));
  assert.equal(single.statistics.perMeasuredNodeSuccessRatePercent.mean, 66.7);
});

test('equal-weight means and even medians round half tenths up without binary rounding loss', () => {
  const rows = [[1, 5], [23, 40]].map(([successes, count]) => ({ id: `node-${count}`,
    history: Array.from({ length: count }, (_, index) => sample(Number(index < successes))) }));
  const report = buildHealthReport(buildHealthTrends(rows, 7, now));
  assert.deepEqual(report.statistics.perMeasuredNodeSuccessRatePercent,
    { nodes: 2, mean: 38.8, p20: 20, median: 38.8, p80: 57.5, below50Nodes: 1, below80Nodes: 2 });
  assert.doesNotThrow(() => JSON.stringify(report));
});

test('completed UTC periods compare pooled samples in equal windows and ignore the partial current day', () => {
  const history = [
    { t: '2026-12-06T00:00:00.000Z', ok: 1 }, { t: '2026-12-07T12:00:00Z', ok: 1 }, { t: '2026-12-08T23:59:59.999Z', ok: 0 },
    { t: '2026-12-09T00:00:00Z', ok: 1 }, { t: '2026-12-09T01:00:00Z', ok: 1 }, { t: '2026-12-09T02:00:00Z', ok: 1 },
    { t: '2026-12-10T00:00:00Z', ok: 0 }, { t: '2026-12-11T23:59:59.999Z', ok: 0 }, { t: '2026-12-12T00:00:00Z', ok: 1 },
  ];
  const report = buildHealthReport(buildHealthTrends([{ id: 'PRIVATE', history }], 7, now));
  assert.deepEqual(report.completedPeriodComparison, { daysPerPeriod: 3, complete: true,
    previous: { from: '2026-12-06', through: '2026-12-08', sampledDays: 3, samples: 3, successes: 2, successRatePercent: 66.7 },
    recent: { from: '2026-12-09', through: '2026-12-11', sampledDays: 3, samples: 5, successes: 3, successRatePercent: 60 },
    successRateDeltaPercentagePoints: -6.7 });
  assert.equal(report.dailyChange?.latestDay, '2026-12-12');
  const text = healthReportText(report);
  assert.match(text, /Previous 3 completed UTC days .*2026-12-06 through 2026-12-08, 3 days sampled, 2\/3 successful, 66.7%/);
  assert.match(text, /Recent 3 completed UTC days .*2026-12-09 through 2026-12-11, 3 days sampled, 3\/5 successful, 60%/);
  assert.match(text, /Completed period change in percentage points=-6\.7/);
  const withGap = history.map((value, index) => index === 6 ? { ...value, reason: 'udp_unsupported' } : value);
  const incomplete = buildHealthReport(buildHealthTrends([{ id: 'PRIVATE', history: withGap }], 7, now));
  assert.equal(incomplete.completedPeriodComparison?.recent.sampledDays, 2);
  assert.equal(incomplete.completedPeriodComparison?.recent.successRatePercent, 75);
  assert.equal(incomplete.completedPeriodComparison?.complete, false);
  assert.equal(incomplete.completedPeriodComparison?.successRateDeltaPercentagePoints, null);
  assert.match(healthReportText(incomplete), /unknown \(missing sample days\)/);
  assert.doesNotMatch(JSON.stringify(incomplete) + text, /PRIVATE/);
});

test('completed periods omit the oldest unmatched day and leave unsampled rates unknown', () => {
  for (const [days, daysPerPeriod] of [[14, 6], [30, 14]]) {
    const oldest = new Date(now - (days - 1) * 86_400_000).toISOString();
    const trends = buildHealthTrends([{ id: 'oldest', history: [{ t: oldest, ok: 1 }] }], days, now);
    const comparison = buildHealthReport(trends).completedPeriodComparison!;
    assert.equal(comparison.daysPerPeriod, daysPerPeriod);
    assert.equal(comparison.previous.from, trends.buckets[1].day);
    assert.equal(comparison.previous.samples, 0);
    assert.equal(comparison.previous.successRatePercent, null);
    assert.equal(comparison.recent.through, '2026-12-11');
    assert.equal(comparison.successRateDeltaPercentagePoints, null);
  }
  const oneDay = buildHealthReport(buildHealthTrends([], 1, now));
  assert.equal(oneDay.completedPeriodComparison, null);
  assert.match(healthReportText(oneDay), /Completed period comparison unavailable/);
});

test('health report forecast aggregates only usable per-node projections and stays bounded', () => {
  const trends = buildHealthTrends([
    { id: 'private-a', history: [1, 1, 1, 0, 0, 0].map(sample) },
    { id: 'private-b', history: [sample(1)] },
  ], 1, now);
  const report = buildHealthReport(trends);
  assert.deepEqual(report.forecast, { scope: 'measured_nodes_in_selected_page', horizonHours: 24,
    method: 'damped_recent_trend', confidenceBasis: 'per_node_sample_count', projectedNodes: 1,
    staleEvidenceNodes: 0, states: { unknown: 1, stable: 0, improving: 0, declining: 1 },
    confidence: { none: 1, low: 1, medium: 0, high: 0 }, meanProjectedSuccessRatePercent: 0, reportOnly: true });
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-[ab]/);
});

test('health report identifies stale prediction evidence separately from insufficient samples', () => {
  const trends = buildHealthTrends([{ id: 'old-evidence', history: Array.from({ length: 6 }, (_, index) => ({
    t: new Date(now - (index + 2) * 86_400_000).toISOString(), ok: 1, ms: 42,
  })) }], 7, now);
  const report = buildHealthReport(trends);
  assert.equal(report.forecast.states.unknown, 1);
  assert.equal(report.forecast.staleEvidenceNodes, 1);
  assert.equal(report.forecast.projectedNodes, 0);
  assert.deepEqual(report.forecast.confidence, { none: 1, low: 0, medium: 0, high: 0 });
});

test('health report aggregates confidence tiers without implying calibrated probability', () => {
  const spacedHistory = (count: number, value: (index: number) => number) => Array.from({ length: count }, (_, index) => ({
    t: new Date(now - 62 * 60_000 + index * 60 * 60_000 / (count - 1)).toISOString(), ok: value(index), ms: 42,
  }));
  const trends = buildHealthTrends([
    { id: 'low-confidence', history: [1, 1, 1, 0, 0, 0].map(sample) },
    { id: 'medium-confidence', history: spacedHistory(10, index => index < 5 ? 1 : 0) },
    { id: 'high-confidence', history: spacedHistory(20, index => index % 2) },
  ], 1, now);
  const report = buildHealthReport(trends);
  assert.deepEqual(report.forecast.confidence, { none: 0, low: 1, medium: 1, high: 1 });
  assert.match(healthReportText(report), /Forecast confidence: none=0; low=1; medium=1; high=1/);
});

test('health report compares adjacent sampled UTC days without inventing missing-day changes', () => {
  const history = [
    ...[1, 1, 0].map((ok, index) => ({ t: new Date(Date.parse('2026-12-10T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
    ...[1, 1, 1].map((ok, index) => ({ t: new Date(Date.parse('2026-12-11T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
  ];
  const trends = buildHealthTrends([{ id: 'private-daily-node', history }], 7, now);
  const report = buildHealthReport(trends);
  assert.deepEqual(report.dailyCoverage, { windowDays: 7, sampledDays: 2, emptyDays: 5, complete: false,
    sampledDayPercent: 28.6, longestEmptyRunDays: 4,
    longestEmptyRun: { from: '2026-12-06', through: '2026-12-09' }, trailingEmptyDays: 1,
    latestSampledDay: '2026-12-11', allFailedDays: 0, latestAllFailedDay: null,
    minimumSamplesPerSampledDay: 3, medianSamplesPerSampledDay: 3, maximumSamplesPerSampledDay: 3 });
  assert.deepEqual(report.dailyChange, { previousDay: '2026-12-10', latestDay: '2026-12-11',
    successRateDeltaPercentagePoints: 33.3, sampleDelta: 0, reportOnly: true });
  assert.match(healthReportText(report), /Daily change: 2026-12-10 to 2026-12-11/);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-daily-node/);

  const withGap = buildHealthTrends([{ id: 'private-gap-node', history: [
    ...history.slice(0, 3), ...[1, 1, 1].map((ok, index) => ({ t: new Date(Date.parse('2026-12-12T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
  ] }], 7, now);
  const gapReport = buildHealthReport(withGap);
  assert.equal(gapReport.dailyChange, null);
  assert.deepEqual(gapReport.dailyCoverage, { windowDays: 7, sampledDays: 2, emptyDays: 5, complete: false,
    sampledDayPercent: 28.6, longestEmptyRunDays: 4,
    longestEmptyRun: { from: '2026-12-06', through: '2026-12-09' }, trailingEmptyDays: 0,
    latestSampledDay: '2026-12-12', allFailedDays: 0, latestAllFailedDay: null,
    minimumSamplesPerSampledDay: 1, medianSamplesPerSampledDay: 2, maximumSamplesPerSampledDay: 3 });
});

test('daily coverage counts consecutive empty UTC days including partial and fully empty windows', () => {
  const history = [6, 2].map(daysAgo => ({ t: new Date(now - daysAgo * 86_400_000).toISOString(), ok: 0 }));
  const report = buildHealthReport(buildHealthTrends([{ id: 'gap', history }], 7, now));
  assert.equal(report.dailyCoverage.longestEmptyRunDays, 3);
  assert.deepEqual(report.dailyCoverage.longestEmptyRun, { from: '2026-12-07', through: '2026-12-09' });
  assert.equal(report.dailyCoverage.trailingEmptyDays, 2);
  assert.equal(report.dailyCoverage.allFailedDays, 2);
  assert.equal(report.dailyCoverage.latestAllFailedDay, '2026-12-10');
  assert.equal(report.status, 'unknown');
  assert.match(healthReportText(report), /Longest run of empty UTC days: 3 \(2026-12-07 through 2026-12-09\)/);
  const trailing = buildHealthReport(buildHealthTrends([{ id: 'gap', history: history.slice(0, 1) }], 7, now));
  assert.equal(trailing.dailyCoverage.longestEmptyRunDays, 6);
  assert.equal(trailing.dailyCoverage.trailingEmptyDays, 6);
  const empty = buildHealthReport(buildHealthTrends([], 30, now));
  assert.equal(empty.dailyCoverage.longestEmptyRunDays, 30);
  assert.deepEqual(empty.dailyCoverage.longestEmptyRun, { from: '2026-11-13', through: '2026-12-12' });
  assert.equal(empty.dailyCoverage.trailingEmptyDays, 30);
  assert.equal(empty.dailyCoverage.latestSampledDay, null);
  assert.equal(empty.dailyCoverage.allFailedDays, 0);
  assert.equal(empty.dailyCoverage.latestAllFailedDay, null);
  assert.match(healthReportText(empty), /Trailing empty UTC days: 30 \(latest sampled day: none\)/);
  assert.match(healthReportText(empty), /UTC days with only failed TCP checks: 0 \(latest: none\)/);
});

test('daily coverage picks the latest tied gap and separates all-failure days from skipped or absent evidence', () => {
  const history = [
    { t: '2026-12-05T23:59:59.999Z', ok: 1 },
    { t: '2026-12-06T00:00:00.000Z', ok: 0 },
    { t: '2026-12-09T23:59:59.999Z', ok: 0 },
    { t: '2026-12-10T00:00:00.000Z', ok: 1 },
    { t: '2026-12-11T00:00:00.000Z', ok: 0, reason: 'platform_restricted' },
    { t: '2026-12-12T12:00:00.001Z', ok: 0 },
  ];
  const report = buildHealthReport(buildHealthTrends([{ id: 'private-days', history }], 7, now));
  assert.equal(report.dailyCoverage.longestEmptyRunDays, 2);
  assert.deepEqual(report.dailyCoverage.longestEmptyRun, { from: '2026-12-11', through: '2026-12-12' });
  assert.equal(report.dailyCoverage.latestSampledDay, '2026-12-10');
  assert.equal(report.dailyCoverage.latestAllFailedDay, '2026-12-09');
  assert.match(healthReportText(report), /Trailing empty UTC days: 2 \(latest sampled day: 2026-12-10\)/);
  assert.match(healthReportText(report), /UTC days with only failed TCP checks: 2 \(latest: 2026-12-09\)/);
  assert.deepEqual(report.recommendations, ['REVIEW_FAILED_TCP_CHECKS', 'REVIEW_UNSUPPORTED_PROBES', 'REVIEW_HISTORY_COVERAGE']);
});

test('all-failure days use exact counts across the selected page even when success rounds to zero', () => {
  const rows = Array.from({ length: 51 }, (_, nodeIndex) => ({ id: `node-${nodeIndex}`,
    history: Array.from({ length: 40 }, (_, sampleIndex) => sample(Number(nodeIndex === 0 && sampleIndex === 0))),
  }));
  const report = buildHealthReport(buildHealthTrends(rows, 1, now));
  assert.equal(report.buckets[0].successes, 1);
  assert.equal(report.buckets[0].successRatePercent, 0);
  assert.equal(report.dailyCoverage.allFailedDays, 0);
  assert.equal(report.dailyCoverage.latestAllFailedDay, null);
});

test('daily coverage identifies complete sampled windows without exposing node identities', () => {
  const history = [1, 0, 1].map((ok, index) => ({
    t: new Date(Date.parse('2026-12-12T01:00:00Z') + index * 60_000).toISOString(), ok, ms: 42,
  }));
  const report = buildHealthReport(buildHealthTrends([{ id: 'private-coverage-node', history }], 1, now));
  assert.deepEqual(report.dailyCoverage, { windowDays: 1, sampledDays: 1, emptyDays: 0, complete: true,
    sampledDayPercent: 100, longestEmptyRunDays: 0,
    longestEmptyRun: null, trailingEmptyDays: 0, latestSampledDay: '2026-12-12',
    allFailedDays: 0, latestAllFailedDay: null,
    minimumSamplesPerSampledDay: 3, medianSamplesPerSampledDay: 3, maximumSamplesPerSampledDay: 3 });
  assert.match(healthReportText(report), /Daily coverage: 1\/1 UTC days sampled \(100%\); 0 empty; complete=true; sample-count-min-median-max=3-3-3/);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-coverage-node/);
});

test('health report summarizes newest and oldest valid TCP measurement ages for the selected page', () => {
  const history = (ageHours: number) => Array.from({ length: 3 }, (_, index) => ({
    t: new Date(now - ageHours * 3_600_000 - (2 - index) * 60_000).toISOString(), ok: 1, ms: 42,
  }));
  const report = buildHealthReport(buildHealthTrends([
    { id: 'private-fresh', history: history(1) },
    { id: 'private-old', history: history(5) },
  ], 7, now));
  assert.deepEqual(report.coverage.measurementAgeHours, { newest: 1, oldest: 5, median: 3, p90: 5 });
  assert.match(healthReportText(report), /TCP evidence age: newest=1h; median=3h; p90=5h; oldest=5h/);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-(fresh|old)/);
});

test('health report groups selected-page TCP evidence into fixed age bands', () => {
  const history = (ageHours: number) => Array.from({ length: 3 }, (_, index) => ({
    t: new Date(now - ageHours * 3_600_000 - (2 - index) * 60_000).toISOString(), ok: 1, ms: 42,
  }));
  const report = buildHealthReport(buildHealthTrends([
    { id: 'private-recent', history: history(0.5) },
    { id: 'private-day', history: history(1) },
    { id: 'private-old', history: history(24) },
  ], 7, now));
  assert.deepEqual(report.coverage.measurementAgeBands, {
    underOneHour: 1, oneToTwentyFourHours: 1, atLeastTwentyFourHours: 1, unknown: 0,
  });
  assert.match(healthReportText(report), /TCP evidence age bands: <1h=1; 1-24h=1; >=24h=1; unknown=0/);
  const empty = buildHealthReport(buildHealthTrends([], 1, now));
  assert.deepEqual(empty.coverage.measurementAgeBands, {
    underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0, unknown: 0,
  });
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-(recent|day|old)/);
});

test('health report summarizes retained sample-count spread across measured nodes', () => {
  const history = (count: number) => Array.from({ length: count }, (_, index) => ({
    t: new Date(now - (count - index) * 60_000).toISOString(), ok: 1, ms: 42,
  }));
  const report = buildHealthReport(buildHealthTrends([
    { id: 'private-three', history: history(3) },
    { id: 'private-four', history: history(4) },
    { id: 'private-two', history: history(2) },
  ], 1, now));
  assert.deepEqual(report.coverage.samplesPerMeasuredNode, { minimum: 3, median: 3.5, maximum: 4 });
  assert.match(healthReportText(report), /Samples per measured node: min=3; median=3.5; max=4/);
  const empty = buildHealthReport(buildHealthTrends([], 1, now));
  assert.deepEqual(empty.coverage.samplesPerMeasuredNode, { minimum: null, median: null, maximum: null });
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-(three|four|two)/);
});

test('coverage reports invalid sample share separately from skipped and oversized evidence', () => {
  const history = [sample(1), { ...sample(0), reason: 'udp_unsupported' }, { t: 'bad-time', ok: 1 }, sample(0)];
  const report = buildHealthReport(buildHealthTrends([{ id: 'private-quality-node', history, history_oversized: 1 }], 1, now));
  assert.equal(report.coverage.invalidSamples, 1);
  assert.equal(report.coverage.skippedSamples, 1);
  assert.equal(report.coverage.oversizedHistories, 1);
  assert.equal(report.coverage.invalidSamplePercent, 25);
  assert.match(healthReportText(report), /Invalid sample share: 25%/);
  const empty = buildHealthReport(buildHealthTrends([], 1, now));
  assert.equal(empty.coverage.invalidSamplePercent, null);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-quality-node/);
});

test('health report delegates bounded trend selection, shares cached read and validates format before D1', async () => {
  let reads = 0;
  const env = { DB: { prepare(query: string) {
    assert.doesNotMatch(query, /SELECT \*|detail|server|password/);
    const statement = { bind: (..._values: unknown[]) => statement, all: async () => {
      reads++;
      return { results: [{ id: 'node-a', history: JSON.stringify([sample(1), sample(1), sample(1)]) },
        { id: 'node-b', history: '[]' }] };
    } };
    return statement;
  } } } as unknown as Env;
  const report = await healthReport(env, new URL('https://panel.invalid/api/health/report?format=text&limit=1'), now);
  assert.equal(report.format, 'text');
  assert.equal(report.report.nextCursor, 'node-a');
  assert.equal(report.report.coverage.selectedNodes, 1);
  assert.equal(report.report.status, 'healthy');
  assert.equal(reads, 1);
  const ranged = await healthReport(env, new URL('https://panel.invalid/api/health/report?from=2026-12-12&through=2026-12-12'), now);
  assert.equal(ranged.report.window.days, 1);
  assert.equal(ranged.report.window.through, '2026-12-12T23:59:59.999Z');
  assert.equal(ranged.report.statistics.samples, 3);
  assert.equal(reads, 2);
  for (const query of ['format=html', 'format=', 'format=json&format=text', 'format=json&unknown=x', 'days=90', 'ids=a&limit=1',
    'from=2026-12-12', 'days=7&from=2026-12-12&through=2026-12-12', 'from=2026-12-12&through=2026-12-10']) {
    await assert.rejects(healthReport(env, new URL('https://panel.invalid/api/health/report?' + query), now),
      /健康报告格式无效|健康趋势/);
  }
  assert.equal(reads, 2);
});
