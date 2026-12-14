import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NEGOTIATION_AUDIT_MAX_ENTRIES,
  NEGOTIATION_AUDIT_MAX_BYTES,
  NEGOTIATION_AUDIT_RETENTION_MS,
  negotiationAuditView,
  normalizeNegotiationAudit,
  recordNegotiation,
  type NegotiationReport,
} from '../src/export-negotiation-audit';

const now = Date.parse('2026-12-15T12:00:00.000Z');

function report(overrides: Partial<NegotiationReport> = {}): NegotiationReport {
  return {
    profileId: 'singbox-1-12', revision: 1, format: 'singbox', source: 'explicit',
    clientRuntimeVerified: false, download: false, strategy: 'omit_unsupported', eligibleCount: 3,
    accepted: { protocols: ['trojan'], networks: ['tcp'] },
    rejected: [{ protocol: 'anytls', reason: 'OUTSIDE_CLIENT_PROFILE' },
      { network: 'xhttp', reason: 'CLIENT_TRANSPORT_REVIEW' }],
    excluded: [{ id: 'node-1', codes: ['AUTHENTICATION_FIELD_EMPTY', 'ROUND_TRIP_CHANGED'] },
      { id: 'node-2', codes: ['PROTOCOL_NOT_NEGOTIATED'] }],
    outcome: 'degraded', nodeIds: ['node-3'], ...overrides,
  };
}

test('records only bounded, fixed audit dimensions and separates reason classes', () => {
  const state = recordNegotiation(null, report(), now);
  assert.equal(state.version, 1);
  assert.equal(state.sequence, 1);
  assert.deepEqual(state.entries[0], {
    id: 1, at: now, profileId: 'singbox-1-12', revision: 1, format: 'singbox', source: 'explicit',
    download: false, strategy: 'omit_unsupported', outcome: 'degraded', nodeCount: 3, excludedCount: 2,
    nodeReasonCounts: [
      { code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 },
      { code: 'PROTOCOL_NOT_NEGOTIATED', count: 1 },
      { code: 'ROUND_TRIP_CHANGED', count: 1 },
    ],
    capabilityReasonCounts: [
      { reason: 'CLIENT_TRANSPORT_REVIEW', count: 1 },
      { reason: 'OUTSIDE_CLIENT_PROFILE', count: 1 },
    ],
  });
  const serialized = JSON.stringify(state);
  for (const secret of ['node-1', 'node-2', 'node-3', 'anytls', 'xhttp']) assert.equal(serialized.includes(secret), false);
});

test('accepted and blocked records do not inflate degraded reason counts', () => {
  let state = recordNegotiation(null, report({ outcome: 'accepted', excluded: [], rejected: [], nodeIds: ['n'] }), now);
  state = recordNegotiation(state, report({ outcome: 'blocked', strategy: 'strict' }), now + 1000);
  state = recordNegotiation(state, report({ outcome: 'degraded' }), now + 2000);
  const view = negotiationAuditView(state, undefined, now + 2000);
  assert.deepEqual(view.summary, {
    total: 3, accepted: 1, degraded: 1, blocked: 1,
    degradedNodeReasons: [
      { code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 },
      { code: 'PROTOCOL_NOT_NEGOTIATED', count: 1 },
      { code: 'ROUND_TRIP_CHANGED', count: 1 },
    ],
    degradedCapabilityReasons: [
      { reason: 'CLIENT_TRANSPORT_REVIEW', count: 1 },
      { reason: 'OUTSIDE_CLIENT_PROFILE', count: 1 },
    ],
    blockedNodeReasons: [
      { code: 'AUTHENTICATION_FIELD_EMPTY', count: 1 },
      { code: 'PROTOCOL_NOT_NEGOTIATED', count: 1 },
      { code: 'ROUND_TRIP_CHANGED', count: 1 },
    ],
    blockedCapabilityReasons: [
      { reason: 'CLIENT_TRANSPORT_REVIEW', count: 1 },
      { reason: 'OUTSIDE_CLIENT_PROFILE', count: 1 },
    ],
  });
});

