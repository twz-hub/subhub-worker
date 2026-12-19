import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthAlertInboxIntegrityReport, exportHealthAlertInboxIntegrityReport,
  parseHealthAlertInboxIntegrityQuery } from '../src/health-alert-inbox-integrity';
import { exportHealthAlertInbox, exportHealthAlertInboxAudit, HEALTH_ALERT_INBOX_LIMITS, parseHealthAlertInboxAuditExportQuery,
  parseHealthAlertInboxAuditQuery, parseHealthAlertInboxExportQuery, parseHealthAlertInboxQuery, queryHealthAlertInbox,
  queryHealthAlertInboxAudit, readHealthAlertInbox, recordHealthAlertInboxEvaluation, updateHealthAlertInbox } from '../src/health-alert-inbox';

const now = Date.parse('2026-12-18T12:00:00.000Z');
const ruleIdForCode = (code: string) => code === 'HEALTH_SUCCESS_RATE_LOW' ? 'low-rate' :
  code === 'HEALTH_SUCCESS_RATE_DECLINING' ? 'declining-rate' : 'latency';
const active = (code = 'HEALTH_SUCCESS_RATE_LOW', matchedNodes = 2) => ({ code, matchedNodes,
  ruleId: 'private-rule-id', nodeIds: ['PRIVATE_NODE'], evidence: { host: 'private.invalid' } });
const report = (entries: unknown[] = [active()], notifications: string[] = ['HEALTH_SUCCESS_RATE_LOW'],
  evaluations?: Array<{ ruleId?: string; code: string; incidentStatus: string }>,
  policyResets: Array<{ ruleId: string; code: string; reason: string }> = []) => ({
  enabled: true, active: entries, notifications, policyResets,
  evaluations: evaluations?.map(entry => ({ ...entry, ruleId: entry.ruleId ?? ruleIdForCode(entry.code) })) ?? [
    ...entries.map((entry: any) => ({ ruleId: ruleIdForCode(entry.code), code: entry.code, incidentStatus: 'ongoing' })),
    ...notifications.flatMap(code => code === 'HEALTH_SUCCESS_RATE_RECOVERED'
      ? ['HEALTH_SUCCESS_RATE_LOW', 'HEALTH_SUCCESS_RATE_DECLINING']
      : code === 'HEALTH_LATENCY_RECOVERED' ? ['HEALTH_LATENCY_HIGH'] : [])
      .filter(code => !entries.some((entry: any) => entry.code === code))
      .map(code => ({ ruleId: ruleIdForCode(code), code, incidentStatus: 'recovered' })),
  ],
  privateDiagnostic: 'PRIVATE_DIAGNOSTIC',
});

test('real evaluations create fixed-code inbox incidents and merge repeats without storing private evidence', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now);
  assert.equal(opened.changed, true);
  assert.equal(opened.state.revision, 1);
  assert.equal(opened.state.entries[0].status, 'open');
  assert.equal(opened.state.entries[0].occurrences, 1);
  assert.equal(opened.state.entries[0].matchedNodes, 2);
  assert.deepEqual(opened.state.entries[0].audit, [{ action: 'opened', at: now, actor: 'system' }]);
  const repeated = recordHealthAlertInboxEvaluation(opened.state, report([active('HEALTH_SUCCESS_RATE_LOW', 9)], []), now + 1);
  assert.equal(repeated.state.revision, opened.state.revision + 1);
  assert.equal(repeated.state.entries[0].revision, opened.state.entries[0].revision + 1);
  assert.equal(repeated.state.entries[0].occurrences, 2);
  assert.equal(repeated.state.entries[0].matchedNodes, 9);
  assert.equal(repeated.state.entries[0].lastSeenAt, now + 1);
  assert.throws(() => updateHealthAlertInbox(repeated.state, { action: 'acknowledge', id: 1,
    expectedStateRevision: opened.state.revision, expectedRevision: opened.state.entries[0].revision }, now + 2), /版本冲突/);
  assert.doesNotMatch(JSON.stringify(repeated.state), /PRIVATE|private-rule|private\.invalid|nodeIds|evidence/);
});

