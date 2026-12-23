import assert from 'node:assert/strict';
import test from 'node:test';
import { appendExportExecutionHistory } from '../src/export-execution-history';
import { advanceExportRetentionEvaluationAlerts } from '../src/export-retention-alerts';
import { manageExportExecutionHistory } from '../src/export-history-management';
import { EXPORT_RETENTION_PROFILE_LIMITS, evaluateExportRetentionProfiles, exportRetentionEvaluationReport,
  exportRetentionEvaluationTrends, nextExportRetentionEvaluationAt, parseExportRetentionEvaluationTrendQuery,
  parseExportRetentionProfileCommand, parseExportRetentionProfileQuery, readExportRetentionEvaluations,
  readExportRetentionProfiles, updateExportRetentionProfiles } from '../src/export-retention-profiles';

const dayMs = 86_400_000;
const now = Date.parse('2026-12-17T12:00:00.000Z');
const completed = { format: 'clash' as const, status: 'completed' as const, outcome: 'ready' as const,
  selectedCount: 2, bytes: 128, durationMs: 15 };
const rejected = { format: 'links' as const, status: 'rejected' as const, outcome: 'blocked' as const,
  selectedCount: 0, bytes: null, durationMs: 3, reason: 'blocked_plan' as const };

function createProfile(input: unknown, name: string, policy: { maxAgeDays?: number; maxEntries?: number }, at = now) {
  return updateExportRetentionProfiles(input, { action: 'create', expectedStateRevision: 0, name, policy }, at);
}

test('named retention profiles use bounded names, uniqueness, and global plus item optimistic revisions', () => {
  const empty = readExportRetentionProfiles(undefined, now);
  assert.equal(empty.degraded, false);
  assert.deepEqual(empty.state, { schema: 'subhub.export-retention-profiles.v1', version: 1, revision: 0, nextId: 1, profiles: [] });
  const created = createProfile(undefined, '  Seven days  ', { maxAgeDays: 7, maxEntries: 20 });
  assert.equal(created.changed, true);
  assert.equal(created.state.revision, 1);
  assert.equal(created.state.profiles[0]?.id, 'retention-1');
  assert.equal(created.state.profiles[0]?.name, 'Seven days');
  assert.equal(created.state.profiles[0]?.revision, 1);
  assert.deepEqual(created.state.profiles[0]?.policy, { maxAgeDays: 7, maxEntries: 20 });
  assert.doesNotMatch(JSON.stringify(created.state), /secret|password|nodes|content|token/i);

  assert.throws(() => updateExportRetentionProfiles(created.state,
    { action: 'create', expectedStateRevision: 1, name: ' seven DAYS ', policy: { maxEntries: 10 } }, now + 1), /名称已存在/);
  assert.throws(() => updateExportRetentionProfiles(created.state,
    { action: 'create', expectedStateRevision: 0, name: 'Another', policy: { maxEntries: 10 } }, now + 1), /版本冲突/);
  assert.throws(() => updateExportRetentionProfiles(created.state,
    { action: 'update', expectedStateRevision: 1, expectedRevision: 2, id: 'retention-1', name: 'New name' }, now + 1), /版本冲突/);

  const updated = updateExportRetentionProfiles(created.state,
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: 'retention-1',
      name: 'Thirty entries', policy: { maxEntries: 30 } }, now + 2);
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.state.profiles[0]?.revision, 2);
  assert.equal(updated.state.profiles[0]?.updatedAt, now + 2);
  assert.throws(() => updateExportRetentionProfiles(updated.state,
    { action: 'delete', expectedStateRevision: 2, expectedRevision: 2, id: 'retention-1', confirmed: false }, now + 3), /显式确认/);
  const deleted = updateExportRetentionProfiles(updated.state,
    { action: 'delete', expectedStateRevision: 2, expectedRevision: 2, id: 'retention-1', confirmed: true }, now + 3);
  assert.equal(deleted.state.revision, 3);
  assert.deepEqual(deleted.state.profiles, []);
  assert.equal(deleted.state.nextId, 2);
});

