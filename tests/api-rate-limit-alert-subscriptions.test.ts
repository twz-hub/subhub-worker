import assert from 'node:assert/strict';
import test from 'node:test';
import { captureApiRateLimitReport, type ApiRateLimitReportEntry } from '../src/api-rate-limit-reports.ts';
import { DAY_MS } from '../src/free-policy.ts';
import { evaluateApiRateLimitAlerts, parseApiRateLimitAlertEscalationReportQuery,
  type ApiRateLimitAlertConfig, type ApiRateLimitAlertState } from '../src/api-rate-limit-alerts.ts';
import { apiRateLimitSilenceAuditReport, exportApiRateLimitSilenceAuditReport, parseApiRateLimitSilenceAuditQuery,
  parseApiRateLimitSilenceAuditReportQuery, queryApiRateLimitSilenceAudit, readApiRateLimitSilenceAudit,
  recordApiRateLimitSilenceChanges } from '../src/api-rate-limit-alert-silence-audit.ts';
import { apiRateLimitAlertReportSubscriptionsView, deliverApiRateLimitAlertReports,
  exportApiRateLimitAlertReportDeliveryAudit, nextApiRateLimitAlertReportSubscriptionAt,
  parseApiRateLimitAlertReportDeliveryAuditQuery, parseApiRateLimitAlertReportSubscriptionQuery,
  queryApiRateLimitAlertReportDeliveryAudit,
  readApiRateLimitAlertReportSubscriptions, updateApiRateLimitAlertReportSubscriptions } from '../src/api-rate-limit-alert-report-subscriptions.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function thresholds(utilizationPercent: number | null) {
  return { utilizationPercent, blockedByGlobal: null, blockedByOwner: null, blockedByFairness: null, globalPressure: null };
}

function alertConfig(silenceUntil: number | null): ApiRateLimitAlertConfig {
  return { enabled: true, rules: [{ id: 'heavy_usage', category: 'heavy', warning: thresholds(80), critical: thresholds(95),
    recovery: thresholds(60), reminderSeconds: 60, silenceUntil }] };
}

function captured(points: Array<{ at: number; utilization: number }>) {
  const entries = points.map((point, index) => {
    const entry = captureApiRateLimitReport(null, 0, null, point.at).state.entries[0] as ApiRateLimitReportEntry;
    return { ...entry, id: index + 1, classes: entry.classes.map(item => item.category === 'heavy'
      ? { ...item, utilizationPercent: point.utilization } : item) };
  });
  return { version: 1, sequence: entries.length, entries };
}

test('silence period changes form a bounded, filterable audit across restart', () => {
  const firstConfig = { version: 1, revision: 1, config: alertConfig(now + 60_000) };
  const first = recordApiRateLimitSilenceChanges(null, null, firstConfig, now);
  assert.equal(first.recorded, 1);
  assert.equal(first.state.entries[0].previousUntil, null);
  const extendedConfig = { version: 1, revision: 2, config: alertConfig(now + 120_000) };
  const extended = recordApiRateLimitSilenceChanges(first.state, firstConfig, extendedConfig, now + 1);
  const clearedConfig = { version: 1, revision: 3, config: alertConfig(null) };
  const cleared = recordApiRateLimitSilenceChanges(extended.state, extendedConfig, clearedConfig, now + 2);
  assert.equal(cleared.state.sequence, 3);
  const restored = readApiRateLimitSilenceAudit(JSON.parse(JSON.stringify(cleared.state)), now + 3);
  assert.equal(restored.degraded, false);
  const query = parseApiRateLimitSilenceAuditQuery(new URLSearchParams('ruleId=heavy_usage&category=heavy&limit=2'));
  const page = queryApiRateLimitSilenceAudit(restored.state, query, now + 3);
  assert.deepEqual(page.entries.map(entry => [entry.previousUntil, entry.silenceUntil]), [
    [now + 120_000, null], [now + 60_000, now + 120_000],
  ]);
  assert.equal(page.nextBefore, 2);
  assert.equal(queryApiRateLimitSilenceAudit(restored.state, { ...query, beforeId: page.nextBefore }, now + 3).entries[0].id, 1);
  assert.equal(readApiRateLimitSilenceAudit({ ...restored.state, entries: [{ ...restored.state.entries[0], ruleId: 'bad id' }] }, now + 3).degraded, true);
  assert.throws(() => parseApiRateLimitSilenceAuditQuery(new URLSearchParams('limit=51')), /参数无效/);
});

