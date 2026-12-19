import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthTrends } from '../src/health-trends.ts';
import { evaluateHealthAlerts, normalizeHealthAlertRules, normalizeHealthAlertState, previewHealthAlerts } from '../src/health-alerts.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const rule = { id: 'low-rate', metric: 'success-rate-below', threshold: 80, minSamples: 3, suppressSeconds: 300 };
const config = { enabled: true, rules: [rule] };
function report(values = [0, 0, 0, 1, 1, 1]) {
  return buildHealthTrends([{ id: 'PRIVATE_NODE', history: values.map((ok, index) => ({
    t: new Date(now - (values.length - index) * 60_000).toISOString(), ok, ms: 200,
  })) }], 7, now);
}

test('health rules are disabled by default and enforce bounded strict configuration', () => {
  assert.deepEqual(normalizeHealthAlertRules(), { enabled: false, rules: [] });
  for (const input of [null, {}, { enabled: 'true', rules: [] }, { ...config, extra: true },
    { ...config, rules: Array.from({ length: 9 }, () => rule) }, { ...config, rules: [rule, rule] },
    ...[{ threshold: 101 }, { suppressSeconds: 0 }, { minSamples: 2 }, { metric: 'arbitrary' }, { metric: [rule.metric] }, { extra: 1 },
      { metric: 'decline-at-least', minSamples: 3 }, { metric: 'decline-at-least', threshold: 0, minSamples: 6 }]
      .map(patch => ({ ...config, rules: [{ ...rule, ...patch }] })),
    ...[
      { metric: 'success-rate-below', threshold: 80, recoveryThreshold: 80 },
      { metric: 'success-rate-below', threshold: 80, recoveryThreshold: 101 },
      { metric: 'latency-above', threshold: 300, recoveryThreshold: 300 },
      { metric: 'decline-at-least', threshold: 5, minSamples: 6, recoveryThreshold: 5 },
    ].map(patch => ({ enabled: true, rules: [{ ...rule, ...patch }] }))]) {
    assert.throws(() => normalizeHealthAlertRules(input), /health_alert_rules/);
  }
  assert.equal(evaluateHealthAlerts(undefined, report(), undefined, now).report.active.length, 0);
});

test('recovery thresholds keep active incidents pending until the recovery boundary is crossed', () => {
  const settings = { enabled: true, rules: [{ ...rule, recoveryThreshold: 85 }] };
  const opened = evaluateHealthAlerts(settings, report(), undefined, now);
  assert.equal(opened.report.evaluations[0].incidentStatus, 'opened');
  const recovering = report();
  recovering.nodes[0].successRatePercent = 82;
  const pending = evaluateHealthAlerts(settings, recovering, opened.state, now + 1);
  assert.equal(pending.report.evaluations[0].matchedNodes, 0);
  assert.equal(pending.report.evaluations[0].incidentStatus, 'recovery_pending');
  assert.deepEqual(pending.report.notifications, []);
  assert.equal(pending.state.rules[0].active, true);

  recovering.nodes[0].successRatePercent = 85;
  const boundary = evaluateHealthAlerts(settings, recovering, pending.state, now + 2);
  assert.equal(boundary.report.evaluations[0].incidentStatus, 'recovered');
  assert.deepEqual(boundary.report.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);

  const reset = evaluateHealthAlerts({ enabled: true, rules: [{ ...rule, recoveryThreshold: 86 }] },
    recovering, opened.state, now + 1);
  assert.equal(reset.report.evaluations[0].incidentResetByRuleChange, true);
  assert.equal(reset.report.evaluations[0].incidentStatus, 'clear');
});

