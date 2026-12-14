import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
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

function batchFixture(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'subhub-negotiation-batch-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../scripts/verify-negotiation-archive.mjs', import.meta.url));
  const path = join(root, 'PRIVATE_MANIFEST.json');
  const save = (file: string, bytes: Buffer) => {
    writeFileSync(join(root, file), bytes);
    return { file, sha256: checksum(bytes) };
  };
  const execute = (nodeArgs: string[], status: number, manifest: unknown, ...args: string[]) => {
    const body = Buffer.isBuffer(manifest) ? manifest : Buffer.from(JSON.stringify(manifest, null, 2));
    writeFileSync(path, body);
    const result = spawnSync(process.execPath, [...nodeArgs, cli, '--manifest', path, ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.deepEqual(readFileSync(path), body);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE|singbox|PROTOCOL_NOT_NEGOTIATED|[a-f0-9]{64}/i);
    return JSON.parse(result.stdout);
  };
  const run = (status: number, manifest: unknown, ...args: string[]) => execute([], status, manifest, ...args);
  return { root, path, save, run, execute };
}

test('batch CLI can validate a full JSON and NDJSON cursor chain and identify individually valid but incomplete sets', context => {
  const { save, run } = batchFixture(context);
  const first = save('PRIVATE_1.json', download('limit=1'));
  const middle = save('PRIVATE_2.ndjson', download('format=ndjson&limit=1&before=3'));
  const last = save('PRIVATE_3.json', download('limit=1&before=2'));
  const changed = save('PRIVATE_4.json', download('limit=1&before=2&outcome=degraded'));
  const files = [first, middle, last];
  const completed = run(0, { version: 1, files, requireComplete: true });
  assert.equal(completed.ok, true);
  assert.deepEqual(completed.continuity, { ok: true });
  assert.deepEqual(completed.items.map((item: any) => [item.itemNumber, item.format, item.integrity.entries]),
    [[1, 'json', 1], [2, 'ndjson', 1], [3, 'json', 1]]);
  assert.equal(run(0, { version: 1, files: [last, first] }).continuity, null);
  for (const [items, itemNumber, error] of [
    [[first, middle], 2, 'MISSING_NEXT_PAGE'], [[first, last], 2, 'CURSOR_MISMATCH'], [[last], 1, 'CURSOR_MISMATCH'],
    [[first, middle, changed], 3, 'FILTER_MISMATCH'],
  ] as const) {
    const report = run(1, { version: 1, files: items, requireComplete: true });
    assert.equal(report.ok, false);
    assert.equal(report.failed, 0);
    assert.deepEqual(report.continuity, { ok: false, itemNumber, error });
  }
});

test('batch CLI continues after corrupt, missing and oversized pages and separates file errors from integrity failure', context => {
  const { save, run } = batchFixture(context);
  const wrong = { ...save('PRIVATE_wrong.json', download()), sha256: '0'.repeat(64) };
  const malformed = save('PRIVATE_malformed.json', Buffer.from('PRIVATE_DATA'));
  const valid = save('PRIVATE_valid.json', download('before=1'));
  const report = run(1, { version: 1, files: [wrong, malformed, valid], requireComplete: true });
  assert.equal(report.total, 3);
  assert.equal(report.passed, 1);
  assert.equal(report.failed, 2);
  assert.equal(report.items[0].checksumMatches, false);
  assert.equal(report.items[0].integrity.ok, true);
  assert.equal(report.items[1].checksumMatches, true);
  assert.equal(report.items[1].integrity.ok, false);
  assert.equal(report.items[2].ok, true);
  assert.deepEqual(report.continuity, { ok: false, itemNumber: 1, error: 'UNVERIFIED_PAGE' });
  const huge = save('PRIVATE_huge.json', Buffer.alloc(ARCHIVE_DOWNLOAD_MAX_BYTES + 1));
  const mixed = run(2, { version: 1, files: [huge, { ...huge, file: 'PRIVATE_missing.json' }, wrong, valid] });
  assert.equal(mixed.error, 'BATCH_ITEM_ERROR');
  assert.equal(mixed.items[0].error, 'UNREADABLE_OR_OVERSIZED_ARCHIVE');
  assert.equal(mixed.items[1].error, 'UNREADABLE_OR_OVERSIZED_ARCHIVE');
  assert.equal(mixed.items[2].checksumMatches, false);
  assert.equal(mixed.items[3].ok, true);
});

