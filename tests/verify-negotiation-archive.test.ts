import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES, NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS,
  negotiationAuditArchiveExport, recordNegotiation, type NegotiationReport } from '../src/export-negotiation-audit';
import { ARCHIVE_DOWNLOAD_MAX_BYTES, verifyNegotiationArchive } from '../src/verify-negotiation-archive';

const now = Date.parse('2025-09-13T09:00:00.000Z');
const checksum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const report: NegotiationReport = {
  profileId: 'singbox-1-12', revision: 1, format: 'singbox', source: 'explicit',
  clientRuntimeVerified: false, download: false, strategy: 'omit_unsupported', eligibleCount: 2,
  accepted: { protocols: ['trojan'], networks: ['tcp'] }, rejected: [],
  excluded: [{ id: 'PRIVATE_NODE', codes: ['PROTOCOL_NOT_NEGOTIATED'] }], outcome: 'degraded', nodeIds: ['PRIVATE_SUCCESS'],
};

function download(query = '', count = 3) {
  const entry = recordNegotiation(null, report, now - 86_400_000).entries[0];
  const archive = Array.from({ length: count }, (_, index) => ({ ...entry, id: index + 1, archivedAt: now - count + index + 1 }));
  const state = { version: 1, entries: [], archive };
  return Buffer.from(negotiationAuditArchiveExport(state, new URLSearchParams(query), now).text);
}

test('offline checks verify original archive bytes at export time and distinguish paged, empty and complete downloads', async () => {
  for (const format of ['json', 'ndjson']) {
    for (const [query, entries, hasNextPage] of [
      ['limit=1&profileId=singbox-1-12&outcome=degraded&before=3', 1, true],
      ['archivedSince=2025-09-13T08:59:59.999Z&archivedUntil=2025-09-13T09:00:00.000Z', 2, false],
      ['before=1', 0, false], ['', 3, false],
    ] as const) {
      const bytes = download(`format=${format}&${query}`);
      const sha256 = checksum(bytes);
      const verified = await verifyNegotiationArchive(bytes, sha256.toUpperCase(), now + NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS);
      assert.deepEqual(verified, { ok: true, bytes: bytes.length, format, checksum: { sha256, matches: true },
        integrity: { ok: true, entries, hasNextPage } });
      const mismatch = await verifyNegotiationArchive(bytes, '0'.repeat(64), now);
      assert.equal(mismatch.ok, false);
      assert.equal(mismatch.checksum.matches, false);
      assert.deepEqual(mismatch.integrity, verified.integrity);
    }
    const large = download(`format=${format}`, NEGOTIATION_AUDIT_ARCHIVE_MAX_ENTRIES);
    assert.equal((await verifyNegotiationArchive(large, checksum(large), now)).ok, true);
  }
});

test('a matching checksum cannot excuse invalid metadata, cursors, filters or noncanonical entries', async () => {
  const edits: [(page: any) => void, string][] = [
    [page => page.count++, 'COUNT_MISMATCH'],
    [page => page.scope = 'PRIVATE_SCOPE', 'INVALID_MANIFEST'],
    [page => page.version++, 'INVALID_MANIFEST'],
    [page => page.generatedAt++, 'INVALID_MANIFEST'],
    [page => page.retentionMs++, 'INVALID_MANIFEST'],
    [page => page.filters.before = 3, 'INVALID_ORDER'],
    [page => page.filters.outcome = 'accepted', 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.filters.profileId = 'mihomo-1-18', 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.filters.unknown = 'PRIVATE_QUERY', 'INVALID_FILTERS'],
    [page => page.filters.archivedSince = new Date(now).toISOString(), 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.entries[0].at = now - NEGOTIATION_AUDIT_ARCHIVE_RETENTION_MS, 'INVALID_ENTRY_TIME'],
    [page => page.entries[0].archivedAt = page.entries[0].at - 1, 'INVALID_ENTRY_TIME'],
    [page => page.entries[0].archivedAt++, 'INVALID_ENTRY_TIME'],
    [page => page.entries[1].id = page.entries[0].id, 'DUPLICATE_ID'],
    [page => page.entries.reverse(), 'INVALID_ORDER'],
    [page => page.entries[0].excludedCount = 5, 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.entries[0].nodeReasonCounts[0].count++, 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.entries[0].private = 'PRIVATE_CONTENT', 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.entries[0].nodeReasonCounts[0].code = 'PRIVATE_REASON', 'ENTRY_OR_FILTER_MISMATCH'],
    [page => page.nextBefore = 2, 'INVALID_CURSOR'],
    [page => page.nextBefore = 1, 'INVALID_CURSOR'],
  ];
  for (const [edit, code] of edits) {
    const page = JSON.parse(download().toString());
    edit(page);
    const bytes = Buffer.from(JSON.stringify(page));
    const result = await verifyNegotiationArchive(bytes, checksum(bytes), now);
    assert.equal(result.ok, false, edit.toString());
    assert.equal(result.checksum.matches, true);
    assert.equal(result.integrity.error, code, edit.toString());
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|singbox/);
  }
});