test('silence audit records rule removal, skips unchanged periods, and caps retained history', () => {
  const oldConfig = { version: 1, revision: 1, config: alertConfig(now + 60_000) };
  const unchanged = recordApiRateLimitSilenceChanges(null, oldConfig, oldConfig, now);
  assert.equal(unchanged.recorded, 0);
  const removedConfig = { version: 1, revision: 2, config: { enabled: true, rules: [] } };
  const removed = recordApiRateLimitSilenceChanges(unchanged.state, oldConfig, removedConfig, now + 1);
  assert.equal(removed.state.entries[0].silenceUntil, null);
  let state = removed.state;
  let previous = removedConfig;
  for (let index = 0; index < 130; index++) {
    const next = { version: 1, revision: index + 3, config: alertConfig(now + 120_000 + index) };
    state = recordApiRateLimitSilenceChanges(state, previous, next, now + index + 2).state;
    previous = next;
  }
  assert.equal(state.sequence, 131);
  assert.equal(state.entries.length, 128);
  assert.equal(state.entries[0].id, 4);
});

test('silence reports aggregate daily and weekly transitions and export lossless summary data', async () => {
  const first = { version: 1, revision: 1, config: alertConfig(now + 60_000) };
  const extended = { version: 1, revision: 2, config: alertConfig(now + 120_000) };
  const cleared = { version: 1, revision: 3, config: alertConfig(null) };
  const state = recordApiRateLimitSilenceChanges(recordApiRateLimitSilenceChanges(
    recordApiRateLimitSilenceChanges(null, null, first, now).state, first, extended, now + 1).state,
  extended, cleared, now + 2).state;
  const query = parseApiRateLimitSilenceAuditReportQuery(new URLSearchParams('ruleId=heavy_usage&granularity=day'));
  const report = apiRateLimitSilenceAuditReport(state, query, now + 3);
  assert.deepEqual([report.totals.changes, report.totals.started, report.totals.extended, report.totals.ended], [3, 1, 1, 1]);
  assert.equal(report.totals.requestedSilenceMs, 179_999);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].changes, 3);
  const csvQuery = parseApiRateLimitSilenceAuditReportQuery(new URLSearchParams('format=csv&granularity=week'));
  const weekly = apiRateLimitSilenceAuditReport(state, csvQuery, now + 3);
  assert.equal(weekly.groups[0].period, '2026-12-14');
  const csv = await exportApiRateLimitSilenceAuditReport(weekly, 'csv');
  assert.match(csv.text, /api_rate_limit_alert_silence_report/);
  assert.match(csv.text, /totals/);
  assert.match(csv.text, /period/);
  assert.equal(csv.bytes, new TextEncoder().encode(csv.text).byteLength);
  const ndjson = await exportApiRateLimitSilenceAuditReport(report, 'ndjson');
  assert.equal(JSON.parse(ndjson.text.trim().split('\n')[0]).recordType, 'manifest');
  assert.equal((await exportApiRateLimitSilenceAuditReport(report, 'json')).sha256.length, 64);
  assert.throws(() => parseApiRateLimitSilenceAuditReportQuery(new URLSearchParams('format=csv&format=json')), /参数无效/);
  assert.throws(() => parseApiRateLimitSilenceAuditReportQuery(new URLSearchParams('format=xml')), /参数无效/);
});

