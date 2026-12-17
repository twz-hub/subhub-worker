import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RATE_LIMITS } from '../src/api-rate-limits.ts';
import { captureApiRateLimitReport, type ApiRateLimitReportEntry } from '../src/api-rate-limit-reports.ts';
import { evaluateApiRateLimitAlerts, normalizeApiRateLimitAlertConfig, parseApiRateLimitAlertHistoryQuery,
  queryApiRateLimitAlertHistory, readApiRateLimitAlertConfig, readApiRateLimitAlertState,
  updateApiRateLimitAlertConfig } from '../src/api-rate-limit-alerts.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const category = 'heavy' as const;

function thresholds(patch: Record<string, unknown> = {}) {
  return { utilizationPercent: null, blockedByGlobal: null, blockedByOwner: null,
    blockedByFairness: null, globalPressure: null, ...patch };
}

function rule(patch: Record<string, unknown> = {}) {
  return { id: 'heavy_usage', category, warning: thresholds({ utilizationPercent: 80 }),
    critical: thresholds({ utilizationPercent: 95 }), recovery: thresholds({ utilizationPercent: 60 }),
    reminderSeconds: 60, ...patch };
}

function config(rules: unknown[] = [rule()], enabled = true) { return { enabled, rules }; }

function reports(points: Array<{ at: number; utilization: number; pressure?: 'normal' | 'fairness' | 'exhausted';
  blockedGlobal?: number; blockedOwner?: number; blockedFairness?: number }>) {
  const entries = points.map((point, index) => {
    const entry = captureApiRateLimitReport(null, 0, null, point.at).state.entries[0] as ApiRateLimitReportEntry;
    const blockedByGlobal = point.blockedGlobal ?? 0, blockedByOwner = point.blockedOwner ?? 0;
    const blockedByFairness = point.blockedFairness ?? 0;
    const activeOwners = blockedByGlobal + blockedByOwner + blockedByFairness;
    const classes = entry.classes.map(item => item.category === category ? { ...item,
      utilizationPercent: point.utilization, globalPressure: point.pressure ?? 'normal', activeOwners,
      allowedActiveOwners: 0, blockedByGlobal, blockedByOwner, blockedByFairness } : item);
    return { ...entry, id: index + 1, activeOwners, ownerSlotsRemaining: 128 - activeOwners, classes };
  });
  return { version: 1, sequence: entries.length, entries };
}

test('alert configuration validates bounded thresholds and commits only with current revision', () => {
  const initial = readApiRateLimitAlertConfig(null);
  assert.equal(initial.degraded, false);
  assert.equal(initial.state.config.enabled, false);
  const configured = updateApiRateLimitAlertConfig(initial.state, { action: 'configure', expectedRevision: 0,
    config: config() });
  assert.equal(configured.changed, true);
  assert.equal(configured.state.revision, 1);
  assert.equal(updateApiRateLimitAlertConfig(configured.state, { action: 'configure', expectedRevision: 1,
    config: config() }).changed, false);
  const persisted = evaluateApiRateLimitAlerts(configured.state, reports([{ at: now, utilization: 90 }]), null, now);
  assert.deepEqual(persisted.notifications.map(item => item.kind), ['opened']);
  assert.throws(() => updateApiRateLimitAlertConfig(configured.state, { action: 'configure', expectedRevision: 0,
    config: config() }), /版本冲突/);
  assert.throws(() => normalizeApiRateLimitAlertConfig(config(Array.from({ length: 9 }, (_, index) =>
    rule({ id: `rule_${index}` })))), /配置无效/);
  assert.throws(() => normalizeApiRateLimitAlertConfig(config([rule({ warning: thresholds({ utilizationPercent: 80 }),
    critical: thresholds({ utilizationPercent: 70 }), recovery: thresholds({ utilizationPercent: 50 }) })])), /低于触发阈值/);
  assert.equal(readApiRateLimitAlertConfig({ version: 1, revision: 1, config: { enabled: true, rules: [{}] } }).degraded, true);
});