test('success and latency recovery codes close only their inactive incident families', () => {
  const low = recordHealthAlertInboxEvaluation(undefined, report([active(), active('HEALTH_SUCCESS_RATE_DECLINING', 1)]), now).state;
  const oneStillActive = recordHealthAlertInboxEvaluation(low,
    report([active('HEALTH_SUCCESS_RATE_DECLINING', 1)], ['HEALTH_SUCCESS_RATE_RECOVERED']), now + 10);
  assert.deepEqual(oneStillActive.state.entries.map(entry => [entry.code, entry.status]), [
    ['HEALTH_SUCCESS_RATE_LOW', 'recovered'], ['HEALTH_SUCCESS_RATE_DECLINING', 'open'],
  ]);
  assert.equal(oneStillActive.state.entries[0].audit.at(-1)?.action, 'recovered');
  const allRecovered = recordHealthAlertInboxEvaluation(oneStillActive.state,
    report([], ['HEALTH_SUCCESS_RATE_RECOVERED']), now + 20);
  assert.equal(allRecovered.state.entries[1].status, 'recovered');
  const latency = recordHealthAlertInboxEvaluation(allRecovered.state, report([active('HEALTH_LATENCY_HIGH')]), now + 30);
  const recovered = recordHealthAlertInboxEvaluation(latency.state, report([], ['HEALTH_LATENCY_RECOVERED']), now + 40);
  assert.deepEqual(recovered.state.entries.map(entry => entry.status), ['recovered', 'recovered', 'recovered']);
  const reopened = recordHealthAlertInboxEvaluation(recovered.state, report([active()]), now + 50);
  assert.equal(reopened.state.entries[0].status, 'open');
  assert.equal(reopened.state.entries[0].audit.at(-1)?.action, 'reopened');
});

test('a recovery code closes only its recovered rule when a sibling rule awaits evidence', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined,
    report([active(), active('HEALTH_SUCCESS_RATE_DECLINING', 1)]), now).state;
  const evaluated = recordHealthAlertInboxEvaluation(opened,
    report([], ['HEALTH_SUCCESS_RATE_RECOVERED'], [
      { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'recovered' },
      { ruleId: 'declining-rate', code: 'HEALTH_SUCCESS_RATE_DECLINING', incidentStatus: 'recovery_pending' },
    ]), now + 1);
  assert.deepEqual(evaluated.state.entries.map(entry => [entry.code, entry.status]), [
    ['HEALTH_SUCCESS_RATE_LOW', 'recovered'], ['HEALTH_SUCCESS_RATE_DECLINING', 'open'],
  ]);
});

test('removed, changed and globally disabled policies close incidents without false recovery', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  for (const reason of ['rule_removed', 'rule_changed', 'alerts_disabled']) {
    const closed = recordHealthAlertInboxEvaluation(opened, report([], [], [], [
      { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason },
    ]), now + 1);
    assert.equal(closed.state.entries[0].status, 'policy_changed', reason);
    assert.equal(closed.state.entries[0].policyChangedAt, now + 1);
    assert.deepEqual(closed.state.entries[0].policyChanges, [{ ruleId: 'low-rate', reason }]);
    assert.equal(closed.state.entries[0].audit.at(-1)?.action, 'policy_changed');
    assert.deepEqual(closed.state.entries[0].audit.at(-1), { action: 'policy_changed', at: now + 1, actor: 'system' });
    assert.equal(closed.state.entries[0].recoveredAt, null);
  }
  const disabledEvaluation = recordHealthAlertInboxEvaluation(opened, report([], [], [], [
    { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'alerts_disabled' },
  ]), now + 2);
  const reenabled = recordHealthAlertInboxEvaluation(disabledEvaluation.state, report([active()], [], [
    { code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'opened' },
  ]), now + 3);
  assert.equal(reenabled.state.sequence, 2);
  assert.deepEqual(reenabled.state.entries.map(entry => [entry.id, entry.status]), [[1, 'policy_changed'], [2, 'open']]);
});