test('report subscriptions persist, deliver daily reports, and use optimistic versions', () => {
  const created = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'daily-heavy', name: 'Daily heavy', cadence: 'daily', ruleId: 'heavy_usage', category: 'heavy' }, now);
  assert.equal(created.state.revision, 1);
  const subscription = created.state.subscriptions[0];
  assert.equal(subscription.nextAt, Date.parse('2026-12-18T00:00:00.000Z'));
  assert.throws(() => updateApiRateLimitAlertReportSubscriptions(created.state, { action: 'unsubscribe',
    expectedStateRevision: 0, expectedRevision: 1, id: 'daily-heavy' }, now), /状态版本冲突/);
  const oldAlerts = evaluateApiRateLimitAlerts(alertConfig(null), captured([
    { at: Date.parse('2026-12-17T13:00:00.000Z'), utilization: 90 },
    { at: Date.parse('2026-12-17T14:00:00.000Z'), utilization: 97 },
  ]), null, Date.parse('2026-12-18T00:01:00.000Z')) as { state: ApiRateLimitAlertState };
  const delivered = deliverApiRateLimitAlertReports(created.state, oldAlerts.state, Date.parse('2026-12-18T00:01:00.000Z'));
  const view = apiRateLimitAlertReportSubscriptionsView(delivered, Date.parse('2026-12-18T00:01:00.000Z'));
  assert.equal(view.subscriptions[0].reports.length, 1);
  assert.deepEqual(view.subscriptions[0].reports[0].report.totals, {
    events: 2, opened: 1, escalated: 1, reminders: 0, recovered: 0, delivered: 2, silenced: 0,
  });
  assert.equal(delivered.auditSequence, 1);
  assert.equal(delivered.deliveryAudit[0].subscriptionId, 'daily-heavy');
  assert.equal(delivered.deliveryAudit[0].reportsGenerated, 1);
  assert.deepEqual(delivered.deliveryAudit[0].totals, view.subscriptions[0].reports[0].report.totals);
  const auditQuery = parseApiRateLimitAlertReportDeliveryAuditQuery(new URLSearchParams('subscriptionId=daily-heavy&limit=1'));
  const deliveryAudit = queryApiRateLimitAlertReportDeliveryAudit(delivered, auditQuery, Date.parse('2026-12-18T00:01:00.000Z'));
  assert.deepEqual(deliveryAudit.entries.map(entry => entry.id), [1]);
  const attachment = exportApiRateLimitAlertReportDeliveryAudit(deliveryAudit, 'csv');
  assert.match(attachment.text, /api_rate_limit_alert_report_delivery_audit/);
  assert.match(attachment.text, /daily-heavy/);
  assert.throws(() => parseApiRateLimitAlertReportDeliveryAuditQuery(new URLSearchParams('format=xml')), /参数无效/);
  assert.throws(() => parseApiRateLimitAlertReportDeliveryAuditQuery(new URLSearchParams('limit=10&limit=11')), /参数无效/);
  assert.equal(nextApiRateLimitAlertReportSubscriptionAt(delivered), Date.parse('2026-12-19T00:00:00.000Z'));
  const restarted = readApiRateLimitAlertReportSubscriptions(JSON.parse(JSON.stringify(delivered)), Date.parse('2026-12-18T00:02:00.000Z'));
  assert.equal(restarted.degraded, false);
  const noDuplicate = deliverApiRateLimitAlertReports(restarted.state, oldAlerts.state, Date.parse('2026-12-18T00:02:00.000Z'));
  assert.equal(noDuplicate.subscriptions[0].reports.length, 1);
  assert.equal(noDuplicate.auditSequence, 1);
  assert.equal(readApiRateLimitAlertReportSubscriptions({ ...delivered, deliveryAudit: [{ ...delivered.deliveryAudit[0], id: 2 }] },
    Date.parse('2026-12-18T00:02:00.000Z')).degraded, true);
  assert.equal(readApiRateLimitAlertReportSubscriptions({ ...delivered, deliveryAudit: [{ ...delivered.deliveryAudit[0],
    coverage: { ...delivered.deliveryAudit[0].coverage, retainedFromId: 3, retainedThroughId: 2 } }] },
  Date.parse('2026-12-18T00:02:00.000Z')).degraded, true);
  const changed = updateApiRateLimitAlertReportSubscriptions(restarted.state, { action: 'update',
    expectedStateRevision: 1, expectedRevision: 1, id: 'daily-heavy', name: 'Daily all', cadence: 'daily',
    ruleId: null, category: null }, Date.parse('2026-12-18T01:00:00.000Z'));
  assert.equal(changed.state.subscriptions[0].revision, 2);
  assert.equal(changed.state.subscriptions[0].reports.length, 0);
  assert.equal(changed.state.subscriptions[0].nextAt, Date.parse('2026-12-19T00:00:00.000Z'));
});

