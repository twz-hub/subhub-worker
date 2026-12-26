import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { auditAttachmentIntegrity, auditExport } from '../src/audit-export';
import { appendChainedAuditEntry, AUDIT_CHAIN_GENESIS, verifyAuditChain, type ChainedAuditEntry } from '../src/audit-chain';
import { appendAuditLog, auditLogPage } from '../src/audit-log';

test('audit export projections select the same filtered evidence without duplicating omitted data', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 200 }, now);
  const input = { ...state, entries: state.entries.map(entry => ({ ...entry, secret: 'PRIVATE' })) };
  const url = new URL('https://panel.invalid/api/audit/export?outcome=failed');
  const original = auditExport(input, url, now);
  url.searchParams.set('scope', 'full');
  assert.deepEqual(auditExport(input, url, now), original);
  const { entries, ...metadata } = JSON.parse(original.text);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 1);
  url.searchParams.set('scope', 'summary');
  const summary = auditExport(input, url, now);
  assert.deepEqual(JSON.parse(summary.text), metadata);
  assert.doesNotMatch(summary.text, /"actor"|"id"|PRIVATE/);
  url.searchParams.set('scope', 'entries');
  const details = JSON.parse(auditExport(input, url, now).text);
  assert.deepEqual(details.entries, entries);
  assert.deepEqual(details.filters, metadata.filters);
  assert.equal(details.count, 1);
  assert.equal(details.completeHistory, false);
  assert.equal('summary' in details, false);
  assert.equal('timeRange' in details, false);
  assert.doesNotMatch(JSON.stringify(details), /PRIVATE/);
});

test('NDJSON projections keep one metadata line and a final newline for both empty and bounded exports', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const entries = Array.from({ length: 205 }, (_, index) => ({ id: index + 1, at: new Date(now).toISOString(),
    action: 'POST /api/settings', status: 200 }));
  for (const scope of ['summary', 'entries', 'full']) {
    for (const outcome of ['success', 'rejected']) {
      const url = new URL(`https://panel.invalid/api/audit/export?scope=${scope}&outcome=${outcome}&format=ndjson`);
      const output = auditExport({ version: 1, entries }, url, now);
      assert.ok(output.text.endsWith('\n'));
      const [metadata, ...rows] = output.text.slice(0, -1).split('\n').map(line => JSON.parse(line));
      assert.equal(metadata.type, 'metadata');
      assert.equal(metadata.count, outcome === 'success' ? 200 : 0);
      assert.equal('summary' in metadata, scope !== 'entries');
      assert.equal(rows.length, scope === 'summary' ? 0 : metadata.count);
      assert.ok(rows.every((row, index) => row.type === 'entry' && row.id === index + 6));
    }
  }
});

test('audit export scope accepts exactly one supported value on the export route only', () => {
  for (const query of ['scope=', 'scope=PRIVATE', 'scope=summary&scope=full', 'scope=entries&scope=entries']) {
    assert.throws(() => auditExport(null, new URL('https://panel.invalid/api/audit/export?' + query)), /^PublicError: 审计导出参数无效$/);
  }
  assert.throws(() => auditLogPage(null, new URL('https://panel.invalid/api/audit?scope=full')), /^PublicError: 审计查询参数无效$/);
});

test('audit proof export emits an offline-verifiable retained chain in JSON, NDJSON and CSV', async () => {
  const now = Date.parse('2026-12-16T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now);
  const chain: ChainedAuditEntry[] = [];
  for (const entry of state.entries) chain.push(await appendChainedAuditEntry(chain, entry));
  const proof = { integrity: 'verified' as const, globalHead: chain.at(-1)!.hash, chainEntries: chain.length,
    expectedRetainedEntries: state.entries.length, entries: chain };

  const json = JSON.parse(auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof'), now, proof).text);
  assert.equal(json.scope, 'retained_admin_audit_chain_proof');
  assert.equal(json.integrity, 'verified');
  assert.equal(json.completeRetainedSet, true);
  assert.equal(json.segment.anchor, AUDIT_CHAIN_GENESIS);
  assert.equal(json.segment.head, proof.globalHead);
  assert.deepEqual(json.entries.map((entry: any) => entry.hash), chain.map(entry => entry.hash));
  assert.equal(await verifyAuditChain(json.entries, json.segment.head, json.segment.anchor), true);
  const edited = structuredClone(json.entries);
  edited[0].status = 403;
  assert.equal(await verifyAuditChain(edited, json.segment.head, json.segment.anchor), false);

  const ndjson = auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof&format=ndjson'), now, proof)
    .text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson.map(row => row.type), ['metadata', 'entry', 'entry']);
  assert.equal(ndjson[0].completeRetainedSet, true);
  assert.equal(ndjson[2].previousHash, chain[1].previousHash);

  const csv = auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof&format=csv'), now, proof);
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  assert.ok(csv.text.startsWith('\uFEFF"record_type","version"'));
  assert.equal((csv.text.match(/"entry"/g) || []).length, 2);
  assert.doesNotMatch(csv.text, /PRIVATE|password|secret/);
});

test('audit proof export marks an invalid chain but rejects malformed evidence and extra selectors', () => {
  const now = Date.parse('2026-12-16T12:00:00.000Z');
  const entry = { id: 1, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200,
    actor: 'admin' as const, outcome: 'success' as const, previousHash: '0'.repeat(64), hash: 'f'.repeat(64) };
  const proof = { integrity: 'invalid' as const, globalHead: 'f'.repeat(64), chainEntries: 2,
    expectedRetainedEntries: 1, entries: [entry] };
  const report = JSON.parse(auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof'), now, proof).text);
  assert.equal(report.integrity, 'invalid');
  assert.equal(report.completeRetainedSet, true);
  assert.throws(() => auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof&outcome=success'), now, proof),
    /^PublicError: 审计证明导出参数无效$/);
  assert.throws(() => auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof'), now,
    { ...proof, entries: [{ ...entry, hash: 'not-a-hash' }] }), /^PublicError: 审计链证据无效$/);
  const brokenLink = JSON.parse(auditExport(null, new URL('https://panel.invalid/api/audit/export?scope=proof'), now,
    { ...proof, globalHead: 'a'.repeat(64), entries: [{ ...entry, previousHash: '1'.repeat(64) }] }).text);
  assert.equal(brokenLink.integrity, 'invalid');
  assert.equal(brokenLink.segment.anchor, '1'.repeat(64));
  assert.equal(brokenLink.globalHead, 'a'.repeat(64));
});

test('audit attachment checksums cover exact UTF-8 bytes including the final NDJSON newline', async () => {
  for (const text of ['', '{"字段":"校准后"}', '{"字段":"校准后"}\n']) {
    assert.deepEqual(await auditAttachmentIntegrity(text), {
      sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text),
    });
  }
});