test('minimum matched share gates incidents and changes reset retained incident state', () => {
  const inputs = [
    { id: 'node-a', history: [0, 0, 1, 1, 1, 1].map((ok, index) => ({ t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 100 })) },
    { id: 'node-b', history: [0, 0, 1, 1, 1, 1].map((ok, index) => ({ t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 100 })) },
    { id: 'node-c', history: [0, 0, 1, 1, 1, 1].map((ok, index) => ({ t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 100 })) },
    { id: 'node-d', history: [1, 1, 1, 1, 1, 1].map((ok, index) => ({ t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 100 })) },
  ];
  const trends = buildHealthTrends(inputs, 7, now);
  const gated = { enabled: true, rules: [{ ...rule, minMatchedPercent: 76 }] };
  const below = evaluateHealthAlerts(gated, trends, undefined, now);
  assert.equal(below.report.evaluations[0].matchedNodes, 3);
  assert.equal(below.report.evaluations[0].incidentStatus, 'clear');
  assert.deepEqual(below.report.notifications, []);
  assert.deepEqual(below.state.rules, []);
  const legacyActive = evaluateHealthAlerts(config, report(), undefined, now);
  const explicitZero = evaluateHealthAlerts({ enabled: true, rules: [{ ...rule, minMatchedPercent: 0 }] },
    report(), legacyActive.state, now + 1);
  assert.equal(explicitZero.report.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(explicitZero.report.evaluations[0].incidentResetByRuleChange, false);

  const reached = evaluateHealthAlerts({ enabled: true, rules: [{ ...rule, minMatchedPercent: 76 }] },
    buildHealthTrends([...inputs, { id: 'node-e', history: [0, 0, 1, 1, 1, 1].map((ok, index) => ({
      t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 100,
    })) }], 7, now), undefined, now);
  assert.equal(reached.report.evaluations[0].matchedNodes, 4);
  assert.deepEqual(reached.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  const reset = evaluateHealthAlerts({ enabled: true, rules: [{ ...rule, minMatchedPercent: 76 }] }, trends, reached.state, now + 1);
  assert.equal(reset.report.evaluations[0].incidentStatus, 'recovered');
  assert.deepEqual(reset.report.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  for (const minMatchedPercent of [-1, 100.1, '50']) {
    assert.throws(() => normalizeHealthAlertRules({ enabled: true, rules: [{ ...rule, minMatchedPercent }] }), /health_alert_rules/);
  }
});

test('preview mirrors regular evaluation across suppression expiry and policy changes without mutating retained state', () => {
  const settings = { enabled: true, rules: [rule, { ...rule, id: 'second', suppressSeconds: 600 }] };
  const trends = report();
  const { state } = evaluateHealthAlerts(settings, trends, undefined, now);
  const original = structuredClone(state);
  for (const delay of [299_999, 300_000, 599_999, 600_000]) {
    const preview = previewHealthAlerts(settings, trends, state, now + delay);
    const actual = evaluateHealthAlerts(settings, trends, state, now + delay).report;
    assert.equal(preview.preview, true);
    assert.deepEqual(preview.notifications, []);
    assert.deepEqual(preview.wouldNotify, actual.notifications);
    assert.deepEqual(preview.wouldNotify, delay >= 300_000 ? ['HEALTH_SUCCESS_RATE_LOW'] : []);
    assert.deepEqual(preview.evaluations, actual.evaluations);
    assert.deepEqual(preview.summary, actual.summary);
    assert.deepEqual(preview.active.map(entry => entry.wouldNotify), [delay >= 300_000, delay >= 600_000]);
    assert.ok(preview.active.every(entry => entry.notify === false));
    assert.equal('state' in preview, false);
  }
  const empty = previewHealthAlerts(settings, buildHealthTrends([], 7, now), state, now);
  assert.ok(empty.evaluations.every(entry => entry.incidentStatus === 'recovery_pending'));
  assert.deepEqual(empty.summary, { rules: 2, matchedRules: 0, matchedRuleNodePairs: 0, unknownRules: 0,
    nodeImpact: { matched: 0, multipleRules: 0, unknownWithoutMatch: 0, clear: 0, unevaluated: 0 },
    recoveryPendingRules: 2, suppressedRules: 0, notifyingRules: 0, notificationCodes: 0 });
  assert.deepEqual(empty.wouldNotify, []);
  const changed = previewHealthAlerts({ enabled: true, rules: [{ ...rule, threshold: 70 }] }, trends, state, now + 1);
  assert.equal(changed.evaluations[0].incidentResetByRuleChange, true);
  assert.deepEqual(changed.wouldNotify, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.deepEqual(state, original);
});

test('suppression persists across restarts, is bounded and resets only on changed rule policy', () => {
  const first = evaluateHealthAlerts(config, report(), undefined, now);
  assert.deepEqual(first.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.deepEqual(first.report.summary, { rules: 1, matchedRules: 1, matchedRuleNodePairs: 1, unknownRules: 0,
    nodeImpact: { matched: 1, multipleRules: 0, unknownWithoutMatch: 0, clear: 0, unevaluated: 0 },
    recoveryPendingRules: 0, suppressedRules: 0, notifyingRules: 1, notificationCodes: 1 });
  assert.equal(first.report.active[0].matchedNodes, 1);
  assert.equal(first.report.active[0].suppressionRemainingMs, null);
  assert.equal(first.report.active[0].suppressionUntil, null);
  assert.equal(first.report.evaluations[0].incidentStatus, 'opened');
  assert.equal(first.report.evaluations[0].incidentLastNotifiedAt, new Date(now).toISOString());
  assert.equal(first.report.evaluations[0].incidentResetByRuleChange, false);
  assert.equal(first.report.evaluations[0].matchedNodes, 1);
  assert.equal(first.report.evaluations[0].matchedPercent, 100);
  assert.equal(first.report.evaluations[0].matchedSelectedPercent, 100);
  assert.equal(first.report.evaluations[0].oldestEligibleEvidenceAgeMs, 60_000);
  assert.equal(first.report.evaluations[0].medianEligibleEvidenceAgeMs, 60_000);
  assert.equal(first.report.evaluations[0].p90EligibleEvidenceAgeMs, 60_000);
  assert.equal(first.report.evaluations[0].freshEligiblePercent, 100);
  assert.deepEqual(first.report.evaluations[0].unknownReasons, {
    insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0,
  });
  const restarted = JSON.parse(JSON.stringify(first.state));
  const second = evaluateHealthAlerts(config, report(), restarted, now + 299_999);
  assert.equal(second.report.active[0].suppressed, true);
  assert.equal(second.report.summary.suppressedRules, 1);
  assert.equal(second.report.summary.notifyingRules, 0);
  assert.equal(second.report.active[0].suppressionRemainingMs, 1);
  assert.equal(second.report.active[0].suppressionUntil, new Date(now + 300_000).toISOString());
  assert.equal(second.report.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(second.report.evaluations[0].incidentLastNotifiedAt, new Date(now).toISOString());
  assert.equal(second.report.evaluations[0].matchedNodes, 1);
  assert.deepEqual(second.report.notifications, []);
  assert.deepEqual(second.state, first.state);
  const boundary = evaluateHealthAlerts(config, report(), second.state, now + 300_000);
  assert.equal(boundary.report.active[0].notify, true);
  assert.equal(boundary.report.active[0].suppressionRemainingMs, null);
  assert.equal(boundary.report.active[0].suppressionUntil, null);
  assert.equal(boundary.report.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(boundary.report.evaluations[0].incidentLastNotifiedAt, new Date(now + 300_000).toISOString());
  const changed = evaluateHealthAlerts({ ...config, rules: [{ ...rule, threshold: 90 }] }, report(), second.state, now + 1000);
  assert.equal(changed.report.active[0].suppressed, false);
  assert.equal(changed.report.evaluations[0].incidentStatus, 'opened');
  assert.equal(changed.report.evaluations[0].incidentResetByRuleChange, true);
  assert.equal(changed.report.evaluations[0].incidentLastNotifiedAt, new Date(now + 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE_NODE|password|server/);
  assert.deepEqual(evaluateHealthAlerts({ enabled: false, rules: [] }, report(), first.state, now).state.rules, []);
});

test('active rule removal, signature changes and global disable emit explicit policy reset causes', () => {
  const opened = evaluateHealthAlerts(config, report(), undefined, now);
  const removed = evaluateHealthAlerts({ enabled: true, rules: [] }, report(), opened.state, now + 1);
  assert.deepEqual(removed.report.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_removed' }]);
  assert.deepEqual(removed.report.notifications, []);

  const changed = evaluateHealthAlerts({ enabled: true, rules: [{ ...rule, threshold: 70 }] }, report(), opened.state, now + 2);
  assert.deepEqual(changed.report.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' }]);
  assert.equal(changed.report.evaluations[0].incidentResetByRuleChange, true);
  assert.deepEqual(changed.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);

  const disabled = evaluateHealthAlerts({ enabled: false, rules: [] }, report(), opened.state, now + 3);
  assert.deepEqual(disabled.report.policyResets, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'alerts_disabled' }]);
  assert.deepEqual(disabled.report.evaluations, []);
  assert.deepEqual(disabled.report.notifications, []);
});

test('suppression end counts only matched evidence and includes the exact 24-hour freshness boundary', () => {
  const trends = report();
  const measured = trends.nodes[0];
  const boundaryAge = 86_400_000 - rule.suppressSeconds * 1000;
  trends.nodes = [boundaryAge, boundaryAge + 1, 86_400_001, 0].map((age, index) => ({
    ...measured, id: `PRIVATE_${index}`, successRatePercent: index === 3 ? 100 : 50,
    coverage: { ...measured.coverage, lastMeasuredAt: new Date(now - age).toISOString() },
  }));
  const opened = evaluateHealthAlerts(config, trends, undefined, now);
  const expected = { afterMs: 300_000, matchedEvidenceValid: 1, matchedEvidenceExpired: 1 };
  assert.equal(opened.report.active[0].matchedNodes, 2);
  assert.deepEqual(opened.report.active[0].suppressionEndProjection, expected);
  const preview = previewHealthAlerts(config, trends, opened.state, now + 299_999);
  assert.deepEqual(preview.active[0].suppressionEndProjection, { ...expected, afterMs: 1 });
  assert.deepEqual(preview.wouldNotify, []);
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE/);
  const repeated = evaluateHealthAlerts(config, trends, opened.state, now + 299_999);
  assert.deepEqual(repeated.report.active[0].suppressionEndProjection, preview.active[0].suppressionEndProjection);
  assert.deepEqual(repeated.state, opened.state);
  const boundary = evaluateHealthAlerts(config, trends, repeated.state, now + 300_000);
  assert.equal(boundary.report.active[0].matchedNodes, expected.matchedEvidenceValid);
  assert.deepEqual(boundary.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.deepEqual(boundary.report.active[0].suppressionEndProjection, { ...expected, matchedEvidenceValid: 0 });
  const expired = evaluateHealthAlerts(config, trends, boundary.state, now + 600_000);
  assert.equal(expired.report.evaluations[0].incidentStatus, 'recovery_pending');
  assert.deepEqual(expired.report.notifications, []);
});

test('evidence expiry predicts the first lost measurement and one-hour losses per rule', () => {
  const trends = report();
  const measured = trends.nodes[0];
  const settings = { enabled: true, rules: [rule, { ...rule, id: 'no-match', threshold: 40 }] };
  trends.nodes = [86_400_000, 82_800_001, 82_800_000, 86_400_001].map((age, index) => ({
    ...measured, id: `PRIVATE_${index}`, successRatePercent: index === 1 ? 100 : 50,
    coverage: { ...measured.coverage, lastMeasuredAt: new Date(now - age).toISOString() },
  }));
  const opened = evaluateHealthAlerts(settings, trends, undefined, now);
  const [low, clear] = opened.report.evaluations;
  assert.deepEqual(low.evidenceExpiry, { withinHour: 2, matchedWithinHour: 1, firstInMs: 1 });
  assert.deepEqual(clear.evidenceExpiry, { withinHour: 2, matchedWithinHour: 0, firstInMs: 1 });
  const preview = previewHealthAlerts(settings, trends, opened.state, now + 1);
  assert.equal(preview.evaluations[0].eligibleNodes, low.eligibleNodes - 1);
  assert.deepEqual(preview.evaluations[0].evidenceExpiry, { withinHour: 2, matchedWithinHour: 1, firstInMs: 3_599_999 });
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE/);
  const later = evaluateHealthAlerts(settings, trends, opened.state, now + 3_600_000);
  assert.equal(later.report.evaluations[0].eligibleNodes, low.eligibleNodes - low.evidenceExpiry.withinHour);
  assert.equal(later.report.evaluations[0].matchedNodes, low.matchedNodes - low.evidenceExpiry.matchedWithinHour);
  const expired = evaluateHealthAlerts(settings, trends, later.state, now + 3_600_001);
  assert.equal(expired.report.evaluations[0].incidentStatus, 'recovery_pending');
  assert.deepEqual(expired.report.notifications, []);
});

test('rule changes discard only the affected incident even when notification codes are shared', () => {
  const shared = { enabled: true, rules: [rule, { ...rule, id: 'also-low' }] };
  const opened = evaluateHealthAlerts(shared, report(), undefined, now);
  assert.deepEqual(opened.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  const updated = { ...shared, rules: [{ ...rule, threshold: 10 }, shared.rules[1]] };
  const pending = evaluateHealthAlerts(updated, report([1]), opened.state, now + 1000);
  assert.deepEqual(pending.report.active, []);
  assert.deepEqual(pending.report.notifications, []);
  assert.deepEqual(pending.report.evaluations.map(row => row.incidentStatus), ['unknown', 'recovery_pending']);
  assert.deepEqual(pending.report.evaluations.map(row => row.incidentResetByRuleChange), [true, false]);
  assert.deepEqual(pending.report.evaluations.map(row => row.incidentLastNotifiedAt), [null, new Date(now).toISOString()]);
  assert.deepEqual(pending.state.rules, [opened.state.rules[1]]);
  const next = evaluateHealthAlerts(updated, report(), pending.state, now + 2000);
  assert.deepEqual(next.report.evaluations.map(row => row.incidentStatus), ['clear', 'ongoing']);
  assert.deepEqual(next.report.evaluations.map(row => row.incidentResetByRuleChange), [false, false]);
  assert.deepEqual(next.report.notifications, []);
});

test('active alerts summarize evidence ages over matched nodes only', () => {
  const trends = report();
  const measured = trends.nodes[0];
  trends.nodes = [3_600_000, 7_200_000, 36_000_000, 86_200_000, 60_000].map((age, index) => ({
    ...measured, id: `PRIVATE_${index}`, successRatePercent: index === 4 ? 100 : 50,
    coverage: { ...measured.coverage, lastMeasuredAt: new Date(now - age).toISOString() },
  }));
  const result = evaluateHealthAlerts(config, trends, undefined, now);
  assert.equal(result.report.active[0].matchedNodes, 4);
  assert.deepEqual(result.report.active[0].matchedEvidenceAgeMs,
    { oldest: 86_200_000, median: 21_600_000, p90: 86_200_000 });
  assert.deepEqual(result.report.active[0].suppressionEndProjection,
    { afterMs: 300_000, matchedEvidenceValid: 3, matchedEvidenceExpired: 1 });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('suppression remains effective when its absolute deadline exceeds the supported date range', () => {
  const latest = 8_640_000_000_000_000;
  const trends = report();
  trends.nodes[0].coverage.lastMeasuredAt = new Date(latest - 1).toISOString();
  const opened = evaluateHealthAlerts(config, trends, undefined, latest - 1);
  const suppressed = evaluateHealthAlerts(config, trends, opened.state, latest);
  assert.equal(suppressed.report.active[0].suppressed, true);
  assert.equal(suppressed.report.active[0].suppressionRemainingMs, 299_999);
  assert.equal(suppressed.report.active[0].suppressionUntil, null);
  assert.deepEqual(suppressed.report.active[0].suppressionEndProjection,
    { afterMs: 299_999, matchedEvidenceValid: 1, matchedEvidenceExpired: 0 });
  assert.deepEqual(suppressed.report.active[0].matchedEvidenceAgeMs, { oldest: 1, median: 1, p90: 1 });
  assert.equal(suppressed.report.evaluations[0].incidentStatus, 'ongoing');
  assert.equal(suppressed.report.evaluations[0].incidentLastNotifiedAt, new Date(latest - 1).toISOString());
  assert.deepEqual(suppressed.report.notifications, []);
  assert.deepEqual(suppressed.state, opened.state);
});

test('recovery closes an incident and a later recurrence alerts immediately', () => {
  const opened = evaluateHealthAlerts(config, report(), undefined, now);
  const recovered = evaluateHealthAlerts(config, report([1, 1, 1, 1, 1, 1]), opened.state, now + 10_000);
  assert.deepEqual(recovered.report.notifications, ['HEALTH_SUCCESS_RATE_RECOVERED']);
  assert.equal(recovered.state.rules[0].active, false);
  assert.deepEqual(recovered.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 1, unknownNodes: 0, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 0, unestimatedNodes: 0, byMinimum: [] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: 86_330_001 },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: 20 },
    matchedThresholdExcess: null,
    incidentStatus: 'recovered', incidentLastNotifiedAt: new Date(now).toISOString(), incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: 100, matchedPercent: 0, matchedSelectedPercent: 0, oldestEligibleEvidenceAgeMs: 70_000, medianEligibleEvidenceAgeMs: 70_000,
    p90EligibleEvidenceAgeMs: 70_000, freshEligibleNodes: 1, freshEligiblePercent: 100, complete: true }]);
  const cleared = evaluateHealthAlerts(config, report([1, 1, 1]), recovered.state, now + 10_001);
  assert.equal(cleared.report.evaluations[0].incidentStatus, 'clear');
  assert.equal(cleared.report.evaluations[0].incidentLastNotifiedAt, null);
  assert.deepEqual(cleared.report.notifications, []);
  const unknown = evaluateHealthAlerts(config, report([1]), cleared.state, now + 10_002);
  assert.equal(unknown.report.evaluations[0].incidentStatus, 'unknown');
  assert.equal(unknown.report.evaluations[0].incidentLastNotifiedAt, null);
  const recurred = evaluateHealthAlerts(config, report(), unknown.state, now + 11_000);
  assert.deepEqual(recurred.report.notifications, ['HEALTH_SUCCESS_RATE_LOW']);
  assert.equal(recurred.report.active[0].suppressed, false);
  assert.equal(recurred.report.evaluations[0].incidentStatus, 'opened');
  assert.equal(recurred.report.evaluations[0].incidentLastNotifiedAt, new Date(now + 11_000).toISOString());
});

test('incomplete or empty evidence does not falsely close an active alert', () => {
  const opened = evaluateHealthAlerts(config, report(), undefined, now);
  const insufficient = evaluateHealthAlerts(config, report([1, 1]), opened.state, now + 10_000);
  assert.deepEqual(insufficient.report.notifications, []);
  assert.equal(insufficient.state.rules[0].active, true);
  assert.equal(insufficient.state.rules[0].lastNotifiedAt, opened.state.rules[0].lastNotifiedAt);
  assert.deepEqual(insufficient.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 0, unknownNodes: 1, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 1, unestimatedNodes: 0, byMinimum: [{ measurements: 1, nodes: 1 }] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: null },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: null },
    matchedThresholdExcess: null,
    incidentStatus: 'recovery_pending', incidentLastNotifiedAt: new Date(now).toISOString(), incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 1, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: 0, matchedPercent: null, matchedSelectedPercent: 0, oldestEligibleEvidenceAgeMs: null, medianEligibleEvidenceAgeMs: null,
    p90EligibleEvidenceAgeMs: null, freshEligibleNodes: 0, freshEligiblePercent: null, complete: false }]);

  const empty = evaluateHealthAlerts(config, buildHealthTrends([], 7, now), opened.state, now + 20_000);
  assert.deepEqual(empty.report.notifications, []);
  assert.equal(empty.state.rules[0].active, true);
  assert.deepEqual(empty.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 0, unknownNodes: 0, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 0, unestimatedNodes: 0, byMinimum: [] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: null },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: null },
    matchedThresholdExcess: null,
    incidentStatus: 'recovery_pending', incidentLastNotifiedAt: new Date(now).toISOString(), incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: null, matchedPercent: null, matchedSelectedPercent: null, oldestEligibleEvidenceAgeMs: null, medianEligibleEvidenceAgeMs: null,
    p90EligibleEvidenceAgeMs: null, freshEligibleNodes: 0, freshEligiblePercent: null, complete: false }]);
});

