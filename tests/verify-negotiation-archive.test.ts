import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
      ['profileId=singbox-1-12&outcome=degraded&source=explicit&strategy=omit_unsupported&download=false&minNodes=2&maxNodes=2&minExcluded=1&maxExcluded=1&since=2025-09-12T09:00:00.000Z&until=2025-09-13T09:00:00.000Z&archivedSince=2025-09-13T08:59:59.999Z&archivedUntil=2025-09-13T09:00:00.000Z', 2, false],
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
  assert.equal(run(2, '--sha256', checksum(bytes), '--progress-every', '1').error, 'INVALID_ARGUMENTS');
  assert.equal(run(2, '--sha256', checksum(bytes), '--subscribe', file).error, 'INVALID_ARGUMENTS');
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
  const events: { event: string; mode: string; total: number | null; processed: number; reused: number;
    reverified: number; failed: number; saved: number | null; reason?: string }[] = [];
  const execute = (nodeArgs: string[], status: number, manifest: unknown, ...args: string[]) => {
    const body = Buffer.isBuffer(manifest) ? manifest : Buffer.from(JSON.stringify(manifest, null, 2));
    writeFileSync(path, body);
    const result = spawnSync(process.execPath, [...nodeArgs, cli, '--manifest', path, ...args], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.deepEqual(readFileSync(path), body);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE|singbox|PROTOCOL_NOT_NEGOTIATED|[a-f0-9]{64}/i);
    events.length = 0;
    if (result.stderr) {
      assert.ok(args.includes('--progress-every') || args.includes('--subscribe'));
      for (const line of result.stderr.trimEnd().split('\n')) events.push(JSON.parse(line));
    }
    return JSON.parse(result.stdout);
  };
  const run = (status: number, manifest: unknown, ...args: string[]) => execute([], status, manifest, ...args);
  return { root, path, save, run, execute, events };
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
  const { root, save, execute, run, events } = batchFixture(context);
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
    const result = execute(['--import', `data:text/javascript,${encodeURIComponent(hook)}`], status, manifest,
      '--checkpoint', checkpoint, '--progress-every', '1');
    if (status === 2) assert.deepEqual(result, { ok: false, error: 'CHECKPOINT_WRITE_FAILED', itemNumber: 1 });
    else assert.deepEqual(result, { ok: false, error: 'BATCH_CANCELLED', signal, total: 2, completed: 1 });
    assert.deepEqual(events.map(event => [event.event, event.processed, event.saved]), status === 2
      ? [['started', 0, 0], ['failed', 0, 0]] : [['started', 0, 0], ['progress', 1, 1], ['cancelled', 1, 1]]);
    assert.equal(events.at(-1)!.reason, result.error);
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
  const { root, save, execute, events } = batchFixture(context);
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
  assert.deepEqual(execute(clock(expiresAt - 1, expire), 2, manifest, '--resume', checkpoint, '--restart-expired', '--progress-every', '1'),
    { ...expired, completed: 1 });
  assert.deepEqual(events.at(-1), { event: 'failed', mode: 'resume', reason: 'CHECKPOINT_EXPIRED', total: 1,
    processed: 0, reused: 0, reverified: 0, failed: 0, saved: 1 });
  assert.deepEqual(readFileSync(checkpoint), current);
});