test('batch CLI rejects malformed manifests, aliases, path traversal and linked files without disclosing input', context => {
  const { root, path, save, run } = batchFixture(context);
  const entry = save('PRIVATE_valid.json', download());
  const manifest = { version: 1, files: [entry] };
  for (const extra of [['--input', path], ['--sha256', entry.sha256], ['--manifest', path]]) {
    assert.equal(run(2, manifest, ...extra).error, 'INVALID_ARGUMENTS');
  }
  for (const value of [{ ...manifest, unknown: 0 }, { ...manifest, requireComplete: 1 }, { version: 1, files: [] },
    { version: 1, files: Array(321).fill(entry) }, Buffer.alloc(128 * 1024 + 1), Buffer.from([0xff]),
    Buffer.from(JSON.stringify(manifest).replace('"file":', '"file":"PRIVATE_extra.json","file":'))]) {
    assert.equal(run(2, value).error, 'INVALID_OR_UNREADABLE_MANIFEST');
  }
  const aliases = ['../PRIVATE_valid.json', 'PRIVATE_subdir\\file.json', path, 'C:\\PRIVATE.json', 'PRIVATE_MANIFEST.json',
    'PRIVATE_valid.txt', 'COM1.json', 'PRIVATE_bad.json:PRIVATE.json', 'PRIVATE bad.json'];
  const files = aliases.map(file => ({ file, sha256: entry.sha256 }));
  const linked = save('PRIVATE_linked.json', download());
  linkSync(join(root, linked.file), join(root, 'PRIVATE_hardlink.json'));
  const links = [linked];
  if (process.platform !== 'win32') {
    symlinkSync(join(root, entry.file), join(root, 'PRIVATE_symlink.json'));
    links.push({ ...entry, file: 'PRIVATE_symlink.json' });
  }
  const result = run(2, { version: 1, files: [...files, ...links, { ...entry, sha256: 'bad' }, entry,
    { ...entry, file: entry.file.toUpperCase() }] });
  assert.equal(result.passed, 1);
  assert.ok(result.items.slice(0, aliases.length).every((item: any) => item.error === 'INVALID_MANIFEST_ITEM'));
  assert.ok(result.items.slice(aliases.length, -3).every((item: any) => item.error === 'UNREADABLE_OR_OVERSIZED_ARCHIVE'));
  assert.equal(result.items.at(-3).error, 'INVALID_MANIFEST_ITEM');
  assert.equal(result.items.at(-2).ok, true);
  assert.equal(result.items.at(-1).error, 'INVALID_MANIFEST_ITEM');
});

test('batch checkpoints preserve cursor continuity across process restarts and reuse only successful pages', context => {
  const { root, save, run } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_resume');
  const first = save('PRIVATE_1.json', download('limit=1'));
  const middle = save('PRIVATE_2.ndjson', download('format=ndjson&limit=1&before=3'));
  const last = save('PRIVATE_3.json', download('limit=1&before=2'));
  const manifest = { version: 1, files: [first, middle, last], requireComplete: true };
  assert.deepEqual(run(3, manifest, '--checkpoint', checkpoint, '--max-items', '1'),
    { ok: false, error: 'BATCH_PAUSED', total: 3, completed: 1 });
  assert.doesNotMatch(readFileSync(checkpoint, 'utf8'), /PRIVATE|singbox|degraded|PROTOCOL_NOT_NEGOTIATED/);
  assert.equal(run(3, manifest, '--resume', checkpoint, '--max-items', '1').completed, 2);
  const completed = run(0, manifest, '--resume', checkpoint);
  assert.deepEqual(completed, { ...run(0, manifest), reused: 2 });
  save(first.file, download());
  const changed = run(1, manifest, '--resume', checkpoint);
  assert.equal(changed.reused, 2);
  assert.equal(changed.items[0].checksumMatches, false);
  assert.deepEqual(changed.continuity, { ok: false, itemNumber: 1, error: 'UNVERIFIED_PAGE' });
  save(first.file, download('limit=1'));
  assert.deepEqual(run(0, manifest, '--resume', checkpoint), completed);
  const missing = { ...manifest, files: [first, last] };
  const another = join(root, 'PRIVATE_other');
  run(3, missing, '--checkpoint', another, '--max-items', '1');
  assert.deepEqual(run(1, missing, '--resume', another).continuity, { ok: false, itemNumber: 2, error: 'CURSOR_MISMATCH' });
});

