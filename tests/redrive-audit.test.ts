import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIT_RETENTION_MS } from '../src/audit-log';
import { appendRedriveAudit, redactionEvent, redriveAuditDownload, redriveAuditPage, redriveAuditQuery,
  redriveConflictStats, resolutionEvent } from '../src/redrive-audit';
import { previewRedriveDigest } from '../src/redrive-digest';
import { normalizeRedriveSubscriptions, planRedriveMerge, updateRedriveSubscriptions } from '../src/redrive-subscriptions';
import { PublicError } from '../src/util';

const now = Date.parse('2026-12-15T12:00:00Z');
const base = { action: 'preview_template', template: null };
const query = (search = 'history=redaction', nowMs = now) => redriveAuditQuery(new URLSearchParams(search), nowMs);
const preview = previewRedriveDigest(base, now);

test('the rule audit records an allowlisted decision instead of raw input or rendered template data', () => {
  const input = { action: 'validate_template', template: {}, redaction: 'custom',
    redactionRules: { hide: ['delta', 'id'], minimumSamples: 17, aliasPrefix: 'PRIVATE' } };
  const invalidTemplate = previewRedriveDigest(input, now);
  const event = redactionEvent(input, invalidTemplate);
  assert.deepEqual(event, { history: 'redaction', action: 'validate_template', outcome: 'fallback', source: 'sample',
    rule: { level: 'custom', hide: ['id', 'delta'], minimumSamples: 17, customAlias: true } });
  const state = appendRedriveAudit(undefined, event, now);
  const restarted = JSON.parse(JSON.stringify(state));
  assert.deepEqual(redriveAuditPage(restarted, query(), now).entries, [{ id: 1, at: now, ...event }]);
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE|variablePreview|aliasPrefix|successes|daily/);
  assert.equal(redactionEvent({ ...input, redactionRules: {} }).rule, null);
  assert.equal(redactionEvent(base).outcome, 'rejected');
  const strict = redactionEvent(base, preview);
  assert.equal(strict.outcome, 'previewed');
  assert.equal(strict.rule?.level, 'strict');
});

test('bounded journals paginate retained entries without changing the source state and expire at seven days', () => {
  const event = redactionEvent(base, preview);
  let state = appendRedriveAudit(undefined, event, now - 1000);
  for (let count = 1; count < 80; count++) state = appendRedriveAudit(state, event, now - 1000 + count);
  const snapshot = structuredClone(state);
  assert.equal(state.sequence, 80);
  assert.equal(state.entries.length, 64);
  assert.equal(state.entries[0].id, 17);
  const first = redriveAuditPage(state, query('history=redaction&limit=2'), now);
  assert.deepEqual(first.entries.map(entry => entry.id), [80, 79]);
  assert.equal(first.nextBefore, 79);
  const rest = redriveAuditPage(state, query('history=redaction&before=79'), now);
  assert.deepEqual(rest.entries.map(entry => entry.id), Array.from({ length: 62 }, (_, index) => 78 - index));
  assert.equal(rest.nextBefore, null);
  assert.deepEqual(redriveAuditPage(state, query(), now + AUDIT_RETENTION_MS).entries, []);
  assert.deepEqual(state, snapshot);
  const next = appendRedriveAudit(state, event, now + AUDIT_RETENTION_MS);
  assert.equal(next.sequence, 81);
  assert.equal(next.entries.length, 1);
});