test('audit export bounds evidence, strips secrets and emits parseable JSON and NDJSON', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/users/delete', status: 403 }, now);
  const input = { ...state, entries: state.entries.map(entry => ({ ...entry, password: 'PRIVATE_PASSWORD' })) };
  const json = JSON.parse(auditExport(input, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(json.count, 2);
  assert.deepEqual(json.summary.longestFailureRunByAction, []);
  assert.deepEqual(json.summary.longestFailureRunElapsedByAction, []);
  assert.deepEqual(json.summary.failureRunOutcomesByAction, []);
  assert.equal(json.completeHistory, false);
  assert.deepEqual(json.timeRange, { from: new Date(now - 1000).toISOString(), through: new Date(now).toISOString() });
  assert.deepEqual(json.timeRangeAgeMs, { oldest: 1000, newest: 0 });
  assert.equal(json.largestGapMs, 1000);
  assert.deepEqual(json.ageDistribution, { underOneHour: 2, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.equal(json.medianAgeMs, 500);
  assert.equal(json.p90AgeMs, 1000);
  assert.deepEqual(json.summary.byOutcome, { success: 1, rejected: 1, failed: 0 });
  assert.deepEqual(json.summary.byStatus, [{ status: 200, count: 1 }, { status: 403, count: 1 }]);
  assert.deepEqual(json.summary.byUtcDay, [{ day: '2026-12-12', count: 2, byOutcome: { success: 1, rejected: 1, failed: 0 } }]);
  assert.deepEqual(json.summary.byAction, [
    { action: 'POST /api/nodes/import', count: 1 },
    { action: 'POST /api/users/delete', count: 1 },
  ]);
  assert.deepEqual(json.summary.byActionOutcome, [
    { action: 'POST /api/nodes/import', success: 1, rejected: 0, failed: 0, total: 1 },
    { action: 'POST /api/users/delete', success: 0, rejected: 1, failed: 0, total: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(json), /PRIVATE_PASSWORD|password/);
  const lines = auditExport(input, new URL('https://panel.invalid/api/audit/export?format=ndjson&since=2026-12-12T12%3A00%3A00.000Z'), now)
    .text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].type, 'metadata');
  assert.equal(lines[1].action, 'POST /api/users/delete');
});

function parseCsvRow(line: string) {
  const values: string[] = [];
  let value = '', quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index++; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { values.push(value); value = ''; }
    else value += character;
  }
  values.push(value);
  assert.equal(quoted, false);
  return values;
}

test('statistics scope exports deterministic action, status, outcome and UTC-day rows', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now);
  const json = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?scope=statistics'), now).text);
  assert.equal(json.count, 3);
  assert.equal('entries' in json, false);
  assert.equal('summary' in json, false);
  assert.deepEqual(json.statistics, [
    { dimension: 'action', action: 'POST /api/restore', count: 1 },
    { dimension: 'action', action: 'POST /api/settings', count: 2 },
    { dimension: 'action_outcome', action: 'POST /api/restore', success: 0, rejected: 1, failed: 0, total: 1 },
    { dimension: 'action_outcome', action: 'POST /api/settings', success: 1, rejected: 0, failed: 1, total: 2 },
    { dimension: 'status', status: 200, count: 1 },
    { dimension: 'status', status: 403, count: 1 },
    { dimension: 'status', status: 500, count: 1 },
    { dimension: 'outcome', outcome: 'success', count: 1 },
    { dimension: 'outcome', outcome: 'rejected', count: 1 },
    { dimension: 'outcome', outcome: 'failed', count: 1 },
    { dimension: 'utc_day', day: '2026-12-12', count: 1, success: 1, rejected: 0, failed: 0 },
    { dimension: 'utc_day', day: '2026-12-13', count: 2, success: 0, rejected: 1, failed: 1 },
  ]);

  const ndjson = auditExport(state,
    new URL('https://panel.invalid/api/audit/export?scope=statistics&format=ndjson'), now).text;
  const ndjsonRows = ndjson.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjsonRows[0].type, 'metadata');
  assert.equal('summary' in ndjsonRows[0], false);
  assert.deepEqual(ndjsonRows.slice(1), json.statistics.map((statistic: object) => ({ type: 'statistic', ...statistic })));

  const csv = auditExport(state,
    new URL('https://panel.invalid/api/audit/export?scope=statistics&format=csv'), now).text;
  const csvRows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(csvRows[0].length, 25);
  assert.equal(csvRows[1][0], 'metadata');
  assert.equal(csvRows[1][8], '');
  const statRows = csvRows.slice(2);
  assert.equal(statRows.length, json.statistics.length);
  assert.ok(statRows.every(row => row[0] === 'statistic' && row.length === csvRows[0].length));
  assert.deepEqual(JSON.parse(JSON.stringify(statRows.map(row => ({ dimension: row[15], action: row[16] || undefined,
    status: row[17] === '' ? undefined : Number(row[17]), outcome: row[18] || undefined, day: row[19] || undefined,
    count: row[20] === '' ? undefined : Number(row[20]), success: row[21] === '' ? undefined : Number(row[21]),
    rejected: row[22] === '' ? undefined : Number(row[22]), failed: row[23] === '' ? undefined : Number(row[23]),
    total: row[24] === '' ? undefined : Number(row[24]) })))), json.statistics);

  const filtered = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?scope=statistics&status=500'), now).text);
  assert.equal(filtered.count, 1);
  assert.deepEqual(filtered.filters, { since: null, action: null, outcome: null, status: 500 });
  assert.deepEqual(filtered.statistics, [
    { dimension: 'action', action: 'POST /api/settings', count: 1 },
    { dimension: 'action_outcome', action: 'POST /api/settings', success: 0, rejected: 0, failed: 1, total: 1 },
    { dimension: 'status', status: 500, count: 1 },
    { dimension: 'outcome', outcome: 'success', count: 0 },
    { dimension: 'outcome', outcome: 'rejected', count: 0 },
    { dimension: 'outcome', outcome: 'failed', count: 1 },
    { dimension: 'utc_day', day: '2026-12-13', count: 1, success: 0, rejected: 0, failed: 1 },
  ]);
});