test('new snapshots open once, escalate only at critical threshold and persist across restarts', () => {
  const captured = reports([{ at: now - 120_000, utilization: 81 }]);
  const opened = evaluateApiRateLimitAlerts(config(), captured, null, now);
  assert.deepEqual(opened.notifications.map(item => [item.kind, item.severity]), [['opened', 'warning']]);
  assert.equal(opened.state.lastReportId, 1);
  const restarted = readApiRateLimitAlertState(JSON.parse(JSON.stringify(opened.state)), now);
  assert.equal(restarted.degraded, false);
  const advancedReports = reports([{ at: now - 120_000, utilization: 81 }, { at: now - 60_000, utilization: 96 },
    { at: now - 1, utilization: 97 }]);
  const escalated = evaluateApiRateLimitAlerts(config([rule({ reminderSeconds: 120 })]), advancedReports, restarted.state, now);
  assert.deepEqual(escalated.notifications.map(item => [item.kind, item.severity]), [['escalated', 'critical']]);
  assert.equal(escalated.state.incidents[0].severity, 'critical');
  const duplicate = evaluateApiRateLimitAlerts(config(), advancedReports, escalated.state, now + 1);
  assert.equal(duplicate.evaluatedReports, 0);
  assert.equal(duplicate.notifications.length, 0);
  assert.equal(duplicate.state.sequence, escalated.state.sequence);
});

test('warning and critical thresholds use recovery hysteresis and emit one resolved history event', () => {
  const sequence = reports([{ at: now - 180_000, utilization: 85 }, { at: now - 120_000, utilization: 70 },
    { at: now - 60_000, utilization: 40 }, { at: now, utilization: 30 }]);
  const opened = evaluateApiRateLimitAlerts(config(), { ...sequence, sequence: 1, entries: [sequence.entries[0]] }, null, now);
  const pending = evaluateApiRateLimitAlerts(config(), { ...sequence, entries: sequence.entries.slice(0, 2) }, opened.state, now);
  assert.equal(pending.notifications.length, 0);
  assert.equal(pending.state.incidents.length, 1);
  const recovered = evaluateApiRateLimitAlerts(config(), { ...sequence, sequence: 3,
    entries: sequence.entries.slice(0, 3) }, pending.state, now);
  assert.deepEqual(recovered.notifications.map(item => item.kind), ['recovered']);
  assert.equal(recovered.state.incidents.length, 0);
  assert.deepEqual(recovered.state.history.map(item => item.kind), ['opened', 'recovered']);
  const reopenedReports = reports([{ at: now - 180_000, utilization: 85 }, { at: now - 120_000, utilization: 70 },
    { at: now - 60_000, utilization: 40 }, { at: now, utilization: 30 }, { at: now + 60_000, utilization: 90 }]);
  const reopened = evaluateApiRateLimitAlerts(config(), reopenedReports, recovered.state, now + 60_000);
  assert.deepEqual(reopened.notifications.map(item => item.kind), ['opened']);
});

test('pressure and blocked-owner thresholds use OR triggers and require all recovery bounds', () => {
  const pressureRule = rule({ warning: thresholds({ globalPressure: 'fairness', blockedByFairness: 2 }),
    critical: thresholds({ globalPressure: 'exhausted', blockedByFairness: 5 }),
    recovery: thresholds({ globalPressure: 'normal', blockedByFairness: 0 }) });
  const snapshots = reports([{ at: now - 60_000, utilization: 20, pressure: 'fairness', blockedFairness: 3 },
    { at: now, utilization: 20, pressure: 'normal', blockedFairness: 1 }]);
  const opened = evaluateApiRateLimitAlerts(config([pressureRule]), { ...snapshots, sequence: 1,
    entries: [snapshots.entries[0]] }, null, now);
  assert.equal(opened.notifications[0].severity, 'warning');
  const stillActive = evaluateApiRateLimitAlerts(config([pressureRule]), snapshots, opened.state, now);
  assert.equal(stillActive.notifications.length, 0);
  assert.equal(stillActive.state.incidents.length, 1);
  const cleared = reports([{ at: now + 1, utilization: 20, pressure: 'normal', blockedFairness: 0 }]);
  const recovered = evaluateApiRateLimitAlerts(config([pressureRule]), { ...snapshots, sequence: 3,
    entries: [...snapshots.entries as ApiRateLimitReportEntry[], ...cleared.entries.map(item => ({ ...item, id: 3 }))] },
  stillActive.state, now + 1);
  assert.equal(recovered.notifications[0].kind, 'recovered');
  assert.ok(recovered.state.incidents.every(item => item.severity !== 'warning'));
});