test('evaluation summarizes median age over eligible selected nodes only', () => {
  const trends = buildHealthTrends(['fresh', 'middle', 'old'].map((id, nodeIndex) => ({
    id,
    history: [0, 0, 0].map((ok, index) => ({
      t: new Date(now - (3 - index) * 60_000 - (2 - nodeIndex) * 20_000).toISOString(), ok, ms: 100,
    })),
  })), 7, now);
  const result = evaluateHealthAlerts(config, trends, undefined, now);
  assert.equal(result.report.evaluations[0].eligibleNodes, 3);
  assert.equal(result.report.evaluations[0].oldestEligibleEvidenceAgeMs, 100_000);
  assert.equal(result.report.evaluations[0].medianEligibleEvidenceAgeMs, 80_000);
  assert.equal(result.report.evaluations[0].p90EligibleEvidenceAgeMs, 100_000);
  assert.equal(result.report.evaluations[0].freshEligibleNodes, 3);
  assert.equal(result.report.evaluations[0].freshEligiblePercent, 100);
});

test('evaluation reports the fresh share of eligible evidence without changing eligibility', () => {
  const trends = buildHealthTrends([3_599_999, 3_600_000].map((age, index) => ({
    id: `node-${index}`,
    history: [0, 0, 0].map((ok, sampleIndex) => ({
      t: new Date(now - age - (2 - sampleIndex) * 60_000).toISOString(), ok, ms: 100,
    })),
  })), 7, now);
  const result = evaluateHealthAlerts(config, trends, undefined, now);
  assert.equal(result.report.evaluations[0].eligibleNodes, 2);
  assert.equal(result.report.evaluations[0].freshEligibleNodes, 1);
  assert.equal(result.report.evaluations[0].freshEligiblePercent, 50);
});