test('profile command limits reject empty, oversized, invalid, and unexpected fields', () => {
  for (const command of [
    { action: 'create', expectedStateRevision: 0, name: '', policy: { maxEntries: 1 } },
    { action: 'create', expectedStateRevision: 0, name: 'x'.repeat(EXPORT_RETENTION_PROFILE_LIMITS.nameLength + 1), policy: { maxEntries: 1 } },
    { action: 'create', expectedStateRevision: 0, name: 'bad\nname', policy: { maxEntries: 1 } },
    { action: 'create', expectedStateRevision: 0, name: 'Empty policy', policy: {} },
    { action: 'create', expectedStateRevision: 0, name: 'Too many days', policy: { maxAgeDays: 91 } },
    { action: 'create', expectedStateRevision: 0, name: 'Too many entries', policy: { maxEntries: 513 } },
    { action: 'create', expectedStateRevision: 0, name: 'Secret data', policy: { maxEntries: 1, password: 'secret' } },
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: 'retention-1', name: 'x', extra: true },
    { action: 'delete', expectedStateRevision: 1, expectedRevision: 1, id: 'retention-1' },
  ]) assert.throws(() => parseExportRetentionProfileCommand(command));
  assert.deepEqual(parseExportRetentionProfileCommand({ action: 'create', expectedStateRevision: 0,
    name: '  Twenty  ', policy: { maxEntries: 0 } }), { action: 'create', expectedStateRevision: 0,
    name: 'Twenty', policy: { maxEntries: 0 } });
  let state: unknown;
  for (let index = 0; index < EXPORT_RETENTION_PROFILE_LIMITS.profiles; index++) {
    const next = updateExportRetentionProfiles(state, { action: 'create', expectedStateRevision: index,
      name: `Profile ${index}`, policy: { maxEntries: index } }, now + index);
    state = next.state;
  }
  assert.throws(() => updateExportRetentionProfiles(state, { action: 'create',
    expectedStateRevision: EXPORT_RETENTION_PROFILE_LIMITS.profiles, name: 'Overflow', policy: { maxEntries: 1 } }, now + 40), /数量已达上限/);
});

test('damaged and over-limit profile states fail closed without replacing the stored value', () => {
  assert.equal(readExportRetentionProfiles(null, now).degraded, true);
  assert.throws(() => updateExportRetentionProfiles(null, { action: 'create', expectedStateRevision: 0,
    name: 'Must not replace null', policy: { maxEntries: 1 } }, now), /存储损坏/);
  const corrupt = { schema: 'subhub.export-retention-profiles.v1', version: 1, revision: 1, nextId: 2,
    profiles: [{ id: 'retention-1', name: 'Private', revision: 1, createdAt: now, updatedAt: now,
      policy: { maxEntries: 1 } }], privateMaterial: 'must not be accepted' };
  const read = readExportRetentionProfiles(corrupt, now);
  assert.equal(read.degraded, true);
  assert.deepEqual(read.state.profiles, []);
  assert.throws(() => updateExportRetentionProfiles(corrupt,
    { action: 'create', expectedStateRevision: 1, name: 'Replacement', policy: { maxEntries: 2 } }, now), /存储损坏/);
  assert.equal((corrupt as any).profiles[0].name, 'Private');

  const overLimit = { schema: 'subhub.export-retention-profiles.v1', version: 1, revision: 0,
    nextId: 1, profiles: new Array(EXPORT_RETENTION_PROFILE_LIMITS.profiles + 1).fill(null) };
  assert.equal(readExportRetentionProfiles(overLimit, now).degraded, true);
  assert.equal(readExportRetentionProfiles(null, Number.NaN).degraded, true);
  const nullName = structuredClone(readExportRetentionProfiles(undefined, now).state) as any;
  nullName.revision = 1;
  nullName.nextId = 2;
  nullName.profiles = [{ id: 'retention-1', name: null, revision: 1, createdAt: now, updatedAt: now,
    policy: { maxEntries: 1 } }];
  assert.equal(readExportRetentionProfiles(nullName, now).degraded, true);
});