test('grouped audit statistics aggregate selected evidence consistently across JSON, NDJSON and CSV', () => {
  const now = Date.parse('2026-12-13T01:00:00.000Z');
  const state = { version: 1, entries: [
    { id: 1, at: '2026-12-12T23:58:00.000Z', action: 'POST /api/settings', status: 200 },
    { id: 2, at: '2026-12-12T23:59:00.000Z', action: 'POST /api/settings', status: 500 },
    { id: 3, at: '2026-12-12T23:59:30.000Z', action: 'POST /api/settings', status: 500 },
    { id: 4, at: '2026-12-13T00:00:00.000Z', action: 'POST /api/restore', status: 403 },
    { id: 5, at: '2026-12-13T00:01:00.000Z', action: 'POST /api/settings', status: 503 },
    { id: 6, at: '2026-12-13T00:02:00.000Z', action: 'POST /api/restore', status: 200 },
  ].map(entry => ({ ...entry, password: 'PRIVATE' })) };
  const url = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=day,status,action&idFrom=2&idThrough=5&statusClass=5xx');
  const json = JSON.parse(auditExport(state, url, now).text);
  const statistics = [
    { dimension: 'action_status_day', action: 'POST /api/settings', status: 500, day: '2026-12-12', count: 2 },
    { dimension: 'action_status_day', action: 'POST /api/settings', status: 503, day: '2026-12-13', count: 1 },
  ];
  assert.equal(json.count, 3);
  assert.deepEqual(json.statistics, statistics);
  assert.deepEqual(json.filters, { since: null, action: null, outcome: null, statusClass: '5xx', idFrom: 2, idThrough: 5 });
  assert.equal('summary' in json, false);
  assert.equal('entries' in json, false);
  assert.doesNotMatch(JSON.stringify(json), /PRIVATE|password|"actor"|"id"/);
  url.searchParams.set('groupBy', 'action,day,status');
  assert.deepEqual(JSON.parse(auditExport(state, url, now).text), json);
  url.searchParams.set('format', 'ndjson');
  const lines = auditExport(state, url, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].count, 3);
  assert.deepEqual(lines.slice(1), statistics.map(statistic => ({ type: 'statistic', ...statistic })));
  url.searchParams.set('format', 'csv');
  const csv = auditExport(state, url, now).text;
  const csvRows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.ok(csvRows.every(row => row.length === 25));
  assert.deepEqual(JSON.parse(csvRows[1][7]), json.filters);
  assert.deepEqual(csvRows.slice(2).map(row => ({ dimension: row[15], action: row[16], status: Number(row[17]),
    day: row[19], count: Number(row[20]) })), statistics);
});

test('audit statistics support each single dimension and stable multi-dimension ordering including empty results', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  const state = { version: 1, entries: [
    { id: 4, at: '2026-12-13T00:00:00.000Z', action: 'POST /api/settings', status: 500 },
    { id: 3, at: '2026-12-12T23:59:00.000Z', action: 'POST /api/restore', status: 200 },
    { id: 2, at: '2026-12-12T23:58:00.000Z', action: 'POST /api/settings', status: 500 },
    { id: 1, at: '2026-12-12T23:57:00.000Z', action: 'POST /api/restore', status: 403 },
  ] };
  const expected = {
    action: [{ dimension: 'action', action: 'POST /api/restore', count: 2 },
      { dimension: 'action', action: 'POST /api/settings', count: 2 }],
    status: [{ dimension: 'status', status: 200, count: 1 }, { dimension: 'status', status: 403, count: 1 },
      { dimension: 'status', status: 500, count: 2 }],
    outcome: [{ dimension: 'outcome', outcome: 'failed', count: 2 }, { dimension: 'outcome', outcome: 'rejected', count: 1 },
      { dimension: 'outcome', outcome: 'success', count: 1 }],
    day: [{ dimension: 'day', day: '2026-12-12', count: 3 }, { dimension: 'day', day: '2026-12-13', count: 1 }],
    'outcome,action': [
      { dimension: 'action_outcome', action: 'POST /api/restore', outcome: 'rejected', count: 1 },
      { dimension: 'action_outcome', action: 'POST /api/restore', outcome: 'success', count: 1 },
      { dimension: 'action_outcome', action: 'POST /api/settings', outcome: 'failed', count: 2 },
    ],
  };
  for (const [groupBy, statistics] of Object.entries(expected)) {
    const url = new URL('https://panel.invalid/api/audit/export?scope=statistics');
    url.searchParams.set('groupBy', groupBy);
    const report = JSON.parse(auditExport(state, url, now).text);
    assert.deepEqual(report.statistics, statistics);
    assert.equal(report.statistics.reduce((total: number, row: { count: number }) => total + row.count, 0), 4);
    url.searchParams.set('idFrom', '5');
    const empty = JSON.parse(auditExport(state, url, now).text);
    assert.deepEqual(empty.statistics, []);
    assert.equal(empty.count, 0);
    assert.deepEqual(empty.timeRange, { from: null, through: null });
  }
});