test('threshold approach summarizes eligible nonmatches without exposing nodes or changing alert decisions', () => {
  const trends = report();
  const measured = trends.nodes[0];
  trends.nodes = [
    [80, 100, -10], [88, 90, -9], [89, 89, -8], [79, 101, -11],
  ].map(([successRatePercent, medianLatencyMs, deltaPercentagePoints], index) => ({
    ...measured, id: `PRIVATE_${index}`, successRatePercent, medianLatencyMs,
    trend: { ...measured.trend, deltaPercentagePoints },
  }));
  trends.nodes.push({ ...trends.nodes[1], samples: 1 });
  const settings = { enabled: true, rules: [rule,
    { ...rule, id: 'latency', metric: 'latency-above', threshold: 100 },
    { ...rule, id: 'decline', metric: 'decline-at-least', threshold: 10, minSamples: 6 },
  ] };
  const result = evaluateHealthAlerts(settings, trends, undefined, now);
  assert.deepEqual(result.report.evaluations.map(entry => entry.thresholdApproach), [
    { margin: 8, approachingNodes: 2, closestGap: 0 },
    { margin: 10, approachingNodes: 2, closestGap: 0 },
    { margin: 1, approachingNodes: 1, closestGap: 1 },
  ]);
  assert.deepEqual(result.report.evaluations.map(entry => entry.matchedNodes), [1, 1, 2]);
  assert.deepEqual(result.report.evaluations.map(entry => entry.matchedThresholdExcess), [
    { max: 1, median: 1, p90: 1 }, { max: 1, median: 1, p90: 1 }, { max: 1, median: 0.5, p90: 1 },
  ]);
  assert.deepEqual(result.report.notifications, ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_LATENCY_HIGH', 'HEALTH_SUCCESS_RATE_DECLINING']);
  assert.deepEqual(result.report.summary, { rules: 3, matchedRules: 3, matchedRuleNodePairs: 4, unknownRules: 0,
    nodeImpact: { matched: 2, multipleRules: 1, unknownWithoutMatch: 1, clear: 2, unevaluated: 0 },
    recoveryPendingRules: 0, suppressedRules: 0, notifyingRules: 3, notificationCodes: 3 });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('node impact counts a match even with incomplete evidence for another rule and distinguishes disabled checks', () => {
  const trends = report();
  const measured = trends.nodes[0];
  trends.nodes = [measured, { ...measured, id: 'PRIVATE_UNKNOWN', successRatePercent: 100 }];
  const rules = [rule, { ...rule, id: 'latency', metric: 'latency-above', minSamples: 4 }];
  const settings = { enabled: true, rules };
  const opened = evaluateHealthAlerts(settings, trends, undefined, now);
  const expected = { matched: 1, multipleRules: 0, unknownWithoutMatch: 1, clear: 0, unevaluated: 0 };
  assert.deepEqual(opened.report.summary.nodeImpact, expected);
  const preview = previewHealthAlerts({ ...settings, rules: [...rules].reverse() }, trends, opened.state, now + 1);
  assert.equal(preview.summary.suppressedRules, 1);
  assert.deepEqual(preview.summary.nodeImpact, expected);
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE/);
  for (const disabled of [{ enabled: false, rules }, { enabled: true, rules: [] }]) {
    assert.deepEqual(evaluateHealthAlerts(disabled, trends, undefined, now).report.summary.nodeImpact,
      { matched: 0, multipleRules: 0, unknownWithoutMatch: 0, clear: 0, unevaluated: 2 });
  }
});

test('overlapping rules count the same 100 selected nodes once even when notification codes coincide', () => {
  const trends = report();
  trends.nodes = Array.from({ length: 101 }, (_, index) => ({ ...trends.nodes[0], id: `PRIVATE_${index}` }));
  const rules = Array.from({ length: 8 }, (_, index) => ({ ...rule, id: `rule-${index}` }));
  const { summary, nodeCount } = evaluateHealthAlerts({ enabled: true, rules }, trends, undefined, now).report;
  assert.equal(nodeCount, 100);
  assert.equal(summary.matchedRuleNodePairs, 800);
  assert.equal(summary.notificationCodes, 1);
  assert.deepEqual(summary.nodeImpact, { matched: 100, multipleRules: 100, unknownWithoutMatch: 0, clear: 0, unevaluated: 0 });
});

test('decimal gaps at the margin count as near without rounding the matching threshold', () => {
  const trends = report();
  trends.nodes[0].trend.deltaPercentagePoints = -1.2;
  const decline = { ...rule, metric: 'decline-at-least', minSamples: 6, threshold: 2.2 };
  const near = evaluateHealthAlerts({ enabled: true, rules: [decline] }, trends, undefined, now);
  assert.deepEqual(near.report.evaluations[0].thresholdApproach, { margin: 1, approachingNodes: 1, closestGap: 1 });
  const precise = { ...decline, threshold: 1.2000001 };
  const result = evaluateHealthAlerts({ enabled: true, rules: [precise] }, trends, undefined, now);
  assert.equal(result.report.evaluations[0].matchedNodes, 0);
  assert.deepEqual(result.report.notifications, []);
});

test('threshold approach counts only the selected 100 nodes and does not itself trigger an alert', () => {
  const trends = report([1, 1, 1, 1, 0]);
  const measured = trends.nodes[0];
  trends.nodes = Array.from({ length: 101 }, (_, index) => ({ ...measured, id: `PRIVATE_${index}` }));
  const result = evaluateHealthAlerts(config, trends, undefined, now);
  assert.deepEqual(result.report.evaluations[0].thresholdApproach, { margin: 8, approachingNodes: 100, closestGap: 0 });
  assert.deepEqual(result.report.notifications, []);
  assert.deepEqual(result.state.rules, []);
});

test('unknown-reason counts partition the selected page without changing alert matches', () => {
  const latency = { ...rule, id: 'latency', metric: 'latency-above' };
  const noSuccesses = evaluateHealthAlerts({ enabled: true, rules: [latency] }, report([0, 0, 0]), undefined, now);
  assert.deepEqual(noSuccesses.report.evaluations[0].unknownReasons, {
    insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 1, metric_unavailable: 0,
  });
  assert.equal(noSuccesses.report.evaluations[0].unknownNodes, 1);
  assert.deepEqual(noSuccesses.report.notifications, []);

  const trends = report([1, 0, 1, 0, 1, 0]);
  trends.nodes[0].trend.deltaPercentagePoints = null;
  const decline = { ...rule, id: 'decline', metric: 'decline-at-least', threshold: 10, minSamples: 6 };
  const unavailable = evaluateHealthAlerts({ enabled: true, rules: [decline] }, trends, undefined, now);
  assert.deepEqual(unavailable.report.evaluations[0].unknownReasons, {
    insufficient_samples: 0, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 1,
  });
  assert.equal(unavailable.report.evaluations[0].unknownNodes,
    Object.values(unavailable.report.evaluations[0].unknownReasons).reduce((sum, count) => sum + count, 0));
  assert.deepEqual(unavailable.report.notifications, []);
});

test('retest plan estimates minimum missing observations by rule and leaves unknowable metrics unestimated', () => {
  const trends = report([0, 0]);
  const latencyRule = { ...rule, id: 'latency', metric: 'latency-above' as const, minSamples: 4 };
  const declinedRule = { ...rule, id: 'decline', metric: 'decline-at-least' as const, minSamples: 6 };
  const result = evaluateHealthAlerts({ enabled: true, rules: [rule, latencyRule, declinedRule] }, trends, undefined, now);
  assert.deepEqual(result.report.evaluations.map(entry => entry.retestPlan), [
    { minimumMeasurements: 1, unestimatedNodes: 0, byMinimum: [{ measurements: 1, nodes: 1 }] },
    { minimumMeasurements: 4, unestimatedNodes: 0, byMinimum: [{ measurements: 4, nodes: 1 }] },
    { minimumMeasurements: 4, unestimatedNodes: 0, byMinimum: [{ measurements: 4, nodes: 1 }] },
  ]);

  const missingSuccesses = evaluateHealthAlerts({ enabled: true, rules: [latencyRule] }, report([0, 0, 0, 0]), undefined, now);
  assert.deepEqual(missingSuccesses.report.evaluations[0].retestPlan,
    { minimumMeasurements: 4, unestimatedNodes: 0, byMinimum: [{ measurements: 4, nodes: 1 }] });
  const unavailable = report([1, 0, 1, 0, 1, 0]);
  unavailable.nodes[0].trend.deltaPercentagePoints = null;
  const noEstimate = evaluateHealthAlerts({ enabled: true, rules: [declinedRule] }, unavailable, undefined, now);
  assert.deepEqual(noEstimate.report.evaluations[0].retestPlan,
    { minimumMeasurements: 0, unestimatedNodes: 1, byMinimum: [] });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('retest plan groups stale and incomplete nodes by simultaneous latency and sample deficits', () => {
  const trends = report([1, 0, 0]);
  const latency = { ...rule, metric: 'latency-above' };
  const measured = report([1, 1, 1]).nodes[0];
  const stale = { ...measured.coverage, lastMeasuredAt: new Date(now - 86_400_001).toISOString() };
  trends.nodes.push({ ...measured, coverage: stale }, { ...measured, successes: 1, coverage: stale },
    report([0]).nodes[0], { ...measured, medianLatencyMs: null }, { ...measured, successes: -1 },
    { ...measured, coverage: { ...stale, historyOversized: true } });
  const settings = { enabled: true, rules: [latency] };
  const result = evaluateHealthAlerts(settings, trends, undefined, now);
  const evaluation = result.report.evaluations[0];
  assert.equal(evaluation.unknownNodes, 7);
  assert.deepEqual(evaluation.retestPlan, { minimumMeasurements: 8, unestimatedNodes: 3, byMinimum: [
    { measurements: 1, nodes: 1 }, { measurements: 2, nodes: 2 }, { measurements: 3, nodes: 1 },
  ] });
  assert.deepEqual(previewHealthAlerts(settings, trends, undefined, now).evaluations[0].retestPlan, evaluation.retestPlan);
  assert.deepEqual(result.state.rules, []);
  assert.deepEqual(result.report.notifications, []);
});

test('a mixed page assigns the first unknown reason per node and preserves eligible matches', () => {
  const trends = report();
  const measured = trends.nodes[0];
  const staleCoverage = { ...measured.coverage, lastMeasuredAt: new Date(now - 86_400_001).toISOString() };
  trends.nodes.push(
    { ...measured, samples: 1, coverage: staleCoverage },
    { ...measured, successes: 0, coverage: staleCoverage },
    { ...measured, successes: 0, medianLatencyMs: null },
    { ...measured, medianLatencyMs: null },
  );
  const latency = { ...rule, metric: 'latency-above' };
  const result = evaluateHealthAlerts({ enabled: true, rules: [latency] }, trends, undefined, now);
  const evaluation = result.report.evaluations[0];
  assert.deepEqual(evaluation.unknownReasons, {
    insufficient_samples: 1, unusable_evidence_time: 1, insufficient_successes: 1, metric_unavailable: 1,
  });
  assert.equal(evaluation.unknownNodes, 4);
  assert.equal(evaluation.matchedNodes, 1);
  assert.equal(evaluation.incidentStatus, 'opened');
  assert.deepEqual(result.report.notifications, ['HEALTH_LATENCY_HIGH']);
});

test('recovery requires sufficient evidence for every node in the selected page', () => {
  const opened = evaluateHealthAlerts(config, report(), undefined, now);
  const mixed = buildHealthTrends([
    { id: 'healthy', history: [1, 1, 1, 1, 1, 1].map((ok, index) => ({
      t: new Date(now - (6 - index) * 60_000).toISOString(), ok, ms: 200,
    })) },
    { id: 'not-enough', history: [{ t: new Date(now).toISOString(), ok: 1, ms: 200 }] },
  ], 7, now);
  const result = evaluateHealthAlerts(config, mixed, opened.state, now + 10_000);
  assert.deepEqual(result.report.notifications, []);
  assert.equal(result.state.rules[0].active, true);
  assert.deepEqual(result.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 1, unknownNodes: 1, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 2, unestimatedNodes: 0, byMinimum: [{ measurements: 2, nodes: 1 }] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: 86_330_001 },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: 20 },
    matchedThresholdExcess: null,
    incidentStatus: 'recovery_pending', incidentLastNotifiedAt: new Date(now).toISOString(), incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 1, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: 50, matchedPercent: 0, matchedSelectedPercent: 0, oldestEligibleEvidenceAgeMs: 70_000, medianEligibleEvidenceAgeMs: 70_000,
    p90EligibleEvidenceAgeMs: 70_000, freshEligibleNodes: 1, freshEligiblePercent: 100, complete: false }]);
});

