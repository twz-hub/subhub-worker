import assert from 'node:assert/strict';
import test from 'node:test';
import { ALERT_CHANNEL_CODES } from '../src/alert-channels-v2.ts';
import { ALERT_SUBSCRIPTION_AUDIT_LIMITS, appendAlertSubscriptionMatchAudit, exportAlertSubscriptionMatchAudit, parseAlertSubscriptionAuditExportQuery,
  parseAlertSubscriptionAuditQuery, queryAlertSubscriptionMatchAudit, readAlertSubscriptionAudit } from '../src/alert-subscription-audit.ts';
import { matchAlertSubscriptions, updateAlertSubscriptions } from '../src/alert-subscriptions.ts';

const now = Date.parse('2026-12-17T13:00:00.000Z');
const lowCode = ALERT_CHANNEL_CODES.find(code => code === 'HEALTH_SUCCESS_RATE_LOW')!;
const highCode = ALERT_CHANNEL_CODES.find(code => code === 'BACKUP_LAST_ATTEMPT_FAILED')!;

function fixture() {
  let state: unknown = null;
  state = updateAlertSubscriptions(state, { action: 'create', expectedStateRevision: 0, id: 'operations',
    name: 'Operations', enabled: true, codes: [lowCode], minimumSeverity: 'alert' }, now)!.state;
  const events = [{ code: lowCode, severity: 'alert' as const }, { code: highCode, severity: 'critical' as const },
    { code: lowCode, severity: 'notice' as const }];
  const report = matchAlertSubscriptions(state, events, now);
  return { state, events, report };
}

test('live subscription decisions record matched and unmatched codes without private delivery details', () => {
  const input = fixture();
  const appended = appendAlertSubscriptionMatchAudit(null, input.events, input.report, now + 1);
  assert.equal(appended.appended.subscriptionRevision, 1);
  assert.equal(appended.appended.eventCount, 3);
  assert.equal(appended.appended.matchedRoutes, 1);
  assert.equal(appended.appended.matchedEvents, 1);
  assert.equal(appended.appended.unmatchedEvents, 2);
  assert.deepEqual(appended.appended.decisions.map(({ code, matchedEvents, unmatchedEvents, matchedSubscriptionIds }) =>
    [code, matchedEvents, unmatchedEvents, matchedSubscriptionIds]), [
    [highCode, 0, 1, []], [lowCode, 0, 1, []], [lowCode, 1, 0, ['operations']],
  ]);
  assert.doesNotMatch(JSON.stringify(appended.state), /webhook|endpoint|secret|PRIVATE/);
  assert.equal(readAlertSubscriptionAudit(JSON.parse(JSON.stringify(appended.state)), now + 2).degraded, false);
});

test('subscription match audit supports code/subscription/result filters and stable reverse paging', () => {
  const input = fixture();
  let state: unknown = null;
  state = appendAlertSubscriptionMatchAudit(state, input.events, input.report, now).state;
  state = appendAlertSubscriptionMatchAudit(state, [{ code: highCode, severity: 'critical' }],
    matchAlertSubscriptions(input.state, [{ code: highCode, severity: 'critical' }], now + 1), now + 1).state;
  const query = parseAlertSubscriptionAuditQuery(new URLSearchParams('code=HEALTH_SUCCESS_RATE_LOW&result=matched&limit=1'));
  const first = queryAlertSubscriptionMatchAudit(state, query, now + 2);
  assert.equal(first.total, 1);
  assert.equal(first.entries[0].id, 1);
  const filter = parseAlertSubscriptionAuditQuery(new URLSearchParams('subscriptionId=operations'));
  assert.equal(queryAlertSubscriptionMatchAudit(state, filter, now + 2).total, 1);
  assert.equal(queryAlertSubscriptionMatchAudit(state, { ...filter, result: 'unmatched' }, now + 2).total, 0);
  assert.equal(queryAlertSubscriptionMatchAudit(state, { ...filter, code: highCode }, now + 2).total, 0);
  const page = parseAlertSubscriptionAuditQuery(new URLSearchParams('limit=1'));
  const newest = queryAlertSubscriptionMatchAudit(state, page, now + 2);
  assert.deepEqual([newest.total, newest.entries[0].id, newest.nextBefore], [2, 2, 2]);
  const previous = queryAlertSubscriptionMatchAudit(state, { ...page, beforeId: newest.nextBefore }, now + 2);
  assert.deepEqual([previous.total, previous.entries[0].id, previous.nextBefore], [2, 1, null]);
  assert.throws(() => queryAlertSubscriptionMatchAudit(state, { ...page, limit: 51 }, now + 2), /查询无效/);
  assert.throws(() => parseAlertSubscriptionAuditQuery(new URLSearchParams('code=UNKNOWN')), /查询无效/);
  assert.throws(() => parseAlertSubscriptionAuditQuery(new URLSearchParams('result=any')), /查询无效/);
  assert.throws(() => parseAlertSubscriptionAuditQuery(new URLSearchParams('limit=1&limit=2')), /查询无效/);
});