test('history queries reject ambiguous pagination, unknown filters, cross-history selectors and duplicate parameters', () => {
  for (const search of ['', 'history=none', 'history=redaction&history=redaction', 'history=resolutions&format=csv',
    'history=redaction&limit=0', 'history=redaction&limit=65', 'history=redaction&limit=01', 'history=redaction&before=0',
    'history=redaction&before=9007199254740992', 'history=redaction&before=Infinity', 'history=redaction&level=private',
    'history=resolutions&level=custom', 'history=redaction&planVersion=' + 'a'.repeat(64), 'history=resolutions&planVersion=no',
    'history=resolutions&view=stats&format=json', 'history=resolutions&view=stats&before=2', 'history=resolutions&view=stats&limit=1',
    'history=redaction&view=stats', 'history=redaction&outcome=applied', 'history=resolutions&outcome=rejected',
    'history=redaction&field=sourceId', 'history=resolutions&field=unknown', 'history=resolutions&blocker=unknown',
    'history=redaction&format=json&snapshot=invalid', 'history=redaction&snapshot=' + 'a'.repeat(64),
    'history=redaction&since=2026-12-15', 'history=redaction&since=2026-12-14T01:00:00.000Z&until=2026-12-14T00:00:00.000Z',
    'history=redaction&limit=2&unknown=1', 'history=redaction&format=jsonl&format=jsonl']) {
    assert.throws(() => query(search), PublicError);
  }
});

test('journal reads revalidate rules and project known fields without returning injected data', () => {
  const event = redactionEvent(base, preview);
  const state = appendRedriveAudit(undefined, event, now);
  const snapshot = structuredClone(state) as any;
  snapshot.entries[0].injected = 'PRIVATE';
  snapshot.entries[0].rule.aliasPrefix = 'PRIVATE';
  assert.deepEqual(redriveAuditPage(snapshot, query(), now).entries, state.entries);
  for (const patch of [{ outcome: 'unknown' }, { source: 'PRIVATE' }, { at: now + 1 }, { id: 0 },
    { rule: { ...event.rule, customAlias: true } }, { rule: { ...event.rule, hide: ['id', 'id'] } },
    { rule: { ...event.rule, minimumSamples: 5 } }, { rule: null }, { action: 'set_template' },
    { history: 'resolutions' }]) {
    const raw = { ...snapshot, entries: [{ ...snapshot.entries[0], ...patch }] };
    assert.deepEqual(redriveAuditPage(raw, query(), now).entries, []);
  }
  assert.deepEqual(redriveAuditPage({ version: 2, entries: snapshot.entries }, query(), now).entries, []);
  assert.throws(() => appendRedriveAudit({ ...state, sequence: Number.MAX_SAFE_INTEGER }, event, now), /sequence exhausted/);
});

test('resolution records explain applied and stale decisions without retaining subscription or source identifiers', async () => {
  const policy = { action: 'subscribe', id: 'PRIVATE_PRIMARY', cadence: 'daily', minSuccessPercent: 80 };
  let state = updateRedriveSubscriptions(normalizeRedriveSubscriptions(undefined, now), policy, now);
  state = updateRedriveSubscriptions(state, { ...policy, id: 'PRIVATE_COPY', mergeMinutes: 10 }, now);
  const previewInput = { action: 'preview_merge', ids: [policy.id, 'PRIVATE_COPY'], keep: policy.id };
  const { plan } = await planRedriveMerge(state, previewInput, now);
  const input = { ...previewInput, action: 'resolve_merge', expectedVersion: plan.version, confirmed: true };
  const applied = await planRedriveMerge(state, input, now);
  const event = resolutionEvent(applied);
  assert.equal(event.outcome, 'applied');
  assert.deepEqual(event.fields, ['mergeMinutes']);
  assert.equal(event.applied?.mergeMinutes, 10);
  assert.equal(event.planVersion, plan.version);
  const journal = appendRedriveAudit(undefined, event, now);
  const stale = await planRedriveMerge(applied.next!, input, now);
  const recorded = appendRedriveAudit(journal, resolutionEvent(stale), now + 1);
  const search = `history=resolutions&planVersion=${plan.version}`;
  const page = redriveAuditPage(JSON.parse(JSON.stringify(recorded)), query(search), now + 1);
  assert.deepEqual(page.entries, journal.entries);
  assert.doesNotMatch(JSON.stringify(recorded), /PRIVATE|keepRulesOf|sourceId|expectedVersion|reports/);
  const current = redriveAuditPage(recorded, query('history=resolutions'), now + 1);
  assert.deepEqual(current.entries.map(row => row.history === 'resolutions' && row.outcome), ['stale', 'applied']);
  const invalid = { ...recorded, entries: [{ ...journal.entries[0], applied: { ...event.applied, pending: 0, nextPushAt: now } }] };
  assert.deepEqual(redriveAuditPage(invalid, query('history=resolutions'), now).entries, []);
});