test('spike thresholds are bounded, revisioned, resettable and captured per evaluation day', () => {
  const initialThreshold = { minimumRemovals: 15, minimumDelta: 5, increasePercent: 40 };
  const created = updateExportRetentionProfiles(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Alert sensitivity', policy: { maxEntries: 0 }, spikeThreshold: initialThreshold }, now - dayMs);
  assert.equal(readExportRetentionProfiles(created.state, now).degraded, false);
  for (const spikeThreshold of [{}, { minimumRemovals: 0, minimumDelta: 1, increasePercent: 50 },
    { minimumRemovals: 1, minimumDelta: 1, increasePercent: 1001 }]) {
    assert.throws(() => parseExportRetentionProfileCommand({ action: 'update', expectedStateRevision: 1,
      expectedRevision: 1, id: 'retention-1', spikeThreshold }));
  }

  const firstAt = Date.parse('2026-12-17T02:00:00.000Z');
  const secondAt = firstAt + dayMs;
  const thirdAt = secondAt + dayMs;
  let history: unknown;
  for (let index = 0; index < 6; index++) {
    history = appendExportExecutionHistory(history, completed, firstAt - dayMs + index).state;
  }
  const first = evaluateExportRetentionProfiles(history, created.state, undefined, firstAt);
  for (let index = 0; index < 6; index++) {
    history = appendExportExecutionHistory(history, completed, secondAt - dayMs + index).state;
  }
  const second = evaluateExportRetentionProfiles(history, created.state, first.state, secondAt);
  assert.equal(second.result.profiles[0]?.removeCount, 12);
  assert.deepEqual(second.result.profiles[0]?.spikeThreshold, initialThreshold);
  assert.deepEqual(advanceExportRetentionEvaluationAlerts(undefined, second.result).state.incidents, []);

  const updated = updateExportRetentionProfiles(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-1', spikeThreshold: { minimumRemovals: 10, minimumDelta: 5,
      increasePercent: 40 } }, secondAt + 1);
  for (let index = 0; index < 6; index++) {
    history = appendExportExecutionHistory(history, completed, thirdAt - dayMs + index).state;
  }
  const third = evaluateExportRetentionProfiles(history, updated.state, second.state, thirdAt);
  const alert = advanceExportRetentionEvaluationAlerts(undefined, third.result);
  assert.equal(alert.state.incidents.some(incident => 'issue' in incident && incident.issue === 'remove_spike'), true);

  const trend = JSON.parse(exportRetentionEvaluationTrends(third.state, { profileId: 'retention-1', days: 30,
    format: 'json' }, thirdAt).text);
  assert.deepEqual(trend.points[1].spikeThreshold, initialThreshold);
  assert.equal(trend.points[1].comparison.spike, false);
  assert.deepEqual(trend.points[2].spikeThreshold, updated.state.profiles[0]?.spikeThreshold);
  assert.equal(trend.points[2].comparison.spike, true);
  const reset = updateExportRetentionProfiles(updated.state, { action: 'update', expectedStateRevision: 2,
    expectedRevision: 2, id: 'retention-1', spikeThreshold: null }, thirdAt + 1);
  assert.equal(Object.hasOwn(reset.state.profiles[0]!, 'spikeThreshold'), false);
  assert.equal(readExportRetentionProfiles(reset.state, thirdAt + 1).degraded, false);
});

test('profile-based prune previews bind profile revision and apply atomically against the same history sequence', async () => {
  let history: unknown = appendExportExecutionHistory(undefined, completed, now - 10 * dayMs).state;
  history = appendExportExecutionHistory(history, rejected, now - dayMs).state;
  const created = createProfile(undefined, 'Keep recent', { maxAgeDays: 5 });
  const reference = { id: created.state.profiles[0]!.id, revision: created.state.profiles[0]!.revision };
  const preview = await manageExportExecutionHistory(history, { action: 'preview', retentionProfile: reference }, now,
    created.state);
  const plan = preview.result.plan;
  assert.equal(plan.version, 4);
  assert.deepEqual(plan.selector, { type: 'retention_profile', ...reference });
  assert.deepEqual(plan.retentionProfile, reference);
  assert.equal(plan.removeCount, 1);
  assert.equal(plan.retainedCount, 1);
  assert.equal(plan.byFormat?.find(item => item.format === 'clash')?.removeCount, 1);

  const update = updateExportRetentionProfiles(created.state,
    { action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: reference.id, policy: { maxEntries: 1 } }, now + 1);
  const oldApply = { action: 'apply', retentionProfile: reference, asOf: plan.retention!.evaluatedAt,
    expectedSequence: plan.expectedSequence, fingerprint: plan.fingerprint, confirmed: true } as const;
  await assert.rejects(manageExportExecutionHistory(history, oldApply, now + 2, update.state), /档案版本冲突/);
  assert.equal((history as any).entries.length, 2);

  const currentReference = { id: reference.id, revision: update.state.profiles[0]!.revision };
  const latest = await manageExportExecutionHistory(history, { action: 'preview', retentionProfile: currentReference }, now + 2,
    update.state);
  const applied = await manageExportExecutionHistory(history, { action: 'apply', retentionProfile: currentReference,
    asOf: latest.result.plan.retention!.evaluatedAt, expectedSequence: latest.result.plan.expectedSequence,
    fingerprint: latest.result.plan.fingerprint, confirmed: true }, now + 3, update.state);
  assert.equal(applied.changed, true);
  assert.deepEqual(applied.state.entries.map(item => item.id), [2]);
  assert.equal(applied.state.sequence, 2);
});

