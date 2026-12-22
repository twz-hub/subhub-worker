import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NEGOTIATION_AUDIT_MAX_ENTRIES,
  NEGOTIATION_AUDIT_MAX_BYTES,
  NEGOTIATION_AUDIT_RETENTION_MS,
  NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS,
  NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES,
  NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES,
  negotiationAuditArchiveExport,
  negotiationAuditArchiveView,
  negotiationAuditView,
  normalizeNegotiationAudit,
  pruneNegotiationAudit,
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

test('new subscription validation reasons survive audit normalization without node values', () => {
  const state = recordNegotiation(null, report({ excluded: [{ id: 'private-node', codes: ['UDP_FLAG_INVALID', 'REALITY_FIELDS_INVALID'] }] }), now);
  const restored = normalizeNegotiationAudit(JSON.parse(JSON.stringify(state)), now);
  assert.deepEqual(restored.entries[0].nodeReasonCounts,
    [{ code: 'REALITY_FIELDS_INVALID', count: 1 }, { code: 'UDP_FLAG_INVALID', count: 1 }]);
  assert.doesNotMatch(JSON.stringify(restored), /private-node/);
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
  assert.deepEqual(state.archive?.map(item => item.id), [2]);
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

test('negotiation filters intersect source, strategy, download, node ranges, and occurrence time before paging', () => {
  const matching = recordNegotiation(null, report({ source: 'user_agent_signature', strategy: 'strict', download: true,
    eligibleCount: 10, excluded: [{ id: 'one', codes: ['PROTOCOL_NOT_NEGOTIATED'] }], outcome: 'blocked' }), now - 3_600_000).entries[0];
  const wrongDownload = { ...matching, id: 2, download: false, at: now - 3_000_000 };
  const wrongSource = { ...matching, id: 3, source: 'explicit' as const, at: now - 2_500_000 };
  const state = { version: 1, sequence: 3, entries: [matching, wrongDownload, wrongSource] };
  const params = new URLSearchParams({ source: 'user_agent_signature', strategy: 'strict', download: 'true',
    minNodes: '9', maxNodes: '11', minExcluded: '1', maxExcluded: '1',
    since: new Date(now - 4_000_000).toISOString(), until: new Date(now - 2_000_000).toISOString(), limit: '1' });
  const result = negotiationAuditView(state, params, now);
  assert.deepEqual(result.entries.map(entry => entry.id), [1]);
  assert.equal(result.summary.total, 1);
  assert.equal(result.filters.download, true);
  assert.equal('sinceMs' in result.filters, false);
  params.set('before', '1');
  assert.deepEqual(negotiationAuditView(state, params, now).entries, []);
});

test('archive occurrence and archive-time filters are independent and portable in downloaded manifests', () => {
  const template = recordNegotiation(null, report({ source: 'user_agent_signature', strategy: 'strict', download: true,
    eligibleCount: 10, excluded: [{ id: 'one', codes: ['PROTOCOL_NOT_NEGOTIATED'] }], outcome: 'blocked' }), now - 3_600_000).entries[0];
  const entries = [
    { ...template, id: 1, archivedAt: now - 1_800_000 },
    { ...template, id: 2, at: now - 2_000_000, archivedAt: now - 900_000 },
    { ...template, id: 3, archivedAt: now - 3_600_000, download: false },
  ];
  const state = { version: 1, sequence: 3, entries: [], archive: entries };
  const params = new URLSearchParams({ source: 'user_agent_signature', strategy: 'strict', download: 'true',
    minNodes: '9', maxNodes: '11', minExcluded: '1', maxExcluded: '1',
    since: new Date(now - 4_000_000).toISOString(), until: new Date(now - 2_100_000).toISOString(),
    archivedSince: new Date(now - 2_000_000).toISOString(), archivedUntil: new Date(now).toISOString() });
  const page = negotiationAuditArchiveView(state, params, now);
  assert.deepEqual(page.entries.map(entry => entry.id), [1]);
  assert.equal(page.summary.total, 1);
  const downloaded = JSON.parse(negotiationAuditArchiveExport(state, params, now).text);
  assert.deepEqual(downloaded.entries, page.entries);
  assert.equal(downloaded.filters.limit, 320);
  assert.deepEqual({ ...downloaded.filters, limit: page.filters.limit }, page.filters);
  assert.equal(downloaded.filters.download, true);
});

test('retains a bounded newest window and rejects untrusted report dimensions', () => {
  let state = normalizeNegotiationAudit(null, now);
  for (let index = 0; index < NEGOTIATION_AUDIT_MAX_ENTRIES + 12; index++) {
    state = recordNegotiation(state, report({ outcome: index % 2 ? 'accepted' : 'degraded', excluded: [], rejected: [] }), now + index);
  }
  assert.equal(state.entries.length, NEGOTIATION_AUDIT_MAX_ENTRIES);
  assert.equal(state.entries[0].id, 13);
  assert.deepEqual(state.archive?.map(entry => entry.id), Array.from({ length: 12 }, (_, index) => index + 1));
  assert.equal(state.archive?.[0].archivedAt, now + NEGOTIATION_AUDIT_MAX_ENTRIES);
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
  const { archive, ...active } = next;
  assert.ok(Buffer.byteLength(JSON.stringify(active)) <= NEGOTIATION_AUDIT_MAX_BYTES);
  assert.ok(archive?.length);
  assert.equal(archive.length + active.entries.length, 257);
  assert.equal(archive.at(-1)!.id + 1, active.entries[0].id);
  assert.ok(Buffer.byteLength(JSON.stringify(archive)) <= NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES);
  assert.doesNotMatch(JSON.stringify(next), /PRIVATE/);
  assert.equal(next.entries[0].nodeReasonCounts.find(item => item.code === 'PROTOCOL_UNSUPPORTED')?.count, 1);
  assert.equal(negotiationAuditView(next, undefined, now + 1 + NEGOTIATION_AUDIT_RETENTION_MS).summary.total, 0);
});

test('URL query rejects invalid, duplicate or unknown parameters', () => {
  const state = recordNegotiation(null, report(), now);
  for (const query of ['limit=2&limit=3', 'ua=singbox', 'profileId=user-value', 'outcome=', 'limit=101', 'before=1e2',
    'before=9007199254740992', 'before=0', 'limit=']) {
    assert.throws(() => negotiationAuditView(state, new URLSearchParams(query), now), /无效/);
    assert.throws(() => negotiationAuditArchiveView(state, new URLSearchParams(query), now), /无效/);
  }
  for (const query of ['source=invalid', 'strategy=', 'download=1', 'minNodes=501', 'maxExcluded=501',
    'minNodes=4&maxNodes=3', 'minExcluded=4&maxExcluded=3', 'since=2026-12-15',
    `since=${new Date(now + 1).toISOString()}`, `since=${new Date(now).toISOString()}&until=${new Date(now - 1).toISOString()}`,
    'source=explicit&source=explicit']) {
    assert.throws(() => negotiationAuditView(null, new URLSearchParams(query), now), /无效/);
    assert.throws(() => negotiationAuditArchiveView(null, new URLSearchParams(query), now), /无效/);
  }
});

test('moves expired active evidence into a bounded archive and pages it separately', () => {
  let state = recordNegotiation(null, report(), now);
  state = recordNegotiation(state, report({ outcome: 'accepted', excluded: [], rejected: [] }), now + 1);
  const archiveAt = now + NEGOTIATION_AUDIT_RETENTION_MS;
  const pruned = normalizeNegotiationAudit(state, archiveAt);
  assert.equal(pruned.entries.length, 1);
  assert.deepEqual(pruned.archive?.map(item => item.id), [1]);
  const page = negotiationAuditArchiveView(pruned, new URLSearchParams('limit=1'), archiveAt);
  assert.equal(page.scope, 'bounded_export_negotiation_audit_archive');
  assert.deepEqual(page.entries.map(item => [item.id, item.archivedAt]), [[1, archiveAt]]);
  assert.equal(page.summary.total, 1);
  assert.equal(pruneNegotiationAudit(pruned, archiveAt), pruned);
  const expired = pruneNegotiationAudit(pruned, now + NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS);
  assert.deepEqual(expired.archive?.map(entry => entry.id), [2]);
  const cleared = pruneNegotiationAudit(expired, now + NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS + 1);
  assert.deepEqual(cleared, { version: 1, sequence: 2, entries: [] });
  assert.equal(recordNegotiation(cleared, report(), now + NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS + 2).entries[0].id, 3);
});

test('archive enforces count and byte caps independently, keeping the newest sanitized evidence', () => {
  const small = recordNegotiation(null, report({ excluded: [], rejected: [], outcome: 'accepted' }), now).entries[0];
  const large = recordNegotiation(null, report(), now).entries[0];
  for (const template of [small, large]) {
    const archive = Array.from({ length: 600 }, (_, index) => ({ ...template, id: index + 1, archivedAt: now, raw: 'PRIVATE' }));
    const state = normalizeNegotiationAudit({ version: 1, entries: [], archive }, now);
    assert.equal(state.sequence, 600);
    assert.equal(state.archive?.at(-1)?.id, 600);
    const retained = state.archive!.length;
    if (template === small) assert.equal(retained, NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES);
    else assert.ok(retained > 0 && retained < NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES);
    assert.equal(state.archive![0].id, 601 - retained);
    assert.ok(Buffer.byteLength(JSON.stringify(state.archive)) <= NEGOTIATION_AUDIT_ARCHIVE_MAX_BYTES);
    assert.doesNotMatch(JSON.stringify(state.archive), /PRIVATE/);
    assert.deepEqual(normalizeNegotiationAudit(JSON.parse(JSON.stringify(state)), now), state);
  }
});

test('archive rejects invalid timestamps, resolves duplicates and keeps aggregate counts stable across cursors', () => {
  const entry = recordNegotiation(null, report(), now).entries[0];
  const old = { ...entry, at: now - NEGOTIATION_AUDIT_RETENTION_MS, archivedAt: now };
  const state = normalizeNegotiationAudit({ version: 1, entries: [entry], archive: [old,
    { ...old, id: 2 }, { ...old, id: 2 }, { ...old, id: 3, outcome: 'blocked' }, { ...old, id: 4 },
    { ...old, id: 5, archivedAt: old.at - 1 }, { ...old, id: 6, archivedAt: now + 1 },
    { ...old, id: 7, profileId: 'mihomo-1-18', format: 'mihomo' },
  ] }, now);
  assert.deepEqual(state.archive?.map(item => item.id), [2, 3, 4, 7]);
  const params = new URLSearchParams('profileId=singbox-1-12&outcome=degraded&limit=1');
  const page = negotiationAuditArchiveView(state, params, now);
  assert.equal(page.summary.total, 2);
  assert.equal(page.nextBefore, 4);
  params.set('before', String(page.nextBefore));
  const older = negotiationAuditArchiveView(state, params, now);
  assert.deepEqual(older.entries.map(item => item.id), [2]);
  assert.equal(older.nextBefore, null);
  assert.deepEqual(older.summary, page.summary);
});

test('JSON, NDJSON and CSV downloads include the full retained archive by default and omit active records', () => {
  const entry = recordNegotiation(null, report({ outcome: 'accepted', excluded: [], rejected: [] }), now).entries[0];
  const archive = Array.from({ length: 160 }, (_, index) => ({ ...entry, id: index + 1, archivedAt: now }));
  const state = { version: 1, entries: [{ ...entry, id: 161 }], archive };
  const json = negotiationAuditArchiveExport(state, new URLSearchParams(), now);
  assert.equal(json.contentType, 'application/json');
  assert.equal(json.filename, 'subhub-negotiation-archive.json');
  const { entries, ...manifest } = JSON.parse(json.text);
  assert.equal(manifest.count, archive.length);
  assert.equal(manifest.nextBefore, null);
  assert.deepEqual(entries, archive.slice().reverse());
  const params = new URLSearchParams('format=ndjson');
  const ndjson = negotiationAuditArchiveExport(state, params, now);
  assert.equal(params.get('format'), 'ndjson');
  assert.equal(ndjson.contentType, 'application/x-ndjson');
  assert.equal(ndjson.filename, 'subhub-negotiation-archive.ndjson');
  assert.ok(ndjson.text.endsWith('\n'));
  const [header, ...rows] = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(header, { type: 'metadata', ...manifest });
  assert.deepEqual(rows, archive.slice().reverse().map(item => ({ type: 'entry', ...item })));
  const csv = negotiationAuditArchiveExport(state, new URLSearchParams('format=csv'), now);
  assert.equal(csv.contentType, 'text/csv');
  assert.equal(csv.filename, 'subhub-negotiation-archive.csv');
  assert.ok(csv.text.startsWith('\uFEFF"record_type"'));
  const csvLines = csv.text.slice(1).trimEnd().split('\r\n');
  assert.equal(csvLines.length, archive.length + 2);
  assert.match(csvLines[1], /^"metadata"/);
  assert.match(csvLines[2], /^"entry"/);
});

test('archive export applies both filters before the exclusive cursor and emits metadata for an empty page', () => {
  const entry = { ...recordNegotiation(null, report(), now).entries[0], archivedAt: now };
  const state = { version: 1, entries: [], archive: [entry, { ...entry, id: 2, outcome: 'blocked' },
    { ...entry, id: 3 }, { ...entry, id: 4, format: 'mihomo', profileId: 'mihomo-1-18' }] };
  const params = new URLSearchParams('format=json&profileId=singbox-1-12&outcome=degraded&limit=1');
  for (const [id, next] of [[3, 3], [1, null]]) {
    const page = JSON.parse(negotiationAuditArchiveExport(state, params, now).text);
    assert.deepEqual(page.entries, [{ ...entry, id }]);
    assert.equal(page.count, 1);
    assert.equal(page.nextBefore, next);
    params.set('before', String(id));
  }
  params.set('format', 'ndjson');
  const empty = JSON.parse(negotiationAuditArchiveExport(state, params, now).text);
  assert.equal(empty.type, 'metadata');
  assert.equal(empty.count, 0);
  assert.equal(empty.nextBefore, null);
});

test('archive export enforces expiry at the negotiation timestamp and rebuilds records from allowed fields', () => {
  const entry = recordNegotiation(null, report(), now).entries[0];
  const cutoff = now - NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS;
  const retained = { ...entry, at: cutoff + 1, archivedAt: now };
  const state = { version: 1, entries: [], archive: [{ ...retained, userAgent: 'PRIVATE_UA', nodeIds: ['PRIVATE_ID'],
    nodeReasonCounts: [...entry.nodeReasonCounts, { code: 'PRIVATE_CODE', count: 1 }],
    capabilityReasonCounts: [{ reason: 'PRIVATE_REASON', count: 1 }, ...entry.capabilityReasonCounts] },
    { ...retained, id: 2, at: cutoff }] };
  const exported = negotiationAuditArchiveExport(state, new URLSearchParams(), now);
  assert.deepEqual(JSON.parse(exported.text).entries, [retained]);
  assert.doesNotMatch(exported.text, /PRIVATE/);
  assert.doesNotMatch(negotiationAuditArchiveExport(state, new URLSearchParams('format=ndjson'), now).text, /PRIVATE/);
});

test('archive export rejects duplicate, unknown and malformed format or selection parameters', () => {
  for (const query of ['format=', 'format=xml', 'format=JSON', 'format=json&format=json', 'format=json&format=ndjson',
    'limit=101', 'before=1e2', 'profileId=unknown', 'outcome=unknown', 'outcome=accepted&outcome=blocked', 'raw=1']) {
    assert.throws(() => negotiationAuditArchiveExport(null, new URLSearchParams(query), now), /无效/);
  }
});

test('archive query and download share inclusive migration times independent of negotiation time and page boundaries', () => {
  const entry = recordNegotiation(null, report(), now - NEGOTIATION_AUDIT_RETENTION_MS).entries[0];
  const state = { version: 1, entries: [], archive: [now - 3, now - 2, now - 1, now].map((archivedAt, index) =>
    ({ ...entry, id: index + 1, archivedAt })) };
  const archivedSince = new Date(now - 2).toISOString();
  const archivedUntil = new Date(now - 1).toISOString();
  const params = new URLSearchParams({ archivedSince, archivedUntil, limit: '1' });
  const first = negotiationAuditArchiveView(state, params, now);
  assert.equal(first.summary.total, 2);
  assert.equal(first.nextBefore, 3);
  assert.equal(first.entries[0].archivedAt, now - 1);
  const download = () => JSON.parse(negotiationAuditArchiveExport(state, params, now).text);
  assert.deepEqual(download().entries, first.entries);
  assert.deepEqual(download().filters, first.filters);
  params.set('before', '3');
  assert.deepEqual(download().entries.map((row: any) => row.id), [2]);
  assert.throws(() => negotiationAuditView(state, params, now), /无效/);
  for (const query of [`archivedSince=${archivedUntil}&archivedUntil=${archivedSince}`, 'archivedSince=2026-12-01',
    'archivedUntil=2026-11-31T00:00:00.000Z', `archivedUntil=${new Date(now + 1).toISOString()}`,
    `archivedSince=${archivedSince}&archivedSince=${archivedSince}`]) {
    assert.throws(() => negotiationAuditArchiveExport(state, new URLSearchParams(query), now), /无效/);
    assert.throws(() => negotiationAuditArchiveView(state, new URLSearchParams(query), now), /无效/);
  }
});