test('hourly audit statistics use UTC buckets across JSON, NDJSON and CSV including empty selections', () => {
  const now = Date.parse('2026-12-13T02:00:00.000Z');
  const state = { version: 1, entries: [
    { id: 1, at: '2026-12-12T23:58:00.000Z', action: 'POST /api/settings', status: 200 },
    { id: 2, at: '2026-12-12T23:59:59.000Z', action: 'POST /api/settings', status: 500 },
    { id: 3, at: '2026-12-13T01:00:00+01:00', action: 'POST /api/restore', status: 403 },
    { id: 4, at: '2026-12-13T00:59:59.000Z', action: 'POST /api/restore', status: 503 },
    { id: 5, at: '2026-12-13T01:10:00.000Z', action: 'POST /api/settings', status: 200 },
  ] };
  const expected = [
    { dimension: 'hour', hour: '2026-12-12T23:00:00.000Z', count: 2 },
    { dimension: 'hour', hour: '2026-12-13T00:00:00.000Z', count: 2 },
    { dimension: 'hour', hour: '2026-12-13T01:00:00.000Z', count: 1 },
  ];
  const url = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=hour');
  const json = JSON.parse(auditExport(state, url, now).text);
  assert.deepEqual(json.statistics, expected);
  assert.equal(json.statistics.reduce((total: number, row: { count: number }) => total + row.count, 0), json.count);

  url.searchParams.set('format', 'ndjson');
  const ndjson = auditExport(state, url, now).text;
  assert.ok(ndjson.endsWith('\n'));
  const lines = ndjson.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].type, 'metadata');
  assert.deepEqual(lines.slice(1), expected.map(statistic => ({ type: 'statistic', ...statistic })));

  url.searchParams.set('format', 'csv');
  const csv = auditExport(state, url, now).text;
  const csvRows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.ok(csvRows.every(row => row.length === 26));
  assert.equal(csvRows[0][25], 'stat_hour');
  assert.equal(csvRows[1][4], '5');
  assert.deepEqual(csvRows.slice(2).map(row => ({ dimension: row[15], count: Number(row[20]), hour: row[25] })),
    expected.map(({ dimension, count, hour }) => ({ dimension, count, hour })));

  url.searchParams.set('groupBy', 'action,hour');
  url.searchParams.set('format', 'json');
  const groupedJson = JSON.parse(auditExport(state, url, now).text);
  assert.deepEqual(groupedJson.statistics.map((row: any) => [row.action, row.hour, row.count]), [
    ['POST /api/restore', '2026-12-13T00:00:00.000Z', 2],
    ['POST /api/settings', '2026-12-12T23:00:00.000Z', 2],
    ['POST /api/settings', '2026-12-13T01:00:00.000Z', 1],
  ]);
  url.searchParams.set('format', 'csv');
  url.searchParams.set('pageSize', '2');
  const pagedCsvRows = auditExport(state, url, now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.ok(pagedCsvRows.every(row => row.length === 27));
  assert.equal(pagedCsvRows[0][25], 'stat_hour');
  assert.equal(pagedCsvRows[0][26], 'pagination');

  url.searchParams.set('idFrom', '99');
  url.searchParams.delete('pageSize');
  for (const format of ['json', 'ndjson', 'csv']) {
    url.searchParams.set('format', format);
    const output = auditExport(state, url, now).text;
    if (format === 'json') {
      const empty = JSON.parse(output);
      assert.equal(empty.count, 0);
      assert.deepEqual(empty.statistics, []);
    } else if (format === 'ndjson') {
      const emptyLines = output.trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(emptyLines.length, 1);
      assert.equal(emptyLines[0].count, 0);
    } else {
      const emptyRows = output.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
      assert.equal(emptyRows.length, 2);
      assert.ok(emptyRows.every(row => row.length === 26));
      assert.equal(emptyRows[1][4], '0');
    }
  }
});

test('audit statistic grouping rejects unsupported, repeated and out-of-scope dimensions', () => {
  for (const groupBy of ['', 'action,', ',action', 'action,action', 'action,status,outcome,day',
    'Action', 'utc_day', 'action, status', 'PRIVATE', 'action|status']) {
    const query = new URLSearchParams({ scope: 'statistics', groupBy });
    assert.throws(() => auditExport(null, new URL(`https://panel.invalid/api/audit/export?${query}`)),
      /^PublicError: 审计导出分组参数无效$/);
  }
  for (const scope of ['full', 'summary', 'entries']) {
    assert.throws(() => auditExport(null, new URL(`https://panel.invalid/api/audit/export?scope=${scope}&groupBy=action`)),
      /^PublicError: 审计导出分组参数无效$/);
  }
  assert.throws(() => auditExport(null,
    new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=action&groupBy=status')),
  /^PublicError: 审计导出分组参数无效$/);
  assert.throws(() => auditLogPage(null, new URL('https://panel.invalid/api/audit?groupBy=action')),
    /^PublicError: 审计查询参数无效$/);
});

test('paged grouped statistics bind their history range and grouping to the continuation cursor', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 3);
  for (const status of [500, 500, 503]) state = appendAuditLog(state, { action: 'POST /api/settings', status }, now - 2);
  const url = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=status&idFrom=2&idThrough=4&pageSize=2');
  const first = JSON.parse(auditExport(state, url, now).text);
  assert.equal(first.count, 2);
  assert.deepEqual(first.statistics, [{ dimension: 'status', status: 500, count: 2 }]);
  assert.equal(first.pagination.hasMore, true);
  const resumedUrl = new URL(url);
  resumedUrl.searchParams.set('cursor', first.pagination.nextCursor);
  const second = JSON.parse(auditExport(state, resumedUrl, now).text);
  assert.equal(second.count, 1);
  assert.deepEqual(second.statistics, [{ dimension: 'status', status: 503, count: 1 }]);
  assert.equal(second.pagination.hasMore, false);
  assert.equal(second.pagination.nextCursor, null);
  for (const [key, value] of [['idFrom', '1'], ['idThrough', '3'], ['groupBy', 'day']]) {
    const changed = new URL(resumedUrl);
    changed.searchParams.set(key, value);
    assert.throws(() => auditExport(state, changed, now), /^PublicError: 审计导出续页游标与查询不匹配$/);
  }
});