test('resolution statistics aggregate the complete retained window and honor UTC filters', async () => {
  const policy = { action: 'subscribe', id: 'one', cadence: 'daily', minSuccessPercent: 80 };
  let state = updateRedriveSubscriptions(normalizeRedriveSubscriptions(undefined, now), policy, now);
  state = updateRedriveSubscriptions(state, { ...policy, id: 'two', mergeMinutes: 10 }, now);
  const { plan } = await planRedriveMerge(state, { action: 'preview_merge', ids: ['one', 'two'], keep: 'one' }, now);
  const applied = await planRedriveMerge(state, { action: 'resolve_merge', ids: ['one', 'two'], keep: 'one',
    expectedVersion: plan.version, confirmed: true }, now);
  const stale = await planRedriveMerge(applied.next!, { action: 'resolve_merge', ids: ['one', 'two'], keep: 'one',
    expectedVersion: plan.version, confirmed: true }, now + 1);
  let journal = appendRedriveAudit(undefined, resolutionEvent(applied), now);
  journal = appendRedriveAudit(journal, resolutionEvent(stale), now + 1);
  const page = redriveAuditPage(journal, query('history=resolutions&view=stats', now + 1), now + 1);
  const stats = redriveConflictStats(page);
  assert.deepEqual({ attempts: stats.attempts, applied: stats.applied, stale: stats.stale, blocked: stats.blocked,
    distinctPlans: stats.distinctPlans, repeatAttempts: stats.repeatAttempts },
    { attempts: 2, applied: 1, stale: 1, blocked: 0, distinctPlans: 2, repeatAttempts: 0 });
  assert.equal(stats.byField[0].field, 'mergeMinutes');
  const bound = new Date(now + 1).toISOString();
  const search = `history=resolutions&since=${bound}&until=${bound}`;
  const filtered = redriveAuditPage(journal, query(search, now + 1), now + 1);
  assert.deepEqual(filtered.entries.map(entry => entry.id), [2]);
  assert.throws(() => query(search, now), PublicError);
  assert.deepEqual(stats.byBlocker, [{ blocker: 'selection_changed', attempts: 1, applied: 0, blocked: 0, stale: 1 }]);
  assert.deepEqual(stats.byPlan.map(item => item.planVersion), [stale.plan.version, plan.version]);
});

test('statistics count retries and multi-field conflicts once per attempt within the retention cap', () => {
  const event = { history: 'resolutions' as const, outcome: 'blocked' as const, planVersion: 'b'.repeat(64), selected: 2,
    fields: ['sourceId', 'cadence'] as const, blockedBy: ['scope_mismatch', 'schedule_mismatch'] as const, applied: null };
  const entries = Array.from({ length: 68 }, (_, index) => ({ ...event, id: index + 1,
    at: index < 52 ? now - 86_400_000 : now }));
  const state = { version: 1, sequence: entries.length, entries };
  const report = (filter = '') => redriveConflictStats(redriveAuditPage(state,
    query('history=resolutions&view=stats' + filter), now));
  const stats = report('&field=cadence&blocker=scope_mismatch&outcome=blocked');
  assert.equal(stats.attempts, 64);
  assert.equal(stats.withFieldConflicts, 64);
  assert.equal(stats.distinctPlans, 1);
  assert.equal(stats.repeatAttempts, 63);
  assert.deepEqual(stats.byUtcDay.map(row => [row.day, row.blocked]), [['2026-12-14', 48], ['2026-12-15', 16]]);
  assert.deepEqual(stats.byBlocker.map(row => row.blocked), [64, 64]);
  assert.deepEqual(stats.byField.map(row => row.blocked), [64, 64]);
  assert.deepEqual(stats.byPlan, [{ planVersion: event.planVersion, attempts: 64, blocked: 64, applied: 0,
    stale: 0, latestId: 68, latestOutcome: 'blocked' }]);
  assert.equal(report('&since=2026-12-15T00:00:00.000Z').attempts, 16);
  for (const filter of ['&blocker=policy_history', '&field=reports', '&outcome=stale']) {
    assert.deepEqual(report(filter).byPlan, []);
  }
  assert.throws(() => redriveConflictStats(redriveAuditPage(state, query('history=resolutions&limit=1'), now)), PublicError);
});