test('a same-code sibling still in progress keeps its shared inbox incident open', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const ongoingSibling = recordHealthAlertInboxEvaluation(opened, report([], [], [
    { ruleId: 'sibling-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'recovery_pending' },
  ], [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_removed' }]), now + 1);
  assert.equal(ongoingSibling.state.entries[0].status, 'open');
  assert.equal(ongoingSibling.state.entries[0].policyChangedAt, null);
  const noSupport = recordHealthAlertInboxEvaluation(ongoingSibling.state, report([], ['HEALTH_SUCCESS_RATE_RECOVERED'], [
    { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'recovered' },
  ]), now + 2);
  assert.equal(noSupport.state.entries[0].status, 'recovered');
  const reset = recordHealthAlertInboxEvaluation(opened, report([], [], [
    { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'recovered' },
  ], [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' }]), now + 1);
  assert.equal(reset.state.entries[0].status, 'policy_changed');
  const changedWhileActive = recordHealthAlertInboxEvaluation(opened, report([active()], [], [
    { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', incidentStatus: 'opened' },
  ], [{ ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' }]), now + 1);
  assert.deepEqual(changedWhileActive.state.entries.map(entry => [entry.id, entry.status]), [
    [1, 'policy_changed'], [2, 'open'],
  ]);
});

test('policy reset closes persist every bounded rule cause and malformed cause ledgers fail closed', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const reset = recordHealthAlertInboxEvaluation(opened, report([], [], [], [
    { ruleId: 'first-rule', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_removed' },
    { ruleId: 'second-rule', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' },
  ]), now + 1);
  assert.deepEqual(reset.state.entries[0].policyChanges, [
    { ruleId: 'first-rule', reason: 'rule_removed' }, { ruleId: 'second-rule', reason: 'rule_changed' },
  ]);
  const malformed = { ...reset.state, entries: [{ ...reset.state.entries[0], policyChanges: [
    { ruleId: 'first-rule', reason: 'rule_removed' }, { ruleId: 'first-rule', reason: 'rule_changed' },
  ] }] };
  assert.equal(readHealthAlertInbox(malformed, now + 1).degraded, true);
  const mismatchedAudit = { ...reset.state, entries: [{ ...reset.state.entries[0], audit: [
    ...reset.state.entries[0].audit.slice(0, -1), { action: 'resolved', at: now + 1, actor: 'system' },
  ] }] };
  assert.equal(readHealthAlertInbox(mismatchedAudit, now + 1).degraded, true);
});

test('v1 inbox state migrates without losing entries and persists v2 on next evaluation', () => {
  const current = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const legacyEntry = { ...current.entries[0] } as Record<string, unknown>;
  delete legacyEntry.policyChangedAt;
  delete legacyEntry.policyChanges;
  const legacy = { version: 1, revision: current.revision, sequence: current.sequence, entries: [legacyEntry] };
  const read = readHealthAlertInbox(legacy, now);
  assert.equal(read.degraded, false);
  assert.equal(read.migrated, true);
  assert.equal(read.state.version, 2);
  assert.equal(read.state.entries[0].policyChangedAt, null);
  assert.deepEqual(read.state.entries[0].policyChanges, []);
  const persisted = recordHealthAlertInboxEvaluation(legacy, report(), now + 1);
  assert.equal(persisted.changed, true);
  assert.equal(persisted.state.version, 2);
  assert.equal(persisted.state.entries[0].occurrences, 2);
});

test('unknown codes, malformed active projections and backward time fail closed', () => {
  assert.throws(() => recordHealthAlertInboxEvaluation(undefined, report([{ ...active(), code: 'PRIVATE_ALERT' }]), now), /评估输入无效/);
  assert.throws(() => recordHealthAlertInboxEvaluation(undefined, report([{ ...active(), matchedNodes: 101 }]), now), /评估输入无效/);
  const state = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  assert.throws(() => recordHealthAlertInboxEvaluation(state, report(), now - 1), /存储损坏/);
  assert.equal(readHealthAlertInbox({ version: 3, revision: 0, sequence: 0, entries: [] }, now).degraded, true);
  assert.equal(readHealthAlertInbox(null, now).degraded, true);
  assert.equal(readHealthAlertInbox({ ...state, extra: 'bad' }, now).degraded, true);
  assert.equal(readHealthAlertInbox({ ...state, entries: [...state.entries, state.entries[0]] }, now).degraded, true);
});

test('acknowledgement and resolution require fresh revisions and leave an admin-only audit trail', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const command = { action: 'acknowledge', id: 1, expectedStateRevision: opened.revision,
    expectedRevision: opened.entries[0].revision };
  const acknowledged = updateHealthAlertInbox(opened, command, now + 1)!;
  assert.equal(acknowledged.incident.status, 'acknowledged');
  assert.equal(acknowledged.incident.acknowledgedAt, now + 1);
  assert.equal(acknowledged.incident.audit.at(-1)?.actor, 'admin');
  assert.throws(() => updateHealthAlertInbox(acknowledged.state, command, now + 2), /版本冲突/);
  assert.throws(() => updateHealthAlertInbox(acknowledged.state, { ...command, expectedStateRevision: opened.revision }, now + 2), /版本冲突/);
  const resolved = updateHealthAlertInbox(acknowledged.state, { action: 'resolve', id: 1,
    expectedStateRevision: acknowledged.state.revision, expectedRevision: acknowledged.incident.revision, confirmed: true }, now + 2)!;
  assert.equal(resolved.incident.status, 'resolved');
  assert.equal(resolved.incident.resolvedAt, now + 2);
  assert.throws(() => updateHealthAlertInbox(resolved.state, { action: 'resolve', id: 1,
    expectedStateRevision: resolved.state.revision, expectedRevision: resolved.incident.revision }, now + 3), /参数无效/);
  assert.equal(updateHealthAlertInbox(resolved.state, { action: 'acknowledge', id: 99,
    expectedStateRevision: resolved.state.revision, expectedRevision: 1 }, now + 3), null);
});

test('batch inbox actions validate against one snapshot and commit one revision in input order', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined,
    report([active('HEALTH_SUCCESS_RATE_LOW'), active('HEALTH_LATENCY_HIGH')], []), now).state;
  const [rate, latency] = opened.entries;
  const result = updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision, items: [
    { action: 'snooze', id: latency.id, expectedRevision: latency.revision,
      until: now + HEALTH_ALERT_INBOX_LIMITS.minSnoozeMs + 1 },
    { action: 'acknowledge', id: rate.id, expectedRevision: rate.revision },
  ] }, now + 1)!;

  assert.equal(result.changed, true);
  assert.equal(result.state.revision, opened.revision + 1);
  assert.deepEqual(result.incidents.map(entry => [entry.id, entry.status]), [
    [latency.id, 'snoozed'], [rate.id, 'acknowledged'],
  ]);
  assert.ok(result.incidents.every(entry => entry.revision === result.state.revision));
  assert.equal(result.incidents[0].audit.at(-1)?.action, 'snoozed');
  assert.equal(result.incidents[1].audit.at(-1)?.action, 'acknowledged');
  assert.deepEqual(opened.entries.map(entry => entry.status), ['open', 'open']);
});

test('batch inbox actions reject late conflicts, closed targets, duplicates and missing confirmations atomically', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined,
    report([active('HEALTH_SUCCESS_RATE_LOW'), active('HEALTH_LATENCY_HIGH')], []), now).state;
  const [rate, latency] = opened.entries;
  const command = { action: 'batch', expectedStateRevision: opened.revision, items: [
    { action: 'acknowledge', id: rate.id, expectedRevision: rate.revision },
    { action: 'resolve', id: latency.id, expectedRevision: latency.revision + 1, confirmed: true },
  ] };
  const snapshot = structuredClone(opened);
  assert.throws(() => updateHealthAlertInbox(opened, command, now + 1), /版本冲突/);
  assert.deepEqual(opened, snapshot);

  const recovered = recordHealthAlertInboxEvaluation(opened,
    report([active('HEALTH_SUCCESS_RATE_LOW')], ['HEALTH_LATENCY_RECOVERED']), now + 1).state;
  const activeRate = recovered.entries.find(entry => entry.code === 'HEALTH_SUCCESS_RATE_LOW')!;
  const closedLatency = recovered.entries.find(entry => entry.code === 'HEALTH_LATENCY_HIGH')!;
  const recoveredSnapshot = structuredClone(recovered);
  assert.throws(() => updateHealthAlertInbox(recovered, { action: 'batch', expectedStateRevision: recovered.revision,
    items: [{ action: 'acknowledge', id: activeRate.id, expectedRevision: activeRate.revision },
      { action: 'acknowledge', id: closedLatency.id, expectedRevision: closedLatency.revision }] }, now + 2), /已关闭/);
  assert.deepEqual(recovered, recoveredSnapshot);
  assert.throws(() => updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision,
    items: [{ action: 'acknowledge', id: rate.id, expectedRevision: rate.revision },
      { action: 'acknowledge', id: rate.id, expectedRevision: rate.revision }] }, now + 1), /重复/);
  assert.throws(() => updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision,
    items: [{ action: 'acknowledge', id: rate.id, expectedRevision: rate.revision },
      { action: 'resolve', id: latency.id, expectedRevision: latency.revision }] }, now + 1), /参数无效/);
  assert.equal(updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision,
    items: [{ action: 'acknowledge', id: rate.id, expectedRevision: rate.revision },
      { action: 'acknowledge', id: 99, expectedRevision: 1 }] }, now + 1), null);
  assert.deepEqual(opened, snapshot);
});