test('paged audit exports bind the maximum sequence-gap size to continuation cursors', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  const state = { version: 1, sequence: 10, entries: [2, 4, 9, 10].map(id => ({
    id, at: new Date(now - 20 + id).toISOString(), action: 'POST /api/settings', status: 200,
  })) };
  const firstUrl = new URL('https://panel.invalid/api/audit/export?scope=entries&gap=either&gapMinMissing=1&gapMaxMissing=4&pageSize=1');
  const first = JSON.parse(auditExport(state, firstUrl, now).text);
  assert.deepEqual(first.entries.map((entry: any) => entry.id), [2]);
  assert.ok(first.pagination.nextCursor);
  const resumed = new URL(firstUrl);
  resumed.searchParams.set('cursor', first.pagination.nextCursor);
  resumed.searchParams.set('gapMaxMissing', '3');
  assert.throws(() => auditExport(state, resumed, now), /^PublicError: 审计导出续页游标与查询不匹配$/);
});

test('CSV audit export preserves scoped projections and redacts fixed entry rows', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/nodes/import', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/users/delete', status: 403 }, now);
  const input = { ...state, entries: state.entries.map(entry => ({ ...entry, password: 'PRIVATE_PASSWORD' })) };
  for (const scope of ['full', 'summary', 'entries']) {
    const result = auditExport(input, new URL(`https://panel.invalid/api/audit/export?format=csv&scope=${scope}`), now);
    assert.equal(result.contentType, 'text/csv; charset=utf-8');
    assert.ok(result.text.startsWith('\uFEFF"record_type","version"'));
    assert.ok(result.text.endsWith('\r\n'));
    assert.doesNotMatch(result.text, /PRIVATE_PASSWORD|password/);
    const rows = result.text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
    assert.equal(rows[0][0], 'record_type');
    assert.equal(rows[1][0], 'metadata');
    assert.equal(rows[1][4], '2');
    assert.equal(rows.filter(row => row[0] === 'entry').length, scope === 'summary' ? 0 : 2);
    assert.equal(rows[1][8] === '', scope === 'entries');
  }
});

test('paged audit export returns a bound cursor and resumes the same filtered snapshot', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 3000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/nodes/import', status: 200 }, now);
  const firstUrl = new URL('https://panel.invalid/api/audit/export?format=json&scope=entries&statusClass=2xx&pageSize=2');
  const first = JSON.parse(auditExport(state, firstUrl, now).text);
  assert.equal(first.count, 2);
  assert.deepEqual(first.entries.map((entry: any) => entry.id), [1, 4]);
  assert.equal(first.pagination.snapshotSequence, 4);
  assert.equal(first.pagination.matched, 2);
  assert.equal(first.pagination.hasMore, false);
  assert.equal(first.pagination.nextCursor, null);

  const allUrl = new URL('https://panel.invalid/api/audit/export?format=ndjson&scope=entries&pageSize=2');
  const allFirst = auditExport(state, allUrl, now);
  const metadata = JSON.parse(allFirst.text.split('\n')[0]);
  assert.equal(metadata.pagination.hasMore, true);
  assert.ok(metadata.pagination.nextCursor);
  const secondUrl = new URL(allUrl);
  secondUrl.searchParams.set('cursor', metadata.pagination.nextCursor);
  const secondRows = auditExport(state, secondUrl, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(secondRows.slice(1).map((row: any) => row.id), [3, 4]);
  const secondMetadata = secondRows[0];
  assert.equal(secondMetadata.pagination.afterId, 2);
  assert.equal(secondMetadata.pagination.hasMore, false);
  assert.equal(secondMetadata.pagination.nextCursor, null);
});

test('paged audit export rejects cursor selector changes and snapshot drift', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  const firstUrl = new URL('https://panel.invalid/api/audit/export?scope=entries&pageSize=1');
  const first = JSON.parse(auditExport(state, firstUrl, now).text);
  const cursor = first.pagination.nextCursor;
  assert.ok(cursor);
  const changed = new URL(firstUrl);
  changed.searchParams.set('cursor', cursor);
  changed.searchParams.set('outcome', 'failed');
  assert.throws(() => auditExport(state, changed, now), /^PublicError: 审计导出续页游标与查询不匹配$/);
  const drifted = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now);
  const resumed = new URL(firstUrl);
  resumed.searchParams.set('cursor', cursor);
  assert.throws(() => auditExport(drifted, resumed, now), /^PublicError: 审计导出快照已变化，请重新开始$/);
  const malformed = new URL(firstUrl);
  malformed.searchParams.set('cursor', 'not-a-cursor');
  assert.throws(() => auditExport(state, malformed, now), /^PublicError: 审计导出续页游标无效$/);
});