test('opt-in progress distinguishes fresh items, resume checks, changed attachments and expiry resets', context => {
  const { root, save, execute, events } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_progress');
  const files = Array.from({ length: 4 }, (_, index) => save(`PRIVATE_${index}.json`, download()));
  const manifest = { version: 1, files };
  const resume = ['--resume', checkpoint, '--restart-expired', '--progress-every', '1'];
  const progress = () => events.map(event => [event.event, event.processed, event.saved, event.reused, event.reverified, event.failed]);
  const plain = execute(clock(now), 0, manifest);
  assert.deepEqual(events, []);
  const paused = execute(clock(now), 3, manifest, '--checkpoint', checkpoint, '--max-items', '3', '--progress-every', '2');
  assert.deepEqual(paused, { ok: false, error: 'BATCH_PAUSED', total: 4, completed: 3 });
  assert.deepEqual(progress(), [['started', 0, 0, 0, 0, 0], ['progress', 2, 2, 0, 0, 0], ['paused', 3, 3, 0, 0, 0]]);
  assert.equal(events.at(-1)!.reason, 'BATCH_PAUSED');
  save(files[1].file, Buffer.from('PRIVATE_BROKEN'));
  const changed = execute(clock(now + 1), 1, manifest, ...resume);
  assert.equal(changed.failed, 1);
  assert.equal(changed.reused, 2);
  assert.deepEqual(progress(), [['started', 0, 3, 0, 0, 0], ['progress', 1, 3, 1, 0, 0], ['progress', 2, 3, 1, 1, 1],
    ['progress', 3, 3, 2, 1, 1], ['failed', 4, 4, 2, 1, 1]]);
  assert.equal(events.at(-1)!.reason, 'BATCH_VERIFICATION_FAILED');
  assert.ok(events.every(event => event.mode === 'resume'));
  save(files[1].file, download());
  assert.deepEqual(execute(clock(expiresAt), 3, manifest, ...resume, '--max-items', '1'),
    { ok: false, error: 'BATCH_PAUSED', total: 4, completed: 1, restartedExpired: true });
  assert.deepEqual(progress(), [['started', 0, 0, 0, 0, 0], ['progress', 1, 1, 0, 1, 0], ['paused', 1, 1, 0, 1, 0]]);
  assert.ok(events.every(event => event.mode === 'restart_expired'));
  assert.deepEqual(execute(clock(expiresAt + 1), 0, manifest, ...resume), { ...plain, reused: 1 });
  assert.deepEqual(events.at(-1), { event: 'completed', mode: 'resume', total: 4, processed: 4, saved: 4,
    reused: 1, reverified: 0, failed: 0 });
});

test('progress validates intervals and reports only fixed failure codes even for unreadable inputs and cursor gaps', context => {
  const { root, save, run, events } = batchFixture(context);
  const entry = save('PRIVATE_gap.json', download('limit=1'));
  const manifest = { version: 1, files: [entry], requireComplete: true };
  for (const interval of ['01', '1.5', '0', '321', 'PRIVATE']) {
    assert.equal(run(2, manifest, '--progress-every', interval).error, 'INVALID_ARGUMENTS');
    assert.deepEqual(events, []);
  }
  const args = ['--progress-every', '320'];
  assert.equal(run(2, manifest, ...args, ...args).error, 'INVALID_ARGUMENTS');
  run(2, Buffer.from('PRIVATE_MANIFEST'), ...args);
  assert.deepEqual(events, [{ event: 'failed', mode: 'batch', total: null, processed: 0, saved: null,
    reused: 0, reverified: 0, failed: 0, reason: 'INVALID_OR_UNREADABLE_MANIFEST' }]);
  const invalid = save('PRIVATE_state.json', Buffer.from('PRIVATE_CORRUPT'));
  run(2, manifest, '--resume', join(root, invalid.file), '--restart-expired', ...args);
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, 'INVALID_OR_STALE_CHECKPOINT');
  const plain = run(1, manifest);
  assert.deepEqual(run(1, manifest, ...args), plain);
  assert.deepEqual(events.at(-1), { event: 'failed', mode: 'batch', total: 1, processed: 1, saved: null,
    reused: 0, reverified: 0, failed: 0, reason: 'MISSING_NEXT_PAGE' });
  rmSync(join(root, entry.file));
  run(2, manifest, ...args);
  assert.equal(events.at(-1)!.reason, 'BATCH_ITEM_ERROR');
  assert.equal(events.at(-1)!.failed, 1);
});

test('broken progress output does not interrupt verification or affect the final report', context => {
  const { save, run, execute } = batchFixture(context);
  const manifest = { version: 1, files: [save('PRIVATE_page.json', download())] };
  const plain = run(0, manifest);
  const hook = `process.stderr.write=()=>{throw new Error('PRIVATE_STDERR')}`;
  assert.deepEqual(execute(clock(now, hook), 0, manifest, '--progress-every', '1'), plain);
});