test('disabled and removed rules close persisted incidents once with explicit history reasons', () => {
  const snapshot = reports([{ at: now - 1, utilization: 90 }]);
  const opened = evaluateApiRateLimitAlerts(config(), snapshot, null, now);
  const disabled = evaluateApiRateLimitAlerts(config([], false), snapshot, opened.state, now + 1);
  assert.deepEqual(disabled.notifications.map(item => [item.kind, item.reason]), [['recovered', 'rules_disabled']]);
  assert.equal(disabled.state.incidents.length, 0);
  const again = evaluateApiRateLimitAlerts(config([], false), snapshot, disabled.state, now + 2);
  assert.equal(again.notifications.length, 0);
});

test('degraded storage and missing report sequences fail closed without false recoveries', () => {
  const snapshot = reports([{ at: now - 1, utilization: 90 }]);
  const opened = evaluateApiRateLimitAlerts(config(), snapshot, null, now);
  const corrupted = { ...opened.state, incidents: [{ ...opened.state.incidents[0], severity: 'critical-ish' }] };
  assert.equal(readApiRateLimitAlertState(corrupted, now).degraded, true);
  const stateDegraded = evaluateApiRateLimitAlerts(config(), snapshot, corrupted, now + 1);
  assert.equal(stateDegraded.skipped, 'state_degraded');
  assert.equal(stateDegraded.notifications.length, 0);
  const lost = { ...snapshot, sequence: 3, entries: [{ ...snapshot.entries[0], id: 3 }] };
  const gap = evaluateApiRateLimitAlerts(config(), lost, opened.state, now + 1);
  assert.equal(gap.skipped, 'report_history_gap');
  assert.equal(gap.notifications.length, 0);
  const rolledBack = evaluateApiRateLimitAlerts(config(), { version: 1, sequence: 0, entries: [] }, opened.state, now + 1);
  assert.equal(rolledBack.skipped, 'report_history_gap');
  assert.equal(rolledBack.incidents.length, 1);
  const damagedReports = { ...snapshot, entries: [{ ...snapshot.entries[0], classes: [] }] };
  assert.equal(evaluateApiRateLimitAlerts(config(), damagedReports, opened.state, now + 1).skipped, 'report_degraded');
});

test('history filters and pagination are strict and retain a bounded restart-safe sequence', () => {
  const snapshot = reports([{ at: now - 120_000, utilization: 85 }, { at: now - 60_000, utilization: 97 },
    { at: now, utilization: 20 }]);
  const evaluated = evaluateApiRateLimitAlerts(config(), snapshot, null, now);
  const query = parseApiRateLimitAlertHistoryQuery(new URLSearchParams('category=heavy&limit=1'));
  const first = queryApiRateLimitAlertHistory(evaluated.state, query, now);
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0].kind, 'recovered');
  assert.ok(first.nextBefore);
  const previous = queryApiRateLimitAlertHistory(evaluated.state, { ...query, beforeId: first.nextBefore }, now);
  assert.equal(previous.entries[0].kind, 'escalated');
  assert.ok(previous.nextBefore);
  const oldest = queryApiRateLimitAlertHistory(evaluated.state, { ...query, beforeId: previous.nextBefore }, now);
  assert.equal(oldest.entries[0].kind, 'opened');
  assert.equal(oldest.nextBefore, null);
  assert.throws(() => parseApiRateLimitAlertHistoryQuery(new URLSearchParams('category=heavy&category=heavy')), /参数无效/);
  assert.throws(() => parseApiRateLimitAlertHistoryQuery(new URLSearchParams('limit=1000')), /参数无效/);
  const restored = readApiRateLimitAlertState(JSON.parse(JSON.stringify(evaluated.state)), now);
  assert.equal(restored.degraded, false);
  assert.equal(restored.state.sequence, 3);
  assert.equal(restored.state.history.at(-1)?.kind, 'recovered');
  assert.ok(API_RATE_LIMITS[category].global > 0);
});