test('audit exports disclose retained evidence loss instead of implying a complete clean export', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  let complete = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  complete = appendAuditLog(complete, { action: 'POST /api/restore', status: 403 }, now);
  const verified = JSON.parse(auditExport(complete, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(verified.exportEvidence.integrity, 'verified');
  assert.deepEqual(verified.exportEvidence, { integrity: 'verified', expectedSequence: 2,
    retainedRange: { from: 1, through: 2 }, missingRanges: [], rejectedRetainedEntries: 0 });

  const gap = { ...complete, sequence: 4 };
  const partial = JSON.parse(auditExport(gap, new URL('https://panel.invalid/api/audit/export?scope=entries&pageSize=1'), now).text);
  assert.equal(partial.exportEvidence.integrity, 'partial');
  assert.deepEqual(partial.exportEvidence.missingRanges, [{ from: 3, through: 4 }]);
  assert.equal(partial.pagination.partial, true);

  const damaged = { ...complete, entries: [{ ...complete.entries[0], action: 'POST /api/private' }, complete.entries[1]] };
  const damagedExport = JSON.parse(auditExport(damaged, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(damagedExport.exportEvidence.integrity, 'invalid');
  assert.equal(damagedExport.exportEvidence.rejectedRetainedEntries, 1);
  assert.equal(damagedExport.count, 1);
  assert.doesNotMatch(JSON.stringify(damagedExport), /private/);

  const csv = auditExport(gap, new URL('https://panel.invalid/api/audit/export?format=csv'), now).text;
  const rows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.ok(rows.every(row => row.length === rows[0].length));
  assert.equal(rows[0].includes('export_evidence'), true);
  assert.equal(JSON.parse(rows[1][6]).integrity, 'partial');
});

test('audit export evidence rejects impossible dates instead of counting them as expired', () => {
  const now = Date.parse('2026-03-03T12:00:00.000Z');
  const log = { version: 1, sequence: 1, entries: [
    { id: 1, at: '2026-02-30T12:00:00.000Z', action: 'POST /api/settings', status: 200 },
  ] };
  const output = JSON.parse(auditExport(log, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(output.exportEvidence.integrity, 'invalid');
  assert.equal(output.exportEvidence.rejectedRetainedEntries, 1);
  assert.equal(output.count, 0);
});

test('paged CSV exports keep a fixed row width and expose pagination proof', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now);
  const output = auditExport(state, new URL('https://panel.invalid/api/audit/export?format=csv&scope=full&pageSize=1'), now);
  const rows = output.text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(rows[0].length, 26);
  assert.ok(rows.every(row => row.length === rows[0].length));
  assert.equal(rows[1][0], 'metadata');
  assert.match(rows[1][25], /snapshotSequence/);
});

test('audit export summary follows since filter and remains bounded and deterministic', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?since=2026-12-12T12%3A00%3A00.000Z'), now).text);
  assert.equal(result.count, 1);
  assert.deepEqual(result.timeRange, { from: new Date(now).toISOString(), through: new Date(now).toISOString() });
  assert.deepEqual(result.timeRangeAgeMs, { oldest: 0, newest: 0 });
  assert.equal(result.largestGapMs, null);
  assert.deepEqual(result.ageDistribution, { underOneHour: 1, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.deepEqual(result.summary, {
    byAction: [{ action: 'POST /api/restore', count: 1 }],
    byActionOutcome: [{ action: 'POST /api/restore', success: 0, rejected: 0, failed: 1, total: 1 }],
    longestFailureRunByAction: [{ action: 'POST /api/restore', count: 1,
      from: new Date(now).toISOString(), through: new Date(now).toISOString() }],
    longestFailureRunElapsedByAction: [{ action: 'POST /api/restore', count: 1, elapsedMs: 0,
      from: new Date(now).toISOString(), through: new Date(now).toISOString() }],
    failureRunOutcomesByAction: [{ action: 'POST /api/restore', followedBySuccess: 0, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now).toISOString(), through: new Date(now).toISOString() } }],
    byStatus: [{ status: 500, count: 1 }],
    byOutcome: { success: 0, rejected: 0, failed: 1 },
    byUtcDay: [{ day: '2026-12-12', count: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } }],
    longestFailureRun: { count: 1, from: new Date(now).toISOString(), through: new Date(now).toISOString() },
  });
  assert.ok(result.summary.byAction.length <= 200);
});

test('audit export applies exact fixed action and outcome filters to entries and summaries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings&outcome=rejected'), now).text);
  assert.equal(result.count, 1);
  assert.deepEqual(result.filters, { since: null, action: 'POST /api/settings', outcome: 'rejected' });
  assert.deepEqual(result.summary.byOutcome, { success: 0, rejected: 1, failed: 0 });
  assert.deepEqual(result.summary.byStatus, [{ status: 403, count: 1 }]);
  assert.deepEqual(result.summary.byAction, [{ action: 'POST /api/settings', count: 1 }]);
  assert.deepEqual(result.summary.byActionOutcome, [
    { action: 'POST /api/settings', success: 0, rejected: 1, failed: 0, total: 1 },
  ]);
  assert.deepEqual(result.summary.byUtcDay, [{ day: '2026-12-12', count: 1, byOutcome: { success: 0, rejected: 1, failed: 0 } }]);
});

test('audit export daily buckets use UTC dates and deterministic ordering across midnight', () => {
  const now = Date.parse('2026-12-13T00:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, Date.parse('2026-12-12T23:59:59.000Z'));
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, Date.parse('2026-12-13T00:00:00.000Z'));
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.deepEqual(result.summary.byUtcDay, [
    { day: '2026-12-12', count: 1, byOutcome: { success: 1, rejected: 0, failed: 0 } },
    { day: '2026-12-13', count: 1, byOutcome: { success: 0, rejected: 0, failed: 1 } },
  ]);
});

test('audit export can select all retained entries expiring within the next day', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now);
  state.entries[0].at = new Date(now - 5 * 86400000).toISOString();
  state.entries[1].at = new Date(now - 6 * 86400000).toISOString();
  state.entries[2].at = new Date(now - 7 * 86400000 + 1).toISOString();
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export?expiring=24h'), now).text);
  assert.equal(result.count, 2);
  assert.deepEqual(result.filters, { since: null, action: null, outcome: null, expiring: '24h' });
  assert.deepEqual(result.entries.map((entry: any) => entry.id), [2, 3]);
  assert.deepEqual(result.summary.byOutcome, { success: 0, rejected: 1, failed: 1 });
  assert.throws(() => auditExport(state, new URL('https://panel.invalid/api/audit/export?expiring=7d'), now),
    /^PublicError: 审计导出参数无效$/);
});