test('a reusable subscription selects full rechecks including the last item and suppresses cache hits and initial work', context => {
  const { root, save, execute, events } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_cache');
  const subscription = join(root, 'PRIVATE_sub.json');
  const settings = JSON.stringify({ version: 1, modes: ['resume', 'restart_expired'],
    events: ['reverified', 'failed', 'paused', 'completed'] }, null, 2);
  writeFileSync(subscription, settings);
  const args = ['--subscribe', subscription];
  const resume = [...args, '--resume', checkpoint, '--restart-expired'];
  const files = Array.from({ length: 2 }, (_, index) => save(`PRIVATE_${index}.json`, download()));
  const manifest = { version: 1, files };
  const plain = execute(clock(now), 0, manifest);
  assert.deepEqual(execute(clock(now), 0, manifest, '--checkpoint', checkpoint, ...args), { ...plain, reused: 0 });
  assert.deepEqual(events, []);
  assert.deepEqual(execute(clock(now + 1), 0, manifest, ...resume), { ...plain, reused: 2 });
  assert.deepEqual(events.map(event => event.event), ['completed']);
  save(files[1].file, Buffer.from('PRIVATE_BROKEN'));
  assert.equal(execute(clock(now + 2), 1, manifest, ...resume).failed, 1);
  assert.deepEqual(events, [
    { event: 'reverified', mode: 'resume', processed: 2, total: 2, saved: 2, reverified: 1, reused: 1, failed: 1,
      reason: 'ITEM_VERIFICATION_FAILED' },
    { event: 'failed', mode: 'resume', processed: 2, total: 2, saved: 2, reverified: 1, reused: 1, failed: 1,
      reason: 'BATCH_VERIFICATION_FAILED' },
  ]);
  save(files[1].file, download());
  assert.deepEqual(execute(clock(now + 3), 0, manifest, ...resume), { ...plain, reused: 1 });
  assert.deepEqual(events.map(event => [event.event, event.reverified, event.failed, event.reason]),
    [['reverified', 1, 0, undefined], ['completed', 1, 0, undefined]]);
  assert.deepEqual(execute(clock(expiresAt), 3, manifest, ...resume, '--max-items', '1'),
    { ok: false, error: 'BATCH_PAUSED', total: 2, completed: 1, restartedExpired: true });
  assert.deepEqual(events.map(event => [event.event, event.mode, event.reverified, event.saved]),
    [['reverified', 'restart_expired', 1, 1], ['paused', 'restart_expired', 1, 1]]);
  assert.deepEqual(execute(clock(expiresAt + 1), 0, manifest, ...resume), { ...plain, reused: 1 });
  assert.deepEqual(events.map(event => [event.event, event.reverified]), [['completed', 0]]);
  assert.equal(readFileSync(subscription, 'utf8'), settings);
});

test('subscriptions apply notification intervals and keep progress stream faults independent of verification', context => {
  const { root, save, run, execute, events } = batchFixture(context);
  const files = Array.from({ length: 5 }, (_, index) => save(`PRIVATE_${index}.json`, download()));
  const manifest = { version: 1, files };
  const subscription = join(root, 'PRIVATE_sub.json');
  writeFileSync(subscription, JSON.stringify({ version: 1, events: ['started', 'progress', 'failed'], progressEvery: 2 }));
  const args = ['--subscribe', subscription];
  const plain = run(0, manifest);
  assert.deepEqual(run(0, manifest, ...args), plain);
  assert.deepEqual(events.map(event => [event.event, event.processed]), [['started', 0], ['progress', 2], ['progress', 4]]);
  const hook = `process.stderr.write=()=>{throw new Error('PRIVATE_STDERR')}`;
  assert.deepEqual(execute(clock(now, hook), 0, manifest, ...args), plain);
  assert.deepEqual(events, []);
  run(2, Buffer.from('PRIVATE_MANIFEST'), ...args);
  assert.deepEqual(events.map(event => [event.event, event.reason]), [['failed', 'INVALID_OR_UNREADABLE_MANIFEST']]);
});

