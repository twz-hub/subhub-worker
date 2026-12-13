import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDedupPreview } from '../src/dedup-preview';
import { validateExportTemplatePolicy } from '../src/export-templates';
import { sourceQualityReport } from '../src/source-quality-prediction';
import { normalizeConfigHistory, recordConfigChange, configHistoryView } from '../src/config-history';
import { deliverQueuedWebhook, queuedReport } from '../scripts/webhook-retry-queue.mjs';

const template = { version: 1, enabled: false, target: 'clash', includeCountries: [], includeProtocols: [], namePrefix: '' };

test('backend policies reject secret fields, inherited required fields and misleading names', () => {
  assert.throws(() => validateExportTemplatePolicy({ ...template, token: 'SECRET' }));
  assert.throws(() => validateExportTemplatePolicy(Object.create(template)));
  for (const namePrefix of ['line\nbreak', 'hide\u202Ename', 'isolate\u2066name', '\u0000']) {
    assert.throws(() => validateExportTemplatePolicy({ ...template, namePrefix }));
  }
  const before = { distributionOrder: { version: 1, enabled: false, nodeAffinities: {} },
    smartGroups: { version: 1, enabled: false, dimension: 'country' }, retention: { mode: 'standard' }, exportTemplate: template };
  const after = { ...before, exportTemplate: { ...template, namePrefix: 'SECRET_PANEL_LABEL' } };
  const history = recordConfigChange(normalizeConfigHistory(null), before, after, 10);
  assert.doesNotMatch(JSON.stringify(configHistoryView(history)), /SECRET_PANEL_LABEL|nodeAffinities|exportTemplate/);
  assert.throws(() => recordConfigChange(history, after, { ...after, sessionSecret: 'SECRET' }));
});

test('quality projections handle prototype-shaped IDs and exclude raw provider error data', () => {
  const sources = JSON.parse('{"__proto__":{"attempts":10,"successes":999,"lastHashHit":999,"lastSyncAt":100,"lastError":{"url":"SECRET_PROVIDER","code":"SECRET_PASSWORD"}},"constructor":{"attempts":-1,"successes":999},"https://SECRET_URL":{}}');
  const result = sourceQualityReport({ sources }, 100);
  assert.equal(result.sources.length, 2);
  const prototypeSource = result.sources.find(source => source.sourceId === '__proto__');
  assert.equal(prototypeSource?.successes, 10);
  assert.equal(prototypeSource?.hashHitRate, 1);
  assert.equal(result.sources.find(source => source.sourceId === 'constructor')?.score, null);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|lastError|password|url/i);
  assert.equal(Object.hasOwn(Object.prototype, 'attempts'), false);
});

test('dedup reports identity conflicts without promoting credentials or endpoint hashes into output', () => {
  const endpoint = 'e'.repeat(64), identity = 'a'.repeat(64), differentIdentity = 'b'.repeat(64);
  const result = buildDedupPreview([
    { id: '__proto__', fingerprint: identity, endpointFingerprint: endpoint, source: 'sub:SECRET_PROVIDER' },
    { id: 'manual', fingerprint: identity.toUpperCase(), endpointFingerprint: endpoint, source: 'manual' },
    { id: 'separate', fingerprint: differentIdentity, endpointFingerprint: endpoint, source: 'sub:SECRET_PASSWORD' },
  ]);
  assert.equal(result.candidates[0].keeperId, 'manual');
  assert.deepEqual(result.candidates[0].duplicateIds, ['__proto__']);
  assert.equal(result.conflicts.length, 1);
  assert.doesNotMatch(JSON.stringify(result), new RegExp('SECRET|' + endpoint + '|' + identity + '|' + differentIdentity));
});

test('a full webhook spool still retries due deliveries when a new report arrives', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'subhub-full-queue-'));
  const path = join(directory, 'queue.json'), now = Date.parse('2026-12-12T01:00:00Z');
  const url = 'https://hooks.invalid/secret-target';
  const target = createHash('sha256').update(url).digest('hex');
  const summary = queuedReport({ checkedAt: '2026-12-12T00:00:00Z', healthy: false, alerts: ['WORKER_UNAVAILABLE'] });
  const entries = Array.from({ length: 64 }, (_, index) => ({ id: index.toString(16).padStart(64, '0'), target,
    createdAt: now - 1000, nextAt: now - 1000, attempts: 0, report: summary }));
  let sends = 0;
  try {
    await writeFile(path, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
    await deliverQueuedWebhook({ ...summary, checkedAt: '2026-12-12T01:00:00Z' }, {
      enabled: 'true', path, url, now, send: async () => { sends++; return 'sent'; },
    });
    assert.equal(sends, 4);
    const queue = JSON.parse(await readFile(path, 'utf8'));
    assert.ok(queue.entries.length <= 64);
    assert.doesNotMatch(JSON.stringify(queue), /secret-target/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