test('audit export summarizes the longest consecutive failed-operation run within filtered evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now - 5000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 502 }, now - 4000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 3000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 503 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 1000);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.deepEqual(result.summary.longestFailureRun, {
    count: 2, from: new Date(now - 5000).toISOString(), through: new Date(now - 4000).toISOString(),
  });
  assert.deepEqual(result.summary.longestFailureRunByAction, [{ action: 'POST /api/settings', ...result.summary.longestFailureRun }]);
  const ndjson = auditExport(state, new URL('https://panel.invalid/api/audit/export?format=ndjson'), now);
  const metadata = JSON.parse(ndjson.text.split('\n')[0]);
  assert.deepEqual(metadata.summary.failureRunOutcomesByAction, [
    { action: 'POST /api/restore', followedBySuccess: 0, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now - 1000).toISOString(), through: new Date(now - 1000).toISOString() } },
    { action: 'POST /api/settings', followedBySuccess: 1, followedByRejection: 0,
      trailing: { count: 1, from: new Date(now - 2000).toISOString(), through: new Date(now - 2000).toISOString() } },
  ]);
  assert.deepEqual(result.summary.failureRunOutcomesByAction, metadata.summary.failureRunOutcomesByAction.slice(1));
  assert.deepEqual(metadata.summary.longestFailureRunByAction, [
    { action: 'POST /api/restore', count: 1, from: new Date(now - 1000).toISOString(), through: new Date(now - 1000).toISOString() },
    ...result.summary.longestFailureRunByAction,
  ]);
  const empty = JSON.parse(auditExport(null, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(empty.summary.longestFailureRun, null);
});

test('audit export rejects invalid filters without reflecting values', () => {
  for (const query of ['format=xml', 'format=json&format=ndjson', 'since=private', 'since=2026-02-30T00:00:00.000Z',
    'action=POST%20%2Fapi%2Flogin', 'outcome=unknown', 'token=secret']) {
    assert.throws(() => auditExport(null, new URL('https://panel.invalid/api/audit/export?' + query)), /^PublicError: 审计导出参数无效$/);
  }
});

test('audit export uses a null time range when filters select no retained entries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const result = JSON.parse(auditExport(null,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 0);
  assert.deepEqual(result.timeRange, { from: null, through: null });
  assert.deepEqual(result.timeRangeAgeMs, { oldest: null, newest: null });
  assert.equal(result.largestGapMs, null);
  assert.deepEqual(result.ageDistribution, { underOneHour: 0, oneToTwentyFourHours: 0, atLeastTwentyFourHours: 0 });
  assert.equal(result.medianAgeMs, null);
  assert.equal(result.p90AgeMs, null);
});

test('audit export reports the median age of only filtered retained entries', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/restore', status: 403 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 300);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 100);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 2);
  assert.equal(result.medianAgeMs, 200);
  assert.equal(result.p90AgeMs, 300);
});

test('audit export p90 age uses nearest rank over filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 5000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 4000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 3000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 2000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 1000);
  const result = JSON.parse(auditExport(state, new URL(
    'https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings&since=2026-12-12T11%3A59%3A56.000Z'), now).text);
  assert.equal(result.p90AgeMs, 4000);
});

test('audit export summarizes entry ages in fixed buckets over filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now - 30 * 3_600_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now - 2 * 3_600_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 30 * 60_000);
  const result = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.deepEqual(result.ageDistribution, { underOneHour: 1, oneToTwentyFourHours: 1, atLeastTwentyFourHours: 1 });
});

test('audit export reports the largest timestamp gap only within filtered retained evidence', () => {
  const now = Date.parse('2026-12-12T12:00:10.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 10_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 5_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 403 }, now);
  const result = JSON.parse(auditExport(state,
    new URL('https://panel.invalid/api/audit/export?action=POST%20%2Fapi%2Fsettings'), now).text);
  assert.equal(result.count, 2);
  assert.equal(result.largestGapMs, 10_000);
  assert.equal(result.entries.every((entry: { action: string }) => entry.action === 'POST /api/settings'), true);
});

test('audit export retains only the bounded seven-day evidence window', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 8 * 86400000);
  for (let index = 0; index < 205; index++) state = appendAuditLog(state, { action: 'POST /api/settings', status: 200 }, now - 205 + index);
  const exported = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export'), now).text);
  assert.equal(exported.entries.length, 200);
  assert.equal(exported.count, 200);
  assert.equal(exported.entries[0].id, 7);
});