test('multiple notification subscriptions union matching intervals and events without widening other modes', context => {
  const { root, save, run, events } = batchFixture(context);
  const files = Array.from({ length: 7 }, (_, index) => save(`PRIVATE_${index}.json`, download()));
  const manifest = { version: 1, files };
  const args = [
    { events: ['started', 'progress', 'completed'], modes: ['batch', 'checkpoint'], progressEvery: 2 },
    { events: ['started', 'progress', 'completed'], modes: ['batch'], progressEvery: 3 },
    { events: ['progress', 'reverified', 'failed'], modes: ['resume'], progressEvery: 4 },
    { events: ['reverified', 'failed'] },
  ].map((fields, index) => {
    const path = join(root, `PRIVATE_sub_${index}.json`);
    writeFileSync(path, JSON.stringify({ version: 1, ...fields }));
    return ['--subscribe', path];
  });
  const plain = run(0, manifest);
  assert.deepEqual(run(0, manifest, ...args.flat()), plain);
  assert.deepEqual(events.map(row => [row.event, row.processed]), [
    ['started', 0], ['progress', 2], ['progress', 3], ['progress', 4], ['progress', 6], ['completed', 7],
  ]);
  const snapshot = [...events];
  assert.deepEqual(run(0, manifest, ...[...args].reverse().flat()), plain);
  assert.deepEqual(events, snapshot);
  const checkpoint = join(root, 'PRIVATE_checkpoint');
  run(0, manifest, '--checkpoint', checkpoint, ...args.flat());
  assert.deepEqual(events.map(row => row.processed), [0, 2, 4, 6, 7]);
  save(files[3].file, Buffer.from('PRIVATE_BROKEN'));
  run(1, manifest, '--resume', checkpoint, ...args.flat());
  assert.deepEqual(events.map(row => [row.event, row.mode, row.processed, row.reverified, row.failed]), [
    ['reverified', 'resume', 4, 1, 1], ['progress', 'resume', 4, 1, 1], ['failed', 'resume', 7, 1, 1],
  ]);
  assert.equal(events[0].reason, 'ITEM_VERIFICATION_FAILED');
});

test('subscription conflict policies resolve intervals per mode or reject before opening any checkpoint', context => {
  const { root, save, run, events } = batchFixture(context);
  const manifest = { version: 1, files: Array.from({ length: 7 }, (_, index) => save(`PRIVATE_${index}.json`, download())) };
  const settings = [2, 3, 1].map((progressEvery, index) => {
    const path = join(root, `PRIVATE_conflict_${index}.json`);
    const modes = index === 2 ? ['resume'] : ['batch', 'checkpoint'];
    writeFileSync(path, JSON.stringify({ version: 1, events: ['started', 'progress', 'completed'], modes, progressEvery }));
    return ['--subscribe', path];
  });
  const args = settings.flat();
  const plain = run(0, manifest);
  const expected = { union: [0, 2, 3, 4, 6, 7], fastest: [0, 2, 4, 6, 7], slowest: [0, 3, 6, 7] };
  for (const [policy, processed] of Object.entries(expected)) {
    assert.deepEqual(run(0, manifest, ...args, '--progress-conflict', policy), plain);
    assert.deepEqual(events.map(event => event.processed), processed);
  }
  const checkpoint = join(root, 'PRIVATE_checkpoint');
  const rejected = run(2, manifest, ...args, '--checkpoint', checkpoint, '--progress-conflict', 'reject');
  assert.equal(rejected.error, 'SUBSCRIPTION_INTERVAL_CONFLICT');
  assert.equal(existsSync(checkpoint), false);
  assert.deepEqual(events, []);
  assert.deepEqual(run(0, manifest, ...settings[0], ...settings[2], '--progress-conflict', 'reject'), plain);
  assert.deepEqual(events.map(event => event.processed), expected.fastest);
  for (const invalid of [[...settings[0], '--progress-conflict', 'union'], [...args, '--progress-conflict', 'unknown'],
    [...args, '--progress-conflict', 'fastest', '--progress-conflict', 'reject']]) {
    assert.equal(run(2, manifest, ...invalid).error, 'INVALID_ARGUMENTS');
    assert.deepEqual(events, []);
  }
});

test('subscription merges validate every input before opening a checkpoint or emitting any event', context => {
  const { root, save, execute, events } = batchFixture(context);
  const files = [save('PRIVATE_page.json', download())];
  const manifest = { version: 1, files };
  const checkpoint = join(root, 'PRIVATE_state');
  const args = Array.from({ length: 9 }, (_, index) => {
    const path = join(root, `PRIVATE_${index}.json`);
    writeFileSync(path, JSON.stringify({ version: 1, events: ['started', 'completed', 'failed'] }));
    return ['--subscribe', path];
  });
  const eight = args.slice(0, 8).flat();
  assert.equal(execute(clock(now), 2, manifest, ...args.flat()).error, 'INVALID_ARGUMENTS');
  assert.equal(execute(clock(now), 0, manifest, ...eight, '--checkpoint', checkpoint).ok, true);
  assert.deepEqual(events.map(row => row.event), ['started', 'completed']);
  const before = readFileSync(checkpoint);
  const restart = ['--resume', checkpoint, '--restart-expired'];
  writeFileSync(args[7][1], JSON.stringify({ version: 1, events: ['PRIVATE'] }));
  for (const subs of [eight, [...args[0], '--subscribe', checkpoint]]) {
    assert.equal(execute(clock(expiresAt), 2, manifest, ...restart, ...subs).error, 'INVALID_OR_UNREADABLE_SUBSCRIPTION');
    assert.deepEqual(readFileSync(checkpoint), before);
    assert.deepEqual(events, []);
  }
});