test('report subscription groups upgrade legacy state and update atomically with item revisions', () => {
  const first = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'daily-heavy', name: 'Daily heavy', cadence: 'daily', ruleId: 'heavy_usage', category: 'heavy' }, now).state;
  const second = updateApiRateLimitAlertReportSubscriptions(first, { action: 'subscribe', expectedStateRevision: 1,
    id: 'weekly-heavy', name: 'Weekly heavy', cadence: 'weekly', ruleId: 'heavy_usage', category: 'heavy' }, now).state;
  const third = updateApiRateLimitAlertReportSubscriptions(second, { action: 'subscribe', expectedStateRevision: 2,
    id: 'other-group', groupId: 'ops', name: 'Other group', cadence: 'daily', ruleId: null, category: null }, now).state;
  assert.equal(third.version, 3);
  assert.deepEqual(third.subscriptions.map(item => [item.id, item.groupId]), [
    ['daily-heavy', 'default'], ['other-group', 'ops'], ['weekly-heavy', 'default'],
  ]);
  const opsView = apiRateLimitAlertReportSubscriptionsView(third, now,
    parseApiRateLimitAlertReportSubscriptionQuery(new URLSearchParams('groupId=ops')));
  assert.deepEqual(opsView.subscriptions.map(item => item.id), ['other-group']);
  assert.throws(() => parseApiRateLimitAlertReportSubscriptionQuery(new URLSearchParams('groupId=ops&unknown=1')), /参数无效/);

  const legacyV1Subscription = { ...third.subscriptions[0] } as Record<string, unknown>;
  delete legacyV1Subscription.groupId;
  const legacyV1 = readApiRateLimitAlertReportSubscriptions({ version: 1, revision: 1,
    subscriptions: [legacyV1Subscription] }, now);
  assert.equal(legacyV1.degraded, false);
  assert.equal(legacyV1.state.version, 3);
  assert.equal(legacyV1.state.subscriptions[0].groupId, 'default');

  const due = deliverApiRateLimitAlertReports(third, null, Date.parse('2026-12-18T00:01:00.000Z'));
  const legacyV2 = structuredClone(due) as unknown as Record<string, any>;
  legacyV2.version = 2;
  for (const subscription of legacyV2.subscriptions) {
    delete subscription.groupId;
    for (const report of subscription.reports) delete report.groupId;
  }
  for (const entry of legacyV2.deliveryAudit) delete entry.groupId;
  const upgradedV2 = readApiRateLimitAlertReportSubscriptions(legacyV2, Date.parse('2026-12-18T00:02:00.000Z'));
  assert.equal(upgradedV2.degraded, false);
  assert.ok(upgradedV2.state.subscriptions.every(item => item.groupId === 'default'));
  assert.ok(upgradedV2.state.deliveryAudit.every(item => item.groupId === 'default'));

  const command = { action: 'update-many', expectedStateRevision: 3, updates: [
    { id: 'daily-heavy', expectedRevision: 1, groupId: 'ops' },
    { id: 'weekly-heavy', expectedRevision: 1, groupId: 'ops' },
  ] };
  assert.throws(() => updateApiRateLimitAlertReportSubscriptions(third, { ...command, updates: [
    command.updates[0], { ...command.updates[1], expectedRevision: 2 },
  ] }, now), /版本冲突/);
  assert.throws(() => updateApiRateLimitAlertReportSubscriptions(third, { ...command, updates: [
    command.updates[0], command.updates[0],
  ] }, now), /重复/);
  assert.throws(() => updateApiRateLimitAlertReportSubscriptions(third, { ...command, updates: [
    command.updates[0], { id: 'missing', expectedRevision: 1, groupId: 'ops' },
  ] }, now), /不存在/);
  assert.equal(third.subscriptions[0].groupId, 'default');
  assert.equal(third.revision, 3);

  const changed = updateApiRateLimitAlertReportSubscriptions(third, command, now + 1000);
  assert.equal(changed.changed, true);
  assert.equal(changed.state.revision, 4);
  assert.deepEqual(changed.state.subscriptions.filter(item => ['daily-heavy', 'weekly-heavy'].includes(item.id))
    .map(item => [item.id, item.groupId, item.revision]), [
    ['daily-heavy', 'ops', 2], ['weekly-heavy', 'ops', 2],
  ]);
  assert.equal(readApiRateLimitAlertReportSubscriptions(changed.state, now + 1001).degraded, false);
});