test('archive validation fails closed on malformed UTF-8, duplicate fields, missing lines or a missing NDJSON newline', async () => {
  const ndjson = download('format=ndjson');
  const json = download();
  for (const bytes of [Buffer.from([0xff, 0xfe]), Buffer.alloc(0), json.subarray(0, -1), ndjson.subarray(0, -1),
    Buffer.from(ndjson.toString().replace(/\n[^\n]+\n$/, '\n')),
    Buffer.from(ndjson.toString().replace('"entry"', '"metadata"')),
    Buffer.from(json.toString().replace('"id":3', '"id":2,"id":3')),
    Buffer.from(json.toString().replace('"count":3', '"count":1,"count":3'))]) {
    const result = await verifyNegotiationArchive(bytes, checksum(bytes), now);
    assert.equal(result.checksum.matches, true);
    assert.equal(result.integrity.ok, false);
    assert.equal(result.ok, false);
  }
  await assert.rejects(verifyNegotiationArchive(json, 'bad', now), /INVALID_SHA256/);
  await assert.rejects(verifyNegotiationArchive(Buffer.alloc(ARCHIVE_DOWNLOAD_MAX_BYTES + 1), checksum(json), now), /ARCHIVE_TOO_LARGE/);
});

test('offline CLI verifies on disk, never rewrites a file and returns distinct failure codes without copying input', context => {
  const root = mkdtempSync(join(tmpdir(), 'subhub-negotiation-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../scripts/verify-negotiation-archive.mjs', import.meta.url));
  const file = join(root, 'PRIVATE_FILENAME.ndjson');
  const bytes = download('format=ndjson');
  writeFileSync(file, bytes);
  const run = (status: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, '--input', file, ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE|singbox|PROTOCOL_NOT_NEGOTIATED/);
    return JSON.parse(result.stdout);
  };
  assert.equal(run(0, '--sha256', checksum(bytes)).ok, true);
  assert.equal(run(1, '--sha256', '0'.repeat(64)).checksum.matches, false);
  assert.equal(run(2).error, 'INVALID_ARGUMENTS');
  assert.equal(run(2, '--sha256', checksum(bytes), '--input', file).error, 'INVALID_ARGUMENTS');
  assert.deepEqual(readFileSync(file), bytes);
  const malformed = Buffer.from(bytes.toString().replace('"degraded"', '"PRIVATE_VALUE"'));
  writeFileSync(file, malformed);
  assert.equal(run(1, '--sha256', checksum(malformed)).integrity.entryNumber, 1);
  writeFileSync(file, Buffer.alloc(ARCHIVE_DOWNLOAD_MAX_BYTES + 1));
  assert.equal(run(2, '--sha256', checksum(bytes)).error, 'UNREADABLE_OR_OVERSIZED_ARCHIVE');
});