test('a failed checkpoint write emits only the subscribed failure without announcing an uncommitted recheck', context => {
  const { root, save, execute, events } = batchFixture(context);
  const checkpoint = join(root, 'PRIVATE_cache');
  const subscription = join(root, 'PRIVATE_sub.json');
  writeFileSync(subscription, JSON.stringify({ version: 1, events: ['reverified', 'failed'] }));
  const archive = save('PRIVATE_item.json', download());
  const manifest = { version: 1, files: [archive] };
  execute(clock(now), 0, manifest, '--checkpoint', checkpoint);
  const original = readFileSync(checkpoint);
  save(archive.file, Buffer.from('PRIVATE_BROKEN'));
  const hook = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    fs.renameSync=()=>{throw new Error('PRIVATE_WRITE')}; syncBuiltinESMExports();`;
  const result = execute(clock(now + 1, hook), 2, manifest, '--resume', checkpoint, '--subscribe', subscription);
  assert.equal(result.error, 'CHECKPOINT_WRITE_FAILED');
  assert.deepEqual(events, [{ event: 'failed', mode: 'resume', reason: result.error, processed: 0, total: 1,
    saved: 1, reverified: 0, reused: 0, failed: 0 }]);
  assert.deepEqual(readFileSync(checkpoint), original);
});

test('broken or conflicting subscriptions are rejected before replacing even an expired checkpoint', context => {
  const { root, save, execute, events } = batchFixture(context);
  const manifest = { version: 1, files: [save('PRIVATE_a.json', download())] };
  const checkpoint = join(root, 'PRIVATE_cache');
  execute(clock(now), 0, manifest, '--checkpoint', checkpoint);
  const original = readFileSync(checkpoint);
  const subscription = join(root, 'PRIVATE_sub.json');
  const args = ['--resume', checkpoint, '--restart-expired', '--subscribe', subscription];
  const valid = { version: 1, events: ['completed'] };
  const invalid = { ok: false, error: 'INVALID_OR_UNREADABLE_SUBSCRIPTION' };
  const reject = (...options: string[]) => {
    assert.deepEqual(execute(clock(expiresAt), 2, manifest, ...options), invalid);
    assert.deepEqual(events, []);
    assert.deepEqual(readFileSync(checkpoint), original);
  };
  reject(...args);
  for (const config of [Buffer.from([0xff]), Buffer.alloc(4097), Buffer.from('{"version":1,"events":[],"events":["failed"]}'),
    { ...valid, version: 2 }, { ...valid, unknown: 'PRIVATE' }, { version: 1, events: [] }, { version: 1, events: ['PRIVATE'] },
    { version: 1, events: ['completed', 'completed'] }, { ...valid, modes: [] }, { ...valid, modes: ['restart'] },
    { ...valid, modes: ['batch', 'batch'] }, { ...valid, progressEvery: 1 }, { version: 1, events: ['progress'] },
    ...[0, 321, '2', 1.5].map(progressEvery => ({ version: 1, events: ['progress'], progressEvery }))]) {
    writeFileSync(subscription, Buffer.isBuffer(config) ? config : JSON.stringify(config));
    reject(...args);
  }
  writeFileSync(subscription, JSON.stringify(valid));
  assert.equal(execute(clock(expiresAt), 2, manifest, ...args, '--progress-every', '1').error, 'INVALID_ARGUMENTS');
  assert.equal(execute(clock(expiresAt), 2, manifest, ...args, '--subscribe', subscription).error, 'INVALID_ARGUMENTS');
  reject('--subscribe', subscription, '--checkpoint', subscription);
  reject('--subscribe', subscription, '--resume', subscription);
  linkSync(subscription, join(root, 'PRIVATE_alias.json'));
  reject(...args);
  assert.equal(readFileSync(subscription, 'utf8'), JSON.stringify(valid));
});