test('batch inbox actions enforce the bounded item count and common state revision', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const entry = opened.entries[0];
  const tooMany = Array.from({ length: HEALTH_ALERT_INBOX_LIMITS.batchActions + 1 }, (_, index) => ({
    action: 'acknowledge', id: index + 1, expectedRevision: entry.revision,
  }));
  assert.throws(() => updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision,
    items: tooMany }, now + 1), /批量处置参数无效/);
  assert.throws(() => updateHealthAlertInbox(opened, { action: 'batch', expectedStateRevision: opened.revision + 1,
    items: [{ action: 'acknowledge', id: entry.id, expectedRevision: entry.revision }] }, now + 1), /版本冲突/);
});

test('snooze bounds, expiry reopening and recovery after acknowledgement are deterministic', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const incident = opened.entries[0];
  const snooze = { action: 'snooze', id: incident.id, expectedStateRevision: opened.revision,
    expectedRevision: incident.revision, until: now + HEALTH_ALERT_INBOX_LIMITS.minSnoozeMs };
  const snoozed = updateHealthAlertInbox(opened, snooze, now)!;
  assert.equal(snoozed.incident.status, 'snoozed');
  assert.throws(() => updateHealthAlertInbox(opened, { ...snooze, until: now + 1 }, now), /静默时长无效/);
  const activeAgain = recordHealthAlertInboxEvaluation(snoozed.state, report(), snooze.until);
  assert.equal(activeAgain.state.entries[0].status, 'open');
  assert.equal(activeAgain.state.entries[0].audit.at(-1)?.action, 'reopened');
  const ack = updateHealthAlertInbox(activeAgain.state, { action: 'acknowledge', id: incident.id,
    expectedStateRevision: activeAgain.state.revision, expectedRevision: activeAgain.state.entries[0].revision }, snooze.until + 1)!;
  const recovered = recordHealthAlertInboxEvaluation(ack.state, report([], ['HEALTH_SUCCESS_RATE_RECOVERED']), snooze.until + 2);
  assert.equal(recovered.state.entries[0].status, 'recovered');
  assert.equal(recovered.state.entries[0].audit.at(-1)?.actor, 'system');
});