test('normalization drops malformed, stale, future and duplicate records', () => {
  const entry = recordNegotiation(null, report({ strategy: 'strict', outcome: 'accepted', excluded: [], rejected: [] }), now).entries[0];
  const state = normalizeNegotiationAudit({ version: 1, sequence: 88, entries: [
    entry, { ...entry, outcome: 'blocked' },
    { ...entry, id: 2, at: now - NEGOTIATION_AUDIT_RETENTION_MS },
    { ...entry, id: 3, at: now + 1 },
    { ...entry, id: 4, profileId: 'unknown-profile' },
    { ...entry, id: 5, download: 'PRIVATE' },
  ] }, now);
  assert.equal(state.sequence, 88);
  assert.deepEqual(state.entries, [entry]);
});

test('query supports profile, outcome, bounded pages and before cursor', () => {
  let state = recordNegotiation(null, report({ profileId: 'singbox-1-12' }), now);
  state = recordNegotiation(state, report({ profileId: 'mihomo-1-18', format: 'mihomo' }), now + 1);
  state = recordNegotiation(state, report({ profileId: 'singbox-1-12' }), now + 2);
  const params = new URLSearchParams('profileId=singbox-1-12&outcome=degraded&limit=1');
  const page = negotiationAuditView(state, params, now + 2);
  assert.deepEqual(page.entries.map(entry => entry.id), [3]);
  assert.equal(page.nextBefore, 3);
  params.set('before', String(page.nextBefore));
  const older = negotiationAuditView(state, params, now + 2);
  assert.deepEqual(older.entries.map(entry => entry.id), [1]);
  assert.equal(older.nextBefore, null);
  assert.equal(older.summary.total, 2);
  assert.deepEqual(older.summary, page.summary);
});

test('retains a bounded newest window and rejects untrusted report dimensions', () => {
  let state = normalizeNegotiationAudit(null, now);
  for (let index = 0; index < NEGOTIATION_AUDIT_MAX_ENTRIES + 12; index++) {
    state = recordNegotiation(state, report({ outcome: index % 2 ? 'accepted' : 'degraded', excluded: [], rejected: [] }), now + index);
  }
  assert.equal(state.entries.length, NEGOTIATION_AUDIT_MAX_ENTRIES);
  assert.equal(state.entries[0].id, 13);
  const before = state;
  const invalid = recordNegotiation(state, report({ profileId: 'arbitrary-user-value' }), now + NEGOTIATION_AUDIT_MAX_ENTRIES + 12);
  assert.deepEqual(invalid, before);
});

test('large audit entries keep the newest evidence within the storage budget and normalize away secrets', () => {
  const input = report({ excluded: [{ id: 'PRIVATE', codes: ['PROTOCOL_UNSUPPORTED', 'PROTOCOL_UNSUPPORTED',
    'CLIENT_PROTOCOL_REVIEW', 'FIELDS_NOT_ENCODABLE', 'NETWORK_NOT_NEGOTIATED', 'PRIVATE'] }] });
  const entry = recordNegotiation(null, input, now).entries[0];
  const entries = Array.from({ length: 256 }, (_, index) => ({ ...entry, id: index + 1, raw: 'PRIVATE',
    nodeReasonCounts: [...entry.nodeReasonCounts, { code: 'PRIVATE', count: 1 }] }));
  const restored = normalizeNegotiationAudit({ version: 1, sequence: 256, entries }, now);
  const next = recordNegotiation(restored, input, now + 1);
  assert.ok(next.entries.length < 256);
  assert.equal(next.entries.at(-1)?.id, 257);
  assert.ok(Buffer.byteLength(JSON.stringify(next)) <= NEGOTIATION_AUDIT_MAX_BYTES);
  assert.doesNotMatch(JSON.stringify(next), /PRIVATE/);
  assert.equal(next.entries[0].nodeReasonCounts.find(item => item.code === 'PROTOCOL_UNSUPPORTED')?.count, 1);
  assert.equal(negotiationAuditView(next, undefined, now + 1 + NEGOTIATION_AUDIT_RETENTION_MS).summary.total, 0);
});

test('URL query rejects invalid, duplicate or unknown parameters', () => {
  const state = recordNegotiation(null, report(), now);
  for (const query of ['limit=2&limit=3', 'ua=singbox', 'profileId=user-value', 'outcome=', 'limit=101', 'before=1e2',
    'before=9007199254740992', 'before=0', 'limit=']) {
    assert.throws(() => negotiationAuditView(state, new URLSearchParams(query), now), /无效/);
  }
});