test('paged redaction downloads pin filtered evidence across format changes and reject expiry or changed selection', async () => {
  const event = redactionEvent(base, preview);
  const first = appendRedriveAudit(undefined, event, now - AUDIT_RETENTION_MS + 1);
  const state = appendRedriveAudit(first, event, now);
  const page = await redriveAuditDownload(state, query('history=redaction&level=strict&format=json&limit=1'), now);
  assert.ok(page);
  const body = JSON.parse(page.text);
  assert.deepEqual(body.entries, state.entries.slice(1));
  assert.equal(body.filters.level, 'strict');
  assert.equal(body.matched, 2);
  assert.equal(body.nextBefore, 2);
  assert.equal(body.snapshot, page.snapshot);
  const cursor = `history=redaction&format=jsonl&before=${page.nextBefore}&snapshot=${page.snapshot}`;
  const next = query(cursor + '&level=strict');
  const remaining = await redriveAuditDownload(structuredClone(state), next, now);
  assert.equal(remaining?.nextBefore, null);
  assert.equal(remaining?.text, JSON.stringify(first.entries[0]) + '\n');
  assert.equal(await redriveAuditDownload(state, query(cursor), now), null);
  assert.equal(await redriveAuditDownload(state, next, now + 1), null);
  const edited = structuredClone(state);
  edited.entries[1].at--;
  assert.equal(await redriveAuditDownload(edited, next, now), null);
  const unrelated = appendRedriveAudit(state, redactionEvent({ ...base, redaction: 'none' }, preview), now);
  assert.deepEqual(await redriveAuditDownload(unrelated, next, now), remaining);
});

test('redaction CSV exports only normalized rule columns and distinguishes invalid rules from zero thresholds', async () => {
  const input = { ...base, redaction: 'custom', redactionRules: { hide: ['through', 'id'], aliasPrefix: 'PRIVATE' } };
  const first = appendRedriveAudit(undefined, redactionEvent(input, previewRedriveDigest(input, now)), now);
  const state = appendRedriveAudit(first, redactionEvent({ ...input, redactionRules: null }), now);
  const raw = { ...state, entries: state.entries.map(row => ({ ...row, secret: 'PRIVATE' })) };
  const request = 'history=redaction&format=csv';
  const file = await redriveAuditDownload(raw, query(request), now);
  assert.equal(file?.filename, 'redrive-redaction.csv');
  const [header, rejected, valid, end] = file!.text.split('\r\n');
  assert.equal(end, '');
  assert.match(header, /"level","hidden_fields","minimum_samples","custom_alias"$/);
  assert.match(rejected, /"rejected","","","","",""$/);
  assert.match(valid, /"previewed","sample","custom","id\|through","0","true"$/);
  assert.doesNotMatch(file!.text, /PRIVATE|aliasPrefix|previewData/);
  const empty = await redriveAuditDownload(raw, query(request + '&outcome=valid'), now);
  assert.equal(empty?.text, header + '\r\n');
});