test('daily evaluations are dry-run, UTC-day upserted, and compare the previous stored day', () => {
  const profileResult = createProfile(undefined, 'Age and count', { maxAgeDays: 5, maxEntries: 1 }, now - dayMs);
  let history: unknown = appendExportExecutionHistory(undefined, completed, now - 10 * dayMs).state;
  history = appendExportExecutionHistory(history, rejected, now - dayMs).state;
  const firstAt = Date.parse('2026-12-17T02:00:00.000Z');
  const first = evaluateExportRetentionProfiles(history, profileResult.state, undefined, firstAt);
  assert.equal(first.changed, true);
  assert.equal(first.result.day, '2026-12-17');
  assert.equal(first.result.asOf, firstAt);
  assert.equal(first.result.profiles[0]?.removeCount, 1);
  assert.equal(first.result.profiles[0]?.retainedCount, 1);
  assert.deepEqual(first.result.profiles[0]?.byFormat.map(item => [item.format, item.currentCount, item.removeCount,
    item.retainedCount]), [
    ['clash', 1, 1, 0], ['mihomo', 0, 0, 0], ['singbox', 0, 0, 0], ['links', 1, 0, 1], ['base64', 0, 0, 0],
  ]);
  assert.equal(first.result.profiles[0]?.trend, null);
  assert.equal((history as any).entries.length, 2);

  const secondDay = Date.parse('2026-12-18T02:00:00.000Z');
  const moreRecent = appendExportExecutionHistory(history, completed, secondDay - 60_000).state;
  const second = evaluateExportRetentionProfiles(moreRecent, profileResult.state, first.state, secondDay);
  assert.equal(second.result.profiles[0]?.currentCount, 3);
  assert.equal(second.result.profiles[0]?.removeCount, 2);
  assert.deepEqual(second.result.profiles[0]?.trend, { previousDay: '2026-12-17', previousProfileRevision: 1,
    removeCountDelta: 1, retainedCountDelta: 0 });
  const sameDay = evaluateExportRetentionProfiles(moreRecent, profileResult.state, second.state, secondDay + 1000);
  assert.equal(sameDay.state.reports.length, 2);
  assert.equal(sameDay.result.asOf, secondDay + 1000);
  assert.equal(sameDay.result.profiles[0]?.trend?.previousDay, '2026-12-17');
  assert.equal((moreRecent as any).entries.length, 3);
  assert.equal((readExportRetentionEvaluations(sameDay.state, secondDay + 1000).state.reports.at(-1)?.profiles[0]?.removeCount), 2);
});

test('evaluation history is bounded and malformed report state fails closed without overwrite', () => {
  const profiles = createProfile(undefined, 'Daily', { maxEntries: 10 }, now - 40 * dayMs).state;
  let reports: unknown;
  let history: unknown;
  for (let offset = 0; offset < EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays + 6; offset++) {
    const asOf = now - (EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays + 5 - offset) * dayMs;
    history = appendExportExecutionHistory(history, completed, asOf).state;
    reports = evaluateExportRetentionProfiles(history, profiles, reports, asOf).state;
  }
  const read = readExportRetentionEvaluations(reports, now);
  assert.equal(readExportRetentionEvaluations(null, now).degraded, true);
  assert.equal(read.degraded, false);
  assert.equal(read.state.reports.length, EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays);
  assert.equal(read.state.reports[0]?.day, new Date(now - 29 * dayMs).toISOString().slice(0, 10));

  const corrupt = { schema: 'subhub.export-retention-evaluations.v1', version: 1, reports: [{ day: '2026-12-17',
    asOf: now, profiles: [{ profileId: 'retention-1', profileName: 'Daily', profileRevision: 1,
      policy: { maxEntries: 10 }, historySequence: 1, partial: false, currentCount: 1, removeCount: 0,
      retainedCount: 1, throughId: 0, byFormat: [], trend: null, secret: 'not a contract field' }] }] };
  assert.equal(readExportRetentionEvaluations(corrupt, now).degraded, true);
  assert.throws(() => evaluateExportRetentionProfiles(history, profiles, corrupt, now), /存储损坏/);
  assert.equal((corrupt as any).reports[0].profiles[0].secret, 'not a contract field');
  const nullName = structuredClone(readExportRetentionEvaluations(reports, now).state) as any;
  nullName.reports[0].profiles[0].profileName = null;
  assert.equal(readExportRetentionEvaluations(nullName, now).degraded, true);
});

