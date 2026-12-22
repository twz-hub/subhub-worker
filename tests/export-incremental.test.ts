import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNodeExportManifest, diffNodeExportManifests, pageExportManifest } from '../src/export-incremental';

const node = (id: string, name = id) => ({ id, name, type: 'vless', detail: { type: 'vless', server: 'proxy.example', port: 443, uuid: 'secret' },
  fingerprint: id.padEnd(64, 'a').slice(0, 64), status: 'alive', history: [{ t: 'ignored' }] });

test('manifest fingerprints are stable by inventory ordering and non-export probe history is ignored', async () => {
  const first = await buildNodeExportManifest([node('b'), node('a')], 'clash', 'settings-1');
  const reordered = await buildNodeExportManifest([{ ...node('a'), history: [{ t: 'new' }] }, node('b')], 'clash', 'settings-1');
  assert.deepEqual(first, reordered);
  assert.equal(first.nodeCount, 2);
  assert.match(first.etag, /^"[a-f0-9]{64}"$/);
  assert.ok(first.entries.every(entry => /^[a-f0-9]{64}$/.test(entry.etag)));
  assert.doesNotMatch(JSON.stringify(first), /secret|proxy\.example/);
});

test('manifest diff reports changed, added and removed nodes without exposing node data', async () => {
  const before = await buildNodeExportManifest([node('same'), node('update'), node('remove')], 'singbox', 'p1');
  const after = await buildNodeExportManifest([node('same'), node('update', 'renamed'), node('added')], 'singbox', 'p1');
  const diff = diffNodeExportManifests(before, after);
  assert.deepEqual(diff.added, ['added']);
  assert.deepEqual(diff.updated, ['update']);
  assert.deepEqual(diff.removed, ['remove']);
  assert.equal(diff.unchanged, 1);
  assert.equal(diff.compatible, true);
  assert.doesNotMatch(JSON.stringify(diff), /secret|proxy\.example|renamed/);
  const incompatible = diffNodeExportManifests(before, await buildNodeExportManifest([node('same')], 'links', 'p2'));
  assert.equal(incompatible.compatible, false);
  assert.equal(incompatible.unchanged, 0);
});

test('manifest pagination is stable, bounded, and rejects malformed inputs', async () => {
  const manifest = await buildNodeExportManifest(Array.from({ length: 205 }, (_, index) => node('node-' + String(index).padStart(3, '0'))), 'base64');
  const first = pageExportManifest(manifest);
  assert.equal(first.entries.length, 100);
  assert.equal(first.nextCursor, 'node-099');
  const second = pageExportManifest(manifest, first.nextCursor!);
  assert.equal(second.entries.length, 100);
  assert.equal(second.nextCursor, 'node-199');
  const final = pageExportManifest(manifest, second.nextCursor!);
  assert.equal(final.entries.length, 5);
  assert.equal(final.nextCursor, null);
  await assert.rejects(buildNodeExportManifest([node('x'), node('x')], 'clash'), /导出增量清单无效/);
  await assert.rejects(buildNodeExportManifest([node('bad/id')], 'clash'), /导出增量清单无效/);
  await assert.rejects(buildNodeExportManifest([node('x')], 'clash', '\n'), /导出增量清单无效/);
  assert.throws(() => pageExportManifest(manifest, '', 101));
  assert.throws(() => pageExportManifest({ ...manifest, entries: [...manifest.entries, manifest.entries[0]] }));
  assert.throws(() => pageExportManifest({ ...manifest, entries: [manifest.entries[1], manifest.entries[0], ...manifest.entries.slice(2)] }));
});