test('stale or future measurements neither trigger nor falsely recover an alert', () => {
  const opened = evaluateHealthAlerts(config, report(), undefined, now);
  const stale = buildHealthTrends([{ id: 'stale', history: [0, 0, 0, 0, 0, 0].map((ok, index) => ({
    t: new Date(now - 25 * 60 * 60_000 + index * 60_000).toISOString(), ok, ms: 200,
  })) }], 7, now + 25 * 60 * 60_000);
  const staleResult = evaluateHealthAlerts(config, stale, opened.state, now + 25 * 60 * 60_000);
  assert.deepEqual(staleResult.report.notifications, []);
  assert.equal(staleResult.report.active.length, 0);
  assert.equal(staleResult.state.rules[0].active, true);
  assert.deepEqual(staleResult.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 0, unknownNodes: 1, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 1, unestimatedNodes: 0, byMinimum: [{ measurements: 1, nodes: 1 }] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: null },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: null },
    matchedThresholdExcess: null,
    incidentStatus: 'recovery_pending', incidentLastNotifiedAt: new Date(now).toISOString(), incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 0, unusable_evidence_time: 1, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: 0, matchedPercent: null, matchedSelectedPercent: 0, oldestEligibleEvidenceAgeMs: null, medianEligibleEvidenceAgeMs: null,
    p90EligibleEvidenceAgeMs: null, freshEligibleNodes: 0, freshEligiblePercent: null, complete: false }]);

  const future = buildHealthTrends([{ id: 'future', history: Array.from({ length: 6 }, (_, index) => ({
    t: new Date(now + 20 * 60_000 + index * 60_000).toISOString(), ok: 0, ms: 200,
  })) }], 7, now + 10 * 60_000);
  const futureResult = evaluateHealthAlerts(config, future, undefined, now + 10 * 60_000);
  assert.deepEqual(futureResult.report.notifications, []);
  assert.deepEqual(futureResult.report.evaluations, [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', eligibleNodes: 0, unknownNodes: 1, matchedNodes: 0,
    retestPlan: { minimumMeasurements: 3, unestimatedNodes: 0, byMinimum: [{ measurements: 3, nodes: 1 }] },
    evidenceExpiry: { withinHour: 0, matchedWithinHour: 0, firstInMs: null },
    thresholdApproach: { margin: 8, approachingNodes: 0, closestGap: null },
    matchedThresholdExcess: null,
    incidentStatus: 'unknown', incidentLastNotifiedAt: null, incidentResetByRuleChange: false,
    unknownReasons: { insufficient_samples: 1, unusable_evidence_time: 0, insufficient_successes: 0, metric_unavailable: 0 },
    eligiblePercent: 0, matchedPercent: null, matchedSelectedPercent: 0, oldestEligibleEvidenceAgeMs: null, medianEligibleEvidenceAgeMs: null,
    p90EligibleEvidenceAgeMs: null, freshEligibleNodes: 0, freshEligiblePercent: null, complete: false }]);

  const futureTimestamp = report([0, 0, 0]);
  futureTimestamp.nodes[0].coverage.lastMeasuredAt = new Date(now + 1).toISOString();
  const timestampResult = evaluateHealthAlerts(config, futureTimestamp, undefined, now);
  assert.deepEqual(timestampResult.report.evaluations[0].retestPlan, { minimumMeasurements: 0, unestimatedNodes: 1, byMinimum: [] });
  assert.deepEqual(timestampResult.report.evaluations[0].unknownReasons, {
    insufficient_samples: 0, unusable_evidence_time: 1, insufficient_successes: 0, metric_unavailable: 0,
  });
});