test('evaluation JSON, CSV, and NDJSON projections share a bounded redacted report contract', () => {
  const profiles = createProfile(undefined, '=1+1', { maxEntries: 1 }).state;
  let history: unknown = appendExportExecutionHistory(undefined, completed, now - dayMs).state;
  history = appendExportExecutionHistory(history, rejected, now).state;
  const evaluation = evaluateExportRetentionProfiles(history, profiles, undefined, now);
  const json = exportRetentionEvaluationReport(evaluation.state, { days: 30, format: 'json' }, now);
  const body = JSON.parse(json.text);
  assert.equal(body.schema, 'subhub.export-retention-evaluations.v1');
  assert.equal(body.reports[0].profiles[0].currentCount, 2);
  assert.equal(body.reports[0].profiles[0].removeCount, 1);
  assert.equal(body.reports[0].profiles[0].byFormat.length, 5);
  const ndjson = exportRetentionEvaluationReport(evaluation.state, { days: 30, format: 'ndjson' }, now);
  assert.equal(JSON.parse(ndjson.text).type, 'evaluation');
  const updatedProfiles = updateExportRetentionProfiles(profiles, {
    action: 'update', expectedStateRevision: 1, expectedRevision: 1, id: 'retention-1', name: '=1+1', policy: { maxEntries: 3 },
  }, now + dayMs).state;
  const later = evaluateExportRetentionProfiles(history, updatedProfiles, evaluation.state, now + dayMs);
  const csv = exportRetentionEvaluationReport(later.state, { days: 30, format: 'csv' }, now + dayMs);
  assert.match(csv.text, /"profileId","profileName","profileRevision"/);
  assert.ok(csv.text.includes("\"'=1+1\""));
  assert.ok(csv.text.includes('"-1"'), 'negative numeric deltas remain numeric CSV values');
  assert.match(csv.text, /\[\{""format"":""clash""/);
  for (const text of [json.text, ndjson.text, csv.text]) assert.doesNotMatch(text, /synthetic-only|password|nodeId|subscriptionKey/i);
  assert.throws(() => parseExportRetentionProfileQuery(new URLSearchParams('days=31')));
  assert.throws(() => parseExportRetentionProfileQuery(new URLSearchParams('format=json&format=csv')));
  assert.deepEqual(parseExportRetentionProfileQuery(new URLSearchParams('days=7&format=ndjson')), { days: 7, format: 'ndjson' });
});

test('retention trend projections explain daily deltas, spike thresholds, and anomaly-code changes', () => {
  const profiles = createProfile(undefined, 'Trend policy', { maxEntries: 1 }, Date.parse('2026-12-16T12:00:00.000Z')).state;
  const firstAt = Date.parse('2026-12-17T02:00:00.000Z');
  let history: unknown;
  for (let index = 0; index < 2; index++) history = appendExportExecutionHistory(history, completed, firstAt - dayMs + index).state;
  const first = evaluateExportRetentionProfiles(history, profiles, undefined, firstAt);
  const secondAt = Date.parse('2026-12-18T02:00:00.000Z');
  for (let index = 0; index < 8; index++) history = appendExportExecutionHistory(history, completed, secondAt - dayMs + index).state;
  const second = evaluateExportRetentionProfiles(history, profiles, first.state, secondAt);
  const query = parseExportRetentionEvaluationTrendQuery(new URLSearchParams('profileId=retention-1&days=30'));
  const trend = exportRetentionEvaluationTrends(second.state, query, secondAt);
  const body = JSON.parse(trend.text);
  assert.equal(body.pointCount, 2);
  assert.equal(body.historyTruncated, false);
  assert.deepEqual(body.spikeThreshold, { minimumRemovals: 5, minimumDelta: 5, increasePercent: 50 });
  assert.equal(body.points[1].comparison.previousDay, '2026-12-17');
  assert.equal(body.points[1].comparison.removeCountDelta, 8);
  assert.equal(body.points[1].comparison.requiredSpikeDelta, 5);
  assert.equal(body.points[1].comparison.spike, true);
  assert.deepEqual(body.points[1].anomalyCodes, ['EXPORT_RETENTION_ANOMALY:remove_spike']);
  assert.deepEqual(body.points[1].anomalyCodeChanges, { added: ['EXPORT_RETENTION_ANOMALY:remove_spike'], cleared: [] });
  assert.equal(body.points[1].byFormat.length, 5);
  const csv = exportRetentionEvaluationTrends(second.state, { ...query, format: 'csv' }, secondAt);
  assert.match(csv.text, /requiredSpikeDelta/);
  const ndjson = exportRetentionEvaluationTrends(second.state, { ...query, format: 'ndjson' }, secondAt);
  assert.equal(JSON.parse(ndjson.text.split('\n')[0]!).type, 'metadata');
  assert.equal(JSON.parse(ndjson.text.split('\n')[1]!).type, 'point');
  assert.throws(() => parseExportRetentionEvaluationTrendQuery(new URLSearchParams('profileId=retention-1&days=0')));
  assert.throws(() => parseExportRetentionEvaluationTrendQuery(new URLSearchParams('profileId=retention-1&profileId=retention-1')));
  assert.doesNotMatch(trend.text, /password|subscriptionKey|nodeId|executionHistory/i);
});

test('trend exports report byte-evicted history and reconstruct only the persisted boundary comparison', () => {
  let profiles: unknown;
  for (let index = 0; index < EXPORT_RETENTION_PROFILE_LIMITS.profiles; index++) {
    const current = readExportRetentionProfiles(profiles, now).state;
    profiles = updateExportRetentionProfiles(profiles, { action: 'create', expectedStateRevision: current.revision,
      name: `Profile ${String(index).padStart(2, '0')} ${'x'.repeat(60)}`, policy: { maxEntries: 1 } }, now - 40 * dayMs).state;
  }
  let evaluations: unknown;
  for (let offset = 0; offset < 18; offset++) {
    const asOf = now - (17 - offset) * dayMs;
    evaluations = evaluateExportRetentionProfiles(undefined, profiles, evaluations, asOf).state;
  }
  const retained = readExportRetentionEvaluations(evaluations, now).state;
  assert.ok(retained.reports.length < EXPORT_RETENTION_PROFILE_LIMITS.evaluationDays);
  assert.ok(new TextEncoder().encode(JSON.stringify(retained)).byteLength <= EXPORT_RETENTION_PROFILE_LIMITS.evaluationBytes);
  const trend = JSON.parse(exportRetentionEvaluationTrends(retained, { profileId: 'retention-1', days: 30,
    format: 'json' }, now).text);
  assert.equal(trend.historyTruncated, true);
  assert.equal(trend.points[0].day, retained.reports[0]?.day);
  assert.equal(trend.points[0].comparison.previousDay, retained.reports[0]?.profiles[0]?.trend?.previousDay);
  assert.equal(trend.points[0].comparison.removeCountDelta, 0);
  assert.equal(trend.points[0].comparison.spike, false);
});

test('scheduled evaluation runs once per UTC day and persists no scheduling need without profiles', () => {
  const profiles = createProfile(undefined, 'Daily', { maxEntries: 10 }).state;
  const report = evaluateExportRetentionProfiles(undefined, profiles, undefined, now);
  assert.equal(nextExportRetentionEvaluationAt(profiles, report.state, now), Date.parse('2026-12-18T00:00:00.000Z'));
  assert.equal(nextExportRetentionEvaluationAt(profiles, report.state, Date.parse('2026-12-18T00:00:00.000Z')),
    Date.parse('2026-12-18T00:00:00.000Z'));
  assert.equal(nextExportRetentionEvaluationAt(readExportRetentionProfiles(undefined).state, undefined, now), Infinity);
});

test('scheduled evaluation retries transient failures only after the retry backoff', () => {
  const profiles = createProfile(undefined, 'Daily', { maxEntries: 10 }).state;
  const retryAt = now + 60_000;
  assert.equal(nextExportRetentionEvaluationAt(profiles, undefined, now, retryAt), retryAt);
  assert.equal(nextExportRetentionEvaluationAt(profiles, undefined, retryAt, retryAt), retryAt);
  assert.equal(nextExportRetentionEvaluationAt(profiles, undefined, retryAt + 1, retryAt), retryAt + 1);
});