test('inbox query validates filters, orders by descending cursor and reports retained gaps', () => {
  let state = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  state = recordHealthAlertInboxEvaluation(state, report([active('HEALTH_LATENCY_HIGH')]), now + 1).state;
  const page = queryHealthAlertInbox(state, { beforeId: null, code: null, status: null, fromAt: null, throughAt: null,
    lastSeenFromAt: null, lastSeenThroughAt: null, limit: 1 }, now + 2);
  assert.deepEqual(page.entries.map(entry => entry.id), [2]);
  assert.equal(page.nextBefore, 2);
  const older = queryHealthAlertInbox(state, { beforeId: page.nextBefore, code: 'HEALTH_SUCCESS_RATE_LOW', status: 'open',
    fromAt: null, throughAt: null, lastSeenFromAt: null, lastSeenThroughAt: null, limit: 10 }, now + 2);
  assert.deepEqual(older.entries.map(entry => entry.id), [1]);
  assert.equal(older.total, 1);
  assert.throws(() => queryHealthAlertInbox(state, { beforeId: 0, code: null, status: null,
    fromAt: null, throughAt: null, lastSeenFromAt: null, lastSeenThroughAt: null, limit: 1 } as any, now + 2), /查询参数无效/);
});

test('inbox filters first occurrence and latest occurrence independently and inclusively', () => {
  const firstSeenAt = now - 86_400_000;
  const lastSeenAt = now;
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), firstSeenAt).state;
  const repeated = recordHealthAlertInboxEvaluation(opened, report(), lastSeenAt).state;
  const query = (fromAt: number | null, throughAt: number | null, lastSeenFromAt: number | null, lastSeenThroughAt: number | null) =>
    queryHealthAlertInbox(repeated, { beforeId: null, code: null, status: null, fromAt, throughAt, lastSeenFromAt,
      lastSeenThroughAt, limit: 10 }, lastSeenAt);

  assert.deepEqual(query(firstSeenAt, firstSeenAt, null, null).entries.map(entry => entry.id), [1]);
  assert.deepEqual(query(lastSeenAt, lastSeenAt, null, null).entries, []);
  assert.deepEqual(query(null, null, lastSeenAt, lastSeenAt).entries.map(entry => entry.id), [1]);
  assert.deepEqual(query(lastSeenAt, lastSeenAt, lastSeenAt, lastSeenAt).entries, []);
  assert.deepEqual(query(firstSeenAt, firstSeenAt, lastSeenAt, lastSeenAt).entries.map(entry => entry.id), [1]);
  assert.deepEqual(queryHealthAlertInbox(repeated, { beforeId: 2, code: 'HEALTH_SUCCESS_RATE_LOW', status: 'open',
    fromAt: firstSeenAt, throughAt: firstSeenAt, lastSeenFromAt: lastSeenAt, lastSeenThroughAt: lastSeenAt, limit: 10 },
  lastSeenAt).entries.map(entry => entry.id), [1]);
  assert.deepEqual(query(null, null, lastSeenAt + 1, null).entries, []);
  assert.throws(() => queryHealthAlertInbox(repeated, { beforeId: null, code: null, status: null, fromAt: null,
    throughAt: null, lastSeenFromAt: lastSeenAt, lastSeenThroughAt: lastSeenAt - 1, limit: 10 }, lastSeenAt), /查询参数无效/);
});