test('engine requires measured sample coverage and successful latency observations', () => {
  const latency = { ...rule, id: 'latency', metric: 'latency-above', threshold: 150 };
  const declining = { ...rule, id: 'decline', metric: 'decline-at-least', threshold: 10, minSamples: 6 };
  assert.equal(evaluateHealthAlerts(config, report([0, 0]), undefined, now).report.active.length, 0);
  assert.equal(evaluateHealthAlerts({ enabled: true, rules: [latency] }, report([0, 0, 0]), undefined, now).report.active.length, 0);
  assert.equal(evaluateHealthAlerts({ enabled: true, rules: [latency] }, report(), undefined, now).report.active[0].code, 'HEALTH_LATENCY_HIGH');
  assert.equal(evaluateHealthAlerts({ enabled: true, rules: [declining] }, report([1, 1, 1, 0, 0, 0]), undefined, now).report.active[0].code, 'HEALTH_SUCCESS_RATE_DECLINING');
  const skipped = buildHealthTrends([{ id: 'skip', history: Array.from({ length: 10 }, () => ({
    t: new Date(now).toISOString(), ok: 0, ms: 1000, reason: 'udp_unsupported',
  })) }], 7, now);
  assert.equal(evaluateHealthAlerts(config, skipped, undefined, now).report.active.length, 0);
});