test('grouped report exports can include outcome counts and per-group rates in every format', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 1_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now);
  const jsonUrl = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=action&includeOutcomeRates=true');
  const json = JSON.parse(auditExport(state, jsonUrl, now).text);
  assert.equal(json.includeOutcomeRates, true);
  assert.deepEqual(json.statistics, [
    { dimension: 'action', action: 'POST /api/restore', count: 1, success: 0, rejected: 1, failed: 0, total: 1,
      successRatePercentage: 0, rejectedRatePercentage: 100, failedRatePercentage: 0 },
    { dimension: 'action', action: 'POST /api/settings', count: 2, success: 1, rejected: 0, failed: 1, total: 2,
      successRatePercentage: 50, rejectedRatePercentage: 0, failedRatePercentage: 50 },
  ]);

  const ndjsonUrl = new URL(jsonUrl);
  ndjsonUrl.searchParams.set('format', 'ndjson');
  const lines = auditExport(state, ndjsonUrl, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].includeOutcomeRates, true);
  assert.deepEqual(lines.slice(1).map((line: { type: string; failedRatePercentage: number }) => line),
    json.statistics.map((statistic: object) => ({ type: 'statistic', ...statistic })));

  const csvUrl = new URL(jsonUrl);
  csvUrl.searchParams.set('format', 'csv');
  const rows = auditExport(state, csvUrl, now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(rows.every(row => row.length === rows[0].length), true);
  assert.ok(rows[0].includes('stat_success_rate_percentage'));
  assert.deepEqual(rows.slice(2).map(row => [row[rows[0].indexOf('stat_action')],
    row[rows[0].indexOf('stat_success_rate_percentage')], row[rows[0].indexOf('stat_rejected_rate_percentage')],
    row[rows[0].indexOf('stat_failed_rate_percentage')]]), [
    ['POST /api/restore', '0', '100', '0'], ['POST /api/settings', '50', '0', '50'],
  ]);

  for (const query of ['includeOutcomeRates=true', 'scope=full&includeOutcomeRates=true&groupBy=action',
    'scope=statistics&includeOutcomeRates=yes&groupBy=action', 'scope=statistics&includeOutcomeRates=true&groupBy=outcome']) {
    assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${query}`), now), /审计导出/);
  }
});

test('grouped audit risk reports filter low-volume groups and rank action failure rates consistently', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 7_000);
  state = appendAuditLog(state, { action: 'POST /api/settings', status: 500 }, now - 6_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 5_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 4_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 3_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now - 2_000);
  state = appendAuditLog(state, { action: 'POST /api/nodes/import', status: 200 }, now - 1_000);
  const query = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=action&includeOutcomeRates=true&minGroupCount=2&minFailedRatePercentage=50&rankBy=failedRate&limit=1');
  const json = JSON.parse(auditExport(state, query, now).text);
  assert.deepEqual(json.statistics, [
    { dimension: 'action', action: 'POST /api/restore', count: 4, success: 0, rejected: 1, failed: 3, total: 4,
      successRatePercentage: 0, rejectedRatePercentage: 25, failedRatePercentage: 75 },
  ]);
  assert.deepEqual(json.filters.aggregation, { minGroupCount: 2, minFailedRatePercentage: 50,
    rankBy: 'failedRate', order: 'desc', limit: 1 });

  const ndjsonUrl = new URL(query);
  ndjsonUrl.searchParams.set('format', 'ndjson');
  const lines = auditExport(state, ndjsonUrl, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines[0].filters.aggregation, json.filters.aggregation);
  assert.deepEqual(lines.slice(1).map(({ type: _type, ...row }) => row), json.statistics);

  const csvUrl = new URL(query);
  csvUrl.searchParams.set('format', 'csv');
  const csvRows = auditExport(state, csvUrl, now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(csvRows.every(row => row.length === csvRows[0].length), true);
  const filtersIndex = csvRows[0].indexOf('filters');
  assert.deepEqual(JSON.parse(csvRows[1][filtersIndex]).aggregation, json.filters.aggregation);
  const actionIndex = csvRows[0].indexOf('stat_action');
  assert.deepEqual(csvRows.slice(2).map(row => row[actionIndex]), ['POST /api/restore']);

  for (const suffix of [
    'minFailedRatePercentage=50',
    'scope=statistics&groupBy=outcome&includeOutcomeRates=true&rankBy=failedRate',
    'scope=statistics&groupBy=action&rankBy=failedRate',
    'scope=statistics&groupBy=action&rankBy=count&order=asc&limit=201',
    'scope=statistics&groupBy=action&rankBy=count&pageSize=1',
    'scope=statistics&groupBy=action&minGroupCount=0',
  ]) assert.throws(() => auditExport(state, new URL(`https://panel.invalid/api/audit/export?${suffix}`), now), /审计/);

  const volume = JSON.parse(auditExport(state, new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=action&rankBy=count&order=asc'), now).text);
  assert.deepEqual(volume.statistics.map((row: { action: string }) => row.action),
    ['POST /api/nodes/import', 'POST /api/settings', 'POST /api/restore']);
});

test('grouped audit risk reports reject repeated aggregation selectors in every format', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const state = appendAuditLog(null, { action: 'POST /api/settings', status: 500 }, now);
  const aggregationSelectors = { minGroupCount: '1', minFailedRatePercentage: '0', rankBy: 'count', order: 'desc', limit: '1' };
  for (const format of ['json', 'ndjson', 'csv']) {
    for (const [selector, value] of Object.entries(aggregationSelectors)) {
      for (const repeated of [value, 'invalid']) {
        const query = new URL('https://panel.invalid/api/audit/export');
        query.searchParams.set('format', format);
        query.searchParams.set('scope', 'statistics');
        query.searchParams.set('groupBy', 'action');
        query.searchParams.set('includeOutcomeRates', 'true');
        for (const [key, selectedValue] of Object.entries(aggregationSelectors)) query.searchParams.set(key, selectedValue);
        query.searchParams.append(selector, repeated);
        assert.throws(() => auditExport(state, query, now), /^PublicError: 审计导出结果率参数无效$/);
      }
    }
  }
});

test('paged outcome-rate reports bind their cursor to the exported metrics', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 2_000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 500 }, now - 1_000);
  state = appendAuditLog(state, { action: 'POST /api/nodes/clear', status: 403 }, now);
  const firstUrl = new URL('https://panel.invalid/api/audit/export?scope=statistics&groupBy=action&includeOutcomeRates=true&pageSize=1');
  const first = JSON.parse(auditExport(state, firstUrl, now).text);
  assert.equal(first.statistics.length, 1);
  assert.equal(first.statistics[0].total, 1);
  assert.equal(first.pagination.hasMore, true);
  const nextUrl = new URL(firstUrl);
  nextUrl.searchParams.set('cursor', first.pagination.nextCursor);
  const next = JSON.parse(auditExport(state, nextUrl, now).text);
  assert.equal(next.statistics.length, 1);
  assert.equal(next.statistics[0].total, 1);
  nextUrl.searchParams.set('includeOutcomeRates', 'false');
  assert.throws(() => auditExport(state, nextUrl, now), /游标与查询不匹配/);
});