test('inbox query parser validates latest-occurrence windows and duplicate timestamps', () => {
  const start = new Date(now - 60_000).toISOString();
  const end = new Date(now).toISOString();
  const parsed = parseHealthAlertInboxQuery(new URLSearchParams(`lastSeenFrom=${start}&lastSeenThrough=${end}`));
  assert.equal(parsed.lastSeenFromAt, now - 60_000);
  assert.equal(parsed.lastSeenThroughAt, now);
  assert.throws(() => parseHealthAlertInboxQuery(new URLSearchParams(`lastSeenFrom=${end}&lastSeenThrough=${start}`)), /查询参数无效/);
  assert.throws(() => parseHealthAlertInboxQuery(new URLSearchParams(`lastSeenFrom=${start}&lastSeenFrom=${end}`)), /查询参数无效/);
  assert.throws(() => parseHealthAlertInboxQuery(new URLSearchParams('lastSeenFrom=2026-12-18')), /查询参数无效/);
});

test('inbox export parses bounded filters and emits equivalent redacted JSON, NDJSON and CSV', () => {
  const opened = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const changed = recordHealthAlertInboxEvaluation(opened, report([], [], [], [
    { ruleId: 'private-rule-id', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_changed' },
  ]), now + 1).state;
  const query = parseHealthAlertInboxExportQuery(new URLSearchParams('format=json&status=policy_changed&limit=1'));
  assert.equal(query.format, 'json');
  assert.equal(query.query.limit, 1);
  const json = exportHealthAlertInbox(changed, query.query, query.format, now + 2);
  const reportJson = JSON.parse(json.text);
  assert.equal(reportJson.scope, 'retained_health_alert_inbox_export');
  assert.equal(reportJson.entries.length, 1);
  assert.equal(reportJson.entries[0].policyChangeCount, 1);
  assert.deepEqual(reportJson.entries[0].policyChangeReasons, ['rule_changed']);
  assert.deepEqual(reportJson.entries[0].audit.map((event: any) => event.action), ['opened', 'policy_changed']);
  assert.doesNotMatch(json.text, /private-rule-id|PRIVATE_NODE|PRIVATE_DIAGNOSTIC|private\.invalid/);
  const ndjson = exportHealthAlertInbox(changed, query.query, 'ndjson', now + 2);
  const records = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'summary');
  assert.equal(records[1].type, 'incident');
  assert.equal(records[1].id, reportJson.entries[0].id);
  const csv = exportHealthAlertInbox(changed, query.query, 'csv', now + 2);
  const csvRows = csv.text.trimEnd().split('\r\n');
  assert.match(csvRows[0], /^"recordType","version","scope"/);
  assert.equal(csvRows.length, 3);
  assert.match(csvRows[2], /HEALTH_SUCCESS_RATE_LOW/);
  assert.doesNotMatch(csvRows[2], /private-rule-id/);
  assert.throws(() => parseHealthAlertInboxExportQuery(new URLSearchParams('format=xml')), /导出参数无效/);
  assert.throws(() => parseHealthAlertInboxExportQuery(new URLSearchParams('format=json&format=csv')), /导出参数无效/);
  assert.throws(() => parseHealthAlertInboxExportQuery(new URLSearchParams('private=1')), /导出参数无效/);
});

test('inbox audit query flattens actions, filters by actor and pages with a stable cursor', () => {
  let state = recordHealthAlertInboxEvaluation(undefined,
    report([active(), active('HEALTH_LATENCY_HIGH')]), now).state;
  const acknowledged = updateHealthAlertInbox(state, { action: 'acknowledge', id: 1,
    expectedStateRevision: state.revision, expectedRevision: state.entries[0].revision }, now + 1)!;
  state = acknowledged.state;
  state = recordHealthAlertInboxEvaluation(state, report([active()], ['HEALTH_LATENCY_RECOVERED']), now + 2).state;
  const base = { before: null, incidentId: null, action: null, actor: null, fromAt: null, throughAt: null, limit: 1 } as const;
  const first = queryHealthAlertInboxAudit(state, base, now + 3);
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].action, 'recovered');
  assert.equal(first.rows[0].status, 'recovered');
  assert.equal(first.rows[0].id, 2);
  assert.equal(first.rows[0].auditIndex, 2);
  assert.equal(first.rows[0].cursor, `${state.revision}:${now + 2}:2:2`);
  assert.ok(first.nextBefore);
  const second = queryHealthAlertInboxAudit(state, { ...base, before: first.nextBefore }, now + 3);
  assert.equal(second.rows.length, 1);
  assert.equal(second.rows[0].action, 'acknowledged');
  const admins = queryHealthAlertInboxAudit(state, { ...base, actor: 'admin', limit: 10 }, now + 3);
  assert.deepEqual(admins.rows.map(row => [row.id, row.action, row.actor]), [[1, 'acknowledged', 'admin']]);
  const recovered = queryHealthAlertInboxAudit(state, { ...base, action: 'recovered', limit: 10 }, now + 3);
  assert.deepEqual(recovered.rows.map(row => row.id), [2]);
  assert.throws(() => queryHealthAlertInboxAudit(state, { ...base, before: 'bad' }, now + 3), /查询参数无效/);
});

