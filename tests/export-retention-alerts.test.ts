import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceExportRetentionEvaluationAlerts, EXPORT_RETENTION_ALERT_CODES,
  EXPORT_RETENTION_ALERT_LIMITS, readExportRetentionAlertState, recordExportRetentionEvaluationFailure } from '../src/export-retention-alerts';

const profile = (overrides: Record<string, unknown> = {}) => ({ profileId: 'retention-1', profileName: 'Recent', profileRevision: 1,
  policy: { maxEntries: 10 }, historySequence: 10, partial: false, currentCount: 10, removeCount: 0,
  retainedCount: 10, throughId: 0, byFormat: [], trend: null, ...overrides });
const report = (...profiles: unknown[]) => ({ day: '2026-12-18', asOf: Date.parse('2026-12-18T12:00:00.000Z'), profiles }) as any;

test('empty history and removal spikes produce bounded alerts and recovery events', () => {
  const initial = advanceExportRetentionEvaluationAlerts(undefined, report(profile({ historySequence: 0 } as any)));
  assert.equal(initial.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.anomaly);
  assert.equal(initial.events[0]?.details.issue, 'empty_history');
  const recovered = advanceExportRetentionEvaluationAlerts(initial.state, report(profile({ historySequence: 1 } as any)));
  assert.equal(recovered.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.recovered);
  assert.equal(recovered.events[0]?.details.resolvedCode, EXPORT_RETENTION_ALERT_CODES.anomaly);
  assert.deepEqual(recovered.state.incidents, []);

  const spike = advanceExportRetentionEvaluationAlerts(undefined, report(profile({ currentCount: 12, removeCount: 7,
    retainedCount: 5, trend: { previousDay: '2026-12-17', previousProfileRevision: 1, removeCountDelta: 5,
      retainedCountDelta: -5 } })));
  assert.equal(spike.events[0]?.details.issue, 'remove_spike');
  assert.equal(spike.events[0]?.details.trendDelta, 5);
  const stillActive = advanceExportRetentionEvaluationAlerts(spike.state, report(profile({ currentCount: 12, removeCount: 7,
    retainedCount: 5, trend: { previousDay: '2026-12-17', previousProfileRevision: 1, removeCountDelta: 5,
      retainedCountDelta: -5 } })));
  assert.equal(stillActive.events.length, 1);
  assert.equal(stillActive.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.anomaly);
  assert.equal(stillActive.state.incidents.length, 1);

  const combined = advanceExportRetentionEvaluationAlerts(undefined, report(profile({ historySequence: 0, currentCount: 12,
    removeCount: 7, retainedCount: 5, trend: { previousDay: '2026-12-17', previousProfileRevision: 1,
      removeCountDelta: 5, retainedCountDelta: -5 } })));
  assert.equal(combined.state.incidents.length, 2);
  assert.equal(readExportRetentionAlertState(combined.state).degraded, false);
});

test('only three consecutive failures raise a fixed failure alert and success recovers it', () => {
  let state: unknown;
  for (let attempt = 1; attempt < EXPORT_RETENTION_ALERT_LIMITS.failureThreshold; attempt++) {
    const transition = recordExportRetentionEvaluationFailure(state);
    state = transition.state;
    assert.deepEqual(transition.events, []);
  }
  const threshold = recordExportRetentionEvaluationFailure(state);
  assert.equal(threshold.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  assert.equal(threshold.events[0]?.details.consecutiveFailures, 3);
  state = threshold.state;
  const repeatedFailure = recordExportRetentionEvaluationFailure(state);
  assert.equal(repeatedFailure.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  assert.equal(repeatedFailure.state.consecutiveFailures, 4);
  const recovered = advanceExportRetentionEvaluationAlerts(repeatedFailure.state, report(profile()));
  assert.equal(recovered.events[0]?.code, EXPORT_RETENTION_ALERT_CODES.recovered);
  assert.equal(recovered.events[0]?.details.resolvedCode, EXPORT_RETENTION_ALERT_CODES.evaluationFailed);
  assert.equal(recovered.state.consecutiveFailures, 0);
});

test('alert state is versioned, bounded, canonical and rejects corruption without normalization', () => {
  const failure = recordExportRetentionEvaluationFailure(undefined);
  assert.equal(readExportRetentionAlertState(failure.state).degraded, false);
  const corruptions = [null, { ...failure.state, version: 2 }, { ...failure.state, injected: true },
    { ...failure.state, consecutiveFailures: 3 }, { ...failure.state, incidents: new Array(EXPORT_RETENTION_ALERT_LIMITS.incidents + 1).fill(null) },
    { ...failure.state, incidents: [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-1', issue: 'empty_history',
      currentCount: 0, removeCount: 1, retainedCount: 0, trendDelta: null }] }];
  for (const corrupt of corruptions) assert.equal(readExportRetentionAlertState(corrupt).degraded, true);
  assert.throws(() => advanceExportRetentionEvaluationAlerts(corruptions[2], report(profile())), /状态损坏/);
  assert.deepEqual((corruptions[2] as any).injected, true);
});

test('alert events carry only fixed retention diagnostics', () => {
  const transitions = advanceExportRetentionEvaluationAlerts(undefined, report(profile({ historySequence: 0 })));
  assert.deepEqual(transitions.events[0].details, { profileId: 'retention-1', issue: 'empty_history', currentCount: 10,
    removeCount: 0, retainedCount: 10 });
  assert.doesNotMatch(JSON.stringify(transitions.events), /password|subscription|nodeId|secret|content/i);
});
