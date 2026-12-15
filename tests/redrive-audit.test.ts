import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIT_RETENTION_MS } from '../src/audit-log';
import { appendRedriveAudit, redactionEvent, redriveAuditPage, redriveAuditQuery, resolutionEvent } from '../src/redrive-audit';
import { previewRedriveDigest } from '../src/redrive-digest';
import { normalizeRedriveSubscriptions, planRedriveMerge, updateRedriveSubscriptions } from '../src/redrive-subscriptions';
import { PublicError } from '../src/util';

const now = Date.parse('2026-12-15T12:00:00Z');
const base = { action: 'preview_template', template: null };
const query = (search = 'history=redaction') => redriveAuditQuery(new URLSearchParams(search));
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