test('delivery audit keeps historical group ownership and filters paged exports by group', () => {
  const first = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'daily-heavy', groupId: 'platform', name: 'Daily platform', cadence: 'daily',
    ruleId: 'heavy_usage', category: 'heavy' }, now).state;
  const second = updateApiRateLimitAlertReportSubscriptions(first, { action: 'subscribe', expectedStateRevision: 1,
    id: 'daily-all', groupId: 'security', name: 'Daily security', cadence: 'daily',
    ruleId: null, category: null }, now).state;
  const third = updateApiRateLimitAlertReportSubscriptions(second, { action: 'subscribe', expectedStateRevision: 2,
    id: 'daily-platform-two', groupId: 'platform', name: 'Daily platform two', cadence: 'daily',
    ruleId: 'heavy_usage', category: 'heavy' }, now).state;
  const delivered = deliverApiRateLimitAlertReports(third, null, Date.parse('2026-12-18T00:01:00.000Z'));
  assert.deepEqual(delivered.deliveryAudit.map(entry => [entry.subscriptionId, entry.groupId]), [
    ['daily-all', 'security'], ['daily-heavy', 'platform'], ['daily-platform-two', 'platform'],
  ]);
  const groupedQuery = parseApiRateLimitAlertReportDeliveryAuditQuery(new URLSearchParams('groupId=platform&limit=1'));
  const page = queryApiRateLimitAlertReportDeliveryAudit(delivered, groupedQuery, Date.parse('2026-12-18T00:02:00.000Z'));
  assert.equal(page.total, 2);
  assert.equal(page.filter.groupId, 'platform');
  assert.deepEqual(page.entries.map(entry => entry.subscriptionId), ['daily-platform-two']);
  assert.equal(page.nextBefore, 3);
  const nextPage = queryApiRateLimitAlertReportDeliveryAudit(delivered, { ...groupedQuery, beforeId: page.nextBefore },
    Date.parse('2026-12-18T00:02:00.000Z'));
  assert.deepEqual(nextPage.entries.map(entry => entry.subscriptionId), ['daily-heavy']);
  const attachment = exportApiRateLimitAlertReportDeliveryAudit(page, 'csv');
  assert.match(attachment.text, /filter_group_id/);
  assert.match(attachment.text, /group_id/);
  assert.match(attachment.text, /platform/);
  const ndjson = exportApiRateLimitAlertReportDeliveryAudit(page, 'ndjson');
  assert.equal(JSON.parse(ndjson.text.trim().split('\n')[1]).groupId, 'platform');
  assert.throws(() => parseApiRateLimitAlertReportDeliveryAuditQuery(new URLSearchParams('groupId=BadGroup')), /参数无效/);

  const regrouped = updateApiRateLimitAlertReportSubscriptions(delivered, { action: 'update', expectedStateRevision: 3,
    expectedRevision: 1, id: 'daily-heavy', groupId: 'reliability', name: 'Daily platform', cadence: 'daily',
    ruleId: 'heavy_usage', category: 'heavy' }, Date.parse('2026-12-18T01:00:00.000Z'));
  assert.equal(regrouped.state.subscriptions.find(item => item.id === 'daily-heavy')?.groupId, 'reliability');
  assert.equal(regrouped.state.subscriptions.find(item => item.id === 'daily-heavy')?.reports[0]?.groupId, 'platform');
  assert.equal(regrouped.state.deliveryAudit.find(entry => entry.subscriptionId === 'daily-heavy')?.groupId, 'platform');
  assert.equal(readApiRateLimitAlertReportSubscriptions(regrouped.state, Date.parse('2026-12-18T01:01:00.000Z')).degraded, false);
});