test('match audit exports include deterministic integrity metadata and fail closed on corruption', async () => {
  const input = fixture();
  const state = appendAlertSubscriptionMatchAudit(null, input.events, input.report, now).state;
  const parsed = parseAlertSubscriptionAuditExportQuery(new URLSearchParams('format=ndjson&result=matched'));
  const download = await exportAlertSubscriptionMatchAudit(state, parsed.query, parsed.format, now + 1);
  assert.equal(download.total, 1);
  assert.equal(download.entries[0].id, 1);
  assert.match(download.sha256, /^[a-f0-9]{64}$/);
  assert.equal(download.bytes, new TextEncoder().encode(download.text).byteLength);
  assert.deepEqual(download.text.trim().split('\n').map(line => JSON.parse(line).type), ['manifest', 'match']);
  const csv = await exportAlertSubscriptionMatchAudit(state, { ...parsed.query, result: null }, 'csv', now + 1);
  assert.match(csv.text, /matched_subscription_ids/);
  const corrupt = { ...state, entries: [{ ...state.entries[0], matchedRoutes: 99 }] };
  const read = queryAlertSubscriptionMatchAudit(corrupt, parseAlertSubscriptionAuditQuery(new URLSearchParams()), now + 1);
  assert.equal(read.degraded, true);
  assert.deepEqual(read.entries, []);
  const degradedExport = await exportAlertSubscriptionMatchAudit(corrupt, parsed.query, parsed.format, now + 1);
  assert.equal(degradedExport.degraded, true);
  assert.equal(degradedExport.entries.length, 0);
  for (const query of ['format=xml', 'format=csv&format=json', 'limit=51', 'from=bad', 'code=UNKNOWN']) {
    assert.throws(() => parseAlertSubscriptionAuditExportQuery(new URLSearchParams(query)), /(?:导出参数|查询无效)/);
  }
});

test('subscription audit preserves all 32 subscriber positions while pruning oldest entries to the byte limit', () => {
  const subscriptions = Array.from({ length: 32 }, (_, index) => ({ id: `subscription_${String(index).padStart(19, '0')}`,
    revision: 1, enabled: true, name: `Team ${index}`, minimumSeverity: 'notice', codes: [...ALERT_CHANNEL_CODES],
    createdAt: now, updatedAt: now }));
  const events = ALERT_CHANNEL_CODES.flatMap(code => (['notice', 'alert', 'critical'] as const).map(severity => ({ code, severity })));
  const match = matchAlertSubscriptions({ version: 1, revision: 32, subscriptions }, events, now);
  assert.equal(match.matched, events.length * 32);
  let state = appendAlertSubscriptionMatchAudit(null, events, match, now).state;
  for (let index = 1; index < 12; index++) state = appendAlertSubscriptionMatchAudit(state, events, match, now + index).state;
  assert.ok(Buffer.byteLength(JSON.stringify(state)) <= ALERT_SUBSCRIPTION_AUDIT_LIMITS.bytes);
  const query = parseAlertSubscriptionAuditQuery(new URLSearchParams({ subscriptionId: subscriptions[31].id }));
  const view = queryAlertSubscriptionMatchAudit(structuredClone(state), query, now + 12);
  assert.equal(view.degraded, false);
  assert.equal(view.partial, true);
  assert.equal(view.entries[0].id, 12);
  assert.equal(view.entries[0].decisions.length, events.length);
  assert.deepEqual(view.entries[0].decisions[0].matchedSubscriptionIds, subscriptions.map(item => item.id));
  const oversized = { ...state, entries: Array.from({ length: 12 }, (_, index) => ({ ...state.entries[0], id: index + 1 })) };
  assert.equal(readAlertSubscriptionAudit(oversized, now + 12).degraded, true);
});

test('empty live matches survive CSV and JSON export with manifest filters and bounded history', async () => {
  const match = matchAlertSubscriptions(null, [], now);
  let state = appendAlertSubscriptionMatchAudit(null, [], match, now).state;
  for (let index = 1; index <= 128; index++) state = appendAlertSubscriptionMatchAudit(state, [], match, now + index).state;
  const from = new Date(now + 1).toISOString();
  const { query } = parseAlertSubscriptionAuditExportQuery(new URLSearchParams({ from }));
  const csv = await exportAlertSubscriptionMatchAudit(state, query, 'csv', now + 129);
  const rows = csv.text.trim().split('\r\n').map(row => row.split(','));
  assert.equal(rows.length, 130);
  assert.ok(rows.every(row => row.length === rows[0].length));
  assert.deepEqual(rows[1].slice(-7), ['true', '128', from, '', '', '', '']);
  assert.equal(rows[2][rows[0].indexOf('id')], '2');
  assert.equal(rows[2][rows[0].indexOf('event_count')], '0');
  const json = await exportAlertSubscriptionMatchAudit(state, query, 'json', now + 129);
  assert.equal(JSON.parse(json.text).entries.length, 128);
  assert.equal(json.entries.at(-1)?.id, 129);
  assert.equal(queryAlertSubscriptionMatchAudit(state, { ...query, result: 'unmatched' }, now + 129).total, 0);
});

test('duplicate routes or contradictory decisions for identical events cannot enter the audit ledger', () => {
  const input = fixture();
  const events = [input.events[0], input.events[0]];
  const match = matchAlertSubscriptions(input.state, events, now);
  const appended = appendAlertSubscriptionMatchAudit(null, events, match, now);
  assert.equal(appended.appended.decisions[0].occurrences, 2);
  assert.throws(() => appendAlertSubscriptionMatchAudit(null, events, { ...match,
    routes: [match.routes[0], match.routes[0]] }, now), /路由无效/);
  assert.throws(() => appendAlertSubscriptionMatchAudit(null, events, { ...match,
    routes: [match.routes[0], { ...match.routes[1], subscriptionId: 'other' }] }, now), /结果不一致/);
});
