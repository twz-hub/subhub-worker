import type { Env } from './types';
import { healthTrends, type buildHealthTrends } from './health-trends';
import { PublicError } from './util';

type Trends = ReturnType<typeof buildHealthTrends>;

function median(sorted: number[]) {
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function meanSuccessPercent(measured: Trends['nodes']) {
  if (!measured.length) return null;
  let numerator = 0n, denominator = 1n;
  for (const node of measured) {
    numerator = numerator * BigInt(node.samples) + denominator * BigInt(node.successes);
    denominator *= BigInt(node.samples);
  }
  denominator *= BigInt(measured.length);
  return Number((numerator * 1000n + denominator / 2n) / denominator) / 10;
}

function measuredSuccessRates(measured: Trends['nodes']) {
  const ordered = measured.slice().sort((left, right) => left.successes * right.samples - right.successes * left.samples);
  const nodes = ordered.length;
  const percentile = (rank: number) => ordered[Math.ceil(nodes * rank / 100) - 1]?.successRatePercent ?? null;
  const middle = ordered.slice(Math.floor((nodes - 1) / 2), Math.floor(nodes / 2) + 1);
  return { nodes, mean: meanSuccessPercent(ordered), p20: percentile(20), median: meanSuccessPercent(middle), p80: percentile(80),
    below50Nodes: ordered.filter(node => node.successes * 2 < node.samples).length,
    below80Nodes: ordered.filter(node => node.successes * 5 < node.samples * 4).length };
}

function completedPeriodComparison(buckets: Trends['buckets'], lastDayIsPartial: boolean) {
  const completedDays = lastDayIsPartial ? buckets.slice(0, -1) : buckets;
  const daysPerPeriod = Math.floor(completedDays.length / 2);
  if (daysPerPeriod < 1) return null;
  const summarize = (days: Trends['buckets']) => {
    const samples = days.reduce((total, day) => total + day.samples, 0);
    const successes = days.reduce((total, day) => total + day.successes, 0);
    return { from: days[0].day, through: days[days.length - 1].day,
      sampledDays: days.filter(day => day.samples > 0).length, samples, successes,
      successRatePercent: samples ? Math.round(successes * 1000 / samples) / 10 : null };
  };
  const previous = summarize(completedDays.slice(-2 * daysPerPeriod, -daysPerPeriod));
  const recent = summarize(completedDays.slice(-daysPerPeriod));
  const complete = previous.sampledDays === daysPerPeriod && recent.sampledDays === daysPerPeriod;
  return { daysPerPeriod, previous, recent, complete,
    successRateDeltaPercentagePoints: complete && previous.successRatePercent !== null && recent.successRatePercent !== null
      ? Math.round((recent.successRatePercent - previous.successRatePercent) * 10) / 10 : null };
}

function emptyDayRuns(buckets: Trends['buckets']) {
  let trailingEmptyDays = 0, longestEmptyRunDays = 0;
  let longestEmptyRun: { from: string; through: string } | null = null;
  for (const [index, bucket] of buckets.entries()) {
    if (bucket.samples > 0) {
      trailingEmptyDays = 0;
      continue;
    }
    trailingEmptyDays++;
    if (trailingEmptyDays >= longestEmptyRunDays) {
      longestEmptyRunDays = trailingEmptyDays;
      longestEmptyRun = { from: buckets[index + 1 - trailingEmptyDays].day, through: bucket.day };
    }
  }
  return { trailingEmptyDays, longestEmptyRunDays, longestEmptyRun };
}

export function buildHealthReport(trends: Trends) {
  const measured = trends.nodes.filter(node => node.coverage.state === 'measured');
  const measuredNodes = measured.length;
  const measuredSampleCounts = measured
    .map(node => node.coverage.retainedSamples).sort((left, right) => left - right);
  const measurementAges = measured
    .map(node => typeof node.coverage.lastMeasuredAt === 'string' ? Date.parse(node.coverage.lastMeasuredAt) : NaN)
    .filter(at => Number.isFinite(at) && at <= Date.parse(trends.generatedAt))
    .map(at => Math.max(0, Date.parse(trends.generatedAt) - at) / 3_600_000);
  const decliningNodes = trends.nodes.filter(node => node.trend.direction === 'declining').length;
  const improvingNodes = trends.nodes.filter(node => node.trend.direction === 'improving').length;
  const predictions = trends.nodes.map(node => node.prediction);
  const usablePredictions = predictions.filter(prediction => prediction.projectedSuccessRatePercent !== null);
  const forecastStates = { unknown: 0, stable: 0, improving: 0, declining: 0 };
  const forecastConfidence = { none: 0, low: 0, medium: 0, high: 0 };
  const staleEvidenceNodes = predictions.filter(prediction => prediction.basis === 'stale_evidence').length;
  for (const prediction of predictions) {
    forecastStates[prediction.state]++;
    forecastConfidence[prediction.confidence]++;
  }
  const projectedSuccessRatePercent = usablePredictions.length
    ? Math.round(usablePredictions.reduce((sum, prediction) => sum + prediction.projectedSuccessRatePercent!, 0) /
      usablePredictions.length * 10) / 10 : null;
  const dailyBuckets = trends.buckets.slice(0, 30);
  const lastDayIsPartial = dailyBuckets.at(-1)?.day === trends.generatedAt.slice(0, 10);
  const sampledDays = dailyBuckets.filter(bucket => bucket.samples > 0);
  const latestDay = sampledDays.at(-1);
  const allFailedDays = sampledDays.filter(bucket => bucket.failures === bucket.samples);
  const dailySampleCounts = sampledDays.map(bucket => bucket.samples);
  const sortedDailySampleCounts = dailySampleCounts.slice().sort((left, right) => left - right);
  const dailyCoverage = { windowDays: dailyBuckets.length, sampledDays: sampledDays.length,
    latestSampledDay: latestDay?.day ?? null, ...emptyDayRuns(dailyBuckets),
    allFailedDays: allFailedDays.length, latestAllFailedDay: allFailedDays.at(-1)?.day ?? null,
    emptyDays: dailyBuckets.length - sampledDays.length, complete: dailyBuckets.length > 0 && sampledDays.length === dailyBuckets.length,
    sampledDayPercent: dailyBuckets.length ? Math.round(sampledDays.length * 1000 / dailyBuckets.length) / 10 : null,
    minimumSamplesPerSampledDay: dailySampleCounts.length ? Math.min(...dailySampleCounts) : null,
    medianSamplesPerSampledDay: median(sortedDailySampleCounts),
    maximumSamplesPerSampledDay: dailySampleCounts.length ? Math.max(...dailySampleCounts) : null };
  const classifiedSamples = trends.summary.samples + trends.summary.skippedSamples + trends.summary.invalidSamples;
  const invalidSamplePercent = classifiedSamples
    ? Math.round(trends.summary.invalidSamples * 1000 / classifiedSamples) / 10 : null;
  const previousDay = sampledDays.at(-2);
  const consecutiveDays = latestDay && previousDay &&
    Date.parse(`${latestDay.day}T00:00:00.000Z`) - Date.parse(`${previousDay.day}T00:00:00.000Z`) === 86_400_000;
  const dailyChange = consecutiveDays && latestDay.samples > 0 && previousDay.samples > 0 &&
    latestDay.successRatePercent !== null && previousDay.successRatePercent !== null
    ? { previousDay: previousDay.day, latestDay: latestDay.day,
      successRateDeltaPercentagePoints: Math.round((latestDay.successRatePercent - previousDay.successRatePercent) * 10) / 10,
      sampleDelta: latestDay.samples - previousDay.samples, reportOnly: true }
    : null;
  const sortedMeasurementAges = measurementAges.slice().sort((left, right) => left - right);
  const medianMeasurementAge = median(sortedMeasurementAges);
  const measurementAgeHours = measurementAges.length ? {
    newest: Math.round(sortedMeasurementAges[0] * 10) / 10,
    oldest: Math.round(sortedMeasurementAges.at(-1)! * 10) / 10,
    median: Math.round(medianMeasurementAge! * 10) / 10,
    p90: Math.round(sortedMeasurementAges[Math.ceil(sortedMeasurementAges.length * 0.9) - 1] * 10) / 10,
  } : { newest: null, oldest: null, median: null, p90: null };
  const measurementAgeBands = { underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0,
    unknown: measuredNodes - measurementAges.length };
  for (const ageHours of measurementAges) {
    if (ageHours < 1) measurementAgeBands.underOneHour++;
    else if (ageHours < 24) measurementAgeBands.oneToTwentyFourHours++;
    else measurementAgeBands.atLeastTwentyFourHours++;
  }
  const recommendations: string[] = [];
  const sufficient = measuredNodes > 0;
  const degraded = sufficient && trends.summary.successRatePercent !== null && trends.summary.successRatePercent < 50;
  if (!sufficient) recommendations.push('COLLECT_MORE_OBSERVATIONS');
  if (degraded) recommendations.push('REVIEW_FAILED_TCP_CHECKS');
  if (decliningNodes) recommendations.push('REVIEW_DECLINING_NODES');
  if (trends.summary.skippedSamples) recommendations.push('REVIEW_UNSUPPORTED_PROBES');
  if (trends.summary.invalidSamples || trends.summary.oversizedHistories) recommendations.push('REVIEW_HISTORY_COVERAGE');
  return {
    version: 1,
    scope: 'selected_nodes_retained_tcp_health_report',
    generatedAt: trends.generatedAt,
    window: { days: trends.window.days, from: trends.window.from, through: trends.window.through, timezone: 'UTC' },
    status: !sufficient ? 'unknown' : degraded ? 'degraded' : decliningNodes ? 'notice' : 'healthy',
    coverage: { selectedNodes: trends.summary.nodeCount, measuredNodes,
      insufficientNodes: trends.summary.nodeCount - measuredNodes, maxRetainedSamplesPerNode: 40,
      measurementAgeHours, measurementAgeBands,
      samplesPerMeasuredNode: { minimum: measuredSampleCounts[0] ?? null,
        median: median(measuredSampleCounts), maximum: measuredSampleCounts.at(-1) ?? null },
      skippedSamples: trends.summary.skippedSamples, invalidSamples: trends.summary.invalidSamples,
      invalidSamplePercent,
      oversizedHistories: trends.summary.oversizedHistories, completeInventory: false,
      probe: 'retained_tcp_only', minimumSamplesPerMeasuredNode: 3 },
    statistics: { samples: trends.summary.samples, successes: trends.summary.successes, failures: trends.summary.failures,
      successRatePercent: trends.summary.successRatePercent, medianLatencyMs: trends.summary.medianLatencyMs,
      perMeasuredNodeSuccessRatePercent: measuredSuccessRates(measured),
      decliningNodes, improvingNodes },
    forecast: { scope: 'measured_nodes_in_selected_page', horizonHours: 24, method: 'damped_recent_trend',
      confidenceBasis: 'per_node_sample_count', projectedNodes: usablePredictions.length, staleEvidenceNodes,
      states: forecastStates, confidence: forecastConfidence,
      meanProjectedSuccessRatePercent: projectedSuccessRatePercent, reportOnly: true },
    dailyCoverage,
    dailyChange,
    completedPeriodComparison: completedPeriodComparison(dailyBuckets, lastDayIsPartial),
    buckets: dailyBuckets.map(bucket => ({ day: bucket.day, samples: bucket.samples,
      successes: bucket.successes, failures: bucket.failures, successRatePercent: bucket.successRatePercent,
      medianLatencyMs: bucket.medianLatencyMs })),
    recommendations,
  };
}

export async function healthReport(env: Env, url: URL, nowMs = Date.now()) {
  const format = url.searchParams.get('format') ?? 'json';
  if (!['json', 'text'].includes(format) || url.searchParams.getAll('format').length > 1) throw new PublicError('健康报告格式无效');
  const selection = new URL(url);
  selection.searchParams.delete('format');
  const trends = await healthTrends(env, selection, nowMs);
  return { format: format as 'json' | 'text', report: { ...buildHealthReport(trends), nextCursor: trends.nextCursor,
    limits: { ...trends.limits } } };
}

export function healthReportText(report: ReturnType<typeof buildHealthReport>) {
  const { dailyCoverage, completedPeriodComparison: periods } = report;
  const distribution = report.statistics.perMeasuredNodeSuccessRatePercent;
  const percentage = (value: number | null) => value === null ? 'unknown' : `${value}%`;
  const periodText = (period: NonNullable<typeof periods>['previous']) =>
    `${period.from} through ${period.through}, ${period.sampledDays} days sampled, ${period.successes}/${period.samples} successful, ${percentage(period.successRatePercent)}`;
  const { longestEmptyRun } = dailyCoverage;
  return [
    `SubHub health report ${report.generatedAt}`,
    `Status: ${report.status}`,
    `Window UTC: ${report.window.from} through ${report.window.through}`,
    `Coverage: ${report.coverage.selectedNodes} selected nodes; ${report.coverage.measuredNodes} measured; ${report.coverage.insufficientNodes} insufficient`,
    `TCP evidence age: newest=${report.coverage.measurementAgeHours.newest === null ? 'unknown' : report.coverage.measurementAgeHours.newest + 'h'}; median=${report.coverage.measurementAgeHours.median === null ? 'unknown' : report.coverage.measurementAgeHours.median + 'h'}; p90=${report.coverage.measurementAgeHours.p90 === null ? 'unknown' : report.coverage.measurementAgeHours.p90 + 'h'}; oldest=${report.coverage.measurementAgeHours.oldest === null ? 'unknown' : report.coverage.measurementAgeHours.oldest + 'h'}`,
    `TCP evidence age bands: <1h=${report.coverage.measurementAgeBands.underOneHour}; 1-24h=${report.coverage.measurementAgeBands.oneToTwentyFourHours}; >=24h=${report.coverage.measurementAgeBands.atLeastTwentyFourHours}; unknown=${report.coverage.measurementAgeBands.unknown}`,
    `Samples per measured node: min=${report.coverage.samplesPerMeasuredNode.minimum ?? 'unknown'}; median=${report.coverage.samplesPerMeasuredNode.median ?? 'unknown'}; max=${report.coverage.samplesPerMeasuredNode.maximum ?? 'unknown'}`,
    `Retained TCP only: at most ${report.coverage.maxRetainedSamplesPerNode} samples per node; this is a selected page, not complete inventory coverage`,
    `Samples: ${report.statistics.samples}; successes=${report.statistics.successes}; failures=${report.statistics.failures}`,
    `Success rate: ${report.statistics.successRatePercent === null ? 'unknown' : report.statistics.successRatePercent + '%'}`,
    `Measured nodes (${distribution.nodes}) have an equal-weight success rate of ${percentage(distribution.mean)}, p20=${percentage(distribution.p20)}, median=${percentage(distribution.median)}, p80=${percentage(distribution.p80)}`,
    `Measured nodes below 50%=${distribution.below50Nodes}, below 80%=${distribution.below80Nodes}`,
    `Median successful latency: ${report.statistics.medianLatencyMs === null ? 'unknown' : report.statistics.medianLatencyMs + ' ms'}`,
    `24-hour forecast: ${report.forecast.projectedNodes} projected nodes; mean success rate=${report.forecast.meanProjectedSuccessRatePercent === null ? 'unknown' : report.forecast.meanProjectedSuccessRatePercent + '%'}`,
    `Forecast stale evidence: ${report.forecast.staleEvidenceNodes}`,
    `Forecast states: unknown=${report.forecast.states.unknown}; stable=${report.forecast.states.stable}; improving=${report.forecast.states.improving}; declining=${report.forecast.states.declining}`,
    `Forecast confidence: none=${report.forecast.confidence.none}; low=${report.forecast.confidence.low}; medium=${report.forecast.confidence.medium}; high=${report.forecast.confidence.high}`,
    `Daily coverage: ${dailyCoverage.sampledDays}/${dailyCoverage.windowDays} UTC days sampled (${dailyCoverage.sampledDayPercent === null ? 'unknown' : dailyCoverage.sampledDayPercent + '%'}); ${dailyCoverage.emptyDays} empty; complete=${dailyCoverage.complete}; sample-count-min-median-max=${dailyCoverage.minimumSamplesPerSampledDay === null ? 'unknown' : `${dailyCoverage.minimumSamplesPerSampledDay}-${dailyCoverage.medianSamplesPerSampledDay}-${dailyCoverage.maximumSamplesPerSampledDay}`}`,
    `Trailing empty UTC days: ${dailyCoverage.trailingEmptyDays} (latest sampled day: ${dailyCoverage.latestSampledDay ?? 'none'})`,
    `Longest run of empty UTC days: ${dailyCoverage.longestEmptyRunDays}${longestEmptyRun ? ` (${longestEmptyRun.from} through ${longestEmptyRun.through})` : ''}`,
    `UTC days with only failed TCP checks: ${dailyCoverage.allFailedDays} (latest: ${dailyCoverage.latestAllFailedDay ?? 'none'})`,
    `Daily change: ${report.dailyChange === null ? 'unknown' : `${report.dailyChange.previousDay} to ${report.dailyChange.latestDay}; success-rate delta=${report.dailyChange.successRateDeltaPercentagePoints} percentage points; sample delta=${report.dailyChange.sampleDelta}`}`,
    ...(periods ? [
      `Previous ${periods.daysPerPeriod} completed UTC days — ${periodText(periods.previous)}`,
      `Recent ${periods.daysPerPeriod} completed UTC days — ${periodText(periods.recent)}`,
      `Completed period change in percentage points=${periods.successRateDeltaPercentagePoints ?? 'unknown (missing sample days)'}`,
    ] : ['Completed period comparison unavailable for this window']),
    `Skipped=${report.coverage.skippedSamples}; invalid=${report.coverage.invalidSamples}; oversized histories=${report.coverage.oversizedHistories}`,
    `Invalid sample share: ${report.coverage.invalidSamplePercent === null ? 'unknown' : report.coverage.invalidSamplePercent + '%'}`,
    `Recommendations: ${report.recommendations.join(', ') || 'none'}`,
    ...report.buckets.map(bucket => `${bucket.day}: samples=${bucket.samples}; success-rate=${bucket.successRatePercent === null ? 'unknown' : bucket.successRatePercent + '%'}`),
  ].join('\n') + '\n';
}