test('report subscriptions bound missed periods and stored report size', () => {
  const created = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'weekly-all', name: 'Weekly all', cadence: 'weekly', ruleId: null, category: null }, now);
  const subscription = created.state.subscriptions[0];
  assert.equal(subscription.nextAt, Date.parse('2026-12-21T00:00:00.000Z'));
  const late = Date.parse('2027-04-05T00:05:00.000Z');
  const delivered = deliverApiRateLimitAlertReports(created.state, null, late);
  assert.equal(delivered.subscriptions[0].reports.length, 12);
  assert.equal(delivered.subscriptions[0].skippedPeriods, 4);
  assert.equal(readApiRateLimitAlertReportSubscriptions(delivered, late).degraded, false);
  assert.equal(deliverApiRateLimitAlertReports(delivered, null, late).subscriptions[0].reports.length, 12);
  const dailyCreated = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'daily-catchup', name: 'Daily catchup', cadence: 'daily', ruleId: null, category: null }, now);
  const sameDayLate = deliverApiRateLimitAlertReports(dailyCreated.state, null, Date.parse('2026-12-18T12:00:00.000Z'));
  assert.equal(sameDayLate.subscriptions[0].reports.length, 1);
  assert.equal(sameDayLate.subscriptions[0].skippedPeriods, 0);
  const detailed = parseApiRateLimitAlertEscalationReportQuery(new URLSearchParams('category=heavy'));
  assert.equal(detailed.category, 'heavy');
});

test('report subscriptions reject out-of-range schedules and non-Monday weekly deliveries', () => {
  const weekly = updateApiRateLimitAlertReportSubscriptions(null, { action: 'subscribe', expectedStateRevision: 0,
    id: 'weekly-check', name: 'Weekly check', cadence: 'weekly', ruleId: null, category: null }, now).state;
  const invalidSchedule = structuredClone(weekly);
  invalidSchedule.subscriptions[0].nextAt = 8_640_000_000_000_001;
  assert.equal(readApiRateLimitAlertReportSubscriptions(invalidSchedule, now).degraded, true);

  const late = Date.parse('2026-12-22T00:01:00.000Z');
  const delivered = deliverApiRateLimitAlertReports(weekly, null, late);
  const invalidDelivery = structuredClone(delivered);
  const report = invalidDelivery.subscriptions[0].reports[0];
  report.scheduledAt += DAY_MS;
  report.fromAt += DAY_MS;
  report.throughAt += DAY_MS;
  assert.equal(readApiRateLimitAlertReportSubscriptions(invalidDelivery, late).degraded, true);
});