test('state normalization discards raw messages, duplicate rules and future suppression timestamps', () => {
  const state = evaluateHealthAlerts(config, report(), undefined, now).state;
  const normalized = normalizeHealthAlertState({ version: 1, rules: [
    { ...state.rules[0], private: 'PRIVATE_SECRET' }, state.rules[0],
    { id: 'future', signature: state.rules[0].signature, lastNotifiedAt: now + 1 },
    { id: 'bad', signature: 'PRIVATE_SECRET', lastNotifiedAt: now },
    { id: 'array', signature: JSON.stringify([[rule.metric], 80, 3, 300]), lastNotifiedAt: now },
  ] }, now);
  assert.deepEqual(normalized, state);
  assert.doesNotMatch(JSON.stringify(normalized), /PRIVATE_SECRET|private/);
  const legacy = normalizeHealthAlertState({ version: 1, rules: state.rules.map(entry => ({
    id: entry.id, signature: entry.signature, lastNotifiedAt: entry.lastNotifiedAt,
  })) }, now);
  assert.equal(legacy.version, 2);
  assert.equal(legacy.rules[0].active, true);
  const invalid = normalizeHealthAlertState({ version: 2, rules: [{ ...state.rules[0], active: 'yes',
    signature: JSON.stringify(['success-rate-below', 101, 3, 300]) }] }, now);
  assert.deepEqual(invalid.rules, []);
});