test('inbox audit parser and exports share filters across JSON, NDJSON and CSV without private data', () => {
  let state = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  state = updateHealthAlertInbox(state, { action: 'acknowledge', id: 1,
    expectedStateRevision: state.revision, expectedRevision: state.entries[0].revision }, now + 1)!.state;
  const parsed = parseHealthAlertInboxAuditExportQuery(new URLSearchParams('format=json&actor=admin&limit=10'));
  assert.equal(parsed.format, 'json');
  const json = exportHealthAlertInboxAudit(state, parsed.query, parsed.format, now + 2);
  const reportJson = JSON.parse(json.text);
  assert.equal(reportJson.scope, 'retained_health_alert_inbox_audit');
  assert.deepEqual(reportJson.rows.map((row: any) => row.action), ['acknowledged']);
  assert.equal(reportJson.rows[0].status, 'acknowledged');
  const ndjson = exportHealthAlertInboxAudit(state, parsed.query, 'ndjson', now + 2);
  const records = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'summary');
  assert.equal(records[1].type, 'audit');
  assert.equal(records[1].actor, 'admin');
  const csv = exportHealthAlertInboxAudit(state, parsed.query, 'csv', now + 2);
  const csvRows = csv.text.trimEnd().split('\r\n');
  assert.match(csvRows[0], /^"recordType","version","scope"/);
  assert.equal(csvRows.length, 3);
  assert.match(csvRows[2], /acknowledged/);
  assert.doesNotMatch(csv.text, /private-rule-id|PRIVATE_NODE|PRIVATE_DIAGNOSTIC|private\.invalid/);
  const query = parseHealthAlertInboxAuditQuery(new URLSearchParams('action=opened&from=2026-12-18T12:00:00.000Z'));
  assert.equal(query.action, 'opened');
  assert.equal(query.fromAt, now);
  assert.throws(() => parseHealthAlertInboxAuditQuery(new URLSearchParams('actor=admin&actor=system')), /查询参数无效/);
  assert.throws(() => parseHealthAlertInboxAuditExportQuery(new URLSearchParams('format=xml')), /导出参数无效/);
});

test('revision-bound audit cursors fail closed after the bounded audit ring advances', () => {
  let state = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  for (let cycle = 0; cycle < 6; cycle++) {
    state = recordHealthAlertInboxEvaluation(state, report([], ['HEALTH_SUCCESS_RATE_RECOVERED']), now + cycle * 2 + 1).state;
    state = recordHealthAlertInboxEvaluation(state, report([active()], []), now + cycle * 2 + 2).state;
  }
  assert.equal(state.entries[0].audit.length, HEALTH_ALERT_INBOX_LIMITS.auditEvents);
  const full = queryHealthAlertInboxAudit(state, { before: null, incidentId: null, action: null, actor: null,
    fromAt: null, throughAt: null, limit: 100 }, now + 20);
  assert.equal(full.partial, true);
  assert.equal(full.rows.length, HEALTH_ALERT_INBOX_LIMITS.auditEvents);
  const oldCursor = full.rows[0].cursor;
  state = recordHealthAlertInboxEvaluation(state, report([], ['HEALTH_SUCCESS_RATE_RECOVERED']), now + 20).state;
  assert.equal(state.entries[0].audit.length, HEALTH_ALERT_INBOX_LIMITS.auditEvents);
  assert.throws(() => queryHealthAlertInboxAudit(state, { before: oldCursor, incidentId: null, action: null, actor: null,
    fromAt: null, throughAt: null, limit: 10 }, now + 20), /审计游标已失效/);
});