test('batch cancellation finishes the current item and a restart resumes from the last atomic checkpoint', context => {
  const { root, save, execute, run } = batchFixture(context);
  const files = [save('PRIVATE_a.json', download()), save('PRIVATE_b.json', download())];
  const manifest = { version: 1, files };
  for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143], ['writeFailure', 2]] as const) {
    const checkpoint = join(root, `PRIVATE_${signal}`);
    const hook = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if ('${signal}' === 'writeFailure') throw new Error('PRIVATE_ERROR');
        rename(from, to);
        process.emit('${signal}');
      };
      syncBuiltinESMExports();`;
    const result = execute(['--import', `data:text/javascript,${encodeURIComponent(hook)}`], status, manifest, '--checkpoint', checkpoint);
    if (status === 2) assert.deepEqual(result, { ok: false, error: 'CHECKPOINT_WRITE_FAILED', itemNumber: 1 });
    else assert.deepEqual(result, { ok: false, error: 'BATCH_CANCELLED', signal, total: 2, completed: 1 });
    assert.equal(run(0, manifest, '--resume', checkpoint).reused, status === 2 ? 0 : 1);
  }
});

test('batch checkpoints reject conflicting options, existing files, different manifests and damaged state', context => {
  const { root, path, save, run } = batchFixture(context);
  const first = save('PRIVATE_1.json', download());
  const missing = 'PRIVATE_missing.json';
  const manifest = { version: 1, files: [first, { ...first, file: missing }] };
  const checkpoint = join(root, 'PRIVATE_progress');
  for (const args of [['--max-items', '1'], ['--checkpoint', checkpoint, '--resume', checkpoint],
    ['--restart-expired'], ['--checkpoint', checkpoint, '--restart-expired'],
    ['--resume', checkpoint, '--restart-expired', '--restart-expired'],
    ['--resume', checkpoint, '--max-items', '0'], ['--checkpoint', checkpoint, '--max-items', '321']]) {
    assert.equal(run(2, manifest, ...args).error, 'INVALID_ARGUMENTS');
  }
  run(3, manifest, '--checkpoint', checkpoint, '--max-items', '1');
  const original = readFileSync(checkpoint);
  for (const existing of [path, checkpoint, join(root, first.file), join(root, missing)]) {
    assert.equal(run(2, manifest, '--checkpoint', existing).error, 'CHECKPOINT_CREATE_FAILED');
  }
  const stale = 'INVALID_OR_STALE_CHECKPOINT';
  assert.equal(run(2, { ...manifest, requireComplete: true }, '--resume', checkpoint).error, stale);
  assert.deepEqual(readFileSync(checkpoint), original);
  assert.deepEqual(readFileSync(join(root, first.file)), download());
  for (const text of ['{', original.toString().replace('"checked":"1"', '"checked":"11"'), 'x'.repeat(1025)]) {
    writeFileSync(checkpoint, text);
    assert.equal(run(2, manifest, '--resume', checkpoint).error, stale);
  }
  writeFileSync(checkpoint, original);
  linkSync(checkpoint, join(root, 'PRIVATE_alias'));
  assert.equal(run(2, manifest, '--resume', checkpoint).error, stale);
});

const expiresAt = now + 86_400_000;
const clock = (instant: number, hook = '') => ['--import', `data:text/javascript,${encodeURIComponent(`Date.now=()=>${instant};${hook}`)}`];

test('expired checkpoints require explicit restart and reset both cached items and the per-run allowance', context => {
  const { root, save, execute } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_cache');
  const files = [save('PRIVATE_one.json', download('limit=2')), save('PRIVATE_two.ndjson', download('format=ndjson&limit=2&before=2'))];
  const manifest = { version: 1, files, requireComplete: true };
  const resume = ['--resume', checkpoint], restart = [...resume, '--restart-expired'];
  execute(clock(now), 0, manifest, '--checkpoint', checkpoint);
  const original = readFileSync(checkpoint);
  const fresh = execute(clock(expiresAt - 1), 0, manifest, ...restart);
  assert.equal(fresh.reused, 2);
  assert.equal(fresh.restartedExpired, undefined);
  assert.deepEqual(execute(clock(expiresAt), 2, manifest, ...resume),
    { ok: false, error: 'CHECKPOINT_EXPIRED', expiresAt, completed: 2, total: 2 });
  assert.deepEqual(readFileSync(checkpoint), original);
  const paused = execute(clock(expiresAt), 3, manifest, ...restart, '--max-items', '1');
  assert.deepEqual(paused, { ok: false, error: 'BATCH_PAUSED', completed: 1, total: 2, restartedExpired: true });
  const state = JSON.parse(readFileSync(checkpoint, 'utf8'));
  assert.equal(state.createdAt, expiresAt);
  assert.equal(state.checked, '1');
  const completed = execute(clock(expiresAt + 1), 0, manifest, ...resume);
  assert.equal(completed.reused, 1);
  assert.equal(completed.continuity.ok, true);
  const reset = execute(clock(expiresAt + 86_400_000), 0, manifest, ...restart);
  assert.deepEqual(reset, { ...completed, reused: 0, restartedExpired: true });
});

test('restart rejects untrusted or mismatched checkpoints before replacing any file and handles atomic reset failure', context => {
  const { root, save, execute } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_cache');
  const manifest = { version: 1, files: [save('PRIVATE_page.json', download())] };
  const restart = ['--resume', checkpoint, '--restart-expired'];
  execute(clock(now), 0, manifest, '--checkpoint', checkpoint);
  const original = readFileSync(checkpoint);
  const invalid = 'INVALID_OR_STALE_CHECKPOINT';
  assert.equal(execute(clock(now - 1), 2, manifest, ...restart).error, invalid);
  assert.equal(execute(clock(expiresAt), 2, { ...manifest, requireComplete: true }, ...restart).error, invalid);
  const fail = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    fs.renameSync = () => { throw new Error('PRIVATE'); }; syncBuiltinESMExports();`;
  assert.equal(execute(clock(expiresAt, fail), 2, manifest, ...restart).error, 'CHECKPOINT_WRITE_FAILED');
  assert.deepEqual(readFileSync(checkpoint), original);
  const damaged = original.toString().replace('"checked":"1"', '"checked":"0"');
  writeFileSync(checkpoint, damaged);
  assert.equal(execute(clock(expiresAt), 2, manifest, ...restart).error, invalid);
  assert.equal(readFileSync(checkpoint, 'utf8'), damaged);
  writeFileSync(checkpoint, original);
  linkSync(checkpoint, join(root, 'PRIVATE_link'));
  assert.equal(execute(clock(expiresAt), 2, manifest, ...restart).error, invalid);
  assert.deepEqual(readFileSync(checkpoint), original);
});

test('crossing expiry during the last attachment blocks both writes and successful cache reuse', context => {
  const { root, save, execute } = batchFixture(context);
  const manifest = { version: 1, files: [save('PRIVATE_page.json', download())] };
  const expire = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const open = fs.openSync;
    fs.openSync = (path, ...args) => {
      if (String(path).endsWith('PRIVATE_page.json')) Date.now = () => ${expiresAt};
      return open(path, ...args);
    };
    syncBuiltinESMExports();`;
  const checkpoint = join(root, 'PRIVATE_cache');
  const expired = { ok: false, error: 'CHECKPOINT_EXPIRED', expiresAt, completed: 0, total: 1 };
  assert.deepEqual(execute(clock(now, expire), 2, manifest, '--checkpoint', checkpoint), expired);
  assert.equal(JSON.parse(readFileSync(checkpoint, 'utf8')).checked, '');
  execute(clock(now), 0, manifest, '--resume', checkpoint);
  const current = readFileSync(checkpoint);
  assert.deepEqual(execute(clock(expiresAt - 1, expire), 2, manifest, '--resume', checkpoint, '--restart-expired'),
    { ...expired, completed: 1 });
  assert.deepEqual(readFileSync(checkpoint), current);
});