test('corrupt or oversized inbox state is never repaired by an evaluation or an action', () => {
  const valid = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const corrupt = { ...valid, entries: [{ ...valid.entries[0], occurrences: -1 }] };
  assert.equal(readHealthAlertInbox(corrupt, now).degraded, true);
  assert.throws(() => recordHealthAlertInboxEvaluation(corrupt, report(), now), /存储损坏/);
  assert.throws(() => updateHealthAlertInbox(corrupt, { action: 'acknowledge', id: 1,
    expectedStateRevision: valid.revision, expectedRevision: 1 }, now), /存储损坏/);
  assert.throws(() => recordHealthAlertInboxEvaluation(null, report(), now), /存储损坏/);
  assert.throws(() => updateHealthAlertInbox(null, { action: 'acknowledge', id: 1,
    expectedStateRevision: 0, expectedRevision: 1 }, now), /存储损坏/);
  const policyChanged = recordHealthAlertInboxEvaluation(valid, report([], [], [], [
    { ruleId: 'low-rate', code: 'HEALTH_SUCCESS_RATE_LOW', reason: 'rule_removed' },
  ]), now + 1).state;
  assert.equal(readHealthAlertInbox({ ...policyChanged, entries: [{ ...policyChanged.entries[0], policyChanges: [] }] }, now + 1).degraded, true);
  assert.throws(() => queryHealthAlertInboxAudit(corrupt, { before: null, incidentId: null, action: null, actor: null,
    fromAt: null, throughAt: null, limit: 10 }, now), /存储损坏/);
  assert.throws(() => exportHealthAlertInboxAudit(corrupt, { before: null, incidentId: null, action: null, actor: null,
    fromAt: null, throughAt: null, limit: 10 }, 'json', now), /存储损坏/);
  assert.equal(HEALTH_ALERT_INBOX_LIMITS.incidents, 64);
});

test('health alert inbox integrity reports distinguish verified, truncated and corrupt state', () => {
  const valid = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const verified = buildHealthAlertInboxIntegrityReport(valid, now + 1);
  assert.equal(verified.integrity, 'verified');
  assert.equal(verified.partial, false);
  assert.deepEqual(verified.reasons, []);
  assert.equal(verified.checks.audit.statusAligned, true);
  const partial = buildHealthAlertInboxIntegrityReport({ ...valid, sequence: 2,
    entries: [{ ...valid.entries[0], id: 2 }] }, now + 1);
  assert.equal(partial.integrity, 'partial');
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.reasons, ['INCIDENT_HISTORY_TRUNCATED']);
  assert.equal(partial.checks.sequence.truncated, true);
  const corrupt = buildHealthAlertInboxIntegrityReport({ ...valid,
    entries: [{ ...valid.entries[0], status: 'acknowledged' }] }, now + 1);
  assert.equal(corrupt.integrity, 'invalid');
  assert.equal(corrupt.partial, false);
  assert.ok(corrupt.reasons.includes('AUDIT_STATUS_MISMATCH'));
  assert.doesNotMatch(JSON.stringify(corrupt), /PRIVATE|private-rule|nodeIds|evidence/);
});

test('health alert inbox integrity exports bounded equivalent JSON, NDJSON and CSV reports', () => {
  const state = recordHealthAlertInboxEvaluation(undefined, report(), now).state;
  const parsed = parseHealthAlertInboxIntegrityQuery(new URLSearchParams());
  assert.equal(parsed.format, null);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const attachment = exportHealthAlertInboxIntegrityReport(buildHealthAlertInboxIntegrityReport(state, now + 1), format);
    assert.equal(attachment.filename, `health-alert-inbox-integrity.${format}`);
    assert.ok(attachment.bytes > 0);
    if (format === 'json') {
      assert.equal(JSON.parse(attachment.text).integrity, 'verified');
    } else if (format === 'ndjson') {
      const lines = attachment.text.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(lines[0].recordType, 'manifest');
      assert.equal(lines[1].recordType, 'state');
    } else {
      const rows = attachment.text.trimEnd().split('\r\n');
      assert.match(rows[0], /^"record_type","version","scope"/);
      assert.match(rows[1], /verified/);
      assert.match(rows[2], /state/);
    }
    assert.doesNotMatch(attachment.text, /PRIVATE|private-rule|nodeIds|evidence/);
  }
  assert.equal(parseHealthAlertInboxIntegrityQuery(new URLSearchParams('format=csv')).format, 'csv');
  assert.throws(() => parseHealthAlertInboxIntegrityQuery(new URLSearchParams('format=xml')), /格式无效/);
  assert.throws(() => parseHealthAlertInboxIntegrityQuery(new URLSearchParams('format=json&format=csv')), /格式无效/);
  assert.throws(() => parseHealthAlertInboxIntegrityQuery(new URLSearchParams('unexpected=1')), /格式无效/);
});

test('health alert inbox integrity bounds scans of sparse oversized state', () => {
  const entries: unknown[] = [];
  entries.length = 1_000_000_000;
  const report = buildHealthAlertInboxIntegrityReport({ version: 2, revision: 1, sequence: 1_000_000_000, entries }, now + 1);
  assert.equal(report.integrity, 'invalid');
  assert.ok(report.reasons.includes('STATE_CAPACITY_EXCEEDED'));
  assert.equal(report.retainedIncidents, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
  assert.equal(report.retainedAuditEvents, 0);
  assert.equal(report.checks.sequence.retained, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
  assert.equal(report.checks.revisions.checked, HEALTH_ALERT_INBOX_LIMITS.incidents + 1);
});
